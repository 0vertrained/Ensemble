import { describe, expect, it } from "vitest";
import type { FileWrite, ScriptedReply } from "../src/index.js";
import { CART_EDITS, CART_TEST, COUNT, OUTDATED, STEADFAST, TOTAL, UPDATE, UPDATED_TEST, WRONG_MONEY, asked, cents, eurosScript, ofType, refused, runEuros, sentBack, times } from "./euros.js";

const edit = (find: string, replace: string) => ({ path: "test/cart.test.js", find, replace });
/** The same change as QA's, with one more edit or one more word in it. */
const updateWith = (more: { edits?: object[]; deletes?: string[]; changed?: object[]; stands?: object[] }) => ({
  edits: [...UPDATE.edits, ...(more.edits ?? [])],
  deletes: more.deletes ?? [],
  changed: [...UPDATE.changed, ...(more.changed ?? [])],
  stands: more.stands ?? [],
});
const approve = { verdict: "approve", findings: [] };

describe("a test the design says is out of date", () => {
  it("is brought up to date before any code is written, and the code is held to it", async () => {
    const { result, provider, workspace, events } = await runEuros(eurosScript());
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");

    // The expectation the requirement changed is changed, and the test beside it is as it was.
    expect(await workspace.read("test/cart.test.js")).toBe(UPDATED_TEST);

    // QA first, then the developers. The harness saw the changed test fail on the project as it was.
    const order = events.flatMap((e) =>
      e.type === "artifact.accepted" && ["test_update", "change_set", "test_suite"].includes(e.kind)
        ? [`${e.kind} ${e.subject ?? ""}`.trim()]
        : e.type === "update.tried"
          ? [`tried ${e.file} round ${e.round}: ${e.exitCode === 0 ? "passes" : "fails"}`]
          : e.type === "gate.evaluated" && e.gate !== "plan_approval"
            ? [`${e.gate}${e.subject === undefined ? "" : ` ${e.subject}`}: ${e.passed}`]
            : e.type === "files.written"
              ? [`${e.agent} wrote ${e.paths.join(", ")}`]
              : [],
    );
    expect(order).toEqual([
      "test_update",
      "tried test/cart.test.js round 1: fails",
      "review tests: true",
      "qa wrote test/cart.test.js",
      "change_set T-1",
      "review T-1: true",
      "developer-1 wrote src/money.js",
      "change_set T-2",
      "review T-2: true",
      "developer-1 wrote src/cart.js",
      "test_suite",
      "qa wrote test/euros.test.js",
      "tests: true",
      "security: true",
    ]);

    // The first task only begins what the test now expects, so it is tried with the test as it was, and passes.
    // The second finishes it, and is tried with the test as it is.
    expect(ofType(events, "trial.ran").map((t) => [t.taskId, t.exitCode === 0, t.before, t.asBefore])).toEqual([
      ["T-1", true, "passed", ["test/cart.test.js"]],
      ["T-2", true, "passed", undefined],
    ]);
    expect(ofType(events, "rework.requested")).toEqual([]);

    // The owner was told before approving the plan, and is told at the end that a check was changed.
    expect(ofType(events, "approval.requested")).toMatchObject([{ outdated: 1 }]);
    expect(ofType(events, "run.finished")).toMatchObject([{ status: "succeeded", testsChanged: 1 }]);
    expect(result.pullRequest?.body).toContain(
      `## Existing tests that were changed\nThese were in the project before this work. QA brought them up to date without seeing the code, and a reviewer held each change to its criterion.\n` +
        `- test/cart.test.js: "${TOTAL}" (AC-1). It expected 600. It expects '6.00'. With the file changed so, the project's tests fail on the project as it was before this work, as they should.`,
    );
  });

  it("is shown to each role with what that role needs to know of it", async () => {
    const { provider } = await runEuros(eurosScript());
    expect(asked(provider, "architecture").prompt).toContain("In outdated, name the ones an acceptance criterion makes untrue");
    expect(asked(provider, "task_plan").prompt).toContain(
      "The tests the design lists in outdated are QA's as well: it brings them up to date before any task starts. Give the criterion such a test is listed with to every task whose work the test needs to pass, because the harness holds the last of those tasks to it.",
    );
    // QA is shown the test and the reason, and none of the code.
    const qa = asked(provider, "test_update").prompt;
    expect(qa).toContain(`- test/cart.test.js: "${TOTAL}". The architect says AC-1 makes it untrue: It expects 600, and the criterion says '6.00'.`);
    expect(qa).toContain("assert.equal(total(ITEMS), 600);");
    expect(qa).toContain("The harness then tries your change, one test file at a time, on a copy of the project as it was before this work. The tests should fail there");
    expect(qa).not.toContain("sum + item.price");
    // The reviewer sees the change as a diff, and what the harness found.
    const reviewer = asked(provider, "review", "tests").prompt;
    expect(reviewer).toContain('-  assert.equal(total(ITEMS), 600);\n+  assert.equal(total(ITEMS), "6.00");');
    expect(reviewer).toContain("- With test/cart.test.js as changed, the tests fail on the project as it was before this work. What they printed there, from the end:");
    expect(reviewer).toContain("Neither the tests nor the code have been changed in the repository yet.");
    // A developer is told which of them its own change has to make pass.
    const first = asked(provider, "change_set", "T-1").prompt;
    expect(first).toContain("test/cart.test.js may go on failing after your change: the rest of what it expects is for another task to do.");
    expect(asked(provider, "change_set", "T-2").prompt).toContain("By the plan, your change is what has to make test/cart.test.js pass.\n");
    // And each reviewer of code is told which version the harness tried it with.
    expect(asked(provider, "review", "T-1").prompt).toContain(
      "The tests pass with it. Those the project had passed before it as well. test/cart.test.js was brought up to date for this work, and for this it was put back as before, because what it expects now is not all done yet.",
    );
    expect(asked(provider, "review", "T-2").prompt).toContain("The tests pass with it. Those the project had passed before it as well. test/cart.test.js was brought up to date for this work, and passes with this change.");
    expect(asked(provider, "release_note").prompt).toContain('Where there is a section "Existing tests that were changed", say in the summary that tests the project had were changed for this work, and why.');
    expect(asked(provider, "security_review").prompt).toContain('+  assert.equal(total(ITEMS), "6.00");');
  });

  it("sends the task that has to make it pass back while it fails, and says why", async () => {
    const script = eurosScript();
    const right = script["change_set:T-2"]?.[0] as object;
    const { result, provider, events } = await runEuros({
      ...script,
      "change_set:T-2": [{ ...right, edits: [{ path: "src/cart.js", find: "sum + item.quantity, 0);", replace: "sum + item.quantity, 0) ?? 0;" }] }, { ...right, edits: CART_EDITS }],
    });
    expect(result.status).toBe("succeeded");
    expect(sentBack(events, "T-2")).toEqual(["trial 1: the project's tests passed before the change and fail with it"]);
    const again = asked(provider, "change_set", "T-2").prompt;
    expect(again).toContain("The tests passed before the change, and fail with it. test/cart.test.js was brought up to date for this work, and by the plan this change is what has to make it pass.");
    // Every other task has landed, so there is nobody else whose work it could be waiting for.
    expect(again).not.toContain("Where that takes work of");
  });

  it("does not excuse a change that breaks something else", async () => {
    const script = eurosScript();
    // The first task has nothing to do with counting, and breaks it. The test that waits is no reason to let that by.
    const broken = { taskId: "T-1", summary: "Add euros", files: (script["change_set:T-1"]?.[0] as { files: FileWrite[] }).files };
    const plan = { tasks: [{ id: "T-1", title: "Write euros", description: "Create euros.", files: ["src/money.js", "src/cart.js"], dependsOn: [], criteria: ["AC-2"] }, { id: "T-2", title: "Use them", description: "total returns euros.", files: ["src/cart.js"], dependsOn: ["T-1"], criteria: ["AC-1"] }] };
    const { result, events } = await runEuros({
      ...script,
      task_plan: [plan],
      "change_set:T-1": [{ ...broken, edits: [{ path: "src/cart.js", find: "sum + item.quantity, 0);", replace: "sum + 1, 0);" }] }, { ...broken, edits: [{ path: "src/cart.js", find: "sum + 1, 0);", replace: "sum + item.quantity, 0);" }] }],
    });
    expect(result.status).toBe("succeeded");
    expect(sentBack(events, "T-1")).toEqual(["trial 1: the project's tests passed before the change and fail with it"]);
    // Nothing had been done about the updated test yet, so it was put back for both tries, and what failed was the breakage.
    expect(ofType(events, "trial.ran").map((t) => [t.taskId, t.exitCode === 0, t.asBefore])).toEqual([
      ["T-1", false, ["test/cart.test.js"]],
      ["T-1", true, ["test/cart.test.js"]],
      ["T-2", true, undefined],
    ]);
    expect(ofType(events, "trial.ran")[0]?.outputTail).toContain(COUNT);
  });

  it("is not held against a task that can do only its part of what one file expects", async () => {
    // Both tests of the file are out of date, each for another task.
    const script = eurosScript([OUTDATED, { file: "test/cart.test.js", tests: [COUNT], criterion: "AC-2", why: "It expects 3, and the criterion says '3 items'." }]);
    const { result, provider, events, workspace } = await runEuros({
      ...script,
      prd: [{ ...(script["prd"]?.[0] as object), acceptanceCriteria: [{ id: "AC-1", statement: "total gives '6.00'." }, { id: "AC-2", statement: "count gives '3 items'." }] }],
      task_plan: [{ tasks: [{ id: "T-1", title: "Euros", description: "total returns euros.", files: ["src/money.js", "src/cart.js"], dependsOn: [], criteria: ["AC-1"] }, { id: "T-2", title: "Items", description: "count returns words.", files: ["src/cart.js"], dependsOn: ["T-1"], criteria: ["AC-2"] }] }],
      test_update: [updateWith({ edits: [edit("assert.equal(count(ITEMS), 3);", 'assert.equal(count(ITEMS), "3 items");')], changed: [{ file: "test/cart.test.js", test: COUNT, criterion: "AC-2", change: "It expected 3. It expects '3 items'." }] })],
      "change_set:T-1": [{ taskId: "T-1", summary: "Euros", files: (script["change_set:T-1"]?.[0] as { files: FileWrite[] }).files, edits: CART_EDITS }],
      "change_set:T-2": [{ taskId: "T-2", summary: "Items", edits: [{ path: "src/cart.js", find: "return items.reduce((sum, item) => sum + item.quantity, 0);", replace: "return `${items.reduce((sum, item) => sum + item.quantity, 0)} items`;" }] }],
      test_suite: [
        script["test_suite"]?.[0] as ScriptedReply,
        {
          files: [{ path: "test/words.test.js", content: 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { count, total } from "../src/cart.js";\n\ntest("words", () => {\n  assert.equal(total([{ price: 600, quantity: 1 }]), "6.00");\n  assert.equal(count([{ price: 1, quantity: 3 }]), "3 items");\n});\n' }],
          covers: [{ criterion: "AC-1", test: "words" }, { criterion: "AC-2", test: "words" }],
        },
      ],
    });
    expect(result.reason).toBeUndefined();
    // The first change fails the file in either version, the project has no other test, and nobody can tell from
    // that whether the change is right. It goes on to its review.
    expect(ofType(events, "trial.ran").map((t) => [t.taskId, t.exitCode === 0, t.before, t.unfinished])).toEqual([
      ["T-1", false, "passed", ["test/cart.test.js"]],
      ["T-2", true, "failed", undefined],
    ]);
    expect(ofType(events, "rework.requested")).toEqual([]);
    expect(asked(provider, "review", "T-1").prompt).toContain(
      "The tests passed before the change, and fail with it. test/cart.test.js was brought up to date for this work, and part of what changed in it is for another task to do, which may be why.",
    );
    expect(await workspace.read("test/cart.test.js")).toContain('"3 items"');
    expect(ofType(events, "run.finished")).toMatchObject([{ testsChanged: 1 }]);
  });

  it("goes back to QA once when it passes on the project as it was, since then it holds nothing new", async () => {
    // Loosened, so that it passes before the change and after it.
    const loose = { ...UPDATE, edits: [edit("assert.equal(total(ITEMS), 600);", "assert.ok(total(ITEMS));")] };
    const { result, provider, events, workspace } = await runEuros({ ...eurosScript(), test_update: [loose, UPDATE] });
    expect(result.status).toBe("succeeded");
    expect(sentBack(events, "tests")).toEqual(["trial 1: test/cart.test.js passes on the project as it was before this work, so it does not hold the change"]);
    expect(ofType(events, "update.tried").map((t) => [t.round, t.exitCode === 0])).toEqual([[1, true], [2, false]]);
    // It is sent back before a reviewer is asked, and QA is shown what it wrote, to be sent whole again.
    expect(times(provider, "review", "tests")).toBe(1);
    const again = asked(provider, "test_update").prompt;
    expect(again).toContain("The harness ran test/cart.test.js, as you changed it, on a copy of the project as it was before this work. The tests pass there.");
    expect(again).toContain("None of it has been applied: the files are as they are shown above.");
    expect(again).toContain("assert.ok(total(ITEMS));");
    expect(await workspace.read("test/cart.test.js")).toBe(UPDATED_TEST);
  });

  it("and after that once is the reviewer's to judge, who is told what the harness found", async () => {
    const loose = { ...UPDATE, edits: [edit("assert.equal(total(ITEMS), 600);", "assert.ok(total(ITEMS));")] };
    const finding = { severity: "major", file: "test/cart.test.js", comment: "It passes for any total. Expect '6.00'." };
    const { result, provider, events } = await runEuros({ ...eurosScript(), test_update: [loose, loose, UPDATE], "review:tests": [{ verdict: "request_changes", findings: [finding] }, approve] });
    expect(result.status).toBe("succeeded");
    expect(asked(provider, "review", "tests", 0).prompt).toContain("- With test/cart.test.js as changed, the tests pass on the project as it was before this work, so it does not show the change. QA has been told so.");
    expect(sentBack(events, "tests")).toEqual(["trial 1: test/cart.test.js passes on the project as it was before this work, so it does not hold the change", "review 1: [major] test/cart.test.js: It passes for any total. Expect '6.00'."]);
    expect(asked(provider, "test_update").prompt).toContain("- [major] test/cart.test.js: It passes for any total. Expect '6.00'.");
    expect(asked(provider, "review", "tests").prompt).toContain("Your earlier findings on this change");
    expect(ofType(events, "gate.evaluated").filter((e) => e.subject === "tests").map((e) => e.passed)).toEqual([false, true]);
  });

  it("ends the run when no version of it is approved, and a run that goes on gets more rounds", async () => {
    const finding = { severity: "blocker", comment: "The criterion says something else." };
    const { result, provider, events, workspace } = await runEuros({ ...eurosScript(), "review:tests": [{ verdict: "request_changes", findings: [finding] }] }, { config: { limits: { reviewRounds: 1 } } });
    expect(result).toMatchObject({ status: "escalated", reason: "the change to the project's own tests was still not approved after 1 rework round(s)" });
    expect(ofType(events, "run.finished")[0]?.cause).toEqual({ kind: "review", taskId: "tests" });
    expect(times(provider, "test_update")).toBe(2);
    // Nothing of it landed, and no code was written for it.
    expect(await workspace.read("test/cart.test.js")).toBe(CART_TEST);
    expect(ofType(events, "files.written")).toEqual([]);
    expect(ofType(events, "run.finished")[0]).not.toHaveProperty("testsChanged");
  });
});

describe("QA, given a test that is said to be out of date", () => {
  it("may leave it as it is and say why, and the project keeps it", async () => {
    const { result, provider, events, workspace } = await runEuros({
      ...eurosScript([OUTDATED, { file: "test/cart.test.js", tests: [COUNT], criterion: "AC-1", why: "It counts." }]),
      test_update: [updateWith({ stands: [{ file: "test/cart.test.js", test: COUNT, why: "AC-1 is about the total. How many there are is still a number." }] })],
    });
    expect(result.status).toBe("succeeded");
    expect(await workspace.read("test/cart.test.js")).toBe(UPDATED_TEST);
    expect(refused(events, "test_update")).toEqual([]);
    expect(asked(provider, "review", "tests").prompt).toContain(`- test/cart.test.js: "${COUNT}". AC-1 is about the total. How many there are is still a number.`);
    expect(result.pullRequest?.body).not.toContain(COUNT);
  });

  it("may leave all of them, and then nothing is changed, tried or reviewed", async () => {
    const { provider, events, workspace } = await runEuros({
      ...eurosScript([{ file: "test/cart.test.js", tests: [COUNT], criterion: "AC-1", why: "It counts." }]),
      ...STEADFAST,
      test_update: [{ stands: [{ file: "test/cart.test.js", test: COUNT, why: "Nothing changes how many there are." }] }],
      defect_report: [{ outdated: [OUTDATED] }],
    });
    // The design had named the wrong one. What it missed fails when the tests are run, and is not hidden by it.
    expect(ofType(events, "stage.completed").map((e) => e.stage)).toContain("implementation");
    expect(times(provider, "review", "tests")).toBe(0);
    expect(ofType(events, "update.tried")).toEqual([]);
    expect(asked(provider, "defect_report").prompt).toContain(`- test/cart.test.js: "${COUNT}". Nothing changes how many there are.`);
    expect(await workspace.read("test/cart.test.js")).toBe(CART_TEST);
  });

  it.each([
    ["a test that vanishes without a word", updateWith({ edits: [edit(`test("${COUNT}", () => {\n  assert.equal(count(ITEMS), 3);\n});\n`, "")] }), `test/cart.test.js no longer has "${COUNT}" after your edits, and changed does not say so.`],
    ["a test it was given and does not mention", { edits: UPDATE.edits, changed: [{ ...UPDATE.changed[0], test: COUNT }] }, `you were given "${TOTAL}" in test/cart.test.js, and it is in neither changed nor stands.`],
    ["a test by a name the file does not have", updateWith({ changed: [{ file: "test/cart.test.js", test: "no such test", criterion: "AC-1", change: "?" }] }), 'changed names "no such test", and test/cart.test.js has no such test.'],
    ["a reason that is no criterion", { ...UPDATE, changed: [{ ...UPDATE.changed[0], criterion: "AC-9" }] }, `changed gives AC-9 as the reason for "${TOTAL}", and there is no such criterion. The criteria are AC-1, AC-2.`],
    ["a file it was not given", updateWith({ edits: [{ path: "src/cart.js", find: "sum + item.quantity, 0);", replace: "0;" }] }), "src/cart.js was not given to you. Change only test/cart.test.js."],
    ["a file it was not given, to remove", updateWith({ deletes: ["package.json"] }), "package.json was not given to you."],
    ["a change that no edit makes", { edits: [], changed: UPDATE.changed }, `changed says "${TOTAL}" in test/cart.test.js is changed, and no edit touches that file.`],
    ["an edit that fits nowhere", { ...UPDATE, edits: [edit("assert.equal(total(ITEMS), 601);", "x")] }, "the find text is not in the file"],
    ["nothing at all", { edits: UPDATE.edits }, "say what became of each test you were given: in changed, or in stands"],
  ])("is refused %s", async (_, wrong, says) => {
    const { result, events, workspace } = await runEuros({ ...eurosScript(), test_update: [wrong, UPDATE] }, { config: { trial: false } });
    expect(result.status).toBe("succeeded");
    expect(refused(events, "test_update")).toHaveLength(1);
    expect(refused(events, "test_update")[0]).toContain(says);
    expect(await workspace.read("test/cart.test.js")).toBe(UPDATED_TEST);
  });

  it.each([
    ["a test it switches off", { ...UPDATE, edits: [edit(`test("${TOTAL}"`, `test.skip("${TOTAL}"`)] }, 'test/cart.test.js now has `test.skip("total multiplies price by quantity", () => {`, which keeps a test from being run.'],
    ["a test it changes and does not name", updateWith({ edits: [edit("assert.equal(count(ITEMS), 3);", "assert.ok(count(ITEMS));")] }), `your edits change "${COUNT}" in test/cart.test.js, and changed does not name it.`],
  ])("is asked once about %s", async (_, doubtful, says) => {
    const { result, provider, events } = await runEuros({ ...eurosScript(), test_update: [doubtful, UPDATE] }, { config: { trial: false } });
    expect(result.status).toBe("succeeded");
    expect(refused(events, "test_update")).toHaveLength(1);
    expect(refused(events, "test_update")[0]).toContain(says);
    expect(times(provider, "test_update")).toBe(2);

    // What it sends after that is taken, because a check that reads text can be mistaken. The reviewer is shown it.
    const kept = await runEuros({ ...eurosScript(), test_update: [doubtful] }, { config: { trial: false } });
    expect(refused(kept.events, "test_update")).toHaveLength(1);
    expect(times(kept.provider, "test_update")).toBe(2);
    expect(times(kept.provider, "review", "tests")).toBe(1);
  });

  it("may remove a file whose every test a criterion takes away, and the reviewer sees all it held", async () => {
    const codes = 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { total } from "../src/cart.js";\n\ntest("total is a number of cents", () => {\n  assert.equal(typeof total([]), "number");\n});\n\ntest("an empty cart is 0 cents", () => {\n  assert.equal(total([]), 0);\n});\n';
    const gone = { file: "test/cents.test.js", tests: ["total is a number of cents"], criterion: "AC-1", why: "There are no cents any more." };
    const { result, provider, events, workspace } = await runEuros(
      { ...eurosScript([OUTDATED, gone]), test_update: [updateWith({ deletes: ["test/cents.test.js"], changed: [{ file: "test/cents.test.js", test: "total is a number of cents", criterion: "AC-1", change: "Nothing gives cents any more." }] })] },
      { workspace: await cents([{ path: "test/cents.test.js", content: codes }]) },
    );
    expect(result.status).toBe("succeeded");
    expect(await workspace.read("test/cents.test.js")).toBeNull();
    // A file that goes shows nothing when it is run, so only the changed one is tried.
    expect(ofType(events, "update.tried").map((t) => t.file)).toEqual(["test/cart.test.js"]);
    expect(ofType(events, "files.written")[0]).toMatchObject({ agent: "qa", paths: ["test/cart.test.js"], removed: ["test/cents.test.js"] });
    for (const kind of ["review", "security_review"]) expect(asked(provider, kind, undefined, 0).prompt).toContain("### test/cents.test.js (the file is removed)");
    // While it waits for the code it is back on the desk, or a change could break what it held and nobody would see.
    expect(ofType(events, "trial.ran")[0]?.asBefore).toEqual(["test/cart.test.js", "test/cents.test.js"]);
    expect(ofType(events, "trial.ran").map((t) => t.exitCode)).toEqual([0, 0]);
    expect(ofType(events, "run.finished")).toMatchObject([{ testsChanged: 2 }]);
    expect(result.pullRequest?.body).toContain('- test/cents.test.js: "total is a number of cents" (AC-1). Nothing gives cents any more.');
    // The tests of its own that QA writes after this take their example from a file that is still there.
    expect(asked(provider, "test_suite").prompt).not.toContain("- test/cents.test.js");
    expect(ofType(events, "tool.used").filter((e) => e.agent === "qa").map((e) => [e.target, e.ok])).toEqual([["test/cart.test.js", true]]);
  });

  it("is not told that a file holds nothing new when all it did was take a test away", async () => {
    const without = { ...UPDATE, edits: [edit(`test("${TOTAL}", () => {\n  assert.equal(total(ITEMS), 600);\n});\n\n`, "")], changed: [{ ...UPDATE.changed[0], change: "Nothing gives cents any more." }] };
    const { result, events } = await runEuros({ ...eurosScript(), test_update: [without] });
    expect(result.status).toBe("succeeded");
    expect(ofType(events, "update.tried")).toEqual([]);
    expect(sentBack(events, "tests")).toEqual([]);
    expect(ofType(events, "run.finished")).toMatchObject([{ testsChanged: 1 }]);
  });
});

describe("the design's word that a test is out of date", () => {
  it.each([
    ["a file the project does not have", { ...OUTDATED, file: "test/nowhere.test.js" }, `outdated names test/nowhere.test.js, which is not a test file the project had before this work. What is said of it fits "${TOTAL}" in test/cart.test.js. Name the file the test is in, or leave it out.`],
    ["a file that is no test", { ...OUTDATED, file: "src/cart.js" }, "outdated names src/cart.js, which is not a test file the project had before this work."],
    ["a test the file does not have", { ...OUTDATED, tests: ["total is right"] }, `test/cart.test.js has no test called "total is right". Give each name as it is written in the file. It has "${TOTAL}", "${COUNT}".`],
    ["a criterion there is not", { ...OUTDATED, criterion: "AC-7" }, "outdated says AC-7 makes tests in test/cart.test.js untrue, and there is no such criterion. The criteria are AC-1, AC-2."],
  ])("is refused for %s", async (_, wrong, says) => {
    const right = eurosScript()["architecture"] as ScriptedReply[];
    const { result, events } = await runEuros({ ...eurosScript(), architecture: [right[0] as ScriptedReply, eurosScript([wrong])["architecture"]?.[1] as ScriptedReply, right[1] as ScriptedReply] }, { config: { trial: false } });
    expect(result.status).toBe("succeeded");
    expect(refused(events, "architecture")).toHaveLength(1);
    expect(refused(events, "architecture")[0]).toContain(says);
  });

  it("is not taken for a test it has not read: the file is put in front of it first", async () => {
    const right = eurosScript()["architecture"] as ScriptedReply[];
    const { result, events, provider } = await runEuros({ ...eurosScript(), architecture: [{ use_tools: [{ tool: "read_file", path: "src/cart.js" }] }, right[1] as ScriptedReply] }, { config: { trial: false } });
    expect(result.status).toBe("succeeded");
    expect(refused(events, "architecture")[0]).toContain("Your reply relies on test/cart.test.js, which you had not read.");
    expect(asked(provider, "architecture").prompt).toContain("assert.equal(total(ITEMS), 600);");
  });

  it("takes a name as a test runner prints it", async () => {
    const { result, provider } = await runEuros(eurosScript([{ ...OUTDATED, tests: [`cart.test.js > ${TOTAL}`] }]), { config: { trial: false } });
    expect(result.status).toBe("succeeded");
    expect(asked(provider, "test_update").prompt).toContain(`- test/cart.test.js: "${TOTAL}". The architect says`);
  });
});

describe("a team that is run without somebody", () => {
  it("has nobody ask for such tests, or change one, when it has no QA", async () => {
    const { provider, events, workspace } = await runEuros({ ...eurosScript(), ...STEADFAST, defect_report: [{ defects: [{ owner: "T-2", description: "The total is text now." }] }] }, { config: { without: ["qa"], limits: { testRounds: 1 } } });
    expect(asked(provider, "architecture").prompt).not.toContain("In outdated, name the ones");
    expect(times(provider, "test_update")).toBe(0);
    expect(ofType(events, "approval.requested")[0]).not.toHaveProperty("outdated");
    expect(asked(provider, "defect_report").prompt).toContain("nobody on this team writes others");
    expect(await workspace.read("test/cart.test.js")).toBe(CART_TEST);
  });

  it("lands them on the harness's word when it has no reviewer", async () => {
    const { result, provider, events, workspace } = await runEuros(eurosScript(), { config: { without: ["reviewer"] } });
    expect(result.status).toBe("succeeded");
    expect(times(provider, "review")).toBe(0);
    expect(ofType(events, "update.tried")).toHaveLength(1);
    expect(await workspace.read("test/cart.test.js")).toBe(UPDATED_TEST);
    expect(result.pullRequest?.body).toContain("QA brought them up to date without seeing the code.\n");
  });
});

describe("what the harness can say about an updated test", () => {
  it("is nothing with trials off, and the reviewer still reads it", async () => {
    const { result, provider, events } = await runEuros(eurosScript(), { config: { trial: false } });
    expect(result.status).toBe("succeeded");
    expect(ofType(events, "update.tried")).toEqual([]);
    expect(asked(provider, "test_update").prompt).not.toContain("The harness then tries your change");
    expect(asked(provider, "review", "tests").prompt).not.toContain("What the harness found");
    expect(result.pullRequest?.body).toContain(`"${TOTAL}" (AC-1). It expected 600. It expects '6.00'.\n`);
  });

  it("is nothing where the project's tests were failing already, and no change is held to them", async () => {
    const failing = 'import assert from "node:assert/strict";\nimport { test } from "node:test";\n\ntest("always fails", () => {\n  assert.equal(1, 2);\n});\n';
    const { events } = await runEuros({ ...eurosScript(), defect_report: [{ defects: [{ owner: "T-1", description: "always fails" }] }] }, { workspace: await cents([{ path: "test/broken.test.js", content: failing }]), config: { limits: { testRounds: 0 } } });
    expect(ofType(events, "update.tried")).toEqual([]);
    expect(ofType(events, "trial.ran").map((t) => t.before)).toEqual(["failed", "failed"]);
    expect(ofType(events, "rework.requested")).toEqual([]);
  });

  it("keeps the wrong code from landing unseen: the updated test fails at the end, and the tech lead says whose it is", async () => {
    const script = eurosScript();
    const right = script["change_set:T-1"]?.[0] as ScriptedReply;
    const { result, provider, events } = await runEuros({
      ...script,
      ...STEADFAST,
      "change_set:T-1": [{ taskId: "T-1", summary: "Add euros", files: [{ path: "src/money.js", content: WRONG_MONEY }] }, right],
      defect_report: [{ defects: [{ owner: "T-1", description: "euros writes one decimal, and the criterion says two." }] }],
    });
    expect(result.status).toBe("succeeded");
    // The last task cannot make it pass and says so by sending its change again, and the run goes on to where somebody can judge.
    expect(sentBack(events, "T-2")).toHaveLength(1);
    const triage = asked(provider, "defect_report").prompt;
    expect(triage).toContain("Tests of the project's own that QA has brought up to date in this run");
    expect(triage).toContain("If one of them still expects something the requirements do not say, name it in outdated again.");
    expect(sentBack(events, "T-1")).toEqual(["tests 1: euros writes one decimal, and the criterion says two."]);
  });
});
