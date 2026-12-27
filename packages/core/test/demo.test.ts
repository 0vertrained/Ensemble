/**
 * The demo as people get it: with desks, where every other test that borrows its script has them switched off. The
 * story it tells is written over its script, and a rule that has a role do something else breaks it without a word.
 */
import { describe, expect, it } from "vitest";
import { demoConfig, demoRequest, demoScript, runTeam, ScriptedProvider, type RunEvent } from "../src/index.js";
import { approveAll, tempWorkspace } from "./helpers.js";

const ofType = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T) => events.filter((event): event is Extract<RunEvent, { type: T }> => event.type === type);

describe("the demo", () => {
  it.each([true, false])("tells its story to the end, whether its agents may run commands or not (%s)", async (allowed) => {
    const workspace = await tempWorkspace();
    const commands = allowed && workspace.isolated;
    const result = await runTeam({ request: demoRequest, workspace, provider: new ScriptedProvider(demoScript(commands)), config: { ...demoConfig, trial: true, commands }, approve: approveAll });
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    // A bad PRD, a finding on T-1 and an off-by-one in T-2, and nothing else goes wrong.
    expect(ofType(result.events, "artifact.rejected").map((event) => event.kind)).toEqual(["prd"]);
    expect(ofType(result.events, "rework.requested").map((event) => [event.taskId, event.source])).toEqual([["T-1", "review"], ["T-2", "tests"]]);
    expect(ofType(result.events, "command.ran").map((event) => event.exitCode)).toEqual([1, 0]);
    expect(ofType(result.events, "tool.used").map((event) => [event.role, event.tool, event.ok])).toEqual(commands ? [["reviewer", "run", true]] : []);
  });
});
