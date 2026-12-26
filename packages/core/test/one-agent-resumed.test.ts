/**
 * A run that one agent had first, cut off at every event it logs and continued: it ends as it would have, whether
 * the agent did the job or it went to the team. Kept apart from the rest of the tests of such runs, which it can
 * then run beside.
 */
import { describe, expect, it } from "vitest";
import { snapshotWorkspace, type RunEvent, type ScriptedReply, type Workspace } from "../src/index.js";
import { answers, endsAsItWouldHave, live, type Scenario, type Tests } from "./cuts.js";
import { CART_EDITS, FOR_THE_TEAM, ONE_CHANGE, oneAgentScript, shop, smallShopScript } from "./shop.js";

const ofType = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T) => events.filter((event): event is Extract<RunEvent, { type: T }> => event.type === type);
const approve = { verdict: "approve", findings: [] };
/** The team's whole script behind one agent's: for a job that goes to the team. */
const thenTheTeam = (first: ScriptedReply[]): Record<string, ScriptedReply[]> => ({ ...smallShopScript(), "change_set:T-0": first });

describe("a run that one agent had first, cut off at any point and continued", () => {
  // What the shop's tests would say, read off its files, so that a run cut at every event starts no processes.
  const tests: Tests = async (workspace: Workspace) => {
    const cart = (await workspace.read("src/cart.js")) ?? "";
    const rate = (await workspace.read("src/discount.js"))?.includes("0.1") === true;
    const discount = (await workspace.read("test/discount.test.js")) !== null;
    const failing = [...(cart.includes("String(") ? ["not ok - total multiplies price by quantity"] : []), ...(discount && !(rate && cart.includes("applyDiscount(sum, code)")) ? ["not ok - SAVE10 takes ten percent off"] : [])];
    return { exitCode: failing.length === 0 ? 0 : 1, outputTail: failing.join("\n") || "ok" };
  };
  const scenario = { request: { title: "Add discount codes", body: "total should accept a discount code. SAVE10 takes 10% off." }, workspace: shop, tests };
  const config = { developers: 2, testCommand: "node --test", models: { fast: "f", strong: "s" }, team: "sized", trial: true, commands: false } as const;
  const text = { ...ONE_CHANGE, edits: [...CART_EDITS.slice(0, 2), { path: "src/cart.js", find: "quantity, 0);\n", replace: "quantity, 0);\n  return String(applyDiscount(sum, code));\n" }] };
  const number = { taskId: "T-0", summary: "A number again.", edits: [{ path: "src/cart.js", find: "  return String(applyDiscount(sum, code));", replace: "  return applyDiscount(sum, code);" }] };
  const no = { verdict: "request_changes", findings: [{ severity: "major", file: "src/discount.js", comment: "Say what a code is." }] };

  it("ends as it would have: sent back by its trial and by its reviewer", async () => {
    const commented = { taskId: "T-0", summary: "total takes a discount code.", edits: [{ path: "src/discount.js", find: "const CODES", replace: "// What each code takes off.\nconst CODES" }] };
    const job: Scenario = { ...scenario, config, script: () => ({ "change_set:T-0": [text, number, commented], "review:T-0": [no, approve] }) };
    const log = await endsAsItWouldHave(job);
    expect(ofType(log, "rework.requested").map((event) => event.source)).toEqual(["trial", "review"]);
    expect(ofType(log, "team.sized")).toMatchObject([{ size: "one" }]);
  }, 120_000);

  it("ends as it would have: its work landed, and the tests failed on it", async () => {
    const extra = { path: "src/codes.js", content: "export const CODES = {};\n" };
    const twenty = { ...ONE_CHANGE, files: [...ONE_CHANGE.files.map((file) => (file.path === "src/discount.js" ? { ...file, content: file.content.replace("0.1", "0.2") } : file)), extra] };
    const ten = { taskId: "T-0", summary: "Ten percent.", files: ONE_CHANGE.files.slice(0, 1), deletes: ["src/codes.js"] };
    const log = await endsAsItWouldHave({ ...scenario, config: { ...config, trial: false }, script: () => ({ "change_set:T-0": [twenty, ten], "review:T-0": [approve] }) });
    expect(ofType(log, "command.ran").map((event) => event.exitCode)).toEqual([1, 0]);
  }, 120_000);

  it("ends as it would have: the agent gave the job to the team, or the harness did", async () => {
    const said = await endsAsItWouldHave({ ...scenario, config, script: () => thenTheTeam([{ use_tools: [{ tool: "read_file", path: "src/cart.js" }] }, FOR_THE_TEAM]) });
    expect(ofType(said, "handed.over")).toMatchObject([{ by: "agent" }]);
    const failed = await endsAsItWouldHave({ ...scenario, config: { ...config, limits: { trialRounds: 1 } }, script: () => thenTheTeam([text, { ...number, edits: [{ path: "src/cart.js", find: "String(applyDiscount(sum, code))", replace: "String(applyDiscount(sum,  code))" }] }]) });
    expect(ofType(failed, "handed.over")).toMatchObject([{ by: "harness", why: "the project's tests still failed with its change after 2 tries" }]);
  }, 240_000);

  it("goes on as it began, whatever the machine is set to by then", async () => {
    // Began with one agent, and picked up where every job now goes to the whole team.
    const first = { workspace: await shop(), log: [] as RunEvent[] };
    const before = await snapshotWorkspace(first.workspace);
    const job: Scenario = { ...scenario, config, script: oneAgentScript };
    await live(job, { ...first, before, killAt: 8 });
    const on = await live({ ...job, config: { ...config, team: "whole" } }, { ...first, before, resume: true });
    expect(on.result.reason).toBeUndefined();
    expect(ofType(first.log, "team.sized")).toMatchObject([{ size: "one" }]);

    // Began with a team, before there was one agent to go first, and picked up where there is.
    const second = { workspace: await shop(), log: [] as RunEvent[] };
    const team: Scenario = { ...scenario, config: { ...config, team: "short" }, script: smallShopScript };
    await live(team, { ...second, before, killAt: 12 });
    const went = await live({ ...team, config }, { ...second, before, resume: true });
    expect(went.result.reason).toBeUndefined();
    expect(answers(second.log).some((one) => one.includes("T-0"))).toBe(false);
    expect(ofType(second.log, "approval.requested")).toHaveLength(1);
  });
});
