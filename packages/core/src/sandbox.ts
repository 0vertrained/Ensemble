/**
 * Isolation for the commands a run executes: installing a project and
 * running its tests. Those tests were written by a model, and the project
 * may be one nobody here has read, so both are treated as hostile.
 *
 * On Linux the commands run inside bubblewrap. Inside it:
 *   - the whole disk is read-only, except the run's own copy of the project
 *     and a scratch home folder;
 *   - the folders that hold secrets and other runs (the real home folder,
 *     the app's data folder) are replaced by empty ones;
 *   - there is no network, unless the command is the one that installs the
 *     project;
 *   - other processes are invisible, so the app's own environment, which
 *     holds the model key, cannot be read through /proc;
 *   - there are no privileges, and no way to create further namespaces;
 *   - the command may start only so many processes, and if the machine runs
 *     short of memory the kernel ends the command before anything else.
 *
 * Where bubblewrap is not available the choice is the caller's: "auto" runs
 * the command directly and says so, "required" refuses to run it.
 */
import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

export type SandboxMode = "auto" | "required" | "off";

export type SandboxStatus =
  | { kind: "bubblewrap" }
  /** `refuses` is true when the mode is "required": no command runs at all. */
  | { kind: "none"; reason: string; refuses: boolean };

export interface SandboxedCommand {
  command: string;
  /** The run's copy of the project. Writable. */
  workspace: string;
  /** The scratch home folder. Writable. */
  home: string;
  /** Only the command that installs a project gets the network. */
  network: boolean;
}

export interface Sandbox {
  readonly status: SandboxStatus;
  /** The program and arguments that run the command, and the PATH it should see. */
  wrap(spec: SandboxedCommand): { file: string; args: string[]; path: string };
}

export class SandboxRequiredError extends Error {
  constructor(reason: string) {
    super(`Commands must run isolated here (ENSEMBLE_SANDBOX=required), and they cannot be: ${reason}`);
  }
}

export function parseSandboxMode(value: string | undefined): SandboxMode {
  const mode = (value ?? "").trim().toLowerCase();
  if (mode === "") return "auto";
  if (mode === "auto" || mode === "required" || mode === "off") return mode;
  throw new Error(`ENSEMBLE_SANDBOX must be auto, required or off, not "${value}"`);
}

const real = (target: string): string | null => {
  try {
    return realpathSync(target);
  } catch {
    return null;
  }
};

const within = (child: string, parent: string): boolean => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

const basePath = (): string => process.env["PATH"] ?? "/usr/local/bin:/usr/bin:/bin";

class NoSandbox implements Sandbox {
  readonly status: SandboxStatus;
  constructor(reason: string, refuses: boolean) {
    this.status = { kind: "none", reason, refuses };
  }
  wrap(spec: SandboxedCommand): { file: string; args: string[]; path: string } {
    if (this.status.kind === "none" && this.status.refuses) throw new SandboxRequiredError(this.status.reason);
    return { file: "sh", args: ["-c", spec.command], path: basePath() };
  }
}

/** Processes and threads one command may have at a time. A test suite uses a few hundred; a fork bomb stops here. */
export const MAX_PROCESSES = 4096;

/**
 * Run inside the sandbox, in front of the command. It marks the command as the first thing the kernel should
 * end when memory runs out (a process may always raise its own score), then hands over.
 */
const FIRST_TO_GO = 'echo 1000 > /proc/self/oom_score_adj 2>/dev/null; exec "$@"';

class Bubblewrap implements Sandbox {
  readonly status: SandboxStatus = { kind: "bubblewrap" };
  private readonly hidden: string[];
  private readonly shown: string[];
  private readonly nodeBin: string;

  constructor(
    hide: readonly string[],
    /** Flags an older bubblewrap does not know are left out. */
    private readonly noNestedNamespaces: boolean,
    /** Whether this machine has prlimit, which sets the limit on processes. */
    private readonly limitProcesses: boolean,
  ) {
    this.hidden = [...new Set(hide.map(real).filter((p): p is string => p !== null && p !== "/"))].filter((p) => existsSync(p));
    // A Node installed under a hidden folder (a version manager in the home folder) has to stay usable. The
    // folder holding the running Node comes back read-only, and so does anything else on PATH under a hidden one.
    const nodeBin = real(path.dirname(process.execPath)) ?? path.dirname(process.execPath);
    this.nodeBin = nodeBin;
    const wanted = [path.dirname(nodeBin), ...basePath().split(path.delimiter).map((p) => real(p)).filter((p): p is string => p !== null)];
    const shown = wanted.filter((p) => this.hidden.some((h) => within(p, h) && p !== h));
    this.shown = [...new Set(shown)].filter((p) => !shown.some((other) => other !== p && within(p, other)));
  }

  wrap(spec: SandboxedCommand): { file: string; args: string[]; path: string } {
    const args = [
      "--unshare-all",
      "--unshare-user",
      ...(this.noNestedNamespaces ? ["--disable-userns"] : []),
      "--die-with-parent",
      "--new-session",
      "--cap-drop",
      "ALL",
      "--ro-bind",
      "/",
      "/",
      "--dev",
      "/dev",
      "--proc",
      "/proc",
      "--tmpfs",
      "/tmp",
      "--tmpfs",
      "/var/tmp",
      // Sockets of services on this machine live here (the private network's, a container engine's).
      "--tmpfs",
      "/run",
    ];
    for (const dir of this.hidden) args.push("--tmpfs", dir);
    if (spec.network) {
      args.push("--share-net");
      // The file that names the DNS servers is often a link into /run, which was just emptied.
      const resolv = real("/etc/resolv.conf");
      if (resolv !== null && within(resolv, "/run")) args.push("--ro-bind", path.dirname(resolv), path.dirname(resolv));
    }
    for (const dir of this.shown) args.push("--ro-bind-try", dir, dir);
    args.push("--bind", spec.home, spec.home, "--bind", spec.workspace, spec.workspace, "--chdir", spec.workspace);
    args.push("--", "sh", "-c", FIRST_TO_GO, "ensemble");
    if (this.limitProcesses) args.push("prlimit", `--nproc=${MAX_PROCESSES}`, "--core=0", "--");
    args.push("sh", "-c", spec.command);
    return { file: "bwrap", args, path: [this.nodeBin, ...basePath().split(path.delimiter)].join(path.delimiter) };
  }
}

function tryRun(file: string, args: string[], env: Record<string, string>): Promise<{ ok: boolean; missing: boolean; output: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { env, timeout: 15_000 }, (error, stdout, stderr) => {
      const missing = (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
      // What the program printed, or failing that why it could not be started at all.
      const said = `${stderr}`.trim() || (error?.message ?? "").split("\n")[0] || "";
      resolve({ ok: error === null && stdout.includes("ensemble-sandbox-ok"), missing, output: said });
    });
  });
}

export interface DetectOptions {
  mode?: SandboxMode;
  /** Folders commands must not see: they are replaced by empty ones. The real home folder is always among them. */
  hide?: readonly string[];
}

/** Find out whether commands can be isolated on this machine, by running one. */
export async function detectSandbox(options: DetectOptions = {}): Promise<Sandbox> {
  const mode = options.mode ?? "auto";
  const refuses = mode === "required";
  if (mode === "off") return new NoSandbox("isolation is turned off (ENSEMBLE_SANDBOX=off)", false);
  if (process.platform !== "linux") {
    return new NoSandbox("isolation needs Linux. On this system the team's tests run directly, as your own account", refuses);
  }
  const hide = [homedir(), ...(options.hide ?? [])];
  const workspace = await mkdtemp(path.join(tmpdir(), "ensemble-probe-"));
  const home = await mkdtemp(path.join(tmpdir(), "ensemble-probe-home-"));
  try {
    let last = "";
    // The fullest set of protections first, then without what an older or smaller system lacks.
    for (const [noNestedNamespaces, limitProcesses] of [[true, true], [true, false], [false, true], [false, false]] as const) {
      const sandbox = new Bubblewrap(hide, noNestedNamespaces, limitProcesses);
      const { file, args, path: PATH } = sandbox.wrap({ command: "echo ensemble-sandbox-ok", workspace, home, network: false });
      const result = await tryRun(file, args, { PATH, HOME: home });
      if (result.ok) return sandbox;
      if (result.missing) return new NoSandbox("bubblewrap is not installed (on Ubuntu or Debian: apt install bubblewrap)", refuses);
      last = result.output.split("\n")[0] ?? "";
    }
    return new NoSandbox(`bubblewrap is installed but could not start${last === "" ? "" : `: ${last.slice(0, 200)}`}`, refuses);
  } finally {
    await rm(workspace, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
}

let shared: Promise<Sandbox> | undefined;

/** The sandbox for this process, chosen by ENSEMBLE_SANDBOX and found once. */
export function defaultSandbox(): Promise<Sandbox> {
  shared ??= detectSandbox({ mode: parseSandboxMode(process.env["ENSEMBLE_SANDBOX"]) });
  return shared;
}

/** One line for a person: how commands run here. */
export function describeSandbox(status: SandboxStatus): string {
  if (status.kind === "bubblewrap") return "Commands run isolated: no network, nothing outside the run's copy can be changed, and secrets are out of sight.";
  return status.refuses ? `Nothing can run: commands must be isolated here, and ${status.reason}.` : `Commands are not isolated: ${status.reason}.`;
}
