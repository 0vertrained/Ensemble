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
 *
 * The same tasks can be given to one agent working alone, with the same model,
 * tools and budget (see solo.ts), and scored by the same checks. That is the
 * comparison that says whether the team is worth its cost.
 *
 * Some tasks are written here, on a small project kept in this repository.
 * Others are taken from public repositories: the project as it was just
 * before a real change, the request that change answered, and the tests that
 * came with it as the hidden checks. Such a project is fetched where the
 * benchmark runs (see sources.ts) and never kept here, and its commands only
 * ever run isolated.
 */
import { cp, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { unifiedDiff } from "../diff.js";
import { resolveConfig, runTeam, type TeamConfigInput } from "../engine.js";
import { MemoryEventStore, type EventStore, type RunEvent, type RunStatus } from "../events.js";
import { isTestPath } from "../project.js";
import { projectRun } from "../projection.js";
import type { ModelProvider } from "../provider.js";
import { machineOf, readWorkspace, type Reading } from "../reading.js";
import type { RoleInstructions } from "../roles.js";
import type { Sandbox } from "../sandbox.js";
import { isIgnoredPath, Workspace } from "../workspace.js";
import { runSolo } from "./solo.js";

/** Who does a task: the team, or one agent working alone with the same model, tools and budget. */
export type Crew = "team" | "alone";

const Check = z.object({
  /** What the check establishes, in words a person scanning the report can use. */
  name: z.string().min(1),
  /** Passes when this exits with 0. From the task file, never from a model. */
  command: z.string().min(1),
  /**
   * Run with the project's own tests as they were, before the hidden checks are written over them. A hidden
   * test that uses something the task asks for keeps a whole package from compiling until it is there, so the
   * project's original tests are run without them.
   */
  original: z.boolean().default(false),
});

const CommitId = z.string().regex(/^[0-9a-f]{40}$/, "must be a full commit id");

/** Where a task taken from a public repository comes from. */
export const TaskSource = z.object({
  /** The repository on GitHub, as owner/name. */
  repo: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "must be owner/name"),
  /** The commit the task starts from: the project just before the real change. */
  base: CommitId,
  /** The commit that made the real change, with the tests that came with it. */
  fix: CommitId,
  /** Where the change was asked for or made: its issue or its pull request. */
  link: z.url(),
  /** The project's licence, by its SPDX name. */
  license: z.string().min(1),
});
export type TaskSource = z.infer<typeof TaskSource>;

export const BenchmarkTask = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
    kind: z.enum(["feature", "bugfix"]),
    title: z.string().min(1),
    body: z.string().min(1),
    /** Folder holding the starting project, relative to the repository root. A task with a source has none. */
    base: z.string().min(1).optional(),
    /** The public repository the task is taken from, and the commits it starts from and is answered by. */
    source: TaskSource.optional(),
    /** Installs the project's dependencies. Runs before the team starts. */
    setup: z.string().optional(),
    testCommand: z.string().min(1),
    /** The folder the project's tests are in. Empty for a project whose tests are beside its code. */
    testDir: z.string().regex(/^(.*\/)?$/, 'must end with "/", or be empty where testFiles names the tests'),
    /** Names that mark a file as a test wherever it is, such as "*_test.go". */
    testFiles: z.array(z.string().min(1)).default([]),
    testTimeoutSec: z.int().positive().default(120),
    checkTimeoutSec: z.int().positive().default(300),
    checks: z.array(Check).min(1),
  })
  .superRefine((task, context) => {
    if ((task.base === undefined) === (task.source === undefined)) {
      context.addIssue({ code: "custom", path: ["base"], message: "a task has either a base folder or a source, and not both" });
    }
    if (task.testDir === "" && task.testFiles.length === 0) {
      context.addIssue({ code: "custom", path: ["testDir"], message: "a task needs a folder for its tests, or testFiles to name them" });
    }
  });
export type BenchmarkTask = z.infer<typeof BenchmarkTask>;

export interface LoadedTask {
  task: BenchmarkTask;
  /** The task's own folder: task.json, and optionally overlay/, hidden/ and solution/. */
  dir: string;
  /** Absolute path of the starting project. */
  base: string;
  /** The checks the work is scored by, written over the project before they run. */
  hidden: string;
  /** A known answer: the files it writes over the starting project. */
  solution: string;
  /** For a task with a source: where the copy fetched for it is kept. */
  fetched?: string;
}

/** Where tasks taken from public repositories are fetched to, under the repository root. */
export const FETCHED_DIR = path.join("external", "tasks");

/** Where a task's tests are, and the files whose names make them tests. */
export const testsOf = (task: BenchmarkTask): { dir: string; files: readonly string[] } => ({ dir: task.testDir, files: task.testFiles });

/** Why a task from another project's repository did not run. */
export const NEEDS_ISOLATION = "a task from another project's repository runs only where its commands are isolated (see ensemble sandbox)";

export interface CheckResult {
  name: string;
  passed: boolean;
  /** The end of the command's output, kept for a failed check. */
  output?: string;
}

export interface BenchmarkTaskResult {
  id: string;
  /** Who did the task. */
  crew: Crew;
  kind: BenchmarkTask["kind"];
  title: string;
  /** For a task taken from a public repository: the repository, and where the real change was asked for or made. */
  source?: { repo: string; link: string };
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

export interface BenchmarkSummary {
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
  durationSec: number;
}

export interface BenchmarkReport {
  startedAt: string;
  models: { strong: string; fast: string; roles: Record<string, string> };
  /** Whether changes were tried at a desk before review, and whether developers could run commands there. */
  desks: { trial: boolean; commands: boolean };
  /** Who did the tasks, in the order they were given each one. */
  crews: Crew[];
  tasks: BenchmarkTaskResult[];
  /** What the first of the crews did over all tasks: the team's, wherever it took part. */
  summary: BenchmarkSummary;
  /** What each crew did over all tasks. */
  by: Partial<Record<Crew, BenchmarkSummary>>;
}

const exists = (target: string): Promise<boolean> =>
  stat(target).then(
    () => true,
    () => false,
  );

/**
 * Every task under `dir`, sorted by id. `root` is what each task's base path is relative to, and where tasks
 * with a source are fetched to.
 */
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
    const task = parsed.data;
    if (task.id !== entry.name) throw new Error(`${file}: id "${task.id}" must match its folder name`);
    const own = path.join(dir, entry.name);
    if (task.source === undefined) {
      loaded.push({ task, dir: own, base: path.resolve(root, task.base ?? ""), hidden: path.join(own, "hidden"), solution: path.join(own, "solution") });
    } else {
      // Fetched where the benchmark runs: the project at the start, the tests that came with the change, and the change.
      const fetched = path.resolve(root, FETCHED_DIR, task.id);
      loaded.push({ task, dir: own, base: path.join(fetched, "base"), hidden: path.join(fetched, "hidden"), solution: path.join(fetched, "solution"), fetched });
    }
  }
  return loaded;
}

/** Whether a task's id is the one a person named, or fits a name in which * stands for any run of characters. */
const named = (pattern: string, id: string): boolean => new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(id);

/**
 * The tasks `only` names, each by its id or by a name with * in it, in the order they were loaded. All of them
 * when it names none. A name that fits no task is a mistake, and is said to be one.
 */
export function pickTasks(all: readonly LoadedTask[], only: readonly string[]): LoadedTask[] {
  const names = only.map((one) => one.trim()).filter((one) => one !== "");
  if (names.length === 0) return [...all];
  const unknown = names.filter((name) => !all.some((one) => named(name, one.task.id)));
  if (unknown.length > 0) throw new Error(`no benchmark task is named ${unknown.join(", ")}. Tasks: ${all.map((one) => one.task.id).join(", ")}`);
  return all.filter((one) => names.some((name) => named(name, one.task.id)));
}

/** The part of the tasks that falls to one of several machines, written "2/4": the second of four, by turns. */
export function shareOf(tasks: readonly LoadedTask[], share: string): LoadedTask[] {
  const match = /^(\d+)\/(\d+)$/.exec(share.trim());
  const which = Number(match?.[1]);
  const of = Number(match?.[2]);
  if (match === null || which < 1 || which > of) throw new Error(`a share is written as 2/4, the second of four, not "${share}"`);
  return tasks.filter((_, index) => index % of === which - 1);
}

/**
 * Copy a project's source into `dest`. What a language's tools installed or built is left behind, and so is
 * whatever `leftOut` names, which is how a project's own list of such folders is honoured. A link is copied as
 * it is written: one to a file beside it still points beside it in the copy, and not back into the folder the
 * copy was made from, which a command in the sandbox cannot see.
 */
export async function copyProject(source: string, dest: string, leftOut?: (relative: string) => boolean): Promise<void> {
  return copyInto(source, dest, leftOut);
}

async function copyInto(source: string, dest: string, leftOut?: (relative: string) => boolean): Promise<void> {
  await cp(source, dest, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (from) => {
      const relative = path.relative(source, from).split(path.sep).join("/");
      return !isIgnoredPath(relative) && !(relative !== "" && leftOut?.(relative) === true);
    },
  });
}

/** Relative path and bytes of every file under `dir`. */
export async function filesUnder(dir: string, prefix = ""): Promise<{ path: string; bytes: Buffer }[]> {
  if (!(await exists(dir))) return [];
  const out: { path: string; bytes: Buffer }[] = [];
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...(await filesUnder(path.join(dir, entry.name), relative)));
    else if (entry.isFile()) out.push({ path: relative, bytes: await readFile(path.join(dir, entry.name)) });
  }
  return out;
}

/**
 * The starting project for a task: its base, with the task's overlay (a planted bug, say) on top. Its commands
 * run in `sandbox`, or in the one this machine has.
 */
export async function prepareTask(loaded: LoadedTask, dest: string, sandbox?: Sandbox): Promise<Workspace> {
  await copyInto(loaded.base, dest);
  const overlay = path.join(loaded.dir, "overlay");
  if (await exists(overlay)) await copyInto(overlay, dest);
  return Workspace.open(dest, sandbox === undefined ? {} : { sandbox });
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

/** How many files a project may have for its tests to be kept and scored. */
const MOST_FILES = 50_000;

/**
 * The project's own tests, byte for byte, before anyone works on it: what scoring puts back. Fixtures that are
 * not text are kept as well, so a test that reads one still finds it.
 */
export async function keepTests(loaded: LoadedTask, workspace: Workspace): Promise<Map<string, Buffer>> {
  const tests = new Map<string, Buffer>();
  for (const file of await workspace.list(MOST_FILES)) {
    if (!isTestPath(testsOf(loaded.task), file)) continue;
    const bytes = await workspace.readBytes(file);
    if (bytes !== null) tests.set(file, bytes);
  }
  return tests;
}

/**
 * Score a finished workspace. `tests` are the project's tests as they were before the team started (see
 * keepTests). Tests the team added are removed and the original tests restored first, so the result cannot
 * depend on anything the team did to the tests. The checks that run on those come first; then the hidden
 * checks are written over them and the rest run. The results are in the task's own order.
 */
export async function scoreTask(loaded: LoadedTask, workspace: Workspace, tests: ReadonlyMap<string, Uint8Array>): Promise<CheckResult[]> {
  const { task } = loaded;
  const added = (await workspace.list(MOST_FILES)).filter((file) => isTestPath(testsOf(task), file) && !tests.has(file));
  await workspace.remove(added);
  await workspace.writeBytes([...tests].map(([file, bytes]) => ({ path: file, bytes })));

  const results = new Map<number, CheckResult>();
  const runEach = async (original: boolean): Promise<void> => {
    for (const [index, check] of task.checks.entries()) {
      if (check.original !== original) continue;
      const run = await workspace.run(check.command, task.checkTimeoutSec * 1000);
      const passed = run.exitCode === 0;
      results.set(index, passed ? { name: check.name, passed } : { name: check.name, passed, output: run.outputTail.slice(-2_000) });
    }
  };
  await runEach(true);
  await workspace.writeBytes(await filesUnder(loaded.hidden));
  await runEach(false);
  return task.checks.flatMap((_, index) => results.get(index) ?? []);
}

/**
 * Read a project before it is worked on, as the app reads one before a run, and install it: what the reading
 * found, which whoever does the task is told, and what went wrong if it could not be installed, in at most
 * `said` characters of what the install printed last.
 */
export async function installTask(loaded: LoadedTask, workspace: Workspace, said = 500): Promise<{ reading: Reading; failed?: string }> {
  const { task } = loaded;
  const reading = await readWorkspace(workspace, { testCommand: task.testCommand, testDir: task.testDir, ...(task.setup === undefined ? {} : { setup: task.setup }) }, await machineOf(workspace));
  workspace.configure(reading.setting);
  if (task.setup === undefined) return { reading };
  const setup = await workspace.run(task.setup, 900_000, { network: true });
  return setup.exitCode === 0 ? { reading } : { reading, failed: `\`${task.setup}\` failed: ${setup.outputTail.slice(-said)}` };
}

/** Put a task's known answer into a workspace: the files it writes, and for a task with a source, the files the real change removed. */
export async function answerTask(loaded: LoadedTask, workspace: Workspace): Promise<void> {
  if (loaded.fetched !== undefined) {
    const record = JSON.parse(await readFile(path.join(loaded.fetched, "fetched.json"), "utf8")) as { removed?: string[] };
    await workspace.remove(record.removed ?? []);
  }
  await workspace.writeBytes(await filesUnder(loaded.solution));
}

export interface BenchmarkOptions {
  tasks: readonly LoadedTask[];
  provider: ModelProvider;
  /** Models and budget for every run. The test command and folder come from each task. */
  config?: TeamConfigInput;
  /**
   * Who does each task: the team, one agent alone, or both, each on a fresh copy, in the order given. Left out,
   * the team.
   */
  crews?: readonly Crew[];
  /** Tasks run at the same time. */
  parallel?: number;
  /** Where each task's event log goes, for each crew that does it. Defaults to memory. */
  storeFor?: (task: BenchmarkTask, crew: Crew) => EventStore;
  onEvent?: (task: BenchmarkTask, event: RunEvent, crew: Crew) => void;
  /** Called with each task's result, and a diff of what the team changed, as soon as it is scored. */
  onResult?: (result: BenchmarkTaskResult, diff: string) => void | Promise<void>;
  /**
   * What each role is told for every task, on top of its charter. Left out, the roles are told only what the
   * harness tells them, which is what makes one benchmark comparable with the next.
   */
  instructions?: RoleInstructions;
  /** Where the commands of every task run. Left out, in the sandbox this machine has. */
  sandbox?: Sandbox;
  now?: () => Date;
}

const sourceOf = (task: BenchmarkTask): Pick<BenchmarkTaskResult, "source"> => (task.source === undefined ? {} : { source: { repo: task.source.repo, link: task.source.link } });

/** Why a task's starting project is not here to work on. */
export const notHere = (loaded: LoadedTask): string =>
  loaded.task.source === undefined ? `the starting project ${loaded.task.base ?? ""} is not here` : `the project it starts from has not been fetched from ${loaded.task.source.repo} (see ensemble fetch-tasks)`;

const empty = (loaded: LoadedTask, crew: Crew, status: BenchmarkTaskResult["status"], reason: string): BenchmarkTaskResult => ({
  id: loaded.task.id,
  crew,
  kind: loaded.task.kind,
  title: loaded.task.title,
  ...sourceOf(loaded.task),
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

async function runOne(loaded: LoadedTask, crew: Crew, options: BenchmarkOptions): Promise<{ result: BenchmarkTaskResult; diff: string }> {
  if (!(await exists(loaded.base))) return { result: empty(loaded, crew, "skipped", notHere(loaded)), diff: "" };
  const workspace = await prepareTask(loaded, await mkdtemp(path.join(tmpdir(), `ensemble-bench-${loaded.task.id}-${crew}-`)), options.sandbox);
  try {
    return await workOn(loaded, crew, options, workspace);
  } finally {
    // What it came to is in the result and the diff. A real project, installed and built, takes room a long
    // benchmark cannot spare.
    await workspace.dispose();
    await rm(workspace.root, { recursive: true, force: true });
  }
}

async function workOn(loaded: LoadedTask, crew: Crew, options: BenchmarkOptions, workspace: Workspace): Promise<{ result: BenchmarkTaskResult; diff: string }> {
  const { task } = loaded;
  if (task.source !== undefined && !workspace.isolated) return { result: empty(loaded, crew, "skipped", NEEDS_ISOLATION), diff: "" };
  const started = Date.now();
  // The project is read as the app reads one before a run: what it is built with, its own instructions for
  // agents, and what its tools need in their environment. Whoever does the task is told the same.
  const { reading, failed } = await installTask(loaded, workspace);
  if (failed !== undefined) return { result: empty(loaded, crew, "setup_failed", failed), diff: "" };
  const before = await snapshot(workspace);
  const tests = await keepTests(loaded, workspace);

  const store = options.storeFor?.(task, crew) ?? new MemoryEventStore();
  const given = {
    request: { title: task.title, body: task.body },
    workspace,
    provider: options.provider,
    store,
    config: {
      ...options.config,
      testCommand: task.testCommand,
      testDir: task.testDir,
      // A task that names its test files is scored by those names, so the team is told the same ones.
      testFiles: task.testFiles.length > 0 ? task.testFiles : reading.config.testFiles,
      testStyle: reading.config.testStyle,
      testTimeoutMs: task.testTimeoutSec * 1000,
    },
    project: reading.facts,
    ...(options.instructions === undefined ? {} : { instructions: options.instructions }),
    ...(options.onEvent === undefined ? {} : { onEvent: (event: RunEvent) => options.onEvent?.(task, event, crew) }),
    ...(options.now === undefined ? {} : { now: options.now }),
  };
  const run = crew === "alone" ? await runSolo(given) : await runTeam({ ...given, approve: async () => ({ approved: true, by: "benchmark" }) });

  // What the team changed outside the tests, taken before scoring puts the tests back.
  const after = await snapshot(workspace);
  const changed = [...new Set([...before.keys(), ...after.keys()])]
    .filter((file) => !isTestPath(testsOf(task), file) && before.get(file) !== after.get(file))
    .sort();
  const diff = changed
    .map((file) => `### ${file}\n${unifiedDiff(before.get(file) ?? "", after.get(file) ?? "", 3)}`)
    .join("\n\n");

  const checks = await scoreTask(loaded, workspace, tests);
  const view = projectRun(run.events);
  const solved = checks.every((c) => c.passed);
  const result: BenchmarkTaskResult = {
    id: task.id,
    crew,
    kind: task.kind,
    title: task.title,
    ...sourceOf(task),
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

/** What a crew did over its tasks. */
function summarize(tasks: readonly BenchmarkTaskResult[]): BenchmarkSummary {
  const scored = tasks.filter((t) => t.checks.length > 0);
  return {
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
    durationSec: tasks.reduce((sum, t) => sum + t.durationSec, 0),
  };
}

export async function runBenchmark(options: BenchmarkOptions): Promise<BenchmarkReport> {
  const startedAt = (options.now?.() ?? new Date()).toISOString();
  const crews: Crew[] = options.crews === undefined || options.crews.length === 0 ? ["team"] : [...new Set(options.crews)];
  const results = new Map<string, BenchmarkTaskResult>();
  // Each crew does each task on a copy of its own. A task's crews are next to each other in the queue, so a
  // benchmark that is cut short leaves pairs to compare.
  const queue = options.tasks.flatMap((loaded) => crews.map((crew) => ({ loaded, crew })));
  const worker = async (): Promise<void> => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const { result, diff } = await runOne(next.loaded, next.crew, options);
      results.set(`${next.crew}/${next.loaded.task.id}`, result);
      await options.onResult?.(result, diff);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, options.parallel ?? 1) }, worker));

  const tasks = options.tasks.flatMap((t) => crews.flatMap((crew) => results.get(`${crew}/${t.task.id}`) ?? []));
  const given = resolveConfig(options.config);
  const by: Partial<Record<Crew, BenchmarkSummary>> = {};
  for (const crew of crews) by[crew] = summarize(tasks.filter((t) => t.crew === crew));
  return {
    startedAt,
    models: {
      strong: options.config?.models?.strong ?? "strong",
      fast: options.config?.models?.fast ?? "fast",
      roles: { ...options.config?.roleModels },
    },
    desks: { trial: given.trial, commands: given.commands },
    crews,
    tasks,
    summary: by[crews[0] ?? "team"] ?? summarize([]),
    by,
  };
}

/** Who a crew is, in words. */
export const CREW_WORDS: Record<Crew, string> = { team: "the team", alone: "one agent alone" };

const minutes = (seconds: number): string => (seconds < 120 ? `${seconds} s` : `${Math.round(seconds / 60)} min`);

/** How one crew did on one task: a word for it, the rest of its line, and the checks it failed. */
function taskLine(task: BenchmarkTaskResult): { verdict: string; rest: string; failed: string[] } {
  if (task.checks.length === 0) return { verdict: "--    ", rest: `${task.status} (${task.reason ?? "no reason given"})`, failed: [] };
  const passed = task.checks.filter((c) => c.passed).length;
  // One agent has no review to send work back from: what it went round on is the tests.
  const rework = task.crew === "alone" ? `${task.testRuns} test run(s)` : `${task.reworkRounds} rework round(s)`;
  return {
    verdict: task.solved ? "SOLVED" : task.overclaimed ? "WRONG " : "FAILED",
    rest: `${passed}/${task.checks.length} checks, run ${task.status}, ${task.modelCalls} calls, ${task.tokens} tokens, ${rework}`,
    failed: task.checks.filter((c) => !c.passed).map((c) => c.name),
  };
}

export function summarizeBenchmark(report: BenchmarkReport): string {
  const { summary } = report;
  // A report written before there was anyone but the team says nothing of who did the work.
  const crews: readonly Crew[] = report.crews ?? ["team"];
  const roles = Object.entries(report.models.roles).map(([role, model]) => ` ${role}=${model}`);
  const desks =
    // The same benchmark with desks off is the comparison that says what they bought.
    report.desks.trial || report.desks.commands
      ? `Desks     ${report.desks.trial ? `${summary.trials} change(s) tried before review, ${summary.trialsFailed} of them failing the project's tests` : "no trials"}; ` +
        `${report.desks.commands ? `${summary.commands} command(s) run by developers` : "no commands for developers"}`
      : `Desks     off: no change was tried before review, and developers ran no commands`;
  const lines = [`Models    strong=${report.models.strong} fast=${report.models.fast}${roles.join("")}`];

  if (crews.length === 1) {
    const who = CREW_WORDS[crews[0] ?? "team"];
    lines.push(
      ...(crews[0] === "team" ? [] : [`Who       ${who}, with the same model, tools and budget a team would have`]),
      `Solved    ${summary.solved} of ${summary.scored} tasks (every hidden check passed)`,
      `Checks    ${summary.checksPassed} of ${summary.checksTotal} passed`,
      `Reported  ${who} called ${summary.reportedSuccess} of ${summary.scored} runs a success; ${summary.overclaimed} of those failed a hidden check`,
      `Cost      ${summary.modelCalls} model calls, ${summary.tokens} tokens`,
      ...(crews[0] === "team" ? [desks] : []),
      "",
    );
    for (const task of report.tasks) {
      const { verdict, rest, failed } = taskLine(task);
      lines.push(`  ${verdict}  ${task.id}: ${rest}`);
      for (const name of failed) lines.push(`            failed: ${name}`);
    }
    return lines.join("\n");
  }

  // The comparison: the same tasks, each on a fresh copy, scored by the same checks.
  const width = Math.max(...crews.map((crew) => CREW_WORDS[crew].length));
  lines.push(`Who       ${crews.map((crew) => CREW_WORDS[crew]).join(", then ")}, each on a fresh copy of each task, with the same model, tools and budget`, "");
  for (const crew of crews) {
    const of = report.by[crew] ?? summary;
    lines.push(
      `${CREW_WORDS[crew].padEnd(width)}  solved ${of.solved} of ${of.scored}, ${of.checksPassed} of ${of.checksTotal} checks passed, ` +
        `${of.overclaimed} called a success and wrong, ${of.modelCalls} model calls, ${of.tokens} tokens, ${minutes(of.durationSec)}`,
    );
  }
  if (crews.includes("team")) lines.push(desks.replace(/^Desks     /, `${"desks".padEnd(width)}  `));
  lines.push("");
  const ids = [...new Set(report.tasks.map((task) => task.id))];
  for (const id of ids) {
    lines.push(`  ${id}`);
    for (const crew of crews) {
      const task = report.tasks.find((one) => one.id === id && one.crew === crew);
      if (task === undefined) {
        lines.push(`    ${CREW_WORDS[crew].padEnd(width)}  not run`);
        continue;
      }
      const { verdict, rest, failed } = taskLine(task);
      lines.push(`    ${CREW_WORDS[crew].padEnd(width)}  ${verdict}  ${rest}`);
      for (const name of failed) lines.push(`    ${" ".repeat(width)}    failed: ${name}`);
    }
  }
  return lines.join("\n");
}
