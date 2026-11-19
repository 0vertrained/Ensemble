/**
 * Reading a project before a team works on it: what it is built with, how it is installed and tested, where
 * its tests live, and what the project itself tells agents to do.
 *
 * Nothing here runs anything, and no model is asked. The commands come from a fixed table, chosen by which
 * files the project has: a `go.mod` means `go test ./...`. A project can also name its own commands, in the
 * file it keeps for agents (AGENTS.md). Those are text someone else wrote, so one is taken only when it is
 * plain: a program this kind of project is built with, followed by simple words, with nothing in it a shell
 * would act on. Anything else is passed over, and said to have been.
 *
 * Every stack also says where its tools keep what they fetch. A team tries each change on a copy of the
 * project, with no network, so what was installed has to be inside the project's folder to be copied with it.
 */

/** Where a command or a folder came from: typed by a person, named by the project's own rules, or the usual one for its stack. */
export type Origin = "you" | "rules" | "stack" | "default";

export interface ProjectFiles {
  /** Every file of the project, as paths from its top folder. */
  readonly list: readonly string[];
  /** A file's text, or null when it is not there or cannot be read. */
  read(path: string): Promise<string | null>;
}

/** What can be started where a run's commands run. */
export interface Machine {
  has(program: string): boolean;
}

export interface TestLayout {
  /** The folder tests live in, ending in a slash. Empty when they live beside the code. */
  dir: string;
  /** Names that mark a file as a test wherever it is, such as `*_test.go`. */
  files: string[];
  /** How a test is written here, for whoever writes one with none to copy from. */
  how: string;
}

export interface ProjectRules {
  /** The file at the top of the project. Empty when the project keeps its instructions in its folders only. */
  path: string;
  /** The text the team is shown. */
  text: string;
  /** How long the file is. */
  chars: number;
  /** True when the file was longer than what is shown. */
  cut: boolean;
  /** Other files of the same kind deeper in the project, each for its own folder. */
  more: string[];
}

export interface PassedOver {
  kind: "setup" | "test";
  command: string;
  why: string;
}

export interface ProjectRead {
  /** A name for the stack that does not change, such as "python". Left out when nothing was recognised. */
  kind?: string;
  /** What a person calls it: "Python (pytest)". */
  stack?: string;
  /** The programs the commands start with. */
  needs: string[];
  /** The command that installs the project. It runs once, with the network, before anything else. */
  setup?: { command: string; from: "rules" | "stack" };
  /**
   * The command that builds the project and its tests once, and runs none of them. A copy of the project made
   * after it starts from what was built, and not from nothing. It runs shut in like any other, with no network.
   */
  build?: string;
  /** The command that runs the project's tests. */
  test?: { command: string; from: "rules" | "stack" };
  tests?: TestLayout;
  /** Names of folders and files that hold what was installed or built, and are no part of the project's source. */
  ignore: string[];
  /** Put in the environment of every command. `{root}` stands for the folder the command runs in. */
  env: Record<string, string>;
  rules?: ProjectRules;
  /** Commands the project's rules name that were not taken, and why. */
  passedOver: PassedOver[];
}

/** The most of a rules file a role is shown. */
export const RULES_CHARS = 12_000;
/** The files a project keeps its instructions for agents in, in the order they are looked for. */
export const RULE_FILES = ["AGENTS.md", "CLAUDE.md", ".github/copilot-instructions.md"] as const;

// ------------------------------------------------------------------ commands a project names for itself

const WORD = /^[A-Za-z0-9_@%+=:,./-]+$/;

/**
 * True when a command is one program from `programs` and simple words after it, or up to three of those joined
 * by `&&`. Nothing a shell would act on gets through: no quotes, no variables, no pipes, no redirects.
 */
export function plainCommand(command: string, programs: readonly string[]): boolean {
  const parts = command.trim().split(/\s+&&\s+/);
  if (command.trim() === "" || parts.length > 3) return false;
  return parts.every((part) => {
    const words = part.split(/\s+/);
    const first = words[0] ?? "";
    const program = first.startsWith("./") ? first.slice(2) : first;
    return programs.includes(program) && words.every((word) => WORD.test(word));
  });
}

const NOT_THE_TESTS = /\b(e2e|end[- ]to[- ]end|integration|lint|format|type-?check|coverage|watch|single|specific|only|one|file|bench|benchmarks?|snapshots?|update|debug|ui)\b/;

/** What a line of prose is about: installing the project, running its tests, or neither. */
function about(text: string): "setup" | "test" | undefined {
  const lower = text.toLowerCase();
  if (/\btests?\b|\btesting\b/.test(lower)) return NOT_THE_TESTS.test(lower) ? undefined : "test";
  if (/\binstall|\bdependenc|\bdeps\b|\bset ?up\b|\bbootstrap\b/.test(lower)) return /\b(run|start|serve|server|build|deploy)\b/.test(lower) ? undefined : "setup";
  return undefined;
}

/** What a command is for, going by the command alone: `npm test` runs tests whatever the sentence around it says. */
function byItself(command: string): "setup" | "test" | undefined {
  const words = command.toLowerCase().split(/\s+/).filter((word) => !word.startsWith("-")).slice(0, 4);
  if (words.some((word) => /^(test|tests|pytest|rspec|phpunit|unittest)$/.test(word))) return "test";
  if (words.slice(1).some((word) => /^(install|ci|sync|restore|fetch|download|deps\.get)$/.test(word))) return "setup";
  return undefined;
}

/**
 * The commands a rules file names for installing the project and for running its tests, in the order it names
 * them. A command is one written as code: on a line that says what it is for, alone on a line under a heading
 * that does, or first in a block of code under one.
 */
export function statedCommands(markdown: string): { setup: string[]; test: string[] } {
  const out = { setup: [] as string[], test: [] as string[] };
  const take = (kind: "setup" | "test" | undefined, command: string): void => {
    const clean = command.trim().replace(/^\$\s+/, "");
    if (kind !== undefined && clean !== "" && !out[kind].includes(clean)) out[kind].push(clean);
  };
  let heading = "";
  let said = "";
  let block: { kind: "setup" | "test" | undefined; lines: string[] } | undefined;
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trim();
    if (block !== undefined) {
      if (/^(```|~~~)/.test(line)) {
        take(block.kind, block.lines.find((one) => one !== "" && !one.startsWith("#")) ?? "");
        block = undefined;
      } else block.lines.push(line);
      continue;
    }
    if (/^(```|~~~)/.test(line)) {
      // The sentence just above a block says what it is, and the heading does when no sentence has.
      block = { kind: about(said) ?? about(heading), lines: [] };
      continue;
    }
    const title = /^#{1,6}\s+(.*)$/.exec(line);
    if (title !== null) {
      heading = title[1] ?? "";
      said = "";
      continue;
    }
    if (line === "") continue;
    const codes = [...line.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? "");
    const words = line.replace(/`[^`]*`/g, " ").replace(/^[-*+\d.)\s]+/, "");
    if (codes.length > 0) {
      const code = codes[0] ?? "";
      const lower = words.toLowerCase();
      // A line that is only code is about its heading. A line with words of its own is about what they say, and
      // where they say nothing of tests or installing, about what the command plainly is: "Always run `npm test`".
      const silent = !/\btests?\b|\btesting\b|\binstall|\bdependenc|\bdeps\b|\bset ?up\b|\bbootstrap\b/.test(lower) && !NOT_THE_TESTS.test(lower);
      const kind = !/[A-Za-z]{3,}/.test(words) ? about(heading) : silent ? byItself(code) : about(words);
      take(kind, code);
    }
    said = words;
  }
  return out;
}

// ------------------------------------------------------------------ what is no part of the source

/**
 * The plain names in a project's .gitignore: folders and files it leaves out by name wherever they are, by name
 * at its top, or by what the name ends with. Patterns with more to them than that are left alone, so nothing is
 * hidden that the project did not plainly leave out. A name the file takes back with `!` is not hidden either.
 */
export function ignoredNames(gitignore: string): string[] {
  const names = new Set<string>();
  const kept: string[] = [];
  for (const raw of gitignore.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    if (line.startsWith("!")) {
      kept.push(line.slice(1).replace(/^\/+|\/+$/g, ""));
      continue;
    }
    const top = line.startsWith("/");
    const name = line.replace(/^\/+|\/+$/g, "");
    if (/^[A-Za-z0-9._-]+$/.test(name) && name !== "." && name !== "..") names.add(top ? `/${name}` : name);
    else if (!top && /^\*\.[A-Za-z0-9_-]+$/.test(name)) names.add(name);
  }
  // A line that keeps something takes back the name it is under, and an ending it has: a list that leaves out
  // "*.json" and keeps "package.json" is read as leaving out no JSON at all, which errs towards showing a file.
  for (const name of kept) {
    for (const one of [...names]) {
      const plain = one.replace(/^\//, "");
      if (plain === name || name.startsWith(`${plain}/`) || (one.startsWith("*.") && name.endsWith(one.slice(1)))) names.delete(one);
    }
  }
  return [...names];
}

/** Whether a path runs through one of the names `ignoredNames` gives back, or one written the same way. */
export function isIgnoredBy(names: readonly string[], relative: string): boolean {
  const segments = relative.split("/");
  return names.some((name) => {
    if (name.startsWith("/")) return segments[0] === name.slice(1);
    if (name.startsWith("*.")) return segments.some((segment) => segment.endsWith(name.slice(1)));
    return segments.includes(name);
  });
}

// ------------------------------------------------------------------ tests

const pattern = (glob: string): RegExp => new RegExp(`^${glob.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);

/**
 * Whether a path is a test, by where the project keeps its tests: under its test folder, in a file with one of
 * the names tests have, or in a folder with a name such folders have wherever it is ("__tests__/").
 */
export function isTestPath(layout: { dir: string; files: readonly string[] }, relative: string): boolean {
  if (layout.dir !== "" && relative.startsWith(layout.dir)) return true;
  const segments = relative.split("/");
  const name = segments.pop() ?? "";
  return layout.files.some((glob) => (glob.endsWith("/") ? segments.includes(glob.slice(0, -1)) : pattern(glob).test(name)));
}

/** Where tests go, in words for a role's instructions: "under tests/", "in files named *_test.go, beside the code they test". */
export function whereTestsGo(layout: { dir: string; files: readonly string[] }): string {
  const names = layout.files.filter((one) => !one.endsWith("/"));
  const folders = layout.files.filter((one) => one.endsWith("/")).map((one) => one.slice(0, -1));
  const named = [...(names.length === 0 ? [] : [`in files named ${names.join(" or ")}`]), ...(folders.length === 0 ? [] : [`in a folder named ${folders.join(" or ")}`])].join(", or ");
  if (layout.dir === "") return `${named}, beside the code they test`;
  return named === "" ? `under ${layout.dir}` : `under ${layout.dir}, or ${named} beside the code they test`;
}

// ------------------------------------------------------------------ what every command is told

/**
 * Where each language's tools keep what they fetch, pointed inside the folder a command runs in. Every command
 * of a run on a project is told all of it, whatever the project is built with and whoever chose the command. A
 * person who types `cd api && cargo test` for a project the app read as something else still has what Cargo
 * fetched in the run's own folder, where it lasts as long as the run does and goes with every copy made of it.
 * Left where the tools would put it themselves, it would be in the command's home folder, and that is a new,
 * empty one for every copy.
 *
 * `{root}` stands for the folder the command finds the project in, and `{home}` for its empty home folder.
 */
export const TOOL_ENV: Readonly<Record<string, string>> = {
  // Node. A project's git hooks are set up on install where there is a repository, and a run's copy has none.
  HUSKY: "0",
  // npm's cache is only for downloading, so it goes in the command's own home, wherever this machine's settings
  // would have put it: that may be a folder a run's commands cannot write to.
  npm_config_cache: "{home}/.npm",
  // The package manager a project pins is fetched once, into the project's folder, and never asked about.
  COREPACK_HOME: "{root}/.corepack",
  COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
  // Python. Nothing is asked, nothing is checked for, and no compiled files are left among the source.
  PYTHONDONTWRITEBYTECODE: "1",
  PIP_DISABLE_PIP_VERSION_CHECK: "1",
  PIP_NO_INPUT: "1",
  UV_LINK_MODE: "copy",
  POETRY_VIRTUALENVS_IN_PROJECT: "true",
  // Go. What it fetches is left removable, and it never fetches a newer Go.
  GOPATH: "{root}/.gopath",
  GOCACHE: "{root}/.gopath/cache",
  GOFLAGS: "-modcacherw",
  GOTOOLCHAIN: "local",
  // Rust.
  CARGO_HOME: "{root}/.cargo-home",
  CARGO_TERM_COLOR: "never",
  // Java. Maven reads this from 3.9 on; the app's own Maven commands say it themselves, for an older one.
  GRADLE_USER_HOME: "{root}/.gradle-home",
  MAVEN_ARGS: "-Dmaven.repo.local={root}/.m2/repository",
  // Ruby.
  BUNDLE_PATH: "{root}/.bundle-gems",
  // .NET.
  NUGET_PACKAGES: "{root}/.nuget-packages",
  DOTNET_CLI_HOME: "{root}/.dotnet-home",
  DOTNET_CLI_TELEMETRY_OPTOUT: "1",
  DOTNET_NOLOGO: "1",
  // Elixir.
  MIX_HOME: "{root}/.mix-home",
  HEX_HOME: "{root}/.hex-home",
  // Deno.
  DENO_DIR: "{root}/.deno-dir",
};

/** The folders those settings make at the top of a project. They are no part of its source, whatever it is built with. */
export const TOOL_FOLDERS: readonly string[] = [".corepack", ".gopath", ".cargo-home", ".gradle-home", ".m2", ".bundle-gems", ".nuget-packages", ".dotnet-home", ".mix-home", ".hex-home", ".deno-dir"];

// ------------------------------------------------------------------ stacks

interface Looking {
  list: readonly string[];
  has(path: string): boolean;
  under(dir: string): boolean;
  read(path: string): Promise<string>;
  machine: Machine;
  stated: { setup: string[]; test: string[] };
}

interface Stack {
  kind: string;
  stack: string;
  needs: string[];
  setup?: string;
  /** Builds the project and its tests once, without running them, for a stack whose first build is the slow one. */
  build?: string;
  test: string;
  tests: TestLayout;
  ignore: string[];
  env: Record<string, string>;
  /** Programs a command from the project's rules may start with and be taken as it stands. */
  speaks: string[];
  /** Decides about commands the generic rule cannot take as they stand. Gives back undefined to leave it to that rule. */
  adopt?: (kind: "setup" | "test", command: string) => { command: string } | { why: string } | undefined;
}

type Reader = { kind: string; markers: (looking: Looking) => boolean; exts: RegExp; read: (looking: Looking) => Promise<Stack> };

const parse = (text: string): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};
const record = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** The folder among `dirs` the project already keeps files in, or the first of them. */
const home = (looking: Looking, dirs: readonly string[]): string => dirs.find((dir) => looking.under(dir)) ?? (dirs[0] as string);

async function node(looking: Looking): Promise<Stack> {
  const pkg = parse(await looking.read("package.json"));
  const named = typeof pkg["packageManager"] === "string" ? (/^(npm|pnpm|yarn|bun)@/.exec(pkg["packageManager"])?.[1] ?? "") : "";
  const pm = named !== "" ? named : looking.has("pnpm-lock.yaml") ? "pnpm" : looking.has("yarn.lock") ? "yarn" : looking.has("bun.lock") || looking.has("bun.lockb") ? "bun" : "npm";
  const depends = ["dependencies", "devDependencies", "optionalDependencies"].some((key) => Object.keys(record(pkg[key])).length > 0) || pkg["workspaces"] !== undefined;
  const install: Record<string, string> = {
    npm: looking.has("package-lock.json") || looking.has("npm-shrinkwrap.json") ? "npm ci" : "npm install",
    pnpm: looking.has("pnpm-lock.yaml") ? "pnpm install --frozen-lockfile" : "pnpm install",
    yarn: looking.has(".yarnrc.yml") ? "yarn install --immutable" : looking.has("yarn.lock") ? "yarn install --frozen-lockfile" : "yarn install",
    bun: looking.has("bun.lock") || looking.has("bun.lockb") ? "bun install --frozen-lockfile" : "bun install",
  };
  const script = record(pkg["scripts"])["test"];
  const own = typeof script === "string" && script.trim() !== "" && !/no test specified/i.test(script) ? script : "";
  const uses = `${own} ${Object.keys({ ...record(pkg["dependencies"]), ...record(pkg["devDependencies"]) }).join(" ")}`;
  const how = /\bvitest\b/.test(uses)
    ? "vitest: describe, it and expect, imported from vitest"
    : /\bjest\b/.test(uses)
      ? "jest: describe, it and expect"
      : /\bmocha\b/.test(uses)
        ? "mocha: describe and it, with an assertion library the project already uses"
        : own === "" || /\bnode\b.*--test\b/.test(own)
          ? "the test runner built into Node: test from node:test, and assert from node:assert/strict"
          : `whatever \`${own}\` runs`;
  const dir = ["test/", "tests/", "__tests__/", "spec/"].find((one) => looking.under(one));
  const beside = looking.list.some((path) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(path) && (dir === undefined || !path.startsWith(dir)));
  // A folder of tests beside the code they test, anywhere in the project, which is how Jest projects keep them.
  const folders = looking.list.some((path) => /\/__tests__\//.test(path));
  return {
    kind: "node",
    stack: `Node (${pm})`,
    needs: ["node", pm],
    ...(depends ? { setup: install[pm] as string } : {}),
    test: own === "" ? "node --test" : pm === "bun" ? "bun run test" : `${pm} test`,
    tests: { dir: dir ?? (beside || folders ? "" : "test/"), files: [...(beside ? ["*.test.*", "*.spec.*"] : []), ...(folders ? ["__tests__/"] : [])], how },
    ignore: ["node_modules", ".next", ".nuxt", ".svelte-kit", ".turbo", ".parcel-cache", "coverage"],
    // pnpm would fetch the version a project names every time it starts, which no test run can: it has no
    // network. It is told to use the one that is installed. These are pnpm's own settings, so only a pnpm
    // project is given them: npm warns about a setting it does not know.
    env: pm === "pnpm" ? { npm_config_manage_package_manager_versions: "false", npm_config_package_manager_strict: "false" } : {},
    speaks: ["npm", "pnpm", "yarn", "bun", "npx", "node", "make"],
  };
}

const PY_REQUIREMENTS = ["requirements.txt", "requirements-dev.txt", "requirements_dev.txt", "dev-requirements.txt", "requirements-test.txt", "requirements_test.txt", "test-requirements.txt", "requirements/dev.txt", "requirements/test.txt"];
const PY_TEST_EXTRAS = new Set(["test", "tests", "testing", "dev", "develop", "development"]);

/** The tables of a TOML file and the names each gives its keys. The values are not read. */
function tomlTables(text: string): Map<string, string[]> {
  const tables = new Map<string, string[]>();
  let table = "";
  for (const line of text.split(/\r?\n/)) {
    const head = /^\s*\[\[?([^\]]+)\]\]?\s*(#.*)?$/.exec(line)?.[1];
    if (head !== undefined) {
      table = head.trim();
      if (!tables.has(table)) tables.set(table, []);
      continue;
    }
    const key = /^\s*("?)([A-Za-z0-9_.-]+)\1\s*=/.exec(line)?.[2];
    if (key !== undefined) tables.set(table, [...(tables.get(table) ?? []), key]);
  }
  return tables;
}

async function python(looking: Looking): Promise<Stack> {
  const pyproject = await looking.read("pyproject.toml");
  const requirements = PY_REQUIREMENTS.filter((file) => looking.has(file));
  const said = [pyproject, await looking.read("setup.cfg"), await looking.read("setup.py"), await looking.read("tox.ini"), ...(await Promise.all(requirements.map((file) => looking.read(file))))].join("\n");
  const tables = tomlTables(pyproject);
  const installable = tables.has("project") || tables.has("tool.poetry") || looking.has("setup.py") || looking.has("setup.cfg");
  const extras = (tables.get("project.optional-dependencies") ?? []).filter((key) => PY_TEST_EXTRAS.has(key.toLowerCase()));
  // A rule that names pytest is as good a sign of it as a file that does.
  const named = looking.stated.test.find((command) => /^(\S+\s+run\s+)?(\S*python3?\s+-m\s+)?(\S*\/)?pytest\b/.test(command));
  const pytest = named !== undefined || /\bpytest\b/.test(said) || looking.has("pytest.ini") || looking.list.some((path) => path === "conftest.py" || path.endsWith("/conftest.py"));
  const dir = home(looking, ["tests/", "test/"]);
  const beside = looking.list.some((path) => /(^|\/)(test_[^/]*|[^/]*_test)\.py$/.test(path) && !path.startsWith(dir));

  const withUv = looking.has("uv.lock") && looking.machine.has("uv");
  const withPoetry = !withUv && looking.has("poetry.lock") && looking.machine.has("poetry");
  const fetches = withUv || withPoetry || requirements.length > 0 || installable || pytest;
  // The project is installed as a copy, never as a link to this folder: a team tries each change on a copy of
  // the project, and a link would have every copy run the code of the first. The folder itself goes first on
  // Python's path instead, so the code that runs is always the code that is there.
  const what = [...requirements.map((file) => `-r ${file}`), ...(installable ? [extras.length > 0 ? `".[${extras.join(",")}]"` : "."] : []), ...(pytest ? ["pytest"] : [])].join(" ");
  const environment = looking.machine.has("python3-venv") || !looking.machine.has("uv") ? "python3 -m venv .venv" : "uv venv .venv";
  const install = environment.startsWith("uv") ? `uv pip install --python .venv/bin/python ${what}` : `.venv/bin/python -m pip install ${what}`;
  const setup = !fetches ? undefined : withUv ? "uv sync --no-install-project --all-extras" : withPoetry ? "poetry install --no-root --no-interaction" : `${environment} && ${install}`;
  const py = fetches ? ".venv/bin/python" : "python3";
  // Without a package of their own, tests are found from their folder, and reach the project through Python's path.
  const from = dir.slice(0, -1);
  const test = pytest ? `${py} -m pytest` : `${py} -m unittest discover -s ${looking.under(dir) || !beside ? from : "."}${looking.has(`${dir}__init__.py`) ? " -t ." : ""}`;
  // Installing a project can leave these at its top. Where the project has a folder of that name, it is the project's.
  const made = ["build", "dist"].filter((name) => !looking.under(`${name}/`)).map((name) => `/${name}`);
  return {
    kind: "python",
    stack: `Python (${pytest ? "pytest" : "unittest"})`,
    needs: ["python3", ...(withUv || environment.startsWith("uv") ? ["uv"] : []), ...(withPoetry ? ["poetry"] : []), ...(fetches && !withUv && !withPoetry && !environment.startsWith("uv") ? ["python3-venv"] : [])],
    ...(setup === undefined ? {} : { setup }),
    test,
    tests: {
      dir,
      files: beside ? ["test_*.py", "*_test.py"] : [],
      how: pytest ? "pytest: files named test_*.py, functions named test_*, and plain assert" : "unittest: files named test_*.py, classes that extend unittest.TestCase, and methods named test_*",
    },
    ignore: [".venv", "venv", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".tox", ".nox", ".eggs", "*.egg-info", "*.pyc", ...made],
    // The folder itself goes first on Python's path, so the code that runs is always the code that is there.
    env: { PYTHONPATH: looking.under("src/") ? "{root}/src:{root}" : "{root}" },
    speaks: [],
    adopt: (kind, command) => {
      if (kind === "setup") return { why: "the team installs a Python project into an environment of its own, inside the project's folder" };
      const words = command.split(/\s+/);
      // Whatever the project starts its tests through, here they are started by the environment's own Python.
      const runner = /^(uv|poetry|pdm|hatch|pipenv)$/.test(words[0] ?? "") && words[1] === "run" ? words.slice(2) : words;
      const module = /^(\S*\/)?python3?$/.test(runner[0] ?? "") && runner[1] === "-m" ? runner.slice(2) : /^(\S*\/)?pytest$/.test(runner[0] ?? "") ? ["pytest", ...runner.slice(1)] : [];
      if ((module[0] === "pytest" || module[0] === "unittest") && module.every((word) => WORD.test(word))) return { command: `${py} -m ${module.join(" ")}` };
      return { why: "the team runs a Python project's tests with pytest or unittest, through the project's own environment" };
    },
  };
}

async function go(looking: Looking): Promise<Stack> {
  const mod = await looking.read("go.mod");
  return {
    kind: "go",
    stack: "Go",
    needs: ["go"],
    ...(/^\s*require\b/m.test(mod) ? { setup: "go mod download" } : {}),
    // Every test program is built, and none of its tests is run.
    build: "go test -run '^$' ./...",
    test: "go test ./...",
    tests: { dir: "", files: ["*_test.go"], how: "the testing package: functions named TestXxx(t *testing.T), in the package they test" },
    ignore: [],
    env: {},
    speaks: ["go", "make"],
  };
}

async function rust(): Promise<Stack> {
  return {
    kind: "rust",
    stack: "Rust (Cargo)",
    needs: ["cargo"],
    // Asked for whatever the project depends on, and of every crate in it. Cargo writes a lock file the first time
    // it does anything: written here, it is there before the team begins, and is not taken for the team's own.
    setup: "cargo fetch",
    build: "cargo test --no-run --offline",
    test: "cargo test --offline",
    tests: { dir: "tests/", files: [], how: "integration tests: each file under tests/ is a crate of its own, with #[test] functions that use the code through what it makes public" },
    ignore: ["target"],
    env: {},
    speaks: ["cargo", "make", "just"],
  };
}

async function maven(looking: Looking): Promise<Stack> {
  const mvn = looking.has("mvnw") ? "./mvnw" : "mvn";
  const local = "-B -q -Dmaven.repo.local=.m2/repository";
  return {
    kind: "maven",
    stack: "Java (Maven)",
    needs: ["java", ...(mvn === "mvn" ? ["mvn"] : [])],
    // Maven fetches what runs the tests only when tests run, so they are run once here, whatever they say.
    setup: `${mvn} ${local} dependency:go-offline && (${mvn} ${local} -Dmaven.test.failure.ignore=true test || true)`,
    test: `${mvn} ${local} -o test`,
    tests: { dir: "src/test/", files: [], how: "JUnit, as the project's pom.xml has it: classes named *Test under src/test/java, in the package of the code they test" },
    ignore: ["target"],
    env: {},
    speaks: [],
  };
}

async function gradle(looking: Looking): Promise<Stack> {
  const run = looking.has("gradlew") ? "./gradlew" : "gradle";
  return {
    kind: "gradle",
    stack: "Java or Kotlin (Gradle)",
    needs: ["java", ...(run === "gradle" ? ["gradle"] : [])],
    // Gradle fetches what the tests run with only when they run, so they are run once here, whatever they say.
    setup: `${run} --no-daemon -q testClasses && (${run} --no-daemon -q test || true)`,
    test: `${run} --no-daemon --offline test`,
    tests: { dir: "src/test/", files: [], how: "the test framework the build file names: classes named *Test under src/test, in the package of the code they test" },
    ignore: ["build", ".gradle"],
    env: {},
    speaks: [],
  };
}

async function ruby(looking: Looking): Promise<Stack> {
  const gemfile = await looking.read("Gemfile");
  const rspec = looking.under("spec/") || /\brspec\b/.test(gemfile);
  return {
    kind: "ruby",
    stack: `Ruby (${rspec ? "RSpec" : "Minitest"})`,
    needs: ["ruby", "bundle"],
    setup: "bundle install",
    test: rspec ? "bundle exec rspec" : "bundle exec rake test",
    tests: rspec ? { dir: "spec/", files: [], how: "RSpec: files named *_spec.rb, with describe and it" } : { dir: "test/", files: [], how: "Minitest: files named *_test.rb, with classes that extend Minitest::Test" },
    ignore: [".bundle"],
    env: {},
    speaks: ["bundle", "rake", "make"],
  };
}

async function php(looking: Looking): Promise<Stack> {
  const composer = parse(await looking.read("composer.json"));
  const own = typeof record(composer["scripts"])["test"] === "string";
  return {
    kind: "php",
    stack: "PHP (Composer)",
    needs: ["php", "composer"],
    setup: "composer install --no-interaction",
    test: own ? "composer test" : "vendor/bin/phpunit",
    tests: { dir: "tests/", files: [], how: "PHPUnit: classes named *Test that extend PHPUnit\\Framework\\TestCase" },
    ignore: ["vendor", ".phpunit.cache"],
    env: {},
    speaks: ["composer", "php", "make"],
  };
}

async function dotnet(): Promise<Stack> {
  return {
    kind: "dotnet",
    stack: ".NET",
    needs: ["dotnet"],
    setup: "dotnet restore",
    test: "dotnet test --no-restore",
    tests: { dir: "", files: ["*Tests.cs", "*Test.cs"], how: "the test framework the test project names (xUnit, NUnit or MSTest), in a test project beside the code" },
    ignore: ["bin", "obj"],
    env: {},
    speaks: ["dotnet", "make"],
  };
}

async function elixir(): Promise<Stack> {
  return {
    kind: "elixir",
    stack: "Elixir (Mix)",
    needs: ["mix"],
    setup: "mix local.hex --force && mix deps.get",
    test: "mix test",
    tests: { dir: "test/", files: [], how: "ExUnit: files named *_test.exs, with modules that use ExUnit.Case" },
    ignore: ["_build", "deps"],
    env: { MIX_ENV: "test" },
    speaks: ["mix", "make"],
  };
}

async function deno(): Promise<Stack> {
  return {
    kind: "deno",
    stack: "Deno",
    needs: ["deno"],
    test: "deno test",
    tests: { dir: "", files: ["*_test.ts", "*.test.ts", "*_test.js", "*.test.js"], how: "Deno.test, with assertions from the standard library" },
    ignore: [],
    env: {},
    speaks: ["deno"],
  };
}

async function make(): Promise<Stack> {
  return {
    kind: "make",
    stack: "a Makefile",
    needs: ["make"],
    test: "make test",
    tests: { dir: "test/", files: [], how: "whatever `make test` runs" },
    ignore: [],
    env: {},
    speaks: ["make"],
  };
}

/** Looked for in this order. Where a project has the marks of more than one, the one with the most source files is taken. */
const READERS: Reader[] = [
  { kind: "go", markers: (l) => l.has("go.mod"), exts: /\.go$/, read: go },
  { kind: "rust", markers: (l) => l.has("Cargo.toml"), exts: /\.rs$/, read: rust },
  { kind: "python", markers: (l) => ["pyproject.toml", "setup.py", "setup.cfg", "requirements.txt", "Pipfile", "uv.lock", "poetry.lock"].some((file) => l.has(file)), exts: /\.py$/, read: python },
  { kind: "node", markers: (l) => l.has("package.json"), exts: /\.[cm]?[jt]sx?$/, read: node },
  { kind: "maven", markers: (l) => l.has("pom.xml"), exts: /\.(java|kt)$/, read: maven },
  { kind: "gradle", markers: (l) => ["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"].some((file) => l.has(file)), exts: /\.(java|kt|kts|groovy)$/, read: gradle },
  { kind: "ruby", markers: (l) => l.has("Gemfile"), exts: /\.rb$/, read: ruby },
  { kind: "php", markers: (l) => l.has("composer.json"), exts: /\.php$/, read: php },
  { kind: "dotnet", markers: (l) => l.list.some((path) => !path.includes("/") && /\.(sln|csproj|fsproj)$/.test(path)), exts: /\.(cs|fs)$/, read: dotnet },
  { kind: "elixir", markers: (l) => l.has("mix.exs"), exts: /\.exs?$/, read: elixir },
  { kind: "deno", markers: (l) => l.has("deno.json") || l.has("deno.jsonc"), exts: /\.[jt]sx?$/, read: deno },
];

// ------------------------------------------------------------------ the reading

/**
 * Read a project. `machine` says which of the programs a stack can be installed with are there, where there is
 * a choice. Left out, the ones every machine with that stack has are chosen.
 */
export async function readProject(files: ProjectFiles, machine: Machine = { has: (program) => program === "python3-venv" }): Promise<ProjectRead> {
  const all = new Set(files.list);
  const texts = new Map<string, Promise<string>>();
  const read = (path: string): Promise<string> => {
    if (!all.has(path)) return Promise.resolve("");
    if (!texts.has(path)) texts.set(path, files.read(path).then((text) => text ?? "", () => ""));
    return texts.get(path) as Promise<string>;
  };

  // What the project says to agents. A file that is a link to another is read as that other one would be.
  let rules: ProjectRules | undefined;
  for (const path of RULE_FILES) {
    const text = (await read(path)).trim();
    if (text === "") continue;
    const more = files.list.filter((one) => one !== path && /(^|\/)AGENTS\.md$/.test(one)).slice(0, 20);
    rules = { path, text: text.length > RULES_CHARS ? text.slice(0, RULES_CHARS).trimEnd() : text, chars: text.length, cut: text.length > RULES_CHARS, more };
    break;
  }
  // A project can keep its instructions in its folders only, with none at the top. The team is told where they are.
  if (rules === undefined) {
    const more = files.list.filter((one) => /\/AGENTS\.md$/.test(one)).slice(0, 20);
    if (more.length > 0) rules = { path: "", text: "", chars: 0, cut: false, more };
  }
  const stated = rules === undefined || rules.path === "" ? { setup: [], test: [] } : statedCommands(await read(rules.path));

  const looking: Looking = {
    list: files.list,
    has: (path) => all.has(path),
    under: (dir) => files.list.some((path) => path.startsWith(dir)),
    read,
    machine,
    stated,
  };
  const ignore = ignoredNames(await read(".gitignore"));

  // Which stack: the one whose mark is there, and among several, the one most of the code is written in.
  const marked = READERS.filter((reader) => reader.markers(looking));
  const amount = (reader: Reader): number => files.list.filter((path) => reader.exts.test(path)).length;
  let reader = marked.length === 0 ? undefined : marked.reduce((best, one) => (amount(one) > amount(best) ? one : best));
  // A project with no mark of its own can still be plainly one thing: Python files and nothing to install.
  if (reader === undefined && files.list.some((path) => /\.py$/.test(path)) && !files.list.some((path) => /\.([cm]?[jt]sx?|go|rs|java|rb|php)$/.test(path))) {
    reader = READERS.find((one) => one.kind === "python");
  }
  let stack = reader === undefined ? undefined : await reader.read(looking);
  if (stack === undefined && /^test:/m.test(await read("Makefile"))) stack = await make();
  // A name left out wherever it is has no need to be left out at the top as well.
  const leftOut = (names: readonly string[]): string[] => [...new Set(names)].filter((name, _, all) => !(name.startsWith("/") && all.includes(name.slice(1))));
  if (stack === undefined) return { needs: [], ignore: leftOut([...TOOL_FOLDERS, ...ignore]), env: { ...TOOL_ENV }, ...(rules === undefined ? {} : { rules }), passedOver: [] };

  // The project's own commands, where they can be taken.
  const passedOver: PassedOver[] = [];
  const chosen: { setup?: { command: string; from: "rules" | "stack" }; test: { command: string; from: "rules" | "stack" } } = {
    ...(stack.setup === undefined ? {} : { setup: { command: stack.setup, from: "stack" as const } }),
    test: { command: stack.test, from: "stack" },
  };
  for (const kind of ["setup", "test"] as const) {
    for (const command of stated[kind]) {
      const own = stack.adopt?.(kind, command);
      if (own !== undefined && "command" in own) {
        chosen[kind] = { command: own.command, from: "rules" };
        break;
      }
      if (own === undefined && plainCommand(command, stack.speaks)) {
        chosen[kind] = { command, from: "rules" };
        break;
      }
      if (passedOver.filter((one) => one.kind === kind).length < 2) {
        const why = own !== undefined && "why" in own ? own.why : stack.speaks.length === 0 ? "the team uses its own commands for this kind of project" : `it is more than one of this project's own programs (${stack.speaks.join(", ")}) and simple words after it`;
        passedOver.push({ kind, command: command.slice(0, 200), why });
      }
    }
  }
  // A command that was taken leaves nothing to say about the ones before it.
  const kept = passedOver.filter((one) => chosen[one.kind]?.from !== "rules");
  return {
    kind: stack.kind,
    stack: stack.stack,
    needs: stack.needs,
    ...(chosen.setup === undefined ? {} : { setup: chosen.setup }),
    ...(stack.build === undefined ? {} : { build: stack.build }),
    test: chosen.test,
    tests: stack.tests,
    ignore: leftOut([...stack.ignore, ...TOOL_FOLDERS, ...ignore]),
    env: { ...TOOL_ENV, ...stack.env },
    ...(rules === undefined ? {} : { rules }),
    passedOver: kept,
  };
}

/** How each program a stack needs is asked whether it runs. */
export function probeFor(program: string): string {
  if (program === "python3-venv") return "python3 -c 'import ensurepip, venv'";
  if (program === "go") return "go version";
  if (program === "java") return "java -version";
  return `${program} --version`;
}

/** What to say when a program a stack needs is not there. */
export function missingProgram(stack: string, program: string): string {
  if (program === "python3-venv") return `This project is ${stack}, and this machine's Python cannot make an environment for it (on Ubuntu or Debian: apt install python3-venv).`;
  return `This project is ${stack}, and \`${program}\` cannot be run where a run's commands run on this machine. Install it for every account, or type the commands the team should use.`;
}
