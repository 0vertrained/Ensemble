import { execFileSync } from "node:child_process";
import { stat } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkKey, loadBenchmark } from "../src/index.js";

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

/**
 * The answer key is checked by running it. A task is only a fair measure if
 * the starting project fails its hidden checks and a known-good solution
 * passes every one of them.
 *
 * A task taken from a public repository is checked the same way, but never
 * here: its project's own install step and tests would run on this machine.
 * The workflow named "Check the benchmark's tasks" checks those on GitHub's
 * machines, inside the sandbox.
 */
describe("benchmark tasks", () => {
  it("has tasks, each with a check that the original tests still pass", () => {
    expect(tasks.length).toBeGreaterThanOrEqual(10);
    expect(new Set(tasks.map((t) => t.task.id)).size).toBe(tasks.length);
    for (const { task } of tasks) expect(task.checks[0]?.name, task.id).toMatch(/original tests|own test suite/);
  });

  for (const task of tasks.filter((one) => one.task.source === undefined)) {
    it(`${task.task.id}: unsolved at the start, solved by the reference solution`, async (context) => {
      // Tasks on another repository are checked by hand; that repository is not part of this one.
      if (!(await present(task.base)) || !(await present(task.solution))) return context.skip();
      // A task in a language this machine has no tools for is checked where it has them. The check on every push does.
      if (!runs(task.task.testCommand)) return context.skip();

      const key = await checkKey(task);
      expect(key.status, key.reason).toBe("checked");
      expect(key.start[0]?.passed, "the original tests pass before any change").toBe(true);
      expect(key.problems, "every hidden check fails before any change, and the reference solution passes every one").toEqual([]);
    }, 240_000);
  }

  it("never lets a request mention the hidden checks", () => {
    for (const { task } of tasks) expect(`${task.title} ${task.body}`, task.id).not.toMatch(/checks\/|hidden|benchmark/i);
  });
});
