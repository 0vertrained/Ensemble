import { describe, expect, it } from "vitest";
import type { FileWrite, RunEvent, ScriptedReply, TeamConfigInput, Workspace } from "../src/index.js";
import { CART_EDITS, CART_TEST, COUNT, OUTDATED, TOTAL, UPDATE, asked, cents, eurosScript, ofType, refused, runEuros, smallEurosScript, times } from "./euros.js";

/**
 * What a change does to tests that were there before it, besides what it says of itself: a test that is no
 * longer run, a value that several tests rest on, a file that goes. Each is put to whoever wrote the change,
 * once, and whatever comes of it the owner reads about it at the end. Nothing is tried at a desk here.
 */
const untried: TeamConfigInput = { trial: false };
const small: TeamConfigInput = { trial: false, team: "sized" };
const edit = (find: string, replace: string) => ({ path: "test/cart.test.js", find, replace });
const file = (path: string, content: string): FileWrite => ({ path, content });
const read = (...paths: string[]): ScriptedReply => ({ use_tools: paths.map((path) => ({ tool: "read_file", path })) });
/** What the pull request says of the tests that were changed. */
const told = (body: string | undefined): string => (body ?? "").split("\n## ").find((part) => part.startsWith("Existing tests that were changed"))?.trimEnd() ?? "";

const GOLDEN = file("test/golden/total.txt", "600\n");
const GOES_BY_IT = file("test/golden.test.js", 'import assert from "node:assert/strict";\nimport { readFileSync } from "node:fs";\nimport { test } from "node:test";\nimport { total } from "../src/cart.js";\n\ntest("the total is the golden one", () => {\n  assert.equal(String(total([{ price: 600, quantity: 1 }])), readFileSync(new URL("./golden/total.txt", import.meta.url), "utf8").trim());\n});\n');
const CENTS = file("test/cents.test.js", 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { total } from "../src/cart.js";\n\ntest("total is a number of cents", () => {\n  assert.equal(typeof total([]), "number");\n});\n\ntest("an empty cart costs nothing", () => {\n  assert.ok(Number(total([])) === 0);\n});\n');
/** A shop whose only test compares with a file of text. */
async function golden(): Promise<Workspace> {
  const workspace = await cents([GOLDEN, GOES_BY_IT]);
  await workspace.remove(["test/cart.test.js"]);
  return workspace;
}

describe("QA's change to tests the project had", () => {
  const removed = { file: CENTS.path, tests: ["total is a number of cents"], criterion: "AC-1", why: "There are no cents any more." };
  it.each<[string, { outdated?: unknown[]; update: object; workspace?: () => Promise<Workspace>; asks: string; says: string; files?: number }]>([
    [
      "a value that all of them share",
      {
        update: { ...UPDATE, edits: [edit("const ITEMS = [{ price: 250, quantity: 2 }, { price: 100, quantity: 1 }];", "const ITEMS = [{ price: 200, quantity: 3 }];"), ...UPDATE.edits] },
        asks: "your edits change what the tests in test/cart.test.js share: `const ITEMS = [{ price: 250, quantity: 2 }, { price: 100, quantity: 1 }];`. Every test there rests on that, the ones no criterion contradicts as well.",
        says: "- test/cart.test.js: what its tests share changed as well.",
      },
    ],
    [
      "a test that is now the only one that is run",
      {
        update: { ...UPDATE, edits: [edit(`test("${TOTAL}", () => {\n  assert.equal(total(ITEMS), 600);`, `test.only("${TOTAL}", () => {\n  assert.equal(total(ITEMS), "6.00");`)] },
        asks: `test/cart.test.js now has \`test.only("${TOTAL}", () => {\`, which keeps a test from being run. A test that is not run holds nothing.`,
        says: `- test/cart.test.js now has \`test.only("${TOTAL}", () => {\`, which keeps tests from being run.`,
      },
    ],
    [
      "a test it changes and does not name",
      {
        update: { ...UPDATE, edits: [...UPDATE.edits, edit("assert.equal(count(ITEMS), 3);", "assert.ok(count(ITEMS));")] },
        asks: `your edits change "${COUNT}" in test/cart.test.js, and changed does not name it.`,
        says: `- test/cart.test.js: "${COUNT}" changed as well, and QA named no criterion for it.`,
      },
    ],
    [
      "a test that goes with the file it is in",
      {
        outdated: [OUTDATED, removed],
        update: { ...UPDATE, deletes: [CENTS.path], changed: [...UPDATE.changed, { file: CENTS.path, test: "total is a number of cents", criterion: "AC-1", change: "Nothing gives cents any more." }] },
        workspace: () => cents([CENTS]),
        asks: 'you remove test/cents.test.js, and "an empty cart costs nothing" with it, which changed does not name.',
        says: '- test/cents.test.js: "total is a number of cents" (AC-1). Nothing gives cents any more.\n- test/cents.test.js is gone, and "an empty cart costs nothing" with it.',
        files: 2,
      },
    ],
  ])("is questioned once about %s, and the owner is told of it if it stays", async (_, { outdated = [OUTDATED], update, workspace = cents, asks, says, files = 1 }) => {
    const script = eurosScript(outdated);
    const opened = outdated.map((one) => (one as { file: string }).file);
    const { result, provider, events } = await runEuros({ ...script, architecture: [read("src/cart.js", ...opened), script["architecture"]?.[1] as ScriptedReply], test_update: [update] }, { config: untried, workspace: await workspace() });
    expect(result.reason).toBeUndefined();
    expect(refused(events, "test_update")).toEqual([expect.stringContaining(asks)]);
    // It stands by it, and the reviewer decides.
    expect(times(provider, "test_update")).toBe(2);
    expect(times(provider, "review", "tests")).toBe(1);
    expect(told(result.pullRequest?.body)).toContain(says);
    expect(asked(provider, "release_note").prompt).toContain(says);
    expect(ofType(events, "run.finished")).toMatchObject([{ testsChanged: files }]);
  });

  it("is told of where it is a file that a test compares with", async () => {
    const outdated = [{ file: GOLDEN.path, tests: ["the total is the golden one"], criterion: "AC-1", why: "It holds 600, and the criterion says '6.00'." }];
    const script = eurosScript(outdated);
    const { result, events, workspace } = await runEuros(
      {
        ...script,
        architecture: [read("src/cart.js", GOLDEN.path), script["architecture"]?.[1] as ScriptedReply],
        test_suite: [read(GOES_BY_IT.path), script["test_suite"]?.[1] as ScriptedReply],
        test_update: [{ edits: [{ path: GOLDEN.path, find: "600", replace: "6.00" }], changed: [{ file: GOLDEN.path, test: "the total is the golden one", criterion: "AC-1", change: "It held 600. It holds 6.00." }] }],
      },
      { config: untried, workspace: await golden() },
    );
    expect(result.reason).toBeUndefined();
    expect(await workspace.read(GOLDEN.path)).toBe("6.00\n");
    expect(refused(events, "test_update")).toEqual([]);
    expect(told(result.pullRequest?.body)).toContain('- test/golden/total.txt: "the total is the golden one" (AC-1). It held 600. It holds 6.00.');
    expect(ofType(events, "run.finished")).toMatchObject([{ testsChanged: 1 }]);
  });

  it("can answer for every test the design may name, and is shown a long list only as far as it can be read", async () => {
    const names = (which: string): string[] => Array.from({ length: 30 }, (_, i) => `case ${which} ${i}`);
    const body = (which: string): string =>
      `import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { total } from "../src/cart.js";\n\n${names(which).map((name, i) => `test("${name}", () => {\n  assert.equal(total([{ price: ${i}, quantity: 1 }]), ${i});\n});\n`).join("\n")}`;
    const files = ["a", "b", "c"].map((which) => file(`test/${which}.test.js`, body(which)));
    const script = eurosScript(["a", "b", "c"].map((which) => ({ file: `test/${which}.test.js`, tests: names(which), criterion: "AC-1", why: "They expect cents." })));
    const update = {
      edits: files.flatMap(({ path }) => names("").map((_, i) => ({ path, find: `quantity: 1 }]), ${i});`, replace: `quantity: 1 }]), "${(i / 100).toFixed(2)}");` }))),
      changed: ["a", "b", "c"].flatMap((which) => names(which).map((test) => ({ file: `test/${which}.test.js`, test, criterion: "AC-1", change: "It is in euros." }))),
    };
    // First with all three files emptied, and one test of each named.
    const emptied = { edits: files.map(({ path, content }) => ({ path, find: content.slice(content.indexOf("test(\"")), replace: "" })), changed: update.changed, stands: [] };
    const workspace = await cents(files);
    await workspace.remove(["test/cart.test.js"]);
    const { result, events } = await runEuros(
      {
        ...script,
        architecture: [read("src/cart.js", ...files.map((one) => one.path)), script["architecture"]?.[1] as ScriptedReply],
        test_suite: [read("test/a.test.js"), script["test_suite"]?.[1] as ScriptedReply],
        test_update: [{ ...emptied, changed: update.changed.slice(0, 1).concat(update.changed.slice(30, 31), update.changed.slice(60, 61)) }, update],
      },
      { config: untried, workspace },
    );
    expect(result.reason).toBeUndefined();
    expect(refused(events, "test_update")).toHaveLength(1);
    expect(refused(events, "test_update")[0]).toContain('test/a.test.js no longer has "case a 1", "case a 2",');
    expect(told(result.pullRequest?.body).split("\n").filter((line) => line.startsWith("- "))).toHaveLength(90);
    expect(ofType(events, "run.finished")).toMatchObject([{ testsChanged: 3 }]);
  });
});

describe("a small job's change to tests the project had", () => {
  /** The design gives the developer the file, and says nothing of a test in it being out of date. */
  const with_ = (content: string): Record<string, ScriptedReply[]> => {
    const script = smallEurosScript({ outdated: [], tests: ["test/cart.test.js", "test/euros.test.js"] });
    const first = script["change_set:T-1"]?.[0] as { files: FileWrite[] };
    return { ...script, "change_set:T-1": [{ ...first, edits: CART_EDITS, files: [...first.files, file("test/cart.test.js", content)] }] };
  };
  const events = (all: readonly RunEvent[]) => ({ asked: refused(all, "change_set"), changed: ofType(all, "run.finished")[0]?.testsChanged });

  it.each([
    [
      "wrapped in a group that is skipped",
      `${CART_TEST.replace("import { test }", "import { describe, test }").replace('test("total', 'describe.skip("before euros", () => {\n\ntest("total')}\n});\n`,
      'test/cart.test.js now has `describe.skip("before euros", () => {`, which keeps tests from being run.',
      '- test/cart.test.js now has `describe.skip("before euros", () => {`, which keeps tests from being run.',
    ],
    [
      "behind the end of the program",
      CART_TEST.replace("const ITEMS", "process.exit(0);\n\nconst ITEMS"),
      "test/cart.test.js now has `process.exit(0);`, which keeps tests from being run.",
      "- test/cart.test.js now has `process.exit(0);`, which keeps tests from being run.",
    ],
    [
      "turned into a comment",
      CART_TEST.replace('test("total', '/*\n\ntest("total').concat("\n*/\n"),
      `your change alters or removes "${TOTAL}", "${COUNT}" in test/cart.test.js. They were there before this work, and say what has to keep working.`,
      `- test/cart.test.js: "${TOTAL}"\n- test/cart.test.js: "${COUNT}"`,
    ],
    [
      "given something else to test",
      CART_TEST.replace("../src/cart.js", "./stub.js"),
      "your change alters what the tests in test/cart.test.js share: `import from ../src/cart.js`. What was there before this work says what has to keep working, as much as the tests do.",
      "- test/cart.test.js: what its tests share",
    ],
  ])("is questioned once where they are %s, and the owner is told of it if they stay so", async (_, content, asks, says) => {
    const stub = file("test/stub.js", 'export const total = () => 600;\nexport const count = () => 3;\n');
    const run = await runEuros(with_(content), { config: small, workspace: await cents([stub]) });
    expect(run.result.reason).toBeUndefined();
    expect(events(run.events)).toEqual({ asked: [expect.stringContaining(asks)], changed: 1 });
    expect(times(run.provider, "change_set", "T-1")).toBe(2);
    // Its reviewer is told what a test that was there is worth, and the owner reads what became of it.
    expect(asked(run.provider, "review", "T-1").prompt).toContain("One that was changed, loosened, removed or kept from being run is a major finding too, unless a criterion contradicts what it expected.");
    expect(told(run.result.pullRequest?.body)).toBe(`Existing tests that were changed\nThese were in the project before this work, and its developer changed them with the code.\n${says}`);
  });

  it("is questioned once where it is a value that a test compares with, and not where the design named it", async () => {
    const change = (outdated: unknown[], holds: string): Record<string, ScriptedReply[]> => {
      const script = smallEurosScript({ outdated, tests: [GOLDEN.path, "test/euros.test.js"] });
      const first = script["change_set:T-1"]?.[0] as { files: FileWrite[] };
      return { ...script, architecture: [read("src/cart.js", GOLDEN.path), script["architecture"]?.[1] as ScriptedReply], "change_set:T-1": [{ ...first, edits: CART_EDITS, files: [...first.files, file(GOLDEN.path, holds)] }] };
    };
    const unnamed = await runEuros(change([], "6.00\n"), { config: small, workspace: await golden() });
    expect(unnamed.result.reason).toBeUndefined();
    expect(events(unnamed.events)).toEqual({ asked: [expect.stringContaining("your change alters what test/golden/total.txt holds, which the project's tests go by: `600`, `6.00`.")], changed: 1 });
    expect(told(unnamed.result.pullRequest?.body)).toContain("- test/golden/total.txt: what it holds");

    const outdated = [{ file: GOLDEN.path, tests: ["the total is the golden one"], criterion: "AC-1", why: "It holds 600, and the criterion says '6.00'." }];
    const named = await runEuros(change(outdated, "6.00\n"), { config: small, workspace: await golden() });
    expect(named.result.reason).toBeUndefined();
    expect(events(named.events)).toEqual({ asked: [], changed: 1 });
    expect(told(named.result.pullRequest?.body)).toContain("- test/golden/total.txt: what it holds");
  });
});

describe("a test file that is too long to be handed over whole", () => {
  it("is not opened, because a run that is continued could not start from what it held", async () => {
    const long = file("test/cart.test.js", `${CART_TEST}\n${`// ${"x".repeat(120)}\n`.repeat(4_200)}`);
    const right = eurosScript([])["architecture"]?.[1] as ScriptedReply;
    const { events } = await runEuros(
      { ...eurosScript(), architecture: [...(eurosScript()["architecture"] as ScriptedReply[]), right], defect_report: [{ defects: [{ owner: "T-2", description: "The total is text now." }] }] },
      { config: { ...untried, limits: { testRounds: 0 } }, workspace: await cents([long]) },
    );
    expect(refused(events, "architecture").at(-1)).toContain("outdated names test/cart.test.js, which is too long a file to be changed here: it has more than 512,000 bytes. Take it out.");
    expect(ofType(events, "artifact.accepted").filter((e) => e.kind === "architecture")).toHaveLength(1);
  });
});
