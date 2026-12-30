/**
 * The directory a run works in. Every write goes through here so that no
 * path produced by a model can escape the workspace, and every command runs
 * with a stripped environment, inside the sandbox when the machine has one
 * (see sandbox.ts), so secrets in the host process never reach model-written
 * code.
 */
import { execFile, spawn } from "node:child_process";
import { constants } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, statfs, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { isSafeRelativePath, type FileWrite } from "./artifacts.js";
import { isIgnoredBy } from "./project.js";
import { defaultSandbox, toolchainEnv, type Sandbox } from "./sandbox.js";
import { TestCounter, type TestCount } from "./test-count.js";

export interface CommandResult {
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  outputTail: string;
  /** How many tests ran, where a test runner said so in what the command printed. */
  tests?: TestCount;
  /** How the command was kept apart from the machine. "none" means it ran directly. */
  sandbox: "bubblewrap" | "seatbelt" | "none";
  /** Set when the harness ended the command itself, or never started it, to keep the disk from filling. */
  stoppedFor?: "disk";
}

/** A command is not started, and a running one is ended, when the disk it writes to has less than this free. */
export const DISK_FLOOR_BYTES = 1_000_000_000;

/**
 * Copy what is called so in `from` to the folder `to` with the system's own program, which takes a tenth of the time that
 * Node does: each trial of a change needs a few copies of all that a project installed. Gives back whether that is done.
 * It is asked for by options that only the one of Linux knows. What it cannot do, such as a name that is no text or more
 * names than a command may have, is left to Node.
 */
const copied = (from: string, names: readonly string[], to: string): Promise<boolean> =>
  new Promise<boolean>((resolve) => {
    if (process.platform !== "linux" || names.length === 0) return resolve(false);
    // Whose the files are is not kept: a copy is of whoever made it, and what is somebody else's cannot be written to in the sandbox.
    execFile("cp", ["-dR", "--preserve=mode,timestamps", "--reflink=auto", "--", ...names, to], { cwd: from }, (error) => resolve(error === null));
  }).catch(() => false);

export interface WorkspaceOptions {
  /** How commands are isolated. Left out, the one this process found (ENSEMBLE_SANDBOX). */
  sandbox?: Sandbox;
  /** Free space below which commands are stopped. Changed in tests. */
  diskFloorBytes?: number;
  /** How often free space is looked at while a command runs. Changed in tests. */
  diskCheckMs?: number;
}

const gigabytes = (bytes: number): string => `${(bytes / 1_000_000_000).toFixed(1)} GB`;

/** What a workspace is told about the project it holds, once that has been read. */
export interface ProjectSetting {
  /**
   * Put in the environment of every command. `{root}` stands for the folder the command finds the project in,
   * and `{home}` for the empty home folder the command is given.
   */
  env?: Record<string, string>;
  /** Names that are no part of the project's source, written as a .gitignore writes its plain ones. */
  ignore?: readonly string[];
}

export interface RunCommandOptions {
  /** Let the command reach the network. Only for installing a project; tests never get it. */
  network?: boolean;
  /** Ends the command, and everything it started, when aborted. */
  signal?: AbortSignal;
  /** Variables for this command alone. */
  env?: Readonly<Record<string, string>>;
  /** A folder of the harness's for this command to have as its home, in place of the one that commands here share. */
  home?: string;
}

const OUTPUT_TAIL_BYTES = 16_000;
const SKIPPED_DIRS = new Set([".git", "node_modules", "dist", ".ensemble"]);
const BINARY_SNIFF_BYTES = 8_000;
/** The longest file that is read as text, unless whoever asks says otherwise. What a run keeps of a project, to start from when it is continued, is no longer either. */
export const TEXT_BYTES = 512_000;

/** True when a path runs through a directory the team never works in (dependencies, build output, VCS data). */
export function isIgnoredPath(relative: string): boolean {
  return relative.split("/").some((segment) => SKIPPED_DIRS.has(segment));
}

const SECRET_FILES = [
  /(^|\/)\.env(\.[^/]*)?$/,
  /\.(pem|key|p12|pfx|jks|keystore)$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)[^/]*$/,
  /(^|\/)\.(npmrc|netrc|pypirc)$/,
  /(^|\/)(credentials|secrets?)(\.[^/]*)?$/i,
];
const SECRET_FILE_EXAMPLES = /\.(example|sample|template)$/i;

/**
 * True for files that usually hold credentials. No agent is shown one or
 * allowed to write one: whatever a model reads can end up in its output.
 */
export function isSensitivePath(relative: string): boolean {
  return !SECRET_FILE_EXAMPLES.test(relative) && SECRET_FILES.some((pattern) => pattern.test(relative));
}

export type TextRead = { text: string } | { skipped: "missing" | "too_large" | "binary" };

export class Workspace {
  private home: string | undefined;
  private env: Record<string, string> = {};
  private ignored: readonly string[] = [];
  /** The folder this one is a copy of, when it is a copy. */
  private copyOf: string | undefined;
  private changed = 0;

  private constructor(
    readonly root: string,
    readonly sandbox: Sandbox,
    private readonly diskFloorBytes: number,
    private readonly diskCheckMs: number,
  ) {}

  /** Open a folder as a workspace. Without a sandbox of its own it uses the one this process found. */
  static async open(dir: string, options: WorkspaceOptions = {}): Promise<Workspace> {
    await mkdir(dir, { recursive: true });
    return new Workspace(await realpath(dir), options.sandbox ?? (await defaultSandbox()), options.diskFloorBytes ?? DISK_FLOOR_BYTES, options.diskCheckMs ?? 1000);
  }

  /**
   * Tell the workspace what the project in it is built with: where its tools keep what they fetch, and which
   * folders hold what was installed or built. A copy made of the workspace afterwards is told the same.
   */
  configure(setting: ProjectSetting): void {
    this.env = { ...setting.env };
    this.ignored = [...(setting.ignore ?? [])];
  }

  /** The names of what is no part of the project's source, as a .gitignore has them. A repository's own folder is none of them. */
  get leavesOut(): readonly string[] {
    return [...[...SKIPPED_DIRS].filter((name) => name !== ".git"), ...this.ignored];
  }

  /** True for a path that is no part of the project's source: dependencies, build output, and what the project itself leaves out. */
  ignores(relative: string): boolean {
    return isIgnoredPath(relative) || isIgnoredBy(this.ignored, relative);
  }

  /** True when commands here are shut in a sandbox. On a machine without one they run directly. */
  get isolated(): boolean {
    return this.sandbox.status.kind !== "none";
  }

  /**
   * A copy of this workspace in a folder of its own, with the same sandbox and the same limits: a desk to try
   * something at without touching the workspace. Everything is copied, what a project installed and built
   * included, so a command that runs here runs there. Links are kept as links. Where the disk can share the
   * data between the two, it does, and the copy costs almost nothing until something in it is changed.
   *
   * A build is only as good in the copy as it was here if the copy looks the same to the tools that made it.
   * So each file keeps the time it was last changed, which is how a build tells what it has to make again, and
   * where the sandbox can, a command in the copy finds it at this workspace's own path: what was compiled from
   * a file at that path is still good for it. Without those two, every copy of a compiled project builds
   * everything it depends on again.
   */
  async copyTo(dir: string): Promise<Workspace> {
    await mkdir(dir, { recursive: true });
    const dest = await realpath(dir);
    // The harness's own folder is not part of the project.
    const names = (await readdir(this.root)).filter((name) => name !== ".ensemble");
    if (!(await copied(this.root, names, dest))) {
      // It may have done a part.
      await rm(dest, { recursive: true, force: true });
      await cp(this.root, dest, {
        recursive: true,
        verbatimSymlinks: true,
        preserveTimestamps: true,
        mode: constants.COPYFILE_FICLONE,
        filter: (from) => path.relative(this.root, from).split(path.sep)[0] !== ".ensemble",
      });
    }
    const copy = new Workspace(dest, this.sandbox, this.diskFloorBytes, this.diskCheckMs);
    copy.configure({ env: this.env, ignore: this.ignored });
    copy.copyOf = this.copyOf ?? this.root;
    return copy;
  }

  /** Remove the scratch home this workspace gave its commands. The workspace's own folder is left alone. */
  async dispose(): Promise<void> {
    const home = this.home;
    this.home = undefined;
    if (home !== undefined) await rm(home, { recursive: true, force: true });
  }

  /** The least free space on the disks a command can write to: the workspace's and the scratch home's. */
  private async freeBytes(home: string): Promise<number> {
    const free = await Promise.all([this.root, home].map((dir) => statfs(dir).then((s) => s.bavail * s.bsize, () => Infinity)));
    return Math.min(...free);
  }

  private inside(absolute: string): boolean {
    return absolute === this.root || absolute.startsWith(this.root + path.sep);
  }

  private async resolve(relative: string, createParents: boolean): Promise<string> {
    if (!isSafeRelativePath(relative)) throw new Error(`unsafe path: ${relative}`);
    const absolute = path.join(this.root, ...relative.split("/"));
    const parent = path.dirname(absolute);
    if (createParents) await mkdir(parent, { recursive: true });
    // A symlinked directory could point outside the root even when the text of the path looks fine.
    const realParent = await realpath(parent).catch(() => null);
    if (realParent !== null && !this.inside(realParent)) {
      throw new Error(`path leaves the workspace through a link: ${relative}`);
    }
    const stat = await lstat(absolute).catch(() => null);
    if (stat?.isSymbolicLink()) throw new Error(`refusing to follow a link: ${relative}`);
    return absolute;
  }

  /**
   * How many times this workspace has written, removed or run something. Whatever keeps a picture of the files
   * looks again when the number has moved, and need not when it has not.
   */
  get changes(): number {
    return this.changed;
  }

  async write(files: readonly FileWrite[]): Promise<void> {
    try {
      for (const file of files) {
        await writeFile(await this.resolve(file.path, true), file.content, "utf8");
      }
    } finally {
      this.changed += 1;
    }
  }

  /** Files as they are, byte for byte, binary ones among them. */
  async writeBytes(files: readonly { path: string; bytes: Uint8Array }[]): Promise<void> {
    try {
      for (const file of files) await writeFile(await this.resolve(file.path, true), file.bytes);
    } finally {
      this.changed += 1;
    }
  }

  /** A file's bytes, or null when the file does not exist. */
  async readBytes(relative: string): Promise<Buffer | null> {
    const absolute = await this.resolve(relative, false);
    return readFile(absolute).catch(() => null);
  }

  async remove(paths: readonly string[]): Promise<void> {
    try {
      for (const p of paths) await rm(await this.resolve(p, false), { force: true });
    } finally {
      this.changed += 1;
    }
  }

  /** File contents, or null when the file does not exist. */
  async read(relative: string): Promise<string | null> {
    const absolute = await this.resolve(relative, false);
    return readFile(absolute, "utf8").catch(() => null);
  }

  /** How large a file is and when it was last changed, or undefined when there is no such file. */
  async stat(relative: string): Promise<{ size: number; mtimeMs: number } | undefined> {
    const absolute = await this.resolve(relative, false).catch(() => undefined);
    if (absolute === undefined) return undefined;
    const found = await lstat(absolute).catch(() => null);
    return found === null || !found.isFile() ? undefined : { size: found.size, mtimeMs: found.mtimeMs };
  }

  /** A file as text, or the reason it cannot be shown. Reads nothing larger than `maxBytes`. */
  async readText(relative: string, maxBytes = TEXT_BYTES): Promise<TextRead> {
    const absolute = await this.resolve(relative, false);
    const stat = await lstat(absolute).catch(() => null);
    if (stat === null || !stat.isFile()) return { skipped: "missing" };
    if (stat.size > maxBytes) return { skipped: "too_large" };
    const bytes = await readFile(absolute).catch(() => null);
    if (bytes === null) return { skipped: "missing" };
    if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return { skipped: "binary" };
    return { text: bytes.toString("utf8") };
  }

  /** Relative paths of every file, sorted, skipping what is no part of the project's source. */
  async list(limit = 2000): Promise<string[]> {
    const out: string[] = [];
    const walk = async (dir: string, prefix: string): Promise<void> => {
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (out.length >= limit) return;
        const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
        if (isIgnoredBy(this.ignored, relative)) continue;
        if (entry.isDirectory()) {
          if (!SKIPPED_DIRS.has(entry.name)) await walk(path.join(dir, entry.name), relative);
        } else if (entry.isFile()) {
          out.push(relative);
        }
      }
    };
    await walk(this.root, "");
    return out;
  }

  /** Run a command from configuration (never from model output) inside the workspace. */
  async run(command: string, timeoutMs: number, options: RunCommandOptions = {}): Promise<CommandResult> {
    // Tools such as npm write caches and logs under HOME. An empty folder outside the workspace keeps those
    // out of the repository and still hides the real home directory from the command.
    const home = options.home ?? (this.home ??= await realpath(await mkdtemp(path.join(tmpdir(), "ensemble-home-"))));
    // Throws when isolation is required here and cannot be had: better no test run than an exposed one.
    const network = options.network ?? false;
    const wrapped = this.sandbox.wrap({ command, workspace: this.root, home, network, ...(network ? { keepOffMachine: true } : {}), ...(this.copyOf === undefined ? {} : { seenAt: this.copyOf }) });
    // The path the command finds the project at: its own, or for a copy, where the sandbox can, the path it was copied from.
    const seen = wrapped.root ?? this.root;
    const sandbox = this.sandbox.status.kind;
    const started = Date.now();
    // A sandbox cannot cap how much a command writes to its own copy. This can: nothing starts on a disk that
    // is nearly full, and a command that fills it is ended before the machine has none left.
    const free = await this.freeBytes(home);
    if (free < this.diskFloorBytes) {
      const outputTail = `Not run: the disk has ${gigabytes(free)} free, and commands need at least ${gigabytes(this.diskFloorBytes)}.`;
      return { exitCode: null, timedOut: false, durationMs: 0, outputTail, sandbox, stoppedFor: "disk" };
    }
    return new Promise((resolve) => {
      const child = spawn(wrapped.file, wrapped.args, {
        cwd: this.root,
        // Where the machine keeps its toolchains, then what this project's tools need, each pointed at this folder.
        env: {
          PATH: wrapped.path,
          HOME: home,
          CI: "1",
          NODE_ENV: "test",
          ...toolchainEnv(),
          ...Object.fromEntries(Object.entries(this.env).map(([name, value]) => [name, value.replaceAll("{root}", seen).replaceAll("{home}", home)])),
          ...wrapped.env,
          ...options.env,
        },
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      });
      let tail = "";
      const counter = new TestCounter();
      const streams = [child.stdout, child.stderr].map((from) => {
        const stream = counter.stream();
        from.on("data", (chunk: Buffer) => {
          const text = chunk.toString("utf8");
          tail = (tail + text).slice(-OUTPUT_TAIL_BYTES);
          stream.add(text);
        });
        return stream;
      });

      // The command is its own process group, so this also stops anything it started.
      const end = (): void => {
        if (child.pid === undefined) return;
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      };
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        end();
      }, timeoutMs);
      const signal = options.signal;
      if (signal?.aborted === true) end();
      signal?.addEventListener("abort", end, { once: true });
      let diskFull = false;
      const watch = setInterval(() => {
        void this.freeBytes(home).then((left) => {
          if (left >= this.diskFloorBytes || diskFull) return;
          diskFull = true;
          end();
        });
      }, this.diskCheckMs);

      const finish = (exitCode: number | null): void => {
        clearTimeout(timer);
        clearInterval(watch);
        signal?.removeEventListener("abort", end);
        // A command may have written anything.
        this.changed += 1;
        if (diskFull) {
          tail = `${tail}\nStopped by the harness: the disk had less than ${gigabytes(this.diskFloorBytes)} free.`.slice(-OUTPUT_TAIL_BYTES);
        }
        for (const stream of streams) stream.end();
        const tests = counter.count;
        resolve({ exitCode, timedOut, durationMs: Date.now() - started, outputTail: tail, ...(tests === undefined ? {} : { tests }), sandbox, ...(diskFull ? { stoppedFor: "disk" as const } : {}) });
      };
      child.on("error", (error) => {
        tail += `\n${error.message}`;
        finish(null);
      });
      child.on("close", (code) => finish(code));
    });
  }
}
