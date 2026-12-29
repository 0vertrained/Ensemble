import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  MemoryEventStore,
  benchmarkSession,
  crewsFrom,
  cutOff,
  ScriptedProvider,
  loadBenchmark,
  runBenchmark,
  summarizeBenchmark,
  type BenchmarkTaskResult,
  type ModelProvider,
  type ModelRequest,
  type ScriptedReply,
  type TeamConfigInput,
} from "../src/index.js";
import { CART, CART_TEST, ONE_CHANGE, oneAgentScript, shopScript, smallShopScript } from "./shop.js";

/** The whole change in one change set, its tests included, as one agent alone sends it. */
const alone = (): ScriptedReply => structuredClone(smallShopScript()["change_set:T-1"]?.[0]) as ScriptedReply;

const HIDDEN = `import assert from "node:assert/strict";
import { test } from "node:test";
import { total } from "../src/cart.js";

test("SAVE10 takes exactly ten percent off", () => {
  assert.equal(total([{ price: 1000, quantity: 1 }], "SAVE10"), 900);
});
`;

async function put(file: string, content: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, "utf8");
}

/** A repository with one starting project and one benchmark task on it. */
async function fixture(task: object = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "ensemble-bench-test-"));
  await put(path.join(root, "shop/package.json"), '{ "name": "shop", "type": "module" }\n');
  await put(path.join(root, "shop/src/cart.js"), CART);
  await put(path.join(root, "shop/test/cart.test.js"), CART_TEST);
  await put(path.join(root, "shop/node_modules/dep/index.js"), "not copied\n");
  await put(
    path.join(root, "bench/discount/task.json"),
    JSON.stringify({
      id: "discount",
      kind: "feature",
      title: "Add discount codes",
      body: "total should accept a discount code. SAVE10 takes 10% off.",
      base: "shop",
      testCommand: "node --test",
      testDir: "test/",
      checks: [
        { name: "The original tests still pass", command: "node --test test/cart.test.js" },
        { name: "SAVE10 takes ten percent off", command: "node --test checks/discount.test.js" },
      ],
      ...task,
    }),
  );
  await put(path.join(root, "bench/discount/hidden/checks/discount.test.js"), HIDDEN);
  return { root, tasks: await loadBenchmark(path.join(root, "bench"), root) };
}

async function run(script: Record<string, ScriptedReply[]> = {}, config: TeamConfigInput = {}, task: object = {}) {
  const { tasks } = await fixture(task);
  const results: { result: BenchmarkTaskResult; diff: string }[] = [];
  const report = await runBenchmark({
    tasks,
    provider: new ScriptedProvider({ ...shopScript(), ...script }),
    config: { models: { fast: "small", strong: "large" }, ...config },
    onResult: (result, diff) => void results.push({ result, diff }),
  });
  return { report, result: report.tasks[0] as BenchmarkTaskResult, diff: results[0]?.diff ?? "" };
}

/** The team builds a 20% discount and its own QA writes tests that agree with it. */
const wrongButSelfConsistent = (): Record<string, ScriptedReply[]> => {
  const base = shopScript();
  const change = structuredClone(base["change_set:T-1"]?.[0]) as { files: { content: string }[] };
  change.files[0]!.content = change.files[0]!.content.replace("0.1", "0.2");
  const suite = structuredClone(base["test_suite"]?.[1]) as { files: { content: string }[] };
  suite.files[0]!.content = suite.files[0]!.content.replace("900", "800");
  return { "change_set:T-1": [change], test_suite: [base["test_suite"]?.[0] as ScriptedReply, suite] };
};

const LIMIT = "Ollama request failed after 3 attempts (HTTP 429: you have reached your session usage limit)";

/** A model service that answers from a script, but for the calls `refuse` gives it a reason not to answer. */
function service(script: Record<string, ScriptedReply[]>, refuse: (request: ModelRequest, call: number) => string | undefined): ModelProvider {
  const scripted = new ScriptedProvider(script);
  let calls = 0;
  return {
    name: "ollama",
    complete: async (request) => {
      const why = refuse(request, (calls += 1));
      if (why !== undefined) throw new Error(why);
      return scripted.complete(request);
    },
  };
}

describe("who does the benchmark's work", () => {
  it("is the team, one agent alone, Aider, both, the team without each role in turn, or crews named one by one", () => {
    expect(crewsFrom(undefined)).toEqual(["team"]);
    expect(crewsFrom("both")).toEqual(["team", "alone"]);
    expect(crewsFrom("roles")).toEqual(["team", "without-tech_lead", "without-reviewer", "without-qa", "without-security", "without-release"]);
    expect(crewsFrom(" team, without-qa ,alone,team")).toEqual(["team", "without-qa", "alone"]);
    expect(crewsFrom("team,aider")).toEqual(["team", "aider"]);
    expect(() => crewsFrom("without-architect")).toThrow(/^who does the work is "team", "alone", "aider", "both", "roles", or "without-tech_lead", .* not "without-architect"$/);
  });
});

describe("the account a service keeps of a benchmark", () => {
  it("can tell every go at every task from the others, in the sixty-four characters Switchyard keeps", async () => {
    const root = path.resolve(import.meta.dirname, "../../..");
    const ids = (await loadBenchmark(path.join(root, "benchmarks"), root)).map(({ task }) => task.id);
    const crews = [...new Set([...crewsFrom("roles"), ...crewsFrom("both"), ...crewsFrom("aider")])];
    const names = ids.flatMap((id) => crews.flatMap((crew) => [1, 2, 10].map((round) => benchmarkSession("2026-12-25T01:19:01.000Z", id, crew, round))));
    expect(names).toContain("bench:20261225011901:rename");
    expect(names).toContain("bench:20261225011901:rename-without-reviewer-2");
    expect(names.length).toBeGreaterThan(700);
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter((name) => !/^[A-Za-z0-9_.:-]{1,64}$/.test(name))).toEqual([]);
  });

  it("is told with each call which go it belongs to, and the report says which models were behind a name", async () => {
    const sessions = new Set<string | undefined>();
    const scripted = new Map<string, ScriptedProvider>();
    const provider: ModelProvider = {
      name: "switchyard",
      complete: async (request) => {
        sessions.add(request.session);
        const of = request.session ?? "";
        if (!scripted.has(of)) scripted.set(of, new ScriptedProvider(of.includes("-alone") ? { change_set: [alone()] } : shopScript()));
        const reply = await (scripted.get(of) as ScriptedProvider).complete(request);
        // The route went to its second model for the reviewer.
        return { ...reply, model: request.role === "reviewer" ? "switchyard/ollama-cloud/deepseek-v4.1-flash" : "switchyard/anthropic/claude-haiku-5-5" };
      },
    };
    const report = await runBenchmark({
      tasks: (await fixture()).tasks,
      provider,
      crews: ["team", "alone"],
      repeats: 2,
      config: { models: { fast: "switchyard/ensemble", strong: "switchyard/ensemble" } },
      now: () => new Date("2026-12-25T01:19:01.000Z"),
    });

    expect([...sessions].sort()).toEqual(["discount", "discount-2", "discount-alone", "discount-alone-2"].map((name) => `bench:20261225011901:${name}`));
    expect(report.tasks.map((task) => [task.crew, task.solved, task.models.length])).toEqual([["team", true, 2], ["team", true, 2], ["alone", true, 1], ["alone", true, 1]]);
    expect(summarizeBenchmark(report)).toContain(
      "Models    strong=switchyard/ensemble fast=switchyard/ensemble\nAnswered  by switchyard/anthropic/claude-haiku-5-5, switchyard/ollama-cloud/deepseek-v4.1-flash\n",
    );
  });

  it("says nothing of who answered where the models that were asked did", async () => {
    expect(summarizeBenchmark((await run()).report)).not.toContain("Answered");
  });
});

describe("the benchmark", () => {
  it("says what desks did, and says so when it was run without them", async () => {
    const off = await run();
    expect(off.report.desks).toEqual({ trial: false, commands: false });
    expect(off.result).toMatchObject({ trials: { made: 0, failed: 0 }, commands: 0 });
    expect(summarizeBenchmark(off.report)).toContain("Desks     off: no change was tried before review, and agents ran no commands");

    const on = await run({}, { trial: true });
    expect(on.report.desks).toEqual({ trial: true, commands: false });
    // Two tasks, each tried once, and the shop's own test passes with both.
    expect(on.result.trials).toEqual({ made: 2, failed: 0 });
    expect(on.report.summary).toMatchObject({ trials: 2, trialsFailed: 0, commands: 0, solved: 1 });
    expect(summarizeBenchmark(on.report)).toContain("Desks     2 change(s) tried before review, 0 of them failing the project's tests; no commands for agents");
  });

  it("counts a task as solved when every hidden check passes", async () => {
    const { report, result, diff } = await run();
    expect(result.status).toBe("succeeded");
    expect(result.checks).toEqual([
      { name: "The original tests still pass", passed: true },
      { name: "SAVE10 takes ten percent off", passed: true },
    ]);
    expect(result).toMatchObject({ solved: true, overclaimed: false, models: ["large", "small"] });
    expect(result.filesChanged).toEqual(["src/cart.js", "src/discount.js"]);
    expect(diff).toContain("### src/cart.js\n@@");
    expect(diff).toContain("+export function total(items, code) {");
    expect(report.summary).toMatchObject({ scored: 1, solved: 1, reportedSuccess: 1, overclaimed: 0, checksPassed: 2, checksTotal: 2 });
    expect(result.modelCalls).toBeGreaterThan(8);
  });

  it("catches a run that passed its own tests and is still wrong", async () => {
    const { report, result } = await run(wrongButSelfConsistent());
    // The team's QA agreed with the team's code, so the run called itself a success.
    expect(result.status).toBe("succeeded");
    expect(result.checks.map((c) => c.passed)).toEqual([true, false]);
    expect(result.checks[1]?.output).toContain("800");
    expect(result).toMatchObject({ solved: false, overclaimed: true });
    expect(report.summary).toMatchObject({ solved: 0, reportedSuccess: 1, overclaimed: 1 });
    expect(summarizeBenchmark(report)).toContain("WRONG   discount: 1/2 checks, run succeeded");
    expect(summarizeBenchmark(report)).toContain("failed: SAVE10 takes ten percent off");
  });

  it("scores against the original tests, not the team's", async () => {
    const { tasks } = await fixture();
    let seen: string[] = [];
    const report = await runBenchmark({
      tasks,
      provider: new ScriptedProvider(shopScript()),
      // Look at the workspace through the last event of the run, before scoring changes it.
      onEvent: (_, event) => {
        if (event.type === "files.written") seen = [...seen, ...event.paths];
      },
    });
    expect(seen).toContain("test/discount.test.js");
    expect(report.tasks[0]?.filesChanged).not.toContain("test/discount.test.js");
    expect(report.tasks[0]?.solved).toBe(true);
  });

  it("leaves out a task whose starting project is missing, and says why", async () => {
    const { report, result } = await run({}, {}, { base: "not-checked-out" });
    expect(result).toMatchObject({ status: "skipped", solved: false, checks: [] });
    expect(result.reason).toContain("not-checked-out is not here");
    expect(report.summary).toMatchObject({ scored: 0, solved: 0, modelCalls: 0 });
    expect(summarizeBenchmark(report)).toContain("discount: skipped");
  });

  it("stops before the team starts when the project cannot be set up", async () => {
    const { result } = await run({}, {}, { setup: "echo no network >&2; exit 3" });
    expect(result).toMatchObject({ status: "setup_failed", modelCalls: 0 });
    expect(result.reason).toContain("no network");
  });

  it("gives each task to the team and to one agent alone, on copies of their own, and says how each did side by side", async () => {
    const { tasks } = await fixture();
    const stores: string[] = [];
    const finished: string[] = [];
    const report = await runBenchmark({
      tasks,
      crews: ["team", "alone"],
      // The team's developers are scripted by task; the one agent's change sets have no task to be scripted by.
      provider: new ScriptedProvider({ ...shopScript(), change_set: [alone()] }),
      config: { models: { fast: "small", strong: "large" } },
      storeFor: (task, crew) => {
        stores.push(`${crew}/${task.id}`);
        return new MemoryEventStore();
      },
      onResult: (result) => void finished.push(`${result.crew}/${result.id}`),
    });
    expect(report.crews).toEqual(["team", "alone"]);
    expect(report.tasks.map((task) => [task.crew, task.id, task.solved, task.status])).toEqual([
      ["team", "discount", true, "succeeded"],
      ["alone", "discount", true, "succeeded"],
    ]);
    expect(stores).toEqual(["team/discount", "alone/discount"]);
    expect(finished).toEqual(["team/discount", "alone/discount"]);
    // Each was scored by the same checks, on what it changed, and counted apart.
    expect(report.tasks[1]).toMatchObject({ checks: [{ passed: true }, { passed: true }], modelCalls: 1, testRuns: 1, filesChanged: ["src/cart.js", "src/discount.js"] });
    expect(report.by.alone).toMatchObject({ scored: 1, solved: 1, reportedSuccess: 1, overclaimed: 0, modelCalls: 1 });
    expect(report.by.team?.modelCalls).toBeGreaterThan(8);
    expect(report.summary).toEqual(report.by.team);

    const said = summarizeBenchmark(report);
    expect(said).toContain("Who       the team, then one agent alone, each on a fresh copy of each task, with the same model, tools and budget");
    expect(said).toMatch(/\nthe team         solved 1 of 1, 2 of 2 checks passed, 0 called a success and wrong, \d+ model calls/);
    expect(said).toContain("\none agent alone  solved 1 of 1, 2 of 2 checks passed, 0 called a success and wrong, 1 model calls");
    expect(said).toMatch(/\n  discount\n    the team         SOLVED  2\/2 checks, run succeeded, \d+ calls/);
    expect(said).toContain("\n    one agent alone  SOLVED  2/2 checks, run succeeded, 1 calls");
  });

  it("reads the project before each task as the app does, and tells whoever does it the same", async () => {
    const { root, tasks } = await fixture();
    await put(path.join(root, "shop/AGENTS.md"), "Keep every price in cents.\n");
    const logs = new Map<string, MemoryEventStore>();
    const provider = new ScriptedProvider({ ...shopScript(), change_set: [alone()] });
    await runBenchmark({
      tasks,
      crews: ["team", "alone"],
      provider,
      storeFor: (task, crew) => {
        const store = new MemoryEventStore();
        logs.set(crew, store);
        return store;
      },
    });
    for (const crew of ["team", "alone"]) {
      const read = logs.get(crew)?.read().find((event) => event.type === "project.read");
      expect(read, crew).toMatchObject({ test: { command: "node --test", from: "you" }, tests: { dir: "test/" }, rules: { path: "AGENTS.md" } });
    }
    // The one agent and the team's developers alike are shown the project's own instructions.
    const shown = provider.requests.filter((request) => request.kind === "change_set").map((request) => request.prompt);
    expect(shown.length).toBeGreaterThanOrEqual(3);
    for (const prompt of shown) expect(prompt).toContain("Keep every price in cents.");
  });

  it("catches one agent alone that passed its own tests and is still wrong", async () => {
    const change = alone() as { files: { path: string; content: string }[] };
    for (const file of change.files) file.content = file.content.replace("0.1", "0.2").replace("900", "800");
    const { tasks } = await fixture();
    const report = await runBenchmark({ tasks, crews: ["alone"], provider: new ScriptedProvider({ change_set: [change as ScriptedReply] }) });
    expect(report.tasks[0]).toMatchObject({ crew: "alone", status: "succeeded", solved: false, overclaimed: true });
    const said = summarizeBenchmark(report);
    expect(said).toContain("Who       one agent alone, with the same model, tools and budget a team would have");
    expect(said).toContain("Reported  one agent alone called 1 of 1 runs a success; 1 of those failed a hidden check");
    expect(said).toContain("WRONG   discount: 1/2 checks, run succeeded, 1 calls");
    expect(said).not.toContain("Desks");
  });

  it("gives each task to the team and to the team without a role, and says what leaving it off did", async () => {
    const { tasks } = await fixture();
    const report = await runBenchmark({
      tasks,
      provider: new ScriptedProvider(shopScript()),
      config: { models: { fast: "small", strong: "large" }, team: "whole", trial: false, commands: false },
      crews: ["team", "without-reviewer"],
    });
    const [team, without] = report.tasks;
    expect([team?.crew, without?.crew]).toEqual(["team", "without-reviewer"]);
    expect([team?.solved, without?.solved]).toEqual([true, true]);
    // Two changes, each read by a reviewer on the team, and by nobody without one.
    expect((team?.modelCalls ?? 0) - (without?.modelCalls ?? 0)).toBe(2);
    const said = summarizeBenchmark(report);
    const fewer = Math.round((((report.by["without-reviewer"]?.tokens ?? 0) - (report.by.team?.tokens ?? 0)) / (report.by.team?.tokens ?? 1)) * 100);
    expect(fewer).toBeLessThan(0);
    expect(said).toContain("Who       the team, then the team without its reviewer, each on a fresh copy of each task");
    expect(said).toContain(`(0 points of runs solved, \u2212${-fewer}% tokens, against the team)`);
    expect(said).toContain("    the team without its reviewer  SOLVED  2/2 checks, run succeeded");
  });

  it("goes as a run does in the app, one agent first, and says who did how many of the jobs", async () => {
    const { report } = await run(oneAgentScript(), { team: "sized" });
    expect(report.tasks[0]).toMatchObject({ solved: true, status: "succeeded", modelCalls: 3, size: "one" });
    expect(summarizeBenchmark(report)).toContain("Jobs      1 done by one agent and a reviewer\n");
    expect(summarizeBenchmark(report)).toContain("SOLVED  discount: 2/2 checks, run succeeded, 3 calls, ");
    expect(summarizeBenchmark(report)).toMatch(/ 0 rework round\(s\), by one agent and a reviewer$/m);
    expect(report.tasks[0]).not.toHaveProperty("remarks");
    // What its reviewer left to the owner is counted, so that a job that is solved with something said against it can be told from one without.
    const doubt = { verdict: "request_changes", findings: [{ severity: "major", comment: "Nobody has checked a negative total." }] };
    const { report: left } = await run({ ...oneAgentScript(), "review:T-0": [doubt] }, { team: "sized" });
    expect(left.tasks[0]).toMatchObject({ solved: true, remarks: 1 });
    expect(summarizeBenchmark(left)).toMatch(/, by one agent and a reviewer, 1 remark\(s\) of the reviewer's left to judge$/m);
    // So is work that has the project's tests started another way, with how they end once they are started as before.
    expect(report.tasks[0]).not.toHaveProperty("start");
    const { root, tasks: jobs } = await fixture();
    await writeFile(path.join(root, "shop/package.json"), '{ "name": "shop", "type": "module", "scripts": { "test": "node --test" } }\n');
    const cut = { ...ONE_CHANGE, edits: [...ONE_CHANGE.edits, { path: "package.json", find: "node --test", replace: "node --test test/discount.test.js" }] };
    const anew = await runBenchmark({ tasks: jobs, provider: new ScriptedProvider({ ...oneAgentScript(), "change_set:T-0": [cut] }), config: { developers: 2, testCommand: "node --test", models: { fast: "f", strong: "s" }, team: "sized", trial: true, commands: false } });
    expect(anew.tasks[0]).toMatchObject({ solved: true, start: { altered: [{ path: "package.json" }], before: "passed" } });
    expect(summarizeBenchmark(anew)).toMatch(/, by one agent and a reviewer, with the project's tests started another way$/m);
    // And one whose new tests are never run.
    expect(report.tasks[0]).not.toHaveProperty("unrun");
    const deeper = { ...ONE_CHANGE, files: ONE_CHANGE.files.map((file) => (file.path.startsWith("test/") ? { path: "test/codes/discount.test.js", content: file.content.replace("../src/", "../../src/") } : file)) };
    const dead = await runBenchmark({ tasks: (await fixture({ testCommand: "node --test test/*.test.js" })).tasks, provider: new ScriptedProvider({ ...oneAgentScript(), "change_set:T-0": [deeper, { taskId: "T-0", summary: "They are for the nightly job." }] }), config: { developers: 2, models: { fast: "f", strong: "s" }, team: "sized", trial: true, commands: false } });
    expect(dead.tasks[0]).toMatchObject({ solved: true, unrun: { files: ["test/codes/discount.test.js"] } });
    expect(summarizeBenchmark(dead)).toMatch(/, by one agent and a reviewer\. The tests that this work brings in test\/codes\/discount\.test\.js are never run by the test command$/m);
    // Nor one whose new tests would not notice if the work were taken out again.
    const hollow = { ...ONE_CHANGE, files: ONE_CHANGE.files.map((file) => (file.path.startsWith("test/") ? { ...file, content: 'import { test } from "node:test";\n\ntest("SAVE10 takes ten percent off", () => {});\n' } : file)) };
    const empty = await runBenchmark({ tasks: (await fixture()).tasks, provider: new ScriptedProvider({ ...oneAgentScript(), "change_set:T-0": [hollow, { taskId: "T-0", summary: "It is only laid out anew." }] }), config: { developers: 2, testCommand: "node --test", models: { fast: "f", strong: "s" }, team: "sized", trial: true, commands: false } });
    expect(empty.tasks[0]).toMatchObject({ solved: true, unrun: { files: ["test/discount.test.js"], passes: true } });
    expect(summarizeBenchmark(empty)).toMatch(/\. The tests that this work brings in test\/discount\.test\.js pass without it as well$/m);
    // One that goes to the team is counted by who of the team did it. Where nobody sized the job, nothing is said.
    const { tasks } = await fixture();
    const went = await runBenchmark({
      tasks,
      provider: new ScriptedProvider({ ...smallShopScript(), change_set: [alone()] }),
      config: { models: { fast: "small", strong: "large" }, team: "sized" },
      crews: ["team", "alone"],
    });
    expect(went.tasks.map((task) => task.size)).toEqual(["small", undefined]);
    expect(summarizeBenchmark(went)).toMatch(/^ +1 done by one developer of the team and a reviewer$/m);
    expect(summarizeBenchmark((await run()).report)).not.toContain("Jobs");
  });

  it("gives no job to one agent first where it is to say what a role is worth", async () => {
    const { tasks } = await fixture();
    const logs: MemoryEventStore[] = [];
    const report = await runBenchmark({
      tasks,
      provider: new ScriptedProvider(shopScript()),
      config: { models: { fast: "small", strong: "large" }, team: "sized", trial: false, commands: false },
      crews: ["team", "without-reviewer"],
      storeFor: () => logs[logs.push(new MemoryEventStore()) - 1] as MemoryEventStore,
    });
    expect(report.tasks.map((task) => task.solved)).toEqual([true, true]);
    for (const log of logs) expect(log.read().some((event) => event.type === "agent.called" && event.subject === "T-0")).toBe(false);
  });

  it("does each task as many times as it is asked, each on a fresh copy, and says how often each was solved", async () => {
    const { tasks } = await fixture();
    const right = shopScript()["change_set:T-1"]?.[0] as { files: { content: string }[] };
    const wrong = structuredClone(right);
    wrong.files[0]!.content = wrong.files[0]!.content.replace("0.1", "0.2");
    const report = await runBenchmark({
      tasks,
      // One go at the module a round: right, wrong, right. Every other reply is the same each time.
      provider: new ScriptedProvider({ ...shopScript(), "change_set:T-1": [right, wrong, right] }),
      // The wrong one fails the team's tests and ends there: the script has nothing for a round of fixes.
      config: { models: { fast: "small", strong: "large" }, team: "whole", trial: false, commands: false, limits: { testRounds: 0 } },
      repeats: 3,
    });
    expect(report.repeats).toBe(3);
    expect(report.tasks.map((run) => [run.round, run.solved])).toEqual([
      [1, true],
      [2, false],
      [3, true],
    ]);
    expect(report.summary).toMatchObject({ scored: 3, solved: 2, tasks: 1, always: 0, never: 0, sometimes: 1 });
    expect(report.summary.rate).toBeCloseTo(2 / 3);
    const said = summarizeBenchmark(report);
    expect(said).toContain("Repeats   every task 3 times, each time on a fresh copy");
    expect(said).toContain("Solved    2 of 3 runs (every hidden check passed)");
    expect(said).toContain("Share     67% of each task's runs on average; 0 task(s) solved every time, 0 never, 1 some of the times");
    expect(said).toContain("  2/3     discount: solved 2 of 3 runs; on average");
    expect(said).toContain("            failed: SAVE10 takes ten percent off (in 1 of 3)");
  });

  it("says how sure the share solved is from how much the tasks differ, not from how many runs there were", async () => {
    const { root, tasks } = await fixture();
    // A second task on the same project, done right every time, beside the first, done wrong every time.
    await put(path.join(root, "bench/zz-discount/task.json"), JSON.stringify({ ...JSON.parse(await readFile(path.join(root, "bench/discount/task.json"), "utf8")), id: "zz-discount" }));
    await put(path.join(root, "bench/zz-discount/hidden/checks/discount.test.js"), HIDDEN);
    const both = await loadBenchmark(path.join(root, "bench"), root);
    expect(both.map((one) => one.task.id)).toEqual(["discount", "zz-discount"]);
    const right = shopScript()["change_set:T-1"]?.[0] as { files: { content: string }[] };
    const wrong = structuredClone(right);
    wrong.files[0]!.content = wrong.files[0]!.content.replace("0.1", "0.2");
    const report = await runBenchmark({
      tasks: both,
      // Each round does discount, then zz-discount: wrong for the first, right for the second, both times.
      provider: new ScriptedProvider({ ...shopScript(), "change_set:T-1": [wrong, right, wrong, right] }),
      config: { models: { fast: "small", strong: "large" }, team: "whole", trial: false, commands: false, limits: { testRounds: 0 } },
      repeats: 2,
    });
    expect(report.tasks.map((run) => `${run.id} ${run.round} ${run.solved}`)).toEqual(["discount 1 false", "discount 2 false", "zz-discount 1 true", "zz-discount 2 true"]);
    // Shares of 0 and 1: half on average, and two tasks that far apart leave it far from sure.
    expect(report.summary).toMatchObject({ scored: 4, solved: 2, tasks: 2, always: 1, never: 1, sometimes: 0 });
    expect(report.summary.rate).toBeCloseTo(0.5);
    expect(report.summary.margin).toBeCloseTo(1.96 * Math.sqrt(0.5 / 2));
    expect(summarizeBenchmark(report)).toContain("Share     50% of each task's runs on average, give or take 98% over tasks like these; 1 task(s) solved every time, 1 never, 0 some of the times");
    expect(tasks).toHaveLength(1);
  });

  it("leaves a run unscored when the model service cut it off, and counts nothing it spent", async () => {
    const { tasks } = await fixture();
    const report = await runBenchmark({ tasks, provider: service({ ...shopScript(), change_set: [alone()] }, (request) => (request.kind === "review" ? LIMIT : undefined)), crews: ["team", "alone"], sleep: async () => {} });
    const [team, one] = report.tasks as [BenchmarkTaskResult, BenchmarkTaskResult];
    expect(team).toMatchObject({ status: "cut_off", reason: `model provider error for reviewer: ${LIMIT}`, checks: [], solved: false, overclaimed: false });
    expect(team.modelCalls).toBeGreaterThan(3);
    expect(report.by.team).toMatchObject({ scored: 0, solved: 0, modelCalls: 0, tokens: 0, durationSec: 0 });
    // The one agent has no reviewer, so nothing it asked for was refused.
    expect(one.checks).toHaveLength(2);
    expect(report.by.alone).toMatchObject({ scored: 1 });

    const said = summarizeBenchmark(report);
    expect(said).toContain(`cut off          1 of 2 runs, which are not scored: the model service stopped answering before they were done. They used ${team.modelCalls} model calls and ${team.tokens} tokens`);
    expect(said).toContain("\n                 To do them later: --only discount\n");
    expect(said).toContain(`    the team         --      cut_off (model provider error for reviewer: ${LIMIT})`);
    // Said of one crew as well, and not at all where nothing was cut off.
    expect(summarizeBenchmark({ ...report, crews: ["team"], tasks: [team] })).toContain("Cut off   1 of 1 runs, which are not scored");
    expect(summarizeBenchmark({ ...report, crews: ["alone"], tasks: [one] })).not.toContain("Cut off");
  });

  it("scores a run that ended on a failed call when its code was final by then, and when its own request was at fault", async () => {
    const { tasks } = await fixture();
    const closing = await runBenchmark({ tasks, provider: service(shopScript(), (request) => (request.kind === "release_note" ? LIMIT : undefined)) });
    expect(closing.tasks[0]).toMatchObject({ status: "failed", reason: `model provider error for release: ${LIMIT}`, solved: true });
    const tooLong = "Ollama request failed (HTTP 400: prompt too long)";
    const own = await runBenchmark({ tasks, provider: service(shopScript(), (request) => (request.kind === "review" ? tooLong : undefined)) });
    expect(own.tasks[0]).toMatchObject({ status: "failed", reason: `model provider error for reviewer: ${tooLong}`, solved: false });
    expect(own.tasks[0]?.checks).toHaveLength(2);
  });

  it("stops when the model service has stopped answering, once it has had time to come back", async () => {
    const { tasks } = await fixture();
    // One agent alone asks once a run. The service misses two runs in a row and comes back, then misses three.
    const answers = [true, false, false, true, false, false, false, true, true];
    const waits: number[] = [];
    const done: number[] = [];
    const report = await runBenchmark({
      tasks,
      provider: service({ change_set: [alone()] }, (_, call) => (answers[call - 1] === true ? undefined : LIMIT)),
      crews: ["alone"],
      repeats: 9,
      sleep: async (ms) => void waits.push(ms),
      onResult: (result) => void done.push(result.round ?? 0),
    });
    expect(report.tasks.map((run) => run.status)).toEqual(["succeeded", "cut_off", "cut_off", "succeeded", "cut_off", "cut_off", "cut_off", "cut_off", "cut_off"]);
    // Nothing was asked of it after the seventh run, and the two never started are in the report all the same.
    expect(done).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(report.tasks[8]).toMatchObject({ round: 9, reason: "not started: the model service had stopped answering", checks: [], modelCalls: 0 });
    expect(report.summary).toMatchObject({ scored: 2, solved: 2, modelCalls: 2 });
    // A minute after each run it missed, but for the last: nothing is started after that one.
    expect(waits).toEqual([60_000, 60_000, 60_000, 60_000]);
  });

  it("does not stop for one outage that cuts off every run there is at the time", async () => {
    const { tasks } = await fixture();
    const during = async (missed: number): Promise<{ statuses: string[]; started: number }> => {
      let started = 0;
      const report = await runBenchmark({
        tasks,
        provider: service({ change_set: [alone()] }, (_, call) => (call <= missed ? LIMIT : undefined)),
        crews: ["alone"],
        repeats: 12,
        parallel: 4,
        sleep: async () => {},
        onResult: () => void (started += 1),
      });
      return { statuses: report.tasks.map((run) => run.status).sort(), started };
    };
    expect(await during(4)).toEqual({ statuses: [...Array(4).fill("cut_off"), ...Array(8).fill("succeeded")], started: 12 });
    // One that goes on after the wait is no short one, and the first run it cuts off after that ends the benchmark.
    const gone = await during(Infinity);
    expect(gone.statuses).toEqual(Array(12).fill("cut_off"));
    expect(gone.started).toBeLessThan(12);
  });

  it("tells a run the model service cut off by the reason a report kept for it", () => {
    const failed = (reason: string): boolean => cutOff({ status: "failed", reason });
    expect(failed(`model provider error for engineer: ${LIMIT}`)).toBe(true);
    expect(failed("model provider error for architect: Ollama returned an error: Internal Server Error")).toBe(true);
    expect(failed(`model provider error for security: ${LIMIT}`)).toBe(false);
    expect(failed("model provider error for developer-1: Ollama request failed (HTTP 413: too large)")).toBe(false);
    expect(failed("developer-1 did not produce a valid change_set in 3 attempts: reply is not valid JSON")).toBe(false);
    expect(failed("budget: reached the limit of 90 model calls")).toBe(false);
    expect(cutOff({ status: "succeeded" })).toBe(false);
    expect(cutOff({ status: "skipped", reason: "the starting project shop is not here" })).toBe(false);
    expect(cutOff({ status: "cut_off", reason: "not started: the model service had stopped answering" })).toBe(true);
  });

  it("refuses a task file that does not fit", async () => {
    const { root } = await fixture();
    await put(path.join(root, "bench/broken/task.json"), JSON.stringify({ id: "other", title: "x" }));
    await expect(loadBenchmark(path.join(root, "bench"), root)).rejects.toThrow(/broken.*not a valid benchmark task/);
  });
});
