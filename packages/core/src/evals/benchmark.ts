/**
 * Measures the whole team on tasks in existing code, with checks the team
 * never sees.
 *
 * A run can report success on the strength of tests its own QA wrote. That
 * says the team agrees with itself, not that the work is right. Here each
 * task carries hidden checks, written by a person against the request. After
 * the run the team's own tests are set aside, the project's original tests
 * are put back exactly as they were, the hidden checks are added, and only
 * those decide whether the task was solved.
 */
import { cp, mkdtemp, readFile, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { unifiedDiff } from "../diff.js";
import { resolveConfig, runTeam, type TeamConfigInput } from "../engine.js";
import { MemoryEventStore, type EventStore, type RunEvent, type RunStatus } from "../events.js";
import { projectRun } from "../projection.js";
import type { ModelProvider } from "../provider.js";
import type { RoleInstructions } from "../roles.js";
import { isIgnoredPath, Workspace } from "../workspace.js";

const Check = z.object({
  /** What the check establishes, in words a person scanning the report can use. */
  name: z.string().min(1),
  /** Passes when this exits with 0. From the task file, never from a model. */
  command: z.string().min(1),
});

export const BenchmarkTask = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  kind: z.enum(["feature", "bugfix"]),
  title: z.string().min(1),
  body: z.string().min(1),
  /** Folder holding the starting project, relative to the repository root. */
  base: z.string().min(1),
  /** Installs the project's dependencies. Runs before the team starts. */
  setup: z.string().optional(),
  testCommand: z.string().min(1),
  testDir: z.string().regex(/\/$/, 'must end with "/"'),
  testTimeoutSec: z.int().positive().default(120),
  checkTimeoutSec: z.int().positive().default(300),
  checks: z.array(Check).min(1),
});
export type BenchmarkTask = z.infer<typeof BenchmarkTask>;

export interface LoadedTask {
  task: BenchmarkTask;
  /** The task's own folder: task.json, and optionally overlay/, hidden/ and solution/. */
  dir: string;
  /** Absolute path of the starting project. */
  base: string;
}

export interface CheckResult {
  name: string;
  passed: boolean;
  /** The end of the command's output, kept for a failed check. */
  output?: string;
}

export interface BenchmarkTaskResult {
  id: string;
  kind: BenchmarkTask["kind"];
  title: string;
  /** How the team's run ended, or why there was no run to score. */
  status: RunStatus | "skipped" | "setup_failed";
  reason?: string;
  checks: CheckResult[];
  /** Every hidden check passed. This, not the run's own status, is the result. */
  solved: boolean;
  /** The team reported success and the hidden checks disagree. */
  overclaimed: boolean;
  modelCalls: number;
  tokens: number;
  lookups: number;
  rejectedArtifacts: number;
  reworkRounds: number;
  testRuns: number;
  /** Times the harness tried a change at a desk before review, and how many of those the change failed. */
  trials: { made: number; failed: number };
  /** Commands the developers ran at their desks. */
  commands: number;
  durationSec: number;
  models: string[];
  filesChanged: string[];
}

export interface BenchmarkReport {
  startedAt: string;
  models: { strong: string; fast: string; roles: Record<string, string> };
  /** Whether changes were tried at a desk before review, and whether developers could run commands there. */
  desks: { trial: boolean; commands: boolean };
  tasks: BenchmarkTaskResult[];
  summary: {
    /** Trials made over all tasks, how many of them a change failed, and the commands developers ran. */
    trials: number;
    trialsFailed: number;
    commands: number;
    scored: number;
    solved: number;
    reportedSuccess: number;
    overclaimed: number;
    checksPassed: number;
    checksTotal: number;
    modelCalls: number;
    tokens: number;
  };
}

const exists = (target: string): Promise<boolean> =>
  stat(target).then(
    () => true,
    () => false,
  );

/** Every task under `dir`, sorted by id. `root` is what each task's base path is relative to. */
export async function loadBenchmark(dir: string, root: string): Promise<LoadedTask[]> {
  const loaded: LoadedTask[] = [];
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const file = path.join(dir, entry.name, "task.json");
    if (!entry.isDirectory() || !(await exists(file))) continue;
    const parsed = BenchmarkTask.safeParse(JSON.parse(await readFile(file, "utf8")));
    if (!parsed.success) {
      const problems = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      throw new Error(`${file} is not a valid benchmark task (${problems})`);
    }
    if (parsed.data.id !== entry.name) throw new Error(`${file}: id "${parsed.data.id}" must match its folder name`);
    loaded.push({ task: parsed.data, dir: path.join(dir, entry.name), base: path.resolve(root, parsed.data.base) });
  }
  return loaded;
}

/**
 * Copy a project's source into `dest`. What a language's tools installed or built is left behind, and so is
 * whatever `leftOut` names, which is how a project's own list of such folders is honoured.
 */
export async function copyProject(source: string, dest: string, leftOut?: (relative: string) => boolean): Promise<void> {
  return copyInto(source, dest, leftOut);
}

async function copyInto(source: string, dest: string, leftOut?: (relative: string) => boolean): Promise<void> {
  await cp(source, dest, {
    recursive: true,
    filter: (from) => {
      const relative = path.relative(source, from).split(path.sep).join("/");
      return !isIgnoredPath(relative) && !(relative !== "" && leftOut?.(relative) === true);
    },
  });
}

/** Relative path and contents of every file under `dir`. */
async function filesUnder(dir: string, prefix = ""): Promise<{ path: string; content: string }[]> {
  if (!(await exists(dir))) return [];
  const out: { path: string; content: string }[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...(await filesUnder(path.join(dir, entry.name), relative)));
    else if (entry.isFile()) out.push({ path: relative, content: await readFile(path.join(dir, entry.name), "utf8") });
  }
  return out;
}

/** The starting project for a task: its base, with the task's overlay (a planted bug, say) on top. */
export async function prepareTask(loaded: LoadedTask, dest: string): Promise<Workspace> {
  await copyInto(loaded.base, dest);
  const overlay = path.join(loaded.dir, "overlay");
  if (await exists(overlay)) await copyInto(overlay, dest);
  return Workspace.open(dest);
}

/** The text files of a workspace, as a map from path to contents. */
export function snapshotWorkspace(workspace: Workspace): Promise<Map<string, string>> {
  return snapshot(workspace);
}

async function snapshot(workspace: Workspace): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const file of await workspace.list(20_000)) {
    const read = await workspace.readText(file);
    if ("text" in read) files.set(file, read.text);
  }
  return files;
}

/**
 * Score a finished workspace. `before` is the snapshot taken before the team
 * started. Tests the team added are removed and the original tests restored
 * first, so the result cannot depend on anything the team did to the tests.
 */
export async function scoreTask(loaded: LoadedTask, workspace: Workspace, before: ReadonlyMap<string, string>): Promise<CheckResult[]> {
  const { task } = loaded;
  const inTests = (file: string): boolean => file.startsWith(task.testDir);
  const added = (await workspace.list(20_000)).filter((file) => inTests(file) && !before.has(file));
  await workspace.remove(added);
  await workspace.write([...before].filter(([file]) => inTests(file)).map(([file, content]) => ({ path: file, content })));
  await workspace.write(await filesUnder(path.join(loaded.dir, "hidden")));

  const results: CheckResult[] = [];
  for (const check of task.checks) {
    const run = await workspace.run(check.command, task.checkTimeoutSec * 1000);
    const passed = run.exitCode === 0;
    results.push(passed ? { name: check.name, passed } : { name: check.name, passed, output: run.outputTail.slice(-2_000) });
  }
  return results;
}

export interface BenchmarkOptions {
  tasks: readonly LoadedTask[];
  provider: ModelProvider;
  /** Models and budget for every run. The test command and folder come from each task. */
  config?: TeamConfigInput;
  /** Tasks run at the same time. */
  parallel?: number;
  /** Where each task's event log goes. Defaults to memory. */
  storeFor?: (task: BenchmarkTask) => EventStore;
  onEvent?: (task: BenchmarkTask, event: RunEvent) => void;
  /** Called with each task's result, and a diff of what the team changed, as soon as it is scored. */
  onResult?: (result: BenchmarkTaskResult, diff: string) => void | Promise<void>;
  /**
   * What each role is told for every task, on top of its charter. Left out, the roles are told only what the
   * harness tells them, which is what makes one benchmark comparable with the next.
   */
  instructions?: RoleInstructions;
  now?: () => Date;
}

const empty = (loaded: LoadedTask, status: BenchmarkTaskResult["status"], reason: string): BenchmarkTaskResult => ({
  id: loaded.task.id,
  kind: loaded.task.kind,
  title: loaded.task.title,
  status,
  reason,
  checks: [],
  solved: false,
  overclaimed: false,
  trials: { made: 0, failed: 0 },
  commands: 0,
  modelCalls: 0,
  tokens: 0,
  lookups: 0,
  rejectedArtifacts: 0,
  reworkRounds: 0,
  testRuns: 0,
  durationSec: 0,
  models: [],
  filesChanged: [],
});

async function runOne(loaded: LoadedTask, options: BenchmarkOptions): Promise<{ result: BenchmarkTaskResult; diff: string }> {
  const { task } = loaded;
  if (!(await exists(loaded.base))) {
    return { result: empty(loaded, "skipped", `the starting project ${task.base} is not here`), diff: "" };
  }
  const started = Date.now();
  const workspace = await prepareTask(loaded, await mkdtemp(path.join(tmpdir(), `ensemble-bench-${task.id}-`)));
  if (task.setup !== undefined) {
    const setup = await workspace.run(task.setup, 900_000, { network: true });
    if (setup.exitCode !== 0) {
      return { result: empty(loaded, "setup_failed", `\`${task.setup}\` failed: ${setup.outputTail.slice(-500)}`), diff: "" };
    }
  }
  const before = await snapshot(workspace);

  const store = options.storeFor?.(task) ?? new MemoryEventStore();
  const run = await runTeam({
    request: { title: task.title, body: task.body },
    workspace,
    provider: options.provider,
    store,
    config: {
      ...options.config,
      testCommand: task.testCommand,
      testDir: task.testDir,
      testTimeoutMs: task.testTimeoutSec * 1000,
    },
    approve: async () => ({ approved: true, by: "benchmark" }),
    ...(options.instructions === undefined ? {} : { instructions: options.instructions }),
    ...(options.onEvent === undefined ? {} : { onEvent: (event: RunEvent) => options.onEvent?.(task, event) }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });

  // What the team changed outside the tests, taken before scoring puts the test folder back.
  const after = await snapshot(workspace);
  const changed = [...new Set([...before.keys(), ...after.keys()])]
    .filter((file) => !file.startsWith(task.testDir) && before.get(file) !== after.get(file))
    .sort();
  const diff = changed
    .map((file) => `### ${file}\n${unifiedDiff(before.get(file) ?? "", after.get(file) ?? "", 3)}`)
    .join("\n\n");

  const checks = await scoreTask(loaded, workspace, before);
  const view = projectRun(run.events);
  const solved = checks.every((c) => c.passed);
  const result: BenchmarkTaskResult = {
    id: task.id,
    kind: task.kind,
    title: task.title,
    status: run.status,
    ...(run.reason === undefined ? {} : { reason: run.reason }),
    checks,
    solved,
    overclaimed: run.status === "succeeded" && !solved,
    modelCalls: view.modelCalls,
    tokens: view.tokens,
    lookups: view.lookups,
    rejectedArtifacts: view.rejectedArtifacts,
    reworkRounds: Object.values(view.tasks).reduce((sum, t) => sum + t.reworkRounds, 0),
    testRuns: view.testRuns.length,
    trials: view.trials,
    commands: run.events.filter((e) => e.type === "tool.used" && e.tool === "run").length,
    durationSec: Math.round((Date.now() - started) / 1000),
    models: [...new Set(run.events.flatMap((e) => (e.type === "model.responded" ? [e.model] : [])))].sort(),
    filesChanged: changed,
  };
  return { result, diff };
}

export async function runBenchmark(options: BenchmarkOptions): Promise<BenchmarkReport> {
  const startedAt = (options.now?.() ?? new Date()).toISOString();
  const results = new Map<string, BenchmarkTaskResult>();
  const queue = [...options.tasks];
  const worker = async (): Promise<void> => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const { result, diff } = await runOne(next, options);
      results.set(next.task.id, result);
      await options.onResult?.(result, diff);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, options.parallel ?? 1) }, worker));

  const tasks = options.tasks.flatMap((t) => results.get(t.task.id) ?? []);
  const scored = tasks.filter((t) => t.checks.length > 0);
  const given = resolveConfig(options.config);
  return {
    startedAt,
    models: {
      strong: options.config?.models?.strong ?? "strong",
      fast: options.config?.models?.fast ?? "fast",
      roles: { ...options.config?.roleModels },
    },
    desks: { trial: given.trial, commands: given.commands },
    tasks,
    summary: {
      trials: tasks.reduce((sum, t) => sum + t.trials.made, 0),
      trialsFailed: tasks.reduce((sum, t) => sum + t.trials.failed, 0),
      commands: tasks.reduce((sum, t) => sum + t.commands, 0),
      scored: scored.length,
      solved: scored.filter((t) => t.solved).length,
      reportedSuccess: scored.filter((t) => t.status === "succeeded").length,
      overclaimed: scored.filter((t) => t.overclaimed).length,
      checksPassed: scored.reduce((sum, t) => sum + t.checks.filter((c) => c.passed).length, 0),
      checksTotal: scored.reduce((sum, t) => sum + t.checks.length, 0),
      modelCalls: tasks.reduce((sum, t) => sum + t.modelCalls, 0),
      tokens: tasks.reduce((sum, t) => sum + t.tokens, 0),
    },
  };
}

export function summarizeBenchmark(report: BenchmarkReport): string {
  const { summary } = report;
  const roles = Object.entries(report.models.roles).map(([role, model]) => ` ${role}=${model}`);
  const lines = [
    `Models    strong=${report.models.strong} fast=${report.models.fast}${roles.join("")}`,
    `Solved    ${summary.solved} of ${summary.scored} tasks (every hidden check passed)`,
    `Checks    ${summary.checksPassed} of ${summary.checksTotal} passed`,
    `Reported  the team called ${summary.reportedSuccess} of ${summary.scored} runs a success; ${summary.overclaimed} of those failed a hidden check`,
    `Cost      ${summary.modelCalls} model calls, ${summary.tokens} tokens`,
    // The same benchmark with desks off is the comparison that says what they bought.
    report.desks.trial || report.desks.commands
      ? `Desks     ${report.desks.trial ? `${summary.trials} change(s) tried before review, ${summary.trialsFailed} of them failing the project's tests` : "no trials"}; ` +
        `${report.desks.commands ? `${summary.commands} command(s) run by developers` : "no commands for developers"}`
      : `Desks     off: no change was tried before review, and developers ran no commands`,
    "",
  ];
  for (const task of report.tasks) {
    if (task.checks.length === 0) {
      lines.push(`  --      ${task.id}: ${task.status} (${task.reason ?? "no reason given"})`);
      continue;
    }
    const passed = task.checks.filter((c) => c.passed).length;
    const verdict = task.solved ? "SOLVED" : task.overclaimed ? "WRONG " : "FAILED";
    lines.push(
      `  ${verdict}  ${task.id}: ${passed}/${task.checks.length} checks, run ${task.status}, ` +
        `${task.modelCalls} calls, ${task.tokens} tokens, ${task.reworkRounds} rework round(s)`,
    );
    for (const check of task.checks) if (!check.passed) lines.push(`            failed: ${check.name}`);
  }
  return lines.join("\n");
}
