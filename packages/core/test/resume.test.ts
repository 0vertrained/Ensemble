import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  JsonlEventStore,
  ScriptedProvider,
  demoConfig,
  demoRequest,
  demoScript,
  endCause,
  projectRun,
  readJsonl,
  resumeTerms,
  runTeam,
  snapshotWorkspace,
  standing,
  type ApprovalDecision,
  type CommandResult,
  type EventStore,
  type ModelProvider,
  type ModelRequest,
  type RunControls,
  type RunEvent,
  type RunOptions,
  type RunResult,
  type ScriptedReply,
  type TeamConfigInput,
  type Workspace,
} from "../src/index.js";
import { CutStore, answers, endsAsItWouldHave, live, steps, type Scenario } from "./cuts.js";
import { approveAll, tempWorkspace } from "./helpers.js";
import { CART_WITH_DISCOUNT, shop, shopScript, smallShopScript } from "./shop.js";

const ofType = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T) =>
  events.filter((e): e is Extract<RunEvent, { type: T }> => e.type === type);

const demo: Scenario = {
  request: demoRequest,
  config: demoConfig,
  script: demoScript,
  workspace: tempWorkspace,
  // The demo's one defect: the first truncate is a character too long.
  tests: async (workspace) =>
    (await workspace.read("src/truncate.mjs"))?.includes("limit - 1") === true
      ? { exitCode: 0, outputTail: "pass 3" }
      : { exitCode: 1, outputTail: "expected at most 5 characters, got 6" },
};

const existing: Scenario = {
  request: { title: "Add discount codes", body: "total should accept a discount code. SAVE10 takes 10% off." },
  config: { developers: 2, testCommand: "node --test", models: { fast: "f", strong: "s" } },
  script: shopScript,
  workspace: shop,
  tests: async () => ({ exitCode: 0, outputTail: "pass 3" }),
};

/** The same shop and request as a small job: one developer writes the change and its tests, and no tech lead or QA is asked. */
const small: Scenario = {
  request: existing.request,
  config: { ...existing.config, team: "sized" },
  script: smallShopScript,
  workspace: shop,
  tests: async () => ({ exitCode: 0, outputTail: "pass 3" }),
};

describe("a run cut off at any point and continued", () => {
  for (const [name, scenario] of [
    ["an empty folder, with a retry, a rework and a fix after the tests", demo],
    ["a repository that already has code, changed by edits and read with tools", existing],
    ["a small job, sized by the harness and given to one developer with its tests", small],
  ] as const) {
    it(`ends as it would have: ${name}`, async () => {
      const log = await endsAsItWouldHave(scenario);
      expect(log.length).toBeGreaterThan(scenario === small ? 25 : 40);
      // A folder with code in it is mapped before anyone is asked anything. An empty one has nothing to map.
      expect(ofType(log, "code.mapped")).toHaveLength(scenario === demo ? 0 : 1);
      // Only a run whose team is sized to its job says what size it was given, and only a small one has a plan no role wrote.
      expect(ofType(log, "team.sized")).toHaveLength(scenario === small ? 1 : 0);
      expect(ofType(log, "plan.made")).toHaveLength(scenario === small ? 1 : 0);
    }, 120_000);
  }

  it("can be cut off and continued more than once", async () => {
    const whole = { workspace: await tempWorkspace(), log: [] as RunEvent[] };
    const before = new Map<string, string>();
    await live(demo, { ...whole, before });
    const files = await snapshotWorkspace(whole.workspace);

    const workspace = await tempWorkspace();
    const log: RunEvent[] = [];
    await live(demo, { workspace, log, before, killAt: 20 });
    for (const stop of [45, 70, 95]) {
      await live(demo, { workspace, log, before, killAt: stop, resume: true });
      expect(log).toHaveLength(stop);
    }
    const { result } = await live(demo, { workspace, log, before, resume: true });
    expect(result.status).toBe("succeeded");
    expect(await snapshotWorkspace(workspace)).toEqual(files);
    expect(ofType(log, "run.resumed")).toHaveLength(4);
    expect(steps(log)).toEqual(steps(whole.log));
    expect(answers(log)).toEqual(answers(whole.log));
    expect(projectRun(log).status).toBe("succeeded");
  });

  it("follows a log of the version before, which asked nobody whose fault a small job's failing test was", async () => {
    const broken = "export function total(items) {\n  return items.length;\n}\n";
    const script = smallShopScript();
    const given = script["change_set:T-1"]?.[0] as { files: { path: string; content: string }[] };
    const change = (cart: string): ScriptedReply => ({ ...given, edits: [], files: [...given.files, { path: "src/cart.js", content: cart }] });
    const scenario: Scenario = {
      ...small,
      script: () => ({ ...script, "change_set:T-1": [change(broken), change(CART_WITH_DISCOUNT)] }),
      // It names no file, so that the tech lead is not asked, and the log is what that version wrote.
      tests: async (workspace) => ((await workspace.read("src/cart.js")) === broken ? { exitCode: 1, outputTail: "1 failed" } : { exitCode: 0, outputTail: "pass 3" }),
    };
    const workspace = await shop();
    const before = await snapshotWorkspace(workspace);
    const whole: RunEvent[] = [];
    const first = await live(scenario, { workspace, log: whole, before });
    expect(first.result.reason).toBeUndefined();
    const files = await snapshotWorkspace(workspace);
    // With the file named, this version asks the tech lead, unless the log has gone on without one.
    const old = whole.map((e) => (e.type === "command.ran" && e.exitCode === 1 ? { ...e, outputTail: "not ok - total multiplies price by quantity\n  at test/cart.test.js:6:3" } : e));
    const back = old.findIndex((e) => e.type === "rework.requested");
    expect(old[back]).toMatchObject({ source: "tests", round: 1 });
    for (let cut = back + 1; cut < old.length; cut++) {
      const log = old.slice(0, cut);
      const at = await shop();
      const { result } = await live(scenario, { workspace: at, log, before, resume: true });
      const where = `cut at ${cut}, after ${old[cut - 1]?.type}`;
      expect(result.reason, where).toBeUndefined();
      expect(ofType(log, "agent.called").filter((e) => e.role === "tech_lead" || e.role === "qa"), where).toEqual([]);
      expect(await snapshotWorkspace(at), where).toEqual(files);
      expect(steps(log), where).toEqual(steps(whole));
    }
  });

  it("runs the real tests again when it was cut off in the middle of them", async () => {
    const workspace = await tempWorkspace();
    const log: RunEvent[] = [];
    const first = await runTeam({ request: demoRequest, workspace, provider: new ScriptedProvider(demoScript()), config: demoConfig, approve: approveAll, store: new CutStore(log) });
    expect(first.status).toBe("succeeded");
    // Keep the log up to the suite landing: the first test run never reported.
    const suite = log.findIndex((e) => e.type === "files.written" && e.agent === "qa");
    const kept = log.slice(0, suite + 1);
    const result = await runTeam({
      request: demoRequest,
      workspace,
      provider: new ScriptedProvider(demoScript()).resumeAfter(kept),
      config: demoConfig,
      approve: approveAll,
      store: new CutStore(kept),
      resume: { events: [...kept], before: new Map(), by: "restart" },
    });
    expect(result.status).toBe("succeeded");
    expect(ofType(kept, "command.ran").map((e) => e.exitCode)).toEqual([1, 0]);
    expect(await workspace.read("src/truncate.mjs")).toContain("limit - 1");
  });
});

describe("what a continued run is given", () => {
  const base = { budget: { maxModelCalls: 80, maxTokens: 2_000_000, maxCostUsd: 5 }, reviewRounds: 2, testRounds: 2 };

  it("makes the call again when the model service had failed", async () => {
    const workspace = await tempWorkspace();
    const log: RunEvent[] = [];
    const scripted = new ScriptedProvider(demoScript());
    let calls = 0;
    const failing: ModelProvider = {
      name: "failing",
      complete: async (request) => {
        calls += 1;
        if (calls === 6) throw new Error("The operation was aborted due to timeout");
        return scripted.complete(request);
      },
    };
    const first = await runTeam({ request: demoRequest, workspace, provider: failing, config: demoConfig, approve: approveAll, store: new CutStore(log) });
    expect(first.status).toBe("failed");
    expect(first.reason).toMatch(/^model provider error for \S+: The operation was aborted due to timeout$/);
    const ended = ofType(log, "run.finished")[0];
    expect(ended?.cause?.kind).toBe("provider");
    const calledBefore = ofType(log, "agent.called").length;

    const result = await runTeam({
      request: demoRequest,
      workspace,
      provider: new ScriptedProvider(demoScript()).resumeAfter(log),
      config: demoConfig,
      approve: approveAll,
      store: new CutStore(log),
      resume: { events: [...log], before: new Map(), by: "you" },
    });
    expect(result.status).toBe("succeeded");
    // The limits are the ones it had: nothing ran out.
    expect(ofType(log, "run.resumed")[0]?.limits).toMatchObject({ maxModelCalls: 80, reviewRounds: 2, testRounds: 2 });
    expect(ofType(log, "agent.called").length).toBeGreaterThan(calledBefore);
    expect(ofType(log, "artifact.accepted").filter((e) => e.kind === "prd")).toHaveLength(1);
    expect(projectRun(log).status).toBe("succeeded");
  });

  it("asks for the plan again when it was stopped while the plan waited", async () => {
    const workspace = await tempWorkspace();
    const log: RunEvent[] = [];
    const abort = new AbortController();
    const first = await runTeam({
      request: demoRequest,
      workspace,
      provider: new ScriptedProvider(demoScript()),
      config: demoConfig,
      // Never answered: the person stops the run instead.
      approve: () => new Promise<ApprovalDecision>(() => setTimeout(() => abort.abort(), 5)),
      store: new CutStore(log),
      signal: abort.signal,
    });
    expect(first.status).toBe("failed");
    expect(first.reason).toBe("stopped by you");
    expect(ofType(log, "approval.resolved")).toHaveLength(0);
    expect(standing(log).waiting).toBe(true);

    let asked = 0;
    const result = await runTeam({
      request: demoRequest,
      workspace,
      provider: new ScriptedProvider(demoScript()).resumeAfter(log),
      config: demoConfig,
      approve: async () => {
        asked += 1;
        return { approved: true, by: "rami" };
      },
      store: new CutStore(log),
      resume: { events: [...log], before: new Map(), by: "you" },
    });
    expect(asked).toBe(1);
    expect(result.status).toBe("succeeded");
    expect(ofType(log, "approval.requested")).toHaveLength(1);
    expect(ofType(log, "artifact.accepted").filter((e) => e.kind === "task_plan")).toHaveLength(1);
  });

  it("gives one more allowance of model calls when they had run out", async () => {
    const workspace = await tempWorkspace();
    const log: RunEvent[] = [];
    const config: TeamConfigInput = { ...demoConfig, budget: { maxModelCalls: 6 } };
    const first = await runTeam({ request: demoRequest, workspace, provider: new ScriptedProvider(demoScript()), config, approve: approveAll, store: new CutStore(log) });
    expect(first.reason).toBe("budget: reached the limit of 6 model calls");
    expect(endCause(ofType(log, "run.finished")[0] as Extract<RunEvent, { type: "run.finished" }>)).toEqual({ kind: "budget", limit: "calls" });

    const second = await runTeam({
      request: demoRequest, workspace, provider: new ScriptedProvider(demoScript()).resumeAfter(log), config, approve: approveAll,
      store: new CutStore(log), resume: { events: [...log], before: new Map(), by: "you" },
    });
    expect(ofType(log, "run.resumed")[0]?.limits.maxModelCalls).toBe(12);
    expect(second.reason).toBe("budget: reached the limit of 12 model calls");
    expect(second.modelCalls).toBe(12);
    // And again: each time a person continues it, it gets the same allowance on top of what it has used.
    expect(resumeTerms(log, { ...base, budget: { ...base.budget, maxModelCalls: 6 } }).limits.maxModelCalls).toBe(18);
  });

  it("gives the team more rounds on a task that was not approved in time", async () => {
    const workspace = await tempWorkspace();
    const log: RunEvent[] = [];
    const wrong = { severity: "blocker", file: "src/slugify.mjs", comment: "Still not lowercase.", shows: "slugify('A') gives 'A' and should give 'a'" };
    const sendBack = { verdict: "request_changes", findings: [wrong] };
    // At the last it says what in the request it goes against.
    const atTheLast = { verdict: "request_changes", findings: [{ ...wrong, against: "request", asked: "slugify turns a title into a URL slug" }] };
    const script = { "review:T-1": [sendBack, sendBack, atTheLast, { verdict: "approve", findings: [] }] };
    const run = (resume: boolean) =>
      runTeam({
        request: demoRequest,
        workspace,
        provider: resume ? new ScriptedProvider({ ...demoScript(), ...script }).resumeAfter(log) : new ScriptedProvider({ ...demoScript(), ...script }),
        config: demoConfig,
        approve: approveAll,
        store: new CutStore(log),
        ...(resume ? { resume: { events: [...log], before: new Map<string, string>(), by: "you" as const, note: "The reviewer is right. Lowercase it." } } : {}),
      });
    const first = await run(false);
    expect(first.status).toBe("escalated");
    expect(first.reason).toBe("T-1 was still not approved after 2 rework round(s)");

    const second = await run(true);
    expect(second.status).toBe("succeeded");
    const resumed = ofType(log, "run.resumed")[0];
    expect(resumed?.limits.reviewRounds).toBe(4);
    expect(resumed?.note).toBe("The reviewer is right. Lowercase it.");
    expect(ofType(log, "rework.requested").filter((e) => e.taskId === "T-1").map((e) => e.round)).toEqual([1, 2, 3]);
    expect(ofType(log, "gate.evaluated").filter((e) => e.gate === "review" && e.subject === "T-1").map((e) => e.passed)).toEqual([false, false, false, true]);
  });

  it("gives the team more rounds of fixes when the tests still failed", async () => {
    const workspace = await tempWorkspace();
    const log: RunEvent[] = [];
    const config: TeamConfigInput = { ...demoConfig, limits: { testRounds: 0 } };
    const first = await runTeam({ request: demoRequest, workspace, provider: new ScriptedProvider(demoScript()), config, approve: approveAll, store: new CutStore(log) });
    expect(first.status).toBe("escalated");
    expect(first.reason).toBe("tests were still failing after 0 fix round(s)");
    const second = await runTeam({
      request: demoRequest, workspace, provider: new ScriptedProvider(demoScript()).resumeAfter(log), config, approve: approveAll,
      store: new CutStore(log), resume: { events: [...log], before: new Map(), by: "you" },
    });
    expect(second.status).toBe("succeeded");
    expect(ofType(log, "run.resumed")[0]?.limits.testRounds).toBe(1);
    // The failing test run is the one the log held: the tests ran once more, after the fix.
    expect(ofType(log, "command.ran").map((e) => e.exitCode)).toEqual([1, 0]);
  });

  it("asks for the security review again when it had blocked the change, and remembers that it did", async () => {
    const workspace = await tempWorkspace();
    const log: RunEvent[] = [];
    const script = { security_review: [{ verdict: "block", findings: [{ severity: "blocker", comment: "Unbounded input." }] }, { verdict: "pass", findings: [] }] };
    const first = await runTeam({ request: demoRequest, workspace, provider: new ScriptedProvider({ ...demoScript(), ...script }), config: demoConfig, approve: approveAll, store: new CutStore(log) });
    expect(first.status).toBe("escalated");
    expect(first.reason).toContain("security review blocked the change");

    const second = await runTeam({
      request: demoRequest, workspace, provider: new ScriptedProvider({ ...demoScript(), ...script }).resumeAfter(log), config: demoConfig, approve: approveAll,
      store: new CutStore(log), resume: { events: [...log], before: new Map(), by: "you" },
    });
    expect(second.status).toBe("succeeded");
    expect(ofType(log, "run.resumed")[0]?.again).toEqual({ kind: "security_review" });

    // Cut the finished log short and continue once more: the first review stays set aside, and the second is kept.
    const kept = log.slice(0, log.findIndex((e) => e.type === "stage.started" && e.stage === "release") + 1);
    const third = await runTeam({
      request: demoRequest, workspace, provider: new ScriptedProvider({ ...demoScript(), ...script }).resumeAfter(kept), config: demoConfig, approve: approveAll,
      store: new CutStore(kept), resume: { events: [...kept], before: new Map(), by: "restart" },
    });
    expect(third.status).toBe("succeeded");
    expect(ofType(kept, "agent.called").filter((e) => e.kind === "security_review")).toHaveLength(2);
    expect(ofType(kept, "gate.evaluated").filter((e) => e.gate === "security").map((e) => e.passed)).toEqual([false, true]);
  });

  it("bounds the tokens by what is left of the day", () => {
    const at = (type: string, body: object, seq: number): RunEvent => ({ type, ...body, seq, runId: "r", at: "2026-11-11T00:00:00.000Z" }) as RunEvent;
    const log = [
      at("run.started", { request: { title: "t", body: "" }, developers: 2, limits: { maxModelCalls: 80, maxTokens: 1000 } }, 1),
      at("agent.called", { role: "product_owner", agent: "product-owner", kind: "prd", attempt: 1 }, 2),
      at("model.responded", { role: "product_owner", agent: "product-owner", model: "m", inputTokens: 300, outputTokens: 100, costUsd: 0 }, 3),
    ];
    // Cut off with 600 of its 1000 tokens left: it keeps them, unless the day has fewer.
    expect(resumeTerms(log, base).limits.maxTokens).toBe(1000);
    expect(resumeTerms(log, base, 250).limits.maxTokens).toBe(650);
    const spent = [...log, at("run.finished", { status: "failed", reason: "budget: used 1200 of 1000 tokens" }, 4)];
    // Ended on its tokens: one more allowance of the size it started with, on top of what it used.
    expect(resumeTerms(spent, base).limits.maxTokens).toBe(1400);
    expect(resumeTerms(spent, base, 100).limits.maxTokens).toBe(500);
  });

  it("reads why an older log ended from its reason", () => {
    const cause = (status: "failed" | "escalated" | "rejected", reason: string) => endCause({ status, reason })?.kind;
    expect(cause("failed", "stopped by you")).toBe("stopped");
    expect(cause("failed", "stopped: today's spending limit was reached")).toBe("stopped");
    expect(cause("failed", "model provider error for developer-2: The operation was aborted due to timeout")).toBe("provider");
    expect(cause("failed", "qa did not produce a valid test_suite in 3 attempts: no test covers AC-2")).toBe("attempts");
    expect(cause("failed", "budget: used 2000100 of 2000000 tokens")).toBe("budget");
    expect(cause("escalated", "T-3 was still not approved after 2 rework round(s)")).toBe("review");
    expect(cause("escalated", "tests were still failing after 2 fix round(s)")).toBe("tests");
    expect(cause("escalated", "security review blocked the change: eval of user input")).toBe("security");
    expect(cause("rejected", "scope is too wide")).toBe("plan");
    expect(cause("failed", "internal error: boom")).toBe("internal");
    expect(endCause({ status: "succeeded" })).toBeUndefined();
  });
});

describe("what carries over when a run is continued", () => {
  it("keeps what a person had done to the agents, and tells the whole team a note sent with the continue", async () => {
    const workspace = await tempWorkspace();
    const log: RunEvent[] = [];
    const abort = new AbortController();
    let controls: RunControls | undefined;
    const scripted = new ScriptedProvider(demoScript());
    const first = await runTeam({
      request: demoRequest,
      workspace,
      provider: {
        name: "scripted",
        complete: async (request) => {
          if (request.kind === "task_plan" && controls !== undefined) {
            controls.boost("developer-1", "big-model");
            controls.tell("qa", "Use node:test only.");
            controls.pause("release");
          }
          if (request.kind === "change_set") abort.abort();
          return scripted.complete(request);
        },
      },
      config: demoConfig,
      approve: approveAll,
      store: new CutStore(log),
      signal: abort.signal,
      onControls: (given) => {
        controls = given;
      },
    });
    expect(first.reason).toBe("stopped by you");

    const provider = new ScriptedProvider(demoScript()).resumeAfter(log);
    let resumedControls: RunControls | undefined;
    const requests: ModelRequest[] = provider.requests;
    const second = runTeam({
      request: demoRequest, workspace, provider, config: demoConfig, approve: approveAll, store: new CutStore(log),
      resume: { events: [...log], before: new Map(), by: "you", note: "Keep <it> small.\nNo new files." },
      onControls: (given) => {
        resumedControls = given;
      },
    });
    // The release engineer is still paused, so the run waits for it at the very end.
    for (let waited = 0; waited < 400 && !requests.some((r) => r.kind === "security_review"); waited++) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 30));
    expect(requests.some((r) => r.kind === "release_note")).toBe(false);
    expect(resumedControls?.resume("release")).toBe(true);
    const result = await second;
    expect(result.status).toBe("succeeded");

    expect(requests.filter((r) => r.agent === "developer-1").every((r) => r.model === "big-model")).toBe(true);
    expect(requests.filter((r) => r.agent === "developer-1").length).toBeGreaterThan(0);
    const qa = requests.find((r) => r.kind === "test_suite")?.prompt ?? "";
    expect(qa).toContain("- Use node:test only.");
    // The note is one line, with nothing in it that could pass for a tag, and every agent carries it.
    const note = "Keep it small. No new files.";
    expect(ofType(log, "run.resumed")[0]?.note).toBe(note);
    for (const request of requests) expect(request.prompt, request.agent).toContain(`- ${note}`);
  });

  it("puts files back as the log has them when the process died while writing", async () => {
    const workspace = await shop();
    const before = await snapshotWorkspace(workspace);
    const log: RunEvent[] = [];
    await live(existing, { workspace, log, before });
    const files = await snapshotWorkspace(workspace);

    // Cut the log where T-2's change had passed review but was not yet recorded as written, and leave the
    // folder as a dying process could: the edited file already changed, another half written.
    const landed = log.findIndex((e) => e.type === "files.written" && e.paths.includes("src/cart.js"));
    const kept = log.slice(0, landed);
    await workspace.write([{ path: "src/discount.js", content: "export function applyDisc" }]);
    await workspace.remove(["test/discount.test.js"]);

    const { result } = await live(existing, { workspace, log: kept, before, resume: true });
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    expect(await snapshotWorkspace(workspace)).toEqual(files);
  });

  it("does not continue a log that does not begin with a run's start", () => {
    expect(() =>
      runTeam({ request: demoRequest, workspace: undefined as unknown as Workspace, provider: new ScriptedProvider({}), approve: approveAll, resume: { events: [], before: new Map(), by: "you" } }),
    ).toThrow("a run can only be continued from a log that begins with its start");
  });
});

describe("the log on disk", () => {
  it("drops a line that was torn when the process died, and writes the next one clean", () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "ensemble-log-")), "events.jsonl");
    const store = new JsonlEventStore(file);
    const event = (seq: number): RunEvent => ({ type: "stage.started", stage: "requirements", seq, runId: "r", at: "2026-11-11T00:00:00.000Z" });
    store.append(event(1));
    store.append(event(2));
    appendFileSync(file, '{"type":"stage.completed","stage":"requi');
    expect(readJsonl(file).map((e) => e.seq)).toEqual([1, 2]);

    const again = new JsonlEventStore(file);
    again.append(event(3));
    expect(again.read().map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(readFileSync(file, "utf8").endsWith("\n")).toBe(true);

    // A broken line anywhere else is not a torn write, and is not passed over.
    writeFileSync(file, '{"type":"stage.started"\n{"type":"stage.completed","stage":"requirements","seq":2,"runId":"r","at":""}\n');
    expect(() => readJsonl(file)).toThrow();
  });
});
