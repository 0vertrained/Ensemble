/**
 * A run that one agent had first, cut off at every event it logs and continued: it ends as it would have, whether
 * the agent did the job or it went to the team. Kept apart from the rest of the tests of such runs, which it can
 * then run beside.
 */
import { describe, expect, it } from "vitest";
import { Replay, snapshotWorkspace, type RunEvent, type ScriptedReply, type Workspace } from "../src/index.js";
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
  const no = { verdict: "request_changes", findings: [{ severity: "major", file: "src/discount.js", comment: "Say what a code is.", shows: "whoever adds a code finds no word on what its number means" }] };

  // Its own test asks for a rate the request does not. What the shop's tests say is read off the files again.
  const own: Tests = async (workspace: Workspace) => {
    const mistaken = (await workspace.read("test/discount.test.js"))?.includes("901") === true;
    return mistaken ? { exitCode: 1, outputTail: "not ok - SAVE10 takes ten percent off" } : tests(workspace);
  };
  const wrong = { ...ONE_CHANGE, files: ONE_CHANGE.files.map((file) => (file.path === "test/discount.test.js" ? { ...file, content: file.content.replace("900", "901") } : file)) };

  it("ends as it would have: sent back by its trial and by its reviewer", async () => {
    const commented = { taskId: "T-0", summary: "total takes a discount code.", edits: [{ path: "src/discount.js", find: "const CODES", replace: "// What each code takes off.\nconst CODES" }] };
    const job: Scenario = { ...scenario, config, script: () => ({ "change_set:T-0": [text, number, commented], "review:T-0": [no, approve] }) };
    const log = await endsAsItWouldHave(job);
    expect(ofType(log, "rework.requested").map((event) => event.source)).toEqual(["trial", "review"]);
    expect(ofType(log, "team.sized")).toMatchObject([{ size: "one" }]);
  }, 120_000);

  it("ends as it would have: only its own tests failed, its reviewer sent it back for them once, and the rest is a remark", async () => {
    const right = { taskId: "T-0", summary: "Nine hundred.", files: ONE_CHANGE.files.slice(1) };
    const more = { taskId: "T-0", summary: "total takes a discount code.", edits: [{ path: "src/discount.js", find: "const CODES", replace: "// What each code takes off.\nconst CODES" }] };
    const about = { severity: "major", file: "test/discount.test.js", comment: "No test has a code nobody knows.", about: "tests", shows: "an unknown code could take everything off with every test still passing" };
    const doubt = { severity: "major", file: "src/discount.js", comment: "Nobody has checked a negative total." };
    const sends = (...findings: object[]) => ({ verdict: "request_changes", findings });
    const job: Scenario = {
      ...scenario,
      tests: own,
      config: { ...config, limits: { trialRounds: 0 } },
      // Let through by its reviewer and not by its tests, sent back for the tests, and then let through with two remarks.
      script: () => ({ "change_set:T-0": [wrong, right, more], "review:T-0": [approve, sends(about), sends(about, doubt)] }),
    };
    const log = await endsAsItWouldHave(job);
    expect(ofType(log, "trial.ran").map((event) => event.onlyOwn)).toEqual([["test/discount.test.js"], undefined, undefined]);
    expect(ofType(log, "gate.evaluated").filter((event) => event.gate === "review").map((event) => event.passed)).toEqual([false, false, true]);
    expect(ofType(log, "run.finished")).toMatchObject([{ status: "succeeded", remarks: 2 }]);
  }, 120_000);

  it("holds a change up as it did when the run began, where that was before a reviewer had to show what it finds", async () => {
    const doubt = { verdict: "request_changes", findings: [{ severity: "major", file: "src/discount.js", comment: "Say what a code is." }] };
    const commented = { taskId: "T-0", summary: "total takes a discount code.", edits: [{ path: "src/discount.js", find: "const CODES", replace: "// What each code takes off.\nconst CODES" }] };
    const job: Scenario = { ...scenario, config, script: () => ({ "change_set:T-0": [ONE_CHANGE, commented], "review:T-0": [doubt, approve] }) };
    const at = { workspace: await shop(), log: [] as RunEvent[] };
    const before = await snapshotWorkspace(at.workspace);
    // Cut before its review, with a log as it was written then.
    await live(job, { ...at, before, killAt: 10 });
    expect(ofType(at.log, "gate.evaluated")).toEqual([]);
    const [began] = ofType(at.log, "run.started");
    expect(began).toMatchObject({ shown: true });
    delete (began as { shown?: true }).shown;
    const on = await live(job, { ...at, before, resume: true });
    expect(on.result.reason).toBeUndefined();
    expect(ofType(at.log, "artifact.rejected")).toEqual([]);
    expect(ofType(at.log, "rework.requested")).toMatchObject([{ source: "review", round: 1, reasons: ["[major] src/discount.js: Say what a code is."] }]);
    expect(ofType(at.log, "run.finished")[0]).not.toHaveProperty("remarks");

    // The same for its trial: whose tests fail was not looked into then, and the job went to the team for either.
    const other = { workspace: await shop(), log: [] as RunEvent[] };
    const fails: Scenario = { ...scenario, tests: own, config: { ...config, limits: { trialRounds: 0 } }, script: () => thenTheTeam([wrong]) };
    await live(fails, { ...other, before, killAt: 7 });
    expect(other.log.at(-1)?.type).toBe("artifact.accepted");
    delete (other.log[0] as { shown?: true }).shown;
    const went = await live(fails, { ...other, before, resume: true });
    expect(went.result.reason).toBeUndefined();
    expect(ofType(other.log, "trial.ran")[0]).not.toHaveProperty("onlyOwn");
    expect(ofType(other.log, "handed.over")).toMatchObject([{ why: "the project's tests still failed with its change after one try" }]);
  });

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

  it("ends as it would have: what the agent was asked once is not asked again, wherever it was cut", async () => {
    // Asked whether it is sure, it sends a change. That fails its trial, and it gives the job away after all.
    const log = await endsAsItWouldHave({ ...scenario, config, script: () => thenTheTeam([FOR_THE_TEAM, text, FOR_THE_TEAM, number]) });
    expect(ofType(log, "artifact.rejected").filter((event) => event.subject === "T-0").map((event) => event.errors)).toEqual([[expect.stringMatching(/^You are about to give this job away: /)]]);
    expect(ofType(log, "handed.over")).toMatchObject([{ by: "agent", why: FOR_THE_TEAM.hand_over }]);
  }, 240_000);

  it("knows what was asked from the turns that came to an end, and not from one that was cut off and began anew", () => {
    const [asked, cut, sent] = [{ type: "artifact.rejected", kind: "change_set", subject: "T-0", errors: ["Are you sure?"] }, { type: "run.resumed", by: "you", limits: {} }, { type: "artifact.accepted", kind: "change_set", subject: "T-0", artifact: ONE_CHANGE }];
    const told = (...events: object[]): readonly string[] => new Replay(events.map((event, seq) => ({ ...event, seq, runId: "r", at: "" })) as unknown as RunEvent[]).told("change_set", "T-0");
    expect([told(asked, sent), told(asked), told(asked, cut, sent), told(asked, cut, asked, sent), told(asked, sent, cut)]).toEqual([["Are you sure?"], [], [], ["Are you sure?"], ["Are you sure?"]]);
  });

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
