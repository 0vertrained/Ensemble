import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_PROCESSES, SandboxRequiredError, Workspace, describeSandbox, detectSandbox, listeningIn, parseSandboxMode, projectSandbox, seatbeltProfile, toolchainsOf, trySandbox, type Sandbox } from "../src/index.js";

const probe = await detectSandbox();
const isolated = probe.status.kind !== "none";
const linux = process.platform === "linux";
const mac = process.platform === "darwin";
if (!isolated && probe.status.kind === "none") console.warn(`sandbox tests skipped: ${probe.status.reason}`);

describe("choosing how commands are isolated", () => {
  it("reads the mode, and turns down a word it does not know", () => {
    expect(parseSandboxMode(undefined)).toBe("auto");
    expect(parseSandboxMode(" Required ")).toBe("required");
    expect(parseSandboxMode("off")).toBe("off");
    expect(() => parseSandboxMode("yes")).toThrow(/auto, required or off/);
  });

  it("runs commands directly when isolation is turned off, and says so", async () => {
    const sandbox = await detectSandbox({ mode: "off" });
    expect(sandbox.status).toMatchObject({ kind: "none", refuses: false });
    const ws = await Workspace.open(await mkdtemp(path.join(tmpdir(), "ensemble-off-")), { sandbox });
    const result = await ws.run("echo direct", 10_000);
    expect(result).toMatchObject({ exitCode: 0, sandbox: "none" });
  });

  it("refuses to run anything when isolation is required and cannot be had", async () => {
    // A system that has no sandbox at all.
    const sandbox = await detectSandbox({ mode: "required", platform: "win32" });
    expect(sandbox.status).toMatchObject({ kind: "none", refuses: true });
    const ws = await Workspace.open(await mkdtemp(path.join(tmpdir(), "ensemble-required-")), { sandbox });
    await expect(ws.run("echo should-not-run", 10_000)).rejects.toThrow(SandboxRequiredError);
    // The same system, asked only to isolate where it can, runs the command and says it did not isolate it.
    const lenient = await detectSandbox({ platform: "win32" });
    expect(lenient.status).toMatchObject({ kind: "none", refuses: false });
  });

  it.skipIf(!linux)("says so when bubblewrap is not installed", async () => {
    const saved = { PATH: process.env["PATH"], ENSEMBLE_SANDBOX: process.env["ENSEMBLE_SANDBOX"] };
    // An empty PATH is a machine without bubblewrap.
    process.env["PATH"] = await mkdtemp(path.join(tmpdir(), "ensemble-empty-path-"));
    try {
      const sandbox = await detectSandbox({ mode: "required" });
      expect(sandbox.status).toMatchObject({ kind: "none", refuses: true, reason: expect.stringContaining("bubblewrap is not installed") });
      // A project's commands are not run there unless somebody says that they may be, and whoever asks why is told how.
      delete process.env["ENSEMBLE_SANDBOX"];
      const unasked = (await projectSandbox()).status;
      expect(unasked).toMatchObject({ kind: "none", refuses: true, unasked: true });
      expect(describeSandbox(unasked)).toContain("ENSEMBLE_SANDBOX=auto");
      process.env["ENSEMBLE_SANDBOX"] = "auto";
      expect((await projectSandbox()).status).toMatchObject({ kind: "none", refuses: false });
      process.env["ENSEMBLE_SANDBOX"] = "required";
      expect((await projectSandbox()).status).not.toHaveProperty("unasked");
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});

describe("a sandbox is tested on the machine before it is used", () => {
  /** Runs commands directly: what a sandbox that does nothing would be. */
  const nothing: Sandbox = { status: { kind: "none", reason: "a stand-in", refuses: false }, wrap: (spec) => ({ file: "sh", args: ["-c", spec.command], path: process.env["PATH"] ?? "" }) };

  it("finds out a sandbox that keeps nothing in", async () => {
    const trial = await trySandbox(() => nothing);
    expect(trial.started).toBe(true);
    expect(trial.broken).toEqual([
      "a hidden file could be read",
      "a file outside the run's copy could be written",
      "the network could be reached",
      // The rules for the install step are tried as well, since they are different rules.
      "a hidden file could be read during the install step",
    ]);
  });

  it("says so when the sandbox program is not there, or does not start", async () => {
    const absent = await trySandbox(() => ({ ...nothing, wrap: () => ({ file: "no-such-sandbox-program", args: [], path: process.env["PATH"] ?? "" }) }));
    expect(absent).toMatchObject({ started: false, missing: true, broken: [] });
    const refuses = await trySandbox(() => ({ ...nothing, wrap: () => ({ file: "sh", args: ["-c", "echo cannot make a sandbox here >&2; exit 1"], path: process.env["PATH"] ?? "" }) }));
    expect(refuses).toMatchObject({ started: false, missing: false, said: "cannot make a sandbox here" });
  });

  it.skipIf(!isolated)("passes the real one", async () => {
    const trial = await trySandbox((alsoHide) => detectSandbox({ hide: [alsoHide] }));
    expect(trial).toMatchObject({ started: true, missing: false, broken: [] });
  });

  it.skipIf(!isolated || !linux)("finds a single hole: the real sandbox with the network left on", async () => {
    const trial = await trySandbox(async (alsoHide) => {
      const real = await detectSandbox({ hide: [alsoHide] });
      return { status: real.status, wrap: (spec) => ({ ...real.wrap(spec), args: real.wrap(spec).args.flatMap((arg) => (arg === "--unshare-all" ? [arg, "--share-net"] : [arg])) }) };
    });
    expect(trial.broken).toEqual(["the network could be reached"]);
  });
});

describe("the rules given to the macOS sandbox", () => {
  it("refuse everything that is not allowed, and name no folder themselves", () => {
    const rules = seatbeltProfile({ hidden: 3, shown: 2, network: false });
    expect(rules.split("\n").slice(0, 2)).toEqual(["(version 1)", "(deny default)"]);
    // Folders arrive as parameters, so no path, however it is spelled, can become part of a rule.
    expect(rules).toContain('(subpath (param "HIDE_2"))');
    expect(rules).toContain('(subpath (param "SHOW_1"))');
    expect(rules).not.toMatch(/\/Users|\/home|\/private\/var/);
    expect(rules).toContain('(allow file-write* (subpath (param "WORKSPACE")) (subpath (param "HOME")))');
    // No network: the only sockets allowed are socket files in the command's own two folders.
    expect(rules).not.toContain("(allow network*)");
    expect(rules).not.toContain(" ip ");
    for (const line of rules.split("\n").filter((rule) => rule.startsWith("(allow network"))) {
      expect(line).toMatch(/\(param "(WORKSPACE|HOME)"\)/);
    }
  });

  it("let the network in only for the command that installs a project, and never other programs' socket files", () => {
    const installing = seatbeltProfile({ hidden: 1, shown: 0, network: true });
    expect(installing).toContain("(allow network*)");
    // The refusal comes after the allowance, and spares only the name lookup and the command's own folders.
    expect(installing.indexOf('(deny network-outbound (require-all (subpath "/")')).toBeGreaterThan(installing.indexOf("(allow network*)"));
    expect(installing).toContain('(literal "/private/var/run/mDNSResponder")');
    expect(seatbeltProfile({ hidden: 1, shown: 0, network: false })).not.toContain("(allow network*)");
  });

  it("keep that command from the programs already listening on this Mac", () => {
    // What macOS prints: IPv4, both, IPv6, a connection that is no listener, and a line of another kind.
    const printed = [
      "Active Internet connections (including servers)",
      "Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)    ",
      "tcp4       0      0  127.0.0.1.4317         *.*                    LISTEN     ",
      "tcp46      0      0  *.11434                *.*                    LISTEN     ",
      "tcp6       0      0  ::1.4317               *.*                    LISTEN     ",
      "tcp4       0      0  192.168.1.20.52011     140.82.112.4.443       ESTABLISHED",
      "udp4       0      0  *.5353                 *.*                               ",
    ].join("\n");
    expect(listeningIn(printed)).toEqual([4317, 11434]);
    expect(listeningIn("")).toEqual([]);
    const rules = seatbeltProfile({ hidden: 1, shown: 0, network: true, taken: [4317, 11434] });
    for (const port of [4317, 11434]) expect(rules.indexOf(`(deny network-outbound (remote ip "localhost:${port}"))`)).toBeGreaterThan(rules.indexOf("(allow network*)"));
    // A command with no network is refused all of it anyway.
    expect(seatbeltProfile({ hidden: 1, shown: 0, network: false, taken: [4317] })).not.toContain("4317");
  });
});

describe.skipIf(!isolated)("inside the sandbox", () => {
  let data: string;
  let outside: string;
  let ws: Workspace;
  let sandbox: Sandbox;

  beforeAll(async () => {
    // Laid out like the app's data folder: settings and other runs beside this run's copy. It is made next to
    // the code and not in the temporary folder, which is emptied inside the sandbox whatever is hidden.
    data = await mkdtemp(path.join(process.cwd(), ".sandbox-test-"));
    outside = await mkdtemp(path.join(tmpdir(), "ensemble-elsewhere-"));
    await writeFile(path.join(data, "settings.json"), '{"ollamaApiKey":"sk-do-not-leak"}');
    await mkdir(path.join(data, "runs", "other", "workspace"), { recursive: true });
    await writeFile(path.join(data, "runs", "other", "workspace", "private.txt"), "another run");
    await writeFile(path.join(outside, "keep.txt"), "untouched");
    sandbox = await detectSandbox({ hide: [data] });
    ws = await Workspace.open(path.join(data, "runs", "this", "workspace"), { sandbox });
    await ws.write([{ path: "src/a.js", content: "module.exports = 1;\n" }]);
  });
  afterAll(() => rm(data, { recursive: true, force: true }));

  it.skipIf(!mac)("hands the macOS sandbox its folders as parameters, never as part of the rules", () => {
    const { file, args } = sandbox.wrap({ command: "true", workspace: ws.root, home: "/private/tmp/h", network: false });
    expect(file).toBe("/usr/bin/sandbox-exec");
    expect(args[0]).toBe("-p");
    expect(args[1]).not.toContain(ws.root);
    expect(args[1]).not.toContain(data);
    expect(args).toContain(`WORKSPACE=${ws.root}`);
    // The data folder is hidden, by name or by a folder it is inside of. Every home folder is.
    const hiddenFolders = args.filter((arg) => /^HIDE_\d+=/.test(arg)).map((arg) => arg.slice(arg.indexOf("=") + 1));
    expect(hiddenFolders.some((folder) => realpathSync(data) === folder || realpathSync(data).startsWith(`${folder}/`))).toBe(true);
    expect(hiddenFolders).toContain("/Users");
  });

  it.skipIf(!linux)("empties the hidden folders before it lets the run's copy back in", () => {
    const { args } = sandbox.wrap({ command: "true", workspace: ws.root, home: "/tmp/h", network: false });
    const at = (...pair: string[]): number => args.findIndex((_, i) => pair.every((word, j) => args[i + j] === word));
    const hidden = at("--tmpfs", data);
    expect(hidden).toBeGreaterThan(at("--ro-bind", "/", "/"));
    expect(at("--tmpfs", realpathSync(homedir()))).toBeGreaterThan(-1);
    expect(at("--bind", ws.root, ws.root)).toBeGreaterThan(hidden);
    // Other people's home folders and other disks as well, each before what is inside of it.
    for (const dir of ["/home", "/root", "/mnt", "/media"]) if (existsSync(dir)) expect(at("--tmpfs", dir), dir).toBeGreaterThan(-1);
    const emptied = args.flatMap((arg, i) => (args[i - 1] === "--tmpfs" ? [arg] : []));
    expect(emptied.filter((dir, i) => emptied.slice(0, i).some((earlier) => earlier.startsWith(`${dir}/`)))).toEqual([]);
    expect(args).not.toContain("--share-net");
    expect(sandbox.wrap({ command: "true", workspace: ws.root, home: "/tmp/h", network: true }).args).toContain("--share-net");
  });

  it("lets a command read and change the run's own copy", async () => {
    const result = await ws.run("cat src/a.js && echo made > made.txt && cat made.txt", 20_000);
    expect(result).toMatchObject({ exitCode: 0, sandbox: probe.status.kind });
    expect(result.outputTail).toContain("module.exports = 1;");
    expect(await ws.read("made.txt")).toBe("made\n");
  });

  it("hides the app's settings and every other run", async () => {
    const result = await ws.run(`cat "${data}/settings.json" 2>/dev/null; cat "${data}/runs/other/workspace/private.txt" 2>/dev/null; echo "runs: $(ls "${data}/runs" 2>/dev/null)"`, 20_000);
    expect(result.outputTail).not.toContain("sk-do-not-leak");
    expect(result.outputTail).not.toContain("another run");
    // On Linux only this run exists in there. On macOS the folder cannot be listed at all.
    expect(result.outputTail.trim()).toBe(linux ? "runs: this" : "runs:");
  });

  it("hides the home folder, except folders of programs on PATH", async () => {
    // A home folder made for the test, so the result does not depend on what this machine's own holds.
    const home = `${data}-home`;
    await mkdir(path.join(home, ".ssh"), { recursive: true });
    await mkdir(path.join(home, ".config", "tool"), { recursive: true });
    await mkdir(path.join(home, "tools", "bin"), { recursive: true });
    await writeFile(path.join(home, ".ssh", "id_test"), "PRIVATE KEY do-not-leak");
    await writeFile(path.join(home, ".npmrc"), "//registry.example/:_authToken=do-not-leak");
    await writeFile(path.join(home, ".config", "tool", "token"), "do-not-leak");
    await writeFile(path.join(home, "tools", "bin", "hello-tool"), "#!/bin/sh\necho hello from a tool in the home folder\n", { mode: 0o755 });
    const saved = { HOME: process.env["HOME"], PATH: process.env["PATH"] };
    process.env["HOME"] = home;
    process.env["PATH"] = `${path.join(home, "tools", "bin")}:${saved.PATH ?? ""}`;
    try {
      const fenced = await detectSandbox();
      expect(fenced.status.kind).toBe(probe.status.kind);
      const there = await Workspace.open(path.join(data, "runs", "home-check", "workspace"), { sandbox: fenced });
      // On Linux only the way down to the folder on PATH is there. On macOS the home folder cannot be listed.
      const listing = await there.run(`ls -A "${home}" 2>/dev/null`, 20_000);
      expect(listing.outputTail.trim()).toBe(linux ? "tools" : "");
      const result = await there.run(`cat "${home}/.ssh/id_test" "${home}/.npmrc" "${home}/.config/tool/token" 2>/dev/null; hello-tool; echo x > "${home}/tools/bin/planted" 2>&1`, 20_000);
      expect(result.outputTail).not.toContain("do-not-leak");
      // The folder on PATH still works, and cannot be written to.
      expect(result.outputTail).toContain("hello from a tool in the home folder");
      expect(result.outputTail).toMatch(/Read-only file system|Operation not permitted/);
      expect(await readdir(path.join(home, "tools", "bin"))).toEqual(["hello-tool"]);
    } finally {
      process.env["HOME"] = saved.HOME;
      process.env["PATH"] = saved.PATH;
      await rm(home, { recursive: true, force: true });
    }
  });

  it("shows where a language's tools were installed under the home folder, to read and not to change", async () => {
    // Rust's installer keeps the compiler under the home folder, and so do the tools that manage versions of
    // Python, Ruby and Java. A command's own home folder is an empty one, so it is told where they are.
    const home = `${data}-toolchains`;
    await mkdir(path.join(home, ".rustup", "toolchains", "stable", "bin"), { recursive: true });
    await mkdir(path.join(home, ".ssh"), { recursive: true });
    await writeFile(path.join(home, ".rustup", "toolchains", "stable", "bin", "rustc-stand-in"), "#!/bin/sh\necho a compiler kept under the home folder\n", { mode: 0o755 });
    await writeFile(path.join(home, ".ssh", "id_test"), "PRIVATE KEY do-not-leak");
    expect(toolchainsOf({}, home)).toEqual({ RUSTUP_HOME: path.join(home, ".rustup") });
    // A machine that says where they are is taken at its word, and so is one that says where a language is.
    const elsewhere = toolchainsOf({ RUSTUP_HOME: path.join(home, ".rustup"), JAVA_HOME: "/usr/lib/jvm/x", GOROOT: " ", ENSEMBLE_TEST_SECRET: "do-not-leak" }, path.join(home, "nobody"));
    expect(elsewhere).toEqual({ RUSTUP_HOME: path.join(home, ".rustup"), JAVA_HOME: "/usr/lib/jvm/x" });

    const saved = { HOME: process.env["HOME"], RUSTUP_HOME: process.env["RUSTUP_HOME"] };
    process.env["HOME"] = home;
    delete process.env["RUSTUP_HOME"];
    try {
      const fenced = await detectSandbox();
      const there = await Workspace.open(path.join(data, "runs", "toolchain-check", "workspace"), { sandbox: fenced });
      const tool = `"${home}/.rustup/toolchains/stable/bin/rustc-stand-in"`;
      const result = await there.run(`${tool}; cat "${home}/.ssh/id_test" 2>/dev/null; echo x > "${home}/.rustup/planted" 2>&1; echo done`, 20_000);
      expect(result.outputTail).toContain("a compiler kept under the home folder");
      expect(result.outputTail).not.toContain("do-not-leak");
      expect(result.outputTail).toMatch(/Read-only file system|Operation not permitted/);
      expect(await readdir(path.join(home, ".rustup"))).toEqual(["toolchains"]);
    } finally {
      process.env["HOME"] = saved.HOME;
      if (saved.RUSTUP_HOME !== undefined) process.env["RUSTUP_HOME"] = saved.RUSTUP_HOME;
      await rm(home, { recursive: true, force: true });
    }
  });

  it.skipIf(!linux)("shows a copy of the project at the project's own path, with the project itself out of sight", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ensemble-copy-"));
    try {
      const copy = await ws.copyTo(path.join(dir, "project"));
      expect(copy.root).not.toBe(ws.root);
      await copy.write([{ path: "src/a.js", content: "module.exports = 2;\n" }]);
      const { args, root } = sandbox.wrap({ command: "true", workspace: copy.root, home: "/tmp/h", network: false, seenAt: ws.root });
      expect(root).toBe(ws.root);
      const at = (...words: string[]): number => args.findIndex((_, i) => words.every((word, j) => args[i + j] === word));
      // The copy is put where the project is, after the folder that holds every run has been emptied.
      expect(at("--bind", copy.root, ws.root)).toBeGreaterThan(at("--tmpfs", data));
      expect(at("--chdir", ws.root)).toBeGreaterThan(-1);
      expect(at("--bind", ws.root, ws.root)).toBe(-1);

      // What a command there reads is the copy, what it writes lands in the copy, and it is told the project's path.
      const result = await copy.run("pwd; cat src/a.js; echo made > made-in-the-copy.txt", 20_000);
      expect(result.exitCode).toBe(0);
      expect(result.outputTail.trim().split("\n")).toEqual([ws.root, "module.exports = 2;"]);
      expect(await copy.read("made-in-the-copy.txt")).toBe("made\n");
      expect(await ws.read("made-in-the-copy.txt")).toBeNull();
      expect(await ws.read("src/a.js")).toBe("module.exports = 1;\n");
      // A copy of the copy stands for the same project.
      const second = await copy.copyTo(path.join(dir, "second"));
      expect((await second.run("pwd", 20_000)).outputTail.trim()).toBe(ws.root);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("cannot change anything outside the copy", async () => {
    const result = await ws.run(`echo changed > "${outside}/keep.txt"; touch /etc/ensemble-was-here; echo x > /usr/bin/ensemble-was-here; true`, 20_000);
    expect(result.exitCode).toBe(0);
    expect(await readdir(outside)).toEqual(["keep.txt"]);
    const kept = await Workspace.open(outside);
    expect(await kept.read("keep.txt")).toBe("untouched");
    expect(result.outputTail).toMatch(/Read-only file system|No such file or directory|Operation not permitted/);
  });

  it.skipIf(!mac)("cannot see other programs or what they were started with", async () => {
    process.env["ENSEMBLE_TEST_SECRET"] = "do-not-leak-through-ps";
    try {
      const result = await ws.run(`ps eww -p ${process.pid} 2>&1; ps -axo pid,command 2>&1 | head -5; echo looked`, 20_000);
      expect(result.outputTail).toContain("looked");
      expect(result.outputTail).not.toContain("do-not-leak-through-ps");
      expect(result.outputTail).not.toContain("vitest");
    } finally {
      delete process.env["ENSEMBLE_TEST_SECRET"];
    }
  });

  it.skipIf(!mac)("cannot run a program that would make it the administrator", async () => {
    const result = await ws.run("sudo -n id -u 2>&1; echo tried", 20_000);
    expect(result.outputTail).toContain("tried");
    expect(result.outputTail.trim().split("\n")).not.toContain("0");
  });

  it.skipIf(!linux)("cannot read the app's own environment through /proc", async () => {
    process.env["ENSEMBLE_TEST_SECRET"] = "do-not-leak-through-proc";
    try {
      const result = await ws.run("cat /proc/[0-9]*/environ 2>/dev/null | tr '\\0' '\\n' | grep -c ENSEMBLE_TEST_SECRET; ls -d /proc/[0-9]* | wc -l", 20_000);
      const [found, processes] = result.outputTail.trim().split("\n");
      expect(found).toBe("0");
      // Only the command's own handful of processes exist in there.
      expect(Number(processes)).toBeLessThan(10);
    } finally {
      delete process.env["ENSEMBLE_TEST_SECRET"];
    }
  });

  describe("the network", () => {
    const server = createServer((_, res) => res.end("reached"));
    let fetchIt: string;
    beforeAll(async () => {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address() as AddressInfo;
      fetchIt = `node -e "fetch('http://127.0.0.1:${port}').then(r => r.text()).then(t => console.log('got ' + t), e => console.log('blocked ' + (e.cause && e.cause.code)))"`;
    });
    afterAll(() => void server.close());

    it("is cut off for tests", async () => {
      const result = await ws.run(fetchIt, 30_000);
      expect(result.outputTail).toContain("blocked");
      expect(result.outputTail).not.toContain("got reached");
    });

    const own = `node -e "const s = require('http').createServer((q, r) => r.end('own')).listen(0, '127.0.0.1', () => fetch('http://127.0.0.1:' + s.address().port).then(r => r.text()).then(t => { console.log('got ' + t); s.close(); }))"`;

    it("is there for the command that installs a project, on macOS without what was already listening", async () => {
      const result = await ws.run(fetchIt, 30_000, { network: true });
      expect(result.outputTail).toContain(mac ? "blocked" : "got reached");
      expect((await ws.run(own, 30_000, { network: true })).outputTail).toContain("got own");
    });

    it.skipIf(!linux)("still lets tests talk to a server they start themselves", async () => {
      const result = await ws.run(own, 30_000);
      expect(result.outputTail).toContain("got own");
    });

    it.skipIf(!mac)("on macOS, where there is no private network to give them, tests cannot open a port either", async () => {
      const result = await ws.run(`${own} 2>&1`, 30_000);
      expect(result.outputTail).not.toContain("got own");
      expect(result.outputTail).toMatch(/EPERM|not permitted/);
    });

    it.skipIf(!mac)("gives macOS programs that ask the system for a temporary folder the command's own", async () => {
      const result = await ws.run('f=$(mktemp) && echo made-here > "$f" && cat "$f" && echo "$f" && d=$(mktemp -d -t build) && echo "$d"', 30_000);
      const [said, file, folder] = result.outputTail.trim().split("\n");
      expect(said).toBe("made-here");
      // Inside the scratch home, not in the folder every program of the account shares.
      expect(file).toMatch(/\/ensemble-home-[^/]+\/\.tmp\/+tmp\./);
      expect(folder).toMatch(/\/ensemble-home-[^/]+\/\.tmp\/+build\./);
    });

    it("lets a command talk to itself over a socket file in its own temporary folder", async () => {
      const viaSocket = `node -e "const p = require('path').join(require('os').tmpdir(), 't.sock'); const s = require('net').createServer((c) => c.end('over-a-socket')).listen(p, () => require('net').connect(p).on('data', (d) => { console.log('got ' + d); s.close(); }))"`;
      const result = await ws.run(`${viaSocket} 2>&1`, 30_000);
      expect(result.outputTail).toContain("got over-a-socket");
    });

    it("keeps another program's socket file out of reach, even while installing", async () => {
      // What a key agent or a container engine is: a program listening on a socket file somewhere on the machine.
      const agent = createNetServer((connection) => connection.end("the-agent-answered"));
      const socketFile = path.join(outside, "agent.sock");
      await new Promise<void>((resolve) => agent.listen(socketFile, resolve));
      try {
        const reach = `node -e "require('net').connect('${socketFile}').on('data', (d) => console.log('got ' + d)).on('error', (e) => console.log('refused ' + e.code))"`;
        for (const network of [false, true]) {
          const result = await ws.run(reach, 30_000, { network });
          expect(result.outputTail, `network ${network}`).toContain("refused");
          expect(result.outputTail, `network ${network}`).not.toContain("the-agent-answered");
        }
      } finally {
        agent.close();
      }
    });
  });

  it.skipIf(!linux)("has no privileges and cannot make further namespaces", async () => {
    const result = await ws.run("mount -t tmpfs none /mnt 2>&1; unshare --user true 2>&1; echo done", 20_000);
    const lines = result.outputTail.trim().split("\n");
    expect(lines.at(-1)).toBe("done");
    // One refusal for the mount, and one for the namespace where this machine's bubblewrap can forbid those.
    const forbidsNamespaces = sandbox.wrap({ command: "true", workspace: ws.root, home: "/tmp/h", network: false }).args.includes("--disable-userns");
    expect(lines.slice(0, -1).filter((line) => /denied|not permitted|No space left|superuser/i.test(line))).toHaveLength(forbidsNamespaces ? 2 : 1);
  });

  it.skipIf(!linux)("marks the command as the first thing to end when memory runs out", async () => {
    const result = await ws.run("cat /proc/self/oom_score_adj", 20_000);
    expect(result.outputTail.trim()).toBe("1000");
    // The mark is the command's own: this process, which stands in for the app, keeps its score.
    expect(readFileSync("/proc/self/oom_score_adj", "utf8").trim()).not.toBe("1000");
  });

  // On a Mac the limit is a share of what the whole account may have, so this fills most of it for a moment.
  // That is fine on a machine made for tests and unkind on someone's own.
  it.skipIf(!mac || process.env["CI"] === undefined)("on macOS, stops a command that starts processes without end", async () => {
    const result = await ws.run("i=0; while [ $i -lt 2500 ]; do sleep 30 & i=$((i+1)); done; echo every-one-started", 60_000);
    expect(result.outputTail).not.toContain("every-one-started");
    expect((await ws.run("echo fine", 20_000)).outputTail.trim()).toBe("fine");
  }, 90_000);

  it.skipIf(!linux)("stops a command that starts processes without end", async (context) => {
    const limited = sandbox.wrap({ command: "true", workspace: ws.root, home: "/tmp/h", network: false }).args.includes("prlimit");
    // The kernel does not hold the administrator to this limit, so it shows only for an ordinary account.
    if (!limited || process.getuid?.() === 0) return context.skip();
    const result = await ws.run(`i=0; while [ $i -lt ${MAX_PROCESSES + 2000} ]; do sleep 30 & i=$((i+1)); done; echo every-one-started`, 60_000);
    expect(result.outputTail).not.toContain("every-one-started");
    expect(result.exitCode).not.toBe(0);
    // And the next command still runs: nothing of the first is left behind.
    expect((await ws.run("echo fine", 20_000)).outputTail.trim()).toBe("fine");
  }, 90_000);

  it("stops all of a command that is stopped as it begins, whatever of it is there by then", async () => {
    const began = Date.now();
    let next = 0;
    const some = async (): Promise<void> => {
      while (next < 400) {
        const stop = new AbortController();
        setTimeout(() => stop.abort(), ((next++ * 7) % 60) / 2);
        await ws.run("sleep 600", 600_000, { signal: stop.signal });
      }
    };
    // One of a hundred went on inside when the sandbox had a session of its own, and nothing after it was ever run.
    await Promise.all(Array.from({ length: 6 }, some));
    expect(Date.now() - began).toBeLessThan(50_000);
  }, 60_000);

  it("lets a command end all that it started by the group they are in, and goes by how it ends itself", async () => {
    // As scripts do that start a server for their tests.
    const ended = await ws.run("sleep 600 & trap '' TERM; kill 0; wait; echo over; exit 3", 30_000);
    expect([ended.exitCode, ended.outputTail]).toEqual([3, "over\n"]);
    // It has no terminal, which is how it stays without a say in this one.
    expect((await ws.run("(echo x > /dev/tty) 2>/dev/null || echo none", 30_000)).outputTail).toBe("none\n");
  });

  it("stops everything the command started when it runs out of time", async () => {
    const result = await ws.run("sleep 31337 & sleep 31337", 400);
    expect(result.timedOut).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    let left = "";
    try {
      left = execFileSync("pgrep", ["-f", "sleep 31337"], { encoding: "utf8" });
    } catch {
      // pgrep exits 1 when nothing matches
    }
    expect(left.trim()).toBe("");
  });
});
