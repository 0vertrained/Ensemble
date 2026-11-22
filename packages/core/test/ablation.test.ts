import { describe, expect, it } from "vitest";
import { resolveConfig, type AblatableRole, type RunEvent, type ScriptedReply, type TeamConfigInput } from "../src/index.js";
import { CART_EDITS, runShop, shopScript } from "./shop.js";

/** The whole team, with nothing tried at a desk, so every step is the one the role takes. */
const whole = (without: AblatableRole[]): TeamConfigInput => ({ team: "whole", trial: false, commands: false, without });

const DISCOUNT = (shopScript()["change_set:T-1"]?.[0] as { files: { content: string }[] }).files[0]?.content ?? "";
const kinds = (requests: readonly { kind: string }[]): string[] => requests.map((request) => request.kind);
const ofType = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T): Extract<RunEvent, { type: T }>[] =>
  events.filter((event): event is Extract<RunEvent, { type: T }> => event.type === type);

/** T-2's change made so that total without a code is a cent out, which the shop's own test catches. */
const OFF_BY_ONE: ScriptedReply = {
  taskId: "T-2",
  summary: "total applies a code",
  edits: [CART_EDITS[0], CART_EDITS[1], { ...CART_EDITS[2], replace: "quantity, 0);\n  return applyDiscount(sum, code) + 1;\n" }],
};
/** The cent put right, as an edit to what the first change left. */
const MENDED = [{ path: "src/cart.js", find: "return applyDiscount(sum, code) + 1;", replace: "return applyDiscount(sum, code);" }];

describe("a team run without one of its roles", () => {
  it("says on its first line which roles it went without", async () => {
    const { result } = await runShop({}, undefined, whole(["release"]));
    expect(ofType(result.events, "run.started")[0]?.without).toEqual(["release"]);
    const full = await runShop({}, undefined, whole([]));
    expect(ofType(full.result.events, "run.started")[0]).not.toHaveProperty("without");
  });

  it("without the reviewer, lands each change once it is written, and nobody reads it", async () => {
    const { result, provider, workspace } = await runShop({}, undefined, whole(["reviewer"]));
    expect(result.status).toBe("succeeded");
    expect(kinds(provider.requests)).not.toContain("review");
    expect(ofType(result.events, "gate.evaluated").map((gate) => gate.gate)).not.toContain("review");
    expect(ofType(result.events, "files.written").map((event) => event.paths).flat()).toEqual(expect.arrayContaining(["src/discount.js", "src/cart.js"]));
    expect(await workspace.read("src/discount.js")).toBe(DISCOUNT);
  });

  it("without QA, writes no tests, and runs the project's own", async () => {
    const { result, provider, workspace } = await runShop({}, undefined, whole(["qa"]));
    expect(result.status).toBe("succeeded");
    expect(kinds(provider.requests)).not.toContain("test_suite");
    expect(await workspace.read("test/discount.test.js")).toBeNull();
    expect(ofType(result.events, "gate.evaluated").find((gate) => gate.gate === "tests")?.passed).toBe(true);
    // What the release engineer is told about the tests is what happened: nobody wrote any.
    const note = provider.requests.find((request) => request.kind === "release_note");
    expect(note?.prompt).toContain("No tests were written for this change. The project's own tests pass with it.");
  });

  it("without QA, has the tech lead lay a failing test at a task's door, since no test of the team's is to blame", async () => {
    const { result, provider } = await runShop(
      {
        "change_set:T-2": [OFF_BY_ONE, { taskId: "T-2", summary: "total applies a code", edits: MENDED }],
        defect_report: [
          { defects: [{ owner: "qa", description: "The test expects 600." }] },
          { defects: [{ owner: "T-2", description: "total without a code is 601, and should be 600." }] },
        ],
      },
      undefined,
      whole(["qa"]),
    );
    expect(result.status).toBe("succeeded");
    const triage = provider.requests.filter((request) => request.kind === "defect_report");
    // The first answer blamed a test nobody on this team wrote, and was sent back.
    expect(triage).toHaveLength(2);
    expect(triage[0]?.prompt).toContain("The tests are the project's own, and nobody on this team writes others");
    expect(triage[0]?.prompt).not.toContain("The test suite");
    expect(triage[1]?.prompt).toContain("there is no QA on this team: name the task whose code is wrong");
    expect(ofType(result.events, "rework.requested").filter((rework) => rework.source === "tests").map((rework) => rework.taskId)).toEqual(["T-2"]);
  });

  it("without the tech lead, makes the design one task, and sends a failing test straight back to it", async () => {
    const { result, provider } = await runShop(
      {
        "change_set:T-1": [
          { taskId: "T-1", summary: "Discount codes, off by a cent", files: [{ path: "src/discount.js", content: DISCOUNT }], edits: (OFF_BY_ONE as { edits: unknown[] }).edits },
          { taskId: "T-1", summary: "Discount codes", edits: MENDED },
        ],
      },
      undefined,
      whole(["tech_lead"]),
    );
    expect(result.status).toBe("succeeded");
    expect(kinds(provider.requests)).not.toContain("task_plan");
    expect(kinds(provider.requests)).not.toContain("defect_report");
    // One task, with every file of the design and none of the tests: QA writes those, as on any whole team.
    const plan = ofType(result.events, "plan.made")[0]?.plan;
    expect(plan?.tasks.map((task) => [task.id, task.files])).toEqual([["T-1", ["src/discount.js", "src/cart.js"]]]);
    const back = ofType(result.events, "rework.requested").filter((rework) => rework.source === "tests");
    expect(back.map((rework) => rework.taskId)).toEqual(["T-1"]);
    expect(back[0]?.reasons[0]).toMatch(/^`node --test` failed on the work as it landed\. What the tests printed, from the end:\n/);
  });

  it("without the security reviewer or the release engineer, skips their stages and says so", async () => {
    const { result, provider } = await runShop({}, undefined, whole(["security", "release"]));
    expect(result.status).toBe("succeeded");
    expect(kinds(provider.requests)).not.toContain("security_review");
    expect(kinds(provider.requests)).not.toContain("release_note");
    expect(ofType(result.events, "stage.skipped").map((skip) => [skip.stage, skip.reason])).toEqual([
      ["design", "the work has no user interface"],
      ["security", "this team has no security reviewer"],
      ["release", "this team has no release engineer"],
    ]);
    expect(result.releaseNote).toBeUndefined();
    expect(result.pullRequest).toBeUndefined();
  });

  it("cannot go without a role whose work every other role builds on", () => {
    expect(() => resolveConfig({ without: ["architect" as never] })).toThrow("a team cannot be run without architect: only without tech_lead, reviewer, qa, security, release");
    expect(resolveConfig({}).without).toEqual([]);
  });
});
