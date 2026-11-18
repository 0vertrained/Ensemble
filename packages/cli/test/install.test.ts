import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const SCRIPT = path.join(ROOT, "install.sh");

interface Ran {
  code: number;
  out: string;
  err: string;
}
/** Run the install script with what it is given and nothing else of this machine's environment. */
const install = (args: string[], env: Record<string, string>): Promise<Ran> =>
  new Promise((resolve) => {
    execFile("/bin/sh", [SCRIPT, ...args], { env, timeout: 60_000 }, (error, stdout, stderr) => {
      resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : 1, out: String(stdout), err: String(stderr) });
    });
  });

/** A folder of commands: each a script of one line, or a link to the real program of that name. */
async function commands(scripts: Record<string, string>, real: string[] = []): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "ensemble-install-bin-"));
  for (const [name, body] of Object.entries(scripts)) {
    await writeFile(path.join(dir, name), `#!/bin/sh\n${body}\n`);
    await chmod(path.join(dir, name), 0o755);
  }
  for (const name of real) {
    const found = ["/usr/bin", "/bin"].map((folder) => path.join(folder, name));
    for (const candidate of found) {
      if (await stat(candidate).then(() => true, () => false)) {
        await symlink(candidate, path.join(dir, name));
        break;
      }
    }
  }
  return dir;
}

describe("the install script", () => {
  it("is a script the plainest shell reads", async () => {
    const checked = await new Promise<Ran>((resolve) => {
      execFile("/bin/sh", ["-n", SCRIPT], (error, stdout, stderr) => resolve({ code: error === null ? 0 : 1, out: String(stdout), err: String(stderr) }));
    });
    expect(checked).toEqual({ code: 0, out: "", err: "" });
    expect((await stat(SCRIPT)).mode & 0o111).not.toBe(0);
    expect((await readFile(SCRIPT, "utf8")).startsWith("#!/bin/sh\n")).toBe(true);
  });

  it("says what it does when asked, and turns down what it does not know, before anything is built", async () => {
    // With no commands to be found at all, these still answer: nothing has been looked for yet.
    const bare = { PATH: await commands({}, ["dirname", "sed"]), HOME: tmpdir() };
    const help = await install(["--help"], bare);
    expect(help.code).toBe(0);
    expect(help.out.split("\n")[0]).toBe("Install Ensemble on this computer.");
    expect(help.out).toContain("  ./install.sh --no-setup   build and add the command, and ask nothing");
    expect(help.out.trimEnd().endsWith("For a small private server that only your own devices can reach, use deploy/setup.sh instead.")).toBe(true);
    expect(help.out).not.toContain("#");

    expect(await install(["--wat"], bare)).toEqual({ code: 2, out: "", err: "install.sh: there is no option --wat. Try --help.\n" });
    expect(await install(["--bin"], bare)).toEqual({ code: 2, out: "", err: "install.sh: --bin needs a folder\n" });
  });

  it("stops with what to do where Node is missing or too old, and builds nothing", async () => {
    const none = await install(["--no-setup"], { PATH: await commands({}, ["dirname"]), HOME: tmpdir() });
    expect(none).toEqual({ code: 1, out: "", err: "Node is not installed. Ensemble needs Node 22 or newer: get it from nodejs.org, or with your system's package manager.\n" });

    // A Node that says it is version 20, and an npm that would say so if it were ever run.
    const old = await commands({ node: 'case "$2" in *split*) echo 20 ;; *) echo 20.11.1 ;; esac', npm: "echo npm-was-run" }, ["dirname"]);
    const refused = await install(["--no-setup"], { PATH: old, HOME: tmpdir() });
    expect(refused).toEqual({ code: 1, out: "", err: "Ensemble needs Node 22 or newer, and this is Node 20.11.1. Get a newer one from nodejs.org.\n" });
  });

  it("puts one command where it is told to, which starts the app from this folder", async () => {
    // The building is stood in for: an npm that does nothing. Everything after it is the script's own.
    const home = await mkdtemp(path.join(tmpdir(), "ensemble-install-home-"));
    const stub = await commands({ npm: 'echo "npm $*" >> "$NPM_LOG"' });
    const log = path.join(home, "npm.log");
    const bin = path.join(home, "some where", "bin");
    const ran = await install(["--no-setup", "--bin", bin], { PATH: `${stub}:${process.env["PATH"] ?? "/usr/bin:/bin"}`, HOME: home, NPM_LOG: log, SHELL: "/bin/zsh" });
    expect(ran.code).toBe(0);
    // What it is built from is installed without running any package's own scripts.
    expect((await readFile(log, "utf8")).trim().split("\n")).toEqual(["npm ci --ignore-scripts --no-audit --no-fund", "npm run build", "npm run build:web"]);

    const launcher = await readFile(path.join(bin, "ensemble"), "utf8");
    expect(launcher).toBe(`#!/bin/sh\n# Starts Ensemble from where it was installed. Written by install.sh.\nexec node "${ROOT}/packages/cli/dist/main.js" "$@"\n`);
    expect((await stat(path.join(bin, "ensemble"))).mode & 0o777).toBe(0o755);
    expect(ran.out).toContain(`The command is at ${bin}/ensemble\n`);
    // The folder is not one the shell looks in, so how to make it one is said, for the shell in use.
    expect(ran.out).toContain(`${bin} is not on your PATH, so the shell will not find the command by name yet. Add this line to ~/.zshrc and open a new terminal:\n  export PATH="${bin}:$PATH"\n`);
    // Nobody is at a keyboard here, so nothing is asked, and how to set it up is said with the command's whole path.
    expect(ran.out.trimEnd().endsWith(`Set it up with: ${bin}/ensemble setup`)).toBe(true);
    // Nothing was written to the home folder but what the test put there itself.
    await expect(stat(path.join(home, ".ensemble"))).rejects.toThrow();
    await expect(stat(path.join(home, ".local"))).rejects.toThrow();

    // Where the folder is already one the shell looks in, the command is called by its name.
    const again = await install(["--no-setup", "--bin", bin], { PATH: `${stub}:${bin}:${process.env["PATH"] ?? "/usr/bin:/bin"}`, HOME: home, NPM_LOG: log });
    expect(again.code).toBe(0);
    expect(again.out).not.toContain("is not on your PATH");
    expect(again.out.trimEnd().endsWith("Set it up with: ensemble setup")).toBe(true);
  });

  it("refuses a folder that is not the app's", async () => {
    const elsewhere = await mkdtemp(path.join(tmpdir(), "ensemble-install-elsewhere-"));
    await writeFile(path.join(elsewhere, "install.sh"), await readFile(SCRIPT));
    const stub = await commands({ npm: "echo npm-was-run" });
    const ran = await new Promise<Ran>((resolve) => {
      execFile("/bin/sh", [path.join(elsewhere, "install.sh"), "--no-setup"], { env: { PATH: `${stub}:${process.env["PATH"] ?? "/usr/bin:/bin"}`, HOME: elsewhere } }, (error, stdout, stderr) => {
        resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : 1, out: String(stdout), err: String(stderr) });
      });
    });
    expect(ran.code).toBe(1);
    expect(ran.out).not.toContain("npm-was-run");
    expect(ran.err).toContain(`This does not look like Ensemble's folder: ${elsewhere} has no package-lock.json. Run install.sh from the folder it came in.`);
  });
});
