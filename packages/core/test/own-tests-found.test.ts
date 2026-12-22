import { describe, expect, it } from "vitest";
import { ScriptedProvider, demoConfig, demoRequest, demoScript, runTeam, type FileWrite, type RunEvent, type ScriptedReply } from "../src/index.js";
import {
  CART_EDITS, CART_IN_EUROS, CART_TEST, COUNT, OUTDATED, STEADFAST, TOTAL, UPDATE, UPDATED_TEST, WRONG_MONEY,
  asked, cents, eurosScript, ofType, refused, runEuros, sentBack, smallEurosScript, times,
} from "./euros.js";
import { approveAll, tempWorkspace } from "./helpers.js";

/** The design named no test, so the one that is out of date is found when it fails on code that has landed. */
const unforeseen = (more: Record<string, ScriptedReply[]> = {}): Record<string, ScriptedReply[]> => ({ ...eurosScript([]), ...STEADFAST, defect_report: [{ outdated: [OUTDATED] }], ...more });
/** What the harness, the tech lead and QA did, from the first time the project's tests were run on what had landed. */
const fromTheTests = (events: readonly RunEvent[]): string[] => {
  const from = events.findIndex((e) => e.type === "command.ran");
  return events.slice(from).flatMap((e) =>
    e.type === "command.ran"
      ? [`the tests ${e.exitCode === 0 ? "pass" : "fail"}`]
      : e.type === "artifact.accepted" && ["defect_report", "test_update", "change_set", "test_suite"].includes(e.kind)
        ? [`${e.agent}: ${e.kind}${e.subject === undefined ? "" : ` ${e.subject}`}`]
        : e.type === "update.tried"
          ? [`${e.file} ${e.exitCode === 0 ? "passes" : "fails"} on the project as it was`]
          : e.type === "gate.evaluated" && e.gate === "review"
            ? [`review of ${e.subject}: ${e.passed}`]
            : e.type === "files.written"
              ? [`${e.agent} wrote ${e.paths.join(", ")}`]
              : [],
  );
};

describe("a test nobody saw was out of date until it failed", () => {
  it("is named by the tech lead, brought up to date by QA, and the code is left alone", async () => {
    const { result, provider, workspace, events } = await runEuros(unforeseen(), { config: { limits: { testRounds: 1 } } });
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    expect(await workspace.read("test/cart.test.js")).toBe(UPDATED_TEST);
    expect(await workspace.read("src/cart.js")).toBe(CART_IN_EUROS);
    expect(fromTheTests(events)).toEqual([
      "the tests fail",
      "tech-lead: defect_report",
      "qa: test_update",
      "test/cart.test.js fails on the project as it was",
      "review of tests: true",
      "qa wrote test/cart.test.js",
      "the tests pass",
    ]);
    // Nobody could tell the owner before the plan was approved. They are told at the end.
    expect(ofType(events, "approval.requested")[0]).not.toHaveProperty("outdated");
    expect(ofType(events, "run.finished")).toMatchObject([{ testsChanged: 1 }]);
    expect(result.pullRequest?.body).toContain(`- test/cart.test.js: "${TOTAL}" (AC-1). It expected 600. It expects '6.00'.`);
    expect(times(provider, "change_set", "T-1")).toBe(1);

    // The tech lead sees the test that failed, with what the project's own tests are for, and can look further.
    const judged = asked(provider, "defect_report").prompt;
    expect(judged).toContain("when it fails, the code that broke it is wrong, unless an acceptance criterion contradicts what the test expects.");
    expect(judged).toContain("Tests that were in the project before this work and that the output names");
    expect(judged).toContain("assert.equal(total(ITEMS), 600);");
    expect(judged).toContain("The tests QA wrote in this run");
    expect(judged).toContain('{"tool": "read_file"');
    // QA is told who says so, and still sees none of the code.
    const qa = asked(provider, "test_update").prompt;
    expect(qa).toContain(`- test/cart.test.js: "${TOTAL}". The tech lead says AC-1 makes it untrue: It expects 600, and the criterion says '6.00'.`);
    expect(qa).not.toContain("toFixed");
    // The reviewer knows that the code is there already, so nothing in it can be taken for what the test should say.
    const reviewer = asked(provider, "review", "tests").prompt;
    expect(reviewer).not.toContain("Neither the tests nor the code have been changed in the repository yet.");
    expect(reviewer).toContain("- With test/cart.test.js as changed, the tests fail on the project as it was before this work.");
  });

  it("is brought up to date first where the code is wrong as well, and the code is then held to it", async () => {
    const script = eurosScript([]);
    const right = script["change_set:T-1"]?.[0] as ScriptedReply;
    const { result, provider, events } = await runEuros(
      unforeseen({
        "change_set:T-1": [{ taskId: "T-1", summary: "Add euros", files: [{ path: "src/money.js", content: WRONG_MONEY }] }, right],
        defect_report: [{ outdated: [OUTDATED], defects: [{ owner: "T-1", description: "euros writes one decimal, and the criterion says two." }] }],
      }),
      { config: { limits: { testRounds: 1 } } },
    );
    expect(result.status).toBe("succeeded");
    expect(fromTheTests(events)).toEqual([
      "the tests fail",
      "tech-lead: defect_report",
      "qa: test_update",
      "test/cart.test.js fails on the project as it was",
      "review of tests: true",
      "qa wrote test/cart.test.js",
      "developer-1: change_set T-1",
      "review of T-1: true",
      "developer-1 wrote src/money.js",
      "the tests pass",
    ]);
    const again = asked(provider, "change_set", "T-1").prompt;
    expect(again).toContain("euros writes one decimal, and the criterion says two.");
    expect(again).toContain("By the plan, your change is what has to make test/cart.test.js pass.");
  });

  it("stays as it is when QA finds that no criterion contradicts it, and the tech lead is told why", async () => {
    const wrong = { outdated: [{ ...OUTDATED, tests: [COUNT], why: "It expects a number." }] };
    const reason = "AC-1 is about the total. How many there are is still a number.";
    const { result, provider, events, workspace } = await runEuros(
      unforeseen({ defect_report: [wrong, { outdated: [OUTDATED] }], test_update: [{ stands: [{ file: "test/cart.test.js", test: COUNT, why: reason }] }, UPDATE] }),
      { config: { limits: { testRounds: 2 } } },
    );
    expect(result.status).toBe("succeeded");
    expect(fromTheTests(events).slice(0, 5)).toEqual(["the tests fail", "tech-lead: defect_report", "qa: test_update", "the tests fail", "tech-lead: defect_report"]);
    expect(await workspace.read("test/cart.test.js")).toBe(UPDATED_TEST);
    expect(asked(provider, "defect_report", undefined, 0).prompt).not.toContain("Tests QA was asked to bring up to date and left as they are");
    expect(asked(provider, "defect_report").prompt).toContain(`These are its reasons. Weigh them before you name the same test again.\n- test/cart.test.js: "${COUNT}". ${reason}`);
  });

  it("can be named again when it was brought up to date wrongly, and is said once in the end", async () => {
    const wrongly = { ...UPDATE, edits: [{ path: "test/cart.test.js", find: "assert.equal(total(ITEMS), 600);", replace: 'assert.equal(total(ITEMS), "6");' }], changed: [{ ...UPDATE.changed[0], change: "It expected 600. It expects '6'." }] };
    const again = { ...UPDATE, edits: [{ path: "test/cart.test.js", find: 'assert.equal(total(ITEMS), "6");', replace: 'assert.equal(total(ITEMS), "6.00");' }] };
    const { result, provider, events, workspace } = await runEuros(unforeseen({ test_update: [wrongly, again] }), { config: { limits: { testRounds: 2 } } });
    expect(result.status).toBe("succeeded");
    expect(await workspace.read("test/cart.test.js")).toBe(UPDATED_TEST);
    expect(asked(provider, "defect_report").prompt).toContain("If one of them still expects something the requirements do not say, name it in outdated again.");
    // It failed on the project as it was the first time, and would again whatever it says now. So it is not asked twice.
    expect(ofType(events, "update.tried").map((t) => [t.round, t.exitCode === 0])).toEqual([[1, false]]);
    expect(result.pullRequest?.body.split(`"${TOTAL}"`)).toHaveLength(2);
    expect(result.pullRequest?.body).toContain("It expects '6.00'.");
    expect(ofType(events, "run.finished")).toMatchObject([{ testsChanged: 1 }]);
  });

  it("does not keep the run going for ever: the rounds it has are the rounds of any fix", async () => {
    const { result, provider, workspace } = await runEuros(unforeseen({ test_update: [{ stands: [{ file: "test/cart.test.js", test: TOTAL, why: "I do not see it." }] }] }), { config: { limits: { testRounds: 2 } } });
    expect(result).toMatchObject({ status: "escalated", reason: "tests were still failing after 2 fix round(s)" });
    expect(times(provider, "defect_report")).toBe(2);
    expect(times(provider, "test_update")).toBe(2);
    expect(await workspace.read("test/cart.test.js")).toBe(CART_TEST);
  });
});

describe("the tech lead's word on what failed", () => {
  it.each([
    ["a test that QA wrote in this run", { ...OUTDATED, file: "test/euros.test.js", tests: ["an empty cart is 0.00"] }, "outdated names test/euros.test.js, which is not a test file the project had before this work. The project's tests are in test/cart.test.js. Name the file the test is in, or put what is wrong in defects, with its owner."],
    ["a test the file does not have", { ...OUTDATED, tests: ["total is right"] }, 'test/cart.test.js has no test called "total is right".'],
    ["a criterion there is not", { ...OUTDATED, criterion: "AC-7" }, "outdated says AC-7 makes tests in test/cart.test.js untrue, and there is no such criterion."],
  ])("is refused when it calls out of date %s", async (_, wrong, says) => {
    const { result, events } = await runEuros(unforeseen({ defect_report: [{ outdated: [wrong] }, { outdated: [OUTDATED] }] }), { config: { trial: false } });
    expect(result.status).toBe("succeeded");
    // The file that was not shown is put in front of it first; what is refused is what it says after that.
    expect(refused(events, "defect_report").at(-1)).toContain(says);
    // Nothing is opened for it but tests the project had.
    expect(ofType(events, "tool.used").filter((e) => e.agent === "tech-lead").map((e) => e.target).filter((path) => path !== "test/cart.test.js")).toEqual([]);
  });

  it("is refused when it says nothing at all", async () => {
    const { result, events } = await runEuros(unforeseen({ defect_report: [{}, { outdated: [OUTDATED] }] }), { config: { trial: false } });
    expect(result.status).toBe("succeeded");
    expect(refused(events, "defect_report")[0]).toContain("say what is wrong: at least one entry in defects, or in outdated");
  });

  it("is questioned once when it hands QA a test the project had as if QA had written it", async () => {
    const mislaid = { defects: [{ owner: "qa", description: "test/cart.test.js expects 600, and AC-1 says '6.00'." }] };
    const { result, provider, events, workspace } = await runEuros(unforeseen({ defect_report: [mislaid, { outdated: [OUTDATED] }] }), { config: { trial: false } });
    expect(result.status).toBe("succeeded");
    expect(refused(events, "defect_report")).toHaveLength(1);
    expect(refused(events, "defect_report")[0]).toContain(`test/cart.test.js was in the project before this work, and "qa" owns only the tests QA wrote in this run.`);
    expect(times(provider, "defect_report")).toBe(2);
    expect(await workspace.read("test/cart.test.js")).toBe(UPDATED_TEST);
  });

  it("goes to QA as before when what is wrong is a test QA wrote in this run", async () => {
    const script = eurosScript();
    const suite = script["test_suite"]?.[1] as { files: FileWrite[]; covers: unknown[] };
    const wrongSuite = { ...suite, files: suite.files.map((f) => ({ ...f, content: f.content.replace('"0.00"', '"0"') })) };
    const { result, provider, events } = await runEuros(
      { ...script, test_suite: [script["test_suite"]?.[0] as ScriptedReply, wrongSuite, suite], defect_report: [{ defects: [{ owner: "qa", description: "test/euros.test.js expects '0' for an empty cart, and AC-2 says '0.00'." }] }] },
      { config: { trial: false } },
    );
    expect(result.status).toBe("succeeded");
    expect(refused(events, "defect_report")).toEqual([]);
    expect(times(provider, "test_suite")).toBe(3);
    expect(times(provider, "test_update")).toBe(1);
  });

  it("is asked for as before in a project that had no tests, and may call none out of date", async () => {
    const provider = new ScriptedProvider({ ...demoScript(), defect_report: [{ outdated: [{ ...OUTDATED, file: "test/truncate.test.mjs" }] }, ...(demoScript()["defect_report"] ?? [])] });
    const result = await runTeam({ request: demoRequest, workspace: await tempWorkspace(), provider, config: demoConfig, approve: approveAll });
    expect(result.status).toBe("succeeded");
    expect(refused(result.events, "defect_report")[0]).toContain("leave outdated empty: the project had no tests before this work, so each failure is a task's or QA's");
    const judged = asked(provider, "defect_report").prompt;
    expect(judged).toContain('For each failure decide who owns the fix: the task whose code is wrong, or "qa" when the test is wrong.');
    expect(judged).not.toContain("A test that was in the project before this work is another matter.");
    expect(asked(provider, "architecture").prompt).not.toContain("In outdated, name the ones");
  });
});

describe("a small job whose change makes a test out of date", () => {
  const sized = { team: "sized" } as const;

  it("leaves it to its developer, where the design named it, and says so to the owner", async () => {
    const { result, provider, workspace, events } = await runEuros(smallEurosScript({ tests: ["test/euros.test.js"] }), { config: sized });
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    expect(ofType(events, "team.sized")).toMatchObject([{ size: "small" }]);
    expect(await workspace.read("test/cart.test.js")).toBe(UPDATED_TEST);
    for (const kind of ["test_update", "test_suite", "defect_report", "task_plan"]) expect(times(provider, kind)).toBe(0);
    // It was named beforehand, so nobody asks about it.
    expect(refused(events, "change_set")).toEqual([]);
    expect(asked(provider, "change_set", "T-1").prompt).toContain("The ones the design lists in outdated expect what a criterion changes. Make each expect what the criterion says.");
    expect(ofType(events, "approval.requested")).toMatchObject([{ outdated: 1 }]);
    expect(ofType(events, "run.finished")).toMatchObject([{ testsChanged: 1 }]);
    expect(result.pullRequest?.body).toContain(
      `## Existing tests that were changed\nThese were in the project before this work, and its developer changed them with the code.\n- test/cart.test.js: "${TOTAL}" (AC-1). It expects 600, and the criterion says '6.00'.`,
    );
  });

  it("asks its developer once about a test it alters that nobody named, and tells the reviewer what to hold it to", async () => {
    // The design gives it the file, and says nothing of a test in it being out of date.
    const script = smallEurosScript({ outdated: [], tests: ["test/cart.test.js", "test/euros.test.js"] });
    const { result, provider, events } = await runEuros(script, { config: sized });
    expect(result.status).toBe("succeeded");
    expect(refused(events, "change_set")).toHaveLength(1);
    expect(refused(events, "change_set")[0]).toContain(`your change alters or removes "${TOTAL}" in test/cart.test.js. It was there before this work, and says what has to keep working.`);
    expect(times(provider, "change_set", "T-1")).toBe(2);
    expect(asked(provider, "review", "T-1").prompt).toContain("One that was changed, loosened, removed or kept from being run is a major finding too, unless a criterion contradicts what it expected.");
    expect(ofType(events, "run.finished")).toMatchObject([{ testsChanged: 1 }]);
  });

  it("does not count a test that was only added to a file as one that was changed", async () => {
    const adds = { path: "test/cart.test.js", find: `test("${COUNT}"`, replace: `test("a cart of 600 cents is 6.00", () => {\n  assert.equal(total([{ price: 600, quantity: 1 }], "euros"), "6.00");\n});\n\ntest("an empty cart is 0.00", () => {\n  assert.equal(total([], "euros"), "0.00");\n});\n\ntest("${COUNT}"` };
    // The change adds to what total does, so that every test that was there still holds.
    const { result, events } = await runEuros(
      {
        ...smallEurosScript({ outdated: [], tests: ["test/cart.test.js"] }),
        "change_set:T-1": [
          {
            taskId: "T-1",
            summary: "total returns euros when it is asked to",
            files: [{ path: "src/money.js", content: WRONG_MONEY.replace("toFixed(1)", "toFixed(2)") }],
            edits: [
              { path: "src/cart.js", find: "export function total(items) {\n  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);", replace: 'import { euros } from "./money.js";\n\nexport function total(items, as) {\n  const cents = items.reduce((sum, item) => sum + item.price * item.quantity, 0);\n  return as === "euros" ? euros(cents) : cents;' },
              adds,
            ],
          },
        ],
      },
      { config: sized },
    );
    expect(result.reason).toBeUndefined();
    expect(refused(events, "change_set")).toEqual([]);
    expect(ofType(events, "run.finished")[0]).not.toHaveProperty("testsChanged");
    expect(result.pullRequest?.body).not.toContain("Existing tests that were changed");
  });

  /** A small job whose developer was given no file of the project's own tests. */
  const alone = (more: Record<string, ScriptedReply[]> = {}): Record<string, ScriptedReply[]> => {
    const whole = eurosScript();
    const suite = whole["test_suite"]?.[1] as { files: FileWrite[] };
    const money = whole["change_set:T-1"]?.[0] as { files: FileWrite[] };
    return {
      ...smallEurosScript({ outdated: [], tests: ["test/euros.test.js"] }),
      "change_set:T-1": [{ taskId: "T-1", summary: "total returns euros, with its tests", files: [...money.files, ...suite.files, { path: "src/cart.js", content: CART_IN_EUROS }] }],
      defect_report: [{ outdated: [OUTDATED] }],
      test_update: [UPDATE],
      ...more,
    };
  };

  it("asks the tech lead and QA when the test is in a file its developer was not given", async () => {
    const { result, provider, workspace, events } = await runEuros(alone(), { config: { ...sized, limits: { testRounds: 1 } } });
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    expect(ofType(events, "team.sized")).toMatchObject([{ size: "small" }]);
    expect(await workspace.read("test/cart.test.js")).toBe(UPDATED_TEST);
    expect(fromTheTests(events)).toEqual([
      "the tests fail",
      "tech-lead: defect_report",
      "qa: test_update",
      "test/cart.test.js fails on the project as it was",
      "review of tests: true",
      "qa wrote test/cart.test.js",
      "the tests pass",
    ]);
    // Its developer is not asked to do anything about a test that is not its own.
    expect(sentBack(events, "T-1").filter((why) => why.startsWith("tests"))).toEqual([]);
    expect(asked(provider, "defect_report").prompt).toContain("This is a small job: T-1 is all of it, and its developer wrote the tests in its own files as well");
    expect(result.pullRequest?.body).toContain("QA brought them up to date without seeing the code, and a reviewer held each change to its criterion.");
  });

  it("sends the code back when that is what the tech lead finds wrong", async () => {
    // The change breaks counting, which no criterion touches.
    const broken = CART_IN_EUROS.replace("sum + item.quantity, 0)", "sum + 1, 0)");
    const right = alone()["change_set:T-1"]?.[0] as { files: FileWrite[] };
    const wrong = { ...right, files: right.files.map((f) => (f.path === "src/cart.js" ? { ...f, content: broken } : f)) };
    const { result, provider, events } = await runEuros(
      alone({ "change_set:T-1": [wrong, wrong, right], defect_report: [{ defects: [{ owner: "T-1", description: "count adds one for each line of the cart, and has to add the quantities." }], outdated: [OUTDATED] }] }),
      { config: { ...sized, limits: { testRounds: 1 } } },
    );
    expect(result.status).toBe("succeeded");
    expect(sentBack(events, "T-1").at(-1)).toBe("tests 1: count adds one for each line of the cart, and has to add the quantities.");
    // It is told what is wrong in the tech lead's words, and what the project's tests expect now.
    const again = asked(provider, "change_set", "T-1").prompt;
    expect(again).toContain("count adds one for each line of the cart");
    expect(again).toContain("Tests of the project's own that were brought up to date for this work");
  });

  it("may not be told that QA wrote its tests, or that its own file is somebody else's to change", async () => {
    const { result, events } = await runEuros(
      alone({ defect_report: [{ defects: [{ owner: "qa", description: "a test is wrong" }] }, { outdated: [{ ...OUTDATED, file: "test/euros.test.js", tests: ["an empty cart is 0.00"] }] }, { outdated: [OUTDATED] }] }),
      { config: { ...sized, trial: false } },
    );
    expect(result.status).toBe("succeeded");
    expect(refused(events, "defect_report").join("\n")).toContain("QA wrote no tests for this job.");
    expect(refused(events, "defect_report").join("\n")).toContain("test/euros.test.js is one of T-1's own files. Put what is wrong with it in defects, with T-1 as the owner.");
  });

  it.each([["qa"], ["tech_lead"]] as const)("goes back to its developer as before on a team without %s", async (role) => {
    const { result, provider, events, workspace } = await runEuros(alone(), { config: { ...sized, team: "short", without: [role], limits: { testRounds: 1 } } });
    expect(result).toMatchObject({ status: "escalated", reason: "tests were still failing after 1 fix round(s)" });
    expect(times(provider, "defect_report") + times(provider, "test_update")).toBe(0);
    expect(sentBack(events, "T-1").find((why) => why.startsWith("tests 1"))).toContain("failed on the work as it landed. The code or its tests are wrong, and both are yours.");
    expect(await workspace.read("test/cart.test.js")).toBe(CART_TEST);
  });

  it("says who changed what when its developer changed one test and QA another", async () => {
    const words = 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { total } from "../src/cart.js";\n\ntest("an empty cart costs nothing", () => {\n  assert.equal(total([]), 0);\n});\n';
    const script = smallEurosScript({ tests: ["test/euros.test.js"] });
    const { result } = await runEuros(
      {
        ...script,
        "change_set:T-1": [{ ...(script["change_set:T-1"]?.[0] as object), edits: [...CART_EDITS, ...UPDATE.edits] }],
        defect_report: [{ outdated: [{ file: "test/empty.test.js", tests: ["an empty cart costs nothing"], criterion: "AC-2", why: "It expects 0, and the criterion says '0.00'." }] }],
        test_update: [{ edits: [{ path: "test/empty.test.js", find: "assert.equal(total([]), 0);", replace: 'assert.equal(total([]), "0.00");' }], changed: [{ file: "test/empty.test.js", test: "an empty cart costs nothing", criterion: "AC-2", change: "It expected 0. It expects '0.00'." }] }],
      },
      // The trial fails for a test its developer may not change, so it is off here: what is under test is what is said at the end.
      { config: { ...sized, trial: false }, workspace: await cents([{ path: "test/empty.test.js", content: words }]) },
    );
    expect(result.status).toBe("succeeded");
    const said = result.pullRequest?.body ?? "";
    expect(said).toContain('QA brought them up to date without seeing the code, and a reviewer held each change to its criterion.\n- test/empty.test.js: "an empty cart costs nothing" (AC-2). It expected 0. It expects \'0.00\'.\n');
    expect(said).toContain(`\nThese were in the project before this work, and its developer changed them with the code.\n- test/cart.test.js: "${TOTAL}" (AC-1).`);
  });
});
