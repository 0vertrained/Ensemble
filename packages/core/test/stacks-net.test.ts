/**
 * Runs on projects that depend on something that has to be fetched. They reach the package registries once,
 * when the project is installed, so they are run only where that is asked for:
 *
 *   ENSEMBLE_NET_TESTS=1 npx vitest run packages/core/test/stacks-net.test.ts
 *
 * After the install nothing in them reaches the network. That is the point of them: a change is tried on a copy
 * of the project, shut in, and the copy has to hold everything the project's tools need.
 */
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { Desk, cannotRunHere, machineOf, programsThatRun, readWorkspace, type RunEvent } from "../src/index.js";
import { tempWorkspace } from "./helpers.js";
import { FETCHING_CASES, canRun, installCases, runStack } from "./stacks.js";

const asked = process.env["ENSEMBLE_NET_TESTS"] === "1";
const has = {
  python: asked && (await canRun(FETCHING_CASES.python)),
  go: asked && (await canRun(FETCHING_CASES.go)),
  rust: asked && (await canRun(FETCHING_CASES.rust)),
  node: asked && (await canRun(FETCHING_CASES.node)),
};
const of = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T): Extract<RunEvent, { type: T }>[] => events.filter((event): event is Extract<RunEvent, { type: T }> => event.type === type);

describe.skipIf(!has.python)("a Python package that is installed with pip", () => {
  it("is installed into an environment in its own folder, and tested at a desk with what was fetched", async () => {
    const { result, workspace, setup } = await runStack(FETCHING_CASES.python);
    expect(setup).toBe('python3 -m venv .venv && .venv/bin/python -m pip install ".[test]" pytest');
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    expect(result.events[1]).toMatchObject({ type: "project.read", stack: "Python (pytest)", test: { command: ".venv/bin/python -m pytest", from: "stack" } });
    // The desk has the environment, and the code that runs there is the desk's own: the test that passes is
    // the one the project had, against the change.
    const [trial] = of(result.events, "trial.ran");
    expect(trial).toMatchObject({ command: ".venv/bin/python -m pytest", exitCode: 0, before: "passed" });
    expect(trial?.outputTail).toContain("1 passed");
    // The new module is found although the package was installed before it existed: the folder comes first.
    expect(of(result.events, "command.ran")[0]?.outputTail).toContain("2 passed");
    expect((await workspace.list()).sort()).toEqual([".gitignore", "pyproject.toml", "src/shelf/__init__.py", "src/shelf/slug.py", "src/shelf/wordcount.py", "tests/test_slug.py", "tests/test_wordcount.py"]);
  }, 600_000);
});

describe.skipIf(!has.go)("a Go module that depends on another", () => {
  it("fetches it once, and builds and tests at a desk with no network", async () => {
    const { result, setup, workspace } = await runStack(FETCHING_CASES.go);
    expect(setup).toBe("go mod download");
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    expect(of(result.events, "project.built")[0]).toMatchObject({ command: "go test -run '^$' ./...", exitCode: 0 });
    expect(of(result.events, "trial.ran")[0]).toMatchObject({ command: "go test ./...", exitCode: 0, before: "passed" });
    expect(of(result.events, "command.ran")[0]).toMatchObject({ exitCode: 0 });
    expect((await workspace.list()).sort()).toEqual(["go.mod", "go.sum", "slug.go", "slug_test.go", "words.go", "words_test.go"]);
  }, 600_000);
});

describe.skipIf(!has.rust)("a Rust crate that depends on another", () => {
  it("fetches it once, builds it once, and does not build it again at a desk", async () => {
    const { result, setup, workspace } = await runStack(FETCHING_CASES.rust);
    expect(setup).toBe("cargo fetch");
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    const [built] = of(result.events, "project.built");
    expect(built).toMatchObject({ command: "cargo test --no-run --offline", exitCode: 0 });
    expect(built?.outputTail).toContain("Compiling itoa");
    const [trial] = of(result.events, "trial.ran");
    expect(trial).toMatchObject({ command: "cargo test --offline", exitCode: 0, before: "passed" });
    // The crate the change is in is compiled again. What it depends on is not, where the desk can be shown at
    // the project's own path: Cargo ties what it built to the path of the source it built it from.
    expect(trial?.outputTail).toContain("Compiling words");
    if (workspace.sandbox.status.kind === "bubblewrap") expect(trial?.outputTail).not.toContain("Compiling itoa");
    expect((await workspace.list()).sort()).toEqual([".gitignore", "Cargo.lock", "Cargo.toml", "src/lib.rs", "src/slug.rs", "tests/count.rs", "tests/slug.rs"]);
  }, 900_000);
});

describe.skipIf(!has.node)("a Node package that depends on another", () => {
  it("installs it once, and tests at a desk with what was installed", async () => {
    // A machine whose Node was told to trust the system's certificates (one behind a proxy that signs for the
    // sites it passes on) has to tell npm the same inside a run, where nothing of its own environment is.
    const trust = process.env["NODE_OPTIONS"]?.includes("--use-openssl-ca") === true ? { NODE_OPTIONS: "--use-openssl-ca" } : {};
    const { result, setup, workspace } = await runStack(FETCHING_CASES.node, {}, {}, trust);
    expect(setup).toBe("npm install");
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    expect(result.events[1]).toMatchObject({ type: "project.read", stack: "Node (npm)", test: { command: "npm test", from: "stack" }, tests: { dir: "test/" } });
    expect(of(result.events, "trial.ran")[0]).toMatchObject({ command: "npm test", exitCode: 0, before: "passed" });
    expect(of(result.events, "command.ran")[0]).toMatchObject({ exitCode: 0 });
    // The lock file npm wrote while installing was there before the team began. It is not the team's.
    expect((await workspace.list()).sort()).toEqual([".gitignore", "package-lock.json", "package.json", "src/slug.js", "src/words.js", "test/slug.test.js", "test/words.test.js"]);
  }, 600_000);
});

// ---- every other way a project is installed that this machine has the tools for ----------------------------

/**
 * What a machine that reaches the registries through a proxy has to say inside a run's commands as well, where
 * nothing of its own environment is. Empty on a machine that reaches them directly.
 */
const through: Record<string, string> = {};
for (const name of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "JAVA_TOOL_OPTIONS"]) {
  const value = process.env[name];
  if (value) through[name] = value;
}
if (process.env["NODE_OPTIONS"]?.includes("--use-openssl-ca") === true) through["NODE_OPTIONS"] = "--use-openssl-ca";

const version = (program: string): string => {
  try {
    // Asked outside any project, so that no project's own settings answer for the tool.
    return (execFileSync(program, ["--version"], { cwd: tmpdir(), encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n").at(-1) ?? "").trim();
  } catch {
    return "";
  }
};
const others = asked ? installCases({ pnpm: version("pnpm"), bun: version("bun") }) : [];
const here = asked ? await programsThatRun(await tempWorkspace(), [...new Set(others.flatMap((one) => one.needs))]) : new Set<string>();

describe.skipIf(!asked)("a project installed some other way", () => {
  for (const one of others) {
    it.skipIf(!one.needs.every((program) => here.has(program)))(
      `${one.name}: installs shut in, and its tests pass on a copy with no network`,
      async () => {
        const workspace = await tempWorkspace();
        await workspace.write(Object.entries(one.files).map(([path, content]) => ({ path, content })));
        workspace.configure({ env: through });
        if (one.prepare !== undefined) expect((await workspace.run(one.prepare, 300_000, { network: true })).exitCode).toBe(0);

        const reading = await readWorkspace(workspace, {}, await machineOf(workspace));
        expect({ stack: reading.facts.stack, setup: reading.facts.setup?.command, test: reading.facts.test.command }).toEqual(one.expect);
        // The install is the one command with the network.
        workspace.configure({ ...reading.setting, env: { ...reading.setting.env, ...through } });
        expect(await cannotRunHere(workspace, reading)).toBeUndefined();
        const installed = await workspace.run(one.expect.setup, 1_200_000, { network: true });
        expect(installed.exitCode, installed.outputTail.slice(-1500)).toBe(0);
        // What it fetched is no part of the project's source.
        expect(await workspace.list()).not.toEqual(expect.arrayContaining([expect.stringMatching(/^(node_modules|\.venv|vendor|\.bundle-gems|\.m2|\.gradle-home|build|target)\//)]));

        // From here on nothing is told about a proxy, and nothing reaches the network.
        workspace.configure(reading.setting);
        const first = await workspace.run(one.expect.test, 600_000);
        expect(first.exitCode, first.outputTail.slice(-1500)).toBe(0);
        const desk = await Desk.open(workspace);
        try {
          const there = await desk.run(one.expect.test, 600_000);
          expect(there.exitCode, there.outputTail.slice(-1500)).toBe(0);
        } finally {
          await desk.dispose();
        }
      },
      1_800_000,
    );
  }
});
