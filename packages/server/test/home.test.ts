import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ScriptedProvider, demoScript, detectSandbox, type RunEvent } from "@ensemble/core";
import { RunManager, startUiServer, type RunSummary, type Taking } from "../src/index.js";

const closing: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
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
const OWNER = { GIT_AUTHOR_NAME: "Owner", GIT_AUTHOR_EMAIL: "owner@example.com", GIT_COMMITTER_NAME: "Owner", GIT_COMMITTER_EMAIL: "owner@example.com", GIT_CONFIG_GLOBAL: "/dev/null" };
const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...OWNER } }).trim();
const NOTES = { "README.md": "# Notes\nA small project.\n", "src/notes.js": "export const count = (notes) => notes.length;\n" };

/** A finished run and the folder it worked on a copy of. */
interface Made {
  root: string;
  id: string;
}

/**
 * The app beside a folder of the owner's that is kept in git, with a team that always does the demo's job. With
 * `made`, a copy of one that has a finished run already, moved to where this one's folder is.
 */
async function boot(made?: Made) {
  const root = await mkdtemp(path.join(tmpdir(), "ensemble-home-server-"));
  const dataDir = path.join(root, "data");
  const folder = path.join(root, "notes");
  if (made === undefined) {
    await mkdir(path.join(folder, "src"), { recursive: true });
    await mkdir(dataDir, { recursive: true });
    for (const [name, content] of Object.entries(NOTES)) await writeFile(path.join(folder, name), content);
    git(folder, "init", "-q", "-b", "main");
    git(folder, "add", "-A");
    git(folder, "commit", "-q", "-m", "Begin");
  } else {
    await cp(made.root, root, { recursive: true });
    const kept = path.join(dataDir, "runs", made.id, "meta.json");
    await writeFile(kept, (await readFile(kept, "utf8")).replaceAll(made.root, root));
  }
  const manager = new RunManager({
    dataDir,
    samples: { notes: folder },
    sandbox: await detectSandbox({ mode: "off" }),
    provider: () => new ScriptedProvider(demoScript(), { chunkChars: 400, delayMs: 0 }),
    defaultModel: "app-model",
    dailyTokens: () => 0,
    demoPace: { chunkChars: 400, delayMs: 0 },
  });
  const server = await startUiServer({ requireSignIn: false, manager });
  closing.push(async () => {
    for (const run of await manager.list()) if (run.live) manager.stop(run.id);
    await until(async () => (await manager.list()).every((run) => !run.live), "the runs to stop");
    await server.close();
  });
  const get = (route: string): Promise<Response> => fetch(`${server.url}${route}`);
  const post = (route: string, token = server.token): Promise<Response> =>
    fetch(`${server.url}${route}`, { method: "POST", headers: { "content-type": "application/json", "x-ensemble-token": token }, body: "{}" });
  const taking = async (id: string): Promise<Taking> => (await (await get(`/api/runs/${id}/home`)).json()) as Taking;
  const start = (request: Partial<Parameters<RunManager["start"]>[0]> = {}): Promise<RunSummary> =>
    manager.start({ source: "folder", folder, title: "Add text helpers", body: "slugify and truncate", testCommand: "node --test", ...request });
  /** See a run to its end, saying `approved` to its plan. */
  const settle = (id: string, approved = true): Promise<RunSummary> =>
    until(async () => {
      const run = await manager.summary(id);
      if (run.status === "awaiting_approval") {
        try {
          manager.approve(id, approved ? { approved } : { approved, note: "Not this." });
        } catch {
          // Answered already, between the look and the press.
        }
      }
      return run.live ? undefined : manager.summary(id);
    }, "the run to end");
  const added = async (id: string): Promise<RunEvent[]> => (await manager.events(id)).filter((event) => event.type === "branch.added");
  return { root, dataDir, folder, manager, server, get, post, taking, start, settle, added };
}
const error = async (response: Response): Promise<string> => ((await response.json()) as { error: string }).error;

/** One run, seen through once. Every test that begins with a finished run has a copy of its own to do things to. */
let made: Made;
beforeAll(async () => {
  const app = await boot();
  made = { root: app.root, id: (await app.settle((await app.start()).id)).id };
}, 60_000);

describe("taking a finished run's work home", () => {
  it("puts it on a branch in the folder on a press, writes that into the run's log, and changes nothing else there", async () => {
    const app = await boot();
    const at = git(app.folder, "rev-parse", "HEAD");
    const { id } = await app.start();
    // The owner goes on working while the team does.
    await writeFile(path.join(app.folder, "README.md"), "# Notes\nChanged by hand.\n");
    git(app.folder, "commit", "-q", "-a", "-m", "Go on");
    await writeFile(path.join(app.folder, "todo.txt"), "not committed\n");
    const run = await app.settle(id);
    const { commits } = run;
    expect(run).toMatchObject({ status: "succeeded", folder: app.folder });
    expect(commits).toBeGreaterThan(1);
    expect(run.home).toBeUndefined();

    const branch = `ensemble/${id}`;
    const before = { refs: git(app.folder, "show-ref"), status: git(app.folder, "status", "--porcelain") };
    const says = `It starts at ${at.slice(0, 7)}, "Begin", the commit the folder stood at when the run began.`;
    const can = { folder: app.folder, can: true, branch, base: { sha: at, title: "Begin" }, commits, moved: false, uncommitted: [], says };
    expect(await app.taking(id)).toEqual({ home: can, patch: { name: `ensemble-${id}.patch`, command: `git apply ensemble-${id}.patch` } });
    expect({ refs: git(app.folder, "show-ref"), status: git(app.folder, "status", "--porcelain") }).toEqual(before);
    expect(await app.added(id)).toEqual([]);

    const response = await app.post(`/api/runs/${id}/home`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id, status: "succeeded", home: { branch, base: at, commits } });
    expect(await app.added(id)).toMatchObject([{ type: "branch.added", branch, base: at, commits, by: "you" }]);
    // The folder's path is the owner's own business, and a log can be passed on.
    expect(JSON.stringify(await app.added(id))).not.toContain(app.root);

    expect(git(app.folder, "status", "--porcelain")).toBe(before.status);
    expect(git(app.folder, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(git(app.folder, "show-ref").split("\n").filter((ref) => !ref.includes(branch)).join("\n")).toBe(before.refs);
    const messages = (await app.manager.events(id)).flatMap((event) => (event.type === "commit.made" ? [event.message] : []));
    expect(git(app.folder, "log", "--reverse", "--format=%s", `main..${branch}`).split("\n")).toEqual(messages);
    // What is on the branch is what the team left in its copy.
    const changed = git(app.folder, "diff", "--name-only", at, branch).split("\n");
    expect(changed.length).toBeGreaterThan(1);
    for (const file of changed) expect(execFileSync("git", ["show", `${branch}:${file}`], { cwd: app.folder, encoding: "utf8" })).toBe(await readFile(path.join(app.dataDir, "runs", id, "workspace", file), "utf8"));

    // Pressed again, it is there, and nothing more is done or written down.
    expect((await app.taking(id)).home).toEqual({ folder: app.folder, can: false, there: true, branch });
    expect((await app.post(`/api/runs/${id}/home`)).status).toBe(200);
    expect(await app.added(id)).toHaveLength(1);
    // Taken away again by the owner, it can be put back.
    git(app.folder, "branch", "-q", "-D", branch);
    expect((await app.taking(id)).home).toEqual(can);
  });

  it("adds one branch for two presses at once", async () => {
    const app = await boot(made);
    const { id } = made;
    const [one, two] = await Promise.all([app.post(`/api/runs/${id}/home`), app.post(`/api/runs/${id}/home`)]);
    expect([one.status, two.status].sort()).toEqual([200, 409]);
    expect(await error(one.status === 409 ? one : two)).toBe("This run's work is being put on a branch already.");
    expect(await app.added(id)).toHaveLength(1);
  });

  it("needs the page's own token to write, and asks for nothing to look", async () => {
    const app = await boot(made);
    const { id } = made;
    expect((await app.post(`/api/runs/${id}/home`, "0".repeat(64))).status).toBe(403);
    expect(git(app.folder, "branch", "--list", "ensemble/*")).toBe("");
    expect((await app.get(`/api/runs/${id}/home`)).status).toBe(200);
    expect((await app.get("/api/runs/20260101000000-abcdef/home")).status).toBe(404);
    expect((await app.get("/api/runs/20260101000000-abcdef/patch")).status).toBe(404);
  });

  it("gives the work as a patch that makes the run's changes in any copy of the project", async () => {
    const app = await boot(made);
    const { id } = made;
    const response = await app.get(`/api/runs/${id}/patch`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toBe(`attachment; filename="ensemble-${id}.patch"`);
    expect(response.headers.get("content-type")).toBe("text/x-patch");
    expect(response.headers.get("cache-control")).toBe("no-store");

    const copy = path.join(app.root, "copy");
    await mkdir(path.join(copy, "src"), { recursive: true });
    for (const [name, content] of Object.entries(NOTES)) await writeFile(path.join(copy, name), content);
    await writeFile(path.join(copy, `ensemble-${id}.patch`), Buffer.from(await response.arrayBuffer()));
    execFileSync("sh", ["-c", (await app.taking(id)).patch?.command ?? "false"], { cwd: copy });
    const files = (events: RunEvent[]): string[] => [...new Set(events.flatMap((event) => (event.type === "files.written" ? event.paths : [])))];
    for (const file of files(await app.manager.events(id))) expect(await readFile(path.join(copy, file), "utf8")).toBe(await readFile(path.join(app.dataDir, "runs", id, "workspace", file), "utf8"));
    // The folder itself was not touched to make it.
    expect(git(app.folder, "status", "--porcelain")).toBe("");
  });

  it("does nothing to the folder for a run that is going, or that ended short, and says why", async () => {
    const app = await boot();
    const { id } = await app.start();
    await until(async () => (await app.manager.summary(id)).status === "awaiting_approval", "the plan");
    expect(await app.taking(id)).toEqual({ home: { folder: app.folder, can: false, there: false, why: "This run is still going. Its work can be taken once it has finished." } });
    for (const response of [await app.post(`/api/runs/${id}/home`), await app.get(`/api/runs/${id}/patch`)]) {
      expect(response.status).toBe(409);
      expect(await error(response)).toContain("still going");
    }
    await app.settle(id, false);
    expect(await app.taking(id)).toEqual({ home: { folder: app.folder, can: false, there: false, why: "This run recorded no commits, so there is no work of it to take." } });
    expect((await app.post(`/api/runs/${id}/home`)).status).toBe(409);
    expect(git(app.folder, "branch", "--list", "ensemble/*")).toBe("");
  });

  it("keeps what had landed in a run that ended short to a patch, and out of the folder", async () => {
    const app = await boot(made);
    const { id } = made;
    // The same run, as its log would stand had its last check not passed.
    const log = path.join(app.dataDir, "runs", id, "events.jsonl");
    await writeFile(log, (await readFile(log, "utf8")).replace('"status":"succeeded"', '"status":"failed"'));
    expect((await app.manager.summary(id)).status).toBe("failed");
    const why = "Work is put in your folder from a run that finished with every check passed, and this one did not.";
    expect(await app.taking(id)).toEqual({ home: { folder: app.folder, can: false, there: false, why }, patch: { name: `ensemble-${id}.patch`, command: `git apply ensemble-${id}.patch` } });
    const refused = await app.post(`/api/runs/${id}/home`);
    expect(refused.status).toBe(409);
    expect(await error(refused)).toBe(why);
    expect(git(app.folder, "branch", "--list", "ensemble/*")).toBe("");
    expect(await (await app.get(`/api/runs/${id}/patch`)).text()).toMatch(/^diff --git /);
  });

  it("says why there is nowhere to put a branch, and leaves the patch", async () => {
    const app = await boot(made);
    const { id } = made;
    await rm(path.join(app.folder, ".git"), { recursive: true });
    expect(await app.taking(id)).toMatchObject({ home: { can: false, there: false, why: `${app.folder} is not kept in git, so there is no branch to put the work on.` }, patch: { name: `ensemble-${id}.patch` } });
    expect(await error(await app.post(`/api/runs/${id}/home`))).toContain("is not kept in git");
    expect((await readdir(app.folder)).sort()).toEqual(["README.md", "src"]);
    expect(await app.added(id)).toEqual([]);
    await rename(app.folder, `${app.folder}-moved`);
    expect((await app.taking(id)).home).toMatchObject({ can: false, why: `${app.folder} is not there any more.` });
  });

  it("has only a patch for a run that worked on something else, and nothing for a log from elsewhere", async () => {
    const app = await boot(made);
    const sample = await app.settle((await app.start({ source: "sample", sample: "notes" })).id);
    expect(sample.folder).toBeUndefined();
    expect(await app.taking(sample.id)).toEqual({ patch: { name: `ensemble-${sample.id}.patch`, command: `git apply ensemble-${sample.id}.patch` } });
    expect(await error(await app.post(`/api/runs/${sample.id}/home`))).toContain("did not work on a copy of a folder");

    // A log is only words: one that names a folder, in a label or anywhere else, gets nothing written there.
    const log = await readFile(path.join(app.dataDir, "runs", made.id, "events.jsonl"), "utf8");
    const read = await app.manager.import(log, `copy of ${app.folder}`);
    expect(read).toMatchObject({ status: "succeeded", commits: sample.commits });
    expect(read.folder).toBeUndefined();
    expect(await app.taking(read.id)).toEqual({});
    expect((await app.post(`/api/runs/${read.id}/home`)).status).toBe(409);
    expect((await app.get(`/api/runs/${read.id}/patch`)).status).toBe(409);
    expect(git(app.folder, "branch", "--list", "ensemble/*")).toBe("");
  });

  it("puts the work of a run kept before the app wrote down where its folder stood on the latest commit", async () => {
    const app = await boot(made);
    const { id } = made;
    const file = path.join(app.dataDir, "runs", id, "meta.json");
    const { stood, ...older } = JSON.parse(await readFile(file, "utf8")) as { stood?: string };
    expect(stood).toBe(git(app.folder, "rev-parse", "HEAD"));
    await writeFile(file, JSON.stringify(older));
    await writeFile(path.join(app.folder, "later.txt"), "later\n");
    git(app.folder, "add", "-A");
    git(app.folder, "commit", "-q", "-m", "Later");
    expect((await app.taking(id)).home).toMatchObject({ can: true, base: { title: "Later" }, moved: true });
    expect((await app.post(`/api/runs/${id}/home`)).status).toBe(200);
    const { commits } = await app.manager.summary(id);
    expect(git(app.folder, "rev-parse", `ensemble/${id}~${commits}`)).toBe(git(app.folder, "rev-parse", "main"));
  });
});
