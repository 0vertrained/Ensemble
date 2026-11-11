import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_PROCESSES, SandboxRequiredError, Workspace, detectSandbox, parseSandboxMode, type Sandbox } from "../src/index.js";

const probe = await detectSandbox();
const isolated = probe.status.kind === "bubblewrap";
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
    const saved = process.env["PATH"];
    // An empty PATH is a machine without bubblewrap.
    process.env["PATH"] = await mkdtemp(path.join(tmpdir(), "ensemble-empty-path-"));
    let sandbox: Sandbox;
    try {
      sandbox = await detectSandbox({ mode: "required" });
    } finally {
      process.env["PATH"] = saved;
    }
    expect(sandbox.status).toMatchObject({ kind: "none", refuses: true });
    const ws = await Workspace.open(await mkdtemp(path.join(tmpdir(), "ensemble-required-")), { sandbox });
    await expect(ws.run("echo should-not-run", 10_000)).rejects.toThrow(SandboxRequiredError);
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

  it("empties the hidden folders before it lets the run's copy back in", () => {
    const { args } = sandbox.wrap({ command: "true", workspace: ws.root, home: "/tmp/h", network: false });
    const at = (...pair: string[]): number => args.findIndex((_, i) => pair.every((word, j) => args[i + j] === word));
    const hidden = at("--tmpfs", data);
    expect(hidden).toBeGreaterThan(at("--ro-bind", "/", "/"));
    expect(at("--tmpfs", realpathSync(homedir()))).toBeGreaterThan(-1);
    expect(at("--bind", ws.root, ws.root)).toBeGreaterThan(hidden);
    expect(args).not.toContain("--share-net");
    expect(sandbox.wrap({ command: "true", workspace: ws.root, home: "/tmp/h", network: true }).args).toContain("--share-net");
  });

  it("lets a command read and change the run's own copy", async () => {
    const result = await ws.run("cat src/a.js && echo made > made.txt && cat made.txt", 20_000);
    expect(result).toMatchObject({ exitCode: 0, sandbox: "bubblewrap" });
    expect(result.outputTail).toContain("module.exports = 1;");
    expect(await ws.read("made.txt")).toBe("made\n");
  });

  it("hides the app's settings and every other run", async () => {
    const result = await ws.run(`cat "${data}/settings.json" 2>/dev/null; cat "${data}/runs/other/workspace/private.txt" 2>/dev/null; echo "runs: $(ls "${data}/runs")"`, 20_000);
    expect(result.outputTail).not.toContain("sk-do-not-leak");
    expect(result.outputTail).not.toContain("another run");
    // Only this run exists in there.
    expect(result.outputTail.trim()).toBe("runs: this");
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
      expect(fenced.status.kind).toBe("bubblewrap");
      const there = await Workspace.open(path.join(data, "runs", "home-check", "workspace"), { sandbox: fenced });
      const result = await there.run(`ls -A "${home}"; cat "${home}/.ssh/id_test" "${home}/.npmrc" "${home}/.config/tool/token" 2>/dev/null; hello-tool; echo x > "${home}/tools/bin/planted" 2>&1`, 20_000);
      const lines = result.outputTail.trim().split("\n");
      // Only the way down to the folder on PATH is there, and that folder cannot be written to.
      expect(lines[0]).toBe("tools");
      expect(result.outputTail).not.toContain("do-not-leak");
      expect(result.outputTail).toContain("hello from a tool in the home folder");
      expect(result.outputTail).toMatch(/Read-only file system/);
      expect(await readdir(path.join(home, "tools", "bin"))).toEqual(["hello-tool"]);
    } finally {
      process.env["HOME"] = saved.HOME;
      process.env["PATH"] = saved.PATH;
      await rm(home, { recursive: true, force: true });
    }
  });

  it("cannot change anything outside the copy", async () => {
    const result = await ws.run(`echo changed > "${outside}/keep.txt"; touch /etc/ensemble-was-here; echo x > /usr/bin/ensemble-was-here; true`, 20_000);
    expect(result.exitCode).toBe(0);
    expect(await readdir(outside)).toEqual(["keep.txt"]);
    const kept = await Workspace.open(outside);
    expect(await kept.read("keep.txt")).toBe("untouched");
    expect(result.outputTail).toMatch(/Read-only file system|No such file or directory/);
  });

  it("cannot read the app's own environment through /proc", async () => {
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

    it("is there for the command that installs a project", async () => {
      const result = await ws.run(fetchIt, 30_000, { network: true });
      expect(result.outputTail).toContain("got reached");
    });

    it("still lets tests talk to a server they start themselves", async () => {
      const own = `node -e "const s = require('http').createServer((q, r) => r.end('own')).listen(0, '127.0.0.1', () => fetch('http://127.0.0.1:' + s.address().port).then(r => r.text()).then(t => { console.log('got ' + t); s.close(); }))"`;
      const result = await ws.run(own, 30_000);
      expect(result.outputTail).toContain("got own");
    });
  });

  it("has no privileges and cannot make further namespaces", async () => {
    const result = await ws.run("mount -t tmpfs none /mnt 2>&1; unshare --user true 2>&1; echo done", 20_000);
    const lines = result.outputTail.trim().split("\n");
    expect(lines.at(-1)).toBe("done");
    // One refusal for the mount, and one for the namespace where this machine's bubblewrap can forbid those.
    const forbidsNamespaces = sandbox.wrap({ command: "true", workspace: ws.root, home: "/tmp/h", network: false }).args.includes("--disable-userns");
    expect(lines.slice(0, -1).filter((line) => /denied|not permitted|No space left|superuser/i.test(line))).toHaveLength(forbidsNamespaces ? 2 : 1);
  });

  it("marks the command as the first thing to end when memory runs out", async () => {
    const result = await ws.run("cat /proc/self/oom_score_adj", 20_000);
    expect(result.outputTail.trim()).toBe("1000");
    // The mark is the command's own: this process, which stands in for the app, keeps its score.
    expect(readFileSync("/proc/self/oom_score_adj", "utf8").trim()).not.toBe("1000");
  });

  it("stops a command that starts processes without end", async (context) => {
    const limited = sandbox.wrap({ command: "true", workspace: ws.root, home: "/tmp/h", network: false }).args.includes("prlimit");
    // The kernel does not hold the administrator to this limit, so it shows only for an ordinary account.
    if (!limited || process.getuid?.() === 0) return context.skip();
    const result = await ws.run(`i=0; while [ $i -lt ${MAX_PROCESSES + 2000} ]; do sleep 30 & i=$((i+1)); done; echo every-one-started`, 60_000);
    expect(result.outputTail).not.toContain("every-one-started");
    expect(result.exitCode).not.toBe(0);
    // And the next command still runs: nothing of the first is left behind.
    expect((await ws.run("echo fine", 20_000)).outputTail.trim()).toBe("fine");
  }, 90_000);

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
