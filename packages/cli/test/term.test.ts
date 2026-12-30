import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ScriptedProvider, Skills, Wiki, demoRequest, demoScript, detectSandbox, heldSaid as heldByCore, oldWaySaid as oldWayByCore, startedSaid as startedByCore, stillSaid as saidByCore, unrunTold as unrunByCore, type RunEvent, type ScriptedReply } from "@ensemble/core";
import { ChatManager, Notifier, OutsideAccess, Owner, RunManager, SettingsStore, StandingOrders, startUiServer, type RunSummary, type UiServer } from "@ensemble/server";
import { ApiError, Clean, Client, Flow, Terminal, ago, eventLine, heldSaid, oldWaySaid, plain, readKept, readRun, serverAddress, standing, startedSaid, stillInShort, unrunTold, whereItIs, wrap, writeKept, type Io } from "../src/term.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL_SERVER = path.join(HERE, "..", "..", "server", "test", "fixtures", "tool-server.mjs");
const PASSWORD = "a long enough password";

const closing: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  await Promise.all(closing.splice(0).map((close) => close()));
});

async function until<T>(read: () => Promise<T | undefined | false> | T | undefined | false, what: string, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await read();
    if (found !== undefined && found !== false) return found;
    if (Date.now() > end) throw new Error(`waited too long for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

/** What stands in for the screen and the keyboard: everything written is kept, and questions are answered from a list. */
function desk(answers: string[] = [], more: Partial<Io> = {}) {
  const written: string[] = [];
  const asked: string[] = [];
  const io: Io = {
    write: (text) => void written.push(text),
    ask: async (question) => {
      asked.push(question);
      return answers.shift() ?? "";
    },
    secret: async (question) => {
      asked.push(question);
      return answers.shift() ?? "";
    },
    columns: () => 80,
    styled: false,
    interactive: true,
    ...more,
  };
  return {
    io,
    asked,
    answers,
    /** Everything written since the last time this was asked. */
    take: (): string => written.splice(0).join(""),
  };
}

interface Boot {
  chat?: ScriptedReply[];
  script?: Record<string, ScriptedReply[]>;
  signIn?: boolean;
  port?: number;
  dataDir?: string;
  /** More files of the sample project. */
  files?: Record<string, string>;
}

async function boot(options: Boot = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "ensemble-term-test-"));
  const dataDir = options.dataDir ?? path.join(root, "data");
  const notes = path.join(root, "notes");
  await mkdir(path.join(notes, "src"), { recursive: true });
  await mkdir(dataDir, { recursive: true });
  await writeFile(path.join(notes, "README.md"), "# Notes\nA small project.\n");
  await writeFile(path.join(notes, "src", "notes.js"), "export const count = (notes) => notes.length;\n");
  for (const [file, content] of Object.entries(options.files ?? {})) {
    await mkdir(path.dirname(path.join(notes, file)), { recursive: true });
    await writeFile(path.join(notes, file), content);
  }
  const webRoot = path.join(root, "web");
  await mkdir(webRoot, { recursive: true });
  await writeFile(path.join(webRoot, "index.html"), '<meta name="ensemble-token" content="__ENSEMBLE_TOKEN__"><div id="root"></div>');

  const store = await SettingsStore.open(dataDir);
  const sandbox = await detectSandbox({ mode: "off" });
  const provider = new ScriptedProvider({ ...demoScript(), ...(options.chat === undefined ? {} : { chat: options.chat }), ...options.script }, { chunkChars: 7, delayMs: 0 });
  const wiki = await Wiki.open(path.join(dataDir, "wiki"));
  const skills = await Skills.open(path.join(dataDir, "skills"));
  const outside = new OutsideAccess({ store, dataDir, webKey: () => undefined, sandbox: async () => sandbox });
  const manager = new RunManager({ dataDir, wiki, samples: { notes }, sandbox, provider: () => provider, defaultModel: "app-model", dailyTokens: () => 0, demoPace: { chunkChars: 400, delayMs: 0 }, outside: (request) => outside.forRun(request) });
  const chats = new ChatManager({ dataDir, wiki, skills, runs: manager, outside, model: () => "test-model", provider: () => provider });
  const notify = new Notifier({ store, fetch: (async () => new Response("{}")) as unknown as typeof fetch });
  const orders = await StandingOrders.open({ dataDir, manager });
  const owner = options.signIn === true ? await Owner.open(dataDir) : undefined;
  if (owner !== undefined && !owner.configured) await owner.choose(PASSWORD);
  const open = (): Promise<UiServer> =>
    startUiServer({ manager, chats, wiki, skills, outside, orders, notify, webRoot, commit: "abc1234", ...(owner === undefined ? { requireSignIn: false } : { owner }), ...(options.port === undefined ? {} : { port: options.port }) });
  let server = await open();
  closing.push(async () => {
    for (const run of await manager.list()) if (run.live) manager.stop(run.id);
    await until(async () => (await manager.list()).every((run) => !run.live), "the runs to stop");
    await outside.close();
    await server.close();
  });
  const post = (route: string, body: unknown = {}): Promise<Response> =>
    fetch(`${server.url}${route}`, { method: "POST", headers: { "content-type": "application/json", "x-ensemble-token": server.token }, body: JSON.stringify(body) });
  return {
    root,
    dataDir,
    notes,
    manager,
    wiki,
    orders,
    provider,
    post,
    get url(): string {
      return server.url;
    },
    /** Stop the app and start it again at the same address, as an update does. Its page token is a new one. */
    restart: async (): Promise<void> => {
      const port = Number(new URL(server.url).port);
      await server.close();
      server = await startUiServer({ manager, chats, wiki, skills, outside, orders, notify, webRoot, commit: "def5678", port, ...(owner === undefined ? { requireSignIn: false } : { owner }) });
    },
    waits: (id: string): Promise<RunSummary> => until(async () => ((await manager.summary(id)).status === "awaiting_approval" ? manager.summary(id) : undefined), "the plan"),
    over: (id: string): Promise<RunSummary> => until(async () => (!(await manager.summary(id)).live ? manager.summary(id) : undefined), "the run to end"),
  };
}

const event = (body: object): RunEvent => ({ seq: 1, runId: "r1", at: "2026-11-17T12:00:00Z", ...body }) as RunEvent;

describe("what the terminal prints", () => {
  it("keeps nothing of an escape sequence, whole or broken in two", () => {
    expect(plain("plain words")).toBe("plain words");
    expect(plain("a\u001b[31mred\u001b[0m b")).toBe("ared b");
    // The window's title, set two ways, and a link.
    expect(plain("x\u001b]0;gone\u0007y")).toBe("xy");
    expect(plain("x\u001b]0;gone\u001b\\y")).toBe("xy");
    expect(plain("\u001b]8;;https://evil.example\u0007click\u001b]8;;\u0007")).toBe("click");
    // The eight-bit forms of the same, and a carriage return that would write over a line.
    expect(plain("a\u009b31mb\u009d0;t\u009cc")).toBe("abc");
    expect(plain("first line\rsecond")).toBe("first linesecond");
    expect(plain("tab\tand\nline")).toBe("tab\tand\nline");
    expect(plain("bell\u0007 null\u0000 del\u007f")).toBe("bell null del");
    // Marks that reorder a line's letters, which can make a question read as its opposite.
    expect(plain("allow ‮gnihton‬?")).toBe("allow gnihton?");
    // A string that never ends does not swallow what follows for ever: it stops at the line's end, or after
    // 513 characters, which here are the "0;" and 511 of the x's.
    expect(plain("a\u001b]0;never ended\nnext line")).toBe("a\nnext line");
    expect(plain(`a\u001b]0;${"x".repeat(600)}z`)).toBe(`a${"x".repeat(600 - 511)}z`);
    expect(plain(undefined)).toBe("");
    expect(plain(42)).toBe("42");

    // In pieces: the half in one piece and the half in the next are both dropped.
    const clean = new Clean();
    expect(["one \u001b", "[3", "1mtwo\u001b]0;ti", "tle\u0007 three"].map((piece) => clean.feed(piece)).join("")).toBe("one two three");
  });

  it("folds text at words, to a width, and keeps how a line begins", () => {
    expect(wrap("one two three four five", 9)).toBe("one two three four\nfive");
    expect(wrap("aaaa bbbb cccc dddd eeee ffff gggg", 24)).toBe("aaaa bbbb cccc dddd eeee\nffff gggg");
    expect(wrap("    code that is laid out with spaces before it", 30)).toBe("    code that is laid out with\n    spaces before it");
    expect(wrap("first\n\nsecond", 40, "  ")).toBe("  first\n\n  second");
    expect(wrap("a-word-with-no-space-in-it-at-all-and-far-too-long", 20)).toBe("a-word-with-no-space-in-it-at-all-and-far-too-long");
  });

  it("writes text that arrives in pieces a whole word at a time", () => {
    const out: string[] = [];
    const flow = new Flow((text) => void out.push(text), 24);
    for (const piece of ["The qu", "ick brown fox ju", "mps over the la", "zy dog.\n\n    const a", " = 1;\nDone."]) flow.write(piece);
    expect(flow.end()).toBe(true);
    expect(out.join("")).toBe("  The quick brown fox\n  jumps over the lazy\n  dog.\n\n      const a = 1;\n  Done.\n");
    // Nothing written, nothing said.
    expect(new Flow(() => {}, 40).end()).toBe(false);
  });

  it("says how long ago, and how a run stands", () => {
    const now = new Date("2026-11-17T12:00:00Z");
    expect(ago("2026-11-17T11:59:40Z", now)).toBe("just now");
    expect(ago("2026-11-17T11:15:00Z", now)).toBe("45 min ago");
    expect(ago("2026-11-17T07:00:00Z", now)).toBe("5 h ago");
    expect(ago("2026-11-10T07:00:00Z", now)).toBe("Nov 10");
    expect(standing({ status: "awaiting_approval", live: true, asks: 0 })).toBe("NEEDS YOU");
    expect(standing({ status: "running", live: true, asks: 1 })).toBe("NEEDS YOU");
    expect(standing({ status: "running", live: true, asks: 0 })).toBe("RUNNING");
    // A plan that was waiting when the app stopped waits for nobody until the run is picked up.
    expect(standing({ status: "awaiting_approval", live: false, asks: 0 })).toBe("INTERRUPTED");
    expect(standing({ status: "succeeded", live: false, asks: 0 })).toBe("DONE");
    expect(standing({ status: "rejected", live: false, asks: 0 })).toBe("SENT BACK");
    expect(standing({ status: "failed", live: false, asks: 0 })).toBe("STOPPED");
  });

  it("puts a run's events into lines, with nothing a model wrote left able to act", () => {
    expect(eventLine(event({ type: "run.started", request: { title: "Add \u001b[31mcodes", body: "" }, developers: 2, by: "Morning check" }))?.text).toBe('Started by the standing order "Morning check": Add codes');
    // A benchmark's run by one agent alone says so, wherever its log is read.
    expect(eventLine(event({ type: "run.started", request: { title: "Add codes", body: "" }, developers: 1, alone: true }))?.text).toBe("Started, one agent alone: Add codes");
    // So does a run Aider did, and a team that a benchmark ran without some of its roles.
    expect(eventLine(event({ type: "run.started", request: { title: "Add codes", body: "" }, developers: 1, harness: "aider" }))?.text).toBe("Started, by Aider: Add codes");
    expect(eventLine(event({ type: "run.started", request: { title: "Add codes", body: "" }, developers: 2, without: ["tech_lead", "qa"] }))?.text).toBe("Started, without the tech lead and the QA engineer: Add codes");
    // The job of one agent goes by no number: there is one, and it is all of it.
    expect(eventLine(event({ type: "stage.started", stage: "one_agent" }))).toEqual({ text: "One agent has the job first, and a reviewer reads what it does", loud: true });
    expect(eventLine(event({ type: "task.assigned", taskId: "T-0", agent: "developer-1" }))?.text).toBe("  the job goes to developer-1");
    expect(eventLine(event({ type: "agent.called", role: "developer", agent: "developer-1", kind: "change_set", subject: "T-0", attempt: 1 }))?.text).toBe("  developer-1 is writing the change");
    expect(eventLine(event({ type: "artifact.accepted", role: "reviewer", agent: "reviewer", kind: "review", subject: "T-0", artifact: {} }))?.text).toBe("  reviewer handed in a review of the change");
    expect(eventLine(event({ type: "trial.ran", taskId: "T-0", agent: "developer-1", round: 1, command: "node --test", exitCode: 0, timedOut: false, durationMs: 900, outputTail: "", before: "passed" }))?.text).toMatch(/^  the harness tried the change at a desk: node --test passed/);
    expect(eventLine(event({ type: "team.sized", size: "one", by: "harness", why: "its change had 13 lines in 2 files when it landed, tests not counted" }))?.text).toBe("  a job for one agent and a reviewer: its change had 13 lines in 2 files when it landed, tests not counted");
    // Read off its log, it is with that agent until its change has landed, or until the job goes to the team.
    const began = event({ type: "run.started", request: { title: "Add codes", body: "" }, developers: 2, first: true });
    expect(readRun([began])).toMatchObject({ one: "working" });
    expect(readRun([began, event({ type: "team.sized", size: "one", by: "harness", why: "its change had 13 lines" })])).toMatchObject({ one: "done", team: { size: "one" } });
    const went = readRun([began, event({ type: "handed.over", by: "agent", why: "it needs a screen" })]);
    expect(went.one).toBeUndefined();
    expect(went.wentToTheTeam).toBe("it needs a screen");
    expect(eventLine(event({ type: "handed.over", by: "agent", why: "It needs\na screen.\u001b[2J" }))).toEqual({ text: "The job goes to the team: the one agent says It needs a screen.", loud: true });
    expect(eventLine(event({ type: "stage.started", stage: "planning" }))).toEqual({ text: "Stage: planning", loud: true });
    expect(eventLine(event({ type: "agent.called", role: "tech_lead", agent: "tech-lead", kind: "task_plan", attempt: 2 }))?.text).toBe("  tech-lead is writing the plan (attempt 2)");
    expect(eventLine(event({ type: "tool.used", role: "developer", agent: "developer-1", tool: "read_file", target: "src/a.js\r\nFAKE LINE", ok: true, chars: 10 }))?.text).toBe("  developer-1 read src/a.js FAKE LINE");
    // What was asked of the map of the code is said in the words a person would use for it.
    const looked = (tool: string, target: string, ok = true) => eventLine(event({ type: "tool.used", role: "developer", agent: "developer-1", tool, target, ok, chars: 10 }))?.text;
    expect(looked("outline", "src/cart.js")).toBe("  developer-1 read the outline of src/cart.js");
    expect(looked("find_symbol", "applyDiscount")).toBe("  developer-1 looked up applyDiscount");
    expect(looked("find_code", "where a price is rounded", false)).toBe("  developer-1 searched the code for where a price is rounded (nothing shown)");
    // The harness looked this up by itself.
    expect(looked("find_tests", "the 2 tests nearest to the design")).toBe("  developer-1 was shown the 2 tests nearest to the design");
    expect(eventLine(event({ type: "command.ran", command: "node --test", exitCode: 1, timedOut: false, durationMs: 1234, outputTail: "" }))?.text).toBe("  ran node --test: failed (exit 1), 1.2 s");
    // What the map of the code holds, and that it is part of the project when it is.
    expect(eventLine(event({ type: "code.mapped", files: 447, symbols: 1970, partial: false }))?.text).toBe("  the team has a map of the code: 447 files, 1,970 definitions");
    expect(eventLine(event({ type: "code.mapped", files: 1, symbols: 1, partial: true }))?.text).toBe("  the team has a map of the code: 1 file, 1 definition. That is part of the project, which is larger than the map holds");
    // What was read of the project, in one line. Where a command came from is said when it is not the usual one.
    const tests = { dir: "tests/", files: [], from: "stack" as const };
    expect(eventLine(event({ type: "project.read", stack: "Rust (Cargo)", setup: { command: "cargo fetch", from: "stack" }, build: "cargo test --no-run --offline", test: { command: "cargo test --offline", from: "stack" }, tests }))?.text).toBe(
      "  the project is Rust (Cargo): installed with cargo fetch, tested with cargo test --offline",
    );
    expect(
      eventLine(event({ type: "project.read", stack: "Go", test: { command: "make test", from: "rules" }, tests, rules: { path: "AGENTS.md\u001b[2J", chars: 900, cut: false, more: 0 } }))?.text,
    ).toBe("  the project is Go: tested with make test (from AGENTS.md). Its AGENTS.md is shown to the team");
    expect(eventLine(event({ type: "project.read", stack: "Node (npm)", setup: { command: "npm ci", from: "stack" }, test: { command: "npm run check\r\nFAKE", from: "you" }, tests }))?.text).toBe(
      "  the project is Node (npm): installed with npm ci, tested with npm run check FAKE (typed)",
    );
    expect(eventLine(event({ type: "project.read", test: { command: "npm test", from: "default" }, tests: { dir: "test/", files: [], from: "default" } }))?.text).toBe(
      "  nothing in the project says what it is built with: tested with npm test, the app's own command",
    );
    const built = { type: "project.built" as const, command: "cargo test --no-run --offline", timedOut: false, durationMs: 41_230, outputTail: "" };
    expect(eventLine(event({ ...built, exitCode: 0 }))?.text).toBe("  built once before the team began: cargo test --no-run --offline passed, 41.2 s");
    expect(eventLine(event({ ...built, exitCode: 101 }))?.text).toBe("  built once before the team began: cargo test --no-run --offline failed (exit 101), 41.2 s. The run goes on from a project that is not built");
    expect(eventLine(event({ ...built, exitCode: null, timedOut: true }))?.text).toBe("  built once before the team began: cargo test --no-run --offline ran out of time, 41.2 s. The run goes on from a project that is not built");
    // What the harness tried at a desk, what it sent back for it, what a change took away, and what it recorded.
    expect(eventLine(event({ type: "trial.ran", taskId: "T-2", agent: "developer-1", round: 1, command: "node --test", exitCode: 1, timedOut: false, durationMs: 2100, outputTail: "", before: "passed" }))?.text).toBe("  the harness tried T-2 at a desk: node --test failed (exit 1), 2.1 s");
    expect(eventLine(event({ type: "trial.ran", taskId: "T-2", agent: "developer-1", round: 2, command: "node --test", exitCode: 0, timedOut: false, durationMs: 900, outputTail: "", before: "failed" }))?.text).toBe("  the harness tried T-2 at a desk: node --test passed, and was failing before it, 0.9 s");
    expect(eventLine(event({ type: "rework.requested", taskId: "T-2", source: "trial", round: 1, reasons: ["the project's tests passed before the change and fail with it"] }))?.text).toBe("  T-2 goes back after the harness tried it, round 1: the project's tests passed before the change and fail with it");
    expect(eventLine(event({ type: "files.written", agent: "developer-1", paths: ["src/basket.js"], removed: ["src/cart.js"] }))?.text).toBe("  developer-1 wrote src/basket.js, and removed src/cart.js");
    expect(eventLine(event({ type: "files.written", agent: "developer-1", paths: [], removed: ["src/old.js"] }))?.text).toBe("  developer-1 removed src/old.js");
    expect(eventLine(event({ type: "commit.made", sha: "0a3e004f9ee950f788f2bfa57090a1a67e045805", message: "T-1: Add the about\u001b[31m command", branch: "ensemble/run-1", taskId: "T-1" }))?.text).toBe("  recorded as 0a3e004 on ensemble/run-1: T-1: Add the about command");
    // What a person had done to a finished run is loud, and an address in it can do nothing to the screen.
    expect(eventLine(event({ type: "branch.added", branch: "ensemble/run-1\u001b[2J", base: "0a3e004f9ee950f788f2bfa57090a1a67e045805", commits: 3, by: "you" }))).toEqual({
      text: "The run's work was put on the branch ensemble/run-1 in your folder, 3 commits on top of 0a3e004.",
      loud: true,
    });
    expect(eventLine(event({ type: "pull_request.opened", repo: "rami/app", branch: "ensemble/run-1", number: 7, url: "https://github.com/rami/app/pull/7\u001b[2J", draft: true, by: "you" }))).toEqual({
      text: "A draft pull request was opened on rami/app, number 7: https://github.com/rami/app/pull/7",
      loud: true,
    });
    const read = { type: "pull_request.read", repo: "rami/app", number: 7, url: "https://github.com/rami/app/pull/7", state: "open", draft: true, changes: 1, by: "you" } as const;
    expect(eventLine(event({ ...read, said: 3, failing: 1, pending: 2 }))?.text).toBe("  read pull request 7: open, 3 things said, 1 failing check, 2 checks still running");
    expect(eventLine(event({ ...read, state: "merged", said: 1, failing: 0, pending: 0 }))?.text).toBe("  read pull request 7: merged, 1 thing said, 0 failing checks");
    expect(eventLine(event({ type: "pull_request.updated", repo: "rami/app", branch: "ensemble/run-1", number: 7, url: "https://github.com/rami/app/pull/7\u001b[2J", draft: true, commits: 2, by: "you" }))).toEqual({
      text: "2 commits pushed to pull request 7 on rami/app: https://github.com/rami/app/pull/7",
      loud: true,
    });
    // An answer says where it was given, when that was not the app itself.
    expect(eventLine(event({ type: "approval.resolved", gate: "plan", approved: true, by: "you" }))?.text).toBe("  The plan was approved by you.");
    expect(eventLine(event({ type: "approval.resolved", gate: "plan", approved: false, by: "you", note: "Split it.", via: "discord" }))?.text).toBe("  The plan was sent back by you, from Discord.");
    expect(eventLine(event({ type: "tool.answered", ask: "a1", allowed: true, by: "you", via: "discord" }))?.text).toBe("  Allowed by you, from Discord.");
    expect(eventLine(event({ type: "gate.evaluated", gate: "plan_approval", passed: true, detail: "ok" }))?.text).toBe("  plan approval: passed");
    expect(eventLine(event({ type: "approval.requested", gate: "plan" }))).toEqual({ text: "The plan is ready, and waits for you. /plan reads it.", loud: true });
    expect(eventLine(event({ type: "run.finished", status: "failed", reason: "budget exhausted" }))).toEqual({ text: "Stopped: budget exhausted", loud: true });
    expect(eventLine(event({ type: "run.finished", status: "succeeded" }))?.text).toBe("Finished. Every check passed.");
    // The team said it could not do part of the request: said where the plan waits, and again at the end.
    expect(eventLine(event({ type: "approval.requested", gate: "plan", cannotDo: 1 }))?.text).toBe("The plan is ready, and waits for you. The team says it cannot do part of what was asked. /plan reads it.");
    expect(eventLine(event({ type: "run.finished", status: "succeeded", cannotDo: 1 }))?.text).toBe("Finished. Every check passed. Part of what was asked was not done: /plan says which.");
    // The plan changes tests the project has, and the finished work did. Both are said where the owner answers, and where they read the end.
    expect(eventLine(event({ type: "approval.requested", gate: "plan", outdated: 1 }))?.text).toBe("The plan is ready, and waits for you. It changes tests you have, in 1 test file. /plan reads it.");
    expect(eventLine(event({ type: "approval.requested", gate: "plan", cannotDo: 1, outdated: 2 }))?.text).toBe(
      "The plan is ready, and waits for you. The team says it cannot do part of what was asked. It changes tests you have, in 2 test files. /plan reads it.",
    );
    expect(eventLine(event({ type: "run.finished", status: "succeeded", testsChanged: 1 }))?.text).toBe("Finished. Every check passed. 1 test file you already had was changed for it.");
    expect(eventLine(event({ type: "run.finished", status: "succeeded", testsChanged: 3 }))?.text).toBe("Finished. Every check passed. 3 test files you already had were changed for it.");
    expect(eventLine(event({ type: "run.finished", status: "succeeded", remarks: 1 }))?.text).toBe("Finished. Every check passed. The reviewer left 1 remark for you to judge: /run reads it.");
    expect(eventLine(event({ type: "run.finished", status: "succeeded", testsChanged: 1, remarks: 2 }))?.text).toBe(
      "Finished. Every check passed. 1 test file you already had was changed for it. The reviewer left 2 remarks for you to judge: /run reads them.",
    );
    const own = { type: "trial.ran", taskId: "T-0", agent: "developer-1", round: 1, command: "node --test", exitCode: 1, timedOut: false, durationMs: 900, outputTail: "", before: "passed", onlyOwn: ["test/a.test.js\u001b[2J"] };
    expect(eventLine(event(own))?.text).toBe("  the harness tried the change at a desk: node --test failed (exit 1), 0.9 s. It fails only for its own test files: test/a.test.js");
    // Tests that are started another way with the work: where, and how those the project had end once they are started as before.
    const start = [{ path: "package.json\u001b[2J", said: "had `test: node --test`, and has `test: true` now" }];
    const failed = { exitCode: 1, timedOut: false, durationMs: 80, outputTail: "" };
    expect(eventLine(event({ ...own, exitCode: 0, onlyOwn: undefined, start }))?.text).toBe("  the harness tried the change at a desk: node --test passed, 0.9 s. It has your tests started another way, in package.json");
    expect(eventLine(event({ ...own, exitCode: 0, onlyOwn: undefined, start, oldStart: failed }))?.text).toBe("  the harness tried the change at a desk: node --test passed, 0.9 s. It has your tests started another way, in package.json. Started as before, they fail");
    expect(eventLine(event({ ...own, exitCode: 0, onlyOwn: undefined, start: start.map((one) => ({ ...one, landed: true })) }))?.text).toBe("  the harness tried the change at a desk: node --test passed, 0.9 s. Earlier work has your tests started another way, in package.json");
    const ran = { type: "command.ran", command: "npm test", exitCode: 0, timedOut: false, durationMs: 900, outputTail: "", start };
    expect(eventLine(event({ ...ran, oldStart: { ...failed, exitCode: 0 } }))?.text).toBe("  ran npm test: passed, 0.9 s. With your tests started as before the work, they pass as well");
    expect(eventLine(event({ ...ran, oldStart: { ...failed, exitCode: 0, timedOut: true } }))?.text).toBe("  ran npm test: passed, 0.9 s. With your tests started as before the work, they fail");
    expect(eventLine(event({ type: "run.finished", status: "succeeded", start: { altered: start, before: "passed" } }))?.text).toBe("Finished. Every check passed. It has your tests started another way than before: /run says how.");
    expect(eventLine(event({ type: "run.finished", status: "succeeded", start: { altered: start, before: "failed" } }))?.text).toBe(
      "Finished. Every check passed. It has your tests started another way than before, and started as before some of them fail: /run says how.",
    );
    // And how many of them are run, where that is not all, or one that fails does not count.
    const [fewer, unfelt] = [{ had: 12, runs: 10 }, { had: 1, runs: 1, unfelt: "test/a.test.js\u001b[2J" }];
    expect(eventLine(event({ ...own, exitCode: 0, onlyOwn: undefined, still: fewer, lost: true }))?.text).toBe("  the harness tried the change at a desk: node --test passed, 0.9 s. Of the 12 tests you had, 10 are still run");
    expect(eventLine(event({ ...own, exitCode: 0, onlyOwn: undefined, start, oldStart: failed, still: fewer }))?.text).toMatch(/in package\.json\. Started as before, they fail\. Of the 12 tests you had, 10 are still run$/);
    expect(eventLine(event({ ...own, exitCode: 0, onlyOwn: undefined, still: { had: 12, runs: 12 } }))?.text).toBe("  the harness tried the change at a desk: node --test passed, 0.9 s");
    expect(eventLine(event({ ...ran, still: unfelt }))?.text).toBe("  ran npm test: passed, 0.9 s. The one test you had is still run, and one that fails does not count any more");
    expect(eventLine(event({ type: "run.finished", status: "succeeded", start: { altered: [], still: fewer } }))?.text).toBe("Finished. Every check passed. Not all of your tests count with it. Of the 12 tests you had, 10 are still run. /run says more.");
    // They fail the old way, and that hides nothing.
    expect(eventLine(event({ ...own, exitCode: 0, onlyOwn: undefined, start, oldStart: failed, startNeeded: true }))?.text).toMatch(/in package\.json\. Started as before, the command fails, which hides none of them$/);
    expect(eventLine(event({ ...ran, oldStart: failed, startNeeded: true }))?.text).toBe("  ran npm test: passed, 0.9 s. With your tests started as before the work, the command fails, which hides none of them");
    expect(eventLine(event({ type: "run.finished", status: "succeeded", start: { altered: start, before: "needed" } }))?.text).toBe("Finished. Every check passed. It has your tests started another way than before: /run says how.");
    // Tests of its own that are never run.
    const unrun = { files: ["spec/a.test.js\u001b[2J"] };
    expect(eventLine(event({ ...own, exitCode: 0, onlyOwn: undefined, unrun }))?.text).toBe("  the harness tried the change at a desk: node --test passed, 0.9 s. The tests that this work brings in spec/a.test.js are never run by the test command");
    expect(eventLine(event({ ...ran, unrun }))?.text).toBe("  ran npm test: passed, 0.9 s. The tests that this work brings in spec/a.test.js are never run by the test command");
    expect(eventLine(event({ type: "run.finished", status: "succeeded", unrun }))?.text).toBe("Finished. Every check passed. It brings tests that are never run: /run says which.");
    // A draft that had passed, and that the harness went back to.
    const kept = { type: "draft.kept", taskId: "T-0", agent: "developer-1", draft: 1, why: "the tests fail with what came after it\u001b[2J" };
    expect(eventLine(event(kept))?.text).toBe("  the harness goes back to draft 1 of the change, which had passed: the tests fail with what came after it");
    // Those that pass without the work as well, and those of which some do not, as it should be.
    const passes = { ...unrun, passes: true as const };
    expect(eventLine(event({ ...own, exitCode: 0, onlyOwn: undefined, unrun: passes }))?.text).toMatch(/ passed, 0\.9 s\. The tests that this work brings in spec\/a\.test\.js pass without it as well$/);
    expect(eventLine(event({ type: "run.finished", status: "succeeded", unrun: passes }))?.text).toBe("Finished. Every check passed. It brings tests that pass without it as well: /run says which.");
    for (const one of [{ ...own, exitCode: 0, onlyOwn: undefined }, ran]) expect(eventLine(event({ ...one, oldCode: { ...unrun, exitCode: 1, outputTail: "not ok" } }))?.text).toMatch(/ passed, 0\.9 s\. At least one of the tests that this work brings in spec\/a\.test\.js fails without it, as it should be$/);
    for (const files of [["a"], ["a", "b", "c", "d"]]) {
      for (const one of [{ files }, { files, passes: true as const }]) expect(unrunTold(one)).toBe(unrunByCore(one));
      expect(heldSaid({ files })).toBe(heldByCore({ files }));
    }
    // The file stands alone, and says it as the others do.
    for (const [had, runs] of [[1, 0], [1, 1], [2, 0], [2, 1], [12, 2], [12, 12]] as const) {
      for (const more of [{}, { atMost: true as const }, { packages: true as const }, { unfelt: "a.js" }, { unfelt: "a.js", files: 2 }, { silent: true as const, unfelt: "a.js", files: 9 }, { tables: true as const }, { short: { files: ["a.js"], had: 1, runs: 0 } }, { short: { files: ["a.js", "b.js", "c.js", "d.js"], had: 9, runs: 1 } }]) {
        expect(`${stillInShort({ had, runs, ...more })}${whereItIs({ had, runs, ...more })}`, `${runs} of ${had}`).toBe(saidByCore({ had, runs, ...more }, "you had"));
      }
    }
    for (const altered of [[], start]) {
      expect(startedSaid({ altered })).toBe(startedByCore({ altered }, "your"));
      for (const before of [undefined, "passed", "failed", "needed"] as const) expect(oldWaySaid({ altered, ...(before === undefined ? {} : { before }) }), before).toBe(oldWayByCore({ altered, ...(before === undefined ? {} : { before }) }));
    }
    // A command of an agent's own that failed was run all the same.
    const used = (ok: boolean, chars: number) => eventLine(event({ type: "tool.used", role: "reviewer", agent: "reviewer", tool: "run", target: "node try.mjs", ok, chars }))?.text;
    expect([used(true, 9), used(false, 9), used(false, 0)]).toEqual(["  reviewer ran node try.mjs", "  reviewer ran node try.mjs (it failed)", "  reviewer ran node try.mjs (nothing shown)"]);
    // QA's change to them, which the log keeps under a name that is no task's.
    expect(eventLine(event({ type: "agent.called", role: "qa", agent: "qa", kind: "test_update", attempt: 1 }))?.text).toBe("  qa is writing the change to the project's own tests");
    expect(eventLine(event({ type: "agent.called", role: "reviewer", agent: "reviewer", kind: "review", subject: "tests", attempt: 1 }))?.text).toBe("  reviewer is writing a review of the change to the project's own tests");
    expect(eventLine(event({ type: "gate.evaluated", gate: "review", subject: "tests", passed: true, detail: "ok" }))?.text).toBe("  review of the change to the project's own tests: passed");
    expect(eventLine(event({ type: "gate.evaluated", gate: "review", subject: "T-1", passed: true, detail: "ok" }))?.text).toBe("  review for T-1: passed");
    expect(eventLine(event({ type: "rework.requested", taskId: "tests", source: "review", round: 1, reasons: ["say what the total is"] }))?.text).toBe("  the change to the project's own tests goes back after review, round 1: say what the total is");
    const tried = { type: "update.tried", file: "test/cart.test.js\u001b[2J", round: 1, command: "node --test", exitCode: 1, timedOut: false, durationMs: 340, outputTail: "" };
    expect(eventLine(event(tried))?.text).toBe("  the harness ran test/cart.test.js, as QA changed it, on the project as it was: it fails there, as it should, 0.3 s");
    expect(eventLine(event({ ...tried, exitCode: 0 }))?.text).toBe("  the harness ran test/cart.test.js, as QA changed it, on the project as it was: it passes there, so it shows nothing new, 0.3 s");
    expect(eventLine(event({ ...tried, exitCode: null, timedOut: true }))?.text).toContain("it came to no answer");
    expect(
      eventLine(event({ type: "trial.ran", taskId: "T-1", agent: "developer-1", round: 1, command: "node --test", exitCode: 0, timedOut: false, durationMs: 900, outputTail: "", before: "passed", asBefore: ["test/cart.test.js"] }))?.text,
    ).toBe("  the harness tried T-1 at a desk: node --test passed, 0.9 s, with test/cart.test.js as before the run");
    const waits = { type: "trial.ran", taskId: "T-1", agent: "developer-1", round: 1, command: "node --test", exitCode: 0, timedOut: false, durationMs: 900, outputTail: "", before: "passed", leftOut: ["test/cart.test.js\u001b[2J"] };
    expect(eventLine(event(waits))?.text).toBe("  the harness tried T-1 at a desk: node --test passed, 0.9 s, without test/cart.test.js, which waits for another task");
    expect(eventLine(event({ ...waits, exitCode: 1, before: "failed", leftOut: [], unfinished: ["test/cart.test.js"] }))?.text).toBe("  the harness tried T-1 at a desk: node --test failed (exit 1), and was failing before it, 0.9 s, and test/cart.test.js waits for another task");
    // Which roles were given the owner's standing instructions, as a person names them, and nothing of what they say.
    expect(eventLine(event({ type: "roles.instructed", roles: { developer: "Keep functions short.", reviewer: "Ask for tests." } }))?.text).toBe("  your standing instructions went to the developers and the code reviewer");
    expect(eventLine(event({ type: "roles.instructed", roles: { qa: "x", security: "y", release: "z" } }))?.text).toBe("  your standing instructions went to the QA engineer, the security reviewer and the release engineer");
    // Who works on the job, and why, where the team is sized to it. A small job's plan is the harness's own.
    expect(eventLine(event({ type: "team.sized", size: "small", by: "harness", why: "its design changes 2 files and names one test file to prove it" }))?.text).toBe(
      "  a small job, for one developer and a reviewer: its design changes 2 files and names one test file to prove it",
    );
    expect(eventLine(event({ type: "team.sized", size: "small", by: "you", why: "the short path was asked for" }))?.text).toBe("  a small job, for one developer and a reviewer: the short path was asked for");
    expect(eventLine(event({ type: "team.sized", size: "whole", by: "harness", why: "its design changes 7 files\u001b[31m" }))?.text).toBe("  a job for the whole team: its design changes 7 files");
    const made = { tasks: [{ id: "T-1", title: "slugify", description: "d", files: ["src/a.js", "test/a.test.js"], dependsOn: [], criteria: ["AC-1"] }] };
    expect(eventLine(event({ type: "plan.made", plan: made }))?.text).toBe("  the harness made the plan from the design: 1 task");
    // The many small events of a run are not lines.
    expect(eventLine(event({ type: "model.responded", role: "qa", agent: "qa", model: "m", inputTokens: 1, outputTokens: 1, costUsd: 0 }))).toBeUndefined();
  });

  it("reads the plan and the tools that wait out of a run's events", () => {
    const plan = { tasks: [{ id: "T-1", title: "slugify", description: "d", files: ["src/a.js"], dependsOn: [], criteria: [] }] };
    const asked = { type: "tool.asked", ask: "a1", role: "developer", agent: "developer-1", server: "tracker", tool: "create_issue", arguments: "{}" };
    const events = [event({ type: "run.started", request: { title: "T", body: "B" }, developers: 1 }), event({ type: "artifact.accepted", role: "tech_lead", agent: "tech-lead", kind: "task_plan", artifact: plan }), event({ type: "approval.requested", gate: "plan" })];
    expect(readRun(events)).toMatchObject({ title: "T", body: "B", plan: plan.tasks, planWaits: true, asks: [], cannotDo: [] });
    expect(readRun(events).team).toBeUndefined();
    // A small job's plan is in the log as the harness's, and is read the same, with who works on the job.
    const small = [event({ type: "run.started", request: { title: "T", body: "B" }, developers: 1 }), event({ type: "team.sized", size: "small", by: "harness", why: "its design changes one file" }), event({ type: "plan.made", plan }), event({ type: "approval.requested", gate: "plan" })];
    expect(readRun(small)).toMatchObject({ plan: plan.tasks, planWaits: true, team: { size: "small", by: "harness", why: "its design changes one file" } });
    // What the team said it cannot do is read out of the requirements. Only what has the shape is kept: a log can hold anything.
    const prd = { cannotDo: [{ asked: "Search the web", why: "Nobody here can." }, { asked: 7 }, "nothing", { asked: "Post it to the chat" }] };
    expect(readRun([event({ type: "artifact.accepted", role: "product_owner", agent: "product-owner", kind: "prd", artifact: prd }), ...events]).cannotDo).toEqual([
      { asked: "Search the web", why: "Nobody here can." },
      { asked: "Post it to the chat", why: "" },
    ]);
    expect(readRun([event({ type: "artifact.accepted", role: "product_owner", agent: "product-owner", kind: "prd", artifact: { cannotDo: "all of it" } })]).cannotDo).toEqual([]);
    expect(readRun([...events, event({ type: "approval.resolved", gate: "plan", approved: true, by: "you" }), event(asked)])).toMatchObject({ planWaits: false, asks: [{ id: "a1", agent: "developer-1", tool: "create_issue" }] });
    expect(readRun([...events, event(asked), event({ type: "tool.answered", ask: "a1", allowed: false, by: "you" })]).asks).toEqual([]);
    // A question from before the run stopped waits for nobody once the run has been picked up again.
    expect(readRun([...events, event(asked), event({ type: "run.resumed", by: "restart", limits: {} })]).asks).toEqual([]);
    // The tests the project has that the design says the request makes untrue. A team without QA changes none of them, unless a small job's developer does.
    const out = { file: "test/cart.test.js", tests: ["total adds up"], criterion: "AC-1", why: "It expects cents." };
    const design = (outdated: unknown) => event({ type: "artifact.accepted", role: "architect", agent: "architect", kind: "architecture", artifact: { approach: "a", outdated } });
    expect(readRun([...events, design([out])]).outdated).toEqual([out]);
    expect(readRun([...events, design([out, null, "all", { file: 7, tests: ["x"] }, { file: "a.test.js", tests: ["b", 7] }])]).outdated).toEqual([out, { file: "a.test.js", tests: ["b", "7"], criterion: "", why: "" }]);
    for (const odd of [undefined, null, "all of them", {}]) expect(readRun([...events, design(odd)]).outdated).toEqual([]);
    const without = event({ type: "run.started", request: { title: "T", body: "B" }, developers: 1, without: ["qa", "reviewer"] });
    expect(readRun([without, design([out])])).toMatchObject({ outdated: [], without: ["qa", "reviewer"] });
    expect(readRun([without, design([out]), event({ type: "team.sized", size: "small", by: "harness", why: "w" })]).outdated).toEqual([out]);
    expect(readRun([])).toEqual({ title: "", body: "", planWaits: false, asks: [], cannotDo: [], outdated: [], remarks: [], without: [] });
    // What a reviewer let work through with and had made more of than a minor point: its last word on each piece of work.
    const review = (subject: string, findings: unknown) => event({ type: "artifact.accepted", role: "reviewer", agent: "reviewer", kind: "review", subject, artifact: { verdict: "request_changes", findings } });
    const gate = (subject: string, passed: boolean) => event({ type: "gate.evaluated", gate: "review", subject, passed, detail: "" });
    const doubt = { severity: "major", file: "src/a.js", comment: "Nobody has checked it." };
    const once = { severity: "blocker", comment: "No test has two codes.", shows: "two could both count" };
    const began = event({ type: "run.started", request: { title: "T", body: "" }, developers: 1, shown: true });
    expect(readRun([began, review("T-1", [once]), gate("T-1", false), review("T-1", [doubt, once, { severity: "minor", comment: "A name." }, null, { severity: "major" }]), gate("T-1", true)]).remarks).toEqual([
      { file: "src/a.js", comment: "Nobody has checked it." },
      { comment: "No test has two codes.", shows: "two could both count" },
    ]);
    // Nothing of work that was sent back, such as that of an agent whose job went to the team, of QA's change to the project's tests, or of what has another shape.
    expect(readRun([began, review("T-0", [doubt]), gate("T-0", false), review("T-1", []), gate("T-1", true), review("T-2", "all of it"), gate("T-2", true), review("tests", [doubt]), gate("tests", true)]).remarks).toEqual([]);
    expect(readRun([review("T-1", [doubt]), gate("T-1", true)]).remarks).toEqual([]);
  });

  it("takes an address as it is typed, and keeps a session where only this account can read it", async () => {
    expect(serverAddress("ensemble:4317")).toBe("http://ensemble:4317");
    expect(serverAddress(" https://ensemble.tail1234.ts.net/some/page?x=1 ")).toBe("https://ensemble.tail1234.ts.net");
    expect(serverAddress("http://100.64.0.1:4317/")).toBe("http://100.64.0.1:4317");
    expect(serverAddress("not an address at all")).toBeUndefined();
    expect(serverAddress("ftp://ensemble")).toBeUndefined();

    const file = path.join(await mkdtemp(path.join(tmpdir(), "ensemble-term-kept-")), "ensemble", "terminal.json");
    expect(await readKept(file)).toEqual({});
    await writeKept(file, { server: "http://ensemble:4317", sessions: { "http://ensemble:4317": "ensemble_session=abc" } });
    expect(await readKept(file)).toEqual({ server: "http://ensemble:4317", sessions: { "http://ensemble:4317": "ensemble_session=abc" } });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    await writeFile(file, "{ not json");
    expect(await readKept(file)).toEqual({});
  });

  it("stands alone: the file imports nothing but Node, so it can be handed out by itself", async () => {
    const source = await readFile(path.join(HERE, "..", "src", "term.ts"), "utf8");
    const imports = [...source.matchAll(/^import\s+(type\s+)?[^;]*?from\s+"([^"]+)";/gm)].map((found) => ({ typeOnly: found[1] !== undefined, from: found[2] ?? "" }));
    expect(imports.length).toBeGreaterThan(5);
    // What the compiler erases may come from anywhere. What is left when the file runs is Node's own.
    expect(imports.filter((one) => !one.typeOnly && !one.from.startsWith("node:"))).toEqual([]);
    expect(source).not.toMatch(/\brequire\(|\bimport\(/);
  });
});

describe("the terminal app against a running app", () => {
  it("signs in with the owner's password, keeps the session, and is turned away without it", async () => {
    const app = await boot({ signIn: true });
    // Nobody at the keyboard and no password given: it says what to do, and asks nothing.
    const alone = desk([], { interactive: false });
    await expect(new Terminal(new Client(app.url), alone.io).enter()).rejects.toThrow("The app asks for the owner's password, and nobody is here to type it.");
    expect(alone.asked).toEqual([]);

    // A wrong password, then the right one.
    const me = desk(["not the password", PASSWORD]);
    const kept: string[] = [];
    const client = new Client(app.url);
    const terminal = new Terminal(client, me.io, { onSession: (cookie) => void kept.push(cookie) });
    await terminal.enter();
    expect(me.asked).toEqual(["The owner's password: ", "The owner's password: "]);
    expect(me.take()).toBe("That is not the password.\n");
    expect(client.cookie).toMatch(/^ensemble_session=[A-Za-z0-9_-]{40,}$/);
    expect(kept).toEqual([client.cookie]);
    // The password itself is nowhere in what was written or kept.
    expect(JSON.stringify(kept)).not.toContain(PASSWORD);
    await terminal.command("runs", []);
    expect(me.take()).toBe("There are no runs yet. /start demo starts one that costs nothing.\n");

    // The kept session is enough the next time. A made-up one is asked for the password again.
    const again = desk();
    await new Terminal(new Client(app.url, { cookie: client.cookie }), again.io).command("runs", []);
    expect(again.asked).toEqual([]);
    const forged = desk([PASSWORD]);
    await new Terminal(new Client(app.url, { cookie: `ensemble_session=${"A".repeat(43)}` }), forged.io).command("runs", []);
    expect(forged.asked).toEqual(["The owner's password: "]);

    // A script gives the password instead of a person. A wrong one is not tried three times.
    const script = desk([], { interactive: false });
    await new Terminal(new Client(app.url), script.io, { password: PASSWORD }).command("status", []);
    expect(script.take()).toContain("Version  abc1234");
    await expect(new Terminal(new Client(app.url), desk([], { interactive: false }).io, { password: "wrong" }).enter()).rejects.toThrow("That is not the password.");

    // Signing out ends the session with the app, and the next thing asks again.
    await terminal.command("signout", []);
    expect(kept.at(-1)).toBe("");
    expect(client.cookie).toBe("");
    me.answers.push(PASSWORD);
    await terminal.command("runs", []);
    expect(me.asked).toHaveLength(3);
  });

  it("starts the demo, follows it to its plan, reads the plan, and approves it only on a yes", async () => {
    const app = await boot();
    const me = desk();
    const terminal = new Terminal(new Client(app.url), me.io, { now: () => new Date() });
    await terminal.command("start", ["demo"]);
    expect(me.take()).toBe("Started the demo. /watch follows it.\n");

    // Watching comes back when the run needs its person.
    const waiting = await terminal.watch(undefined);
    expect(waiting).toMatchObject({ status: "awaiting_approval", live: true });
    const watched = me.take();
    expect(watched).toContain(demoRequest.title);
    expect(watched).toContain("It waits for you: /plan, then /approve or /sendback <why>.");

    await terminal.command("runs", []);
    const listed = me.take();
    expect(listed).toBe(` 1  NEEDS YOU      Add text utilities: slugify and truncate\n${" ".repeat(19)}just now, demo\n`);

    await terminal.command("plan", ["1"]);
    const plan = me.take();
    expect(plan).toContain("T-1  slugify");
    expect(plan).toContain("      Files: src/slugify.mjs");
    expect(plan).toContain("Files: src/index.mjs. After T-1, T-2.");
    // The last line is folded to the screen's width, so it is read here without its line breaks.
    expect(plan.replace(/\s+/g, " ")).toContain("It waits for you. /approve lets the team write the code. /sendback <why> ends the run.");

    // Anything but a yes leaves the plan waiting.
    me.answers.push("");
    await terminal.command("approve", []);
    expect(me.asked.at(-1)).toBe('Approve the plan of "Add text utilities: slugify and truncate", 3 tasks? The team starts writing code. [y/N] ');
    expect(me.take()).toBe("Left as it is.\n");
    expect((await app.manager.list())[0]).toMatchObject({ status: "awaiting_approval" });

    me.answers.push("y");
    await terminal.command("approve", []);
    expect(me.take()).toBe("Approved. /watch follows the team.\n");
    const done = await terminal.watch("1");
    expect(done).toMatchObject({ status: "succeeded", live: false });
    const end = me.take();
    expect(end).toContain("Finished. Every check passed.");
    expect(end).toContain("  ran node --test");

    await terminal.command("run", []);
    const after = me.take();
    expect(after).toContain("DONE  demo, started just now");
    expect(after).toMatch(/\d+ model calls, [\d,]+ tokens\./);
    expect(after.replace(/\s+/g, " ")).toContain("Stages so far: requirements, architecture, planning, implementation, verification, security, release.");
    // Nothing is waiting any more.
    await expect(terminal.command("approve", [])).rejects.toThrow("has no plan waiting for an answer.");
    await terminal.command("asks", []);
    expect(me.take()).toBe('No tool of "Add text utilities: slugify and truncate" waits for an answer.\n');
  });

  it("sends a plan back with the reason, stops a run on a yes, and picks one up again", async () => {
    const app = await boot();
    const me = desk();
    const terminal = new Terminal(new Client(app.url), me.io);
    await terminal.command("start", ["demo"]);
    const [run] = await app.manager.list();
    await app.waits(run?.id ?? "");
    await expect(terminal.command("sendback", [])).rejects.toThrow("Say why, so the team knows what should change: /sendback <why>");
    await terminal.command("sendback", ["Split", "the", "first", "task."]);
    expect(await app.over(run?.id ?? "")).toMatchObject({ status: "rejected" });
    expect((await app.manager.events(run?.id ?? "")).find((found) => found.type === "approval.resolved")).toMatchObject({ approved: false, note: "Split the first task." });
    me.take();

    // Started over, stopped by a yes, and picked up with a note for the team.
    await terminal.command("again", ["1"]);
    expect(me.take()).toBe('Started "Add text utilities: slugify and truncate" over, as a new run. /watch follows it.\n');
    const second = (await app.manager.list())[0];
    await app.waits(second?.id ?? "");
    me.answers.push("no");
    await terminal.command("stop", []);
    expect(me.take()).toBe("Left going.\n");
    me.answers.push("yes");
    await terminal.command("stop", []);
    expect(me.take()).toBe("Stopped. /continue picks it up where it stopped.\n");
    await app.over(second?.id ?? "");
    await expect(terminal.command("stop", [second?.id ?? ""])).rejects.toThrow("is not going.");
    await terminal.command("continue", [second?.id ?? "", "Keep", "it", "small."]);
    expect(me.take()).toBe('Picked up "Add text utilities: slugify and truncate" where it stopped. /watch follows it.\n');
    expect((await app.manager.events(second?.id ?? "")).find((found) => found.type === "run.resumed")).toMatchObject({ by: "you", note: "Keep it small." });

    // A number that is not in the list, and a command that is not one.
    await expect(terminal.command("run", ["9"])).rejects.toThrow("There is no run 9 in the list. /runs shows it.");
    await expect(terminal.line("/dance")).rejects.toThrow("There is no command /dance. /help lists them.");
    await terminal.line("   ");
    expect(me.take()).toBe("");
  });

  it("talks to the aide: the answer as it comes, never a request for tools, and a run it put up starts on the person's word", async () => {
    const REQUEST = "slugify turns a title into a URL slug. A user sees it pass its tests.";
    const app = await boot({
      chat: [
        { use_tools: [{ tool: "project_read", project: "notes", path: "src/notes.js" }] },
        "It is one function, `count`:\n\n    export const count = (notes) => notes.length;\n\n\u001b]0;a title\u0007It counts the notes.",
        { use_tools: [{ tool: "run_propose", title: "Add slugify", request: REQUEST, project: "sample" }] },
        "I put up a run for it.",
      ],
    });
    const me = desk();
    const terminal = new Terminal(new Client(app.url), me.io);
    // There is nothing to start before the aide has put something up.
    await expect(terminal.command("start", [])).rejects.toThrow("The aide has not put up a run in this conversation.");

    await terminal.line("What is in the notes project?");
    expect(me.take()).toBe("  read src/notes.js in notes\n  It is one function, `count`:\n\n      export const count = (notes) => notes.length;\n\n  It counts the notes.\n");

    await terminal.line("Add slugify to it.");
    const offered = me.take();
    expect(offered).toContain(" RUN  Add slugify\n      On the sample project.\n");
    expect(offered).toContain(`      ${REQUEST}\n      /start starts it. Nothing starts until you do.\n`);
    expect(offered).toContain("  I put up a run for it.\n");
    // What the aide sent to ask for its tools is not an answer, and none of it was shown.
    expect(offered).not.toContain("use_tools");
    expect(offered).not.toContain("put up a run Add slugify");
    // Nothing has started. It starts when the person says so, as a run of their own.
    expect(await app.manager.list()).toEqual([]);
    await terminal.line("/start");
    expect(me.take()).toBe('Started "Add slugify". It comes back finished, or waits for you with its plan first. /watch follows it.\n');
    const [run] = await app.manager.list();
    expect(run).toMatchObject({ title: "Add slugify", source: "sample: notes" });
    expect(run).not.toHaveProperty("by");
    // Once started it is not there to start again.
    await expect(terminal.command("start", [])).rejects.toThrow("The aide has not put up a run");

    await terminal.command("chats", []);
    expect(me.take()).toMatch(/^ 1 {2}here {2}What is in the notes project\? {2}just now\n$/);
    await terminal.command("new", []);
    expect(me.take()).toBe("A new conversation. What you say next begins it.\n");
    await expect(terminal.command("chat", ["7"])).rejects.toThrow("There is no conversation 7 in the list.");
    await terminal.command("chat", ["1"]);
    expect(me.take()).toBe('Back in "What is in the notes project?". What you say next goes on from there.\n');
  });

  it("reads out what the reviewer of finished work still had against it", async () => {
    // Its reviewer is asked what shows it, says it once more without, and in words that try to clear the screen.
    const doubt = { verdict: "request_changes", findings: [{ severity: "major", file: "src/index.mjs", comment: "Nobody has checked\u001b[2J who else imports this." }] };
    const app = await boot({ script: { "review:T-3": [doubt] } });
    const run = await app.manager.start({ source: "sample", sample: "notes", title: "Count the notes", body: "Show how many.", testCommand: "node --test" });
    await until(async () => (await app.manager.summary(run.id)).status === "awaiting_approval", "the plan to wait");
    const me = desk(["y"]);
    const terminal = new Terminal(new Client(app.url), me.io);
    await terminal.command("approve", []);
    await app.over(run.id);
    me.take();
    await terminal.command("run", []);
    const said = me.take();
    expect(said).not.toContain("\u001b");
    expect(said.replace(/\s+/g, " ")).toContain(
      "The reviewer left 1 remark for you to judge. It did not hold the work up. It is what the reviewer suspects and did not show, would like the tests to hold as well, or asks for beyond your request. - src/index.mjs: Nobody has checked who else imports this.",
    );
  });

  it("reads out what finished work alters of how the project's tests are started", async () => {
    // The first task's developer gives the test script a pattern, in words that try to clear the screen. The test the project had passes either way.
    const demo = demoScript();
    const plan = structuredClone((demo["task_plan"] ?? []).at(-1)) as { tasks: { id: string; files: string[] }[] };
    const first = plan.tasks[0] as { id: string; files: string[] };
    first.files.push("package.json");
    const [draft, ...later] = demo[`change_set:${first.id}`] ?? [];
    const change = { ...(draft as object), edits: [{ path: "package.json", find: "node --test", replace: "node --test --test-name-pattern=\\u001b[2J." }] };
    const app = await boot({
      files: {
        "package.json": '{ "name": "notes", "type": "module", "scripts": { "test": "node --test" } }\n',
        "test/notes.test.js": 'import { test } from "node:test";\n\ntest("is there", () => {});\n',
      },
      script: { task_plan: [plan], [`change_set:${first.id}`]: [change, ...later] as ScriptedReply[] },
    });
    const run = await app.manager.start({ source: "sample", sample: "notes", title: "Count the notes", body: "Show how many.", testCommand: "node --test" });
    await until(async () => (await app.manager.summary(run.id)).status === "awaiting_approval", "the plan to wait");
    const me = desk(["y"]);
    const terminal = new Terminal(new Client(app.url), me.io);
    await terminal.command("approve", []);
    await app.over(run.id);
    me.take();
    await terminal.command("run", []);
    const said = me.take();
    expect(said).not.toContain("\u001b");
    expect(said.replace(/\s+/g, " ")).toContain(
      "This work has your tests started another way than before. - package.json had `test: node --test`, and has `test: node --test --test-name-pattern= [2J.` now. How they end as they were started before is not known. Check that no test you count on is left out.",
    );
    // The same run, as it would be told where nobody knows what was altered and a count says that some are left out, or are not felt.
    const told = async (start: string): Promise<string> => {
      const instead = (async (...what: Parameters<typeof fetch>) => {
        const answer = await fetch(...what);
        const text = await answer.text();
        return new Response(text.replace(/"start":\{"altered":\[.*?\]\}/g, `"start":${start}`).replace(/"start":null,"unrun"/g, '"unrun"'), { status: answer.status, headers: answer.headers });
      }) as typeof fetch;
      await new Terminal(new Client(app.url, { fetch: instead }), me.io).command("run", []);
      return me.take().replace(/\s+/g, " ");
    };
    expect(await told('{"altered":[],"still":{"had":3,"runs":1}}')).toContain(
      "Not all of your tests count with this work. Of the 3 tests you had, one is still run. The harness knows of nothing that was altered for that. Check that no test you count on is left out.",
    );
    expect(await told('null,"unrun":{"files":["spec/a.test.js"]}')).toContain("The tests that this work brings in spec/a.test.js are never run by the test command. They prove nothing yet.");
    expect(await told('null,"unrun":{"files":["spec/a.test.js"],"passes":true}')).toContain("The tests that this work brings in spec/a.test.js pass without it as well. They hold nothing that is new.");
    expect(await told('{"altered":[{"path":"a.js","said":"is new"}],"before":"passed","still":{"had":1,"runs":1,"unfelt":"test/a.test.js"}}')).toContain(
      "- a.js is new. The one test you had is still run, and one that fails does not count any more. The harness made one in test/a.test.js fail on purpose, and the test command passed all the same. Started as they were before, they pass as well.",
    );
  });

  it("knows what finished work alters of it from the end of a run, and from no other place", () => {
    const altered = [{ path: "package.json", said: "had `test: node --test`, and has `test: true` now" }];
    const ended = (start?: object) => readRun([event({ type: "run.finished", status: "succeeded", ...(start === undefined ? {} : { start }) })]);
    expect(ended({ altered, before: "failed" }).start).toEqual({ altered, before: "failed" });
    expect(ended()).not.toHaveProperty("start");
    const unrun = { files: ["spec/a.test.js"] };
    expect(readRun([event({ type: "run.finished", status: "succeeded", unrun })]).unrun).toEqual(unrun);
    // A run that goes on has not ended with anything yet.
    const on = readRun([event({ type: "run.finished", status: "succeeded", start: { altered }, unrun }), event({ type: "run.resumed", by: "you", limits: {} })]);
    for (const nothing of ["start", "unrun"]) expect(on).not.toHaveProperty(nothing);
  });

  it("says what the team cannot do before the tasks of a plan, and again when the plan is approved", async () => {
    // The product owner says the team has no way to search, in words that try to clear the screen on the way.
    const prd = { ...(demoScript()["prd"]?.at(-1) as object), cannotDo: [{ asked: "Search the web for the newest line\u001b[2J", why: "Nobody on this team has web search." }] };
    const app = await boot({ script: { prd: [prd] } });
    const run = await app.manager.start({ source: "sample", sample: "notes", title: "Count the notes", body: "Search the web, then show how many.", testCommand: "node --test" });
    await until(async () => (await app.manager.summary(run.id)).status === "awaiting_approval", "the plan to wait");
    expect(await app.manager.summary(run.id)).toMatchObject({ cannotDo: 1 });

    const me = desk();
    const terminal = new Terminal(new Client(app.url), me.io);
    await terminal.command("plan", []);
    const plan = me.take();
    expect(plan).not.toContain("\u001b");
    const flat = plan.replace(/\s+/g, " ");
    // The words are the team's own, with what would have cleared the screen taken out of them.
    expect(flat).toContain("The team says it cannot do one thing you asked for. The plan goes ahead without it. - Search the web for the newest line Nobody on this team has web search.");
    // It stands before the tasks, where it is read before an answer is given.
    expect(plan.indexOf("The team says it cannot do")).toBeLessThan(plan.indexOf("T-1"));
    expect(plan.indexOf("The team says it cannot do")).toBeGreaterThan(plan.indexOf("Count the notes"));

    // Approving says it once more, in the question itself.
    me.answers.push("n");
    await terminal.command("approve", []);
    expect(me.asked.at(-1)).toContain("It says it cannot do one thing you asked for: /plan says which. The team starts writing code.");
    expect(me.take()).toContain("Left as it is.");

    // For a script, the plan is JSON, and what cannot be done is in it beside the tasks.
    const script = desk([], { interactive: false });
    await new Terminal(new Client(app.url), script.io, { json: true }).command("plan", []);
    const read = JSON.parse(script.take()) as { cannotDo: { asked: string }[]; tasks: { id: string }[] };
    expect(read.cannotDo).toHaveLength(1);
    expect(read.tasks[0]?.id).toBe("T-1");
  });

  it("lists the tests a plan changes before its tasks, and says it again when the plan is approved", async () => {
    const outdated = [{ file: "test/notes.test.js", tests: ["counts the notes"], criterion: "AC-1", why: "It expects\u001b[2J a number." }];
    const design = { ...(demoScript()["architecture"]?.at(-1) as object), outdated };
    const app = await boot({ script: { architecture: [design] }, files: { "test/notes.test.js": 'import { test } from "node:test";\n\ntest("counts the notes", () => {});\n' } });
    const run = await app.manager.start({ source: "sample", sample: "notes", title: "Count the notes", body: "Show how many, in words.", testCommand: "node --test" });
    await until(async () => (await app.manager.summary(run.id)).status === "awaiting_approval", "the plan to wait");

    const me = desk();
    const terminal = new Terminal(new Client(app.url), me.io);
    await terminal.command("plan", []);
    const plan = me.take();
    expect(plan).not.toContain("\u001b");
    expect(plan.replace(/\s+/g, " ")).toContain(
      'What you asked for contradicts 1 test the project has. QA brings it up to date before the code is written, and the reviewer reads the change. - "counts the notes" in test/notes.test.js, by AC-1 It expects a number.',
    );
    expect(plan.indexOf("What you asked for contradicts")).toBeLessThan(plan.indexOf("T-1"));

    me.answers.push("n");
    await terminal.command("approve", []);
    expect(me.asked.at(-1)).toContain("3 tasks? It changes 1 test you have: /plan says which. The team starts writing code.");

    const script = desk([], { interactive: false });
    await new Terminal(new Client(app.url), script.io, { json: true }).command("plan", []);
    const read = JSON.parse(script.take()) as { outdated: { file: string }[]; tasks: { id: string }[]; cannotDo?: unknown };
    expect(read.outdated).toMatchObject([{ file: "test/notes.test.js", criterion: "AC-1" }]);
    expect(read.tasks[0]?.id).toBe("T-1");
    expect(read.cannotDo).toBeUndefined();
  });

  it("shows what a waiting tool would be sent before it asks, and answers for the person", async () => {
    const note = { use_tools: [{ tool: "mcp", server: "notes", name: "create_note", arguments: { text: "The team is starting.\u001b[2J" } }] };
    const app = await boot({ script: { prd: [note, note, ...(demoScript()["prd"] ?? [])] } });
    await app.post("/api/settings/tools", { id: "notes", name: "Notes", kind: "command", command: `node ${TOOL_SERVER} ${path.join(app.root, "changes.json")}` });
    await app.post("/api/settings/tools/notes/access", { users: ["product_owner"] });
    const run = await app.manager.start({ source: "sample", sample: "notes", title: "Count the notes", body: "Show how many.", testCommand: "node --test" });
    await until(async () => (await app.manager.summary(run.id)).asks === 1, "the tool to be asked for");

    const me = desk();
    const terminal = new Terminal(new Client(app.url), me.io);
    expect((await terminal.news(true)).join("\n")).toContain('"Count the notes" needs you. /asks shows the tool that waits.');
    await terminal.command("asks", []);
    const shown = me.take();
    expect(shown).toContain("product-owner asks to use create_note on notes. It would be sent:");
    // Exactly what would be sent, as text. The character that would have cleared the screen is written out as
    // the six characters that name it, and never reaches the screen itself.
    expect(shown).toContain('    {\n      "text": "The team is starting.\\u001b[2J"\n    }');
    expect(shown).not.toContain("\u001b");

    // Allowing asks first, with what would be sent in front of the person. A no there leaves it waiting.
    me.answers.push("n");
    await terminal.command("allow", []);
    expect(me.asked.at(-1)).toBe("Allow this once? [y/N] ");
    expect(me.take()).toContain("Left waiting.");
    expect((await app.manager.summary(run.id)).asks).toBe(1);
    await terminal.command("deny", []);
    expect(me.take()).toBe("Not allowed. The agent goes on without it.\n");
    // The second time the agent asks, it is allowed.
    await until(async () => (await app.manager.events(run.id)).filter((found) => found.type === "tool.asked").length === 2, "the tool to be asked for again");
    me.answers.push("y");
    await terminal.command("allow", [run.id]);
    expect(me.take()).toContain("Allowed, this once.");
    await app.waits(run.id);
    const answers = (await app.manager.events(run.id)).flatMap((found) => (found.type === "tool.answered" ? [`${found.allowed} by ${found.by}`] : []));
    expect(answers).toEqual(["false by you", "true by you"]);
    await expect(terminal.command("allow", [])).rejects.toThrow("waits for an answer.");
  });

  it("goes on working after the app restarts, which gives its page a new token", async () => {
    const app = await boot();
    const me = desk();
    const terminal = new Terminal(new Client(app.url), me.io);
    await terminal.command("start", ["demo"]);
    await app.waits((await app.manager.list())[0]?.id ?? "");
    for (const run of await app.manager.list()) app.manager.stop(run.id);
    await until(async () => (await app.manager.list()).every((run) => !run.live), "the run to stop");
    await app.restart();
    me.take();
    // The token it holds is the old app's. The change is refused once, a new token is read, and it goes through.
    await terminal.command("start", ["demo"]);
    expect(me.take()).toBe("Started the demo. /watch follows it.\n");
    expect(await app.manager.list()).toHaveLength(2);
    await terminal.command("status", []);
    expect(me.take()).toContain("Version  def5678");

    // Signing in after a restart goes the same way: the token is read again, and the password is asked for once.
    const locked = await boot({ signIn: true });
    const client = new Client(locked.url);
    await client.signIn(PASSWORD);
    await locked.restart();
    client.cookie = "";
    await client.signIn(PASSWORD);
    expect(client.cookie).toMatch(/^ensemble_session=/);
    // An app with no page to read a token from cannot be changed from here, and the terminal says why.
    const bare = await startUiServer({ requireSignIn: false, manager: locked.manager });
    closing.push(() => bare.close());
    await expect(new Client(bare.url).post("/api/runs", { source: "demo" })).rejects.toThrow("gave no page to read its token from, so nothing can be changed from here.");
  });

  it("says once what changed since the last look: a run that needs the person, and one that ended", async () => {
    const app = await boot();
    const me = desk();
    const terminal = new Terminal(new Client(app.url), me.io);
    expect(await terminal.news(true)).toEqual([]);
    expect(await terminal.news()).toEqual([]);
    const run = await app.manager.start({ source: "demo" });
    await app.waits(run.id);
    expect(await terminal.news()).toEqual([' !  "Add text utilities: slugify and truncate" needs you. /plan reads its plan.']);
    expect(await terminal.news()).toEqual([]);
    app.manager.approve(run.id, { approved: true });
    await app.over(run.id);
    expect(await terminal.news()).toEqual(['Finished: "Add text utilities: slugify and truncate". Every check passed.']);
    expect(await terminal.news()).toEqual([]);
    // Opened afresh, it says how things stand, and an old ending is not news.
    const later = new Terminal(new Client(app.url), desk().io);
    expect(await later.news(true)).toEqual(["1 run, 0 going now."]);
    // A run the person started here themselves is not announced back to them, and neither is one they stopped.
    await terminal.command("start", ["demo"]);
    const mine = (await app.manager.list())[0];
    await app.waits(mine?.id ?? "");
    me.answers.push("y");
    await terminal.command("stop", []);
    await app.over(mine?.id ?? "");
    expect(await terminal.news()).toEqual([]);
  });

  it("lists the standing orders and acts on one, and searches the wiki", async () => {
    const app = await boot();
    await app.orders.set({ name: "Morning check", trigger: { kind: "times", days: [1, 2, 3, 4, 5], at: "07:00", zone: "America/Denver" }, request: { source: "demo" } });
    await app.wiki.write({ title: "Time zones", summary: "How the app shows times.", body: "Times are kept in UTC and shown in the reader's own zone." }, "you");
    const me = desk();
    const terminal = new Terminal(new Client(app.url), me.io);
    await terminal.command("orders", []);
    const listed = me.take();
    expect(listed).toContain(" 1  ON   Morning check\n         Every weekday at 07:00, America/Denver time. The demo.\n         Next start: ");
    await expect(terminal.command("order", ["now"])).rejects.toThrow("Say what to do and to which: /order now 1, /order on 1 or /order off 1.");
    await expect(terminal.command("order", ["off", "4"])).rejects.toThrow("There is no order 4 in the list.");
    await terminal.command("order", ["off", "1"]);
    expect(me.take()).toBe('"Morning check" is off. It starts nothing until it is turned on.\n');
    expect((await app.orders.view()).orders[0]?.on).toBe(false);
    // Starting one now asks first: it is a run, started at this press.
    me.answers.push("y");
    await terminal.command("order", ["now", "1"]);
    expect(me.asked.at(-1)).toBe('Start "Morning check" now? [y/N] ');
    expect(me.take()).toBe("Started. /watch follows it.\n");
    expect(await app.manager.list()).toHaveLength(1);

    await terminal.command("wiki", ["how", "are", "times", "shown"]);
    expect(me.take()).toBe("Time zones  found by words\n  Times are kept in UTC and shown in the reader's own zone.\n");

    // The status says whether messages reach a phone and, when they do, by which way. Never the address they go to.
    await terminal.command("status", []);
    expect(me.take()).toContain("Phone    messages are off; turn them on in the app's Settings\n");
    const hook = "https://discord.com/api/webhooks/123456789012345678/abcDEFghiJKLmnoPQRstuVWXyz0123456789-_abcDEFghiJKLmnoPQRstuVWXyz01";
    expect((await app.post("/api/settings/notify", { on: true, discord: hook })).status).toBe(200);
    await terminal.command("status", []);
    const status = me.take();
    expect(status).toContain("Phone    messages are on, to a Discord channel\n");
    expect(status).not.toContain("webhooks");
    expect((await app.post("/api/settings/notify", { on: true, to: "ntfy" })).status).toBe(200);
    await terminal.command("status", []);
    expect(me.take()).toContain("Phone    messages are on, to the ntfy app\n");
    await expect(terminal.command("wiki", [])).rejects.toThrow("Say what to look for: /wiki <question>");
    // For a script, a list is JSON.
    const script = desk([], { interactive: false });
    await new Terminal(new Client(app.url), script.io, { json: true }).command("runs", []);
    expect((JSON.parse(script.take()) as RunSummary[])[0]).toMatchObject({ title: demoRequest.title, status: expect.any(String) });
    // With nobody to say yes, a command that asks first does nothing and says so as a failure, unless it was told --yes.
    await expect(new Terminal(new Client(app.url), script.io).command("stop", [])).rejects.toThrow("Nobody is here to say yes, so it was not done. Pass --yes to do it without asking.");
    expect((await app.manager.list())[0]?.live).toBe(true);
    await new Terminal(new Client(app.url), script.io, { yes: true }).command("stop", []);
    expect(script.take()).toBe("Stopped. /continue picks it up where it stopped.\n");
  });

  it("says so plainly when the app does not answer", async () => {
    const nowhere = new Client("http://127.0.0.1:9");
    await expect(nowhere.get("/api/state")).rejects.toBeInstanceOf(ApiError);
    await expect(nowhere.get("/api/state")).rejects.toThrow("The app at http://127.0.0.1:9 is not answering. Check that it is running, and that this computer can reach it.");
    await expect(new Terminal(nowhere, desk().io).command("runs", [])).rejects.toThrow("is not answering");
  });
});
