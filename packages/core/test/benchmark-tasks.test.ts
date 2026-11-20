import { execFileSync } from "node:child_process";
import { cp, mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadBenchmark, prepareTask, scoreTask, type LoadedTask, type Workspace } from "../src/index.js";

const root = path.resolve(import.meta.dirname, "../../..");
const tasks = await loadBenchmark(path.join(root, "benchmarks"), root);
const present = async (dir: string) => stat(dir).then(() => true, () => false);
/** Whether this machine has the program a task's tests are run with: python3, go, cargo, or node. */
const runs = (command: string): boolean => {
  const program = command.trim().split(/\s+/)[0] ?? "";
  try {
    execFileSync("sh", ["-c", `command -v ${program}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

async function snapshot(workspace: Workspace): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const file of await workspace.list()) files.set(file, (await workspace.read(file)) ?? "");
  return files;
}

async function score(task: LoadedTask, withSolution: boolean): Promise<boolean[]> {
  const workspace = await prepareTask(task, await mkdtemp(path.join(tmpdir(), `bench-key-${task.task.id}-`)));
  const before = await snapshot(workspace);
  if (withSolution) await cp(path.join(task.dir, "solution"), workspace.root, { recursive: true });
  return (await scoreTask(task, workspace, before)).map((check) => check.passed);
}

/**
 * The answer key is checked by running it. A task is only a fair measure if
 * the starting project fails its hidden checks and a known-good solution
 * passes every one of them.
 */
describe("benchmark tasks", () => {
  it("has tasks, each with a check that the original tests still pass", () => {
    expect(tasks.length).toBeGreaterThanOrEqual(10);
    expect(new Set(tasks.map((t) => t.task.id)).size).toBe(tasks.length);
    for (const { task } of tasks) expect(task.checks[0]?.name, task.id).toMatch(/original tests|own test suite/);
  });

  for (const task of tasks) {
    it(`${task.task.id}: unsolved at the start, solved by the reference solution`, async (context) => {
      // Tasks on another repository are checked by hand; that repository is not part of this one.
      if (!(await present(task.base)) || !(await present(path.join(task.dir, "solution")))) return context.skip();
      // A task in a language this machine has no tools for is checked where it has them. The check on every push does.
      if (!runs(task.task.testCommand)) return context.skip();

      const start = await score(task, false);
      expect(start[0], "the original tests pass before any change").toBe(true);
      expect(start.slice(1).every((passed) => !passed), "every hidden check fails before any change").toBe(true);

      expect(await score(task, true), "the reference solution passes every check").toEqual(start.map(() => true));
    }, 240_000);
  }

  it("never lets a request mention the hidden checks", () => {
    for (const { task } of tasks) expect(`${task.title} ${task.body}`, task.id).not.toMatch(/checks\/|hidden|benchmark/i);
  });
});
