import { describe, expect, it } from "vitest";
import { endCause, projectRun, type FileWrite, type RunEvent, type ScriptedReply, type Workspace } from "../src/index.js";
import { endsAsItWouldHave, live, type Scenario, type Tests } from "./cuts.js";
import { CART_IN_EUROS, COUNT, OUTDATED, STEADFAST, TOTAL, UPDATE, UPDATED_TEST, WRONG_MONEY, cents, eurosScript, ofType, sentBack, smallEurosScript } from "./euros.js";

/** What the shop's tests would say, read off its files, so that a run cut at every event starts no processes. */
const read: Tests = async (workspace: Workspace) => {
  const holds = async (path: string, text: string): Promise<boolean> => (await workspace.read(path))?.includes(text) === true;
  const total = !(await holds("src/cart.js", "return euros(")) ? "600" : (await holds("src/money.js", "toFixed(2)")) ? '"6.00"' : '"6.0"';
  const failing: string[] = [];
  if (!(await holds("test/cart.test.js", `assert.equal(total(ITEMS), ${total});`)) && !(await holds("test/cart.test.js", "assert.ok(total(ITEMS));"))) failing.push(`not ok - ${TOTAL}\n  at test/cart.test.js:8:3`);
  if ((await workspace.read("test/euros.test.js")) !== null && total !== '"6.00"') failing.push("not ok - a cart of 600 cents is 6.00\n  at test/euros.test.js:10:3");
  return { exitCode: failing.length === 0 ? 0 : 1, outputTail: failing.join("\n") || "ok" };
};
const shop = { request: { title: "Totals in euros", body: "total should return euros as text, such as '6.00'." }, workspace: () => cents(), tests: read };
const config = { developers: 2, testCommand: "node --test", models: { fast: "f", strong: "s" }, team: "whole", trial: true, commands: false } as const;
const finding = { severity: "major", file: "test/cart.test.js", comment: "Say what the total is, and not only that there is one." };
const loose = { ...UPDATE, edits: [{ path: "test/cart.test.js", find: "assert.equal(total(ITEMS), 600);", replace: "assert.ok(total(ITEMS));" }] };
const stands = [{ file: "test/cart.test.js", test: COUNT, why: "How many there are is still a number." }];

/** Named in the design. QA's first version holds nothing, its second is not approved, and its third lands. */
const foreseen: Scenario = {
  ...shop,
  config,
  script: () => {
    const script = eurosScript([OUTDATED, { ...OUTDATED, tests: [COUNT], why: "It counts." }]);
    const right = script["change_set:T-2"]?.[0] as object;
    return {
      ...script,
      test_update: [{ ...loose, stands }, { ...UPDATE, stands }, { ...UPDATE, stands }],
      "review:tests": [{ verdict: "request_changes", findings: [finding] }, { verdict: "approve", findings: [] }],
      "change_set:T-2": [{ ...right, edits: [{ path: "src/cart.js", find: "sum + item.quantity, 0);", replace: "sum + item.quantity, 0) ?? 0;" }] }, right],
    };
  },
};

/** Named by the tech lead once the tests had failed, with a defect in the code beside it. The architect was shown the test, and did not see it. */
const found: Scenario = {
  ...shop,
  config,
  script: () => {
    const script = eurosScript([]);
    return {
      ...script,
      ...STEADFAST,
      architecture: [{ use_tools: [{ tool: "read_file", path: "src/cart.js" }] }, script["architecture"]?.[1] as ScriptedReply],
      "change_set:T-1": [{ taskId: "T-1", summary: "Add euros", files: [{ path: "src/money.js", content: WRONG_MONEY }] }, script["change_set:T-1"]?.[0] as ScriptedReply],
      defect_report: [{ outdated: [OUTDATED], defects: [{ owner: "T-1", description: "euros writes one decimal, and the criterion says two." }] }],
    };
  },
};

/** A small job whose developer was not given the file, so that the tech lead and QA are asked after all. */
const small: Scenario = {
  ...shop,
  config: { ...config, team: "sized" },
  script: () => {
    const whole = eurosScript();
    const files = [whole["change_set:T-1"]?.[0], whole["test_suite"]?.[1]].flatMap((reply) => (reply as { files: FileWrite[] }).files);
    return {
      ...smallEurosScript({ outdated: [], tests: ["test/euros.test.js"] }),
      "change_set:T-1": [{ taskId: "T-1", summary: "total returns euros, with its tests", files: [...files, { path: "src/cart.js", content: CART_IN_EUROS }] }],
      defect_report: [{ outdated: [OUTDATED] }],
      test_update: [UPDATE],
    };
  },
};

describe("a run that brings the project's own tests up to date, cut off at any point and continued", () => {
  it("ends as it would have: the design named the test, and QA was sent back twice", async () => {
    const log = await endsAsItWouldHave(foreseen);
    expect(sentBack(log, "tests")).toHaveLength(2);
    expect(ofType(log, "update.tried").map((e) => [e.round, e.exitCode])).toEqual([[1, 0], [2, 1], [3, 1]]);
    expect(ofType(log, "trial.ran").map((e) => [e.taskId, e.round, e.exitCode, e.before])).toEqual([["T-1", 1, 0, "passed"], ["T-2", 1, 1, "passed"], ["T-2", 2, 0, "passed"]]);
  }, 120_000);

  it("ends as it would have: the tech lead named it once the tests had failed", async () => {
    const log = await endsAsItWouldHave(found);
    expect(ofType(log, "tool.used").filter((e) => e.agent === "architect").map((e) => e.tool)).toEqual(["read_file", "find_tests"]);
    expect(sentBack(log, "T-2").filter((why) => why.startsWith("trial"))).toHaveLength(1);
    expect(ofType(log, "command.ran").map((e) => e.exitCode)).toEqual([1, 0]);
    expect(ofType(log, "artifact.accepted").filter((e) => e.kind === "test_update")).toHaveLength(1);
  }, 120_000);

  it("ends as it would have: a small job had to ask the tech lead and QA", async () => {
    const log = await endsAsItWouldHave(small);
    expect(ofType(log, "team.sized")).toMatchObject([{ size: "small" }]);
    expect(ofType(log, "artifact.accepted").filter((e) => e.kind === "test_update")).toHaveLength(1);
  }, 120_000);

  it("is given more rounds when the change to the tests was not approved in time", async () => {
    const workspace = await cents();
    const before = new Map([["test/cart.test.js", (await workspace.read("test/cart.test.js")) ?? ""]]);
    const log: RunEvent[] = [];
    const scenario: Scenario = {
      ...foreseen,
      config: { ...config, limits: { reviewRounds: 1 } },
      script: () => ({ ...eurosScript(), "review:tests": [{ verdict: "request_changes", findings: [finding] }, { verdict: "request_changes", findings: [finding] }, { verdict: "approve", findings: [] }] }),
    };
    const first = await live(scenario, { workspace, log, before });
    expect(first.result).toMatchObject({ status: "escalated", reason: "the change to the project's own tests was still not approved after 1 rework round(s)" });
    const ended = ofType(log, "run.finished")[0];
    expect(ended === undefined ? undefined : endCause(ended)).toEqual({ kind: "review", taskId: "tests" });
    // Continued, it goes on from the version that was refused, and nothing it had already done is done again.
    const { result, provider } = await live(scenario, { workspace, log, before, resume: true });
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    expect(ofType(log, "run.resumed")[0]?.limits.reviewRounds).toBe(2);
    expect(provider.requests.map((r) => r.kind).slice(0, 2)).toEqual(["test_update", "review"]);
    expect(sentBack(log, "tests")).toHaveLength(2);
    expect(await workspace.read("test/cart.test.js")).toBe(UPDATED_TEST);
    expect(projectRun(log).status).toBe("succeeded");
  });
});
