/**
 * Desks on a machine that has no git, and desks at which git fails: nobody is told of what is not there. The replies are
 * scripted. The files and the commands are real.
 */
import { describe, expect, it, vi } from "vitest";
import { type ScriptedProvider, type ScriptedReply, type Workspace } from "../src/index.js";
import { ONE_CHANGE, runOnly, shop } from "./shop.js";

const here = vi.hoisted(() => ({ git: true }));
vi.mock("../src/desk.js", async (original) => ({ ...(await original<object>()), hasGit: async () => here.git }));

const run = (command: string): ScriptedReply => ({ use_tools: [{ tool: "run", command }] });
const approve = { verdict: "approve", findings: [] };
const prompts = (provider: ScriptedProvider, role: string): string[] => provider.requests.filter((request) => request.role === role).map((request) => request.prompt);
const config = { trial: true, commands: true };
const TOLD = "It is a git repository whose last commit is the project as it was before";
const NONE = "[there is no git repository at this desk after all: git shows and puts aside nothing here]";
const isolated = (await shop()).isolated;

/** The same workspace, where git can record nothing, as where a disk is full. */
const failing = (real: Workspace): Workspace =>
  new Proxy(real, {
    get(target, key) {
      if (key === "run") return async (command: string, ...rest: [number, object]) => target.run(command.replaceAll("g commit", "g no-such-command"), ...rest);
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? (value as (...of: unknown[]) => unknown).bind(target) : value;
    },
  });

describe.skipIf(!isolated)("a desk without the project as it was", () => {
  it("is not said to have it where the machine has no git", async () => {
    here.git = false;
    const { result, provider } = await runOnly({ "change_set:T-0": [run("ls"), ONE_CHANGE], "review:T-0": [run("ls -a"), approve] }, undefined, config);
    expect(result.reason).toBeUndefined();
    for (const prompt of [...prompts(provider, "developer"), ...prompts(provider, "reviewer")]) {
      expect(prompt).toContain('"tool": "run"');
      for (const said of [TOLD, "git stash", NONE]) expect(prompt).not.toContain(said);
    }
    expect(prompts(provider, "reviewer")[1]).not.toMatch(/^\.git$/m);
  });

  it("is said not to have it beside the first command where git fails, and from then on nobody is told that it does", async () => {
    here.git = true;
    const { result, provider } = await runOnly({ "change_set:T-0": [run("git stash; ls"), ONE_CHANGE], "review:T-0": [run("ls"), approve] }, failing(await shop()), config);
    expect(result.reason).toBeUndefined();
    const [first, second] = prompts(provider, "developer") as [string, string];
    expect(first).toContain(TOLD);
    expect(second).toContain(NONE);
    for (const prompt of [second, ...prompts(provider, "reviewer")]) expect(prompt).not.toContain(TOLD);
    expect(prompts(provider, "reviewer")[1]).not.toContain(NONE);
  });
});
