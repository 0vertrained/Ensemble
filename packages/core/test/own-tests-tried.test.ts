import { describe, expect, it } from "vitest";
import { ScriptedProvider, runTeam, type FileWrite, type RunEvent, type RunResult, type ScriptedReply, type TeamConfigInput, type Workspace } from "../src/index.js";
import { CART_EDITS, CART_IN_EUROS, CART_TEST, COUNT, OUTDATED, STEADFAST, TOTAL, UPDATE, asked, cents, eurosScript, ofType, refused, runEuros, sentBack, times } from "./euros.js";
import { approveAll } from "./helpers.js";

const whole = eurosScript();
const design = whole["architecture"]?.[1] as Record<string, unknown>;
const read = (...paths: string[]): ScriptedReply => ({ use_tools: paths.map((path) => ({ tool: "read_file", path })) });
const file = (path: string, content: string): FileWrite => ({ path, content });
const task = (id: string, files: string[], criteria: string[], dependsOn: string[] = []) => ({ id, title: `Do ${id}`, description: `What ${id} is for.`, files, dependsOn, criteria });
/** QA's own suite for a run that is not about it: one test that stands for every criterion. */
const SUITE = { files: [file("test/every.test.js", 'import { test } from "node:test";\n\ntest("covers all", () => {});\n')], covers: [{ criterion: "AC-1", test: "covers all" }, { criterion: "AC-2", test: "covers all" }] };
/** The cart in euros, with nothing taken from another file. */
const ALONE = CART_IN_EUROS.replace('import { euros } from "./money.js";\n\n', "const euros = (cents) => (cents / 100).toFixed(2);\n\n");
const LABEL = file("src/label.js", 'export const label = "cart";\n');
const LABEL_TEST = file("test/label.test.js", 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { label } from "../src/label.js";\n\ntest("the label is cart", () => {\n  assert.equal(label, "cart");\n});\n');
const WRONG_LABEL = file("src/label.js", 'export const label = "basket";\n');
/** How each trial of a change ended, and which of the changed tests it was run without. */
const trials = (events: readonly RunEvent[]) =>
  ofType(events, "trial.ran").map((e) => [e.taskId, e.exitCode === 0 ? "passes" : "fails", `${e.before} before`, ...(["asBefore", "leftOut", "unfinished"] as const).flatMap((what) => (e[what] === undefined ? [] : [`${what} ${e[what].join(", ")}`]))]);

/** A run in which a reply, or a copy of the project, can be made to wait for something else in it. */
async function together(
  script: Record<string, ScriptedReply[]>,
  options: {
    workspace: Workspace;
    config?: TeamConfigInput;
    /** Called when a reply is asked for, and waited for before it is given. */
    asked: (kind: string, subject: string | undefined) => Promise<void> | undefined;
    /** Called when a copy begins and when it is made, and waited for each time. */
    copy?: (now: "begins" | "is made") => Promise<void> | undefined;
    onEvent?: (event: RunEvent) => void;
  },
): Promise<{ result: RunResult; events: RunEvent[] }> {
  const wrapped = <T extends object>(real: T, name: string, around: (call: (...args: unknown[]) => Promise<unknown>) => (...args: unknown[]) => Promise<unknown>): T =>
    new Proxy(real, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property, target);
        if (typeof value !== "function") return value;
        const bound = value.bind(target) as (...args: unknown[]) => Promise<unknown>;
        return property === name ? around(bound) : bound;
      },
    });
  const result = await runTeam({
    request: { title: "Totals in euros", body: "total should return euros as text, such as '6.00'." },
    workspace: wrapped(options.workspace, "copyTo", (copyTo) => async (...args) => {
      await options.copy?.("begins");
      const made = await copyTo(...args);
      await options.copy?.("is made");
      return made;
    }),
    provider: wrapped(new ScriptedProvider(script), "complete", (complete) => async (...args) => {
      const { kind, subject } = args[0] as { kind: string; subject?: string };
      await options.asked(kind, subject);
      return complete(...args);
    }),
    config: { developers: 2, testCommand: "node --test", models: { fast: "f", strong: "s" }, team: "whole", trial: true, commands: false, ...options.config },
    approve: approveAll,
    ...(options.onEvent === undefined ? {} : { onEvent: options.onEvent }),
  });
  return { result, events: result.events };
}
/** Something that happens, and that can be waited for. */
class Moment {
  over = false;
  readonly wait: Promise<void>;
  private tell = (): void => undefined;
  constructor() {
    this.wait = new Promise((resolve) => (this.tell = resolve));
  }
  now(): void {
    this.over = true;
    this.tell();
  }
}
const hello = file("src/hello.js", 'export const hello = () => "hello";\n');
/** A plan of its own for the cart in euros, with files the first design does not have. */
const planned = (tasks: ReturnType<typeof task>[], changes: Record<string, FileWrite[][]>): Record<string, ScriptedReply[]> => ({
  ...whole,
  architecture: [whole["architecture"]?.[0] as ScriptedReply, { ...design, components: [{ name: "all", responsibility: "All of it", files: [...new Set(tasks.flatMap((one) => one.files))] }], interfaces: [{ file: "src/cart.js", contract: "total" }] }],
  task_plan: [{ tasks }],
  ...Object.fromEntries(Object.entries(changes).map(([taskId, versions]) => [`change_set:${taskId}`, versions.map((files) => ({ taskId, summary: `What ${taskId} does.`, files }))])),
  test_suite: [whole["test_suite"]?.[0] as ScriptedReply, SUITE],
});

describe("a change that is tried while another lands", () => {
  it("is held to what was done when the project was copied for it, and not to what lands meanwhile", async () => {
    // T-2 does what the updated test expects, and is approved while the project is being copied for T-1.
    const reviewed = new Moment();
    const copying = new Moment();
    const { result, events } = await together(planned([task("T-1", [hello.path], ["AC-2"]), task("T-2", ["src/cart.js"], ["AC-1"])], { "T-1": [[hello]], "T-2": [[file("src/cart.js", ALONE)]] }), {
      workspace: await cents(),
      asked: async (kind, subject) => {
        if (kind === "change_set" && subject === "T-1") await reviewed.wait;
        if (kind !== "review" || subject !== "T-2") return;
        reviewed.now();
        await copying.wait;
      },
      copy: async (now) => {
        if (!reviewed.over) return;
        if (now === "begins") copying.now();
        // Long enough for T-2 to land, if anything lets it.
        else await new Promise((resolve) => setTimeout(resolve, 150));
      },
    });
    expect(result.reason).toBeUndefined();
    expect(ofType(events, "rework.requested")).toEqual([]);
    // Nothing of T-2 was on the copy, so the test that T-2 has to make pass had to be there as it was.
    expect(trials(events)).toEqual([
      ["T-2", "passes", "passed before"],
      ["T-1", "passes", "passed before", "asBefore test/cart.test.js"],
    ]);
  });

  it("is compared with the project it was copied from, and answers for what it broke itself", async () => {
    // T-3 has landed, so how the tests stand is asked again. T-2 lands while that is being found out for T-1,
    // which serves the same criterion as T-2, and breaks the label.
    const reviewed = new Moment();
    const first = new Moment();
    const copied = new Moment();
    const landed = new Moment();
    let copies = 0;
    let asks = 0;
    const { result, events } = await together(
      planned([task("T-1", [LABEL.path], ["AC-1"]), task("T-2", ["src/cart.js"], ["AC-1"]), task("T-3", [hello.path], ["AC-2"])], { "T-1": [[WRONG_LABEL], [LABEL]], "T-2": [[file("src/cart.js", ALONE)]], "T-3": [[hello]] }),
      {
        workspace: await cents([LABEL, LABEL_TEST]),
        config: { developers: 3 },
        asked: async (kind, subject) => {
          if (kind === "change_set" && subject === "T-3") await reviewed.wait;
          if (kind === "change_set" && subject === "T-1") await ((asks += 1) === 1 ? first.wait : landed.wait);
          if (kind !== "review" || subject !== "T-2") return;
          reviewed.now();
          await copied.wait;
        },
        // One copy for T-1, and one with nothing new on it.
        copy: async (now) => {
          if (first.over && now === "is made" && (copies += 1) === 2) copied.now();
        },
        onEvent: (event) => {
          if (event.type !== "files.written") return;
          if (event.paths.includes(hello.path)) first.now();
          if (event.paths.includes("src/cart.js")) landed.now();
        },
      },
    );
    expect(result.reason).toBeUndefined();
    // The label is its own doing, whatever the cart's test is waiting for.
    expect(sentBack(events, "T-1")).toEqual(["trial 1: the project's tests passed before the change and fail with it"]);
    expect(ofType(events, "trial.ran").find((e) => e.taskId === "T-1")?.outputTail).toContain("the label is cart");
    expect(trials(events)).toEqual([
      ["T-2", "passes", "passed before"],
      ["T-3", "passes", "passed before", "asBefore test/cart.test.js"],
      ["T-1", "fails", "passed before", "leftOut test/cart.test.js"],
      ["T-1", "passes", "passed before"],
    ]);
    // It lands while T-1 is being tried, and not before: the first trial is of the project without it.
    const at = (so: (event: RunEvent) => boolean): number => events.findIndex(so);
    expect(at((e) => e.type === "artifact.accepted" && e.kind === "change_set" && e.subject === "T-1")).toBeLessThan(at((e) => e.type === "files.written" && e.paths.includes("src/cart.js")));
  });
});

/** Both tests of the cart are out of date, each for another task, so the file fails in either version until both are done. */
const twoTasks = (more: Record<string, ScriptedReply[]> = {}): Record<string, ScriptedReply[]> => ({
  ...whole,
  prd: [{ ...(whole["prd"]?.[0] as object), acceptanceCriteria: [{ id: "AC-1", statement: "total gives '6.00'." }, { id: "AC-2", statement: "count gives '3 items'." }] }],
  architecture: [
    whole["architecture"]?.[0] as ScriptedReply,
    { ...design, components: [...(design["components"] as object[]), { name: "label", responsibility: "Name it", files: ["src/label.js"] }], outdated: [OUTDATED, { ...OUTDATED, tests: [COUNT], criterion: "AC-2", why: "It expects 3, and the criterion says '3 items'." }] },
  ],
  task_plan: [{ tasks: [task("T-1", ["src/cart.js", "src/label.js"], ["AC-1"]), task("T-2", ["src/cart.js"], ["AC-2"], ["T-1"])] }],
  test_update: [
    {
      edits: [...UPDATE.edits, { path: "test/cart.test.js", find: "assert.equal(count(ITEMS), 3);", replace: 'assert.equal(count(ITEMS), "3 items");' }],
      changed: [...UPDATE.changed, { file: "test/cart.test.js", test: COUNT, criterion: "AC-2", change: "It expected 3. It expects '3 items'." }],
    },
  ],
  "change_set:T-1": [{ taskId: "T-1", summary: "euros", files: [file("src/cart.js", ALONE)] }],
  "change_set:T-2": [{ taskId: "T-2", summary: "items", edits: [{ path: "src/cart.js", find: "return items.reduce((sum, item) => sum + item.quantity, 0);", replace: "return `${items.reduce((sum, item) => sum + item.quantity, 0)} items`;" }] }],
  test_suite: [whole["test_suite"]?.[0] as ScriptedReply, { ...SUITE, files: [file("test/every.test.js", 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { count, total } from "../src/cart.js";\n\ntest("covers all", () => {\n  assert.deepEqual([total([{ price: 600, quantity: 1 }]), count([{ price: 1, quantity: 3 }])], ["6.00", "3 items"]);\n});\n')] }],
  ...more,
});

describe("a test that two tasks have to make pass", () => {
  it("is left out until the second, and the first is held to all the others", async () => {
    const { result, provider, events } = await runEuros(twoTasks(), { workspace: await cents([LABEL, LABEL_TEST]) });
    expect(result.reason).toBeUndefined();
    expect(trials(events)).toEqual([
      ["T-1", "passes", "passed before", "leftOut test/cart.test.js"],
      ["T-2", "passes", "passed before"],
    ]);
    expect(ofType(events, "rework.requested")).toEqual([]);
    expect(asked(provider, "review", "T-1").prompt).toContain("The tests pass with it. Those the project had passed before it as well. test/cart.test.js was left out of this run, because it cannot pass before another task has done its part.");
    expect(asked(provider, "review", "T-2").prompt).toContain("test/cart.test.js was brought up to date for this work, and passes with this change.");
  });

  it("is no excuse for what the first of them breaks elsewhere", async () => {
    const { result, provider, events } = await runEuros(
      twoTasks({ "change_set:T-1": [{ taskId: "T-1", summary: "euros", files: [file("src/cart.js", ALONE), WRONG_LABEL] }, { taskId: "T-1", summary: "euros", files: [file("src/cart.js", ALONE), LABEL] }] }),
      { workspace: await cents([LABEL, LABEL_TEST]) },
    );
    expect(result.reason).toBeUndefined();
    expect(sentBack(events, "T-1")).toEqual(["trial 1: the project's tests passed before the change and fail with it"]);
    expect(trials(events)[0]).toEqual(["T-1", "fails", "passed before", "leftOut test/cart.test.js"]);
    // What it is shown is what it broke, and not what is waiting for T-2.
    const again = asked(provider, "change_set", "T-1").prompt;
    expect(again).toContain("the label is cart");
    expect(again).not.toContain(`not ok 1 - ${TOTAL}`);
  });

  it("is on the desk again, as the project has it now, when the developer goes on working there", async () => {
    const workspace = await cents([LABEL, LABEL_TEST]);
    // An agent's command runs only where it is shut in.
    if (!workspace.isolated) return;
    const { result, provider } = await runEuros(
      twoTasks({
        "change_set:T-1": [
          { taskId: "T-1", summary: "euros", files: [file("src/cart.js", ALONE), WRONG_LABEL] },
          { use_tools: [{ tool: "run", command: "grep -h 'ITEMS)' test/cart.test.js" }] },
          { taskId: "T-1", summary: "euros", files: [file("src/cart.js", ALONE), LABEL] },
        ],
      }),
      { workspace, config: { commands: true } },
    );
    expect(result.reason).toBeUndefined();
    expect(asked(provider, "change_set", "T-1").prompt).toContain('assert.equal(total(ITEMS), "6.00");\n  assert.equal(count(ITEMS), "3 items");');
  });

  it("takes with it the tests that compare with a file it stands for", async () => {
    // What the shop prints is held in a file of text, and both tasks change a line of it.
    const golden = file("test/golden/receipt.txt", "total 600\ncount 3\n");
    const compares = file("test/receipt.test.js", 'import assert from "node:assert/strict";\nimport { readFileSync } from "node:fs";\nimport { test } from "node:test";\nimport { count, total } from "../src/cart.js";\n\ntest("prints the receipt", () => {\n  const items = [{ price: 200, quantity: 3 }];\n  assert.equal(`total ${total(items)}\\ncount ${count(items)}\\n`, readFileSync(new URL("./golden/receipt.txt", import.meta.url), "utf8"));\n});\n');
    // This one only has the word in it, and goes on being run.
    const mentions = { ...LABEL_TEST, content: LABEL_TEST.content.replace("the label is cart", "the label on the receipt is cart") };
    const workspace = await cents([LABEL, mentions, golden, compares]);
    await workspace.remove(["test/cart.test.js"]);
    const outdated = [{ file: golden.path, tests: ["total 600"], criterion: "AC-1", why: "It says 600." }, { file: golden.path, tests: ["count 3"], criterion: "AC-2", why: "It says 3." }];
    const { result, events } = await runEuros(
      twoTasks({
        architecture: [read("src/cart.js", golden.path), { ...design, components: [...(design["components"] as object[]), { name: "label", responsibility: "Name it", files: ["src/label.js"] }], outdated }],
        test_update: [
          {
            edits: [{ path: golden.path, find: "total 600", replace: "total 6.00" }, { path: golden.path, find: "count 3", replace: "count 3 items" }],
            changed: [{ file: golden.path, test: "total 600", criterion: "AC-1", change: "It held 600. It holds 6.00." }, { file: golden.path, test: "count 3", criterion: "AC-2", change: "It held 3. It holds 3 items." }],
          },
        ],
        test_suite: [read(compares.path), (twoTasks()["test_suite"] ?? [])[1] as ScriptedReply],
      }),
      { workspace },
    );
    expect(result.reason).toBeUndefined();
    // No test file was changed, so the text was tried by itself, and the test that goes by it failed there.
    expect(ofType(events, "update.tried").map((e) => [e.file, e.exitCode, e.along])).toEqual([[golden.path, 1, undefined]]);
    expect(trials(events)).toEqual([
      ["T-1", "passes", "passed before", `leftOut ${compares.path}`],
      ["T-2", "passes", "passed before"],
    ]);
  });
});

describe("a file that tests go by, while two tasks are at what it holds", () => {
  /** Two tasks each change what a line of every one of these files is compared with, and the tests go by the files in a way of their own. */
  const holds = async (paths: string[], tests: FileWrite[]) => {
    const workspace = await cents([LABEL, LABEL_TEST, ...paths.map((path) => file(path, 'export const TOTAL = "total 600";\nexport const COUNT = "count 3";\n')), ...tests]);
    await workspace.remove(["test/cart.test.js"]);
    return runEuros(
      twoTasks({
        architecture: [
          read("src/cart.js", ...paths),
          {
            ...design,
            components: [...(design["components"] as object[]), { name: "label", responsibility: "Name it", files: ["src/label.js"] }],
            outdated: paths.flatMap((path) => [{ file: path, tests: ["total 600"], criterion: "AC-1", why: "It says 600." }, { file: path, tests: ["count 3"], criterion: "AC-2", why: "It says 3." }]),
          },
        ],
        test_update: [
          {
            edits: paths.flatMap((path) => [{ path, find: "total 600", replace: "total 6.00" }, { path, find: "count 3", replace: "count 3 items" }]),
            changed: paths.flatMap((path) => [{ file: path, test: "total 600", criterion: "AC-1", change: "It held 600. It holds 6.00." }, { file: path, test: "count 3", criterion: "AC-2", change: "It held 3. It holds 3 items." }]),
          },
        ],
        test_suite: [read(...tests.map(({ path }) => path)), (twoTasks()["test_suite"] ?? [])[1] as ScriptedReply],
      }),
      { workspace },
    );
  };
  const prints = (path: string, from: string): FileWrite =>
    file(path, `import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { count, total } from "../src/cart.js";\n${from}\n\ntest("prints it", () => {\n  const items = [{ price: 200, quantity: 3 }];\n  assert.deepEqual([\`total \${total(items)}\`, \`count \${count(items)}\`], [TOTAL, COUNT]);\n});\n`);
  const BY_NAME = prints("test/receipt.test.js", 'import { createRequire } from "node:module";\n\nconst { COUNT, TOTAL } = createRequire(import.meta.url)("./expected");');
  /** It takes whatever is in the folder, and gives no file of it a name. */
  const BY_FOLDER = prints("test/bill.test.js", 'import { readdirSync } from "node:fs";\n\nconst here = new URL("./expected/", import.meta.url);\nconst { COUNT, TOTAL } = await import(new URL(readdirSync(here)[0], here).href);');

  it("is known by its name without the ending, where a test imports it so", async () => {
    const { result, events } = await holds(["test/expected.js"], [BY_NAME]);
    expect(result.reason).toBeUndefined();
    expect(trials(events)).toEqual([["T-1", "passes", "passed before", "leftOut test/receipt.test.js"], ["T-2", "passes", "passed before"]]);
  });

  it("holds nobody to it where no test can be told to go by it", async () => {
    const { result, events } = await holds(["test/expected/all.js"], [BY_FOLDER]);
    expect(result.reason).toBeUndefined();
    expect(trials(events)).toEqual([["T-1", "fails", "passed before", "unfinished test/expected/all.js"], ["T-2", "passes", "failed before"]]);
    expect(ofType(events, "rework.requested")).toEqual([]);
  });

  it("holds nobody to it where that is so of one of two, and leaving out the other would not do", async () => {
    const { result, events } = await holds(["test/expected.js", "test/expected/all.js"], [BY_NAME, BY_FOLDER]);
    expect(result.reason).toBeUndefined();
    expect(trials(events)).toEqual([["T-1", "fails", "passed before", "unfinished test/expected.js, test/expected/all.js"], ["T-2", "passes", "failed before"]]);
    expect(ofType(events, "rework.requested")).toEqual([]);
  });
});

describe("a plan that gives a test to the wrong task", () => {
  it("does not have the task told that the failure is its own doing", async () => {
    // Only T-1 lists the criterion the test was changed for, and it is T-2 that makes total use what T-1 wrote.
    const { result, provider, events } = await runEuros({
      ...whole,
      ...STEADFAST,
      task_plan: [{ tasks: [task("T-1", ["src/money.js"], ["AC-1"]), task("T-2", ["src/cart.js"], ["AC-2"], ["T-1"])] }],
    });
    expect(result.reason).toBeUndefined();
    expect(asked(provider, "change_set", "T-1", 0).prompt).toContain("By the plan, your change is what has to make test/cart.test.js pass. Where that takes work that is not your task's, say so in your summary.");
    // It is sent back as often as any change that fails its trial, and then it is the reviewer's to judge.
    expect(sentBack(events, "T-1").every((why) => why.startsWith("trial"))).toBe(true);
    expect(asked(provider, "review", "T-1").prompt).toContain(
      "test/cart.test.js was brought up to date for this work, and by the plan this change is what has to make it pass. Where that takes work of T-2, which has not landed yet, the failure is not this change's.",
    );
    expect(trials(events).at(-1)).toEqual(["T-2", "passes", "failed before"]);
  });
});

describe("a change to tests that comes with a file they share", () => {
  const helper = file("test/helpers.js", "export const dozen = () => 12;\n");
  const withHelper = CART_TEST.replace('import { count, total } from "../src/cart.js";', 'import { count, total } from "../src/cart.js";\nimport { dozen } from "./helpers.js";');
  const helped = {
    edits: [
      { path: helper.path, find: "export const dozen = () => 12;", replace: 'export const dozen = () => 12;\nexport const sixEuros = "6.00";' },
      { path: "test/cart.test.js", find: 'import { dozen } from "./helpers.js";', replace: 'import { dozen, sixEuros } from "./helpers.js";' },
      { path: "test/cart.test.js", find: "assert.equal(total(ITEMS), 600);", replace: "assert.equal(total(ITEMS), sixEuros);" },
    ],
    changed: [...UPDATE.changed, { file: helper.path, test: "dozen", criterion: "AC-1", change: "It has the amount in euros as well." }],
  };

  it("is tried with both, so that it fails for what the criterion changes and not for want of the other", async () => {
    const script = eurosScript([OUTDATED, { file: helper.path, tests: ["dozen"], criterion: "AC-1", why: "The tests need the amount as text." }]);
    const { result, provider, events } = await runEuros({ ...script, architecture: [read("src/cart.js", "test/cart.test.js", helper.path), script["architecture"]?.[1] as ScriptedReply], test_update: [helped] }, { workspace: await cents([file("test/cart.test.js", withHelper), helper]) });
    expect(result.reason).toBeUndefined();
    const [tried, ...more] = ofType(events, "update.tried");
    expect(more).toEqual([]);
    expect(tried).toMatchObject({ file: "test/cart.test.js", along: [helper.path], exitCode: 1 });
    expect(tried?.outputTail).toContain(TOTAL);
    expect(tried?.outputTail).not.toContain("SyntaxError");
    expect(asked(provider, "review", "tests").prompt).toContain("- With test/cart.test.js and test/helpers.js as changed, the tests fail on the project as it was before this work.");
    expect(result.pullRequest?.body).toContain('- test/helpers.js: "dozen" (AC-1). It has the amount in euros as well.');
  });

  it("is tried with what an earlier change left of it, too", async () => {
    // The design named only the helper. The test that uses it is found out of date when it fails on the code.
    const names = "test/names.test.js";
    const uses = file(names, 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { total } from "../src/cart.js";\nimport { amount } from "./helpers.js";\n\ntest("one of 600 costs 600", () => {\n  assert.equal(total([{ price: 600, quantity: 1 }]), amount(600));\n});\n');
    const shared = file(helper.path, "export const amount = (cents) => cents;\n");
    const script = eurosScript([OUTDATED, { file: helper.path, tests: ["amount"], criterion: "AC-1", why: "It gives cents." }]);
    const { result, events } = await runEuros(
      {
        ...script,
        ...STEADFAST,
        architecture: [read("src/cart.js", "test/cart.test.js", helper.path), script["architecture"]?.[1] as ScriptedReply],
        test_update: [
          { edits: [...UPDATE.edits, { path: helper.path, find: "(cents) => cents;", replace: "(cents) => cents;\nexport const euros = (cents) => (cents / 100).toFixed(2);" }], changed: [...UPDATE.changed, { file: helper.path, test: "amount", criterion: "AC-1", change: "It gives euros as well." }] },
          { edits: [{ path: names, find: "import { amount }", replace: "import { euros }" }, { path: names, find: "amount(600)", replace: "euros(600)" }], changed: [{ file: names, test: "one of 600 costs 600", criterion: "AC-1", change: "It expected 600. It expects '6.00'." }] },
        ],
        defect_report: [{ outdated: [{ file: names, tests: ["one of 600 costs 600"], criterion: "AC-1", why: "It expects 600." }] }],
      },
      { workspace: await cents([uses, shared]) },
    );
    expect(result.reason).toBeUndefined();
    expect(ofType(events, "update.tried").map((e) => [e.file, e.along, e.exitCode])).toEqual([
      ["test/cart.test.js", [helper.path], 1],
      [names, [helper.path], 1],
    ]);
    expect(ofType(events, "update.tried")[1]?.outputTail).not.toContain("SyntaxError");
  });

  it("is tried by the file that says where the code is, where that is all that changes in a test", async () => {
    const both = [TOTAL, COUNT].map((test) => ({ file: "test/cart.test.js", test, criterion: "AC-1", change: "It imported cart.js. It imports basket.js." }));
    const { result, provider, events } = await runEuros({
      ...whole,
      prd: [{ ...(whole["prd"]?.[0] as object), acceptanceCriteria: [{ id: "AC-1", statement: "The cart's functions are imported from the basket module." }, { id: "AC-2", statement: "Nothing is left under the old name." }] }],
      architecture: [whole["architecture"]?.[0] as ScriptedReply, { ...design, components: [{ name: "basket", responsibility: "The cart", files: ["src/basket.js"] }], interfaces: [{ file: "src/basket.js", contract: "total, count" }], outdated: [{ ...OUTDATED, tests: [TOTAL, COUNT], why: "They import the old module." }] }],
      task_plan: [{ tasks: [task("T-1", ["src/cart.js", "src/basket.js"], ["AC-1", "AC-2"])] }],
      test_update: [{ edits: [{ path: "test/cart.test.js", find: "../src/cart.js", replace: "../src/basket.js" }], changed: both }],
      "change_set:T-1": [{ taskId: "T-1", summary: "Move", files: [file("src/basket.js", (CART_EDITS[0]?.find ?? "").concat("\n}\n\nexport function count(items) {\n  return items.reduce((sum, item) => sum + item.quantity, 0);\n}\n"))], deletes: ["src/cart.js"] }],
      test_suite: [whole["test_suite"]?.[0] as ScriptedReply, SUITE],
    });
    expect(result.reason).toBeUndefined();
    expect(ofType(events, "update.tried").map((e) => [e.file, e.exitCode])).toEqual([["test/cart.test.js", 1]]);
    // QA is asked once about the line every test of the file rests on, and then it is the reviewer's to judge.
    expect(refused(events, "test_update")).toEqual([expect.stringContaining("your edits change what the tests in test/cart.test.js share: `import from ../src/cart.js`.")]);
    expect(times(provider, "review", "tests")).toBe(1);
    expect(ofType(events, "run.finished")).toMatchObject([{ testsChanged: 1 }]);
    // The file was tried as one, and what came of it is said once for the two tests in it.
    expect(result.pullRequest?.body).toContain(
      `- test/cart.test.js: "${TOTAL}" (AC-1). It imported cart.js. It imports basket.js.\n` +
        `- test/cart.test.js: "${COUNT}" (AC-1). It imported cart.js. It imports basket.js. With the file changed so, the project's tests fail on the project as it was before this work, as they should.\n` +
        `- test/cart.test.js: what its tests share changed as well.`,
    );
  });
});
