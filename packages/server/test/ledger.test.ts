import { execFileSync } from "node:child_process";
import { access, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ScriptedProvider, demoScript, detectSandbox, type RunEvent } from "@ensemble/core";
import { RunManager } from "../src/index.js";

const closing: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  await Promise.all(closing.splice(0).map((close) => close()));
});

async function until<T>(read: () => Promise<T | undefined | false> | T | undefined | false, what: string, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await read();
    if (found !== undefined && found !== false) return found;
    if (Date.now() > end) throw new Error(`waited too long for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}
const there = (target: string): Promise<boolean> =>
  access(target).then(
    () => true,
    () => false,
  );
const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } });

async function boot(cloneUrl?: (repo: string) => string) {
  const root = await mkdtemp(path.join(tmpdir(), "ensemble-ledger-test-"));
  const dataDir = path.join(root, "data");
  const notes = path.join(root, "notes");
  await mkdir(path.join(notes, "src"), { recursive: true });
  await mkdir(dataDir, { recursive: true });
  await writeFile(path.join(notes, "README.md"), "# Notes\nA small project.\n");
  await writeFile(path.join(notes, "src", "notes.js"), "export const count = (notes) => notes.length;\n");
  const manager = new RunManager({
    dataDir,
    samples: { notes },
    sandbox: await detectSandbox({ mode: "off" }),
    provider: () => new ScriptedProvider(demoScript(), { chunkChars: 400, delayMs: 0 }),
    defaultModel: "app-model",
    dailyTokens: () => 0,
    demoPace: { chunkChars: 400, delayMs: 0 },
    ...(cloneUrl === undefined ? {} : { cloneUrl }),
  });
  closing.push(async () => {
    for (const run of await manager.list()) if (run.live) manager.stop(run.id);
    await until(async () => (await manager.list()).every((run) => !run.live), "the runs to stop");
  });
  /** Start a run, approve its plan when it asks, and give back its log once it is over. */
  const through = async (request: Parameters<RunManager["start"]>[0]): Promise<{ id: string; events: RunEvent[]; dir: string }> => {
    const { id } = await manager.start(request);
    await until(async () => {
      const run = await manager.summary(id);
      if (run.status === "awaiting_approval") {
        try {
          manager.approve(id, { approved: true });
        } catch {
          // Answered already, between the look and the press.
        }
      }
      return !run.live;
    }, "the run to end");
    return { id, events: await manager.events(id), dir: path.join(dataDir, "runs", id) };
  };
  return { manager, through };
}

describe("the ledger the app keeps for a run", () => {
  it("is beside the workspace, starts from the project as it was copied, and holds a commit for each piece of work", async () => {
    const app = await boot();
    const { id, events, dir } = await app.through({ source: "sample", sample: "notes", title: "Add text helpers", body: "slugify and truncate", testCommand: "node --test" });
    expect(events.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    expect(await there(path.join(dir, "ledger.git", "HEAD"))).toBe(true);
    expect(await there(path.join(dir, "workspace", ".git"))).toBe(false);

    const made = events.filter((event): event is Extract<RunEvent, { type: "commit.made" }> => event.type === "commit.made");
    expect(made.length).toBeGreaterThanOrEqual(2);
    expect(new Set(made.map((event) => event.branch))).toEqual(new Set([`ensemble/${id}`]));
    const log = git(dir, "--git-dir=ledger.git", "log", "--reverse", "--format=%s", `ensemble/${id}`).trim().split("\n");
    expect(log[0]).toBe("The project as the run found it");
    expect(log.slice(1)).toEqual(made.map((event) => event.message));
    // What it started from is the project, and nothing of the app's own.
    expect(git(dir, "--git-dir=ledger.git", "ls-tree", "-r", "--name-only", `ensemble/${id}~${made.length}`).trim().split("\n")).toEqual(["README.md", "src/notes.js"]);
  });

  it("keeps the history of a repository it fetched, so the run's commits stand on the project's own", async () => {
    // A repository on this machine stands in for GitHub.
    const origin = await mkdtemp(path.join(tmpdir(), "ensemble-origin-"));
    await writeFile(path.join(origin, "README.md"), "# App\n");
    git(origin, "init", "-q");
    git(origin, "add", ".");
    git(origin, "commit", "-q", "-m", "first");
    const upstream = git(origin, "rev-parse", "HEAD").trim();

    const app = await boot(() => origin);
    const { id, events, dir } = await app.through({ source: "github", repo: "acme/app", title: "Add text helpers", body: "slugify and truncate", testCommand: "node --test" });
    expect(events.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    // The workspace is still a plain copy with nothing in it that could push anywhere.
    expect(await there(path.join(dir, "workspace", ".git"))).toBe(false);
    const made = events.filter((event) => event.type === "commit.made");
    expect(made.length).toBeGreaterThanOrEqual(2);
    // No commit of the app's own underneath: the first of the run's commits has the project's as its parent.
    expect(git(dir, "--git-dir=ledger.git", "rev-parse", `ensemble/${id}~${made.length}`).trim()).toBe(upstream);
    expect(git(dir, "--git-dir=ledger.git", "log", "-1", "--format=%s", upstream).trim()).toBe("first");
  });
});
