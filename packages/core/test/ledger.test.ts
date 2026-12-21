import { execFile, execFileSync } from "node:child_process";
import { access, chmod, mkdir, mkdtemp, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GitLedger, MemoryEventStore, ScriptedProvider, TEAM_AUTHOR, projectRun, runTeam, type RunEvent, type ScriptedReply, type Workspace } from "../src/index.js";
import { gitHost, hasGitHost, hostBranches, hostRef, tokenHeader } from "./git-host.js";
import { approveAll } from "./helpers.js";
import { CART_WITH_DISCOUNT, shop, shopScript } from "./shop.js";

const hasGit = ((): boolean => {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
const there = (target: string): Promise<boolean> =>
  access(target).then(
    () => true,
    () => false,
  );
const of = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T): Extract<RunEvent, { type: T }>[] => events.filter((event): event is Extract<RunEvent, { type: T }> => event.type === type);
/** A folder beside the workspace for the ledger, which is never inside it. */
const beside = async (): Promise<string> => path.join(await mkdtemp(path.join(tmpdir(), "ensemble-ledger-")), "ledger.git");
const open = async (workspace: Workspace, gitDir: string, branch = "ensemble/run-1"): Promise<GitLedger> => {
  const ledger = await GitLedger.open(gitDir, workspace.root, { branch });
  if (ledger === undefined) throw new Error("the ledger could not be opened");
  return ledger;
};

describe.skipIf(!hasGit)("the ledger of a run", () => {
  it("starts with the project as the run found it, beside the workspace and never in it", async () => {
    const workspace = await shop();
    await workspace.write([{ path: ".ensemble/events.jsonl", content: "{}\n" }]);
    await mkdir(path.join(workspace.root, "node_modules", "left-pad"), { recursive: true });
    await writeFile(path.join(workspace.root, "node_modules", "left-pad", "index.js"), "module.exports = 1;\n");
    const gitDir = await beside();
    const ledger = await open(workspace, gitDir);

    expect(ledger.branch).toBe("ensemble/run-1");
    expect(await there(path.join(workspace.root, ".git"))).toBe(false);
    expect(await ledger.commits()).toMatchObject([{ message: "The project as the run found it" }]);
    // The project is in it. The harness's own folder and what installing fetched are not.
    const held = (await ledger.git(["ls-tree", "-r", "--name-only", "HEAD"])).trim().split("\n");
    expect(held).toEqual(["package.json", "src/cart.js", "test/cart.test.js"]);
    expect((await ledger.git(["log", "-1", "--format=%an <%ae>"])).trim()).toBe(`${TEAM_AUTHOR.name} <${TEAM_AUTHOR.email}>`);
  });

  it("records exactly the files it is told were written and removed, and nothing when nothing changed", async () => {
    const workspace = await shop();
    const ledger = await open(workspace, await beside());
    const base = await ledger.head();

    await workspace.write([
      { path: "src/discount.js", content: "export const applyDiscount = (cents) => cents;\n" },
      { path: "scratch.txt", content: "left by a test run\n" },
    ]);
    const first = await ledger.commit("T-1: Discount module\n\nAdd applyDiscount", ["src/discount.js"]);
    expect(first).toMatch(/^[0-9a-f]{40}$/);
    // Only what was named: a file that happens to be lying in the workspace is not swept in.
    expect((await ledger.git(["show", "--name-status", "--format=", "HEAD"])).trim()).toBe("A\tsrc/discount.js");
    expect(await ledger.commit("T-1: Discount module", ["src/discount.js"])).toBeUndefined();

    await workspace.remove(["src/cart.js"]);
    await workspace.write([{ path: "src/basket.js", content: CART_WITH_DISCOUNT }]);
    const second = await ledger.commit("T-2: Move the cart", ["src/basket.js"], ["src/cart.js"]);
    expect(second).not.toBe(first);
    expect((await ledger.git(["show", "--name-status", "--format=", "HEAD"])).trim().split("\n").sort()).toEqual(["A\tsrc/basket.js", "D\tsrc/cart.js"]);
    // The run's own commits, oldest first, without the one it started from.
    expect(await ledger.commits(base)).toEqual([
      { sha: first, message: "T-1: Discount module" },
      { sha: second, message: "T-2: Move the cart" },
    ]);
    expect(await ledger.head()).toBe(second);
  });

  it("makes one commit at a time, so work that lands in the same moment is recorded apart and in the order it came", async () => {
    const workspace = await shop();
    const ledger = await open(workspace, await beside());
    const names = Array.from({ length: 6 }, (_, n) => `src/part${n}.js`);
    await workspace.write(names.map((path, n) => ({ path, content: `export const part${n} = ${n};\n` })));
    // Six developers land at once. Each commit is its own files and no other's, and each is told its own name.
    const made = await Promise.all(names.map((file, n) => ledger.commit(`T-${n + 1}: part ${n}`, [file])));
    expect(new Set(made).size).toBe(6);
    for (const [n, sha] of made.entries()) {
      expect((await ledger.git(["show", "--format=%s", "--name-only", sha as string])).trim().split("\n").filter((line) => line !== "")).toEqual([`T-${n + 1}: part ${n}`, names[n]]);
    }
    expect((await ledger.commits()).slice(1).map((commit) => commit.message)).toEqual(names.map((_, n) => `T-${n + 1}: part ${n}`));
    // A commit that cannot be made does not hold up the ones asked for after it. Git makes none without a message.
    await workspace.write([{ path: "src/late.js", content: "export const late = 1;\n" }, { path: "src/cart.js", content: "export const cart = [];\n" }]);
    const failing = ledger.commit("", ["src/late.js"]);
    const after = ledger.commit("T-8: the cart", ["src/cart.js"]);
    await expect(failing).rejects.toThrow();
    expect(await after).toBeDefined();
  });

  it("does not lose a commit to a file the project tells git to ignore, or to a hook", async () => {
    const workspace = await shop();
    await workspace.write([{ path: ".gitignore", content: "build/\n" }]);
    const gitDir = await beside();
    const ledger = await open(workspace, gitDir);
    // A hook that would refuse every commit, as a project's own might: the ledger runs no hooks.
    await mkdir(path.join(gitDir, "hooks"), { recursive: true });
    await writeFile(path.join(gitDir, "hooks", "pre-commit"), "#!/bin/sh\nexit 1\n");
    await chmod(path.join(gitDir, "hooks", "pre-commit"), 0o755);

    await workspace.write([
      { path: "build/out.js", content: "built\n" },
      { path: "src/discount.js", content: "export const applyDiscount = (cents) => cents;\n" },
    ]);
    expect(await ledger.commit("T-1: Discount module", ["build/out.js", "src/discount.js"])).toMatch(/^[0-9a-f]{40}$/);
    expect((await ledger.git(["show", "--name-status", "--format=", "HEAD"])).trim()).toBe("A\tsrc/discount.js");
  });

  it("takes the name of a file for a name, and never for a pattern or an instruction", async () => {
    const workspace = await shop();
    const ledger = await open(workspace, await beside());
    // Changed by a command the run started, and landed by nobody: no commit may take these in.
    await workspace.write([{ path: "src/cart.js", content: "changed by nobody\n" }, { path: "stray.txt", content: "left behind\n" }]);
    const changed = async (): Promise<string[]> => (await ledger.git(["show", "--format=", "--name-only", "-z", "HEAD"])).split("\0").filter((name) => name !== "");
    const names = [":(top)odd.txt", ":!src", "src/*.js", "src/[id].js", "src/[c]art.js"];
    for (const name of names) {
      await workspace.write([{ path: name, content: `${name}\n` }]);
      expect(await ledger.commit("T-1: One odd name", [name]), name).toMatch(/^[0-9a-f]{40}$/);
      expect(await changed()).toEqual([name]);
    }
    for (const name of names) {
      await workspace.remove([name]);
      expect(await ledger.commit("T-2: It goes again", [], [name]), name).toMatch(/^[0-9a-f]{40}$/);
      expect(await changed()).toEqual([name]);
    }
    expect((await ledger.git(["ls-tree", "-r", "--name-only", "HEAD"])).split("\n")).toContain("src/cart.js");
  });

  it("takes up a repository that is there already, and branches from where it stands", async () => {
    const workspace = await shop();
    // A project with a history of its own, as a clone has. Its repository is moved out to become the ledger.
    const git = (args: string[]): string =>
      execFileSync("git", ["-c", "user.name=Someone", "-c", "user.email=someone@example.com", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main", ...args], { cwd: workspace.root, encoding: "utf8" });
    git(["init", "--quiet"]);
    git(["add", "--all"]);
    git(["commit", "--quiet", "-m", "The shop"]);
    const upstream = git(["rev-parse", "HEAD"]).trim();
    const gitDir = await beside();
    await rename(path.join(workspace.root, ".git"), gitDir);

    const ledger = await open(workspace, gitDir, "ensemble/run-7");
    // No commit of its own to start from: the project's history is the base.
    expect(await ledger.head()).toBe(upstream);
    expect(await ledger.commits(upstream)).toEqual([]);
    await workspace.write([{ path: "src/discount.js", content: "export const applyDiscount = (cents) => cents;\n" }]);
    const sha = await ledger.commit("T-1: Discount module", ["src/discount.js"]);
    expect((await ledger.git(["rev-parse", "HEAD~1"])).trim()).toBe(upstream);
    expect((await ledger.git(["rev-parse", "--abbrev-ref", "HEAD"])).trim()).toBe("ensemble/run-7");

    // Opened again, as when a run is continued, it is as it was left.
    const again = await open(workspace, gitDir, "ensemble/run-7");
    expect(await again.head()).toBe(sha);
    expect(await again.commits(upstream)).toEqual([{ sha, message: "T-1: Discount module" }]);
  });

  it("writes a commit's message so that nothing in it calls on anyone where the branch may go", async () => {
    const workspace = await shop();
    const ledger = await open(workspace, await beside());
    await workspace.write([{ path: "src/discount.js", content: "export const applyDiscount = (cents) => cents;\n" }]);
    await ledger.commit("T-1: Discount module, thanks @octocat\n\nFixes #12 and nodejs/node#7.\nCo-authored-by: Someone Else <someone@example.com>", ["src/discount.js"]);
    const message = (await ledger.git(["log", "-1", "--format=%B"])).trim();
    expect(message).toBe("T-1: Discount module, thanks @\u200boctocat\n\nFixes #\u200b12 and nodejs/node#\u200b7.\nCo-authored-by\u200b: Someone Else <someone@example.com>");
    // The one name on the commit is the team's own.
    expect((await ledger.git(["log", "-1", "--format=%an <%ae> / %cn <%ce>"])).trim()).toBe(`${TEAM_AUTHOR.name} <${TEAM_AUTHOR.email}> / ${TEAM_AUTHOR.name} <${TEAM_AUTHOR.email}>`);
  });

  it("says what the run added, with the whole of each message and the files each commit changed", async () => {
    const workspace = await shop();
    const ledger = await open(workspace, await beside());
    // Nothing yet: the project as the run found it is not the run's own work.
    expect(await ledger.ahead()).toEqual([]);
    await workspace.write([{ path: "src/discount.js", content: "export const applyDiscount = (cents) => cents;\n" }]);
    const first = await ledger.commit("T-1: Discount module\n\nAdds the module.\nNothing uses it yet.", ["src/discount.js"]);
    await workspace.write([{ path: "src/cart.js", content: CART_WITH_DISCOUNT }]);
    await workspace.remove(["src/discount.js"]);
    const second = await ledger.commit("T-2: Use it", ["src/cart.js"], ["src/discount.js"]);
    expect(await ledger.ahead()).toEqual([
      { sha: first, message: "T-1: Discount module\n\nAdds the module.\nNothing uses it yet.", paths: ["src/discount.js"] },
      { sha: second, message: "T-2: Use it", paths: ["src/cart.js", "src/discount.js"] },
    ]);
  });

  it("gives the name of each file as it is, whatever is in it", async () => {
    const workspace = await shop();
    const ledger = await open(workspace, await beside());
    const names = ['.github/workflows/a"b.yml', "back\\slash \\101.txt", "bell\x07 and unit\x1f.txt", "café \"quoted\".txt", "tab\tand\nline.txt"];
    for (const name of names) {
      await mkdir(path.dirname(path.join(workspace.root, name)), { recursive: true });
      await writeFile(path.join(workspace.root, name), "x\n");
    }
    await ledger.commit("T-1: Odd names", names);
    expect((await ledger.ahead()).map((commit) => [...commit.paths].sort())).toEqual([[...names].sort()]);
  });

  it("opens a repository that is there without changing it, and none where there is none or the branch is not", async () => {
    const workspace = await shop();
    const gitDir = await beside();
    expect(await GitLedger.existing(gitDir, workspace.root, "ensemble/run-1")).toBeUndefined();
    // Looking for one makes none.
    expect(await there(gitDir)).toBe(false);
    const ledger = await open(workspace, gitDir);
    await workspace.write([{ path: "src/discount.js", content: "export const applyDiscount = (cents) => cents;\n" }]);
    const sha = await ledger.commit("T-1: Discount module", ["src/discount.js"]);

    const found = await GitLedger.existing(gitDir, workspace.root, "ensemble/run-1");
    expect(await found?.head()).toBe(sha);
    expect((await found?.ahead())?.map((commit) => commit.sha)).toEqual([sha]);
    expect(await GitLedger.existing(gitDir, workspace.root, "ensemble/another")).toBeUndefined();
    // Asking after a branch that is not there made no branch.
    expect((await ledger.git(["for-each-ref", "--format=%(refname:short)", "refs/heads"])).trim().split("\n").sort()).toEqual(["ensemble/run-1", "master"]);
  });

  it("gives back nothing where git cannot make one, and the caller goes on without", async () => {
    const workspace = await shop();
    // A file where the repository would have to be a folder.
    const blocked = path.join(await mkdtemp(path.join(tmpdir(), "ensemble-ledger-")), "ledger.git");
    await writeFile(blocked, "not a folder\n");
    expect(await GitLedger.open(path.join(blocked, "inside"), workspace.root, { branch: "ensemble/x" })).toBeUndefined();
  });
});

describe.skipIf(!hasGit || !hasGitHost)("a ledger's branch, sent somewhere else", () => {
  const TOKEN = "github_pat_stand_in_0123456789abcdef";
  /** A ledger made the way the app makes one for a fetched repository: the clone's own history, moved out beside the copy. */
  const fetched = async (address: string, branch: string): Promise<{ ledger: GitLedger; workspace: string }> => {
    const root = await mkdtemp(path.join(tmpdir(), "ensemble-fetched-"));
    const workspace = path.join(root, "workspace");
    // Not the kind of call that waits with everything else stopped: the host it fetches from is in this same process.
    await new Promise<void>((resolve, reject) => {
      execFile("git", ["clone", "--depth", "1", "--quiet", "--", address, workspace], { env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", HOME: root } }, (error) => (error ? reject(error) : resolve()));
    });
    await rename(path.join(workspace, ".git"), path.join(root, "ledger.git"));
    const ledger = await GitLedger.open(path.join(root, "ledger.git"), workspace, { branch });
    if (ledger === undefined) throw new Error("the ledger could not be opened");
    return { ledger, workspace };
  };
  const host = async () => {
    const made = await gitHost(await mkdtemp(path.join(tmpdir(), "ensemble-host-")), TOKEN);
    const upstream = await made.seed("acme/app", { "README.md": "# App\n", "src/app.js": "export const one = 1;\n" });
    return { made, upstream };
  };

  it("goes as one new branch on top of the project's own history, and only with the token", async () => {
    const { made, upstream } = await host();
    try {
      const { ledger, workspace } = await fetched(made.url("acme/app"), "ensemble/run-9");
      await writeFile(path.join(workspace, "src", "two.js"), "export const two = 2;\n");
      const sha = await ledger.commit("T-1: Add two", ["src/two.js"]);
      expect(await ledger.ahead()).toEqual([{ sha, message: "T-1: Add two", paths: ["src/two.js"] }]);

      // With no token, and with a wrong one, nothing arrives.
      await expect(ledger.push(made.url("acme/app"))).rejects.toThrow();
      await expect(ledger.push(made.url("acme/app"), { header: tokenHeader("github_pat_some_other_token_000000") })).rejects.toThrow(/403/);
      expect(hostBranches(made, "acme/app")).toEqual(["main"]);

      made.seen.length = 0;
      await ledger.push(made.url("acme/app"), { header: tokenHeader(TOKEN) });
      expect(hostBranches(made, "acme/app")).toEqual(["ensemble/run-9", "main"]);
      expect(hostRef(made, "acme/app", "refs/heads/ensemble/run-9")).toBe(sha);
      // The project's own branch is where it was, and the run's commit stands on it.
      expect(hostRef(made, "acme/app", "refs/heads/main")).toBe(upstream);
      expect(hostRef(made, "acme/app", "refs/heads/ensemble/run-9~1")).toBe(upstream);
      // Every request of the push carried the token, as the line GitHub's own tools send.
      expect(made.seen.length).toBeGreaterThan(0);
      expect(new Set(made.seen.map((request) => request.authorization))).toEqual(new Set([tokenHeader(TOKEN).slice("Authorization: ".length)]));

      // Sent again, it is there already and nothing changes.
      await ledger.push(made.url("acme/app"), { header: tokenHeader(TOKEN) });
      expect(hostRef(made, "acme/app", "refs/heads/ensemble/run-9")).toBe(sha);
    } finally {
      await made.close();
    }
  });

  it("is never forced over work that is already under its name", async () => {
    const { made } = await host();
    try {
      const one = await fetched(made.url("acme/app"), "ensemble/run-9");
      await writeFile(path.join(one.workspace, "src", "two.js"), "export const two = 2;\n");
      const first = await one.ledger.commit("T-1: Add two", ["src/two.js"]);
      await one.ledger.push(made.url("acme/app"), { header: tokenHeader(TOKEN) });

      // Another copy of the project makes different work under the same name.
      const other = await fetched(made.url("acme/app"), "ensemble/run-9");
      await writeFile(path.join(other.workspace, "src", "three.js"), "export const three = 3;\n");
      await other.ledger.commit("T-1: Add three", ["src/three.js"]);
      await expect(other.ledger.push(made.url("acme/app"), { header: tokenHeader(TOKEN) })).rejects.toThrow();
      expect(hostRef(made, "acme/app", "refs/heads/ensemble/run-9")).toBe(first);
    } finally {
      await made.close();
    }
  });

  it("can be asked whether a push would be let in, and asking sends nothing", async () => {
    const { made, upstream } = await host();
    try {
      expect(await GitLedger.wouldTake(made.url("acme/app"), { header: tokenHeader(TOKEN) })).toEqual({ ok: true });
      // git asked for the list a push begins with, with the token, and sent no work after it.
      expect(made.seen.some((request) => request.path.includes("service=git-receive-pack") && request.authorization !== undefined)).toBe(true);
      expect(made.seen.some((request) => request.method === "POST")).toBe(false);
      expect(hostBranches(made, "acme/app")).toEqual(["main"]);
      expect(hostRef(made, "acme/app", "refs/heads/main")).toBe(upstream);

      const without = await GitLedger.wouldTake(made.url("acme/app"));
      expect(without.ok).toBe(false);
      const wrong = await GitLedger.wouldTake(made.url("acme/app"), { header: tokenHeader("github_pat_some_other_token_000000") });
      expect(wrong).toMatchObject({ ok: false, said: expect.stringMatching(/403/) });
      const nowhere = await GitLedger.wouldTake(made.url("acme/none"), { header: tokenHeader(TOKEN) });
      expect(nowhere.ok).toBe(false);
      // What git said never has the token in it.
      for (const answer of [without, wrong, nowhere]) expect(JSON.stringify(answer)).not.toContain(TOKEN);
    } finally {
      await made.close();
    }
  });
});

describe.skipIf(!hasGit)("a run that keeps a ledger", () => {
  const request = { title: "Add discount codes", body: "total should accept a discount code. SAVE10 takes 10% off." };
  const config = { developers: 2, testCommand: "node --test", models: { fast: "f", strong: "s" } };

  it("records each task that lands, and the tests, as a commit of its own", async () => {
    const workspace = await shop();
    const ledger = await open(workspace, await beside(), "ensemble/shop");
    const base = await ledger.head();
    const result = await runTeam({ request, workspace, provider: new ScriptedProvider(shopScript()), config, approve: approveAll, ledger });
    expect(result.status).toBe("succeeded");

    const made = of(result.events, "commit.made");
    expect(made.map((event) => [event.message, event.taskId, event.branch])).toEqual([
      ["T-1: Discount module", "T-1", "ensemble/shop"],
      ["T-2: Use it in total", "T-2", "ensemble/shop"],
      ["Tests for Discount codes", undefined, "ensemble/shop"],
    ]);
    expect(projectRun(result.events)).toMatchObject({ branch: "ensemble/shop", commits: [{ message: "T-1: Discount module", taskId: "T-1" }, { message: "T-2: Use it in total", taskId: "T-2" }, { message: "Tests for Discount codes" }] });
    // What the log says was committed is what the branch holds, in that order, each with its own files.
    expect((await ledger.commits(base)).map((commit) => commit.sha)).toEqual(made.map((event) => event.sha));
    const files = async (sha: string): Promise<string> => (await ledger.git(["show", "--name-status", "--format=", sha])).trim();
    expect(await files(made[0]?.sha ?? "")).toBe("A\tsrc/discount.js");
    expect(await files(made[1]?.sha ?? "")).toBe("M\tsrc/cart.js");
    expect(await files(made[2]?.sha ?? "")).toBe("A\ttest/discount.test.js");
    // The developer's own summary is the body of its commit.
    expect((await ledger.git(["log", "-1", "--format=%b", made[0]?.sha ?? ""])).trim()).toBe("Add applyDiscount");
    // The record matches the workspace: nothing the run wrote is left out of it.
    expect((await ledger.git(["status", "--porcelain", "--", "src", "test"])).trim()).toBe("");
  });

  it("does not record again what a continued run lands again", async () => {
    const workspace = await shop();
    const before = new Map<string, string>();
    for (const file of await workspace.list()) before.set(file, (await workspace.read(file)) ?? "");
    const gitDir = await beside();
    const ledger = await open(workspace, gitDir, "ensemble/shop");
    const base = await ledger.head();
    const store = new MemoryEventStore();
    // Out of calls after the developers: both tasks have landed, the tests are still to be written.
    const first = await runTeam({ request, workspace, provider: new ScriptedProvider(shopScript()), config: { ...config, budget: { maxModelCalls: 8 } }, approve: approveAll, ledger, store });
    expect(first.status).not.toBe("succeeded");
    expect(of(first.events, "commit.made").map((event) => event.taskId)).toEqual(["T-1", "T-2"]);

    const again = await open(workspace, gitDir, "ensemble/shop");
    const second = await runTeam({
      request,
      workspace,
      provider: new ScriptedProvider(shopScript()).resumeAfter(first.events),
      config,
      approve: approveAll,
      ledger: again,
      store,
      resume: { events: first.events, before, by: "you" },
    });
    expect(second.status).toBe("succeeded");
    expect(of(second.events, "commit.made").map((event) => event.message)).toEqual(["T-1: Discount module", "T-2: Use it in total", "Tests for Discount codes"]);
    expect((await again.commits(base)).map((commit) => commit.message)).toEqual(["T-1: Discount module", "T-2: Use it in total", "Tests for Discount codes"]);
  });

  it("goes on without commits when the ledger fails, and loses nothing else", async () => {
    const workspace = await shop();
    const broken = { branch: "ensemble/shop", commit: async (): Promise<string | undefined> => Promise.reject(new Error("the disk is gone")) };
    const result = await runTeam({ request, workspace, provider: new ScriptedProvider(shopScript()), config, approve: approveAll, ledger: broken });
    expect(result.status).toBe("succeeded");
    expect(of(result.events, "commit.made")).toEqual([]);
    expect(await workspace.read("src/cart.js")).toBe(CART_WITH_DISCOUNT);
  });

  it("records what an interruption left out, once the run is over", async () => {
    const workspace = await shop();
    const real = await open(workspace, await beside(), "ensemble/shop");
    const base = await real.head();
    // The first commit is lost, as when the app stops between a landing and its record.
    let calls = 0;
    const flaky = { branch: real.branch, commit: (message: string, written: readonly string[], removed?: readonly string[]) => ((calls += 1) === 1 ? Promise.reject(new Error("cut off")) : real.commit(message, written, removed)) };
    const result = await runTeam({ request, workspace, provider: new ScriptedProvider(shopScript() as Record<string, ScriptedReply[]>), config, approve: approveAll, ledger: flaky });
    expect(result.status).toBe("succeeded");
    expect(of(result.events, "commit.made").map((event) => event.message)).toEqual(["T-2: Use it in total", "Tests for Discount codes", "Work the record had missed"]);
    expect((await real.git(["status", "--porcelain", "--", "src", "test"])).trim()).toBe("");
    expect((await real.commits(base)).at(-1)?.message).toBe("Work the record had missed");
  });
});
