/**
 * A run whose work has the project's tests started another way, cut off at every event it logs and continued: it ends
 * as it would have, with the same things tried, asked and told.
 */
import { describe, expect, it } from "vitest";
import { snapshotWorkspace, type RunEvent, type ScriptedReply, type Workspace } from "../src/index.js";
import { endsAsItWouldHave, live, type Scenario, type Tests } from "./cuts.js";
import { cents, eurosScript } from "./euros.js";
import { CART_EDITS, ONE_CHANGE, shop } from "./shop.js";

const ofType = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T) => events.filter((event): event is Extract<RunEvent, { type: T }> => event.type === type);
const approve = { verdict: "approve", findings: [] };

describe("a run whose work has the tests started another way, cut off at any point and continued", () => {
  const workspace = async (): Promise<Workspace> => {
    const made = await shop();
    await made.write([{ path: "package.json", content: '{ "name": "shop", "type": "module", "scripts": { "test": "node --test" } }\n' }]);
    return made;
  };
  // What the shop's tests would say, read off its files, so that a run cut at every event starts no processes.
  /** Whether the change's own tests are there without the code they are of. They cannot pass then. */
  const isLeftAlone = async (at: Workspace): Promise<boolean> => (await at.read("test/discount.test.js")) !== null && (await at.read("src/discount.js")) === null;
  const tests: Tests = async (at: Workspace) => {
    const { scripts } = JSON.parse((await at.read("package.json")) ?? "{}") as { scripts?: { test?: string } };
    const text = ((await at.read("src/cart.js")) ?? "").includes("String(");
    const failing = (text && scripts?.test === "node --test") || (await isLeftAlone(at));
    return { exitCode: failing ? 1 : 0, outputTail: failing ? "not ok - total multiplies price by quantity" : "ok" };
  };
  const TEXT = "code === undefined ? String(sum) : applyDiscount(sum, code)";
  const breaks = {
    ...ONE_CHANGE,
    edits: [
      ...CART_EDITS.slice(0, 2),
      { path: "src/cart.js", find: "quantity, 0);\n", replace: `quantity, 0);\n  return ${TEXT};\n` },
      { path: "package.json", find: '"node --test"', replace: '"node --test test/discount.test.js"' },
    ],
  };
  const again = { taskId: "T-0", summary: "It is what was asked for.", files: [ONE_CHANGE.files[0]] } as ScriptedReply;
  const mended = {
    taskId: "T-0",
    summary: "As it was.",
    edits: [{ path: "src/cart.js", find: TEXT, replace: "applyDiscount(sum, code)" }, { path: "package.json", find: '"node --test test/discount.test.js"', replace: '"node --test"' }],
  };
  const config = { developers: 2, testCommand: "npm test", models: { fast: "f", strong: "s" }, team: "sized", trial: true, commands: false } as const;
  const scenario = { request: { title: "Add discount codes", body: "total should accept a discount code. SAVE10 takes 10% off." }, workspace, tests, config };

  it("ends as it would have: sent back by its trial, put to its reviewer, and put back", async () => {
    const no = { verdict: "request_changes", findings: [{ severity: "major", file: "package.json", comment: "Put the script back.", about: "old_tests", shows: "npm test runs one file of two" }] };
    const job: Scenario = { ...scenario, script: () => ({ "change_set:T-0": [breaks, again, mended], "review:T-0": [approve, no, approve] }) };
    const log = await endsAsItWouldHave(job);
    expect(ofType(log, "trial.ran").map((event) => [event.exitCode, event.start?.length, event.oldStart?.exitCode])).toEqual([[0, 1, 1], [0, 1, 1], [0, undefined, undefined]]);
    expect(ofType(log, "rework.requested").map((event) => event.source)).toEqual(["trial", "review"]);
    expect(ofType(log, "run.finished")[0]).not.toHaveProperty("start");
  }, 120_000);

  it("goes on by the rule it began under, where that was before the tests were held to the way they were started", async () => {
    const job: Scenario = { ...scenario, script: () => ({ "change_set:T-0": [breaks], "review:T-0": [approve] }) };
    const at = { workspace: await workspace(), log: [] as RunEvent[] };
    const before = await snapshotWorkspace(at.workspace);
    // Cut once its change had been tried, with a log as it was written then.
    await live(job, { ...at, before, killAt: 8 });
    const last = at.log.at(-1) as Extract<RunEvent, { type: "trial.ran" }>;
    expect(last).toMatchObject({ type: "trial.ran", start: [{ path: "package.json" }], oldStart: { exitCode: 1 } });
    delete last.start;
    delete last.oldStart;
    expect(at.log[0]).toMatchObject({ type: "run.started", startHeld: true });
    delete (at.log[0] as { startHeld?: true }).startHeld;
    const on = await live(job, { ...at, before, resume: true });
    expect(on.result.reason).toBeUndefined();
    expect(ofType(at.log, "rework.requested")).toEqual([]);
    expect(ofType(at.log, "artifact.rejected")).toEqual([]);
    expect(ofType(at.log, "command.ran")[0]).not.toHaveProperty("oldStart");
    // Its owner is told all the same.
    expect(ofType(at.log, "run.finished")[0]?.start).toEqual({ altered: [{ path: "package.json", said: "had `test: node --test`, and has `test: node --test test/discount.test.js` now" }] });
  });

  it("goes on by it in what it tries after that as well", async () => {
    const cut = { ...breaks, edits: [...breaks.edits, { path: "run.js", find: "all", replace: "only" }].filter((edit) => edit.path !== "package.json") };
    const job: Scenario = { ...scenario, workspace: withMore, tests: counted, script: () => ({ "change_set:T-0": [cut], "review:T-0": [approve] }) };
    const at = { workspace: await withMore(), log: [] as RunEvent[] };
    const before = await snapshotWorkspace(at.workspace);
    await live(job, { ...at, before, killAt: 7 });
    expect(ofType(at.log, "trial.ran")).toEqual([]);
    delete (at.log[0] as { startHeld?: true }).startHeld;
    const on = await live(job, { ...at, before, resume: true });
    expect(on.result.reason).toBeUndefined();
    const [trial] = ofType(at.log, "trial.ran");
    expect(trial).toMatchObject({ exitCode: 0, before: "passed" });
    for (const nothing of ["start", "oldStart", "stood", "still"]) expect(trial).not.toHaveProperty(nothing);
    expect(ofType(at.log, "rework.requested")).toEqual([]);
  });

  /** The same with a count: one test in the shop's file, two in another, two that come with the change, and as many run as the script lets run. */
  const counted: Tests = async (at: Workspace) => {
    const only = ((await at.read("run.js")) ?? "").includes("only");
    const files = await Promise.all(["test/cart.test.js", "test/more.test.js", "test/discount.test.js"].map((path) => at.read(path)));
    const there = files.map((content, n) => (content === null || (n > 0 && only) ? 0 : ([1, 2, 2][n] ?? 0)));
    const alone = await isLeftAlone(at);
    const failed = files.filter((content, n) => (there[n] ?? 0) > 0 && (content?.includes("broken on purpose") === true || (n === 2 && alone))).length;
    const all = there.reduce((sum, one) => sum + one, 0);
    return { exitCode: failed > 0 ? 1 : 0, outputTail: `# pass ${all - failed}`, tests: { passed: all - failed, failed } };
  };
  const more = { path: "test/more.test.js", content: 'import { test } from "node:test";\n\ntest("one", () => {});\ntest("two", () => {\n});\n' };
  const withMore = async (): Promise<Workspace> => {
    const made = await workspace();
    await made.write([more, { path: "run.js", content: "run(all);\n" }, { path: "package.json", content: '{ "name": "shop", "type": "module", "scripts": { "test": "node run.js" } }\n' }]);
    return made;
  };

  it("ends as it would have: with a count that says that nothing is lost, and nobody told of anything", async () => {
    const slower = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "package.json", find: "node run.js", replace: "node --max-old-space-size=99 run.js" }] };
    const log = await endsAsItWouldHave({ ...scenario, workspace: withMore, tests: counted, script: () => ({ "change_set:T-0": [slower], "review:T-0": [approve] }) });
    expect(ofType(log, "trial.ran")).toMatchObject([{ stood: { passed: 3 }, still: { had: 3, runs: 3 } }]);
    expect(ofType(log, "command.ran")).toMatchObject([{ still: { had: 3, runs: 3 } }]);
    for (const event of [...ofType(log, "trial.ran"), ...ofType(log, "run.finished")]) expect(event).not.toHaveProperty("start");
  }, 120_000);

  it("ends as it would have: with some left out that its author stands by with a word, its reviewer lets through, and its owner is told of", async () => {
    // What it did for that is nothing the harness knows of. How many there were, and what was let through, are both in the log.
    const stands = { taskId: "T-0", summary: "It is what was asked for." };
    const fewer = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "run.js", find: "all", replace: "only" }] };
    const log = await endsAsItWouldHave({ ...scenario, workspace: withMore, tests: counted, script: () => ({ "change_set:T-0": [fewer, stands], "review:T-0": [approve, approve] }) });
    expect(ofType(log, "trial.ran")).toMatchObject([{ still: { had: 3, runs: 1 }, lost: true }, { still: { had: 3, runs: 1 }, lost: true }]);
    expect(ofType(log, "rework.requested").map((event) => event.source)).toEqual(["trial"]);
    expect(ofType(log, "artifact.rejected")).toMatchObject([{ kind: "review" }]);
    // Let through once, it is held against nothing at the end.
    expect(ofType(log, "command.ran")[0]).not.toHaveProperty("lost");
    expect(ofType(log, "run.finished")).toMatchObject([{ status: "succeeded", start: { altered: [], still: { had: 3, runs: 1 } } }]);
  }, 120_000);

  it("ends as it would have: with a failure that does not count any more, which shows only once the work has landed", async () => {
    // What it touches is nothing that anybody knows to matter, so its trial says nothing. From then on every trial looks for it.
    const report = (what: string) => ({ path: "lib/report.js", content: `${what}\n` });
    const tests: Tests = async (at: Workspace) => ({ ...(await counted(at)), ...(((await at.read("lib/report.js")) ?? "").includes("ends") ? { exitCode: 0 } : {}) });
    const made = async (): Promise<Workspace> => {
      const workspace = await withMore();
      await workspace.write([report("goes on")]);
      return workspace;
    };
    const ends = { ...ONE_CHANGE, files: [...ONE_CHANGE.files, report("ends")], edits: CART_EDITS };
    const mends = { taskId: "T-0", summary: "It goes on again.", files: [report("goes on")] };
    const log = await endsAsItWouldHave({ ...scenario, workspace: made, tests, script: () => ({ "change_set:T-0": [ends, mends], "review:T-0": [approve] }) });
    const [first, second] = ofType(log, "trial.ran");
    expect(first).not.toHaveProperty("still");
    expect(second).toMatchObject({ still: { had: 3, runs: 3 } });
    expect(ofType(log, "command.ran")).toMatchObject([{ still: { unfelt: "test/cart.test.js" }, lost: true }, { still: { had: 3, runs: 3 } }]);
    expect(ofType(log, "rework.requested").map((event) => event.source)).toEqual(["tests"]);
    expect(ofType(log, "run.finished")[0]).not.toHaveProperty("start");
  }, 120_000);

  it("ends as it would have: with a test brought up to date before anything else was tried, which says nothing of how many there were", async () => {
    // Its tests as their files say, and the second task leaves some of the project's out.
    const shopTests: Tests = async (at: Workspace) => {
      const [cart = null, money = null, own = null, two = null, euros = null, run = null] = await Promise.all(["src/cart.js", "src/money.js", "test/cart.test.js", "test/more.test.js", "test/euros.test.js", "run.js"].map((path) => at.read(path)));
      const inEuros = (cart ?? "").includes("euros(") && money !== null;
      const only = (run ?? "").includes("only");
      const all: boolean[] = [];
      if (own !== null) all.push(own.includes('"6.00"') === inEuros && !own.includes("broken on purpose"), true);
      if (two !== null && !only) all.push(true, !two.includes("broken on purpose"));
      if (euros !== null) all.push(inEuros, inEuros);
      const failed = all.filter((one) => !one).length;
      return { exitCode: failed > 0 ? 1 : 0, outputTail: `# pass ${all.length - failed}`, tests: { passed: all.length - failed, failed } };
    };
    const script = eurosScript();
    const [plan] = script["task_plan"] as [{ tasks: { id: string; files: string[] }[] }];
    const [first] = script["change_set:T-1"] as [{ files: { path: string; content: string }[] }];
    const leaves = { taskId: "T-1", summary: "Euros, and quicker tests", files: [...first.files, { path: "run.js", content: "run(only);\n" }] };
    const job: Scenario = {
      request: { title: "Totals in euros", body: "total should return euros as text, such as '6.00'." },
      config: { ...config, developers: 1, team: "whole" },
      workspace: () => cents([more, { path: "run.js", content: "run(all);\n" }, { path: "package.json", content: '{ "name": "shop", "type": "module", "scripts": { "test": "node run.js" } }\n' }]),
      tests: shopTests,
      script: () => ({
        ...script,
        task_plan: [{ tasks: plan.tasks.map((task) => (task.id === "T-1" ? { ...task, files: [...task.files, "run.js"] } : task)) }] as ScriptedReply[],
        "change_set:T-1": [leaves, { taskId: "T-1", summary: "All of them", files: [...first.files, { path: "run.js", content: "run(all);\n" }] }] as ScriptedReply[],
      }),
    };
    const log = await endsAsItWouldHave(job);
    expect(log.findIndex((event) => event.type === "update.tried")).toBeLessThan(log.findIndex((event) => event.type === "trial.ran"));
    expect(ofType(log, "trial.ran")[0]).toMatchObject({ taskId: "T-1", stood: { passed: 4 }, still: { had: 4, runs: 2 }, lost: true });
    expect(ofType(log, "rework.requested").map((event) => event.source)).toEqual(["trial"]);
  }, 120_000);

  it("ends as it would have: with a change that needs the new way, which hides nothing and which its owner is told", async () => {
    // Its code cannot do without the flag. All of them are run with it, and one that fails counts.
    const tests: Tests = async (at: Workspace) => {
      const flagged = ((await at.read("package.json")) ?? "").includes("--needed");
      const needs = ((await at.read("src/cart.js")) ?? "").includes("applyDiscount");
      const ran = await counted(at);
      return needs && !flagged ? { exitCode: 1, outputTail: "not ok", tests: { passed: 0, failed: 1 } } : ran;
    };
    const flag = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "package.json", find: "node run.js", replace: "node --test --needed run.js" }] };
    const log = await endsAsItWouldHave({ ...scenario, workspace: withMore, tests, script: () => ({ "change_set:T-0": [flag], "review:T-0": [approve] }) });
    expect(ofType(log, "trial.ran")).toMatchObject([{ exitCode: 0, oldStart: { exitCode: 1 }, startNeeded: true, still: { had: 3, runs: 3 } }]);
    expect(ofType(log, "rework.requested")).toEqual([]);
    expect(ofType(log, "command.ran")).toMatchObject([{ exitCode: 0, oldStart: { exitCode: 1 }, startNeeded: true }]);
    expect(ofType(log, "run.finished")).toMatchObject([{ status: "succeeded", start: { altered: [{ path: "package.json" }], before: "needed" } }]);
  }, 120_000);

  it("ends as it would have: with tests that pass either way, which its owner is told", async () => {
    const both = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "package.json", find: '"node --test"', replace: '"node --test --test-reporter=dot"' }] };
    const log = await endsAsItWouldHave({ ...scenario, script: () => ({ "change_set:T-0": [both], "review:T-0": [approve] }) });
    expect(ofType(log, "command.ran").map((event) => [event.exitCode, event.start?.length, event.oldStart?.exitCode])).toEqual([[0, 1, 0]]);
    expect(ofType(log, "run.finished")).toMatchObject([{ status: "succeeded", start: { altered: [{ path: "package.json" }], before: "passed" } }]);
  }, 120_000);

  it("ends as it would have: let through by its reviewer, who was asked, and told to its owner", async () => {
    const job: Scenario = { ...scenario, script: () => ({ "change_set:T-0": [breaks, again], "review:T-0": [approve, approve] }) };
    const log = await endsAsItWouldHave(job);
    expect(ofType(log, "command.ran")[0]).not.toHaveProperty("start");
    expect(ofType(log, "run.finished")).toMatchObject([{ status: "succeeded", start: { altered: [{ path: "package.json" }], before: "failed" } }]);
  }, 120_000);
});
