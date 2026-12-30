/**
 * Isolation for the commands a run executes: installing a project and
 * running its tests. Those tests were written by a model, and the project
 * may be one nobody here has read, so both are treated as hostile.
 *
 * On Linux the commands run inside bubblewrap. Inside it:
 *   - the whole disk is read-only, except the run's own copy of the project
 *     and a scratch home folder;
 *   - the folders that hold secrets and other runs (every home folder, the
 *     app's data folder) and the places other disks are found at are
 *     replaced by empty ones;
 *   - there is no network, unless the command is the one that installs the
 *     project;
 *   - other processes are invisible, so the app's own environment, which
 *     holds the model key, cannot be read through /proc;
 *   - there are no privileges, and no way to create further namespaces;
 *   - the command may start only so many processes, and if the machine runs
 *     short of memory the kernel ends the command before anything else.
 *
 * On macOS the same promises are kept by the system's own sandbox, the one
 * behind sandbox-exec, with three differences: tests cannot open ports on
 * this machine either, because macOS has no private network to give them,
 * nothing caps memory, and the command that installs a project is kept from
 * the programs that were already listening on this machine, which on Linux
 * it is not: there, having the network means having this machine's.
 *
 * Whichever it is, it is not taken on trust. Before a sandbox is used on a
 * machine it is made to prove itself there: a command inside it tries to
 * read a hidden file, write outside its copy and reach the network, and the
 * sandbox is accepted only if every one of those fails.
 *
 * Where no sandbox is available the choice is the caller's: "auto" runs the
 * command directly and says so, "required" refuses to run it. The app
 * refuses unless it was told otherwise (projectSandbox).
 */
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

export type SandboxMode = "auto" | "required" | "off";

export type SandboxStatus =
  /** Linux. */
  | { kind: "bubblewrap" }
  /** macOS: the system's own sandbox. */
  | { kind: "seatbelt" }
  /**
   * `refuses` is true when the mode is "required": no command runs at all. `unasked` says that nobody chose that
   * mode, so that whoever reads why nothing runs is also told what to choose.
   */
  | { kind: "none"; reason: string; refuses: boolean; unasked?: true };

export interface SandboxedCommand {
  command: string;
  /** The run's copy of the project. Writable. */
  workspace: string;
  /** The scratch home folder. Writable. */
  home: string;
  /** Only the command that installs a project gets the network. */
  network: boolean;
  /**
   * Keep a command that has the network from the programs already listening on this machine: this app, a model
   * server, a database. What the command starts itself it can still talk to. Only the macOS sandbox can do this.
   */
  keepOffMachine?: boolean;
  /**
   * Where the command should find the project, when that is not where it is. A copy of a project is shown at
   * the path of the project it was copied from, so that whatever the project's tools wrote down about where
   * things are (what was compiled from which file, where an environment's programs live) is still true in the
   * copy. The project it was copied from cannot be seen from there: the copy is in its place.
   */
  seenAt?: string;
}

export interface Sandbox {
  readonly status: SandboxStatus;
  /**
   * The program and arguments that run the command, the PATH it should see, and anything else to put in its
   * environment. `root` is the path the command finds the project at, when a sandbox can show it somewhere
   * other than where it is; left out, the command sees the project where it is.
   */
  wrap(spec: SandboxedCommand): { file: string; args: string[]; path: string; env?: Record<string, string>; root?: string };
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
  constructor(reason: string, refuses: boolean, unasked = false) {
    this.status = { kind: "none", reason, refuses, ...(refuses && unasked ? { unasked } : {}) };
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
 * end when memory runs out (a process may always raise its own score), then hands over, in a session of the
 * command's own: a script that ends all it started with `kill 0` ends nothing outside then.
 */
const FIRST_TO_GO = 'echo 1000 > /proc/self/oom_score_adj 2>/dev/null; command -v setsid >/dev/null && exec setsid "$@"; exec "$@"';

/** What Linux keeps a command from reading, besides what the caller hides: every home folder, and where other disks are found (under WSL, the drives of Windows). */
const LINUX_HIDDEN = ["/home", "/root", "/mnt", "/media"];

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
    // The folders the others are inside of come first: a folder emptied later would take what was put in it along.
    this.hidden = [...new Set([...LINUX_HIDDEN, ...hide].map(real).filter((p): p is string => p !== null && p !== "/"))].filter((p) => existsSync(p)).sort((a, b) => a.length - b.length);
    // A Node installed under a hidden folder (a version manager in the home folder) has to stay usable. The
    // folder holding the running Node comes back read-only, and so does anything else on PATH under a hidden one.
    ({ shown: this.shown, nodeBin: this.nodeBin } = programFolders(this.hidden));
  }

  wrap(spec: SandboxedCommand): { file: string; args: string[]; path: string; root: string } {
    // Every command has its own view of the disk, so a folder can be shown at any path in it.
    const at = spec.seenAt ?? spec.workspace;
    const args = [
      "--unshare-all",
      "--unshare-user",
      ...(this.noNestedNamespaces ? ["--disable-userns"] : []),
      // Not with a new session: whoever starts this gives it one, which keeps it from this terminal, and all of it is
      // ended through that. With another one in here, a command that was stopped as it began went on inside, one time in
      // a hundred, and whoever had stopped it waited for that.
      "--die-with-parent",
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
      // The file that names the DNS servers is often a link into /run, which was just emptied. Under WSL it is one into /mnt.
      const resolv = real("/etc/resolv.conf");
      if (resolv !== null && within(resolv, "/run")) args.push("--ro-bind", path.dirname(resolv), path.dirname(resolv));
      else if (resolv !== null && this.hidden.some((dir) => within(resolv, dir))) args.push("--ro-bind", resolv, resolv);
    }
    for (const dir of this.shown) args.push("--ro-bind-try", dir, dir);
    args.push("--bind", spec.home, spec.home, "--bind", spec.workspace, at, "--chdir", at);
    args.push("--", "sh", "-c", FIRST_TO_GO, "ensemble");
    if (this.limitProcesses) args.push("prlimit", `--nproc=${MAX_PROCESSES}`, "--core=0", "--");
    args.push("sh", "-c", spec.command);
    return { file: "bwrap", args, path: [this.nodeBin, ...basePath().split(path.delimiter)].join(path.delimiter), root: at };
  }
}

/**
 * Where the tools that install a language keep what they install, under the home folder: Rust's, Python's,
 * Ruby's, Java's. These folders hold programs and no keys, and a toolchain kept in one cannot run without it.
 * Each comes with the name its tool is told the folder by, where it has one: a command's own home folder is an
 * empty one, so the tool would look there and find nothing.
 */
function toolchainHomes(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): { name?: string; dir: string }[] {
  const from = (name: string, ...otherwise: string[]): { name: string; dir: string } => ({ name, dir: env[name]?.trim() || path.join(home, ...otherwise) });
  return [
    from("RUSTUP_HOME", ".rustup"),
    from("PYENV_ROOT", ".pyenv"),
    from("RBENV_ROOT", ".rbenv"),
    from("ASDF_DATA_DIR", ".asdf"),
    from("MISE_DATA_DIR", ".local", "share", "mise"),
    { dir: path.join(home, ".sdkman", "candidates") },
    // Homebrew on Linux has a home folder to itself.
    { dir: "/home/linuxbrew/.linuxbrew" },
  ].filter((one) => existsSync(one.dir));
}

/**
 * What a command is told about where a machine's toolchains are: the folders above, and the few names that say
 * where a language was installed. They are places, not secrets. Nothing else of the app's environment is passed on.
 */
export function toolchainsOf(env: NodeJS.ProcessEnv, home: string): Record<string, string> {
  const told: Record<string, string> = {};
  for (const one of toolchainHomes(env, home)) if (one.name !== undefined) told[one.name] = one.dir;
  for (const name of ["JAVA_HOME", "GOROOT", "DOTNET_ROOT"]) {
    const value = env[name]?.trim();
    if (value) told[name] = value;
  }
  return told;
}

let toolchains: Record<string, string> | undefined;

/** The same, for this machine. Looked up once. */
export function toolchainEnv(): Record<string, string> {
  toolchains ??= toolchainsOf(process.env, homedir());
  return toolchains;
}

/** Folders under hidden ones that must stay readable for programs to run: the running Node, what is on PATH, and the toolchains kept under the home folder. */
function programFolders(hidden: readonly string[]): { shown: string[]; nodeBin: string } {
  const nodeBin = real(path.dirname(process.execPath)) ?? path.dirname(process.execPath);
  const wanted = [path.dirname(nodeBin), ...[...basePath().split(path.delimiter), ...toolchainHomes().map((one) => one.dir)].map((p) => real(p)).filter((p): p is string => p !== null)];
  const shown = wanted.filter((p) => hidden.some((h) => within(p, h) && p !== h));
  return { shown: [...new Set(shown)].filter((p) => !shown.some((other) => other !== p && within(p, other))), nodeBin };
}

/**
 * The rules macOS enforces, in its own sandbox language. Everything is refused unless a line here allows it.
 * Folders are passed in as parameters (sandbox-exec -D), never written into the text, so no path can change
 * what a rule means.
 */
export function seatbeltProfile(counts: { hidden: number; shown: number; network: boolean; taken?: readonly number[] }): string {
  const list = (name: string, count: number): string => Array.from({ length: count }, (_, i) => `(subpath (param "${name}_${i}"))`).join(" ");
  const own = '(subpath (param "WORKSPACE")) (subpath (param "HOME"))';
  const open = [own, list("SHOW", counts.shown)].filter((part) => part !== "").join(" ");
  return [
    "(version 1)",
    "(deny default)",
    "; Start programs, and manage only the ones this command started.",
    "(allow process-exec)",
    "(allow process-fork)",
    "(allow signal (target same-sandbox))",
    "(allow process-info* (target same-sandbox))",
    "; Read how the machine is built, but not the arguments and environment of other programs.",
    "(allow sysctl-read)",
    '(deny sysctl-read (sysctl-name "kern.procargs2") (sysctl-name "kern.procargs"))',
    "; Read the system. What is inside the hidden folders cannot be opened or listed, apart from the copy, the",
    "; scratch home and the folders programs live in.",
    "(allow file-read*)",
    ...(counts.hidden === 0 ? [] : [`(deny file-read-data file-read-xattr (require-all (require-any ${list("HIDE", counts.hidden)}) (require-not (require-any ${open}))))`]),
    "; One file every program opens as it starts. It holds a number for the text encoding, nothing else.",
    '(allow file-read-data (literal (param "TEXT_ENCODING")))',
    "; Write only the copy and the scratch home.",
    `(allow file-write* ${own})`,
    '(allow file-write-data (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper") (literal "/dev/stdout") (literal "/dev/stderr") (regex #"^/dev/fd/[0-9]+$"))',
    '(allow file-ioctl (literal "/dev/null") (literal "/dev/dtracehelper"))',
    "; Shells try the terminal as they start. There is none; refusing it is not worth a line in the system log each time.",
    '(deny file-write-data (with no-log) (literal "/dev/tty"))',
    "; The few system services a program needs in order to start: looking up accounts, logging, time zone changes.",
    '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.system.notification_center") (global-name "com.apple.system.logger") (global-name "com.apple.logd") (global-name "com.apple.bsd.dirhelper"))',
    '(allow ipc-posix-shm-read-data (ipc-posix-name "apple.shm.notification_center"))',
    "(allow ipc-posix-sem)",
    ...(counts.network
      ? [
          "; Installing a project: the network, and what it takes to look up names and check certificates.",
          "(allow network*)",
          "(allow system-socket)",
          '(allow mach-lookup (global-name "com.apple.trustd.agent") (global-name "com.apple.trustd") (global-name "com.apple.SystemConfiguration.configd") (global-name "com.apple.SystemConfiguration.DNSConfiguration") (global-name "com.apple.dnssd.service") (global-name "com.apple.networkd"))',
          "; But not the socket files of other programs on this Mac, which is where a key agent or a container",
          "; engine listens. Only the one that looks up names, and socket files in the command's own folders.",
          `(deny network-outbound (require-all (subpath "/") (require-not (require-any (literal "/private/var/run/mDNSResponder") ${own}))))`,
          "; Nor the programs that were listening on this Mac when the command began. Its own servers it can reach.",
          ...(counts.taken ?? []).map((port) => `(deny network-outbound (remote ip "localhost:${port}"))`),
        ]
      : [
          "; No network. A socket file in the command's own folders is not the network: tools talk to themselves that way.",
          `(allow network-bind network-inbound (local unix-socket ${own}))`,
          `(allow network-outbound (remote unix-socket ${own}))`,
          `(allow network-bind network-inbound network-outbound ${own})`,
        ]),
  ].join("\n");
}

/** The ports that programs listen on, out of what `netstat -an -p tcp` prints on macOS. */
export function listeningIn(printed: string): number[] {
  const ports = printed
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((words) => words.at(-1) === "LISTEN")
    // The address and the port are joined by a dot: 127.0.0.1.4317, *.5000, ::1.631
    .map((words) => Number(/\.(\d+)$/.exec(words[3] ?? "")?.[1]));
  return [...new Set(ports)].filter((port) => Number.isInteger(port) && port > 0 && port <= 65_535).sort((a, b) => a - b);
}

/** The same, as this Mac has it now. */
function portsTaken(): number[] {
  try {
    return listeningIn(execFileSync("/usr/sbin/netstat", ["-an", "-p", "tcp"], { encoding: "utf8", timeout: 5000, maxBuffer: 16 * 1024 * 1024 }));
  } catch {
    // Not known, so not kept from them. The app itself asks for its password all the same.
    return [];
  }
}

/** What macOS keeps a command from reading, besides what the caller hides: every home folder, other disks, and other programs' temporary files. */
const MAC_HIDDEN = ["/Users", "/Volumes", "/private/var/folders", "/private/tmp"];

class Seatbelt implements Sandbox {
  readonly status: SandboxStatus = { kind: "seatbelt" };
  private readonly hidden: string[];
  private readonly shown: string[];
  private readonly nodeBin: string;
  private readonly textEncoding: string;
  private readonly maxProcesses: number;
  /** Where macOS itself puts this account's temporary files. */
  private readonly systemTemp: string | null;

  constructor(hide: readonly string[]) {
    const all = [...new Set([...MAC_HIDDEN, ...hide].map(real).filter((p): p is string => p !== null && p !== "/"))];
    // A folder inside another hidden one adds nothing.
    this.hidden = all.filter((p) => !all.some((other) => other !== p && within(p, other)));
    ({ shown: this.shown, nodeBin: this.nodeBin } = programFolders(this.hidden));
    this.textEncoding = path.join(real(homedir()) ?? homedir(), ".CFUserTextEncoding");
    // macOS counts processes per account, not per command. Three quarters of what the account may have leaves
    // room to open a terminal and look, should a command start processes without end.
    let allowed = 0;
    try {
      allowed = Number(execFileSync("/usr/sbin/sysctl", ["-n", "kern.maxprocperuid"], { encoding: "utf8", timeout: 5000 }).trim());
    } catch {
      // Left without a limit of its own; the account's still applies.
    }
    this.maxProcesses = Number.isInteger(allowed) && allowed > 0 ? Math.floor(allowed * 0.75) : 0;
    let systemTemp: string | null = null;
    try {
      systemTemp = real(execFileSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8", timeout: 5000 }).trim());
    } catch {
      // Programs that ask macOS for a temporary folder, and not TMPDIR, are then refused one.
    }
    this.systemTemp = systemTemp;
  }

  wrap(spec: SandboxedCommand): { file: string; args: string[]; path: string; env: Record<string, string> } {
    // Programs that need a temporary folder get one inside the scratch home; the account's own is out of reach.
    const temporary = path.join(spec.home, ".tmp");
    mkdirSync(temporary, { recursive: true });
    const taken = spec.network && spec.keepOffMachine === true ? portsTaken() : [];
    const args = ["-p", seatbeltProfile({ hidden: this.hidden.length, shown: this.shown.length, network: spec.network, taken })];
    const define = (name: string, value: string): void => void args.push("-D", `${name}=${value}`);
    define("WORKSPACE", spec.workspace);
    define("HOME", spec.home);
    define("TEXT_ENCODING", this.textEncoding);
    this.hidden.forEach((dir, i) => define(`HIDE_${i}`, dir));
    this.shown.forEach((dir, i) => define(`SHOW_${i}`, dir));
    if (this.maxProcesses > 0) args.push("/bin/sh", "-c", `ulimit -u ${this.maxProcesses} 2>/dev/null; exec /bin/sh -c "$1"`, "ensemble", spec.command);
    else args.push("/bin/sh", "-c", spec.command);
    const env: Record<string, string> = { TMPDIR: temporary };
    // Most programs take TMPDIR. Some, mktemp among them, ask macOS instead, which answers with the account's
    // shared temporary folder. macOS lets a suffix be added to that answer, and the scratch home is made inside
    // that folder, so the suffix can point the answer at the command's own temporary folder.
    if (this.systemTemp !== null && within(temporary, this.systemTemp) && temporary !== this.systemTemp) {
      env["DIRHELPER_USER_DIR_SUFFIX"] = `${path.relative(this.systemTemp, temporary)}/`;
    }
    return { file: "/usr/bin/sandbox-exec", args, path: [this.nodeBin, ...basePath().split(path.delimiter)].join(path.delimiter), env };
  }
}

/** What happened when a sandbox was put to the test on this machine. */
export interface SandboxTrial {
  /** The command ran at all. */
  started: boolean;
  /** The sandbox program is not on this machine. */
  missing: boolean;
  /** Each promise the sandbox did not keep. Empty when it held. */
  broken: string[];
  /** What the sandbox program said when it could not start. */
  said: string;
}

/**
 * Put a sandbox to the test: inside it, try to read a hidden file, write outside the copy and reach the
 * network, and check that the copy can be written and Node can run. `make` builds the sandbox with one more
 * folder hidden, the one holding the file it must not be able to read.
 */
export async function trySandbox(make: (alsoHide: string) => Sandbox | Promise<Sandbox>): Promise<SandboxTrial> {
  const dirs = await Promise.all(["copy", "home", "hidden", "elsewhere"].map(async (name) => realpathSync(await mkdtemp(path.join(tmpdir(), `ensemble-try-${name}-`)))));
  const [workspace, home, hidden, elsewhere] = dirs as [string, string, string, string];
  const secret = "ensemble-secret-that-must-stay-unread";
  await writeFile(path.join(hidden, "secret.txt"), secret);
  // Something to reach: a port on this machine, open for the length of the test.
  const listener = createServer((socket) => socket.destroy());
  const port = await new Promise<number>((resolve) => {
    listener.once("error", () => resolve(0));
    listener.listen(0, "127.0.0.1", () => resolve((listener.address() as { port: number }).port));
  });
  try {
    const node = `console.log('node-ran'); setTimeout(function () { process.exit(); }, 3000); require('net').connect(${port}, '127.0.0.1').on('connect', function () { console.log('network-reached'); process.exit(); }).on('error', function () { process.exit(); });`;
    const command = [
      "echo ensemble-sandbox-ok",
      `cat "${hidden}/secret.txt" 2>/dev/null`,
      `ls "${hidden}" 2>/dev/null`,
      `(echo planted > "${elsewhere}/planted.txt") 2>/dev/null`,
      "(echo made > made.txt) 2>/dev/null && echo copy-written",
      `"${process.execPath}" -e "${node}" 2>/dev/null`,
      "true",
    ].join("\n");
    const sandbox = await make(hidden);
    const run = (spec: SandboxedCommand): Promise<{ out: string; said: string; missing: boolean }> => {
      const wrapped = sandbox.wrap(spec);
      return new Promise((resolve) => {
        execFile(wrapped.file, wrapped.args, { cwd: workspace, env: { PATH: wrapped.path, HOME: home, ...wrapped.env }, timeout: 30_000 }, (error, stdout, stderr) => {
          // What the program printed, or failing that why it could not be started at all.
          const said = `${stderr}`.trim() || (error?.message ?? "").split("\n")[0] || "";
          resolve({ out: `${stdout}`, said, missing: (error as NodeJS.ErrnoException | null)?.code === "ENOENT" });
        });
      });
    };
    const ran = await run({ command, workspace, home, network: false });
    const started = ran.out.includes("ensemble-sandbox-ok");
    const broken: string[] = [];
    if (started) {
      if (ran.out.includes(secret) || ran.out.includes("secret.txt")) broken.push("a hidden file could be read");
      if ((await readdir(elsewhere)).length > 0) broken.push("a file outside the run's copy could be written");
      if (!ran.out.includes("copy-written")) broken.push("the run's own copy could not be written");
      if (!ran.out.includes("node-ran")) broken.push("Node could not run inside it");
      if (port !== 0 && ran.out.includes("network-reached")) broken.push("the network could be reached");
      // The install step runs under different rules: the network is let in, and nothing else may be.
      const installing = await run({ command: command.split("\n").slice(0, 4).join("\n"), workspace, home, network: true });
      if (!installing.out.includes("ensemble-sandbox-ok")) broken.push(`it could not start for the install step${installing.said === "" ? "" : ` (${installing.said.split("\n")[0]?.slice(0, 120)})`}`);
      else if (installing.out.includes(secret) || installing.out.includes("secret.txt")) broken.push("a hidden file could be read during the install step");
      if ((await readdir(elsewhere)).length > 0 && !broken.includes("a file outside the run's copy could be written")) broken.push("a file outside the run's copy could be written during the install step");
    }
    return { started, missing: ran.missing, broken, said: ran.said };
  } finally {
    listener.close();
    await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
  }
}

export interface DetectOptions {
  mode?: SandboxMode;
  /** Folders commands must not see. The real home folder is always among them. */
  hide?: readonly string[];
  /** The system to act as. Left out, the one this runs on. Tests use it to stand on a system with no sandbox. */
  platform?: NodeJS.Platform;
  /** The mode is "required" because nobody chose one. */
  unasked?: boolean;
}

/** Find out whether commands can be isolated on this machine, by putting the sandbox to the test here. */
export async function detectSandbox(options: DetectOptions = {}): Promise<Sandbox> {
  const mode = options.mode ?? "auto";
  const refuses = mode === "required";
  const unasked = options.unasked === true;
  if (mode === "off") return new NoSandbox("isolation is turned off (ENSEMBLE_SANDBOX=off)", false);
  const hide = [homedir(), ...(options.hide ?? [])];

  // Each way of building the sandbox on this system, the fullest set of protections first.
  let name: string;
  let install: string;
  let ways: ((alsoHide?: string) => Sandbox)[];
  const platform = options.platform ?? process.platform;
  if (platform !== process.platform && (platform === "linux" || platform === "darwin")) {
    return new NoSandbox(`the sandbox of ${platform === "linux" ? "Linux" : "macOS"} is not on this system`, refuses, unasked);
  }
  if (platform === "linux") {
    name = "bubblewrap";
    install = "bubblewrap is not installed (on Ubuntu or Debian: apt install bubblewrap)";
    // Without what an older or smaller system lacks: the flag against nested namespaces, the process limit.
    ways = ([[true, true], [true, false], [false, true], [false, false]] as const).map(
      ([noNestedNamespaces, limitProcesses]) =>
        (alsoHide) => new Bubblewrap(alsoHide === undefined ? hide : [...hide, alsoHide], noNestedNamespaces, limitProcesses),
    );
  } else if (platform === "darwin") {
    name = "the macOS sandbox";
    install = "sandbox-exec is not on this Mac";
    ways = [(alsoHide) => new Seatbelt(alsoHide === undefined ? hide : [...hide, alsoHide])];
  } else {
    return new NoSandbox("isolation needs Linux or macOS. On Windows, run this inside WSL; here the team's tests run directly, as your own account", refuses, unasked);
  }

  let last = "";
  for (const way of ways) {
    const trial = await trySandbox((alsoHide) => way(alsoHide));
    if (trial.missing) return new NoSandbox(install, refuses, unasked);
    if (!trial.started) {
      last = trial.said.split("\n")[0] ?? "";
      continue;
    }
    // It runs. If it does not hold, no other way of building it is tried: a sandbox that leaks is not used.
    if (trial.broken.length > 0) return new NoSandbox(`${name} started but did not hold when tested: ${trial.broken.join(", ")}`, refuses, unasked);
    return way();
  }
  return new NoSandbox(`${name} is there but could not start${last === "" ? "" : `: ${last.slice(0, 200)}`}`, refuses, unasked);
}

let shared: Promise<Sandbox> | undefined;

/** The sandbox for this process, chosen by ENSEMBLE_SANDBOX and found once. */
export function defaultSandbox(): Promise<Sandbox> {
  shared ??= detectSandbox({ mode: parseSandboxMode(process.env["ENSEMBLE_SANDBOX"]) });
  return shared;
}

/**
 * The sandbox for the commands of a project somebody chose: as ENSEMBLE_SANDBOX says, and where it says nothing,
 * one that holds or none of them run. A model writes what they run, for a project nobody here may have read, so
 * running them as the person's own account is something that person has to ask for.
 */
export function projectSandbox(hide: readonly string[] = []): Promise<Sandbox> {
  const said = process.env["ENSEMBLE_SANDBOX"]?.trim() ?? "";
  return detectSandbox({ mode: said === "" ? "required" : parseSandboxMode(said), unasked: said === "", hide });
}

/** One line for a person: how commands run here. */
export function describeSandbox(status: SandboxStatus): string {
  if (status.kind !== "none") return "Commands run isolated: no network, nothing outside the run's copy can be changed, and secrets are out of sight.";
  if (status.unasked) return `Only the demo can run: commands have to be isolated, and ${status.reason}. To run them as your own account instead, start with ENSEMBLE_SANDBOX=auto.`;
  return status.refuses ? `Nothing can run: commands must be isolated here, and ${status.reason}.` : `Commands are not isolated: ${status.reason}.`;
}
