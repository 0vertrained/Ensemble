import { describe, expect, it } from "vitest";
import { ScriptedProvider, Workspace, demoConfig, demoRequest, demoScript, runTeam, type RunEvent } from "@ensemble/core";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildDocument, cannotDo, changesNothing, inkOf, outcomeOf, statusLine, type Draft } from "../src/model/document.js";
import { handedOverEvents, keptEvents, oneAgentEvents, remarkEvents, smallEvents, startedAnewEvents } from "./small.js";

async function demoEvents(): Promise<RunEvent[]> {
  const workspace = await Workspace.open(await mkdtemp(path.join(tmpdir(), "ensemble-doc-")));
  const result = await runTeam({
    request: demoRequest,
    workspace,
    provider: new ScriptedProvider(demoScript()),
    config: demoConfig,
    approve: async () => ({ approved: true, by: "you" }),
  });
  return result.events;
}
const events = await demoEvents();
const upTo = (predicate: (e: RunEvent) => boolean) => events.slice(0, events.findIndex(predicate) + 1);

describe("the case file built from a run's events", () => {
  it("says which standing order started the run, and nothing where a person did", () => {
    expect(buildDocument(events)).not.toHaveProperty("by");
    const byItself = events.map((event) => (event.type === "run.started" ? { ...event, by: "Morning check" } : event));
    expect(buildDocument(byItself).by).toBe("Morning check");
    // A log from somewhere else can hold anything here. Only a name is taken.
    for (const odd of ["", 7, null]) expect(buildDocument(events.map((event) => (event.type === "run.started" ? ({ ...event, by: odd } as unknown as RunEvent) : event)))).not.toHaveProperty("by");
  });

  it("says when Aider did the run, as a benchmark's measure of the team against another harness", () => {
    expect(buildDocument(events)).not.toHaveProperty("harness");
    expect(buildDocument(events.map((event) => (event.type === "run.started" ? { ...event, harness: "aider" as const } : event))).harness).toBe("aider");
    expect(buildDocument(events.map((event) => (event.type === "run.started" ? ({ ...event, harness: "other" } as unknown as RunEvent) : event)))).not.toHaveProperty("harness");
  });

  it("says which roles a benchmark left off the team, and nothing for a whole team", () => {
    expect(buildDocument(events)).not.toHaveProperty("without");
    expect(buildDocument(events.map((event) => (event.type === "run.started" ? { ...event, without: ["reviewer" as const] } : event))).without).toEqual(["reviewer"]);
    expect(buildDocument(events.map((event) => (event.type === "run.started" ? { ...event, without: [] } : event)))).not.toHaveProperty("without");
  });

  it("says when one agent did the run alone, as a benchmark's measure of the team, and nothing for a team", () => {
    expect(buildDocument(events)).not.toHaveProperty("alone");
    expect(buildDocument(events.map((event) => (event.type === "run.started" ? { ...event, alone: true as const } : event))).alone).toBe(true);
    expect(buildDocument(events.map((event) => (event.type === "run.started" ? ({ ...event, alone: "yes" } as unknown as RunEvent) : event)))).not.toHaveProperty("alone");
  });

  it("says what the team said it cannot do, where the plan waits and where the work is finished", () => {
    // The scripted team can do all it is asked: nothing more is said.
    expect(cannotDo(buildDocument(events))).toEqual([]);
    const saying = (said: unknown): RunEvent[] => events.map((event) => (event.type === "artifact.accepted" && event.kind === "prd" ? { ...event, artifact: { ...(event.artifact as object), cannotDo: said } } : event));
    const short = saying([{ asked: "Search the web for the newest line", why: "Nobody on this team has web search." }]);
    const done = buildDocument(short);
    expect(cannotDo(done)).toEqual([{ asked: "Search the web for the newest line", why: "Nobody on this team has web search." }]);
    // Every check passed, and that is still not all that was asked.
    expect(statusLine(done)).toBe("Finished. Every check passed, and part of what you asked was not done.");
    const waiting = buildDocument(short.slice(0, short.findIndex((event) => event.type === "approval.requested") + 1));
    expect(statusLine(waiting)).toBe("Waiting for you to approve the plan. The team says it cannot do part of what you asked.");
    // A model wrote the requirements, and a log can hold anything. Only what has the shape is kept.
    expect(cannotDo(buildDocument(saying([{ asked: "Post it to the chat" }, { why: "no reason for nothing" }, { asked: "  " }, "all of it", null, 7])))).toEqual([{ asked: "Post it to the chat", why: "" }]);
    for (const odd of ["all of it", { asked: "x" }, null, 7]) expect(cannotDo(buildDocument(saying(odd)))).toEqual([]);
    expect(statusLine(buildDocument(saying("all of it")))).toBe("Finished. Every check passed.");
  });

  it("shows the finished run", () => {
    const doc = buildDocument(events);
    expect(doc).toMatchObject({ title: demoRequest.title, status: "succeeded", approval: { state: "signed", by: "you" } });
    expect(doc.prd?.acceptanceCriteria.length).toBeGreaterThan(0);
    expect(doc.architecture?.interfaces.length).toBeGreaterThan(0);
    expect(doc.tasks.map((t) => [t.id, t.state])).toEqual([["T-1", "landed"], ["T-2", "landed"], ["T-3", "landed"]]);
    expect(doc.stages).toMatchObject({ requirements: "done", design: "skipped", release: "done" });
    expect(doc.designSkipped).toBeTruthy();
    expect(doc.release?.title).toBeTruthy();
    expect(doc.testRuns.map((r) => r.passed)).toEqual([false, true]);
    // Each test run says whether it was shut in a sandbox; a log kept before that was recorded says nothing.
    const isolated = events.some((e) => e.type === "command.ran" && e.sandbox !== undefined && e.sandbox !== "none");
    expect(doc.testRuns.map((r) => r.isolated)).toEqual([isolated, isolated]);
    const older = events.map((e) => (e.type === "command.ran" ? (({ sandbox: _, ...rest }) => rest)(e) : e)) as RunEvent[];
    expect(buildDocument(older).testRuns.map((r) => r.isolated)).toEqual([undefined, undefined]);
    expect(doc.writing).toEqual([]);
    expect(doc.limits).toEqual({ maxModelCalls: demoConfig.budget?.maxModelCalls ?? 80, maxTokens: 2_000_000 });
    expect(statusLine(doc)).toBe("Finished. Every check passed.");
  });

  it("keeps every draft of a task, with what the reviewer said about each", () => {
    const doc = buildDocument(events);
    const reworked = doc.tasks.find((t) => t.drafts.length > 1);
    expect(reworked).toBeDefined();
    expect(reworked?.drafts[0]).toMatchObject({ n: 1, verdict: "sent_back" });
    expect(reworked?.drafts[0]?.findings.length).toBeGreaterThan(0);
    expect(reworked?.drafts.at(-1)?.verdict).toBe("approved");
    // A task sent back by the tests remembers why.
    expect(doc.tasks.some((t) => t.reopened.length > 0)).toBe(true);
    expect(doc.triage.length).toBeGreaterThan(0);
    expect(doc.sentBack.length).toBeGreaterThan(0);
  });

  it("can be rebuilt at any earlier moment, which is what replay is", () => {
    const waiting = buildDocument(upTo((e) => e.type === "approval.requested"));
    expect(waiting).toMatchObject({ status: "awaiting_approval", approval: { state: "waiting" } });
    expect(waiting.tasks.every((t) => t.state === "waiting")).toBe(true);
    expect(waiting.suite).toBeUndefined();
    expect(statusLine(waiting)).toBe("Waiting for you to approve the plan.");

    const firstDraft = buildDocument(upTo((e) => e.type === "artifact.accepted" && e.kind === "change_set"));
    expect(firstDraft.tasks.some((t) => t.state === "in_review" && t.drafts[0]?.verdict === undefined)).toBe(true);

    const start = buildDocument(events.slice(0, 3));
    expect(start.writing).toEqual([{ agent: "product-owner", ink: "po", kind: "prd" }]);
    expect(start.members).toEqual([{ ink: "po", badge: "PO", name: "Product owner", writing: "the requirements" }]);
    expect(statusLine(start)).toBe("Product owner is writing the requirements.");
    expect(buildDocument([]).status).toBe("running");
  });

  it("gives each agent its own ink and counts what was spent", () => {
    const doc = buildDocument(events);
    expect(doc.members.map((m) => m.badge)).toEqual(["PO", "Ar", "TL", "D1", "D2", "Rv", "QA", "Se", "Re"]);
    expect(inkOf("developer", "developer-1")).toBe("d1");
    expect(inkOf("developer", "developer-2")).toBe("d2");
    expect(inkOf("developer", "developer-3")).toBe("d1");
    expect(inkOf("tech_lead", "tech-lead")).toBe("tl");
    expect(doc.modelCalls).toBe(events.filter((e) => e.type === "model.responded").length);
    expect(doc.tokens).toBeGreaterThan(0);
  });

  it("says what the team was shown of its wiki", () => {
    expect(buildDocument(events).wiki).toBeUndefined();
    const shown = { type: "wiki.consulted", pages: [{ slug: "text-utilities", title: "Text utilities" }], of: 7, seq: 2, runId: "r", at: "2026-01-01T00:00:00Z" } as RunEvent;
    expect(buildDocument([events[0] as RunEvent, shown, ...events.slice(1)]).wiki).toEqual({ pages: [{ slug: "text-utilities", title: "Text utilities" }], of: 7 });
    // A newer log also says how each page was found, and whether the search could go by meaning.
    const found = { ...shown, pages: [{ slug: "text-utilities", title: "Text utilities", by: "meaning" }], meaning: true } as RunEvent;
    expect(buildDocument([events[0] as RunEvent, found, ...events.slice(1)]).wiki).toEqual({ pages: [{ slug: "text-utilities", title: "Text utilities", by: "meaning" }], of: 7, meaning: true });
  });

  it("says what was read of the project, and how its first build went", () => {
    expect(buildDocument(events).project).toBeUndefined();
    const at = { runId: "r", at: "2026-01-01T00:00:00Z" };
    const read = {
      type: "project.read",
      stack: "Rust (Cargo)",
      setup: { command: "cargo fetch", from: "stack" },
      build: "cargo test --no-run --offline",
      test: { command: "make test", from: "rules" },
      tests: { dir: "tests/", files: [], from: "stack", how: "integration tests" },
      ignore: ["target"],
      env: { CARGO_HOME: "{root}/.cargo-home" },
      rules: { path: "AGENTS.md", chars: 14_200, cut: true, more: 2 },
      passedOver: [{ kind: "setup", command: "docker compose up -d", why: "it is more than one of this project's own programs" }],
      seq: 2,
      ...at,
    } as RunEvent;
    const before = buildDocument([events[0] as RunEvent, read, ...events.slice(1)]).project;
    expect(before).toEqual({
      stack: "Rust (Cargo)",
      setup: { command: "cargo fetch", from: "stack" },
      test: { command: "make test", from: "rules" },
      tests: { dir: "tests/", files: [] },
      rules: { path: "AGENTS.md", chars: 14_200, cut: true, more: 2 },
      passedOver: [{ kind: "setup", command: "docker compose up -d", why: "it is more than one of this project's own programs" }],
      // The build is named as soon as the project is read, and has no result until it ends.
      build: { command: "cargo test --no-run --offline" },
    });
    const built = { type: "project.built", command: "cargo test --no-run --offline", exitCode: 101, timedOut: false, durationMs: 41_230, outputTail: "error[E0432]: unresolved import", sandbox: "bubblewrap", seq: 3, ...at } as RunEvent;
    expect(buildDocument([events[0] as RunEvent, read, built, ...events.slice(1)]).project?.build).toEqual({
      command: "cargo test --no-run --offline",
      passed: false,
      exitCode: 101,
      timedOut: false,
      durationMs: 41_230,
      output: "error[E0432]: unresolved import",
    });
    // A project nothing was recognised in still says what its work is checked with.
    const plain = { type: "project.read", test: { command: "npm test", from: "default" }, tests: { dir: "test/", files: [], from: "default" }, seq: 2, ...at } as RunEvent;
    expect(buildDocument([events[0] as RunEvent, plain, ...events.slice(1)]).project).toEqual({ test: { command: "npm test", from: "default" }, tests: { dir: "test/", files: [] }, passedOver: [] });
  });

  it("says what the map of the code held when the team began", () => {
    expect(buildDocument(events).codeMap).toBeUndefined();
    const mapped = { type: "code.mapped", files: 447, symbols: 1970, partial: true, seq: 2, runId: "r", at: "2026-01-01T00:00:00Z" } as RunEvent;
    expect(buildDocument([events[0] as RunEvent, mapped, ...events.slice(1)]).codeMap).toEqual({ files: 447, symbols: 1970, partial: true });
  });

  it("keeps what each role was told by the owner, as the run was given it", () => {
    expect(buildDocument(events).instructed).toBeUndefined();
    const told = { type: "roles.instructed", roles: { developer: "Keep functions short.", reviewer: "Ask for tests." }, seq: 2, runId: "r", at: "2026-01-01T00:00:00Z" } as RunEvent;
    expect(buildDocument([events[0] as RunEvent, told, ...events.slice(1)]).instructed).toEqual({ developer: "Keep functions short.", reviewer: "Ask for tests." });
  });

  it("says who works on a small job, and whose its plan and its tests are", async () => {
    // A run where the whole team was asked for says nothing of its size.
    expect(buildDocument(events).team).toBeUndefined();
    expect(buildDocument(events).planBy).toBeUndefined();
    const small = await smallEvents();
    const doc = buildDocument(small);
    expect(doc.team).toEqual({ size: "small", by: "harness", why: "its design changes one file and names one test file to prove it" });
    // The plan is the harness's, made from the design: one task, with the test among its files.
    expect(doc.planBy).toBe("harness");
    expect(doc.tasks.map((task) => [task.id, task.title, task.files, task.state])).toEqual([["T-1", "A slug helper", ["src/slug.mjs", "test/slug.test.mjs"], "landed"]]);
    expect(doc.tasks[0]?.drafts.at(-1)?.files.map((file) => file.path)).toEqual(["src/slug.mjs", "test/slug.test.mjs"]);
    // QA wrote no suite. The harness still ran the tests, and they passed.
    expect(doc.suite).toBeUndefined();
    expect(doc.testRuns.map((run) => run.passed)).toEqual([true]);
    expect(doc.stages.design).toBe("skipped");
    expect(doc.status).toBe("succeeded");
    // At the plan, before anything was written, the page already knew all of that.
    const waiting = buildDocument(small.slice(0, small.findIndex((event) => event.type === "approval.requested") + 1));
    expect(waiting).toMatchObject({ status: "awaiting_approval", planBy: "harness", team: { size: "small" } });
    expect(waiting.tasks).toHaveLength(1);
  });

  it("keeps the work of one agent that has the job to itself, and says whose it was", async () => {
    // A team that has the job from the start says nothing of one agent.
    expect(buildDocument(events)).not.toHaveProperty("one");
    const log = await oneAgentEvents();
    const until = (which: (event: RunEvent) => boolean) => buildDocument(log.slice(0, log.findIndex(which) + 1));
    const done = buildDocument(log);
    expect(done.team).toEqual({ size: "one", by: "harness", why: "its change had 2 lines in one file when it landed, tests not counted" });
    expect(done.one).toMatchObject({ state: "done", task: { title: "Add a slug helper", description: "slugify turns a title into a URL slug.", state: "landed", ink: "d1", files: ["src/slug.mjs", "test/slug.test.mjs"] } });
    // Both drafts are there, the first with what its reviewer said, and each with what the harness found when it tried it.
    expect(done.one?.task.drafts.map((draft) => [draft.n, draft.verdict, draft.sentBackBy, draft.trial?.passed])).toEqual([[1, "sent_back", "reviewer", true], [2, "approved", undefined, true]]);
    expect(done.one?.task.drafts[0]?.findings.map((finding) => finding.comment)).toEqual(["Say what a slug is."]);
    // There is nothing of a team's: no requirements, no plan, no tasks, and no stage of theirs that ran.
    expect(done.prd).toBeUndefined();
    expect(done.tasks).toEqual([]);
    expect(done.approval).toEqual({ state: "none" });
    expect(done.stages).toMatchObject({ requirements: "pending", planning: "pending", implementation: "pending", verification: "done", release: "pending" });
    expect(Object.keys(done.stages)).not.toContain("one_agent");
    expect(done.members.map((member) => member.ink)).toEqual(["d1", "rv"]);
    expect(statusLine(done)).toBe("Finished. Every check passed.");

    // While it goes, the page says who is at what.
    expect(until((event) => event.type === "agent.called").one).toMatchObject({ state: "working", task: { state: "writing" } });
    expect(statusLine(until((event) => event.type === "agent.called"))).toBe("Dev A is writing the change.");
    const trying = until((event) => event.type === "artifact.accepted" && event.kind === "change_set");
    expect(trying.one?.task.state).toBe("in_trial");
    expect(statusLine(trying)).toBe("The harness is trying the change on a copy of the project.");
    expect(statusLine(until((event) => event.type === "agent.called" && event.kind === "review"))).toBe("Reviewer is writing a review of the change.");
    expect(until((event) => event.type === "rework.requested").one?.task.state).toBe("reworking");
  });

  it("tells a draft that only its own tests fail from one that breaks the project, and says what its reviewer left to the owner", async () => {
    const log = await remarkEvents();
    const doc = buildDocument(log);
    const [first, second] = doc.one?.task.drafts ?? [];
    // Its reviewer let the first draft through, and it did not land: a test that came with it fails.
    expect(first).toMatchObject({ verdict: "sent_back", sentBackBy: "tests", findings: [], trial: { passed: false, before: "passed", onlyOwn: ["test/slug.test.mjs"] } });
    expect(second).toMatchObject({ verdict: "approved", trial: { passed: true } });
    expect(second?.trial).not.toHaveProperty("onlyOwn");
    expect(second).toMatchObject({ remarks: 1, findings: [{ comment: "Nobody has checked a title with accents." }, { severity: "minor" }] });
    expect(doc.remarks).toBe(1);
    // Why the first went back is known as soon as it does, which may be the last that the run says of it.
    expect(buildDocument(log.slice(0, log.findIndex((event) => event.type === "gate.evaluated") + 1)).one?.task.drafts[0]).toMatchObject({ verdict: "sent_back", sentBackBy: "tests" });
    // In a run that began before a finding had to show something, nothing is a remark.
    const before = log.map((event) => (event.type === "run.started" ? { ...event, shown: undefined } : event)) as RunEvent[];
    expect(buildDocument(before).one?.task.drafts[1]).not.toHaveProperty("remarks");
    expect(statusLine(doc)).toBe("Finished. Every check passed. The reviewer left one remark for you to judge.");
    expect(statusLine({ ...doc, remarks: 2, testsChanged: 1 })).toBe("Finished. Every check passed. One test file you already had was changed for it. The reviewer left 2 remarks for you to judge.");
    // What a reviewer holds a draft up with is no remark, and the page has what shows it.
    const held = buildDocument(await oneAgentEvents());
    expect(held).not.toHaveProperty("remarks");
    expect(held.one?.task.drafts[0]?.findings[0]?.shows).toBe("whoever reads the file finds no word on it");
  });

  it("tells a draft that a later one put right from one that was let through as it was", () => {
    const draft = (n: number, verdict?: "approved" | "sent_back", ...changed: string[]): Draft => ({
      n, seq: n, summary: "s", edits: [], files: changed.map((path) => ({ path, content: "" })), deletes: [], findings: [], ...(verdict === undefined ? {} : { verdict }),
    });
    const first = draft(1, "sent_back", "a.js");
    expect(outcomeOf(first, [first, draft(2, "approved", "a.js")])).toBe("Put right by a later draft");
    // Its author left it as it was, and the reviewer let it through.
    expect(outcomeOf(first, [first, draft(2, "approved")])).toBe("Let through as it was");
    expect(outcomeOf(first, [first, draft(2, "sent_back", "a.js"), draft(3, "approved")])).toBe("Put right by a later draft");
    expect(outcomeOf(first, [first, draft(2, "sent_back"), draft(3, "approved"), draft(4, "sent_back", "a.js")])).toBe("Let through as it was");
    // The one that was let through has remarks of the reviewer's, which may be the very things this was sent back for.
    const held: Draft = { ...first, sentBackBy: "reviewer" };
    expect(outcomeOf(held, [held, { ...draft(2, "approved", "a.js"), remarks: 1 }])).toBe("Let through later, with a remark");
    expect(outcomeOf(held, [held, draft(2, "sent_back", "a.js"), { ...draft(3, "approved", "a.js"), remarks: 2 }])).toBe("Let through later, with 2 remarks");
    expect(outcomeOf(held, [held, draft(2, "approved", "a.js")])).toBe("Put right by a later draft");
    // What the harness found is put right all the same, unless it still says it.
    const trial = { seq: 1, command: "npm test", passed: true, before: "passed" as const, timedOut: false, durationMs: 1, output: "" };
    const unrun: Draft = { ...first, sentBackBy: "harness", trial: { ...trial, unrun: { files: ["spec/a.js"] } } };
    expect(outcomeOf(unrun, [unrun, { ...draft(2, "approved", "a.js"), trial, remarks: 1 }])).toBe("Put right by a later draft");
    expect(outcomeOf(unrun, [unrun, { ...draft(2, "approved", "a.js"), trial: unrun.trial as NonNullable<Draft["trial"]> }])).toBe("Let through later all the same");
    // Its tests are run by now and hold nothing: what it was sent back for is put right, and that is something else.
    const hollow = { ...trial, unrun: { files: ["test/a.js"], passes: true as const } };
    expect(outcomeOf(unrun, [unrun, { ...draft(2, "approved", "a.js"), trial: hollow }])).toBe("Put right by a later draft");
    const empty: Draft = { ...unrun, trial: hollow };
    expect(outcomeOf(empty, [empty, { ...draft(2, "approved", "a.js"), trial: hollow }])).toBe("Let through later all the same");
    // Nothing has become of it yet, or what was let through came before it.
    expect(outcomeOf(first, [first, draft(2, "sent_back")])).toBeUndefined();
    expect(outcomeOf(first, [first, draft(2)])).toBeUndefined();
    expect(outcomeOf(draft(2, "sent_back"), [draft(1, "approved"), draft(2, "sent_back")])).toBeUndefined();
    expect([changesNothing(draft(1)), changesNothing(first), changesNothing({ edits: [], deletes: ["a.js"] })]).toEqual([true, false, false]);
  });

  it("has a draft that the harness went back to as the one that was read and landed, and says so of those it left for it", async () => {
    const log = await keptEvents();
    const drafts = buildDocument(log).one?.task.drafts ?? [];
    expect(drafts.map(({ n, verdict, sentBackBy, again }) => [n, verdict, sentBackBy, again?.draft])).toEqual([[1, "sent_back", "harness", undefined], [2, "sent_back", "harness", undefined], [3, "sent_back", "harness", undefined], [4, "approved", undefined, 1]]);
    const [first, second, third, last] = drafts as [Draft, Draft, Draft, Draft];
    expect(last).toMatchObject({ summary: first.summary, files: first.files, trial: { passed: true, unrun: first.trial?.unrun }, again: { draft: 1, why: "what came after it failed its trial, since the project's tests passed before the change and fail with it" } });
    // It was tried once more by then, and has that trial.
    expect(last.trial?.seq).toBeGreaterThan(last.seq);
    expect([first, second, third].map((draft) => outcomeOf(draft, drafts))).toEqual(["Let through later all the same", "Dropped for draft 1, which had passed", "Dropped for draft 1, which had passed"]);
    // Its reviewer has it before it, from the moment the harness goes back, and until that is over the trial it had passed.
    const until = buildDocument(log.slice(0, log.findIndex((event) => event.type === "draft.kept") + 1)).one?.task;
    expect([until?.state, until?.drafts.at(-1)?.verdict, until?.drafts.at(-1)?.trial]).toEqual(["in_review", undefined, first.trial]);
    // The log counts the drafts as they are shown here, with those that were gone back to. One that is not there is passed over.
    const [kept] = log.filter((event) => event.type === "draft.kept") as RunEvent[];
    const twice = buildDocument([...log.slice(0, -1), { ...(kept as object), draft: 4 } as RunEvent, { ...(kept as object), draft: 9 } as RunEvent]).one?.task.drafts ?? [];
    expect(twice.map(({ n, again }) => [n, again?.draft])).toEqual([[1, undefined], [2, undefined], [3, undefined], [4, 1], [5, 4]]);
  });

  it("tells tests that pass from tests that pass only as the work has them started, in each trial, at the end, and in one line", async () => {
    const doc = buildDocument(await startedAnewEvents());
    const altered = [{ path: "package.json", said: "had `test: node --test`, and has `test: node --test test/slug.test.mjs` now" }];
    const [first, second] = doc.one?.task.drafts ?? [];
    expect(first).toMatchObject({ verdict: "sent_back", sentBackBy: "harness", trial: { passed: false, timedOut: false, start: { altered, before: { passed: false, timedOut: false } } } });
    // What they printed as they were started before, which is what the draft was sent back for.
    expect(first?.trial?.start?.before?.output).toContain("leaves a title as it is");
    expect(first?.trial?.output).not.toContain("leaves a title as it is");
    expect(second).toMatchObject({ verdict: "approved", trial: { passed: false, start: { altered } } });
    // Its reviewer let that through, so nothing is held to the old way at the end, and what is said there is how many are left. Where nobody has, the run of the tests says how they ended.
    expect(doc.testRuns).toMatchObject([{ passed: true, start: { altered: [], still: { had: 1, runs: 0 } } }]);
    for (const nothing of ["before", "lost"]) expect(doc.testRuns[0]?.start).not.toHaveProperty(nothing);
    const ran = { type: "command.ran", seq: 1, runId: "r1", at: "2026-12-27T12:00:00.000Z", command: "npm test", exitCode: 0, timedOut: false, durationMs: 9, outputTail: "ok", start: altered } as unknown as RunEvent;
    expect(buildDocument([ran]).testRuns).toMatchObject([{ passed: true, start: { altered } }]);
    expect(buildDocument([{ ...ran, oldStart: { exitCode: 1, timedOut: false, durationMs: 9, outputTail: "not ok" } } as RunEvent]).testRuns).toMatchObject([{ passed: false, output: "ok", start: { before: { passed: false, timedOut: false, output: "not ok" } } }]);
    expect(buildDocument([{ ...ran, oldStart: { exitCode: 0, timedOut: false, durationMs: 9, outputTail: "ok" } } as RunEvent]).testRuns).toMatchObject([{ passed: true, start: { before: { passed: true } } }]);
    expect(doc.start).toEqual({ altered, before: "failed", still: { had: 1, runs: 0 } });
    expect(statusLine(doc)).toBe("Finished. Every check passed. It has your tests started another way than before, and started as before some of them fail. Of the one test you had, none is still run.");
    expect(statusLine({ ...doc, start: { altered, before: "passed" }, testsChanged: 1, remarks: 1 })).toBe(
      "Finished. Every check passed. One test file you already had was changed for it. It has your tests started another way than before. The reviewer left one remark for you to judge.",
    );
    // How many of them are run is told where that is not all, and is held against the work unless a reviewer let it through, whether or not they pass the old way.
    const still = { had: 12, runs: 10 };
    expect(buildDocument([{ ...ran, start: undefined, still, lost: true } as unknown as RunEvent]).testRuns).toMatchObject([{ passed: false, start: { altered: [], still, lost: true } }]);
    expect(buildDocument([{ ...ran, still, lost: true, oldStart: { exitCode: 0, timedOut: false, durationMs: 9, outputTail: "ok" } } as unknown as RunEvent]).testRuns[0]).toMatchObject({ passed: false, start: { altered, still, lost: true, before: { passed: true } } });
    expect(buildDocument([{ ...ran, still } as unknown as RunEvent]).testRuns[0]).toMatchObject({ passed: true, start: { altered, still } });
    expect(buildDocument([{ ...ran, start: undefined, still: { had: 12, runs: 12 } } as unknown as RunEvent]).testRuns[0]).not.toHaveProperty("start");
    // They fail the old way, and all of them are run the new way and count: that hides nothing, and is held against nothing.
    const needed = { ...ran, still: { had: 12, runs: 12 }, oldStart: { exitCode: 1, timedOut: false, durationMs: 9, outputTail: "not ok" }, startNeeded: true };
    expect(buildDocument([needed as unknown as RunEvent]).testRuns[0]).toMatchObject({ passed: true, start: { altered, before: { passed: false, needed: true } } });
    expect(statusLine({ ...doc, start: { altered, before: "needed" } })).toBe("Finished. Every check passed. It has your tests started another way than before.");
    expect(statusLine({ ...doc, start: { altered: [], still } })).toBe("Finished. Every check passed. Not all of your tests count with it. Of the 12 tests you had, 10 are still run.");
    // A run whose tests are started as they always were says nothing of it.
    const plain = buildDocument(await oneAgentEvents());
    expect(plain).not.toHaveProperty("start");
    expect(plain.testRuns[0]).not.toHaveProperty("start");
    expect(plain.one?.task.drafts[0]?.trial).not.toHaveProperty("start");
  });

  it("tells of tests that came with the work and are never run, in the trial of the draft, at the end, and in one line", async () => {
    const log = await oneAgentEvents();
    const unrun = { files: ["spec/slug.test.mjs"] };
    const doc = buildDocument(log.map((event) => (event.type === "trial.ran" || event.type === "command.ran" || event.type === "run.finished" ? { ...event, unrun } : event)));
    expect(doc.one?.task.drafts[0]?.trial).toMatchObject({ passed: true, unrun });
    expect(doc.testRuns).toMatchObject([{ passed: true, unrun }]);
    expect(doc.unrun).toEqual(unrun);
    expect(statusLine(doc)).toBe("Finished. Every check passed. The tests that this work brings in a file of its own are never run by the test command.");
    const plain = buildDocument(log);
    for (const one of [plain, plain.testRuns[0], plain.one?.task.drafts[0]?.trial]) expect(one).not.toHaveProperty("unrun");
  });

  it("tells whether they pass without the work, in the trial of the draft and at the end", async () => {
    const log = await oneAgentEvents();
    const files = ["test/slug.test.mjs"];
    // As the run itself found it: they do not, and that is as it should be.
    const doc = buildDocument(log);
    expect(doc.one?.task.drafts[0]?.trial).toMatchObject({ passed: true, held: { files } });
    expect(doc.testRuns).toMatchObject([{ passed: true, held: { files } }]);
    expect(statusLine(doc)).toBe("Finished. Every check passed.");
    const unrun = { files, passes: true as const };
    const none = buildDocument(log.map((event) => (event.type === "run.finished" ? { ...event, unrun } : event)));
    expect(statusLine(none)).toBe("Finished. Every check passed. The tests that this work brings in a file of its own pass without it as well.");
  });

  it("tells a command of an agent's own that failed from one that was not run", () => {
    const at = { runId: "r1", at: "2026-12-27T12:00:00.000Z" };
    const used = (seq: number, tool: string, ok: boolean, chars: number) => ({ type: "tool.used", role: "reviewer", agent: "reviewer", tool, target: "node --test", ok, chars, seq, ...at }) as unknown as RunEvent;
    expect(buildDocument([used(1, "run", true, 9), used(2, "run", false, 9), used(3, "run", false, 0), used(4, "read_file", false, 9)]).lookups.map(({ ok, failed }) => [ok, failed])).toEqual([[true, undefined], [false, true], [false, undefined], [false, undefined]]);
  });

  it("says why the job of one agent went to the team, and keeps what it wrote apart from the team's work", async () => {
    const log = await handedOverEvents();
    const doc = buildDocument(log);
    expect(doc.one).toMatchObject({ state: "team", by: "harness", why: "its reviewer still asked for changes after 2 rounds" });
    expect(doc.one?.task.drafts).toHaveLength(2);
    // None of it landed: the files that did are the team's, and so is the task they belong to.
    expect(doc.one?.task.state).not.toBe("landed");
    expect(doc.tasks.map((task) => [task.id, task.state, task.drafts.length])).toEqual([["T-1", "landed", 1]]);
    expect(doc.team).toMatchObject({ size: "small", by: "harness" });
    expect(doc.approval).toMatchObject({ state: "signed" });
  });

  it("keeps each time a model gave way to a backup, with whose call it was and what the service said", () => {
    expect(buildDocument(events).switches).toEqual([]);
    const at = { runId: "r", at: "2026-01-01T00:00:00Z" };
    const gave = { type: "model.switched", role: "developer", agent: "developer-2", kind: "change_set", subject: "T-2", from: "anthropic/claude-large", to: "glm-5.3", why: "Anthropic request failed after 3 attempts (HTTP 529: Overloaded)", seq: 3, ...at } as RunEvent;
    const doc = buildDocument([events[0] as RunEvent, gave, ...events.slice(1)]);
    expect(doc.switches).toEqual([{ seq: 3, agent: "developer-2", ink: "d2", from: "anthropic/claude-large", to: "glm-5.3", why: "Anthropic request failed after 3 attempts (HTTP 529: Overloaded)" }]);
    // The reply that follows is counted once, as any reply is: a switch is not a call of its own.
    expect(doc.modelCalls).toBe(buildDocument(events).modelCalls);
  });

  it("keeps what a role looked up in the wiki beside what it read in the repository", () => {
    const at = { runId: "r", at: "2026-01-01T00:00:00Z" };
    const looked = [
      { type: "tool.used", role: "product_owner", agent: "product-owner", tool: "wiki_search", target: "how tests are run", ok: true, chars: 120, seq: 3, ...at },
      { type: "tool.used", role: "product_owner", agent: "product-owner", tool: "wiki_read", target: "testing", ok: true, chars: 300, seq: 4, ...at },
    ] as RunEvent[];
    expect(buildDocument([events[0] as RunEvent, ...looked]).lookups).toMatchObject([
      { agent: "product-owner", tool: "wiki_search", target: "how tests are run", ok: true },
      { agent: "product-owner", tool: "wiki_read", target: "testing", ok: true },
    ]);
  });

  it("says plainly why a run stopped", () => {
    const failed = buildDocument([...events.slice(0, 5), { type: "run.finished", status: "escalated", reason: "tests were still failing after 2 fix round(s)", seq: 6, runId: "r", at: "2026-01-01T00:00:00Z" }]);
    expect(statusLine(failed)).toBe("Stopped. Tests were still failing after 2 fix round(s).");
    const byHand = buildDocument([...events.slice(0, 5), { type: "run.finished", status: "failed", reason: "stopped by you", cause: { kind: "stopped" }, seq: 6, runId: "r", at: "2026-01-01T00:00:00Z" }]);
    expect(statusLine(byHand)).toBe("Stopped by you.");
    expect(byHand.cause).toEqual({ kind: "stopped" });
  });

  it("shows a run that was picked up as going again, with what it lost and what it was given", () => {
    const limits = { maxModelCalls: 160, maxTokens: 500_000, maxCostUsd: 5, reviewRounds: 2, testRounds: 2 };
    const stamp = (body: object, seq: number): RunEvent => ({ ...body, seq, runId: "r", at: "2026-01-01T00:00:00Z" }) as RunEvent;
    const writing = upTo((e) => e.type === "agent.called" && e.kind === "change_set");
    const n = writing.length;
    const stopped = [...writing, stamp({ type: "run.finished", status: "failed", reason: "budget: reached the limit of 80 model calls", cause: { kind: "budget", limit: "calls" } }, n + 1)];
    expect(buildDocument(stopped)).toMatchObject({ status: "failed", cause: { kind: "budget", limit: "calls" }, writing: [] });

    const going = buildDocument([...stopped, stamp({ type: "run.resumed", by: "you", note: "Go on.", limits }, n + 2)]);
    expect(going.status).toBe("running");
    expect(going.reason).toBeUndefined();
    expect(going.cause).toBeUndefined();
    expect(going.writing).toEqual([]);
    expect(going.limits).toEqual({ maxModelCalls: 160, maxTokens: 500_000 });
    expect(going.resumes).toEqual([{ seq: n + 2, at: "2026-01-01T00:00:00Z", by: "you", note: "Go on." }]);

    // Cut off while the plan waited: it waits again, and nobody is shown writing a reply that was lost.
    const atGate = upTo((e) => e.type === "approval.requested");
    const back = buildDocument([...atGate, stamp({ type: "run.resumed", by: "restart", limits }, atGate.length + 1)]);
    expect(back).toMatchObject({ status: "awaiting_approval", approval: { state: "waiting" } });
    expect(statusLine(back)).toBe("Waiting for you to approve the plan.");

    // A security review that blocked the change is asked for again, so the page stops showing its verdict.
    const blocked = [...events.slice(0, -1).filter((e) => !(e.type === "artifact.accepted" && e.kind === "release_note")), stamp({ type: "artifact.accepted", role: "security", agent: "security", kind: "security_review", artifact: { verdict: "block", findings: [] } }, 900)];
    expect(buildDocument(blocked).security?.verdict).toBe("block");
    expect(buildDocument([...blocked, stamp({ type: "run.resumed", by: "you", limits, again: { kind: "security_review" } }, 901)]).security).toBeUndefined();
  });
});

describe("a change the harness tried, in the case file", () => {
  // A task's story as the log holds it: a draft the harness tried and sent back, and one that landed.
  const at = (seq: number, body: object): RunEvent => ({ runId: "r", seq, at: "2026-11-18T10:00:00.000Z", ...body }) as RunEvent;
  const story: RunEvent[] = [
    at(1, { type: "run.started", request: { title: "Move the cart", body: "" }, developers: 1, trial: true }),
    at(2, { type: "artifact.accepted", role: "tech_lead", agent: "tech-lead", kind: "task_plan", artifact: { tasks: [{ id: "T-1", title: "Move the cart", description: "", files: ["src/cart.js", "src/basket.js"], dependsOn: [], criteria: ["AC-1"] }] } }),
    at(3, { type: "task.assigned", taskId: "T-1", agent: "developer-1" }),
    at(4, { type: "artifact.accepted", role: "developer", agent: "developer-1", kind: "change_set", subject: "T-1", artifact: { taskId: "T-1", summary: "Move it", files: [{ path: "src/basket.js", content: "x" }], edits: [], deletes: ["src/cart.js"] } }),
    at(5, { type: "trial.ran", taskId: "T-1", agent: "developer-1", round: 1, command: "node --test", exitCode: 1, timedOut: false, durationMs: 800, outputTail: "not ok 1", sandbox: "bubblewrap", before: "passed" }),
    at(6, { type: "rework.requested", taskId: "T-1", source: "trial", round: 1, reasons: ["the project's tests passed before the change and fail with it"] }),
    at(7, { type: "artifact.accepted", role: "developer", agent: "developer-1", kind: "change_set", subject: "T-1", artifact: { taskId: "T-1", summary: "Move it, and keep the old name working", files: [{ path: "src/basket.js", content: "y" }], edits: [] } }),
    at(8, { type: "trial.ran", taskId: "T-1", agent: "developer-1", round: 2, command: "node --test", exitCode: 0, timedOut: false, durationMs: 700, outputTail: "ok 1", before: "passed" }),
    at(9, { type: "gate.evaluated", gate: "review", subject: "T-1", passed: true, detail: "approved" }),
    at(10, { type: "files.written", agent: "developer-1", paths: [], removed: ["src/cart.js"] }),
    at(11, { type: "commit.made", sha: "0a3e004f9ee950f788f2bfa57090a1a67e045805", message: "T-1: Move the cart", branch: "ensemble/r", taskId: "T-1" }),
    at(12, { type: "commit.made", sha: "8e994949b5366994d41bf2e53acae6c22982a19c", message: "Tests for Move the cart", branch: "ensemble/r" }),
  ];
  const until = (seq: number) => buildDocument(story.filter((event) => event.seq <= seq));

  it("says a draft is being tried before it is with the reviewer, where the run tries its drafts", () => {
    expect(until(4).tasks[0]?.state).toBe("in_trial");
    expect(until(5).tasks[0]?.state).toBe("in_review");
    // A log from before drafts were tried says nothing of it, and a draft goes straight to its review.
    const old = story.map((event) => (event.type === "run.started" ? ({ ...event, trial: undefined } as RunEvent) : event));
    expect(buildDocument(old.filter((event) => event.seq <= 4)).tasks[0]?.state).toBe("in_review");
  });

  it("keeps each draft's trial, and says it was the harness that sent a draft back", () => {
    const [first, second] = until(12).tasks[0]?.drafts ?? [];
    expect(first).toMatchObject({ n: 1, deletes: ["src/cart.js"], verdict: "sent_back", sentBackBy: "harness", trial: { passed: false, before: "passed", command: "node --test", output: "not ok 1", isolated: true } });
    expect(second).toMatchObject({ n: 2, deletes: [], verdict: "approved", trial: { passed: true, before: "passed" } });
    expect(second).not.toHaveProperty("sentBackBy");
    // Whether the trial was shut in is not known for a log that does not say.
    expect(second?.trial).not.toHaveProperty("isolated");
    expect(until(6).tasks[0]?.state).toBe("reworking");
  });

  it("counts a change that only takes a file away as landed", () => {
    expect(until(9).tasks[0]?.state).toBe("in_review");
    expect(until(10).tasks[0]?.state).toBe("landed");
  });

  it("keeps the commits the harness made, oldest first, with their branch", () => {
    expect(until(10).commits).toEqual([]);
    expect(until(12).commits.map((commit) => [commit.sha.slice(0, 7), commit.message, commit.branch, commit.taskId])).toEqual([
      ["0a3e004", "T-1: Move the cart", "ensemble/r", "T-1"],
      ["8e99494", "Tests for Move the cart", "ensemble/r", undefined],
    ]);
  });

  it("keeps the branch the owner had the work put on in their folder, which comes after the run's end and leaves the run as it ended", () => {
    const ended = [...story, at(13, { type: "run.finished", status: "succeeded" })];
    expect(buildDocument(ended)).not.toHaveProperty("home");
    const base = "f".repeat(40);
    const taken = buildDocument([...ended, at(14, { type: "branch.added", branch: "ensemble/r", base, commits: 2, by: "you" })]);
    expect(taken.home).toEqual({ branch: "ensemble/r", base, commits: 2 });
    expect(taken.status).toBe("succeeded");
    expect(taken.commits).toHaveLength(2);
  });

  it("keeps the pull request the owner had opened, which comes after the run's end and leaves the run as it ended", () => {
    const ended = [...story, at(13, { type: "run.finished", status: "succeeded" })];
    expect(buildDocument(ended)).not.toHaveProperty("pullRequest");
    const offered = buildDocument([...ended, at(14, { type: "pull_request.opened", repo: "rami/app", branch: "ensemble/r", number: 7, url: "https://github.com/rami/app/pull/7", draft: true, by: "you" })]);
    expect(offered.pullRequest).toEqual({ repo: "rami/app", number: 7, url: "https://github.com/rami/app/pull/7", draft: true });
    expect(offered.status).toBe("succeeded");
    expect(offered.commits).toHaveLength(2);
  });

  it("keeps when what came back on the draft was last read, and a push to a draft the run answered", () => {
    const ended = [...story, at(13, { type: "run.finished", status: "succeeded" })];
    const read = { type: "pull_request.read", repo: "rami/app", number: 7, url: "https://github.com/rami/app/pull/7", draft: true, by: "you" };
    const later = buildDocument([
      ...ended,
      at(14, { ...read, state: "open", said: 3, changes: 1, failing: 1, pending: 0 }),
      at(15, { ...read, state: "closed", said: 4, changes: 0, failing: 0, pending: 2 }),
    ]);
    // The last reading is the one that stands. Reading opens nothing, and leaves the run as it ended.
    expect(later.draftRead).toEqual({ at: "2026-11-18T10:00:00.000Z", state: "closed", said: 4, changes: 0, failing: 0, pending: 2 });
    expect(later).not.toHaveProperty("pullRequest");
    expect(later.status).toBe("succeeded");
    const pushed = buildDocument([...ended, at(14, { type: "pull_request.updated", repo: "rami/app", branch: "ensemble/r0", number: 7, url: "https://github.com/rami/app/pull/7", draft: true, commits: 2, by: "you" })]);
    expect(pushed.pullRequest).toEqual({ repo: "rami/app", number: 7, url: "https://github.com/rami/app/pull/7", draft: true, updated: true });
  });

  it("keeps where the plan's answer and a tool's answer were given, when that was not the app", () => {
    const answered = buildDocument([
      ...story.slice(0, 2),
      at(3, { type: "approval.requested", gate: "plan" }),
      at(4, { type: "approval.resolved", gate: "plan", approved: true, by: "you", via: "discord" }),
      at(5, { type: "tool.asked", ask: "a1", role: "developer", agent: "developer-1", server: "notes", tool: "create_note", arguments: "{}" }),
      at(6, { type: "tool.answered", ask: "a1", allowed: false, by: "you", via: "discord" }),
    ]);
    expect(answered.approval).toMatchObject({ state: "signed", by: "you", via: "discord" });
    expect(answered.answers).toMatchObject([{ tool: "create_note", allowed: false, by: "you", via: "discord" }]);
    // Given in the app, there is nothing to say about where.
    expect(buildDocument([...story.slice(0, 2), at(3, { type: "approval.resolved", gate: "plan", approved: true, by: "you" })]).approval).not.toHaveProperty("via");
  });

  it("says that the reviewer sent a draft back when it was the reviewer", () => {
    const reviewed = [...story.slice(0, 4), at(5, { type: "gate.evaluated", gate: "review", subject: "T-1", passed: false, detail: "1 finding(s)" })];
    expect(buildDocument(reviewed).tasks[0]?.drafts[0]).toMatchObject({ verdict: "sent_back", sentBackBy: "reviewer" });
  });
});

describe("a tool that waits for the person, in the case file", () => {
  /** One more event on the end of a log, stamped like the rest of it. */
  const and = (log: RunEvent[], ...more: object[]): RunEvent[] => [
    ...log,
    ...more.map((body, i) => ({ ...body, seq: log.length + i + 1, runId: log[0]?.runId ?? "r", at: "2026-11-17T10:00:00.000Z" }) as RunEvent),
  ];
  const working = upTo((e) => e.type === "agent.called" && e.kind === "change_set");
  const asked = { type: "tool.asked", ask: "a1", role: "developer", agent: "developer-1", server: "tracker", tool: "create_issue", arguments: '{\n "title": "Login fails"\n}' };

  it("is listed with exactly what would be sent, and is what the page says the run is waiting for", () => {
    const doc = buildDocument(and(working, asked));
    expect(doc.asks).toEqual([{ id: "a1", seq: working.length + 1, agent: "developer-1", ink: "d1", server: "tracker", tool: "create_issue", arguments: '{\n "title": "Login fails"\n}', at: "2026-11-17T10:00:00.000Z" }]);
    expect(doc.status).toBe("running");
    expect(statusLine(doc)).toBe("Waiting for you: Dev A wants to use the tool create_issue.");
    const two = buildDocument(and(working, asked, { ...asked, ask: "a2", role: "qa", agent: "qa", tool: "close_issue" }));
    expect(statusLine(two)).toBe("Waiting for you: Dev A wants to use the tool create_issue, and 1 more tool waits.");
  });

  it("stops waiting once it is answered, and keeps the answer", () => {
    const yes = buildDocument(and(working, asked, { type: "tool.answered", ask: "a1", allowed: true, by: "you" }));
    expect(yes.asks).toEqual([]);
    expect(yes.answers).toMatchObject([{ agent: "developer-1", ink: "d1", server: "tracker", tool: "create_issue", allowed: true, by: "you" }]);
    expect(statusLine(yes)).not.toContain("Waiting for you");
    const no = buildDocument(and(working, asked, { type: "tool.answered", ask: "a1", allowed: false, by: "nobody" }));
    expect(no.answers).toMatchObject([{ allowed: false, by: "nobody" }]);
    // An answer to a question the log does not hold changes nothing.
    expect(buildDocument(and(working, { type: "tool.answered", ask: "zz", allowed: true, by: "you" })).answers).toEqual([]);
  });

  it("is not left waiting by a run that ended or was picked up again: whoever asked has gone", () => {
    expect(buildDocument(and(working, asked, { type: "run.finished", status: "failed", reason: "stopped by you", cause: { kind: "stopped" } })).asks).toEqual([]);
    const limits = { maxModelCalls: 80, maxTokens: 2_000_000, maxCostUsd: 5, reviewRounds: 2, testRounds: 2 };
    expect(buildDocument(and(working, asked, { type: "run.resumed", by: "restart", limits })).asks).toEqual([]);
  });

  it("counts what was looked up on the web and what a connected tool was used for among what the harness did", () => {
    const doc = buildDocument(and(working, { type: "tool.used", role: "developer", agent: "developer-1", tool: "web_search", target: "mock timers", ok: true, chars: 120 }, { type: "tool.used", role: "developer", agent: "developer-1", tool: "mcp", target: "tracker.search_issues", ok: true, chars: 40 }));
    expect(doc.lookups.slice(-2).map((lookup) => `${lookup.ink} ${lookup.tool} ${lookup.target}`)).toEqual(["d1 web_search mock timers", "d1 mcp tracker.search_issues"]);
  });
});
