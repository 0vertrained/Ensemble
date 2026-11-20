import { describe, expect, it } from "vitest";
import { ALONE_FRAMING, ScriptedProvider, runSolo, type RunEvent, type ScriptedReply } from "../src/index.js";
import { shop, smallShopScript } from "./shop.js";

/** The whole change the small shop asks for, in one change set: the code and its tests. */
const whole = (): ScriptedReply => structuredClone(smallShopScript()["change_set:T-1"]?.[0]) as ScriptedReply;

/** The same change with a twenty percent discount, and tests that hold it to ten. */
const wrong = (): ScriptedReply => {
  const change = whole() as { files: { path: string; content: string }[] };
  const discount = change.files.find((file) => file.path === "src/discount.js");
  if (discount !== undefined) discount.content = discount.content.replace("0.1", "0.2");
  return change as ScriptedReply;
};

const request = { title: "Add discount codes", body: "total should accept a discount code. SAVE10 takes 10% off, and an unknown code changes nothing." };
const config = { testCommand: "node --test", testDir: "test/", models: { fast: "small", strong: "large" }, trial: false, commands: false } as const;
const of = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T): Extract<RunEvent, { type: T }>[] =>
  events.filter((event): event is Extract<RunEvent, { type: T }> => event.type === type);

describe("one agent alone", () => {
  it("does the whole request in one change set, its tests included, and its log reads as a run's", async () => {
    const workspace = await shop();
    const provider = new ScriptedProvider({ change_set: [whole()] });
    const run = await runSolo({ request, workspace, provider, config });
    expect(run).toMatchObject({ status: "succeeded", modelCalls: 1 });
    expect(run.events[0]).toMatchObject({ type: "run.started", request, developers: 1, alone: true });
    expect(of(run.events, "agent.called")).toEqual([expect.objectContaining({ role: "developer", agent: "engineer", kind: "change_set" })]);
    // It landed at once, with nobody to review it, and the project's tests were run on it.
    expect(of(run.events, "files.written")).toEqual([expect.objectContaining({ agent: "engineer", paths: ["src/discount.js", "test/discount.test.js", "src/cart.js"] })]);
    expect(of(run.events, "command.ran")).toEqual([expect.objectContaining({ command: "node --test", exitCode: 0 })]);
    expect(run.events.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    expect(await workspace.read("src/cart.js")).toContain("applyDiscount(sum, code)");
    // Nobody else was asked anything.
    expect(of(run.events, "review" as RunEvent["type"])).toEqual([]);
    expect(new Set(provider.requests.map((one) => one.kind))).toEqual(new Set(["change_set"]));
  });

  it("is told who it is, and shown what a team is shown", async () => {
    const workspace = await shop();
    await workspace.write([{ path: "AGENTS.md", content: "Every function has a comment that says what it returns.\n" }]);
    const provider = new ScriptedProvider({ change_set: [whole()] });
    await runSolo({
      request,
      workspace,
      provider,
      config,
      project: {
        stack: "JavaScript (Node)",
        test: { command: "node --test", from: "you" },
        tests: { dir: "test/", files: ["test/cart.test.js"], from: "you" },
        rules: { path: "AGENTS.md", text: "Every function has a comment that says what it returns.", chars: 56, cut: false, more: [] },
      },
      instructions: { developer: "Prefer small functions.", qa: "Name each test after what it proves.", reviewer: "Not for one agent." },
    });
    const asked = provider.requests[0];
    expect(asked?.system.startsWith(ALONE_FRAMING)).toBe(true);
    expect(asked?.system).toContain("Prefer small functions.");
    expect(asked?.system).not.toContain("Not for one agent.");
    expect(asked?.prompt).toContain("## The request\n");
    expect(asked?.prompt).toContain("SAVE10 takes 10% off");
    expect(asked?.prompt).toContain("## The project's own instructions for agents (AGENTS.md)");
    expect(asked?.prompt).toContain("## Standing instructions for tests, from the person running this work\n");
    expect(asked?.prompt).toContain("Name each test after what it proves.");
    expect(asked?.prompt).toContain("## Files in the repository");
    expect(asked?.prompt).toContain("src/cart.js");
    expect(asked?.prompt).toContain("tests in test/ that prove each thing it asks for");
  });

  it("gets what the tests printed when they fail, and goes on from what it wrote", async () => {
    const workspace = await shop();
    const fix = { taskId: "T-1", summary: "Ten percent, as asked", edits: [{ path: "src/discount.js", find: "SAVE10: 0.2", replace: "SAVE10: 0.1" }] };
    const provider = new ScriptedProvider({ change_set: [wrong(), fix] });
    const run = await runSolo({ request, workspace, provider, config });
    expect(run.status).toBe("succeeded");
    expect(of(run.events, "command.ran").map((ran) => ran.exitCode === 0)).toEqual([false, true]);
    const second = provider.requests[1]?.prompt ?? "";
    expect(second).toContain("## What happened when the harness ran the tests");
    expect(second).toContain("`node --test` failed with your change.");
    expect(second).toContain("## What your change sets so far wrote or removed\n- src/cart.js\n- src/discount.js\n- test/discount.test.js");
    expect(second).toContain("Your change sets so far have landed");
    // The edit was held against the file as the first round left it.
    expect(await workspace.read("src/discount.js")).toContain("SAVE10: 0.1");
  });

  it("stops when its rounds run out with the tests still failing", async () => {
    const workspace = await shop();
    const still = { taskId: "T-1", summary: "A quarter off", edits: [{ path: "src/discount.js", find: "SAVE10: 0.2", replace: "SAVE10: 0.25" }] };
    const provider = new ScriptedProvider({ change_set: [wrong(), still, still] });
    const run = await runSolo({ request, workspace, provider, config: { ...config, limits: { reviewRounds: 0, trialRounds: 0, testRounds: 1 } } });
    expect(run).toMatchObject({ status: "failed", reason: "the project's tests still failed after 2 rounds" });
    expect(run.events.at(-1)).toMatchObject({ type: "run.finished", status: "failed", cause: { kind: "tests" } });
    expect(of(run.events, "command.ran")).toHaveLength(2);
  });

  it("may change nothing a developer may not, and its budget is the team's", async () => {
    const workspace = await shop();
    const workflow = { taskId: "T-1", summary: "And a workflow", files: [{ path: ".github/workflows/ci.yml", content: "on: push\n" }] };
    const provider = new ScriptedProvider({ change_set: [workflow, workflow, workflow] });
    const run = await runSolo({ request, workspace, provider, config });
    expect(run.status).toBe("failed");
    expect(of(run.events, "artifact.rejected")[0]).toMatchObject({ errors: [".github/workflows/ci.yml is not yours to change."] });
    expect(await workspace.read(".github/workflows/ci.yml")).toBeNull();

    const spent = await runSolo({ request, workspace: await shop(), provider: new ScriptedProvider({ change_set: [wrong(), wrong()] }), config: { ...config, budget: { maxModelCalls: 1 } } });
    expect(spent).toMatchObject({ status: "failed", modelCalls: 1 });
    expect(spent.events.at(-1)).toMatchObject({ type: "run.finished", cause: { kind: "budget", limit: "calls" } });
  });
});
