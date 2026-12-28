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
 * A run says how a crew did only when the model service answered it. One the
 * service cut off part-way, as it does at the end of a usage limit, is not
 * scored, and the benchmark stops when the service has stopped answering.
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
import { ABLATABLE_ROLES, resolveConfig, runTeam, type AblatableRole, type RunResult, type TeamConfigInput } from "../engine.js";
import { MemoryEventStore, type EventStore, type RunEvent, type RunStatus, type StartedNow, type Unrun } from "../events.js";
import { isTestPath } from "../project.js";
import { projectRun } from "../projection.js";
import { inSession, type ModelProvider } from "../provider.js";
import { endCause } from "../resume.js";
import { machineOf, readWorkspace, type Reading } from "../reading.js";
import type { RoleInstructions } from "../roles.js";
import type { Sandbox } from "../sandbox.js";
import { stillSaid, unrunSaid } from "../test-count.js";
import { isIgnoredPath, Workspace } from "../workspace.js";
import { HarnessMissing, runOutside, type OutsideHarness } from "./outside.js";
import { runSolo } from "./solo.js";

/**
 * Who does a task: the team, one agent working alone with the same model, tools and budget, or the team with
 * one role left off, which says what that role is worth.
 */
export type Crew = "team" | "alone" | "aider" | `without-${AblatableRole}`;

/** Each role a team can be run without, as the crew that leaves it off. */
export const WITHOUT_EACH: readonly Crew[] = ABLATABLE_ROLES.map((role) => `without-${role}` as const);

/** The role a crew leaves off the team, if it leaves one off. */
export const leftOff = (crew: Crew): AblatableRole | undefined => (crew.startsWith("without-") ? (crew.slice("without-".length) as AblatableRole) : undefined);

/**
 * The crews a person asked for: "team", "alone", "aider", "both" for the team and one agent alone, "roles" for
 * the team and then the team without each role in turn, or crews named one by one and separated by commas.
 */
export function crewsFrom(who: string | undefined): Crew[] {
  const asked = (who ?? "").split(",").map((one) => one.trim()).filter((one) => one !== "");
  if (asked.length === 0) return ["team"];
  const crews = asked.flatMap((one): Crew[] => {
    if (one === "both") return ["team", "alone"];
    if (one === "roles") return ["team", ...WITHOUT_EACH];
    if (one === "team" || one === "alone" || one === "aider" || (WITHOUT_EACH as readonly string[]).includes(one)) return [one as Crew];
    throw new Error(`who does the work is "team", "alone", "aider", "both", "roles", or ${WITHOUT_EACH.map((crew) => `"${crew}"`).join(", ")}, not "${one}"`);
  });
  return [...new Set(crews)];
}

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
  /** Which time this crew did this task, counting from 1. Absent from reports written before tasks were done more than once. */
  round?: number;
  kind: BenchmarkTask["kind"];
  title: string;
  /** For a task taken from a public repository: the repository, and where the real change was asked for or made. */
  source?: { repo: string; link: string };
  /** How the team's run ended, or why there was no run to score. */
  status: RunStatus | "skipped" | "setup_failed" | "cut_off";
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
  /** Commands agents ran at their desks: developers, and the reviewer of what they changed. */
  commands: number;
  durationSec: number;
  models: string[];
  filesChanged: string[];
  /** Who of the team did it, where the harness sized the job: one agent, one of its developers, or all of it. */
  size?: "one" | "small" | "whole";
  /** How many things the reviewer made more of than a minor point and did not hold the work up for. Absent where there were none. */
  remarks?: number;
  /** What the work altered of how the project's tests are started, and how they end started as before. Absent where nothing was. */
  start?: StartedNow;
  /** Tests that the work brought and that are never run. */
  unrun?: Unrun;
}

export interface BenchmarkSummary {
  /** Trials made over all tasks, how many of them a change failed, and the commands agents ran at their desks. */
  trials: number;
  trialsFailed: number;
  commands: number;
  /** Runs that were scored, and how many of them solved their task. With one run a task, these are tasks. */
  scored: number;
  solved: number;
  /**
   * Over the tasks that were scored: how many, the share of its runs each solved on average, and how far either
   * side of that share the true one may lie for tasks like these, at 95%. Absent from older reports.
   */
  tasks?: number;
  rate?: number;
  margin?: number;
  /** Tasks solved every time they were run, never, and some of the times. */
  always?: number;
  never?: number;
  sometimes?: number;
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
  /** Whether changes were tried at a desk before review, and whether developers and their reviewer could run commands at one. */
  desks: { trial: boolean; commands: boolean };
  /** Who did the tasks, in the order they were given each one. */
  crews: Crew[];
  /** How many times each crew did each task. Absent from reports written before tasks were done more than once. */
  repeats?: number;
  /**
   * Every run asked for, whether it was started or not. The last of them is the last to be started, so a
   * benchmark whose last run was cut off is one that stopped short.
   */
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
  /** Where each task's event log goes, for each crew that does it, each time it does it. Defaults to memory. */
  storeFor?: (task: BenchmarkTask, crew: Crew, round: number) => EventStore;
  onEvent?: (task: BenchmarkTask, event: RunEvent, crew: Crew, round: number) => void;
  /** Called with each task's result, and a diff of what the team changed, as soon as it is scored. */
  onResult?: (result: BenchmarkTaskResult, diff: string) => void | Promise<void>;
  /**
   * What each role is told for every task, on top of its charter. Left out, the roles are told only what the
   * harness tells them, which is what makes one benchmark comparable with the next.
   */
  instructions?: RoleInstructions;
  /** Where the commands of every task run. Left out, in the sandbox this machine has. */
  sandbox?: Sandbox;
  /**
   * How many times each crew does each task, each time on a fresh copy. A model does not do the same work the
   * same way twice, so one run of a task says little about the next.
   */
  repeats?: number;
  /** Another harness, for the crew named after it: where its program is, and the model and service it uses. */
  outside?: OutsideHarness;
  /** What a run left to read besides its log, such as another harness's chat, as each task's run ends. */
  onKept?: (task: BenchmarkTask, crew: Crew, round: number, name: string, text: string) => void | Promise<void>;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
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

/** The agents who come in once the code is final. What they would have said changes nothing that is scored. */
const AFTER_THE_CODE: ReadonlySet<string> = new Set(["security", "release"]);
/** How a model service says that a request itself is at fault, as one too long for the model is. */
const REQUEST_AT_FAULT = /\(HTTP (?:400|413|422)\b/;

/**
 * Whether the model service cut a run off before its work was done: a call failed for good, as every call does
 * once a usage limit is reached. Nobody can say how the crew would have done, so such a run is not scored, and
 * least of all as a failure of the crew's. Two that ended on a failed call are scored all the same: one whose
 * code was final by then, and one whose own request the service could not take, which is the crew's doing.
 *
 * It goes by what a report keeps, so it tells the same of a report written before such runs were told apart.
 */
export function cutOff(run: { status: string; reason?: string }): boolean {
  if (run.status === "cut_off") return true;
  const cause = endCause({ status: run.status as RunStatus, ...(run.reason === undefined ? {} : { reason: run.reason }) });
  return cause?.kind === "provider" && !AFTER_THE_CODE.has(cause.agent) && !REQUEST_AT_FAULT.test(run.reason ?? "");
}

/** The most Switchyard keeps of what a call says it belongs to. */
const SESSION_CHARS = 64;

/**
 * What one go at a task is called where a service keeps an account of its calls, so that what each go cost can be
 * read off there: when the benchmark started, the task, and who did it which time. A long name of a task is cut,
 * and never what tells one go at it from another.
 */
export function benchmarkSession(startedAt: string, task: string, crew: Crew, round: number): string {
  const when = `bench:${startedAt.replace(/\D/g, "").slice(0, 14)}:`;
  const which = `${crew === "team" ? "" : `-${crew}`}${round > 1 ? `-${round}` : ""}`;
  return `${when}${task.slice(0, SESSION_CHARS - when.length - which.length)}${which}`;
}

async function runOne(loaded: LoadedTask, crew: Crew, round: number, options: BenchmarkOptions, session: string): Promise<{ result: BenchmarkTaskResult; diff: string }> {
  if (!(await exists(loaded.base))) return { result: { ...empty(loaded, crew, "skipped", notHere(loaded)), round }, diff: "" };
  const workspace = await prepareTask(loaded, await mkdtemp(path.join(tmpdir(), `ensemble-bench-${loaded.task.id}-${crew}-`)), options.sandbox);
  try {
    const done = await workOn(loaded, crew, round, options, workspace, session);
    return { result: { ...done.result, round }, diff: done.diff };
  } finally {
    // What it came to is in the result and the diff. A real project, installed and built, takes room a long
    // benchmark cannot spare.
    await workspace.dispose();
    await rm(workspace.root, { recursive: true, force: true });
  }
}

async function workOn(loaded: LoadedTask, crew: Crew, round: number, options: BenchmarkOptions, workspace: Workspace, session: string): Promise<{ result: BenchmarkTaskResult; diff: string }> {
  const { task } = loaded;
  if (task.source !== undefined && !workspace.isolated) return { result: empty(loaded, crew, "skipped", NEEDS_ISOLATION), diff: "" };
  if (crew === "aider" && options.outside === undefined) return { result: empty(loaded, crew, "skipped", "Aider is not set up for this benchmark"), diff: "" };
  const started = Date.now();
  // The project is read as the app reads one before a run: what it is built with, its own instructions for
  // agents, and what its tools need in their environment. Whoever does the task is told the same.
  const { reading, failed } = await installTask(loaded, workspace);
  if (failed !== undefined) return { result: empty(loaded, crew, "setup_failed", failed), diff: "" };
  const before = await snapshot(workspace);
  const tests = await keepTests(loaded, workspace);

  const store = options.storeFor?.(task, crew, round) ?? new MemoryEventStore();
  const given = {
    request: { title: task.title, body: task.body },
    workspace,
    provider: inSession(options.provider, session),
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
    ...(options.onEvent === undefined ? {} : { onEvent: (event: RunEvent) => options.onEvent?.(task, event, crew, round) }),
    ...(options.now === undefined ? {} : { now: options.now }),
  };
  const without = leftOff(crew);
  // What a role is worth shows only on a team, so beside a team that lacks one, the team has the job from the start too.
  if ((options.crews ?? []).some((one) => leftOff(one) !== undefined) && resolveConfig(given.config).team === "sized") given.config.team = "planned";
  const harness = options.outside;
  let run: RunResult;
  if (crew === "alone") run = await runSolo(given);
  else if (crew === "aider" && harness !== undefined) {
    try {
      run = await runOutside({
        request: given.request,
        workspace,
        harness,
        session,
        config: given.config,
        ...(reading.facts.rules === undefined || reading.facts.rules.path === "" ? {} : { rules: reading.facts.rules.path }),
        store,
        ...(options.onEvent === undefined ? {} : { onEvent: (event: RunEvent) => options.onEvent?.(task, event, crew, round) }),
        ...(options.onKept === undefined ? {} : { keep: (name: string, text: string) => options.onKept?.(task, crew, round, name, text) }),
        ...(options.now === undefined ? {} : { now: options.now }),
      });
    } catch (error) {
      // A harness that is not on this machine did not do the task, so the task is left out for it, not failed.
      if (error instanceof HarnessMissing) return { result: empty(loaded, crew, "skipped", error.message), diff: "" };
      throw error;
    }
  } else {
    run = await runTeam({
      ...given,
      ...(without === undefined ? {} : { config: { ...given.config, without: [without] } }),
      approve: async () => ({ approved: true, by: "benchmark" }),
    });
  }

  // What the team changed outside the tests, taken before scoring puts the tests back.
  const after = await snapshot(workspace);
  const changed = [...new Set([...before.keys(), ...after.keys()])]
    .filter((file) => !isTestPath(testsOf(task), file) && before.get(file) !== after.get(file))
    .sort();
  const diff = changed
    .map((file) => `### ${file}\n${unifiedDiff(before.get(file) ?? "", after.get(file) ?? "", 3)}`)
    .join("\n\n");

  const cut = cutOff(run);
  const checks = cut ? [] : await scoreTask(loaded, workspace, tests);
  const view = projectRun(run.events);
  const solved = !cut && checks.every((c) => c.passed);
  const sized = run.events.findLast((e) => e.type === "team.sized");
  const finished = run.events.findLast((e) => e.type === "run.finished");
  const result: BenchmarkTaskResult = {
    id: task.id,
    crew,
    kind: task.kind,
    title: task.title,
    ...sourceOf(task),
    status: cut ? "cut_off" : run.status,
    ...(run.reason === undefined ? {} : { reason: run.reason }),
    checks,
    solved,
    // Aider makes no claim of its own: it answers its one message and stops, so a run of its that ends is not a
    // word that the work is right.
    overclaimed: crew !== "aider" && run.status === "succeeded" && !solved,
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
    ...(sized?.type === "team.sized" ? { size: sized.size } : {}),
    ...(finished?.type === "run.finished" && finished.remarks !== undefined ? { remarks: finished.remarks } : {}),
    ...(finished?.type === "run.finished" && finished.start !== undefined ? { start: finished.start } : {}),
    ...(finished?.type === "run.finished" && finished.unrun !== undefined ? { unrun: finished.unrun } : {}),
  };
  return { result, diff };
}

/**
 * What a crew did over its runs, and over its tasks: one run a task, or several. Only runs that were scored
 * count, for what they spent as well: what half a run spent says nothing of what a task costs.
 */
function summarize(runs: readonly BenchmarkTaskResult[]): BenchmarkSummary {
  const scored = runs.filter((t) => t.checks.length > 0);
  // Each task's share of its runs that solved it. Tasks, not runs, are what the work is drawn from, so how sure
  // the overall share is comes from how much the tasks differ, and a task done five times counts once.
  const byTask = new Map<string, boolean[]>();
  for (const run of scored) byTask.set(run.id, [...(byTask.get(run.id) ?? []), run.solved]);
  const shares = [...byTask.values()].map((solved) => solved.filter(Boolean).length / solved.length);
  const rate = shares.length === 0 ? 0 : shares.reduce((sum, share) => sum + share, 0) / shares.length;
  const variance = shares.length < 2 ? 0 : shares.reduce((sum, share) => sum + (share - rate) ** 2, 0) / (shares.length - 1);
  return {
    trials: scored.reduce((sum, t) => sum + t.trials.made, 0),
    trialsFailed: scored.reduce((sum, t) => sum + t.trials.failed, 0),
    commands: scored.reduce((sum, t) => sum + t.commands, 0),
    scored: scored.length,
    solved: scored.filter((t) => t.solved).length,
    tasks: byTask.size,
    rate,
    margin: shares.length < 2 ? 0 : 1.96 * Math.sqrt(variance / shares.length),
    always: shares.filter((share) => share === 1).length,
    never: shares.filter((share) => share === 0).length,
    sometimes: shares.filter((share) => share > 0 && share < 1).length,
    reportedSuccess: scored.filter((t) => t.status === "succeeded").length,
    overclaimed: scored.filter((t) => t.overclaimed).length,
    checksPassed: scored.reduce((sum, t) => sum + t.checks.filter((c) => c.passed).length, 0),
    checksTotal: scored.reduce((sum, t) => sum + t.checks.length, 0),
    modelCalls: scored.reduce((sum, t) => sum + t.modelCalls, 0),
    tokens: scored.reduce((sum, t) => sum + t.tokens, 0),
    durationSec: scored.reduce((sum, t) => sum + t.durationSec, 0),
  };
}

/**
 * How many runs in a row the model service may cut off before the benchmark stops: it has stopped answering. It
 * takes one more than are done side by side where that is more, since one short outage can cut all of those off.
 */
const CUT_OFF_IN_A_ROW = 3;
/** How long to wait after one before starting another, so that a short outage is over by then. */
const CUT_OFF_WAIT_MS = 60_000;

export async function runBenchmark(options: BenchmarkOptions): Promise<BenchmarkReport> {
  const startedAt = (options.now?.() ?? new Date()).toISOString();
  const crews: Crew[] = options.crews === undefined || options.crews.length === 0 ? ["team"] : [...new Set(options.crews)];
  const repeats = Math.max(1, Math.floor(options.repeats ?? 1));
  const results = new Map<string, BenchmarkTaskResult>();
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const parallel = Math.max(1, options.parallel ?? 1);
  let cutInARow = 0;
  // Each crew does each task on a copy of its own, every time. One round of every task by every crew comes
  // before the next, and a task's crews are next to each other in it, so a benchmark that is cut short leaves
  // whole rounds and pairs to compare.
  const queue = Array.from({ length: repeats }, (_, index) => index + 1).flatMap((round) => options.tasks.flatMap((loaded) => crews.map((crew) => ({ loaded, crew, round }))));
  const worker = async (): Promise<void> => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const { result, diff } = await runOne(next.loaded, next.crew, next.round, options, benchmarkSession(startedAt, next.loaded.task.id, next.crew, next.round));
      results.set(`${next.round}/${next.crew}/${next.loaded.task.id}`, result);
      await options.onResult?.(result, diff);
      if (result.status === "cut_off") {
        cutInARow += 1;
        // Every run after this one would end the same way, so none of them is started.
        if (cutInARow >= Math.max(CUT_OFF_IN_A_ROW, parallel + 1)) queue.length = 0;
        if (queue.length > 0) await sleep(CUT_OFF_WAIT_MS);
      } else if (result.checks.length > 0) cutInARow = 0;
    }
  };
  await Promise.all(Array.from({ length: parallel }, worker));

  const rounds = Array.from({ length: repeats }, (_, index) => index + 1);
  const tasks = options.tasks.flatMap((t) =>
    crews.flatMap((crew) => rounds.map((round) => results.get(`${round}/${crew}/${t.task.id}`) ?? { ...empty(t, crew, "cut_off", "not started: the model service had stopped answering"), round })),
  );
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
    repeats,
    tasks,
    summary: by[crews[0] ?? "team"] ?? summarize([]),
    by,
  };
}

const ROLE_WORDS: Record<AblatableRole, string> = { tech_lead: "tech lead", reviewer: "reviewer", qa: "QA", security: "security reviewer", release: "release engineer" };

/** Who a crew is, in words. */
export const CREW_WORDS: Record<Crew, string> = {
  team: "the team",
  alone: "one agent alone",
  aider: "Aider",
  ...(Object.fromEntries(ABLATABLE_ROLES.map((role) => [`without-${role}`, `the team without its ${ROLE_WORDS[role]}`])) as Record<`without-${AblatableRole}`, string>),
};

const minutes = (seconds: number): string => (seconds < 120 ? `${seconds} s` : `${Math.round(seconds / 60)} min`);
const percent = (share: number): string => `${Math.round(share * 100)}%`;

const DID_IT = { one: "one agent and a reviewer", small: "one developer of the team and a reviewer", whole: "the whole team" } as const;

/** Who of the team did how many of the jobs that were scored. Empty where no job was sized. */
function doneBy(runs: readonly BenchmarkTaskResult[]): string {
  const scored = runs.filter((run) => run.checks.length > 0);
  return (["one", "small", "whole"] as const)
    .map((size) => ({ size, n: scored.filter((run) => run.size === size).length }))
    .filter(({ n }) => n > 0)
    .map(({ size, n }, at) => `${n} ${at === 0 ? "done " : ""}by ${DID_IT[size]}`)
    .join(", ");
}

/** How one crew did on one task, in one run or over several: a word for it, the rest of its line, and the checks it failed. */
function taskLine(runs: readonly BenchmarkTaskResult[]): { verdict: string; rest: string; failed: string[] } {
  const scored = runs.filter((run) => run.checks.length > 0);
  const first = runs[0];
  if (first === undefined) return { verdict: "--    ", rest: "not run", failed: [] };
  if (scored.length === 0) return { verdict: "--    ", rest: `${first.status} (${first.reason ?? "no reason given"})`, failed: [] };
  const average = (of: (run: BenchmarkTaskResult) => number): number => Math.round(scored.reduce((sum, run) => sum + of(run), 0) / scored.length);
  // One agent, or another harness, has no review to send work back from: what it went round on is the tests.
  const byTests = first.crew === "alone" || first.crew === "aider";
  const rework = (run: BenchmarkTaskResult): number => (byTests ? run.testRuns : run.reworkRounds);
  const reworkWords = byTests ? "test run(s)" : "rework round(s)";
  if (runs.length === 1) {
    const passed = first.checks.filter((c) => c.passed).length;
    return {
      verdict: first.solved ? "SOLVED" : first.overclaimed ? "WRONG " : "FAILED",
      rest: `${passed}/${first.checks.length} checks, run ${first.status}, ${first.modelCalls} calls, ${first.tokens} tokens, ${rework(first)} ${reworkWords}${first.size === undefined ? "" : `, by ${DID_IT[first.size]}`}${first.remarks === undefined ? "" : `, ${first.remarks} remark(s) of the reviewer's left to judge`}${first.start === undefined ? "" : `, with the project's tests started another way${first.start.before === "failed" ? " and failing the old way" : ""}${first.start.still === undefined ? "" : `. ${stillSaid(first.start.still, "the project had").slice(0, -1)}`}`}${first.unrun === undefined ? "" : `. ${unrunSaid(first.unrun).slice(0, -1)}`}`,
      failed: first.checks.filter((c) => !c.passed).map((c) => c.name),
    };
  }
  const solved = scored.filter((run) => run.solved).length;
  const wrong = scored.filter((run) => run.overclaimed).length;
  // A check that failed in any run is named, with how many runs it failed in.
  const failedIn = new Map<string, number>();
  for (const run of scored) for (const check of run.checks) if (!check.passed) failedIn.set(check.name, (failedIn.get(check.name) ?? 0) + 1);
  return {
    verdict: `${solved}/${scored.length}`.padEnd(6),
    rest:
      `solved ${solved} of ${scored.length} runs${wrong === 0 ? "" : `, ${wrong} called a success and wrong`}` +
      `${scored.length < runs.length ? `, ${runs.length - scored.length} not scored` : ""}; on average ${average((run) => run.modelCalls)} calls, ` +
      `${average((run) => run.tokens)} tokens, ${average(rework)} ${reworkWords}`,
    failed: [...failedIn].map(([name, count]) => `${name} (in ${count} of ${scored.length})`),
  };
}

/** How sure the share of tasks solved is, in words, for a summary over several runs or several tasks. */
function shareLine(of: BenchmarkSummary): string {
  if (of.rate === undefined || of.tasks === undefined || of.tasks === 0) return "";
  // How far the share may be off can only be told from how much tasks differ, and one task cannot differ.
  return `${percent(of.rate)} of each task's runs on average${of.tasks < 2 ? "" : `, give or take ${percent(of.margin ?? 0)} over tasks like these`}`;
}

/** What is said of the runs the model service cut off, which nothing else in a summary counts. */
function cutOffLines(report: BenchmarkReport, label: (word: string) => string): string[] {
  const cut = report.tasks.filter((run) => run.status === "cut_off");
  if (cut.length === 0) return [];
  const used = (of: (run: BenchmarkTaskResult) => number): number => cut.reduce((sum, run) => sum + of(run), 0);
  return [
    `${label("Cut off")}${cut.length} of ${report.tasks.length} runs, which are not scored: the model service stopped answering before they were done. They used ${used((run) => run.modelCalls)} model calls and ${used((run) => run.tokens)} tokens`,
    `${label("")}To do them later: --only ${[...new Set(cut.map((run) => run.id))].join(",")}`,
  ];
}

export function summarizeBenchmark(report: BenchmarkReport): string {
  const { summary } = report;
  // A report written before there was anyone but the team says nothing of who did the work.
  const crews: readonly Crew[] = report.crews ?? ["team"];
  const repeats = report.repeats ?? 1;
  const runsWord = repeats > 1 ? "runs" : "tasks";
  const roles = Object.entries(report.models.roles).map(([role, model]) => ` ${role}=${model}`);
  const desks =
    // The same benchmark with desks off is the comparison that says what they bought.
    report.desks.trial || report.desks.commands
      ? `Desks     ${report.desks.trial ? `${summary.trials} change(s) tried before review, ${summary.trialsFailed} of them failing the project's tests` : "no trials"}; ` +
        `${report.desks.commands ? `${summary.commands} command(s) run by agents` : "no commands for agents"}`
      : `Desks     off: no change was tried before review, and agents ran no commands`;
  // A name that stands for others, as a route of Switchyard's does, says nothing of who did the work.
  const asked = new Set([report.models.strong, report.models.fast, ...Object.values(report.models.roles)]);
  const answered = [...new Set(report.tasks.flatMap((task) => task.models))].filter((model) => !asked.has(model)).sort();
  const lines = [`Models    strong=${report.models.strong} fast=${report.models.fast}${roles.join("")}`, ...(answered.length === 0 ? [] : [`Answered  by ${answered.join(", ")}`])];
  const ids = [...new Set(report.tasks.map((task) => task.id))];
  const runsOf = (id: string, crew: Crew): BenchmarkTaskResult[] => report.tasks.filter((one) => one.id === id && one.crew === crew);

  const jobs = doneBy(report.tasks.filter((run) => run.crew === "team"));

  if (crews.length === 1) {
    const crew = crews[0] ?? "team";
    const who = CREW_WORDS[crew];
    const share = shareLine(summary);
    lines.push(
      ...(crew === "team" ? [] : [crew === "aider" ? `Who       ${who}, with the model that writes the team's code and the same budget` : `Who       ${who}, with the same model, tools and budget a team would have`]),
      ...(repeats > 1 ? [`Repeats   every task ${repeats} times, each time on a fresh copy`] : []),
      `Solved    ${summary.solved} of ${summary.scored} ${runsWord} (every hidden check passed)`,
      ...(repeats > 1 && share !== "" ? [`Share     ${share}; ${summary.always ?? 0} task(s) solved every time, ${summary.never ?? 0} never, ${summary.sometimes ?? 0} some of the times`] : []),
      `Checks    ${summary.checksPassed} of ${summary.checksTotal} passed`,
      crew === "aider"
        ? `Reported  Aider makes no claim that its work is right: it answers the request and stops`
        : `Reported  ${who} called ${summary.reportedSuccess} of ${summary.scored} runs a success; ${summary.overclaimed} of those failed a hidden check`,
      `Cost      ${summary.modelCalls} model calls, ${summary.tokens} tokens`,
      ...(jobs === "" ? [] : [`Jobs      ${jobs}`]),
      ...(crew === "alone" ? [] : [desks]),
      ...cutOffLines(report, (word) => word.padEnd(10)),
      "",
    );
    for (const id of ids) {
      const { verdict, rest, failed } = taskLine(runsOf(id, crew));
      lines.push(`  ${verdict}  ${id}: ${rest}`);
      for (const name of failed) lines.push(`            failed: ${name}`);
    }
    return lines.join("\n");
  }

  // The comparison: the same tasks, each on a fresh copy, scored by the same checks.
  const width = Math.max(...crews.map((crew) => CREW_WORDS[crew].length));
  const same = crews.includes("aider") ? "with the same budget, and Aider with the model that writes the team's code" : "with the same model, tools and budget";
  lines.push(`Who       ${crews.map((crew) => CREW_WORDS[crew]).join(", then ")}, each on a fresh copy of each task, ${same}`);
  if (repeats > 1) lines.push(`Repeats   every task ${repeats} times by each, each time on a fresh copy`);
  lines.push("");
  const team = report.by.team;
  for (const crew of crews) {
    const of = report.by[crew] ?? summary;
    // Beside the team, a crew that leaves a role off says what leaving it off did: the share of runs that solved
    // their task, and what it spent.
    const against =
      team !== undefined && crew !== "team" && leftOff(crew) !== undefined && team.scored > 0 && of.scored > 0
        ? ` (${signed(Math.round((of.solved / of.scored - team.solved / team.scored) * 100))} points of runs solved, ${signed(team.tokens === 0 ? 0 : Math.round(((of.tokens - team.tokens) / team.tokens) * 100))}% tokens, against the team)`
        : "";
    lines.push(
      `${CREW_WORDS[crew].padEnd(width)}  solved ${of.solved} of ${of.scored}${repeats > 1 ? " runs" : ""}, ${of.checksPassed} of ${of.checksTotal} checks passed, ` +
        `${crew === "aider" ? "no claim of success" : `${of.overclaimed} called a success and wrong`}, ${of.modelCalls} model calls, ${of.tokens} tokens, ${minutes(of.durationSec)}${against}`,
    );
    if (repeats > 1 && shareLine(of) !== "") lines.push(`${" ".repeat(width)}  ${shareLine(of)}`);
    if (crew === "team" && jobs !== "") lines.push(`${" ".repeat(width)}  ${jobs}`);
  }
  if (crews.some((crew) => crew !== "alone")) lines.push(desks.replace(/^Desks     /, `${"desks".padEnd(width)}  `));
  lines.push(...cutOffLines(report, (word) => word.toLowerCase().padEnd(width + 2)), "");
  for (const id of ids) {
    lines.push(`  ${id}`);
    for (const crew of crews) {
      const runs = runsOf(id, crew);
      if (runs.length === 0) {
        lines.push(`    ${CREW_WORDS[crew].padEnd(width)}  not run`);
        continue;
      }
      const { verdict, rest, failed } = taskLine(runs);
      lines.push(`    ${CREW_WORDS[crew].padEnd(width)}  ${verdict}  ${rest}`);
      for (const name of failed) lines.push(`    ${" ".repeat(width)}    failed: ${name}`);
    }
  }
  return lines.join("\n");
}

const signed = (n: number): string => (n > 0 ? `+${n}` : n < 0 ? `\u2212${-n}` : "0");
