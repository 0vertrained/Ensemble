/**
 * Whether a benchmark task is a fair measure, found by running its answer key with no model at all.
 *
 * A task is fair when the project's own tests pass as it starts, every other hidden check fails there, and a
 * known answer passes every check. For a task written here the answer is one written with it. For a task
 * taken from a public repository it is the real change, and the hidden checks are the tests that came with
 * that change, so this is also what says the task was taken down right: the right commits, the tests that
 * really changed, and commands that run the tests they name.
 */
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Sandbox } from "../sandbox.js";
import { NEEDS_ISOLATION, answerTask, installTask, keepTests, notHere, prepareTask, scoreTask, type CheckResult, type LoadedTask } from "./benchmark.js";

export interface KeyCheck {
  id: string;
  /** For a task taken from a public repository, the repository. */
  repo?: string;
  /** Whether the key was put to the test, and if not, why. */
  status: "checked" | "skipped" | "setup_failed";
  reason?: string;
  /** Each check on the project as it starts. */
  start: CheckResult[];
  /** Each check with the known answer in place. */
  answered: CheckResult[];
  /** What keeps the task from being a fair measure. Empty when it is one. */
  problems: string[];
  /** Checked, and nothing is wrong with it. */
  holds: boolean;
  durationSec: number;
}

const exists = (target: string): Promise<boolean> =>
  stat(target).then(
    () => true,
    () => false,
  );

/** What is wrong with a task, from its checks before and after the known answer. */
export function keyProblems(loaded: LoadedTask, start: readonly CheckResult[], answered: readonly CheckResult[]): string[] {
  const answer = loaded.task.source === undefined ? "the known answer" : "the real change";
  const problems: string[] = [];
  start.forEach((check, index) => {
    if (index === 0 && !check.passed) problems.push(`"${check.name}" fails before any change, so no answer could pass it`);
    if (index > 0 && check.passed) problems.push(`"${check.name}" passes before any change, so it cannot tell an answer from none`);
  });
  for (const check of answered) if (!check.passed) problems.push(`"${check.name}" fails with ${answer}`);
  return problems;
}

/**
 * Put one task's answer key to the test. The project is installed once, scored as it starts, then scored again
 * with the known answer in place. Its commands run as a benchmark's do, in `sandbox` or the one this machine
 * has, and a task from another project's repository is not run anywhere they cannot be isolated.
 */
export async function checkKey(loaded: LoadedTask, sandbox?: Sandbox): Promise<KeyCheck> {
  const started = Date.now();
  const { task } = loaded;
  const ended = (rest: Omit<KeyCheck, "id" | "repo" | "durationSec" | "start" | "answered" | "problems" | "holds"> & Partial<KeyCheck>): KeyCheck => ({
    id: task.id,
    ...(task.source === undefined ? {} : { repo: task.source.repo }),
    start: [],
    answered: [],
    problems: [],
    holds: false,
    ...rest,
    durationSec: Math.round((Date.now() - started) / 1000),
  });
  if (!(await exists(loaded.base))) return ended({ status: "skipped", reason: notHere(loaded) });
  if (!(await exists(loaded.solution))) return ended({ status: "skipped", reason: "it has no known answer to check it with" });

  const workspace = await prepareTask(loaded, await mkdtemp(path.join(tmpdir(), `ensemble-key-${task.id}-`)), sandbox);
  try {
    if (task.source !== undefined && !workspace.isolated) return ended({ status: "skipped", reason: NEEDS_ISOLATION });
    const { failed } = await installTask(loaded, workspace, 1_500);
    if (failed !== undefined) return ended({ status: "setup_failed", reason: failed });
    const tests = await keepTests(loaded, workspace);
    const start = await scoreTask(loaded, workspace, tests);
    await answerTask(loaded, workspace);
    const answered = await scoreTask(loaded, workspace, tests);
    const problems = keyProblems(loaded, start, answered);
    return ended({ status: "checked", start, answered, problems, holds: problems.length === 0 });
  } finally {
    await workspace.dispose();
    await rm(workspace.root, { recursive: true, force: true });
  }
}

export interface KeysReport {
  startedAt: string;
  keys: KeyCheck[];
  /** How many keys were checked and hold, out of all that were asked for. */
  hold: number;
  of: number;
  /**
   * The keys that let the check down: one that does not hold, a project that could not be installed, and a task
   * from a public repository that was not checked. A task written here with no known answer is only said to be
   * unchecked.
   */
  failed: string[];
}

/** What the keys came to, over all of them. */
export function keysReport(startedAt: string, keys: readonly KeyCheck[]): KeysReport {
  const failed = keys.filter((key) => key.status === "setup_failed" || (key.status === "checked" && !key.holds) || (key.status === "skipped" && key.repo !== undefined));
  return { startedAt, keys: [...keys], hold: keys.filter((key) => key.holds).length, of: keys.length, failed: failed.map((key) => key.id) };
}

/** What the keys came to, in words: one line overall, then one for each task, with what is wrong where something is. */
export function summarizeKeys(report: KeysReport): string {
  const minutes = (seconds: number): string => (seconds < 120 ? `${seconds} s` : `${Math.round(seconds / 60)} min`);
  const wrong = report.keys.filter((key) => key.status === "checked" && !key.holds).length;
  const unset = report.keys.filter((key) => key.status === "setup_failed").length;
  const skipped = report.keys.filter((key) => key.status === "skipped").length;
  const lines = [`Keys      ${report.hold} of ${report.of} hold; ${wrong} do not, ${unset} could not be installed, ${skipped} were not checked`, ""];
  for (const key of report.keys) {
    const from = key.repo === undefined ? "" : ` (${key.repo})`;
    if (key.status === "skipped") lines.push(`  --     ${key.id}${from}: not checked, ${key.reason ?? "no reason given"}`);
    else if (key.status === "setup_failed") lines.push(`  SETUP  ${key.id}${from}: ${(key.reason ?? "").split("\n")[0]}`);
    else lines.push(`  ${key.holds ? "HOLDS" : "WRONG"}  ${key.id}${from}: ${key.start.length} checks, ${minutes(key.durationSec)}`);
    for (const problem of key.problems) lines.push(`           ${problem}`);
  }
  return lines.join("\n");
}
