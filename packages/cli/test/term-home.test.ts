import { execFile, execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ScriptedProvider, demoScript, detectSandbox } from "@ensemble/core";
import { RunManager, startUiServer, type RunSummary } from "@ensemble/server";
import { Client, Terminal, type Io } from "../src/term.js";

/** The terminal app as it is handed out: built, in one file. */
const TERM = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist", "term.js");
const OWNER = { GIT_AUTHOR_NAME: "Owner", GIT_AUTHOR_EMAIL: "owner@example.com", GIT_COMMITTER_NAME: "Owner", GIT_COMMITTER_EMAIL: "owner@example.com", GIT_CONFIG_GLOBAL: "/dev/null" };
const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...OWNER } }).trim();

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

/** What stands in for the screen and the keyboard: everything written is kept, and questions are answered from a list. */
function desk(answers: string[] = [], more: Partial<Io> = {}) {
  const written: string[] = [];
  const asked: string[] = [];
  const io: Io = {
    write: (text) => void written.push(text),
    ask: async (question) => {
      asked.push(question);
      return answers.shift() ?? "";
    },
    secret: async () => "",
    columns: () => 400,
    styled: false,
    interactive: true,
    ...more,
  };
  return { io, asked, take: (): string => written.splice(0).join("") };
}

interface Made {
  root: string;
  run: string;
  sample: string;
}

function managerOf(root: string, sandbox: Awaited<ReturnType<typeof detectSandbox>>): RunManager {
  return new RunManager({
    dataDir: path.join(root, "data"),
    samples: { notes: path.join(root, "notes") },
    sandbox,
    provider: () => new ScriptedProvider(demoScript(), { chunkChars: 400, delayMs: 0 }),
    defaultModel: "app-model",
    dailyTokens: () => 0,
    demoPace: { chunkChars: 400, delayMs: 0 },
  });
}

/** Two finished runs, one on a copy of a folder and one on a sample, seen through once. Every test has a copy of its own. */
let made: Made;
beforeAll(async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ensemble-term-home-made-"));
  const folder = path.join(root, "notes");
  await mkdir(folder, { recursive: true });
  await mkdir(path.join(root, "data"), { recursive: true });
  await writeFile(path.join(folder, "README.md"), "# Notes\n");
  git(folder, "init", "-q", "-b", "main");
  git(folder, "add", "-A");
  git(folder, "commit", "-q", "-m", "Begin");
  const manager = managerOf(root, await detectSandbox({ mode: "off" }));
  const through = async (request: Parameters<RunManager["start"]>[0]): Promise<string> => {
    const { id } = await manager.start({ title: "Add text helpers", body: "slugify and truncate", testCommand: "node --test", ...request });
    await until(async () => {
      const now = await manager.summary(id);
      if (now.status === "awaiting_approval") {
        try {
          manager.approve(id, { approved: true });
        } catch {
          // Answered already, between the look and the press.
        }
      }
      return !now.live;
    }, "the run to end");
    return id;
  };
  const [run, sample] = await Promise.all([through({ source: "folder", folder }), through({ source: "sample", sample: "notes" })]);
  made = { root, run, sample };
}, 60_000);

async function boot() {
  const root = await mkdtemp(path.join(tmpdir(), "ensemble-term-home-test-"));
  await cp(made.root, root, { recursive: true });
  for (const id of [made.run, made.sample]) {
    const kept = path.join(root, "data", "runs", id, "meta.json");
    await writeFile(kept, (await readFile(kept, "utf8")).replaceAll(made.root, root));
  }
  const webRoot = path.join(root, "web");
  await mkdir(webRoot, { recursive: true });
  await writeFile(path.join(webRoot, "index.html"), '<meta name="ensemble-token" content="__ENSEMBLE_TOKEN__"><div id="root"></div>');
  const manager = managerOf(root, await detectSandbox({ mode: "off" }));
  const server = await startUiServer({ requireSignIn: false, manager, webRoot });
  closing.push(() => server.close());
  const here = path.join(root, "here");
  await mkdir(here);
  return { url: server.url, root, here, folder: path.join(root, "notes"), manager, branch: `ensemble/${made.run}` };
}

describe("taking a run's work home from the terminal", () => {
  it("puts it on a branch in the folder on a yes, and on nothing else", async () => {
    const app = await boot();
    const { commits } = await app.manager.summary(made.run);
    const at = git(app.folder, "rev-parse", "--short=7", "HEAD");
    const me = desk(["no", "yes"]);
    const terminal = new Terminal(new Client(app.url), me.io);

    // How it can be taken is said where the run is shown.
    await terminal.command("run", [made.run]);
    expect(me.take().replace(/\s+/g, " ")).toContain(`/branch puts its work on a new branch in ${app.folder}. /patch saves it as a file on this computer.`);

    await terminal.command("branch", [made.run]);
    expect(me.asked).toEqual([
      `Put the ${commits} commits of "Add text helpers" on a new branch, ${app.branch}, in ${app.folder}? It starts at ${at}, "Begin", the commit the folder stood at when the run began. Your files there, and the branch you have checked out, stay as they are. [y/N] `,
    ]);
    expect(me.take()).toBe("No branch was added.\n");
    expect(git(app.folder, "branch", "--format=%(refname:short)")).toBe("main");

    // Where nobody is there to answer, nothing is done, and the script that asked is told so.
    await expect(new Terminal(new Client(app.url), desk([], { interactive: false }).io).command("branch", [made.run])).rejects.toThrow("Nobody is here to say yes, so it was not done.");
    expect(git(app.folder, "branch", "--format=%(refname:short)")).toBe("main");

    await terminal.command("branch", [made.run]);
    // Each command is on a line of its own, whole, however narrow the screen.
    const how = `In that folder:\n  git switch ${app.branch}     tries it\n  git merge ${app.branch}      takes it\n  git branch -D ${app.branch}  drops it\n`;
    const added = me.take();
    expect(added.replace(/\s+/g, " ")).toContain(`The branch ${app.branch} is in ${app.folder}. In that folder: `);
    expect(added.endsWith(how)).toBe(true);
    expect(git(app.folder, "branch", "--format=%(refname:short)").split("\n")).toEqual([app.branch, "main"]);
    expect(git(app.folder, "rev-list", "--count", `main..${app.branch}`)).toBe(String(commits));
    expect(git(app.folder, "status", "--porcelain")).toBe("");
    expect(git(app.folder, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");

    // Asked for again, it says where it is and asks nothing. The run says so too.
    await terminal.command("branch", [made.run]);
    const again = me.take();
    expect(again.replace(/\s+/g, " ")).toContain(`The branch ${app.branch} is in ${app.folder} already. In that folder: `);
    expect(again.endsWith(how)).toBe(true);
    expect(me.asked).toHaveLength(2);
    await terminal.command("run", [made.run]);
    const shown = me.take().replace(/\s+/g, " ");
    expect(shown).toContain(`Its work was put on the branch ${app.branch} in ${app.folder}.`);
    expect(shown).toContain("/patch saves its work as a file on this computer.");
    expect(shown).toContain(`The run's work was put on the branch ${app.branch} in your folder`);
  });

  it("says why it cannot, in the app's words, as an error a script can tell", async () => {
    const app = await boot();
    const terminal = new Terminal(new Client(app.url), desk().io);
    await expect(terminal.command("branch", [made.sample])).rejects.toThrow('"Add text helpers" did not work on a copy of a folder, so there is no folder to put its work in. /patch saves it as a file.');
    git(app.folder, "branch", "ensemble");
    await expect(terminal.command("branch", [made.run])).rejects.toThrow(`No branch for "Add text helpers": ${app.folder} has a branch named ensemble, and git cannot keep one named ${app.branch} beside it. Rename yours, and look again. /patch saves its work as a file.`);
    // A log read in from elsewhere has no work in it for this app to give.
    const read: RunSummary = await app.manager.import(await readFile(path.join(app.root, "data", "runs", made.run, "events.jsonl"), "utf8"), "from elsewhere");
    await expect(terminal.command("patch", [read.id])).rejects.toThrow('No patch for "Add text helpers": it recorded no work the app has to give.');
    const me = desk();
    await new Terminal(new Client(app.url), me.io).command("run", [read.id]);
    expect(me.take()).not.toContain("/patch");
  });

  it("saves it as a patch where it is told, over nothing that is there", async () => {
    const app = await boot();
    const me = desk();
    const terminal = new Terminal(new Client(app.url), me.io);
    const file = path.join(app.here, "the work.patch");
    await terminal.command("patch", [made.run, path.join(app.here, "the"), "work.patch"]);
    const saved = me.take();
    expect(saved.replace(/\s+/g, " ")).toContain(`Saved as ${file} It makes the run's changes in any copy of the project. In the project's folder: `);
    expect(saved.endsWith(`\n  git apply '${file}'\n`)).toBe(true);
    const bytes = await readFile(file);
    expect(bytes.equals((await app.manager.patch(made.run)).bytes)).toBe(true);
    // The command it printed is one that works, typed as it is where the project is.
    execFileSync("sh", ["-c", `git apply '${file}'`], { cwd: app.folder });
    expect(git(app.folder, "status", "--porcelain").split("\n").length).toBeGreaterThan(1);

    await writeFile(file, "mine\n");
    await expect(terminal.command("patch", [made.run, file])).rejects.toThrow(`${file} is there already. Give another name: /patch ${made.run} <file>`);
    expect(await readFile(file, "utf8")).toBe("mine\n");
    await expect(terminal.command("patch", [made.run, path.join(app.here, "nowhere", "a.patch")])).rejects.toThrow("It could not be saved as ");
  });

  it("saves it in the folder it was asked in, under a name of the terminal's own", async () => {
    const app = await boot();
    const said = await new Promise<string>((resolve, reject) => {
      execFile(process.execPath, [TERM, "--server", app.url, "--json", "patch", made.run], { cwd: app.here, env: { ...process.env, XDG_CONFIG_HOME: path.join(app.root, "config"), NO_COLOR: "1" } }, (error, stdout, stderr) =>
        error === null ? resolve(stdout) : reject(new Error(`${stdout}\n${stderr}`)),
      );
    });
    const name = `ensemble-${made.run}.patch`;
    expect(JSON.parse(said)).toEqual({ file: path.join(app.here, name), bytes: (await app.manager.patch(made.run)).bytes.length });
    expect(await readdir(app.here)).toEqual([name]);
  });
});
