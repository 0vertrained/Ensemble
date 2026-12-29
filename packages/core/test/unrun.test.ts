/**
 * Work that brings tests which are never run: they are in a place where the test command does not look. Every test passes
 * then, and none of them is among those. The replies are scripted. The files, the tests, the counting and the log are real.
 */
import { describe, expect, it } from "vitest";
import { type RunEvent, type ScriptedProvider, type ScriptedReply, type Workspace } from "../src/index.js";
import { endsAsItWouldHave, type Scenario, type Tests } from "./cuts.js";
import { tempWorkspace } from "./helpers.js";
import { CART, CART_EDITS, CART_TEST, DISCOUNT_TESTS, ONE_CHANGE, runOnly, runShop, shop, shopScript, smallShopScript } from "./shop.js";

const ofType = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T) => events.filter((event): event is Extract<RunEvent, { type: T }> => event.type === type);
const prompts = (provider: ScriptedProvider, role: string): string[] => provider.requests.filter((request) => request.role === role).map((request) => request.prompt);
const approve = { verdict: "approve", findings: [] };

const AWAY = "test/codes/discount.test.js";
const HOME = "test/discount.test.js";
/** The change with its tests in a folder of their own, where this command does not look. */
const config = { trial: true, testCommand: "node --test test/*.test.js" };
const DEEPER = DISCOUNT_TESTS.replace("../src/", "../../src/");
const away = { ...ONE_CHANGE, files: [ONE_CHANGE.files[0], { path: AWAY, content: DEEPER }] } as { taskId: string; summary: string; files: { path: string; content: string }[]; edits: object[] };
const home = { taskId: "T-0", summary: "The tests are where the others are.", files: [{ path: HOME, content: DISCOUNT_TESTS }], deletes: [AWAY] };
const stays = { taskId: "T-0", summary: "They are for the nightly job, which looks there." };
const TWO = { files: [AWAY] };
const SAID = `The tests that this work brings in ${AWAY} are never run by the test command.`;

describe("a change whose own tests are never run", () => {
  it("goes back to the one agent that made it, which is told where the project's tests are, and lands once they are run", async () => {
    const { result, provider } = await runOnly({ "change_set:T-0": [away, home], "review:T-0": [approve] }, undefined, config);
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    const [first, second] = ofType(result.events, "trial.ran");
    expect([first?.exitCode, first?.unrun, first?.still]).toEqual([0, TWO, { had: 1, runs: 1 }]);
    expect(second).toMatchObject({ exitCode: 0, tests: { passed: 3, failed: 0 } });
    expect(second).not.toHaveProperty("unrun");
    expect(ofType(result.events, "rework.requested")).toMatchObject([{ taskId: "T-0", source: "trial", round: 1, reasons: [`the tests that this work brings in ${AWAY} are never run by the test command`] }]);
    const told = prompts(provider, "developer")[1] ?? "";
    expect(told).toContain(`The tests pass with it. Those the project had passed before it as well. ${SAID}\nA test that is never run proves nothing. Put yours where the test command finds them: the project's own are in test/.`);
    expect(told).toContain("To move a file, name the old one in deletes and put it in files under its new name.");
    expect(told).toContain("Only where they are there for another command, as tests that need a browser are, leave your change as it is: send no files, edits or deletes, and say why in the summary.");
    // Its reviewer reads the version whose tests are run, and there is nothing to tell its owner.
    expect(prompts(provider, "reviewer")).toHaveLength(1);
    expect(prompts(provider, "reviewer")[0]).not.toContain("never run by the test command");
    expect(ofType(result.events, "command.ran")[0]).not.toHaveProperty("unrun");
    expect(ofType(result.events, "run.finished")[0]).not.toHaveProperty("unrun");
    expect(result.pullRequest?.body).not.toContain("never run by the test command");
  });

  it("goes back once. Where its author stands by it, its reviewer reads why, and its owner is told in the end", async () => {
    const { result, provider } = await runOnly({ "change_set:T-0": [away, stays], "review:T-0": [approve] }, undefined, config);
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "trial.ran").map((event) => event.unrun)).toEqual([TWO, TWO]);
    expect(ofType(result.events, "rework.requested")).toHaveLength(1);
    const [asked] = prompts(provider, "reviewer") as [string];
    expect(asked).toContain(`${SAID} They prove nothing that way. Its author was shown this and left the change as it is. That is a major finding about \`tests\`, unless they are there for another command.`);
    // It is told and held against nothing: what the project's own tests hold is as it was.
    expect(ofType(result.events, "gate.evaluated").map((event) => [event.gate, event.passed])).toEqual([["review", true], ["tests", true]]);
    expect(ofType(result.events, "command.ran")[0]?.unrun).toEqual(TWO);
    expect(ofType(result.events, "run.finished")[0]).toMatchObject({ status: "succeeded", unrun: TWO });
    expect(result.pullRequest?.body).toContain(`- ${SAID} They prove nothing yet.`);
  });

  it("is told that one file of them is never run, and nothing yet of what the others hold", async () => {
    // Those at home are run, and fail without the change. That is found out once all of them are run.
    const both = { ...away, files: [...away.files, { path: HOME, content: DISCOUNT_TESTS }] };
    const { result } = await runOnly({ "change_set:T-0": [both, { ...home, files: [] }], "review:T-0": [approve] }, undefined, config);
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "trial.ran").map((event) => [event.unrun, event.oldCode?.files])).toEqual([[TWO, undefined], [undefined, [HOME]]]);
  });

  it("goes to its reviewer with that where no round is left for what a trial found, and back again for what the reviewer makes of it", async () => {
    const no = { verdict: "request_changes", findings: [{ severity: "major", file: AWAY, comment: "Nothing runs these tests.", about: "tests", shows: "every one of them could fail and the command would pass" }] };
    const { result, provider } = await runOnly({ "change_set:T-0": [away, home], "review:T-0": [no, approve] }, undefined, { ...config, limits: { trialRounds: 0 } });
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "rework.requested").map((event) => event.source)).toEqual(["review"]);
    expect(prompts(provider, "reviewer")[0]).toContain(`${SAID} They prove nothing that way. That is a major finding about \`tests\``);
    expect(ofType(result.events, "run.finished")[0]).not.toHaveProperty("unrun");
  });

  it("goes back to the developer of a small job in the same way, and of a whole team its tester's tests are told of", async () => {
    const small = (smallShopScript()["change_set:T-1"] ?? []).at(-1) as { files: { path: string; content: string }[] };
    const [code, tests] = [small.files.filter((file) => !file.path.startsWith("test/")), small.files.filter((file) => file.path.startsWith("test/"))];
    const design = (smallShopScript()["architecture"] ?? []).at(-1) as object;
    const look = (smallShopScript()["architecture"] ?? [])[0] as ScriptedReply;
    const moved = { ...small, taskId: "T-1", files: [...code, { path: AWAY, content: tests[0]?.content.replace("../src/", "../../src/") ?? "" }] };
    const job = await runShop({ ...smallShopScript(), architecture: [look, { ...design, tests: [AWAY] }], "change_set:T-1": [moved, { ...stays, taskId: "T-1" }] }, undefined, { ...config, team: "short" });
    expect(job.result.reason).toBeUndefined();
    expect(ofType(job.result.events, "rework.requested")).toMatchObject([{ taskId: "T-1", source: "trial", reasons: [expect.stringContaining(`in ${AWAY} are never run`)] }]);
    expect(prompts(job.provider, "reviewer")[0]).toContain("Its author was shown this and left the change as it is");
    expect(ofType(job.result.events, "run.finished")[0]?.unrun).toEqual(TWO);

    const suite = (shopScript()["test_suite"] ?? []) as [ScriptedReply, { files: object[]; covers: object[] }];
    const whole = await runShop({ test_suite: [suite[0], { ...suite[1], files: [{ path: AWAY, content: DEEPER }] }] }, undefined, { ...config, team: "whole" });
    expect(whole.result.reason).toBeUndefined();
    expect(ofType(whole.result.events, "rework.requested")).toEqual([]);
    expect(ofType(whole.result.events, "command.ran")[0]?.unrun).toEqual(TWO);
    expect(whole.result.pullRequest?.body).toContain(`- ${SAID} They prove nothing yet.`);
  });

  it("is no matter for a developer where they are its tester's, whose files it may not touch", async () => {
    // One file of QA's is run and fails. Both tasks are opened again, and the second is tried once the first has put that right.
    const suite = (shopScript()["test_suite"] ?? []) as [ScriptedReply, { files: object[]; covers: object[] }];
    const change = (shopScript()["change_set:T-1"] ?? [])[0] as { files: { path: string; content: string }[] };
    const twenty = { ...change, files: change.files.map((file) => ({ ...file, content: file.content.replace("0.1", "0.2") })) };
    const ten = { taskId: "T-1", summary: "Ten percent.", edits: [{ path: "src/discount.js", find: "0.2", replace: "0.1" }] };
    const cents = (shopScript()["change_set:T-2"] ?? [])[0] as ScriptedReply;
    const says = { taskId: "T-2", summary: "total is in cents.", edits: [{ path: "src/cart.js", find: "export function total(items, code) {", replace: "// In cents.\nexport function total(items, code) {" }] };
    const { result } = await runShop({ test_suite: [suite[0], { ...suite[1], files: [{ path: AWAY, content: DEEPER }, { path: HOME, content: DISCOUNT_TESTS }] }], "change_set:T-1": [twenty, ten] as ScriptedReply[], "change_set:T-2": [cents, says], defect_report: [{ defects: [{ owner: "T-1", description: "SAVE10 takes twenty percent off." }, { owner: "T-2", description: "Nothing says that total is in cents." }] }] }, undefined, { ...config, team: "whole" });
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "rework.requested").map((event) => [event.taskId, event.source])).toEqual([["T-1", "tests"], ["T-2", "tests"]]);
    expect(ofType(result.events, "trial.ran").map((event) => [event.taskId, event.before, event.unrun])).toEqual([["T-1", "passed", undefined], ["T-2", "passed", undefined], ["T-1", "failed", undefined], ["T-2", "passed", undefined]]);
    expect(ofType(result.events, "run.finished")[0]).toMatchObject({ status: "succeeded", unrun: TWO });
  });

  it("is not sent back for it while not all of the project's own tests are run, which is worse", async () => {
    // The script runs one file of the project's two by now, and the new tests are in neither place.
    const made = await shop();
    await made.write([{ path: "package.json", content: '{ "name": "shop", "type": "module", "scripts": { "test": "node --test test/*.test.js" } }\n' }, { path: "test/more.test.js", content: CART_TEST.replace("total multiplies", "total still multiplies") }]);
    const fewer = { ...away, edits: [...away.edits, { path: "package.json", find: "test/*.test.js", replace: "test/cart.test.js" }] };
    const { result } = await runOnly({ "change_set:T-0": [fewer, { ...home, edits: [{ path: "package.json", find: "test/cart.test.js", replace: "test/*.test.js" }] }], "review:T-0": [approve] }, made, { ...config, testCommand: "npm test" });
    expect(result.reason).toBeUndefined();
    const [first, second] = ofType(result.events, "trial.ran");
    expect([first?.lost, first?.unrun]).toEqual([true, undefined]);
    expect(second).not.toHaveProperty("unrun");
    expect(ofType(result.events, "rework.requested")).toMatchObject([{ reasons: ["with it, of the 2 tests the project had, one is still run"] }]);
  });
});

describe("a run with such a change, cut off at any point and continued", () => {
  // What the shop's tests would say, read off its files, so that a run cut at every event starts no processes.
  const tests: Tests = async (at: Workspace) => {
    const files = (await at.list(100)).filter((path) => /^test\/[^/]+\.test\.js$/.test(path));
    const has = (await at.read("src/discount.js")) !== null;
    let [passed, failed] = [0, 0];
    for (const path of files) {
      const text = (await at.read(path)) ?? "";
      // A file that asks for one that is not there breaks off as a whole.
      if (text.includes("SAVE10") && !has) failed += 1;
      else passed += text.match(/^test\(/gm)?.length ?? 0;
    }
    return { exitCode: failed > 0 ? 1 : 0, outputTail: `ℹ tests ${passed + failed}\nℹ pass ${passed}\nℹ fail ${failed}`, tests: { passed, failed } };
  };
  const team = { developers: 2, models: { fast: "f", strong: "s" }, team: "sized", commands: false, ...config } as const;
  const scenario = { request: { title: "Add discount codes", body: "total should accept a discount code. SAVE10 takes 10% off." }, workspace: shop, tests, config: team };

  it("ends as it would have, whether its author moves them or stands by it", async () => {
    const moved: Scenario = { ...scenario, script: () => ({ "change_set:T-0": [away, home], "review:T-0": [approve] }) };
    const first = await endsAsItWouldHave(moved);
    expect(ofType(first, "trial.ran").map((event) => event.unrun)).toEqual([TWO, undefined]);
    expect(ofType(first, "rework.requested")).toHaveLength(1);
    const stood: Scenario = { ...scenario, script: () => ({ "change_set:T-0": [away, stays], "review:T-0": [approve] }) };
    const second = await endsAsItWouldHave(stood);
    expect(ofType(second, "rework.requested")).toHaveLength(1);
    expect(ofType(second, "run.finished")[0]?.unrun).toEqual(TWO);
  }, 120_000);
});

describe("the case of the real run", () => {
  // Python's own runner looks into a folder only where that has a file called __init__.py.
  const workspace = async (): Promise<Workspace> => {
    const made = await tempWorkspace();
    await made.write([
      { path: "shop/__init__.py", content: "def total(cents, code=None):\n    return cents\n" },
      { path: "tests/__init__.py", content: "" },
      { path: "tests/test_syntax/__init__.py", content: "" },
      { path: "tests/test_syntax/extensions/__init__.py", content: "" },
      { path: "tests/test_syntax/blocks/__init__.py", content: "" },
      { path: "tests/test_syntax/blocks/test_a.py", content: "import unittest\n\n\nclass TestA(unittest.TestCase):\n    def test_a(self):\n        self.assertTrue(True)\n" },
      { path: "tests/test_syntax/blocks/test_b.py", content: "import unittest\n\n\nclass TestB(unittest.TestCase):\n    def test_b(self):\n        self.assertTrue(True)\n" },
      { path: "tests/test_syntax/extensions/test_total.py", content: "import unittest\n\nfrom shop import total\n\n\nclass TestTotal(unittest.TestCase):\n    def test_is_the_sum(self):\n        self.assertEqual(total(100), 100)\n" },
    ]);
    return made;
  };
  const python = { trial: true, testCommand: "python3 -m unittest discover -s tests -t .", testDir: "tests/" };
  const file = "tests/extensions/test_codes.py";
  const body = "import unittest\n\nfrom shop import total\n\n\nclass TestCodes(unittest.TestCase):\n    def test_save10(self):\n        self.assertEqual(total(1000, 'SAVE10'), 900)\n\n    def test_no_code(self):\n        self.assertEqual(total(1000, 'NOPE'), 1000)\n";
  const code = { path: "shop/__init__.py", find: "    return cents\n", replace: "    return cents * 9 // 10 if code == 'SAVE10' else cents\n" };

  it("is found, and the author is shown the folder of the same name that the project has", async () => {
    const made = await workspace();
    const works = await made.run(python.testCommand, 60_000);
    if (works.exitCode !== 0) return;
    const change = { taskId: "T-0", summary: "SAVE10 takes ten percent off.", files: [{ path: file, content: body }], edits: [code] };
    const right = { taskId: "T-0", summary: "The tests are beside the others.", files: [{ path: "tests/test_syntax/extensions/test_codes.py", content: body }], deletes: [file] };
    const { result, provider } = await runOnly({ "change_set:T-0": [change, right], "review:T-0": [approve] }, made, python);
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "trial.ran").map((event) => [event.tests?.passed, event.unrun])).toEqual([[3, { files: [file] }], [5, undefined]]);
    expect(prompts(provider, "developer")[1]).toContain("the project's own are in tests/test_syntax/extensions/, tests/test_syntax/blocks/.");
  });
});

/** Nothing is asked of a change that says nothing of tests. */
it("leaves a change alone that brings none", async () => {
  const none = { taskId: "T-0", summary: "Total takes a code.", files: [ONE_CHANGE.files[0]], edits: CART_EDITS };
  const { result } = await runOnly({ "change_set:T-0": [none, none], "review:T-0": [approve] }, undefined, config);
  expect(result.reason).toBeUndefined();
  expect(ofType(result.events, "trial.ran")[0]).not.toHaveProperty("unrun");
  expect(CART).toContain("export function total");
});
