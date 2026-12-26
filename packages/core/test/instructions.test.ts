/**
 * What the person running the team tells each role for every job: standing instructions, added to the role's
 * charter. The replies are scripted, so what is tested is what each role was told, and when, and that a run
 * that is continued is told what it was told when it began.
 */
import { describe, expect, it } from "vitest";
import { INSTRUCTION_CHARS, ROLES, ScriptedProvider, buildPrompt, cleanInstructions, runTeam, snapshotWorkspace, type RunEvent } from "../src/index.js";
import { approveAll } from "./helpers.js";
import { runShop, shop, shopScript, smallShopScript } from "./shop.js";

const ofType = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T) => events.filter((event): event is Extract<RunEvent, { type: T }> => event.type === type);
const DEVELOPER = "Keep functions under forty lines. Name a module for what it does, never utils.";
const REVIEWER = "Ask for a test whenever a change touches money.";
const TESTER = "Name each test after the behaviour it proves, in plain words.";

describe("standing instructions for a role", () => {
  it("follow the role's charter and come before the rules that hold over them", () => {
    const call = { role: "developer" as const, agent: "developer-1", kind: "change_set" as const, instructions: "Do the task.", context: [] };
    const { system } = buildPrompt(ROLES.developer, call, undefined, undefined, [], DEVELOPER);
    const charter = system.indexOf(ROLES.developer.charter);
    const yours = system.indexOf(`Standing instructions from the person running this team, for every job you do.`);
    const text = system.indexOf(DEVELOPER);
    const rules = system.indexOf("Reply with one JSON object");
    expect(charter).toBeGreaterThan(-1);
    expect(charter).toBeLessThan(yours);
    expect(yours).toBeLessThan(text);
    expect(text).toBeLessThan(rules);
    expect(system).toContain("They do not change the output schema or what your role may do, and where they disagree with the rules after them, those rules hold.");
    // A role that was told nothing is asked as it always was.
    expect(buildPrompt(ROLES.developer, call).system).not.toContain("Standing instructions");
    expect(buildPrompt(ROLES.developer, call, undefined, undefined, [], "").system).toBe(buildPrompt(ROLES.developer, call).system);
  });

  it("are kept to the roles there are, to text, and to their most", () => {
    expect(cleanInstructions(undefined)).toEqual({});
    expect(cleanInstructions("developer")).toEqual({});
    expect(cleanInstructions({ developer: `  ${DEVELOPER}\r\nAnd more.  `, reviewer: "   ", qa: 7, boss: "Fire everyone.", aide: "Say yes." })).toEqual({ developer: `${DEVELOPER}\nAnd more.` });
    const long = cleanInstructions({ architect: `${"a".repeat(INSTRUCTION_CHARS)}and past the most` });
    expect(long.architect).toHaveLength(INSTRUCTION_CHARS);
  });

  it("reach only the role they are for, on every call it makes, and are in the run's log once", async () => {
    const { result, provider } = await runShop({}, undefined, {}, { instructions: { developer: DEVELOPER, reviewer: REVIEWER, nobody: "x" } as never });
    expect(result.status).toBe("succeeded");
    // Said right after the run began, before anyone was asked anything, with what each role was given.
    expect(result.events[1]).toMatchObject({ type: "roles.instructed", roles: { developer: DEVELOPER, reviewer: REVIEWER } });
    expect(ofType(result.events, "roles.instructed")).toHaveLength(1);
    const told = (text: string): string[] => [...new Set(provider.requests.filter((request) => request.system.includes(text)).map((request) => request.role))];
    expect(told(DEVELOPER)).toEqual(["developer"]);
    expect(told(REVIEWER)).toEqual(["reviewer"]);
    // Every one of the developers' calls carried them, and no other role's did.
    const developers = provider.requests.filter((request) => request.role === "developer");
    expect(developers.length).toBeGreaterThan(1);
    expect(developers.every((request) => request.system.includes(DEVELOPER))).toBe(true);
    expect(provider.requests.filter((request) => request.role !== "developer" && request.role !== "reviewer").some((request) => request.system.includes("Standing instructions"))).toBe(false);
  });

  it("leave a run that was told nothing as it was, with nothing in its log", async () => {
    const { result, provider } = await runShop({}, undefined, {}, { instructions: { developer: "   " } });
    expect(result.status).toBe("succeeded");
    expect(ofType(result.events, "roles.instructed")).toEqual([]);
    expect(provider.requests.some((request) => request.system.includes("Standing instructions"))).toBe(false);
  });

  it("for the tester go to the developer of a small job, who writes its tests", async () => {
    const { result, provider } = await runShop(smallShopScript(), undefined, { team: "sized" }, { instructions: { qa: TESTER, developer: DEVELOPER } });
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    const developer = provider.requests.find((request) => request.subject === "T-1" && request.role === "developer");
    expect(developer?.system).toContain(DEVELOPER);
    expect(developer?.prompt).toContain(`## Standing instructions for tests, from the person running this team\nThey are written for whoever writes this team's tests, which on this job is you. Follow them in the tests you write.\n${TESTER}`);
    // QA is not on a small job, and the instructions for it reached nobody else.
    expect(provider.requests.some((request) => request.role === "qa")).toBe(false);
    expect(provider.requests.filter((request) => request.role !== "developer").some((request) => request.system.includes(TESTER) || request.prompt.includes(TESTER))).toBe(false);
  });

  it("stay what they were when the run began, when it is continued after they were changed", async () => {
    const request = { title: "Add discount codes", body: "total should accept a discount code. SAVE10 takes 10% off." };
    const config = { developers: 2, testCommand: "node --test", models: { fast: "f", strong: "s" } };
    const stopAtPlan = async () => ({ approved: false, by: "you", note: "not yet" });
    const workspace = await shop();
    const before = await snapshotWorkspace(workspace);
    const first = await runTeam({ request, workspace, provider: new ScriptedProvider(shopScript()), config, approve: stopAtPlan, instructions: { developer: DEVELOPER } });
    const cut = first.events.slice(0, first.events.findIndex((event) => event.type === "approval.requested") + 1);
    // Changed since: the developer is to be told something else, and the reviewer something new.
    const provider = new ScriptedProvider(shopScript()).resumeAfter(cut);
    const rest = await runTeam({ request, workspace, provider, config, approve: approveAll, instructions: { developer: "Write it all in one file.", reviewer: REVIEWER }, resume: { events: cut, before, by: "you" } });
    expect(rest.reason).toBeUndefined();
    expect(rest.status).toBe("succeeded");
    const developers = provider.requests.filter((one) => one.role === "developer");
    expect(developers.length).toBeGreaterThan(0);
    expect(developers.every((one) => one.system.includes(DEVELOPER) && !one.system.includes("Write it all in one file."))).toBe(true);
    expect(provider.requests.some((one) => one.system.includes(REVIEWER))).toBe(false);
    expect(ofType([...cut, ...rest.events], "roles.instructed")).toHaveLength(1);

    // A run that began with nothing for its roles is continued with nothing, whatever was set since.
    const other = await shop();
    const none = await runTeam({ request, workspace: other, provider: new ScriptedProvider(shopScript()), config, approve: stopAtPlan });
    const until = none.events.slice(0, none.events.findIndex((event) => event.type === "approval.requested") + 1);
    const later = new ScriptedProvider(shopScript()).resumeAfter(until);
    const done = await runTeam({ request, workspace: other, provider: later, config, approve: approveAll, instructions: { developer: DEVELOPER }, resume: { events: until, before: await snapshotWorkspace(await shop()), by: "you" } });
    expect(done.status).toBe("succeeded");
    expect(later.requests.some((one) => one.system.includes("Standing instructions"))).toBe(false);
    expect(ofType([...until, ...done.events], "roles.instructed")).toEqual([]);
  });
});
