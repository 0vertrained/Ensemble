/**
 * A project's reading, put to use: the project in a folder is read, what a person typed is laid over what was
 * found, the machine is asked whether it can run the project at all, and a run that is picked up again is given
 * back the reading it began with, from its own log.
 *
 * What a person typed always wins. After that come the commands the project names for itself, then the usual
 * ones for what it is built with, and last the app's own, for a project nothing was recognised in.
 */
import type { ProjectFacts, TeamConfig } from "./engine.js";
import type { EventBody, RunEvent } from "./events.js";
import { RULES_CHARS, ignoredNames, missingProgram, probeFor, readProject, type Machine, type Origin } from "./project.js";
import type { ProjectSetting, Workspace } from "./workspace.js";

/** What a run can be told about a project's commands by the person who starts it. */
export interface TypedCommands {
  setup?: string | undefined;
  testCommand?: string | undefined;
  testDir?: string | undefined;
}

export interface Reading {
  /** What the run is told, and what its log keeps. */
  facts: ProjectFacts;
  /** The part of the team's settings that comes from the project. */
  config: Pick<TeamConfig, "testCommand" | "testDir" | "testFiles" | "testStyle">;
  /** What the run's workspace, and every copy of it, is told. */
  setting: ProjectSetting;
  /** The programs the commands that were found start with. Empty where every command was typed. */
  needs: string[];
}

/** The test command and the test folder of a project nothing was recognised in, and nobody typed any for. */
const OWN = { testCommand: "npm test", testDir: "test/" } as const;

/**
 * Names left out the first time a project is looked over, before anything says what it is built with: the
 * folders a language's tools install into. Without this a folder that has been worked in is listed with tens of
 * thousands of files that are no part of it.
 */
const INSTALLED = [".venv", "venv", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".tox", ".nox", ".eggs", "*.egg-info", "*.pyc", ".gopath", ".cargo-home", ".m2", ".gradle", ".gradle-home", ".bundle-gems", ".nuget-packages", ".dotnet-home", ".mix-home", ".hex-home", ".deno-dir", ".next", ".nuxt", ".svelte-kit", ".turbo", ".parcel-cache"];

const slashed = (dir: string): string => (dir === "" || dir.endsWith("/") ? dir : `${dir}/`);

/** Ask, in one command, which of `programs` run where a workspace's commands run. `unasked` is why nothing could be asked at all. */
async function ask(workspace: Workspace, programs: readonly string[]): Promise<{ there: Set<string>; unasked?: string }> {
  if (programs.length === 0) return { there: new Set() };
  const script = programs.map((program) => `if ${probeFor(program)} >/dev/null 2>&1; then echo "runs:${program}"; fi`).join("; ");
  const result = await workspace.run(script, 120_000);
  // A command that was never started says nothing about what is installed.
  if (result.stoppedFor === "disk") return { there: new Set(), unasked: result.outputTail.trim() };
  return { there: new Set([...result.outputTail.matchAll(/^runs:(\S+)$/gm)].map((match) => match[1] as string)) };
}

/** The programs of `programs` that run where a workspace's commands run. Asked once, in one command. */
export async function programsThatRun(workspace: Workspace, programs: readonly string[]): Promise<Set<string>> {
  return (await ask(workspace, programs)).there;
}

/** Which installers a machine has, where a stack can be installed with more than one. */
export async function machineOf(workspace: Workspace): Promise<Machine> {
  const there = await programsThatRun(workspace, ["python3-venv", "uv", "poetry"]);
  return { has: (program) => there.has(program) };
}

/** The languages a run can be made on, each with the programs it cannot do without. */
const LANGUAGES: { name: string; needs: string[] }[] = [
  { name: "Node", needs: ["node", "npm"] },
  { name: "Python", needs: ["python3", "python3-venv"] },
  { name: "Go", needs: ["go"] },
  { name: "Rust", needs: ["cargo"] },
  { name: "Java with Maven", needs: ["java", "mvn"] },
  { name: "Java or Kotlin with Gradle", needs: ["java", "gradle"] },
  { name: "Ruby", needs: ["ruby", "bundle"] },
  { name: "PHP", needs: ["php", "composer"] },
  { name: ".NET", needs: ["dotnet"] },
  { name: "Elixir", needs: ["mix"] },
  { name: "Deno", needs: ["deno"] },
];

/**
 * Which languages' tools run where a workspace's commands run, and which do not. Asked in one command. A
 * language whose tools are installed for one account only, or somewhere a run's commands cannot see, is among
 * the ones that do not: that is the place a run would look for them. The workspace should have been told what
 * a run's commands are told (TOOL_ENV), since some tools will not start without a folder of their own to write to.
 */
export async function languagesHere(workspace: Workspace): Promise<{ has: string[]; lacks: string[] }> {
  const there = await programsThatRun(workspace, [...new Set(LANGUAGES.flatMap((one) => one.needs))]);
  const has: string[] = [];
  const lacks: string[] = [];
  for (const one of LANGUAGES) {
    if (one.needs.every((program) => there.has(program))) has.push(one.name);
    // Python that cannot make an environment can still run a project with nothing to install.
    else if (one.name === "Python" && there.has("python3")) lacks.push("Python projects that have something to install (python3 is here without its venv module)");
    else lacks.push(one.name);
  }
  return { has, lacks };
}

/**
 * Read the project in `at`, and lay what was typed over what was found. `at` is only looked at: nothing is
 * written and nothing is run there.
 */
export async function readWorkspace(at: Workspace, typed: TypedCommands = {}, machine?: Machine): Promise<Reading> {
  at.configure({ ignore: [...INSTALLED, ...ignoredNames((await at.read(".gitignore").catch(() => null)) ?? "")] });
  const list = await at.list(20_000);
  const read = await readProject({ list, read: (path) => at.read(path).catch(() => null) }, machine);

  const setup = typed.setup?.trim() ? ({ command: typed.setup.trim(), from: "you" } as const) : read.setup;
  const test = typed.testCommand?.trim() ? ({ command: typed.testCommand.trim(), from: "you" } as const) : (read.test ?? ({ command: OWN.testCommand, from: "default" } as const));
  const tests = typed.testDir?.trim()
    ? { dir: slashed(typed.testDir.trim()), files: read.tests?.files ?? [], from: "you" as const, ...(read.tests === undefined ? {} : { how: read.tests.how }) }
    : read.tests === undefined
      ? { dir: OWN.testDir, files: [], from: "default" as const }
      : { dir: read.tests.dir, files: read.tests.files, from: "stack" as const, how: read.tests.how };
  // Commands a person typed are theirs to answer for. Only the ones that were found are checked against the machine.
  const found = (setup !== undefined && setup.from !== "you") || test.from === "stack" || test.from === "rules";
  return {
    facts: {
      ...(read.stack === undefined ? {} : { stack: read.stack }),
      ...(setup === undefined ? {} : { setup }),
      ...(read.build === undefined ? {} : { build: read.build }),
      test,
      tests,
      ...(read.ignore.length === 0 ? {} : { ignore: read.ignore }),
      ...(Object.keys(read.env).length === 0 ? {} : { env: read.env }),
      ...(read.rules === undefined ? {} : { rules: read.rules }),
      // A command that was passed over is worth saying only where the stack's own was used in its place.
      ...(read.passedOver.length === 0 ? {} : { passedOver: read.passedOver.filter((one) => (one.kind === "setup" ? setup?.from : test.from) !== "you") }),
    },
    config: { testCommand: test.command, testDir: tests.dir, testFiles: tests.files, testStyle: tests.how ?? "" },
    setting: { env: read.env, ignore: read.ignore },
    needs: found ? read.needs : [],
  };
}

/**
 * Why a run on this project cannot start on this machine, or undefined when it can: the first program its
 * commands need that does not run where a run's commands run. `workspace` is where it is tried.
 */
export async function cannotRunHere(workspace: Workspace, reading: Reading): Promise<string | undefined> {
  if (reading.needs.length === 0) return undefined;
  const { there, unasked } = await ask(workspace, reading.needs);
  // A disk too full to start a command on is the thing to say, and not that a language is missing.
  if (unasked !== undefined) return `No run can start on this machine as it is. ${unasked.replace(/^Not run: /, "A command was not run: ")}`;
  const missing = reading.needs.find((program) => !there.has(program));
  return missing === undefined ? undefined : missingProgram(reading.facts.stack ?? "this kind of project", missing);
}

/**
 * Where a command came from, in words that follow the command in a sentence: "tested with `go test ./...`, the
 * usual command for Go".
 */
export function commandFrom(from: Origin, project: { stack?: string | undefined; rules?: { path: string } | undefined }): string {
  if (from === "you") return "which you typed";
  if (from === "rules") return `which the project's ${project.rules?.path ?? "own instructions"} names`;
  if (from === "stack") return `the usual command for ${project.stack ?? "this kind of project"}`;
  return "the app's own command, since nothing in the project says what it is built with";
}

/** What the log says of a reading: the same line a run writes when it starts. */
export function projectEvent(project: ProjectFacts): EventBody {
  const { rules } = project;
  return {
    type: "project.read",
    ...(project.stack === undefined ? {} : { stack: project.stack }),
    ...(project.setup === undefined ? {} : { setup: project.setup }),
    ...(project.build === undefined ? {} : { build: project.build }),
    test: project.test,
    tests: project.tests,
    ...(project.ignore === undefined || project.ignore.length === 0 ? {} : { ignore: project.ignore }),
    ...(project.env === undefined || Object.keys(project.env).length === 0 ? {} : { env: project.env }),
    ...(rules === undefined ? {} : { rules: { path: rules.path, chars: rules.chars, cut: rules.cut, more: rules.more.length } }),
    ...(project.passedOver === undefined || project.passedOver.length === 0 ? {} : { passedOver: project.passedOver }),
  };
}

/**
 * The reading a run began with, from its log, for picking the run up again: the same commands, the same place
 * for tests, the same folders left out. The project's own instructions are read again from the record of the
 * files as the run found them, so the team is shown what it was shown before, whatever the run has since done
 * to that file.
 */
export function readingFromLog(events: readonly RunEvent[], before: ReadonlyMap<string, string>): Reading | undefined {
  const read = events.find((event) => event.type === "project.read");
  if (read?.type !== "project.read") return undefined;
  // Instructions kept in folders only have no file of their own at the top to read again.
  const text = read.rules === undefined ? undefined : read.rules.path === "" ? "" : before.get(read.rules.path)?.trim();
  const rules =
    read.rules === undefined || text === undefined
      ? undefined
      : {
          path: read.rules.path,
          text: text.length > RULES_CHARS ? text.slice(0, RULES_CHARS).trimEnd() : text,
          chars: read.rules.chars,
          cut: read.rules.cut,
          more: [...before.keys()].filter((one) => one !== read.rules?.path && /(^|\/)AGENTS\.md$/.test(one)).slice(0, 20),
        };
  return {
    facts: {
      ...(read.stack === undefined ? {} : { stack: read.stack }),
      ...(read.setup === undefined ? {} : { setup: read.setup }),
      ...(read.build === undefined ? {} : { build: read.build }),
      test: read.test,
      tests: read.tests,
      ...(read.ignore === undefined ? {} : { ignore: read.ignore }),
      ...(read.env === undefined ? {} : { env: read.env }),
      ...(rules === undefined ? {} : { rules }),
      ...(read.passedOver === undefined ? {} : { passedOver: read.passedOver }),
    },
    config: { testCommand: read.test.command, testDir: read.tests.dir, testFiles: read.tests.files, testStyle: read.tests.how ?? "" },
    setting: { ...(read.env === undefined ? {} : { env: read.env }), ...(read.ignore === undefined ? {} : { ignore: read.ignore }) },
    needs: [],
  };
}
