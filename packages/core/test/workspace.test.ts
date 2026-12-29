import { chmod, mkdir, mkdtemp, readdir, readlink, rm, stat, statfs, symlink, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Workspace, extractJson, isSafeRelativePath, parseArtifact } from "../src/index.js";
import { tempWorkspace } from "./helpers.js";

describe("workspace", () => {
  it("accepts only normalized relative paths", () => {
    expect(isSafeRelativePath("src/a.ts")).toBe(true);
    for (const bad of ["../a", "src/../../a", "/etc/passwd", "a//b", "./a", "C:/a", "a\\b", ".git/config", ""]) {
      expect(isSafeRelativePath(bad), bad).toBe(false);
    }
  });

  it("refuses to write outside the root", async () => {
    const ws = await tempWorkspace();
    await expect(ws.write([{ path: "../escape.txt", content: "x" }])).rejects.toThrow(/unsafe path/);
  });

  it("refuses to write through a symlinked directory", async () => {
    const ws = await tempWorkspace();
    const outside = await mkdtemp(path.join(tmpdir(), "ensemble-outside-"));
    await symlink(outside, path.join(ws.root, "link"));
    await expect(ws.write([{ path: "link/escape.txt", content: "x" }])).rejects.toThrow(/leaves the workspace/);
  });

  it("refuses to overwrite a symlinked file", async () => {
    const ws = await tempWorkspace();
    const outside = await mkdtemp(path.join(tmpdir(), "ensemble-outside-"));
    await symlink(path.join(outside, "target.txt"), path.join(ws.root, "file.txt"));
    await expect(ws.write([{ path: "file.txt", content: "x" }])).rejects.toThrow(/refusing to follow a link/);
  });

  it("gives commands a home folder outside the repository", async () => {
    const ws = await tempWorkspace();
    const result = await ws.run('mkdir -p "$HOME/.cache" && touch "$HOME/.cache/log" && echo "home=$HOME"', 5_000);
    expect(result.exitCode).toBe(0);
    expect(result.outputTail).not.toContain(`home=${ws.root}`);
    expect(result.outputTail).not.toContain(`home=${process.env["HOME"]}\n`);
    expect(await ws.list()).toEqual([]);
  });

  it("runs commands without the host's environment", async () => {
    process.env["ENSEMBLE_TEST_SECRET"] = "do-not-leak";
    const ws = await tempWorkspace();
    const result = await ws.run('echo "secret=[$ENSEMBLE_TEST_SECRET]"', 10_000);
    delete process.env["ENSEMBLE_TEST_SECRET"];
    expect(result.exitCode).toBe(0);
    expect(result.outputTail).toContain("secret=[]");
  });

  it("is told what a project's tools need and what is no part of its source, and tells every copy the same", async () => {
    const ws = await tempWorkspace();
    await ws.write([
      { path: "src/app.py", content: "" },
      { path: "src/app.log", content: "" },
      { path: "src/top/kept.py", content: "" },
      { path: "target/debug/app", content: "" },
      { path: "top/made.txt", content: "" },
    ]);
    expect(await ws.list()).toEqual(["src/app.log", "src/app.py", "src/top/kept.py", "target/debug/app", "top/made.txt"]);
    // Written the way a .gitignore writes its plain names: a name anywhere, a name at the top only, an ending.
    ws.configure({ env: { TOOL_HOME: "{root}/.tool-home", PLAIN: "as it is", TOOL_CACHE: "{home}/.cache" }, ignore: ["target", "/top", "*.log"] });
    expect(await ws.list()).toEqual(["src/app.py", "src/top/kept.py"]);
    for (const left of ["target/debug/app", "top/made.txt", "src/app.log", "node_modules/x/index.js"]) expect(ws.ignores(left), left).toBe(true);
    for (const kept of ["src/app.py", "src/top/kept.py", "targets/a.py"]) expect(ws.ignores(kept), kept).toBe(false);
    // Every command is told, with the folder it runs in put where the setting says {root}.
    const here = await ws.run('echo "home=$TOOL_HOME plain=$PLAIN"; test "$TOOL_CACHE" = "$HOME/.cache" && echo "cache is in the command\'s own home"', 10_000);
    expect(here.outputTail.trim().split("\n")).toEqual([`home=${ws.root}/.tool-home plain=as it is`, "cache is in the command's own home"]);

    const dir = await mkdtemp(path.join(tmpdir(), "ensemble-copy-"));
    const copy = await ws.copyTo(path.join(dir, "project"));
    // What is left out of the source is still copied: it is what a command there needs in order to run.
    expect(await copy.read("target/debug/app")).toBe("");
    expect(await copy.list()).toEqual(["src/app.py", "src/top/kept.py"]);
    expect(copy.ignores("top/made.txt")).toBe(true);
    // A command in the copy is told the folder it finds the project in: the project's own path where the
    // sandbox can show the copy there, and the copy's otherwise.
    const there = await copy.run('echo "home=$TOOL_HOME in=$(pwd)"', 10_000);
    const seen = copy.sandbox.status.kind === "bubblewrap" ? ws.root : copy.root;
    expect(there.outputTail.trim()).toBe(`home=${seen}/.tool-home in=${seen}`);
    await rm(dir, { recursive: true, force: true });
  });

  it("keeps the time each file was last changed when it copies, which is how a build knows what to make again", async () => {
    const ws = await tempWorkspace();
    await ws.write([{ path: "src/lib.rs", content: "pub fn one() {}\n" }, { path: "target/built", content: "from lib.rs\n" }]);
    const source = new Date("2026-03-01T10:00:00Z");
    const built = new Date("2026-03-01T10:05:00Z");
    await utimes(path.join(ws.root, "src/lib.rs"), source, source);
    await utimes(path.join(ws.root, "target/built"), built, built);
    const dir = await mkdtemp(path.join(tmpdir(), "ensemble-copy-"));
    const copy = await ws.copyTo(path.join(dir, "project"));
    expect((await stat(path.join(copy.root, "src/lib.rs"))).mtime).toEqual(source);
    expect((await stat(path.join(copy.root, "target/built"))).mtime).toEqual(built);
    // A file the copy is then given is newer than what was built from the old one.
    await copy.write([{ path: "src/lib.rs", content: "pub fn two() {}\n" }]);
    expect((await stat(path.join(copy.root, "src/lib.rs"))).mtime.getTime()).toBeGreaterThan(built.getTime());
    await rm(dir, { recursive: true, force: true });
  });

  it("copies whatever is there as it is: links, programs, empty folders and names of any kind, but for the harness's own folder", async () => {
    const ws = await tempWorkspace();
    const names = ["-rf", " a b\t.txt", "$(touch pwned)", "größe.js", ".hidden", "a\nb"];
    await ws.write([...names.map((name) => ({ path: name, content: `${name}\n` })), { path: "bin/run.sh", content: "#!/bin/sh\necho it runs\n" }, { path: ".ensemble/events.jsonl", content: "{}\n" }, { path: "src/.ensemble/kept.txt", content: "kept\n" }]);
    await chmod(path.join(ws.root, "bin/run.sh"), 0o755);
    await mkdir(path.join(ws.root, "empty"));
    await symlink("../src", path.join(ws.root, "bin", "to-src"));
    await symlink("/nowhere/at/all", path.join(ws.root, "broken"));
    const dir = await mkdtemp(path.join(tmpdir(), "ensemble-copy-"));
    const copy = await ws.copyTo(path.join(dir, "project"));
    expect(await Promise.all(names.map((name) => copy.read(name)))).toEqual(names.map((name) => `${name}\n`));
    expect((await readdir(copy.root)).sort()).toEqual([...names, "bin", "broken", "empty", "src"].sort());
    expect([await readlink(path.join(copy.root, "bin/to-src")), await readlink(path.join(copy.root, "broken"))]).toEqual(["../src", "/nowhere/at/all"]);
    expect(await copy.read("src/.ensemble/kept.txt")).toBe("kept\n");
    expect((await copy.run("./bin/run.sh", 10_000)).outputTail).toBe("it runs\n");
    // It is a copy: what is done to it is done to nothing else.
    await copy.write([{ path: ".hidden", content: "changed\n" }]);
    expect(await ws.read(".hidden")).toBe(".hidden\n");
    await rm(dir, { recursive: true, force: true });
  });

  it.skipIf(process.platform !== "linux")("has the system's program copy it, which takes a tenth of the time", async () => {
    const [ws, tool] = [await tempWorkspace(), await tempWorkspace()];
    await ws.write([{ path: "src/a.js", content: "a\n" }]);
    // One that says it is done, and has left word that it was asked.
    await tool.write([{ path: "cp", content: '#!/bin/sh\nfor to; do :; done\necho "$@" > "$to/asked.txt"\n' }]);
    await chmod(path.join(tool.root, "cp"), 0o755);
    const dir = await mkdtemp(path.join(tmpdir(), "ensemble-copy-"));
    const usual = process.env["PATH"];
    try {
      process.env["PATH"] = `${tool.root}:${usual}`;
      const copy = await ws.copyTo(path.join(dir, "project"));
      expect(await copy.list()).toEqual(["asked.txt"]);
      expect(await copy.read("asked.txt")).toBe(`-dR --preserve=mode,timestamps --reflink=auto -- src ${copy.root}\n`);
    } finally {
      process.env["PATH"] = usual;
    }
    await rm(dir, { recursive: true, force: true });
  });

  it("copies it with Node alone where the system's program is not there or does not know how", async () => {
    const ws = await tempWorkspace();
    await ws.write([{ path: "src/a.js", content: "export const a = 1;\n" }]);
    await symlink("src/a.js", path.join(ws.root, "link.js"));
    const [dir, old] = [await mkdtemp(path.join(tmpdir(), "ensemble-copy-")), await tempWorkspace()];
    // As an older or a smaller one goes: it does half of it, and then says that it cannot.
    await old.write([{ path: "cp", content: '#!/bin/sh\nfor to; do :; done\nmkdir -p "$to/src" && echo half > "$to/src/a.js" && echo half > "$to/src/b.js"\nexit 1\n' }]);
    await chmod(path.join(old.root, "cp"), 0o755);
    const usual = process.env["PATH"];
    try {
      for (const [n, only] of [`${old.root}:${usual}`, "/nowhere"].entries()) {
        process.env["PATH"] = only;
        const copy = await ws.copyTo(path.join(dir, `project-${n}`));
        expect(await copy.read("src/a.js")).toBe("export const a = 1;\n");
        expect(await readlink(path.join(copy.root, "link.js"))).toBe("src/a.js");
        expect(await copy.list()).toEqual(["src/a.js"]);
      }
    } finally {
      process.env["PATH"] = usual;
    }
    await rm(dir, { recursive: true, force: true });
  });

  it("counts what it wrote, removed and ran, and how large a file is, for whoever keeps a picture of the files", async () => {
    const workspace = await tempWorkspace();
    expect(workspace.changes).toBe(0);
    await workspace.write([{ path: "src/a.js", content: "export const a = 1;\n" }]);
    expect(workspace.changes).toBe(1);
    // Reading and listing change nothing.
    await workspace.read("src/a.js");
    await workspace.list();
    expect(await workspace.stat("src/a.js")).toMatchObject({ size: 20 });
    expect(await workspace.stat("src/nowhere.js")).toBeUndefined();
    expect(await workspace.stat("src")).toBeUndefined();
    expect(workspace.changes).toBe(1);
    // A command may have written anything, so it counts whether it did or not.
    await workspace.run("true", 10_000);
    expect(workspace.changes).toBe(2);
    await workspace.remove(["src/a.js"]);
    expect(workspace.changes).toBe(3);
    // A write that was refused may still have written some of what it was given.
    await expect(workspace.write([{ path: "ok.js", content: "" }, { path: "../outside.js", content: "" }])).rejects.toThrow();
    expect(workspace.changes).toBe(4);
  });

  it("ends a command, and what it started, when it is told to stop", async () => {
    const ws = await tempWorkspace();
    const stop = new AbortController();
    const going = ws.run("(sleep 30; echo late > late.txt) & sleep 30", 60_000, { signal: stop.signal });
    setTimeout(() => stop.abort(), 300);
    const result = await going;
    expect(result.exitCode).not.toBe(0);
    expect(result.timedOut).toBe(false);
    expect(result.durationMs).toBeLessThan(10_000);
    expect(await ws.read("late.txt")).toBeNull();
    // A stop that came before the command began ends it at once.
    const gone = new AbortController();
    gone.abort();
    expect((await ws.run("sleep 30", 60_000, { signal: gone.signal })).durationMs).toBeLessThan(10_000);
  });

  it("kills a command that runs past its timeout", async () => {
    const ws = await tempWorkspace();
    const result = await ws.run("sleep 30", 200);
    expect(result.timedOut).toBe(true);
    expect(result.durationMs).toBeLessThan(5_000);
  });
});

describe("reading model replies", () => {
  it("finds JSON in a code fence or inside prose", () => {
    expect(extractJson('Here you go:\n```json\n{"a":1}\n```\nDone.')).toEqual({ ok: true, value: { a: 1 } });
    expect(extractJson('Sure. {"a":1} Hope that helps.')).toEqual({ ok: true, value: { a: 1 } });
    expect(extractJson("no json here").ok).toBe(false);
  });

  it("reads a reply with a closing bracket too many, and leaves the brackets in its strings alone", () => {
    // As a model wrote it three times in a row, told each time that its reply was not valid JSON.
    expect(extractJson('{"use_tools": [{"tool": "run", "command": "echo \\"a[0]}\\" ]"]}]}')).toEqual({ ok: true, value: { use_tools: [{ tool: "run", command: 'echo "a[0]}" ]' }] } });
    // The same slip in every item of a list, in a fence, and at the very end.
    expect(extractJson('```json\n{"list": [{"a": 1]}, {"a": 2]}]}\n```')).toEqual({ ok: true, value: { list: [{ a: 1 }, { a: 2 }] } });
    expect(extractJson('{"a": {"b": 1}}}')).toEqual({ ok: true, value: { a: { b: 1 } } });
  });

  it("does not guess at what a reply is missing", () => {
    // Cut off after its first file, a closing brace left out, a quote inside a string, and an object that ends too soon.
    const missing = ['{"files": [{"path": "a.js"}', '{"files": [{"path": "a.js"], "summary": "s"}', '{"summary": "it says "no"]"}', '{"files": []}, "summary": "s"}'];
    expect(missing.map((reply) => extractJson(reply).ok)).toEqual([false, false, false, false]);
  });

  it("says what is wrong with the object, not with the fence or the words around it", () => {
    for (const reply of ['```json\n{"summary": "it says "no""}\n```', 'Here it is: {"summary": "it says "no""}']) {
      const read = extractJson(reply);
      expect(read.ok ? "" : read.error).toMatch(/^reply is not valid JSON \(Expected ',' or '\}' after property value in JSON at position 22 /);
    }
    // Nor with a fence that is part of the object.
    const broken = extractJson('{"content": "# Start\\n```\\nnpm start\\n```\\n" "more": 1}');
    expect(broken.ok ? "" : broken.error).toMatch(/^reply is not valid JSON \(Expected ',' or '\}' after property value in JSON at position 45 /);
  });

  it("reads a file whose lines were put into a string as they are", () => {
    // As a model wrote it three times in one run. A line break can mean nothing else there.
    const content = 'import click\n\n\ndef test_prompt():\n\treturn "a \\"b\\" \\\\ c"\n';
    const reply = `{\n  "files": [{ "path": "a.py", "content": "import click\n\n\ndef test_prompt():\n\treturn \\"a \\\\\\"b\\\\\\" \\\\\\\\ c\\"\n" }]\n}`;
    expect(extractJson(reply)).toEqual({ ok: true, value: { files: [{ path: "a.py", content }] } });
    expect(extractJson(`Here it is:\n\`\`\`json\n${reply}\n\`\`\``)).toEqual({ ok: true, value: { files: [{ path: "a.py", content }] } });
    // With a closing bracket too many as well.
    expect(extractJson('{"a": [{"b": "1\n2"}]}]}')).toEqual({ ok: true, value: { a: [{ b: "1\n2" }] } });
    // A string that is not closed is not guessed at.
    expect(extractJson('{"summary": "one,\n "files": []}').ok).toBe(false);
  });

  it("takes an edit in the list of whole files for the edit it is, and nothing else", () => {
    const edit = { path: "a.js", find: "one", replace: "two" };
    const read = (files: unknown, edits?: unknown) => parseArtifact("change_set", JSON.stringify({ taskId: "T-1", summary: "s", files, ...(edits === undefined ? {} : { edits }) }));
    expect(read([{ path: "b.js", content: "b\n" }, edit])).toMatchObject({ ok: true, value: { files: [{ path: "b.js", content: "b\n" }], edits: [edit] } });
    // Beside the ones that stand where they belong, and with an empty text to put in.
    const other = { path: "c.js", find: "x", replace: "" };
    expect(read([other], [edit])).toMatchObject({ ok: true, value: { files: [], edits: [other, edit] } });
    // What is neither a file nor an edit is turned down as it was, and so is an entry that is both.
    expect(read([{ path: "b.js" }])).toMatchObject({ ok: false, errors: ["files.0.content: Invalid input: expected string, received undefined"] });
    expect(read([{ path: "b.js", find: "one" }])).toMatchObject({ ok: false });
    expect(read([{ ...edit, content: "whole" }])).toMatchObject({ ok: true, value: { files: [{ path: "a.js", content: "whole" }], edits: [] } });
    for (const odd of [null, "files", { files: "all" }, { files: [null] }]) expect(parseArtifact("change_set", JSON.stringify(odd)).ok).toBe(false);
  });

  it("reports schema errors with their path", () => {
    const parsed = parseArtifact("review", JSON.stringify({ verdict: "request_changes", findings: [] }));
    expect(parsed).toEqual({
      ok: false,
      errors: ["request_changes needs at least one finding the developer can act on"],
    });
    const wrongType = parseArtifact("change_set", JSON.stringify({ taskId: "T-1", summary: "s", files: [{ path: "../x", content: "" }] }));
    expect(wrongType.ok ? [] : wrongType.errors).toEqual([
      "files.0.path: must be a normalized relative path inside the workspace",
    ]);
  });

  describe("the disk", () => {
    const freeNow = async (dir: string): Promise<number> => {
      const s = await statfs(dir);
      return s.bavail * s.bsize;
    };

    it("starts no command when it is nearly full", async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "ensemble-disk-"));
      const ws = await Workspace.open(dir, { diskFloorBytes: (await freeNow(dir)) + 1_000_000_000 });
      const result = await ws.run("echo ran > proof.txt", 10_000);
      expect(result).toMatchObject({ exitCode: null, timedOut: false, stoppedFor: "disk" });
      expect(result.outputTail).toMatch(/^Not run: the disk has [\d.]+ GB free/);
      expect(await ws.list()).not.toContain("proof.txt");
    });

    it("ends a command that is filling it", async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "ensemble-disk-"));
      // The floor sits 150 MB under what is free now; the command writes 20 MB at a time, up to 1.6 GB.
      const ws = await Workspace.open(dir, { diskFloorBytes: (await freeNow(dir)) - 150_000_000, diskCheckMs: 100 });
      const result = await ws.run("i=0; while [ $i -lt 80 ]; do head -c 20000000 /dev/zero > fill-$i.bin; sleep 0.1; i=$((i+1)); done; echo wrote-it-all", 120_000);
      expect(result.stoppedFor).toBe("disk");
      expect(result.timedOut).toBe(false);
      expect(result.outputTail).not.toContain("wrote-it-all");
      expect(result.outputTail).toContain("Stopped by the harness: the disk had less than");
      const written = (await ws.list()).filter((file) => file.startsWith("fill-")).length;
      expect(written).toBeGreaterThan(5);
      expect(written).toBeLessThan(40);
      await rm(dir, { recursive: true, force: true });
    }, 120_000);

    it("leaves an ordinary command alone", async () => {
      const ws = await Workspace.open(await mkdtemp(path.join(tmpdir(), "ensemble-disk-")));
      const result = await ws.run("echo fine", 10_000);
      expect(result.stoppedFor).toBeUndefined();
      expect(result.outputTail.trim()).toBe("fine");
    });
  });
});
