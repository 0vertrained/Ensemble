import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const MAIN = path.join(ROOT, "packages", "cli", "dist", "main.js");

/** Run the built command line in `cwd`, as a person would. */
function ensemble(args: string[], cwd: string): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [MAIN, ...args], { cwd, env: { ...process.env, NO_COLOR: "1" } });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (out += chunk));
    child.on("close", (code) => resolve({ code, out }));
  });
}

async function put(file: string, content: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, "utf8");
}

const SUM = "export const sum = (a, b) => a - b;\n";
const SUM_TEST = `import assert from "node:assert/strict";
import { test } from "node:test";
import { sum } from "../src/sum.js";

test("zero is zero", () => assert.equal(sum(0, 0), 0));
`;
const SUM_CHECK = `import assert from "node:assert/strict";
import { test } from "node:test";
import { sum } from "../src/sum.js";

test("two and two are four", () => assert.equal(sum(2, 2), 4));
`;

/**
 * A folder laid out as this repository is: a small project, and one benchmark task on it whose answer key holds
 * or, with `wrong`, one whose hidden check passes before any change. And a task taken from a public repository
 * that was never fetched.
 */
async function bench(wrong = false): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "ensemble-tasks-cli-"));
  await put(path.join(root, "sums/package.json"), '{ "name": "sums", "type": "module" }\n');
  await put(path.join(root, "sums/src/sum.js"), SUM);
  await put(path.join(root, "sums/test/sum.test.js"), SUM_TEST);
  const task = {
    id: "sums",
    kind: "bugfix",
    title: "sum subtracts",
    body: "sum should add its two numbers.",
    base: "sums",
    testCommand: "node --test",
    testDir: "test/",
    checks: [
      { name: "The original tests still pass", command: "node --test test/sum.test.js" },
      { name: "Two and two are four", command: wrong ? "node --test test/sum.test.js" : "node --test checks/sum.test.js" },
    ],
  };
  await put(path.join(root, "benchmarks/sums/task.json"), JSON.stringify(task));
  await put(path.join(root, "benchmarks/sums/hidden/checks/sum.test.js"), SUM_CHECK);
  await put(path.join(root, "benchmarks/sums/solution/src/sum.js"), "export const sum = (a, b) => a + b;\n");
  const taken = {
    ...task,
    id: "taken",
    base: undefined,
    source: { repo: "someone/sums", base: "a".repeat(40), fix: "b".repeat(40), link: "https://github.com/someone/sums/pull/1", license: "MIT" },
  };
  await put(path.join(root, "benchmarks/taken/task.json"), JSON.stringify(taken));
  return root;
}

describe("the commands that look after the benchmark's tasks", () => {
  it("checks an answer key, says what it came to, and keeps it", async () => {
    const root = await bench();
    const ran = await ensemble(["check-tasks", "--only", "sums", "--out", "keys"], root);
    expect(ran.out).toContain("[sums] holds");
    expect(ran.code).toBe(0);
    const report = JSON.parse(await readFile(path.join(root, "keys", "keys.json"), "utf8"));
    expect(report).toMatchObject({ hold: 1, of: 1, failed: [], keys: [{ id: "sums", status: "checked", holds: true }] });
    expect(await readFile(path.join(root, "keys", "keys.txt"), "utf8")).toMatch(/^Keys {6}1 of 1 hold; 0 do not, 0 could not be installed, 0 were not checked\n\n {2}HOLDS {2}sums: 2 checks, /);
  }, 60_000);

  it("leaves with 1 for a key that does not hold, and for a task from a repository that was not checked", async () => {
    const root = await bench(true);
    const ran = await ensemble(["check-tasks", "--out", "keys"], root);
    expect(ran.code).toBe(1);
    expect(ran.out).toContain(`[sums] does not hold: "Two and two are four" passes before any change, so it cannot tell an answer from none`);
    expect(ran.out).toContain("--     taken (someone/sums): not checked, the project it starts from has not been fetched from someone/sums (see ensemble fetch-tasks)");
    const report = JSON.parse(await readFile(path.join(root, "keys", "keys.json"), "utf8"));
    expect(report.failed).toEqual(["sums", "taken"]);
  }, 60_000);

  it("takes names with * in them, and parts of the work, and says when a name fits nothing", async () => {
    const root = await bench();
    const first = await ensemble(["check-tasks", "--only", "s*,t*", "--share", "1/2", "--out", "keys"], root);
    expect(first.out).toContain("ANSWER KEYS  1 task(s), no model");
    expect(first.out).toContain("[sums] holds");
    const none = await ensemble(["check-tasks", "--only", "nothing*", "--out", "keys"], root);
    expect(none.code).toBe(2);
    expect(none.out).toContain("no benchmark task is named nothing*. Tasks: sums, taken");
  }, 60_000);

  it("fetches only tasks taken from a repository, and says how many are here", async () => {
    const root = await bench();
    const ran = await ensemble(["fetch-tasks", "--only", "sums"], root);
    expect(ran.code).toBe(0);
    expect(ran.out).toContain(`0 of 0 task(s) from public repositories are here, under ${path.join("external", "tasks")}`);
  });
});
