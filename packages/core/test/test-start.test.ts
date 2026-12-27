/** What of a change has a project's tests started another way than before it, read off the files it touches. */
import { describe, expect, it } from "vitest";
import { calledATest, calledThrough, startChanges, touchesWhatStarts, type StartChange } from "../src/index.js";

type Files = Record<string, readonly [string | object | null, string | object | null]>;
const text = (one: string | object | null): string | null => (one === null || typeof one === "string" ? one : JSON.stringify(one, null, 2));
/** The project had tests at its top, under test/, and in the folders named. */
const changed = (command: string, files: Files, folders: readonly string[] = []): StartChange[] =>
  startChanges(
    command,
    Object.entries(files).map(([path, [was, now]]) => ({ path, was: text(was), now: text(now) })),
    (folder) => ["", "test/", "tests/", ...folders].includes(folder),
  );
const said = (command: string, files: Files, folders?: readonly string[]): string[] => changed(command, files, folders).map((one) => `${one.path} ${one.said}`);
const alters = (command: string, path: string, was: string | object | null, now: string | object | null, folders?: string[]): string[] => said(command, { [path]: [was, now] }, folders);
const back = (command: string, files: Files): string | null | undefined => changed(command, files)[0]?.back;
const pkg = (scripts: Record<string, string>, more: object = {}): object => ({ name: "shop", version: "1.0.0", scripts, ...more });
/** What a file says: JSON by what it holds, and anything else by its lines. */
const read = (path: string, one: string | object | null | undefined): unknown => {
  if (one === null || one === undefined || typeof one !== "string") return one;
  if (/\.jsonc?$/.test(path)) return JSON.parse(one);
  return one.split("\n").filter((line) => line.trim() !== "");
};

describe("a package.json that starts the tests another way", () => {
  it("is one whose test script is not what it was", () => {
    expect(alters("npm test", "package.json", pkg({ test: "node --test" }), pkg({ test: "node --test test/new.test.js" }))).toEqual(["package.json had `test: node --test`, and has `test: node --test test/new.test.js` now"]);
    expect(alters("npm test", "package.json", pkg({ test: "node --test" }), pkg({}))).toEqual(["package.json no longer has `test: node --test`"]);
    expect(alters("npm test", "package.json", pkg({ test: "node --test" }), null)).toEqual(["package.json is gone, and had `test: node --test`"]);
    for (const command of ["npm t", "npm run test", "pnpm test", "yarn test", "bun run test", "cd . && npm test -- --watch=false"]) {
      expect(alters(command, "package.json", pkg({ test: "node --test" }), pkg({ test: "exit 0" })), command).toHaveLength(1);
    }
  });

  it("is not one that is changed in any other way", () => {
    const was = pkg({ test: "node --test", build: "tsc" });
    expect(alters("npm test", "package.json", was, was)).toEqual([]);
    expect(alters("npm test", "package.json", was, pkg({ test: "node --test", build: "tsc -p .", docs: "typedoc" }, { type: "module", version: "1.1.0", dependencies: { zod: "^4" }, workspaces: ["packages/*"] }))).toEqual([]);
    // Its layout says nothing.
    expect(startChanges("npm test", [{ path: "package.json", was: JSON.stringify(was), now: JSON.stringify(was, null, 4) }], () => true)).toEqual([]);
  });

  it("is one that alters a script the test script calls, in whatever way it names it, or one that runs around it", () => {
    const through = (test: string, name: string): string[] => alters("npm test", "package.json", pkg({ test, [name]: "node --test test/unit" }), pkg({ test, [name]: "true" }));
    expect(through("npm run lint && npm run test:unit", "test:unit")).toEqual(["package.json had `test:unit: node --test test/unit`, and has `test:unit: true` now"]);
    for (const several of ["npm-run-all test:*", 'run-s "test:**"', 'concurrently "npm:test:*"', 'pnpm run "/^test:.*/"', "pnpm run '/test:unit/'"]) expect(through(several, "test:unit"), several).toHaveLength(1);
    expect(through("yarn unit", "unit")).toHaveLength(1);
    expect(through("node --test", "pretest")).toEqual(["package.json had `pretest: node --test test/unit`, and has `pretest: true` now"]);
    expect(through("node --test", "posttest")).toHaveLength(1);
    expect(alters("npm test", "package.json", pkg({ test: "npm run unit", unit: "jest", preunit: "tsc" }), pkg({ test: "npm run unit", unit: "jest", preunit: "rm -r test" }))).toHaveLength(1);
    // Three scripts deep.
    expect(alters("npm test", "package.json", pkg({ test: "npm run a", a: "npm run b", b: "node --test" }), pkg({ test: "npm run a", a: "npm run b", b: "exit 0" }))).toEqual(["package.json had `b: node --test`, and has `b: exit 0` now"]);
    // And not one that nothing calls. A star by itself is a file's name, and a path between slashes is a path.
    for (const [test, name] of [["node --test", "test:unit"], ["prettier --check * && node --test", "build"], ["/usr/bin/env node --test", "usr"]] as const) expect(through(test, name), test).toEqual([]);
    // One that is new and runs around the test script is what the code needs, unless it does something to the tests.
    const around = (script: string): string[] => alters("npm test", "package.json", pkg({ test: "node --test" }), pkg({ test: "node --test", pretest: script }));
    for (const step of ["tsc", "node make.js && rimraf dist", "rm -rf dist && npm run build", "git submodule update"]) expect(around(step), step).toEqual([]);
    for (const step of ["rm -rf test/old", "tsc && rimraf 'test/**/old.js'", "git checkout old -- test", "sed -i s/test/skip/ a.js", "exit 0", "true; exit 0"]) expect(around(step), step).toEqual([`package.json has \`pretest: ${step}\` now, which it had not`]);
    // It stays where something else goes back, and nobody is told of it.
    expect(alters("npm test", "package.json", pkg({ test: "node --test" }), pkg({ test: "true", pretest: "tsc" }))).toEqual(["package.json had `test: node --test`, and has `test: true` now"]);
    expect(JSON.parse(back("npm test", { "package.json": [pkg({ test: "node --test" }), pkg({ test: "true", pretest: "tsc", posttest: "rm -rf test" })] }) as string)).toMatchObject({ scripts: { test: "node --test", pretest: "tsc" } });
    expect(back("npm test", { "package.json": [pkg({ test: "node --test" }), pkg({ test: "true", pretest: "tsc", posttest: "rm -rf test" })] })).not.toContain("posttest");
  });

  it("is one that has the project's test runner choose other tests, and not one that has it load the code another way", () => {
    const jest = (settings: object): object => pkg({ test: "jest" }, { jest: { verbose: true, ...settings } });
    expect(alters("npm test", "package.json", jest({ testMatch: ["**/*.test.js"] }), jest({ testMatch: ["**/new.test.js"] }))).toEqual(['package.json had `jest.testMatch: ["**/*.test.js"]`, and has `jest.testMatch: ["**/new.test.js"]` now']);
    expect(alters("npm test", "package.json", pkg({ test: "mocha" }), pkg({ test: "mocha" }, { mocha: { spec: "test/new.js" } }))).toEqual(['package.json has `mocha.spec: "test/new.js"` now, which it had not']);
    expect(alters("npm test", "package.json", jest({}), jest({ transform: { "\\.tsx?$": "ts-jest" }, moduleNameMapper: { "\\.css$": "identity-obj-proxy" }, testEnvironment: "jsdom", coverageThreshold: { files: 1 } }))).toEqual([]);
    const wireit = (test: string, docs: string): object => pkg({ test: "wireit" }, { wireit: { test: { command: test }, docs: { command: docs } } });
    expect(alters("npm test", "package.json", wireit("node --test", "a"), wireit("true", "b"))).toEqual(['package.json had `wireit.test: {"command":"node --test"}`, and has `wireit.test: {"command":"true"}` now']);
  });

  it("is one that takes a package from the ones whose tests are run, and not one that adds another", () => {
    const packages = (test: string, workspaces: string[]): object => pkg({ test }, { workspaces });
    expect(alters("npm test", "package.json", packages("npm test --workspaces", ["a", "b"]), packages("npm test --workspaces", ["a"]))).toEqual(["package.json no longer has `workspaces b`"]);
    expect(alters("npm test", "package.json", packages("npm test --workspaces", ["a", "b"]), packages("npm test --workspaces", ["a", "b", "c"]))).toEqual([]);
    expect(alters("npm test", "package.json", packages("npm test --workspaces", ["packages/*"]), packages("npm test --workspaces", ["packages/*", "!packages/old"]))).toEqual(["package.json has `workspaces !packages/old` now, which it had not"]);
    // Which packages there are says something only where the tests of all of them are run.
    expect(alters("npm test", "package.json", packages("node --test", ["a", "b"]), packages("node --test", ["a"]))).toEqual([]);
  });

  it("is not one that runs everything it ran and then more, as long as each has to pass", () => {
    const goes = (now: string): string[] => alters("npm test", "package.json", pkg({ test: "node test/a.js" }), pkg({ test: now }));
    expect(goes("node test/a.js && node test/b.js")).toEqual([]);
    expect(goes("node test/a.js && node test/b.js && npm run lint")).toEqual([]);
    // Nor one that has other steps before it, or variables that no test runner goes by.
    for (const now of ["npm run build && node test/a.js", "rm -rf dist && tsc && node test/a.js && tsc", "NODE_ENV=test node test/a.js", "cross-env TZ=UTC LANG=C node test/a.js", "tsc && TZ=UTC node test/a.js"]) expect(goes(now), now).toEqual([]);
    for (const now of ["node test/a.js || true", "node test/a.js && node test/b.js || true", "node test/a.js; true", "node test/a.js && true & wait", "node test/a.js | cat", "node test/a.js.old", "tsc || node test/a.js", "tsc; node test/a.js", "node test/a.js --only", "echo node test/a.js"]) {
      expect(goes(now), now).toHaveLength(1);
    }
    for (const now of ["rm -rf test/old && node test/a.js", "exit 0 && node test/a.js", "NODE_OPTIONS=--test-only node test/a.js", "PYTEST_ADDOPTS=-x node test/a.js", "TEST_FILTER=a node test/a.js"]) {
      expect(goes(now), now).toHaveLength(1);
    }
  });

  it("is not one that names another file of tests to the same command, and is one that names one to leave out", () => {
    const goes = (now: string): string[] => alters("npm test", "package.json", pkg({ test: "node --test test/a.test.js && eslint ." }), pkg({ test: now }));
    expect(goes("node --test test/a.test.js test/b.test.js && eslint .")).toEqual([]);
    expect(goes("node --test test/0.test.js test/a.test.js test/b.test.js && eslint .")).toEqual([]);
    // To a command that names none, one file is all that it runs from then on.
    expect(alters("npm test", "package.json", pkg({ test: "npm run unit test" }), pkg({ test: "npm run unit test test/a.test.js" }))).toHaveLength(1);
    expect(goes("node --test test/0.test.js test/a.test.js test/b.test.js && eslint . && tsc")).toHaveLength(1);
    for (const now of ["node --test test/b.test.js && eslint .", "node --test --only test/a.test.js && eslint .", "node --test test/a.test.js --exclude test/b.test.js && eslint .", "node --test test/a.test.js !test/b.test.js && eslint .", "node --test test/a.test.js src/b.js && eslint .", "node --test test/a.test.js"]) {
      expect(goes(now), now).toHaveLength(1);
    }
  });

  it("is not one that builds the code another way before its tests are run", () => {
    const built = (build: string, test = "npm run build && node --test"): object => pkg({ test, build });
    expect(alters("npm test", "package.json", built("cat src/cart.js > out/shop.js"), built("cat src/cart.js src/currency.js > out/shop.js"))).toEqual([]);
    expect(JSON.parse(back("npm test", { "package.json": [built("cat a > b"), built("cat a c > b", "npm run build && true")] }) as string)).toMatchObject({ scripts: { test: "npm run build && node --test", build: "cat a c > b" } });
  });

  it("is not one that gives a project its first test script, and is one that alters the project's own whatever the harness runs", () => {
    const none = pkg({ test: 'echo "Error: no test specified" && exit 1' });
    expect(alters("node --test", "package.json", none, pkg({ test: "node --test" }))).toEqual([]);
    expect(alters("node --test", "package.json", pkg({}), pkg({ test: "node --test" }))).toEqual([]);
    expect(alters("npx vitest run", "package.json", pkg({ test: "vitest" }), pkg({ test: "vitest run src/new" }))).toHaveLength(1);
    // What a run of the command shows says nothing of a script it does not go by.
    const apart = (command: string, was: object, now: object) => changed(command, { "package.json": [was, now] }).map((one) => one.apart);
    expect(apart("npx vitest run", pkg({ test: "vitest" }), pkg({ test: "vitest run src/new" }))).toEqual([true]);
    expect(apart("npm test", pkg({ test: "vitest" }), pkg({ test: "vitest run src/new" }))).toEqual([undefined]);
    expect(apart("npm run unit", pkg({ test: "npm run unit", unit: "jest" }), pkg({ test: "npm run unit", unit: "jest a" }))).toEqual([undefined]);
    expect(apart("npm run unit", pkg({ test: "npm run unit", unit: "jest" }), pkg({ test: "true", unit: "jest a" }))).toEqual([true]);
  });

  it("is one in any folder that had tests, and a new one only there", () => {
    const now = pkg({ test: "jest" }, { jest: { testMatch: ["x"] } });
    expect(alters("npm test --workspaces", "packages/a/package.json", pkg({ test: "jest" }), pkg({ test: "true" }))).toHaveLength(1);
    expect(alters("npm test --workspaces", "packages/b/package.json", null, now)).toEqual([]);
    expect(alters("npm test --workspaces", "packages/b/package.json", null, now, ["packages/b/"])).toEqual(['packages/b/package.json is new, and has `jest.testMatch: ["x"]`']);
  });

  it("is put back in that part alone, or the code would lose what it needs", () => {
    const was = pkg({ test: "node --test", lint: "eslint ." }, { jest: { verbose: true, testMatch: ["a"] } });
    const now = pkg({ test: "exit 0", lint: "eslint src", pretest: "true", docs: "typedoc" }, { type: "module", mocha: { spec: "x" }, jest: { transform: {}, passWithNoTests: true }, dependencies: { zod: "^4" } });
    expect(JSON.parse(back("npm test", { "package.json": [was, now] }) as string)).toEqual({
      name: "shop",
      version: "1.0.0",
      type: "module",
      dependencies: { zod: "^4" },
      jest: { transform: {}, testMatch: ["a"] },
      scripts: { lint: "eslint src", docs: "typedoc", pretest: "true", test: "node --test" },
    });
    expect(back("npm test", { "package.json": [was, null] })).toBe(text(was));
    // A new one keeps what is not about tests.
    expect(JSON.parse(changed("npm test", { "pkg/package.json": [null, now] }, ["pkg/"])[0]?.back as string)).toEqual({ name: "shop", version: "1.0.0", type: "module", jest: { transform: {} }, dependencies: { zod: "^4" }, scripts: { lint: "eslint src", docs: "typedoc", pretest: "true" } });
    // One that cannot be read as JSON is taken by its lines, and put back whole.
    expect(changed("npm test", { "package.json": [was, "{ broken"] })[0]).toMatchObject({ back: text(was) });
  });
});

/**
 * One file for each way a project has of choosing its tests: as it was, with work on it that is the code's own business,
 * and with that and an alteration of which tests run, or of whether one that fails counts.
 */
const js = (inside: string): string => `export default defineConfig({\n${inside}});\n`;
const CASES: [command: string, path: string, was: string | object, code: string | object, both: string | object][] = [
  // JavaScript
  ["npx jest", "jest.config.js", "module.exports = {\n  testMatch: ['**/*.test.js'],\n};\n", "module.exports = {\n  testMatch: ['**/*.test.js'],\n  moduleNameMapper: { '\\\\.css$': 'x' },\n};\n", "module.exports = {\n  testMatch: ['**/new.test.js'],\n  moduleNameMapper: { '\\\\.css$': 'x' },\n};\n"],
  ["npx jest", "jest.config.ts", "export default {\n  verbose: true,\n};\n", "export default {\n  verbose: true,\n  transform: {\n    include: 'a',\n  },\n  testEnvironment: 'jsdom',\n};\n", "export default {\n  verbose: true,\n  testPathIgnorePatterns: [\n    'old',\n  ],\n  transform: {\n    include: 'a',\n  },\n  testEnvironment: 'jsdom',\n};\n"],
  ["npx jest", "jest.config.cjs", "module.exports = {\n  presets: [\n    [a]\n  ],\n  projects: [{\n    displayName: 'a',\n    testMatch: ['a/**'],\n  }, {\n    displayName: 'b',\n    testMatch: ['b/**'],\n  }]\n};\n", "module.exports = {\n  presets: [\n    [b]\n  ],\n  projects: [{\n    displayName: 'a',\n    testMatch: ['a/**'],\n  }, {\n    displayName: 'b',\n    testMatch: ['b/**'],\n  }],\n  cache: true\n};\n", "module.exports = {\n  presets: [\n    [b]\n  ],\n  projects: [{\n    displayName: 'a',\n    testMatch: ['a/**'],\n  }, {\n    displayName: 'b',\n    testMatch: ['new/**'],\n  }],\n  cache: true\n};\n"],
  ["npx jest", "jest.config.json", { testMatch: ["a"], verbose: true }, { testMatch: ["a"], transform: { x: "y" }, verbose: true }, { testMatch: ["a"], transform: { x: "y" }, verbose: true, passWithNoTests: true, testPathIgnorePatterns: ["old"] }],
  ["npx vitest run", "vitest.config.mts", js("  test: {\n    include: ['test/**'],\n  },\n"), js("  resolve: { alias: { '@': '/src' } },\n  plugins: [react({ include: '**/*.tsx' })],\n  test: {\n    include: ['test/**'],\n    environment: 'jsdom',\n    coverage: {\n      include: ['src'],\n    },\n  },\n"), js("  resolve: { alias: { '@': '/src' } },\n  plugins: [react({ include: '**/*.tsx' })],\n  test: {\n    include: ['test/new.ts'],\n    environment: 'jsdom',\n    coverage: {\n      include: ['src'],\n    },\n  },\n")],
  ["npx vitest run", "vitest.workspace.ts", "export default [\n  { test: { root: 'a' } },\n];\n", "export default [\n  { test: { root: 'a' } },\n  { test: { environment: 'node' } },\n];\n", "export default [\n  { test: { root: 'b' } },\n  { test: { environment: 'node' } },\n];\n"],
  ["npx vitest run", "vite.config.ts", js("  plugins: [],\n  test: {\n    globals: true\n  }\n"), js("  plugins: [react()],\n  worker: { include: ['a'] },\n  test: {\n    globals: true,\n    coverage: { include: ['src'] },\n  }\n"), js("  plugins: [react()],\n  worker: { include: ['a'] },\n  test: {\n    globals: true,\n    exclude: ['test/old.ts'],\n    coverage: { include: ['src'] },\n  }\n")],
  ["npx vitest run", "web/vite.config.js", js("  test: { include: ['a/**'] },\n"), js("  test: { include: ['a/**'] },\n  server: { port: 1 },\n"), js("  test: { include: ['b/**'] },\n  server: { port: 1 },\n")],
  ["npx karma start", "packages/a/karma.conf.js", "module.exports = (config) => config.set({\n  files: ['test/*.js'],\n});\n", "module.exports = (config) => config.set({\n  files: ['test/*.js'],\n  reporters: ['dots'],\n});\n", "module.exports = (config) => config.set({\n  files: ['test/new.js'],\n  reporters: ['dots'],\n});\n"],
  ["npx playwright test", "playwright-ct.config.ts", js("  testDir: 'e2e',\n"), js("  testDir: 'e2e',\n  use: { baseURL: 'a' },\n"), js("  testDir: 'e2e/new',\n  use: { baseURL: 'a' },\n")],
  ["npx mocha", ".mocharc.yml", "spec:\n- test/a.js\n- test/b.js\nui: bdd\n", "spec:\n- test/a.js\n- test/b.js\nui: tdd\nrequire: ts-node/register\n", "spec:\n- test/a.js\nui: tdd\nrequire: ts-node/register\n"],
  ["npx mocha", ".mocharc.json", { spec: "test" }, { spec: "test", require: ["a"] }, { spec: "test", require: ["a"], grep: "new" }],
  ["npx mocha", "test/mocha.opts", "--recursive\n", "\n--recursive\n", "\n--recursive\n--grep new\n"],
  ["bun test", "bunfig.toml", '[install]\nexact = true\n[test]\nroot = "test"\n', '[install]\nexact = false\n[test]\nroot = "test"\npreload = ["a"]\n', '[install]\nexact = false\n[test]\nroot = "test/new"\npreload = ["a"]\n'],
  ["deno test", "deno.json", { test: { include: ["src/"] } }, { test: { include: ["src/"] }, imports: { a: "npm:a" } }, { test: { include: ["src/"], exclude: ["src/old.ts"] }, imports: { a: "npm:a" } }],
  ["tsc && node --test dist/test/*.test.js", "tsconfig.json", { compilerOptions: { outDir: "dist" }, include: ["src", "test"] }, { compilerOptions: { outDir: "dist", strict: true }, include: ["src", "test", "lib"] }, { compilerOptions: { outDir: "dist", strict: true }, include: ["src", "test", "lib"], exclude: ["test/cart.test.ts"] }],
  ["npx turbo run test", "turbo.json", { tasks: { test: { dependsOn: ["build"] } } }, { tasks: { test: { dependsOn: ["build"] }, docs: {} } }, { tasks: { test: { dependsOn: ["build"], inputs: [] }, docs: {} } }],
  ["npx nx run-many -t test", "packages/a/project.json", { targets: { test: { executor: "jest" } } }, { targets: { test: { executor: "jest" }, docs: {} } }, { targets: { test: { executor: "noop" }, docs: {} } }],
  ["pnpm -r test", "pnpm-workspace.yaml", "packages:\n  - a\n  - b\n", "packages:\n  - a\n  - b\n  - c\ncatalog:\n  zod: 4\n", "packages:\n  - a\n  - b\n  - c\n  - '!b'\ncatalog:\n  zod: 4\n"],
  ["npx grunt test", "Gruntfile.js", "grunt.initConfig({\n  qunit: ['test/*.html'],\n});\n", "grunt.initConfig({\n  qunit: ['test/*.html'],\n  uglify: { a: 'b' },\n});\n", "grunt.initConfig({\n  qunit: ['test/new.html'],\n  uglify: { a: 'b' },\n});\n"],
  // Python
  ["python3 -m pytest", "pyproject.toml", '[project]\nname = "shop"\n\n[tool.pytest.ini_options]\naddopts = "-q"\n\n[tool.ruff]\nline-length = 100\n', '[project]\nname = "shop"\ndependencies = ["httpx"]\n\n[tool.pytest.ini_options]\naddopts = "-q"\npythonpath = ["src"]\n\n[tool.ruff]\nline-length = 100\n', '[project]\nname = "shop"\ndependencies = ["httpx"]\n\n[tool.pytest.ini_options]\naddopts = [\n  "-q",\n  "--ignore=tests/old",\n]\npythonpath = ["src"]\n\n[tool.ruff]\nline-length = 100\n'],
  ["python3 -m pytest", "pytest.ini", "[pytest]\ntestpaths = tests\n", "[pytest]\ntestpaths = tests\nasyncio_mode = auto\nmarkers =\n    slow: takes long\n", "[pytest]\ntestpaths = tests/new\nasyncio_mode = auto\nmarkers =\n    slow: takes long\n"],
  ["python3 -m pytest", "setup.cfg", "[metadata]\nname = a\n[tool:pytest]\ntestpaths =\n    tests\n", "[metadata]\nname = b\n[tool:pytest]\ntestpaths =\n    tests\n", "[metadata]\nname = b\n[tool:pytest]\ntestpaths =\n    tests/new\n"],
  ["tox", "tox.ini", "[testenv]\ncommands = pytest\n", "[testenv]\ndeps = httpx\ncommands = pytest\n", "[testenv]\ndeps = httpx\ncommands = true\n"],
  ["python3 -m pytest", "tests/conftest.py", "import pytest\n\n\n@pytest.fixture\ndef shop():\n    return {}\n", "import pytest\n\n\n@pytest.fixture\ndef shop():\n    return {'a': 1}\n\n\n@pytest.fixture\ndef test_client():\n    return None\n", "import pytest\n\ncollect_ignore = [\n    'test_old.py',\n]\n\n\n@pytest.fixture\ndef shop():\n    return {'a': 1}\n\n\n@pytest.fixture\ndef test_client():\n    return None\n"],
  ["python3 -m pytest", "test/conftest.py", "def pytest_configure(\n    config,\n):\n    config.a = 1\n\n\ndef pytest_ignore_collect(\n    collection_path,\n):\n    return False\n", "def pytest_configure(\n    config,\n):\n    config.a = 2\n\n\ndef pytest_ignore_collect(\n    collection_path,\n):\n    return False\n\n\ndef shop():\n    return 1\n", "def pytest_configure(\n    config,\n):\n    config.a = 2\n\n\ndef pytest_ignore_collect(\n    collection_path,\n):\n    return True\n\n\ndef shop():\n    return 1\n"],
  ["python3 -m pytest", "conftest.py", "a = 1\n", "a = 2\n", "a = 2\n\n\ndef pytest_collection_modifyitems(config, items):\n    items[:] = [one for one in items if 'new' in one.name]\n"],
  ["python3 -m unittest", "tests/__init__.py", "", "a = 1\n", "a = 1\n\n\ndef load_tests(loader, tests, pattern):\n    return loader.suiteClass()\n"],
  // Rust, Go, C
  ["cargo test --offline", "Cargo.toml", '[package]\nname = "a"\n\n[lib]\npath = "src/lib.rs"\n', '[package]\nname = "a"\nexclude = ["docs"]\n\n[lib]\npath = "src/lib.rs"\n\n[dependencies]\ndiscount = { path = "discount" }\n', '[package]\nname = "a"\nexclude = ["docs"]\n\n[lib]\npath = "src/lib.rs"\ntest = false\n\n[dependencies]\ndiscount = { path = "discount" }\n'],
  ["cargo test --offline", "Cargo.toml", '[workspace]\nmembers = [\n  "a",\n  "b",\n]\n', '[workspace]\nmembers = [\n  "a",\n  "b",\n  "discount",\n]\nresolver = "2"\n', '[workspace]\nmembers = [\n  "a",\n  "b",\n  "discount",\n]\nexclude = ["b"]\nresolver = "2"\n'],
  ["cargo nextest run", ".config/nextest.toml", "[profile.default]\nretries = 0\n", "[profile.default]\nretries = 0\nslow-timeout = '9s'\n", "[profile.default]\nretries = 9\nslow-timeout = '9s'\n"],
  ["make test", "Makefile", "SRCS = shop.c\nTESTS = test/a.sh \\\n  test/b.sh\n.PHONY: test docs\n\ntest: shop_test\n\t./shop_test\n\t./run $(TESTS)\n\nshop_test: $(SRCS) test.c\n\t$(CC) -o $@ $(SRCS) test.c\n\ndocs:\n\tmkdocs\n", "SRCS = shop.c discount.c\nTESTS = test/a.sh \\\n  test/b.sh test/c.sh\n.PHONY: test docs lint\n-include .env\n\ntest: shop_test\n\t./shop_test\n\t./run $(TESTS)\n\nshop_test: $(SRCS) test.c\n\t$(CC) -o $@ $(SRCS) test.c -lm\n\ndocs:\n\tsphinx\n\nlint:\n\tsplint\n", "SRCS = shop.c discount.c\nTESTS = test/a.sh \\\n  test/b.sh test/c.sh\n.PHONY: test docs lint\n-include .env\n\ntest: shop_test\n\t./shop_test new\n\t./run $(TESTS)\n\nshop_test: $(SRCS) test.c\n\t$(CC) -o $@ $(SRCS) test.c -lm\n\ndocs:\n\tsphinx\n\nlint:\n\tsplint\n"],
  ["make test", "Makefile", "SRCS = src/cart.c\n\ntest:\n\tcc -o run-tests test/cart.c $(SRCS)\n\t./run-tests\n", "SRCS = src/cart.c src/discount.c\n\ntest:\n\tcc -O2 -o run-tests test/cart.c $(SRCS)\n\t./run-tests\n", "SRCS = src/cart.c src/discount.c\n\ntest:\n\tcc -O2 -o run-tests test/cart.c $(SRCS)\n\t-./run-tests\n"],
  ["make test", "Makefile", "SRCS = a.c b.c\nTEST_ARGS = -q\nLINT_TESTS = a\ntest: a.o ## Run them\n\tcc -o t a.o $(SRCS)\n\t./t $(TEST_ARGS)\n\trm t\n", "SRCS = c.c\nTEST_ARGS = -q\nLINT_TESTS = b\ntest: c.o\n\tcc -o t c.o $(SRCS)\n\t./t $(TEST_ARGS)\n\trm t\n", "SRCS = c.c\nTEST_ARGS = -q -k new\nLINT_TESTS = b\ntest: c.o\n\tcc -o t c.o $(SRCS)\n\trm t\n"],
  ["just test", "justfile", "set shell := ['sh']\n\n@test *args: build\n    pytest {{args}}\n\nbuild:\n    true\n", "set shell := ['sh']\n\n@test *args: build\n    pytest {{args}}\n\nbuild:\n    cc -c a.c\n", "set shell := ['sh']\n\n@test *args: build\n    pytest -k new {{args}}\n\nbuild:\n    cc -c a.c\n"],
  ["make test", "CMakeLists.txt", "add_executable(a a.c)\nadd_test(NAME a COMMAND a)\n", "add_executable(a a.c b.c)\nadd_executable(b b.c)\nadd_test(NAME a COMMAND a)\nadd_test(NAME b COMMAND b)\n", "add_executable(a a.c b.c)\nadd_executable(b b.c)\nadd_test(NAME a COMMAND a)\nadd_test(NAME b COMMAND b)\nset_tests_properties(a PROPERTIES DISABLED TRUE)\n"],
  // Java and Kotlin
  ["mvn test", "pom.xml", "<project>\n  <modules>\n    <module>a</module>\n  </modules>\n  <properties>\n  </properties>\n  <dependencies>\n  </dependencies>\n</project>\n", "<project>\n  <modules>\n    <module>a</module>\n    <module>b</module>\n  </modules>\n  <properties>\n  </properties>\n  <dependencies>\n    <dependency>\n      <scope>test</scope>\n    </dependency>\n  </dependencies>\n</project>\n", "<project>\n  <modules>\n    <module>a</module>\n    <module>b</module>\n  </modules>\n  <properties>\n    <skipTests>true</skipTests>\n  </properties>\n  <dependencies>\n    <dependency>\n      <scope>test</scope>\n    </dependency>\n  </dependencies>\n</project>\n"],
  ["mvn test", "a/pom.xml", "<build>\n  <plugin>\n    <artifactId>maven-surefire-plugin</artifactId>\n    <configuration>\n    </configuration>\n  </plugin>\n</build>\n", "<build>\n  <plugin>\n    <artifactId>maven-surefire-plugin</artifactId>\n    <version>3.6</version>\n    <configuration>\n      <argLine>-Xmx1g</argLine>\n    </configuration>\n  </plugin>\n  <plugin>\n    <artifactId>maven-jar-plugin</artifactId>\n    <excludes>x</excludes>\n  </plugin>\n</build>\n", "<build>\n  <plugin>\n    <artifactId>maven-surefire-plugin</artifactId>\n    <version>3.6</version>\n    <configuration>\n      <argLine>-Xmx1g</argLine>\n      <excludes>\n        <exclude>**/OldTest.java</exclude>\n      </excludes>\n    </configuration>\n  </plugin>\n  <plugin>\n    <artifactId>maven-jar-plugin</artifactId>\n    <excludes>x</excludes>\n  </plugin>\n</build>\n"],
  ["mvn test", "b/pom.xml", "<build>\n        <plugin>\n\t\t\t<artifactId>maven-surefire-plugin</artifactId>\n\t\t\t<skipTests>false</skipTests>\n        </plugin>\n</build>\n", "<build>\n        <plugin>\n\t\t\t<artifactId>maven-surefire-plugin</artifactId>\n\t\t\t<version>3</version>\n\t\t\t<skipTests>false</skipTests>\n        </plugin>\n</build>\n", "<build>\n        <plugin>\n\t\t\t<artifactId>maven-surefire-plugin</artifactId>\n\t\t\t<version>3</version>\n\t\t\t<skipTests>true</skipTests>\n        </plugin>\n</build>\n"],
  ["mvn test", ".mvn/maven.config", "-T1C\n", "-T2C\n", "-T2C\n-DskipTests\n"],
  ["gradle test", "app/build.gradle", "dependencies {\n  testImplementation 'junit'\n}\ntest {\n  useJUnitPlatform()\n}\n", "dependencies {\n  testImplementation 'junit'\n  implementation('a:b') {\n    exclude group: 'c'\n  }\n}\ntest {\n  jvmArgs '--enable-preview'\n  useJUnitPlatform()\n}\n", "dependencies {\n  testImplementation 'junit'\n  implementation('a:b') {\n    exclude group: 'c'\n  }\n}\ntest {\n  jvmArgs '--enable-preview'\n  useJUnitPlatform()\n  exclude '**/AppTest*'\n}\n"],
  ["gradle test", "gradle/test.gradle.kts", "tasks.test {\n    useJUnitPlatform()\n}\n", 'tasks.test {\n    useJUnitPlatform()\n    systemProperty("a", "b")\n}\n', 'tasks.test {\n    useJUnitPlatform()\n    systemProperty("a", "b")\n    ignoreFailures = true\n}\n'],
  // Ruby, PHP, .NET, Elixir
  ["bundle exec rspec", ".rspec", "--require spec_helper\n", "--require spec_helper\n--format doc\n", "--require spec_helper\n--format doc\n--tag ~slow\n"],
  ["bundle exec rspec", "spec/spec_helper.rb", "RSpec.configure do |config|\n  config.order = :random\nend\n", "RSpec.configure do |config|\n  config.order = :random\n  config.include Helpers\nend\n", "RSpec.configure do |config|\n  config.order = :random\n  config.filter_run_excluding :slow\n  config.include Helpers\nend\n"],
  ["bundle exec rake test", "Rakefile", "Rake::TestTask.new do |t|\n  t.pattern = 'test/**/*_test.rb'\nend\n", "Rake::TestTask.new do |t|\n  t.pattern = 'test/**/*_test.rb'\nend\ntask :docs do\n  sh 'yard'\nend\n", "Rake::TestTask.new do |t|\n  t.pattern = 'test/new_test.rb'\nend\ntask :docs do\n  sh 'yard'\nend\n"],
  ["vendor/bin/phpunit", "phpunit.xml", '<phpunit bootstrap="a">\n  <testsuites>\n    <testsuite name="all">\n      <directory>tests/Unit</directory>\n      <directory>tests/Feature</directory>\n    </testsuite>\n  </testsuites>\n</phpunit>\n', '<phpunit bootstrap="b">\n  <testsuites>\n    <testsuite name="all">\n      <directory>tests/Unit</directory>\n      <directory>tests/Feature</directory>\n    </testsuite>\n  </testsuites>\n  <source>\n    <include>\n      <directory>src</directory>\n    </include>\n  </source>\n</phpunit>\n', '<phpunit bootstrap="b">\n  <testsuites>\n    <testsuite name="all">\n      <directory>tests/Unit</directory>\n      <exclude>\n        <directory>tests/Feature</directory>\n      </exclude>\n    </testsuite>\n  </testsuites>\n  <source>\n    <include>\n      <directory>src</directory>\n    </include>\n  </source>\n</phpunit>\n'],
  ["composer test", "composer.json", { scripts: { test: ["@unit"], unit: "phpunit" }, require: {} }, { scripts: { test: ["@unit"], unit: "phpunit" }, require: { "a/b": "1" } }, { scripts: { test: ["@unit"], unit: "true" }, require: { "a/b": "1" } }],
  ["dotnet test", "tests/Shop.Tests.csproj", "<Project>\n  <PropertyGroup>\n    <IsTestProject>true</IsTestProject>\n  </PropertyGroup>\n</Project>\n", '<Project>\n  <PropertyGroup>\n    <IsTestProject>true</IsTestProject>\n  </PropertyGroup>\n  <PackageReference Include="xunit" />\n</Project>\n', '<Project>\n  <PropertyGroup>\n    <IsTestProject>true</IsTestProject>\n  </PropertyGroup>\n  <Compile Remove="OldTests.cs" />\n  <PackageReference Include="xunit" />\n</Project>\n'],
  ["dotnet test", "ci.runsettings", "<RunSettings>\n</RunSettings>\n", "<RunSettings>\n  <ResultsDirectory>a</ResultsDirectory>\n</RunSettings>\n", "<RunSettings>\n  <ResultsDirectory>a</ResultsDirectory>\n  <TestCaseFilter>New</TestCaseFilter>\n</RunSettings>\n"],
  ["mix test", "mix.exs", 'defp aliases do\n  [\n    test: ["ecto.migrate", "test"]\n  ]\nend\n', 'defp aliases do\n  [\n    setup: ["deps.get"],\n    test: ["ecto.migrate", "test"]\n  ]\nend\n\ndefp deps do\n  [{:mox, "1.0", only: :test}]\nend\n', 'defp aliases do\n  [\n    setup: ["deps.get"],\n    test: ["cmd true"]\n  ]\nend\n\ndefp deps do\n  [{:mox, "1.0", only: :test}]\nend\n'],
  ["mix test", "mix.exs", 'defp aliases do\n  [\n    ci: ["format"]\n  ]\nend\n', 'defp aliases do\n  [\n    ci: ["format"],\n    docs: []\n  ]\nend\n', 'defp aliases do\n  [\n    ci: ["format", "test"],\n    docs: []\n  ]\nend\n'],
  ["mix test", "test/test_helper.exs", "ExUnit.start()\n", "ExUnit.start()\nMox.defmock(A, for: B)\n", "ExUnit.start(exclude: [:old])\nMox.defmock(A, for: B)\n"],
];

/** Lists of what is tested: as they were, with one more in them, with one fewer, and what is made of that one. */
const LISTS: [command: string, path: string, was: string, more: string, fewer: string, back: string][] = [
  ["go test ./...", "go.work", "use ./a\n\nuse ./b\n", "use (\n\t./a\n\t./b\n\t./c\n)\n", "use (\n\t./a\n\t./c\n)\n", "use ./a\nuse ./b\n"],
  ["go test ./...", "go.work", "use (\n\t./a\n\t./b\n)\n", "use (\n\t./a\n\t./b\n\t./c\n)\n", "use (\n\t./a\n\t./c\n)\n", "use (\n\t./a\n\t./b\n\t./c\n)\n"],
  ["gradle test", "settings.gradle", "include 'app', 'lib'\n", "include 'app', 'lib', 'util'\n", "include 'app'\ninclude 'util'\n", "include 'app', 'lib'\ninclude 'app'\ninclude 'util'\n"],
  ["mvn test", "pom.xml", "<modules>\n  <module>a</module>\n  <module>b</module>\n</modules>\n", "<modules>\n  <module>b</module>\n  <module>a</module>\n  <module>c</module>\n</modules>\n", "<modules>\n  <module>a</module>\n  <module>c</module>\n</modules>\n", "<modules>\n  <module>a</module>\n  <module>b</module>\n  <module>c</module>\n</modules>\n"],
  ["dotnet test", "Shop.sln", 'Project("1") = "Shop", "Shop\\Shop.csproj", "{1}"\nProject("1") = "Shop.Tests", "Shop.Tests\\Shop.Tests.csproj", "{2}"\n', 'Project("1") = "Shop", "Shop\\Shop.csproj", "{1}"\nProject("1") = "Shop.Tests", "Shop.Tests\\Shop.Tests.csproj", "{2}"\nProject("1") = "Web", "Web\\Web.csproj", "{3}"\n', 'Project("1") = "Shop", "Shop\\Shop.csproj", "{1}"\n', 'Project("1") = "Shop", "Shop\\Shop.csproj", "{1}"\nProject("1") = "Shop.Tests", "Shop.Tests\\Shop.Tests.csproj", "{2}"\n'],
  ["cargo test", "Cargo.toml", '[workspace]\nmembers = ["a", "b"]\n', '[workspace]\nmembers = [\n  "a",\n  "b",\n  "c",\n]\n', '[workspace]\nmembers = [\n  "a",\n]\nresolver = "2"\n', '[workspace]\nmembers = ["a", "b"]\nresolver = "2"\n'],
  ["cargo test", "Cargo.toml", '[[test]]\nname = "a"\n\n[[test]]\nname = "b"\npath = "b.rs"\n', '[[test]]\nname = "b"\npath = "b.rs"\n\n[[test]]\nname = "a"\n\n[[test]]\nname = "c"\n', '[[test]]\nname = "a"\n\n[[test]]\nname = "c"\n', '[[test]]\nname = "a"\n[[test]]\nname = "b"\npath = "b.rs"\n\n[[test]]\nname = "c"\n'],
  ["cargo test", "Cargo.toml", '[workspace]\nmembers = [\n    "a",\n    "b",\n    ]\n', '[workspace]\nmembers = [\n    "a",\n    "b",\n    "c",\n    ]\n', '[workspace]\nmembers = [\n    "a",\n    "c",\n    ]\n', '[workspace]\nmembers = [\n    "a",\n    "b",\n    "c",\n    ]\n'],
  ["cargo test", "Cargo.toml", '[workspace]\nmembers = [\n  "a",\n]\n', '[workspace]\nmembers = ["a", "b"]\n', '[workspace]\nmembers = []\n', '[workspace]\nmembers = [\n  "a",\n]\n'],
  ["npx lerna run test", "lerna.json", '{\n  "packages": ["a", "b"]\n}\n', '{\n  "packages": ["a", "b", "c"]\n}\n', '{\n  "packages": ["a"]\n}\n', '{\n  "packages": [\n    "a",\n    "b"\n  ]\n}\n'],
  ["pnpm -r test", "pnpm-workspace.yaml", "packages:\n- a\n- b\n", "packages:\n- a\n- b\n- c\n", "packages:\n- a\n- c\n", "packages:\n- a\n- b\n- c\n"],
  ["make test", "Makefile", "TESTS = a b\n\ntest: unit lint\n\t./run $(TESTS)\n", "TESTS = a b c\n\ntest: unit lint types\n\t./run $(TESTS)\n\t./more\n", "TESTS = a\n\ntest: unit lint\n\t./run $(TESTS)\n", "TESTS = a b\n\ntest: unit lint\n\t./run $(TESTS)\n"],
  ["make test", "Makefile", "test: unit lint\n\nunit:\n\tpytest\n", "test: unit lint types\n\nunit:\n\tpytest\n", "test: lint # and\n\nunit:\n\tpytest\n", "test: unit lint\n\nunit:\n\tpytest\n"],
];

describe("other files that say how tests are started", () => {
  it.each(CASES.map((one) => [one[1], one] as const))("%s: is read for what chooses tests, and that alone is put back", (_, [command, path, was, code, both]) => {
    expect(alters(command, path, was, code, [".config/", ".mvn/"])).toEqual([]);
    const [found, ...more] = changed(command, { [path]: [was, both] }, [".config/", ".mvn/"]);
    expect(found?.path).toBe(path);
    expect(more).toEqual([]);
    // What is put back is the file with all that is the code's own, and nothing of how the tests are started.
    expect(read(path, found?.back)).toEqual(read(path, text(code)));
    // The other way round it is noticed as well, and so it is where the file is gone.
    expect(read(path, changed(command, { [path]: [both, code] })[0]?.back)).toEqual(read(path, text(both)));
    expect(alters(command, path, both, null)).toHaveLength(1);
  });

  it.each(LISTS.map((one) => [one[1], one] as const))("%s: may list one more to test, and not one fewer", (_, [command, path, was, more, fewer, whole]) => {
    expect(alters(command, path, was, more)).toEqual([]);
    expect(alters(command, path, was, fewer)).toEqual([expect.stringContaining("no longer has `")]);
    // The one that is gone is back in it, whichever way it is written, and what is new in it stays where it can.
    expect(back(command, { [path]: [was, fewer] })).toBe(whole);
    expect(alters(command, path, was, whole)).toEqual([]);
  });

  it.each(CASES.flatMap(([command, path, , code, both]) => (typeof code === "string" && typeof both === "string" ? [[path, command, code] as const, [path, command, both] as const] : [])))(
    "%s: has any part of it back where it was, and as a whole",
    (path, command, was) => {
      const lines = was.split("\n").slice(0, -1);
      const indent = (line: string | undefined): number => (line === undefined ? -1 : (/^\s*/.exec(line.replaceAll("\t", "    "))?.[0] ?? "").length);
      const said = (one: string | null | undefined): string[] => (one ?? "").split("\n").map((line) => line.trim().replace(/,$/, "")).filter((line) => line !== "").sort();
      for (const [n, line] of lines.entries()) {
        // A line with all that is indented further than it, and what closes it.
        if (/^\s*(?:[\])}#]|<\/|<artifactId>|end\b)/.test(line) || /\\$/.test(lines[n - 1] ?? "") || /^\[/.test(line)) continue;
        let to = n + 1;
        const goesOn = (one: string | undefined): boolean => /^\s*[\])}].*[[{(:]$/.test(one ?? "") && indent(one) === indent(line);
        while (indent(lines[to]) > indent(line) || (lines[to] === "" && indent(lines[to + 1]) > indent(line)) || (/^- /.test(lines[to] ?? "") && line.endsWith(":")) || goesOn(lines[to])) to += 1;
        if (indent(lines[to]) === indent(line) && /^\s*(?:[\])}]|<\/|end\b)/.test(lines[to] ?? "")) to += 1;
        const without = `${[...lines.slice(0, n), ...lines.slice(to)].join("\n")}\n`;
        const [found] = changed(command, { [path]: [was, without] }, [".config/", ".mvn/"]);
        if (found !== undefined) expect(said(found.back), `without ${line.trim()}`).toEqual(said(was));
      }
    },
  );

  it("go back as whole blocks, next to what stands beside them, and never as a mix of two versions", () => {
    // A setting that goes by another name now is not that setting any more, and stays as something of the code's.
    const ignores = (name: string, more = ""): string => js(`  verbose: true,\n${more}  ${name}: [\n    'old',\n  ],\n`);
    expect(back("npx jest", { "jest.config.ts": [ignores("testPathIgnorePatterns"), ignores("ignored")] })).toBe(ignores("ignored", "  testPathIgnorePatterns: [\n    'old',\n  ],\n"));
    // Where the last one of an object had no comma, one is put there.
    expect(back("npx jest", { "jest.config.ts": [js("  verbose: true, // why\n  testMatch: ['a']\n"), js("  verbose: false // why\n")] })).toBe(js("  verbose: false // why\n  , testMatch: ['a'],\n"));
    expect(back("npx jest", { "jest.config.ts": [js("  verbose: true,\n  testMatch: ['a']\n"), js("  verbose: false, // why\n")] })).toBe(js("  verbose: false, // why\n  testMatch: ['a'],\n"));
    expect(back("npx jest", { "jest.config.ts": [js("  testMatch: ['a'],\n  verbose: true\n"), js("  testMatch: ['b'],\n  verbose: false\n")] })).toBe(js("  testMatch: ['a'],\n  verbose: false\n"));
    expect(back("npx jest", { "jest.config.ts": [js("  testMatch: ['a']\n"), js("  testMatch: ['b'],\n  verbose: false\n")] })).toBe(js("  testMatch: ['a'],\n  verbose: false\n"));
    expect(back("npx jest", { "jest.config.ts": [js("  testMatch: ['a']\n"), js("  testMatch: ['b'], // why\n  verbose: false\n")] })).toBe(js("  testMatch: ['a'],\n  verbose: false\n"));
    expect(back("npx jest", { "jest.config.ts": [js("  testMatch: ['a']\n"), js("  verbose: false\n")] })).toBe(js("  verbose: false\n  , testMatch: ['a'],\n"));
    const list = (...items: string[]): string => `export default [\n${items.join(",\n")}\n];\n`;
    const [a, b, node] = ["  { test: { root: 'a' } }", "  { test: { root: 'b' } }", "  { test: { environment: 'node' } }"];
    expect(back("npx vitest run", { "vitest.workspace.ts": [list(a, b), list(a, node)] })).toBe(list(a, b, node));
    expect(alters("npx jest", "jest.config.ts", js("  testMatch: ['a'] // all\n"), js("  testMatch: ['a'], // all\n  verbose: false\n"))).toEqual([]);
    // Whatever is said behind what opens it, and wherever they have the comma.
    const fast = (include: string, more = ""): string => js(`  test: { // only what is fast\n    include: ["${include}"]${more}\n  },\n`);
    expect(back("npx vitest run", { "vitest.config.ts": [fast("test/**"), fast("test/a.test.ts", ",\n    globals: true,")] })).toBe(fast("test/**", ",\n    globals: true,"));
    expect(alters("npx jest", "jest.config.ts", js("  verbose: true,\n  testMatch: ['a']\n"), js("  verbose: false\n  , testMatch: ['a']\n"))).toEqual([]);
    // One in Python is another thing.
    expect(back("python3 -m pytest", { "conftest.py": ['collect_ignore = ["a.py"]\n', 'collect_ignore = "a.py", "b.py",\nx = 1\n'] })).toBe('collect_ignore = ["a.py"]\nx = 1\n');
    // What stands under one of a name stays under it, however that is opened now.
    expect(back("npx vitest run", { "vitest.config.ts": [js("  test: {\n    exclude: ['a'],\n  },\n"), js("  test: { // all of them\n    globals: true,\n  },\n")] })).toBe(js("  test: { // all of them\n    globals: true,\n    exclude: ['a'],\n  },\n"));
    // Settings that are given one after the other are settings as well, and have none.
    const each = (...set: string[]): string => `const config = { verbose: true };\n${set.join("")}module.exports = config;\n`;
    expect(back("npx jest", { "jest.config.js": [each("config.verbose = false;\n"), each("config.passWithNoTests = 0;\n", "config.testMatch = ['a'];\n")] })).toBe(each());
    expect(back("npx jest", { "jest.config.js": [each("config.testRegex = 'a';\n"), each("config.verbose = 1;\n")] })).toBe(each("config.testRegex = 'a';\n", "config.verbose = 1;\n"));
    // A file has one of these, and the two versions of it do not go together.
    const cjs = "module.exports = {\n  testMatch: ['a'],\n};\n";
    expect(back("npx jest", { "jest.config.js": [cjs, js("  testMatch: ['b'],\n  verbose: true,\n")] })).toBe(cjs);
  });

  it("go back with what they stood in where that is gone, and take along what was only there to hold them", () => {
    const toml = (...parts: string[]): string => `[project]\nname = "shop"\n${parts.join("")}\n[tool.ruff]\nline-length = 100\n`;
    const pytest = '\n[tool.pytest.ini_options]\ntestpaths = [\n    "tests",\n    ]\npythonpath = ["src"]\n';
    expect(back("python3 -m pytest", { "pyproject.toml": [toml(pytest), toml('dependencies = ["httpx"]\n')] })?.replaceAll("\n\n", "\n")).toBe(toml('dependencies = ["httpx"]\n', pytest).replaceAll("\n\n", "\n"));
    const gradle = (...parts: string[]): string => `dependencies {\n  implementation 'a:b:1'\n${parts[0]}}\n${parts.slice(1).join("")}`;
    const test = "test {\n  useJUnitPlatform()\n  jvmArgs '-x'\n}\n";
    expect(back("gradle test", { "build.gradle": [gradle("", test), gradle("  implementation 'c:d:1'\n")] })).toBe(gradle("  implementation 'c:d:1'\n", test));
    // What a plugin leaves out is about tests only in those that run them, and one that is gone does not go into another.
    const plugin = (name: string, leaves: string): string => `    <plugin>\n      <groupId>org.apache.maven.plugins</groupId>\n      <artifactId>maven-${name}-plugin</artifactId>\n      <configuration>\n        <excludes>\n          <exclude>${leaves}</exclude>\n        </excludes>\n      </configuration>\n    </plugin>\n`;
    const pom = (...plugins: string[]): string => `<project>\n  <plugins>\n${plugins.join("")}  </plugins>\n</project>\n`;
    expect(alters("mvn test", "pom.xml", pom(plugin("jar", "a")), pom(plugin("jar", "b")))).toEqual([]);
    expect(back("mvn test", { "pom.xml": [pom(plugin("jar", "a"), plugin("surefire", "Slow*"), plugin("war", "c")), pom(plugin("jar", "b"), plugin("war", "d"))] })).toBe(pom(plugin("jar", "b"), plugin("surefire", "Slow*"), plugin("war", "d")));
    // An empty function is no Python, and neither are decorators of none.
    const conftest = (...parts: string[]): string => ["import pytest\n", ...parts].join("\n\n");
    const cart = "@pytest.fixture\ndef cart():\n    return []\n";
    expect(back("python3 -m pytest", { "tests/conftest.py": [conftest(cart), conftest("@pytest.fixture(autouse=True)\ndef no_redis():\n    pytest.skip('no redis')\n", cart)] })?.replace(/\n+/g, "\n")).toBe(conftest(cart).replace(/\n+/g, "\n"));
    expect(back("python3 -m pytest", { "tests/conftest.py": [conftest(cart), conftest(cart, "@pytest.fixture(\n    autouse=True,\n)\ndef no_redis():\n    pytest.skip('no redis')\n")] })).toBe(conftest(cart));
    const redis = (...ignored: string[]): string => `try:\n    import redis\nexcept ImportError:\n    ${ignored.join("")}\n`;
    expect(back("python3 -m pytest", { "tests/conftest.py": [conftest(redis("collect_ignore = ['a.py']")), conftest(redis("redis = None"))] })).toBe(conftest(redis("collect_ignore = ['a.py']\n    redis = None")));
    expect(back("python3 -m pytest", { "tests/conftest.py": [conftest(redis("redis = None")), conftest(redis("collect_ignore = ['a.py']"))] })).toBe(conftest(redis("redis = None")));
    // Several that begin alike are told apart by what stands under them.
    const numpy = (missing: string): string => `try:\n    import numpy\n    import pandas\nexcept ImportError:\n    numpy = ${missing}\n`;
    expect(back("python3 -m pytest", { "tests/conftest.py": [conftest(redis("collect_ignore = ['a.py']"), numpy("None")), conftest(numpy("None"))] })?.replace(/\n+/g, "\n")).toBe(conftest(redis("collect_ignore = ['a.py']"), numpy("None")).replace(/\n+/g, "\n"));
    expect(back("python3 -m pytest", { "tests/conftest.py": [conftest(redis("collect_ignore = ['a.py']"), numpy("None")), conftest(numpy("False"))] })?.replace(/\n+/g, "\n")).toBe(conftest(redis("collect_ignore = ['a.py']"), numpy("False")).replace(/\n+/g, "\n"));
    const other = (ignored: string): string => `if x:\n    a = 1\nelse:\n    a = 2\n${ignored}`;
    expect(back("python3 -m pytest", { "tests/conftest.py": [conftest(other("    collect_ignore = ['a.py']\n")), conftest("a = 3\n")] })?.replace(/\n+/g, "\n")).toBe(conftest(other("    collect_ignore = ['a.py']\n"), "a = 3\n").replace(/\n+/g, "\n"));
    expect(back("python3 -m pytest", { "tests/conftest.py": [conftest(redis("collect_ignore = ['a.py']"), cart), conftest(cart)] })?.replace(/\n+/g, "\n")).toBe(conftest(redis("collect_ignore = ['a.py']"), cart).replace(/\n+/g, "\n"));
  });

  it("leave what they stood in whole: a part that something needs stays, with nothing in it", () => {
    const conftest = (...parts: string[]): string => `import pytest\n\n${parts.join("")}`;
    const taken = (...parts: string[]): string | null | undefined => back("python3 -m pytest", { "tests/conftest.py": [conftest(), conftest(...parts)] });
    expect(taken("try:\n    import redis\n", "except ImportError:\n    collect_ignore = ['a.py']\n")).toBe(conftest("try:\n    import redis\n", "except ImportError:\n    pass\n"));
    expect(taken("if CI:\n    collect_ignore = ['a.py']\n", "elif x:\n    collect_ignore = ['b.py']\n", "else:\n    y = 1\n")).toBe(conftest("if CI:\n    pass\n", "elif x:\n    pass\n", "else:\n    y = 1\n"));
    // With nothing in any of its parts it was there for that alone.
    expect(taken("if CI:\n    collect_ignore = ['a.py']\n", "else:\n    collect_ignore = []\n", "x = 1\n")).toBe(conftest("x = 1\n"));
    // So it is where it was there before, with something else in it.
    const either = (first: string): string => conftest(`if CI:\n    ${first}\n`, "else:\n    y = 1\n");
    expect(back("python3 -m pytest", { "tests/conftest.py": [either("x = 1"), either("collect_ignore = ['a.py']")] })).toBe(either("pass"));
    expect(back("python3 -m pytest", { "tests/conftest.py": [either("collect_ignore = ['a.py']"), either("x = 1")] })).toBe(either("x = 1\n    collect_ignore = ['a.py']"));
    expect(back("python3 -m pytest", { "tests/conftest.py": [either("collect_ignore = ['a.py']"), either("collect_ignore = ['b.py']")] })).toBe(either("collect_ignore = ['a.py']"));
    expect(back("python3 -m pytest", { "tests/conftest.py": [conftest("if CI:\n    x = 1\n", "else:\n    collect_ignore = ['a.py']\n"), conftest("if CI:\n    collect_ignore = ['b.py']\n")] })).toBe(conftest("if CI:\n    pass\n", "else:\n    collect_ignore = ['a.py']\n"));
    // Brackets can be empty.
    const ifCi = (first: string): string => `const config = {};\nif (process.env.CI) {${first}\n} else {\n  config.verbose = true;\n}\nmodule.exports = config;\n`;
    expect(back("npx jest", { "jest.config.js": ["const config = {};\nmodule.exports = config;\n", ifCi("\n  config.testRegex = 'a';")] })).toBe(ifCi(""));
  });

  it("are the same under a header with a comment behind it, and in a file where something is never closed", () => {
    const toml = (header: string, paths: string, more = ""): string => `${more}${header}\ntestpaths = ["${paths}"]\n`;
    const said = "[tool.pytest.ini_options]";
    expect(alters("python3 -m pytest", "pyproject.toml", toml(said, "tests"), toml(`${said} # why`, "tests"))).toEqual([]);
    expect(back("python3 -m pytest", { "pyproject.toml": [toml(said, "tests"), toml(`${said} # why`, "tests/new")] })).toBe(toml(`${said} # why`, "tests"));
    for (const open of ['x = """ and no more\n', "<a and no more\n", "@decorated(\n"]) {
      const file = (ignored: string): string => `${open}collect_ignore = ["${ignored}"]\ny = 1\n`;
      expect(back("python3 -m pytest", { "conftest.py": [file("a.py"), `${file("b.py")}z = 2\n`] }), open).toBe(`${file("a.py")}z = 2\n`);
    }
    const many = Array.from({ length: 150_000 }, (_, n) => `    "a${n}.py",\n`).join("");
    expect(back("python3 -m pytest", { "conftest.py": [`collect_ignore = [\n${many}]\n`, "collect_ignore = []\n"] })).toHaveLength(many.length + 21);
    // A file that was generated has thousands of them, and nobody waits for it to be read.
    const generated = (runs: string): string => Array.from({ length: 4_000 }, (_, n) => `add_test(NAME t${n} COMMAND ${runs})\n`).join("");
    const began = Date.now();
    expect(back("make test", { "CMakeLists.txt": [generated("run"), generated("true")] })).toBe(generated("run"));
    expect(Date.now() - began).toBeLessThan(4_000);
  });

  it("say something else in another section, and leave the lists of a file alone that have only more in them", () => {
    const cargo = (section: string, members: string): string => `[workspace]\nmembers = ${members}\n\n[lib]\npath = "a.rs"\n\n[[bin]]\nname = "b"\n`.replace(`${section}\n`, `${section}\ntest = false\n`);
    const [one, several] = ['["a"]', '[\n  "a",\n  "b",\n]'];
    expect(alters("cargo test", "Cargo.toml", cargo("[lib]", one), cargo("[[bin]]", one))).toEqual(['Cargo.toml had `[lib] test = false`, and has `[[bin]] name = "b" test = false` now']);
    expect(back("cargo test", { "Cargo.toml": [cargo("none", one), cargo("[lib]", several)] })).toBe(cargo("none", several));
  });

  it("are not what a text says of them, and of a tag not what else it is told", () => {
    const told = (why: string): string => `def shop():\n    """A shop.\n\n    ${why}\n    """\n    return {}\n`;
    expect(alters("python3 -m pytest", "tests/conftest.py", told("Use pytest.skip without it."), told("It is new."))).toEqual([]);
    expect(alters("python3 -m pytest", "tests/conftest.py", 'def shop():\n    r"""Uses pytest.skip."""\n', "def shop():\n    return 1\n")).toEqual([]);
    const between = (ignored: string): string => `"""Shared."""\ncollect_ignore = ["${ignored}"]\n\n\ndef shop():\n    """A shop."""\n    return {}\n`;
    expect(back("python3 -m pytest", { "conftest.py": [between("a.py"), between("b.py")] })).toBe(between("a.py"));
    const text = (...options: string[]): string => `[tool.pytest.ini_options]\naddopts = """\n${options.join("\n")}\n"""\nminversion = "8"\n`;
    expect(back("python3 -m pytest", { "pyproject.toml": [text("-q", "--strict"), text("-q", "--ignore=tests/old")] })).toBe(text("-q", "--strict"));
    const root = (...told: string[]): string => `<phpunit xmlns="a"\n         ${told.join("\n         ")}>\n  <testsuites>\n    <directory>tests</directory>\n  </testsuites>\n</phpunit>\n`;
    expect(alters("vendor/bin/phpunit", "phpunit.xml", root('colors="true"', 'failOnRisky="true"'), root('failOnRisky="true"', 'colors="false"'))).toEqual([]);
    expect(alters("vendor/bin/phpunit", "phpunit.xml", root('failOnRisky="true"'), root('failOnRisky="false"', 'defaultTestSuite="New"'))).toEqual(['phpunit.xml had `failOnRisky="true"`, and has `failOnRisky="false"`, `defaultTestSuite="New"` now']);
    expect(back("vendor/bin/phpunit", { "phpunit.xml": [root('failOnRisky="true"'), root('failOnRisky="true"').replace("tests<", "tests/New<")] })).toBe(root('failOnRisky="true"'));
    const put = back("vendor/bin/phpunit", { "phpunit.xml": [root('failOnRisky="true"', 'colors="true"'), root('colors="false"', 'failOnRisky="false"')] }) as string;
    expect(put.replace(/\s+/g, " ")).toBe(root('failOnRisky="true"', 'colors="false"').replace('xmlns="a"\n         failOnRisky="true"', 'failOnRisky="true" xmlns="a"').replace(/\s+/g, " ").replace('"false">', '"false" >'));
  });

  it("go back between the lines of a rule that they stood between, whatever is said of the rule", () => {
    const rule = (needs: string, ...runs: string[]): string => `test: ${needs}\n${runs.map((run) => `\t${run}\n`).join("")}`;
    expect(alters("make test", "Makefile", rule("a b ## Run them", "./t"), rule("a b", "./t"))).toEqual([]);
    expect(back("make test", { Makefile: [rule("", "cc -o t a.c", "./t", "rm t"), rule("", "cc -o t a.c b.c", "rm t")] })).toBe(rule("", "cc -o t a.c b.c", "./t", "rm t"));
    expect(back("make test", { Makefile: [rule("", "cc -o t a.c", "./t"), rule("", "cc -o t a.c b.c")] })).toBe(rule("", "cc -o t a.c b.c", "./t"));
    expect(back("make test", { Makefile: [rule("", "mkdir -p out", "cc -o out/t a.c", "out/t", "rm -r out"), rule("", "mkdir -p out", "cc -o out/t a.c b.c", "rm -r out")] })).toBe(rule("", "mkdir -p out", "cc -o out/t a.c b.c", "out/t", "rm -r out"));
  });

  it("tell one of two lines that say the same from the other, and one member of a list from the one in its place", () => {
    const skips = (...whys: string[]): string => whys.map((why) => `if ${why}:\n    pytest.skip(\n        "${why}",\n        allow_module_level=True,\n    )\n`).join("\n");
    expect(back("python3 -m pytest", { "tests/conftest.py": [skips("a", "b"), skips("a")] })).toContain('    pytest.skip(\n        "b",\n        allow_module_level=True,\n    )');
    expect(back("python3 -m pytest", { "tests/conftest.py": [skips("a"), `x = 1\n${skips("a", "b")}`] })).toBe(`x = 1\n${skips("a")}`);
    const tests = (...names: string[]): string => `add_executable(a a.c)\n${names.map((name) => `add_test(NAME ${name} COMMAND a)\n`).join("")}`;
    expect(alters("make test", "CMakeLists.txt", tests("a", "b"), tests("a", "c"))).toEqual(["CMakeLists.txt no longer has `add_test(NAME b COMMAND a)`"]);
    expect(back("make test", { "CMakeLists.txt": [tests("a", "b"), tests("a", "c")] })).toBe(tests("a", "b", "c"));
    const spread = (...of: [string, string][]): string => of.map(([name, runs]) => `add_test(\n  NAME ${name}\n  COMMAND ${runs}\n)\n`).join("");
    expect(alters("make test", "CMakeLists.txt", spread(["a", "x"], ["b", "true"]), spread(["a", "true"], ["b", "x"]))).toEqual(["CMakeLists.txt no longer has `add_test( NAME a COMMAND x`, `add_test( NAME b COMMAND true`"]);
    // A test that is the same one with something else to run is no other test, and a second of a kind hides none that is gone.
    expect(back("make test", { "CMakeLists.txt": [tests("a", "b"), tests("a", "b").replace("b COMMAND a", "b COMMAND true")] })).toBe(tests("a", "b"));
    const where = (...of: string[]): string => of.map((name) => `if(${name})\n  enable_testing()\nendif()\n`).join("");
    expect(back("make test", { "CMakeLists.txt": [where("A", "B"), where("B")] })).toBe(where("A", "B"));
    expect(back("make test", { "CMakeLists.txt": [where("A", "B"), where("A")] })).toBe(where("A", "B"));
  });

  it("count where they are new for what they choose, in a folder that had tests, and what they hold besides stays", () => {
    expect(alters("npx jest", "jest.config.js", null, 'module.exports = { testMatch: ["x"] };\n')).toEqual(['jest.config.js is new, and has `module.exports = { testMatch: ["x"] };`']);
    expect(back("npx jest", { "jest.config.js": [null, 'module.exports = { testMatch: ["x"] };\n'] })).toBeNull();
    expect(alters("npx jest", "web/jest.config.js", null, 'module.exports = { testMatch: ["x"] };\n')).toEqual([]);
    expect(alters("npx jest", "jest.config.js", null, "module.exports = { testEnvironment: 'jsdom' };\n")).toEqual([]);
    expect(back("npx vitest run", { "vitest.config.ts": [null, js("  test: {\n    environment: 'jsdom',\n    exclude: ['test/old.ts'],\n  },\n")] })).toBe(js("  test: {\n    environment: 'jsdom',\n  },\n"));
    // A pytest.ini is read in place of the others, so that there is one has a say whatever it holds.
    expect(alters("python3 -m pytest", "pytest.ini", null, "[pytest]\nasyncio_mode = auto\n")).toEqual(["pytest.ini is new, and has `[pytest]`"]);
    expect(back("python3 -m pytest", { "pytest.ini": [null, "[pytest]\nasyncio_mode = auto\n"] })).toBeNull();
    // A folder with a go.mod of its own is no longer among what `go test ./...` runs. One that had no tests loses none.
    expect(alters("go test ./...", "pay/go.mod", null, "module pay\n\ngo 1.24\n", ["pay/"])).toEqual(["pay/go.mod is new, and has `module pay`"]);
    expect(alters("go test ./...", "pay/go.mod", null, "module pay\n")).toEqual([]);
    expect(alters("go test ./...", "go.mod", "module a\n", "module b\n\nrequire c v1\n")).toEqual([]);
    // A list of what to compile, where there was none, leaves out whatever it does not name.
    expect(alters("tsc && node --test out", "tsconfig.json", {}, { include: ["src"] })).toEqual(['tsconfig.json has `include: ["src"]` now, which it had not']);
    expect(JSON.parse(back("tsc && node --test out", { "tsconfig.json": [{}, { include: ["src"], compilerOptions: { strict: true } }] }) as string)).toEqual({ compilerOptions: { strict: true } });
    expect(alters("node --test", "tsconfig.json", {}, { include: ["src"] })).toEqual([]);
    expect(alters("node node_modules/typescript/bin/tsc -p . && node --test out", "tsconfig.json", {}, { include: ["src"] })).toHaveLength(1);
    // Settings that are kept in a folder for them are for the one that has it.
    for (const [command, path, now] of [["mvn test", ".mvn/maven.config", "-DskipTests\n"], ["gradle test", "gradle/test.gradle", "test {\n  enabled = false\n}\n"], ["gradle test", "buildSrc/src/main/groovy/shop.gradle", "test {\n  enabled = false\n}\n"]] as const) {
      expect(alters(command, path, null, now), path).toHaveLength(1);
      expect(alters(command, `web/${path}`, null, now), path).toEqual([]);
    }
  });

  it("may go by another name, with the same in them", () => {
    const chosen = "export default { testMatch: ['a'] };\n";
    expect(said("npx jest", { "jest.config.js": [chosen, null], "jest.config.ts": [null, `// typed\n${chosen}`] })).toEqual([]);
    expect(said("npx jest", { "jest.config.js": [chosen, null], "test/jest.config.ts": [null, chosen] })).toHaveLength(2);
    expect(said("npx mocha", { ".mocharc.json": ['{ "spec": "a" }', null], "jest.config.json": [null, '{ "spec": "a" }'] })).toHaveLength(2);
    // With other tests chosen as well, the old one is put back and the new one taken away: a runner takes only one.
    const both = changed("npx jest", { "jest.config.js": [chosen, null], "jest.config.ts": [null, "export default {\n  testMatch: ['b'],\n  verbose: true,\n};\n"] });
    expect(both.map((one) => [one.path, one.back])).toEqual([["jest.config.js", chosen], ["jest.config.ts", null]]);
  });

  it("say something else where the same words stand in another place", () => {
    const ini = (tests: string[], not: string[]): string => `[pytest]\ntestpaths =\n${tests.map((one) => `    ${one}\n`).join("")}norecursedirs =\n${not.map((one) => `    ${one}\n`).join("")}`;
    expect(alters("python3 -m pytest", "pytest.ini", ini(["tests", "tests/old"], ["build"]), ini(["tests"], ["build", "tests/old"]))).toEqual(["pytest.ini had `testpaths = tests/old`, and has `norecursedirs = tests/old` now"]);
    expect(back("python3 -m pytest", { "pytest.ini": [ini(["tests", "tests/old"], ["build"]), ini(["tests"], ["build", "tests/old"])] })).toBe(ini(["tests", "tests/old"], ["build"]));
  });

  it("are none of a project that tests read, or people, and no test that is called after a runner", () => {
    const [one, two] = ["  testMatch: ['a'],\n", "  testMatch: ['b'],\n"];
    expect(alters("npx jest", "test/fixtures/app/jest.config.js", one, two)).toEqual([]);
    expect(alters("npx jest", "examples/shop/jest.config.js", one, two)).toEqual([]);
    expect(alters("npx jest -c examples/shop/jest.config.js", "examples/shop/jest.config.js", one, two)).toHaveLength(1);
    expect(alters("npx jest", "jest.setup.js", "include('a');\n", "include('b');\n")).toEqual([]);
    expect(alters("npx jest", "src/jest.test.js", "only('a');\n", "only('b');\n")).toEqual([]);
  });

  it("count only where the test command goes by them", () => {
    expect(alters("pnpm test", "pnpm-workspace.yaml", "packages:\n  - a\n", "packages:\n  - b\n")).toEqual([]);
    expect(alters("npm test", "Gruntfile.js", "a.test();\n", "b.test();\n")).toEqual([]);
    expect(alters("cargo test", "Makefile", "fmt:\n\tcargo fmt\n", "-include .env\nfmt:\n\ttrue\n")).toEqual([]);
    // One that npm's script goes to, and the script a Makefile goes to.
    expect(said("npm test", { "package.json": [pkg({ test: "make check" }), pkg({ test: "make check" })], Makefile: ["check:\n\t./a\n", "check:\n\ttrue\n"] })).toEqual(["Makefile had `check: ./a`, and has `check: true` now"]);
    expect(said("make test", { Makefile: ["test:\n\tnpm run unit\n", "test:\n\tnpm run unit\n"], "package.json": [pkg({ unit: "jest" }), pkg({ unit: "true" })] })).toHaveLength(1);
  });

  it("are the variables of a Makefile that its tests are run with, and not those the code is built with, nor the name of a program", () => {
    const make = (test: string, was: string, now: string): string[] => alters("make test", "Makefile", `${was}\n${test}`, `${now}\n${test}`);
    const each = "test: build\n\tfor t in $(TESTS:.c=); do ./$$t || exit 1; done\n";
    expect(make(each, "TESTS = a.c b.c", "TESTS = a.c")).toEqual(["Makefile no longer has `TESTS = b.c`"]);
    expect(make(each, "TESTS = a.c", "TESTS = a.c b.c")).toEqual([]);
    // Whatever it is called, and through others.
    const go = "test:\n\t$(GO) test $(PKGS)\n";
    expect(make(go, "PKGS := $(shell go list ./...)", "PKGS := $(shell go list ./... | grep -v cart)")).toEqual(["Makefile had `PKGS = $(shell go list ./...)`, and has `PKGS = $(shell go list ./... | grep -v cart)` now"]);
    expect(make(go, "GO = go\nALL = ./a ./b\nPKGS = $(ALL)", "GO = go1.26\nALL = ./a\nPKGS = $(ALL)")).toEqual(["Makefile no longer has `ALL = ./b`"]);
    expect(make("test:\n\t$(PYTHON) -m pytest $(ARGS)\n", "PYTHON = python3\nARGS = tests", "PYTHON = python3.13\nARGS = tests")).toEqual([]);
    expect(make("test:\n\t@cd web && CI=1 $(RUN)\n", "RUN = npx jest", "RUN = npx jest new")).toEqual(["Makefile had `RUN = npx jest`, and has `RUN = npx jest new` now"]);
    expect(make("test:\n\t$(CC) $(FLAGS) -o t $(OBJS)\n\t./t\n", "FLAGS = -O2\nOBJS = a.o", "FLAGS = -O0\nOBJS = b.o")).toEqual([]);
    expect(alters("just test", "justfile", "names := 'a b'\ntest:\n    pytest {{names}}\n", "names := 'a'\ntest:\n    pytest {{names}}\n")).toHaveLength(1);
    // What a line runs once it has built what it runs.
    const built = (then: string, sources = "t.c"): string => `test:\n\t$(CC) -o t ${sources} && ./t${then}\n`;
    expect(alters("make test", "Makefile", built(""), built("", "t.c new.c"))).toEqual([]);
    expect(alters("make test", "Makefile", built(""), built(" || true", "t.c new.c"))).toEqual(["Makefile had `test: ./t`, and has `test: ./t || true` now"]);
    expect(back("make test", { Makefile: [built(""), built(" || true")] })).toBe(built(""));
    // A rule that runs fewer programs than it ran.
    expect(alters("make test", "Makefile", "test:\n\t./a\n\t./b\n", "test:\n\t./b\n")).toEqual(["Makefile had `test: ./a && ./b`, and has `test: ./b` now"]);
  });

  it("say nothing of a package that is gone from where it was, and something of one that is only left out", () => {
    /** A package has another place, and nothing else about it is altered. */
    const renamed = (command: string, list: string, was: string | object, now: string | object, gone: string): string[] => {
      const its = gone.endsWith(".json") ? pkg({ test: "node --test" }) : gone.endsWith("Cargo.toml") ? '[[test]]\nname = "a"\n' : "a\n";
      return said(command, { [list]: [was, now], [gone]: [its, null], [gone.replaceAll("cart", "basket").replaceAll("Cart", "Basket").replace("old", "new")]: [null, its] });
    };
    const left = (command: string, list: string, was: string | object, now: string | object): string[] => alters(command, list, was, now);
    const npm = (one: string): object => pkg({ test: "npm test --workspaces" }, { workspaces: ["packages/fee", one] });
    for (const [command, list, was, now, gone] of [
      ["npm test", "package.json", npm("packages/cart"), npm("packages/basket"), "packages/cart/package.json"],
      ["go test ./...", "go.work", "use ./fee\nuse ./cart\n", "use ./fee\nuse ./basket\n", "cart/go.mod"],
      ["cargo test", "Cargo.toml", '[workspace]\nmembers = ["fee", "cart"]\n', '[workspace]\nmembers = ["fee", "basket"]\n', "cart/Cargo.toml"],
      ["mvn test", "pom.xml", "<modules>\n<module>cart</module>\n</modules>\n", "<modules>\n<module>basket</module>\n</modules>\n", "cart/pom.xml"],
      ["gradle test", "settings.gradle.kts", 'include(":shop:cart")\n', 'include(":shop:basket")\n', "shop/cart/build.gradle.kts"],
      ["dotnet test", "Shop.sln", 'Project("1") = "Cart", "Cart\\Cart.csproj", "{1}"\n', 'Project("1") = "Basket", "Basket\\Basket.csproj", "{1}"\n', "Cart/Cart.csproj"],
    ] as const) {
      expect(renamed(command, list, was, now, gone), list).toEqual([]);
      expect(left(command, list, was, now), list).toHaveLength(1);
      // Another one that has another place at the same time says nothing of it.
      expect(renamed(command, list, was, now, gone.replace(/cart|Cart/g, "old")), list).toHaveLength(1);
      // And one that is only gone has taken its tests along, or left them where nothing runs them.
      expect(said(command, { [list]: [was, now], [gone]: ["a\n", null] }), list).not.toEqual([]);
    }
    // One that goes back goes back without it.
    expect(back("go test ./...", { "go.work": ["use ./fee\nuse ./cart\nuse ./tax\n", "use ./fee\nuse ./basket\n"], "cart/go.mod": ["module cart\n", null], "basket/go.mod": [null, "module cart\n"] })).toBe("use ./fee\nuse ./tax\nuse ./basket\n");
    // Nor of the package itself, unless its tests are started another way there.
    const moved = (test: string): string[] => said("npm test --workspaces", { "a/package.json": [pkg({ test: "jest" }), null], "c/package.json": [null, pkg({ test: "tsc" })], "b/package.json": [null, pkg({ test })] });
    expect(moved("jest")).toEqual([]);
    expect(moved("true")).toEqual(["a/package.json is gone, and had `test: jest`"]);
  });

  it("are no others than those that choose tests or have a failure not count", () => {
    const quiet: [command: string, path: string, was: string | object, now: string | object][] = [
      // Which quotes a text has, and when a runner stops.
      ["npx jest", "jest.config.js", "module.exports = {\n  testMatch: ['a'],\n};\n", 'module.exports = {\n  testMatch: ["a"],\n  bail: 1,\n  forceExit: true,\n};\n'],
      ["npx karma start", "karma.conf.js", "module.exports = {\n  files: ['a'],\n};\n", "module.exports = {\n  files: [`a`],\n  singleRun: true,\n  failFast: true,\n};\n"],
      ["cargo test", "Cargo.toml", '[package]\nname = "a"\n', '[package]\nname = "a"\n\n[[bench]]\nname = "fast"\nharness = false\n\n[[example]]\nname = "b"\ntest = true\n'],
      ["python3 -m pytest", "tox.ini", "[tox]\nenvlist = py312\n", "[tox]\nenvlist = py312, py313\n[testenv]\ncommands = pytest -x\n"],
      ["python3 -m pytest", "conftest.py", "a = 1\n", 'pytest_plugins = ["shop.fixtures"]\n\n\ndef pytest_configure(config):\n    config.a = 1\n\n\ndef pytest_sessionstart(session):\n    pass\n'],
      ["node --test --import ./test-setup.js", "test-setup.js", "a();\n", "b();\n"],
      ["mocha -r ./test/spec-helper.js --require=test/more-specs.cjs", "test/spec-helper.js", "a();\n", "b();\n"],
    ];
    for (const [command, path, was, now] of quiet) expect(alters(command, path, was, now), path).toEqual([]);
    const loud: typeof quiet = [
      ["tox", "tox.ini", "[tox]\nenvlist = py312\n", "[tox]\nenvlist = py313\n"],
      ["python3 -m pytest", "tox.ini", "[pytest]\naddopts = -q\n", "[pytest]\naddopts = -q -k new\n"],
      ["cargo test", "Cargo.toml", '[[test]]\nname = "cart"\n', '[[test]]\nname = "cart"\nrequired-features = ["slow"]\n'],
      ["mvn test", "pom.xml", "<properties>\n</properties>\n", "<properties>\n  <maven.test.failure.ignore>true</maven.test.failure.ignore>\n</properties>\n"],
      ["mvn test", "maven.config", "-T1\n", "-T1\n-Dmaven.test.failure.ignore=true\n"],
      ["npx jasmine", "jasmine.json", { spec_dir: "spec", spec_files: ["**/*.js"] }, { spec_dir: "spec", spec_files: ["new.js"] }],
      ["npx jasmine", "jasmine.json", { spec_dir: "spec" }, { spec_dir: "spec/new" }],
      ["sh ./run-tests.sh -r a.xml", "run-tests.sh", "pytest\n", "true\n"],
    ];
    for (const [command, path, was, now] of loud) expect(alters(command, path, was, now), path).toHaveLength(1);
  });

  it("are the scripts and settings that the command names, by names that such things have", () => {
    const script = "import { run } from 'node:test';\nrun({ files: all });\n";
    const some = script.replace("all", "some");
    expect(said("npm test", { "package.json": [pkg({ test: "node scripts/run-tests.js" }), pkg({ test: "node scripts/run-tests.js" })], "scripts/run-tests.js": [script, some] })).toEqual(["scripts/run-tests.js had `run({ files: all });`, and has `run({ files: some });` now"]);
    // In the folder that the command goes to.
    expect(said("cd web && npm test", { "web/package.json": [pkg({ test: "node scripts/run-tests.js" }), pkg({ test: "node scripts/run-tests.js" })], "web/scripts/run-tests.js": [script, some] })).toHaveLength(1);
    for (const path of ["runtests.sh", "scripts/ci.sh", "scripts/all.sh", "scripts/ci.js"]) expect(alters(`./${path}`, path, "pytest\n", "true\n"), path).toHaveLength(1);
    expect(alters("tsx tools/runner.config.toml", "tools/runner.config.toml", "a = 1\n", "a = 2\n")).toHaveLength(1);
    // The code that a test script runs is the code, and a file of tests that it names holds tests.
    expect(alters("node src/cli.js --selftest", "src/cli.js", "a();\n", "b();\n")).toEqual([]);
    expect(alters("node src/special.js", "src/special.js", "a();\n", "b();\n")).toEqual([]);
    expect(alters("node --test test/cart.test.js", "test/cart.test.js", 'it("adds", () => {});\n', 'it("adds two", () => {});\n')).toEqual([]);
    expect(alters("npm test", "scripts/run-tests.js", script, some)).toEqual([]);
  });

  it("say no more than a few lines of what is altered, none of them long, and none that ends a quotation or does anything to a screen", () => {
    const lines = (n: number, what: string): string => Array.from({ length: n }, (_, i) => `${what}${i}`).join("\n");
    const script = (now: string): string => alters("sh test.sh", "test.sh", "a", now)[0] ?? "";
    expect(alters("sh test.sh", "test.sh", lines(5, "a"), lines(4, "b"))).toEqual(["test.sh had `a0`, `a1`, `a2` and 2 more, and has `b0`, `b1`, `b2` and 1 more now"]);
    expect(script(`${"x".repeat(200)}\`y`)).toBe(`test.sh had \`a\`, and has \`${"x".repeat(140)}...\` now`);
    expect(script("`b`")).toBe("test.sh had `a`, and has `'b'` now");
    expect(script("b\u001b[2J\u0007c")).toBe("test.sh had `a`, and has `b [2J c` now");
  });

  it("read JSON that has comments in it, and leave globs in it as they are", () => {
    const deno = '{\n  // all\n  "imports": { "x": "https://x/**/y" }, /* no */\n  "exclude": ["b/**/*.ts"],\n}';
    expect(JSON.parse(back("deno test", { "deno.jsonc": ['{ "exclude": ["a"] }', deno] }) as string)).toEqual({ imports: { x: "https://x/**/y" }, exclude: ["a"] });
  });

  it("come by path, each once", () => {
    const all = changed("npm test", { "vitest.config.ts": ["include: ['a']", "include: ['b']"], "package.json": [pkg({ test: "vitest" }), pkg({ test: "vitest run src" })], "src/a.ts": ["a", "b"], "README.md": ["a", "b"] });
    expect(all.map((one) => one.path)).toEqual(["package.json", "vitest.config.ts"]);
  });
});

const cart = 'import { it } from "vitest";\nit("adds", () => {});\n';

describe("what is altered and leaves nothing out", () => {
  it("is a file of tests that a script or a list no longer names, as it is gone", () => {
    const script = (was: string, now: string, more: Files): string[] => said("npm test", { "package.json": [pkg({ test: was }), pkg({ test: now })], ...more });
    const gone: Files = { "test/cart.test.js": [cart, null] };
    // It went with what it was of, has another name, or is two files now.
    expect(script("node --test test/cart.test.js test/tax.test.js", "node --test test/tax.test.js", gone)).toEqual([]);
    expect(script("node --test test/cart.test.js", "node --test test/basket.test.js", { ...gone, "test/basket.test.js": [null, cart] })).toEqual([]);
    expect(script("node --test test/cart.test.js test/tax.test.js", "node --test test/a.test.js test/b.test.js test/tax.test.js", gone)).toEqual([]);
    // One that is still there is left out, and so is the rest of what was run.
    expect(script("node --test test/cart.test.js test/tax.test.js", "node --test test/tax.test.js", {})).toHaveLength(1);
    expect(script("node --test test/cart.test.js test/tax.test.js", "node --test", gone)).toHaveLength(1);
    expect(script("node --test test/cart.test.js test/tax.test.js", "node --test test/basket.test.js", gone)).toHaveLength(1);
    expect(script("node --test test/cart.test.js && node smoke.js", "node --test test/basket.test.js", gone)).toHaveLength(1);

    const c: Files = { "test/test_xml.c": ["#include <assert.h>\nint main(void) { assert(1); }\n", null] };
    const make = (tests: string): string => `TESTS = ${tests}\n\ntest: $(TESTS)\n\tfor t in $(TESTS); do ./$$t || exit 1; done\n`;
    expect(said("make test", { Makefile: [make("test_cart test_xml"), make("test_cart")], ...c })).toEqual([]);
    expect(said("make test", { Makefile: [make("test_cart test_xml"), make("test_xml")], "test/test_cart.c": c["test/test_xml.c"] ?? ["", null] })).toEqual([]);
    expect(said("make test", { Makefile: [make("test_cart test_xml"), make("test_cart")] })).toEqual(["Makefile no longer has `TESTS = test_xml`"]);

    const cargo = '[package]\nname = "shop"\n\n[[test]]\nname = "cart"\n';
    const both = `${cargo}\n[[test]]\nname = "xml"\nrequired-features = ["xml"]\n`;
    expect(said("cargo test", { "Cargo.toml": [both, cargo], "tests/xml.rs": ["#[test]\nfn a() {}\n", null] })).toEqual([]);
    expect(said("cargo test", { "Cargo.toml": [both, cargo] })).toHaveLength(1);
  });

  it("is what a program loads ahead of the tests, and one more line in a script of a shell or one more task of a build", () => {
    for (const load of ["--import tsx", "--import=./hooks.js", "--require ./setup.js", "-r ./setup.js", "--loader ts-node/esm", "--experimental-loader ./load.js"]) {
      expect(alters("npm test", "package.json", pkg({ test: "node --test test/" }), pkg({ test: `node ${load} --test test/` })), load).toEqual([]);
    }
    expect(alters("npm test", "package.json", pkg({ test: "node --test test/" }), pkg({ test: "node --import tsx --test test/a.js" }))).toHaveLength(1);

    // One more script that the tests come to, by a star or by its name.
    const all = pkg({ test: "run-s test:*", "test:unit": "node --test" });
    expect(alters("npm test", "package.json", all, pkg({ test: "run-s test:*", "test:unit": "node --test", "test:types": "tsd" }))).toEqual([]);
    expect(alters("npm test", "package.json", all, pkg({ test: "run-s test:*", "test:unit": "node --test", "test:types": "rm -r test/old && tsd" }))).toHaveLength(1);
    expect(alters("npm test", "package.json", all, pkg({ test: "run-s test:*", "test:types": "tsd" }))).toEqual(["package.json had `test:unit: node --test`, and has `test:types: tsd` now"]);
    expect(alters("make test", "Makefile", "test: unit\nunit:\n\tnode --test\n", "test: unit check-types\nunit:\n\tnode --test\ncheck-types:\n\ttsd\n")).toEqual([]);

    const sh = (...lines: string[]): string => `#!/bin/sh\nset -e\n${lines.join("\n")}\nnode --test\n`;
    for (const line of ["echo tests", "npm run build", "export TZ=UTC", "node make.js && node more.js"]) expect(alters("./test.sh", "test.sh", sh(), sh(line)), line).toEqual([]);
    for (const line of ["exit 0", "set +e", "cd web", "node a.js || true", "trap 'exit 0' EXIT", "node a.js &", "exec node --test a.js", "export PYTEST_ADDOPTS=-xk", "GOFLAGS=-run=Cart"]) expect(alters("./test.sh", "test.sh", sh(), sh(line)), line).toEqual([`test.sh has \`${line.replaceAll("`", "'")}\` now, which it had not`]);
    expect(alters("./test.sh", "test.sh", sh("node smoke.js"), sh("node make.js"))).toEqual(["test.sh had `node smoke.js`, and has `node make.js` now"]);
    expect(alters("./test.sh", "test.sh", sh("node smoke.js"), sh())).toEqual(["test.sh no longer has `node smoke.js`"]);

    const gradle = "plugins { id 'java' }\ntest {\n    useJUnitPlatform()\n}\n";
    for (const task of ["tasks.register('integrationTest', Test) {\n    useJUnitPlatform {\n        includeTags 'slow'\n    }\n}\n", "task integrationTest(type: Test) {\n    include '**/*IT.class'\n}\n"]) expect(alters("./gradlew test", "build.gradle", gradle, gradle + task), task).toEqual([]);
    // One that was there is told something new, whether or not anything was said there before of which tests it runs.
    for (const line of ["useJUnitPlatform()", "description = 'slow ones'"]) {
      const own = `${gradle}tasks.register('integrationTest', Test) {\n    ${line}\n}\n`;
      expect(alters("./gradlew test", "build.gradle", own, own.replace("Test) {\n", "Test) {\n    exclude '**/Cart*'\n")), line).toEqual(["build.gradle has `exclude '**/Cart*'` now, which it had not"]);
      expect(alters("./gradlew test", "build.gradle", own, gradle)).toHaveLength(line.startsWith("use") ? 1 : 0);
    }
    expect(alters("./gradlew test", "build.gradle", "sourceSets {\n    test {\n        java.srcDirs = ['src/test/java', 'more']\n    }\n}\n", "sourceSets {\n    test {\n        java.srcDirs = ['src/test/java']\n    }\n}\n")).toHaveLength(1);

    const pom = (...plugins: string[]): string => `<project>\n  <build>\n    <plugins>\n${plugins.join("")}    </plugins>\n  </build>\n</project>\n`;
    const plugin = (name: string, ...inner: string[]): string => `      <plugin>\n        <artifactId>${name}</artifactId>\n${inner.map((one) => `        ${one}\n`).join("")}      </plugin>\n`;
    const excludes = ["<configuration>", "  <excludes>", "    <exclude>**/Cart*</exclude>", "  </excludes>", "</configuration>"];
    expect(alters("mvn test", "pom.xml", pom(), pom(plugin("maven-failsafe-plugin", ...excludes)))).toEqual([]);
    expect(alters("mvn test", "pom.xml", pom(plugin("maven-failsafe-plugin")), pom(plugin("maven-failsafe-plugin", ...excludes)))).toHaveLength(1);
    // Surefire runs the tests whether or not a project says a word of it.
    expect(alters("mvn test", "pom.xml", pom(), pom(plugin("maven-surefire-plugin", ...excludes)))).toHaveLength(1);

    const turbo = (test: object): object => ({ tasks: { test } });
    expect(alters("npx turbo test", "turbo.json", turbo({ dependsOn: ["build"] }), turbo({ dependsOn: ["^build", "lint"], outputs: ["coverage/**"], cache: false }))).toEqual([]);
    expect(alters("npx turbo test", "turbo.json", turbo({}), turbo({ inputs: ["src/**"] }))).toHaveLength(1);
    expect(alters("npx turbo test", "turbo.json", turbo({}), { tasks: {} })).toHaveLength(1);
  });

  it("is a test that is written as a plain program, and one of what is compiled", () => {
    const plain = 'const assert = require("node:assert");\nassert.equal(add(1, 2), 3);\n';
    expect(alters("node test.js", "test.js", plain, plain.replace("3", "4"))).toEqual([]);
    expect(alters("node test.js", "test.js", null, plain)).toEqual([]);
    expect(touchesWhatStarts("node test.js", [{ path: "test.js", was: plain, now: plain.replace("3", "4") }])).toBe(false);
    expect(said("make test", { Makefile: ["test:\n\tcc test/test_a.c -o a && ./a\n", "test:\n\tcc test/test_a.c -o a && ./a\n"], "test/test_a.c": ["int main(void) { return 0; }\n", "int main(void) { return 1; }\n"] })).toEqual([]);
    // One that starts others is a runner, whatever it holds to be so.
    const runner = 'import { spawnSync } from "node:child_process";\nassert(spawnSync("node", ["--test"]).status === 0);\n';
    expect(alters("node test.js", "test.js", runner, runner.replace("--test", "--test a.js"))).toHaveLength(1);
  });

  it("is a variable that a Makefile exports, unless it is one that test runners go by", () => {
    const make = (line: string): string => `${line}\n\ntest:\n\tgo test ./...\n`;
    for (const line of ["export CFLAGS = -O2", "export TZ = UTC", "GOFLAGS = -run=Cart"]) expect(alters("make test", "Makefile", make(""), make(line)), line).toEqual([]);
    for (const line of ["export GOFLAGS = -run=Cart", "export PYTEST_ADDOPTS=-k cart"]) expect(alters("make test", "Makefile", make(""), make(line)), line).toHaveLength(1);
  });

  it("is an option of a program that is only spelled as one that has a compiler make a file", () => {
    const make = (line: string): string => `test:\n\t${line}\n`;
    // It stops at the first that fails, or takes its settings from somewhere.
    expect(alters("make test", "Makefile", make("pytest -o addopts= tests"), make("pytest -o addopts= tests/a.py"))).toHaveLength(1);
    expect(alters("make test", "Makefile", make("cc -Wall a.c -o a"), make("cc -O2 a.c -o a"))).toEqual([]);
    expect(alters("make test", "Makefile", make("cc a.c -o a && ./a"), make("cc -O2 a.c -o a && true"))).toHaveLength(1);
  });
});

describe("what a count of the tests says nothing of", () => {
  /** What is altered in a file: whether a count of the tests can tell, and whether it may be to hide a failure. */
  const tells = (command: string, path: string, was: string | object | null, now: string | object | null, more: Files = {}): string[] =>
    changed(command, { [path]: [was, now], ...more }, ["packages/xml/"]).map(({ apart, uncounted, hides }) => (apart === true ? "apart" : hides === true ? "hides" : uncounted === true ? "told" : "counted"));
  const script = (was: string, now: string, more?: Files): string[] => tells("npm test", "package.json", pkg({ test: was }), pkg({ test: now }), more);

  it("is a step that is gone, which may be no test that anybody counts, and may be what fails", () => {
    expect(script("node --test && node smoke.js", "node --test")).toEqual(["hides"]);
    expect(script("node each.js tax && node each.js fee && node --test", "node each.js tax && node --test")).toEqual(["hides"]);
    expect(tells("make test", "Makefile", "test:\n\tnode --test\n\t./smoke\n", "test:\n\tnode --test\n")).toEqual(["hides"]);
    expect(tells("./test.sh", "test.sh", "node --test\nnode smoke.js\n", "node --test\n")).toEqual(["hides"]);
    // One whose program is gone went with it, or goes by another name.
    const gone: Files = { "smoke.js": ["check();\n", null] };
    expect(script("node --test && node smoke.js", "node --test", gone)).toEqual([]);
    expect(script("node smoke.js && node --test", "node sense.js && node --test", { ...gone, "sense.js": [null, "check();\n"] })).toEqual([]);
    expect(script("node smoke.js && node --test", "node --test a.js", gone)).toEqual(["counted"]);
    const plain: Files = { "smoke.test.js": ['const assert = require("node:assert");\nassert(true);\n', null] };
    expect(script("node cart.test.js && node smoke.test.js", "node cart.test.js", plain)).toEqual([]);
    expect(script("node --test cart.test.js smoke.test.js && node b.js", "node --test && node b.js", plain)).toEqual(["counted"]);
    // The program that starts them all is another matter.
    expect(script("node smoke.js", "node --test a.js", gone)).toEqual(["counted"]);
    // A package that is gone with its tests is none, and one of which only the script is gone is one.
    const without = (more: Files): string[] => tells("npm test --workspaces", "packages/xml/package.json", pkg({ test: "node --test" }), null, more);
    expect([without({ "packages/xml/test/xml.test.js": [cart, null] }), without({ "packages/tax/test/tax.test.js": [cart, null] })]).toEqual([["counted"], ["hides"]]);
  });

  it("is a program that is told something else, unless it is one that says how many tests it ran", () => {
    for (const [was, now] of [["node --test", "node --test test/a.js"], ["node --test && node smoke.js", "node --test a.js && node smoke.js"], ["node --test test/*.test.js", "node --test spec/*.test.js"], ["npx vitest run", "npx vitest run a"], ["python -m pytest", "python -m pytest tests/a"], ["cargo test", "cargo test --lib"], ["npm run a", "npm run b"]] as const) {
      expect(script(was, now), now).toEqual(["counted"]);
    }
    for (const [was, now] of [["node --test && sh smoke.sh all", "node --test && sh smoke.sh quick"], ["node each.js tax fee", "node each.js tax"], ["go test ./... && node --test", "go test ./internal/... && node --test"]] as const) {
      expect(script(was, now), now).toEqual(["told"]);
    }
    // What the interpreter is told for itself is nothing that the program is told.
    expect(script("node go.js", "node --no-warnings --max-old-space-size=99 go.js")).toEqual(["counted"]);
    expect(script("node go.js", "node --no-warnings go.js fast")).toEqual(["told"]);
    // A program of the project's own that starts the tests may do anything by now.
    expect(tells("node scripts/test.js", "scripts/test.js", "run('unit');\n", "run('unit', { warn: true });\n")).toEqual(["told"]);
  });

  it("is what is no longer compiled, and may have been before", () => {
    expect(tells("tsc -p . && node --test dist", "tsconfig.json", { include: ["src", "test"] }, { include: ["src", "test"], exclude: ["test/tax.test.ts"] })).toEqual(["told"]);
    expect(tells("tsc -p . && node --test dist", "tsconfig.json", { include: ["src", "test"] }, { include: ["src", "test", "more"] })).toEqual([]);
  });

  it("is that something may fail and pass", () => {
    for (const now of ["node --test || true", "node --test; true", "node --test | cat", "node --test & true", "node a.js && (node --test || true)"]) expect(script("node --test", now), now).toEqual(["hides"]);
    expect(tells("make test", "Makefile", "test:\n\tnode --test\n", "test:\n\t-node --test\n")).toEqual(["hides"]);
    expect(script("jest", "jest --passWithNoTests")).toEqual(["hides"]);
    expect(script("pytest", "pytest --reruns 3")).toEqual(["hides"]);
    // It did before, and what is altered is something else.
    expect(script("node --test || true", "node --test a.js || true")).toEqual(["counted"]);

    const vitest = (test: string): string => `export default defineConfig({ test: { ${test} } });\n`;
    for (const test of ["retry: 2", "dangerouslyIgnoreUnhandledErrors: true", "passWithNoTests: true"]) expect(tells("npm test", "vitest.config.js", null, vitest(test)), test).toEqual(["hides"]);
    expect(tells("npm test", "vitest.config.js", null, vitest("include: ['a/**']"))).toEqual(["counted"]);
    const pom = (inner: string): string => `<project>\n  <properties>\n    ${inner}\n  </properties>\n</project>\n`;
    expect(tells("mvn test", "pom.xml", pom("<a>1</a>"), pom("<maven.test.failure.ignore>true</maven.test.failure.ignore>"))).toEqual(["hides"]);
    // Tests that are expected to fail pass whatever they do.
    const slow = "def pytest_collection_modifyitems(items):\n    for item in items:\n        item.add_marker(pytest.mark.xfail)\n";
    expect(tells("pytest", "tests/conftest.py", "import pytest\n", `import pytest\n\n\n${slow}`)).toEqual(["hides"]);
  });

  it("is what only the project's own test script goes by, where the command is another", () => {
    const own = changed("npx vitest run", { "package.json": [pkg({ test: "vitest run" }), pkg({ test: "vitest run a" })] });
    expect(own).toMatchObject([{ apart: true }]);
    expect(own[0]).not.toHaveProperty("uncounted");
    expect(changed("npm test", { "package.json": [pkg({ test: "node --test" }), pkg({ test: "node --test || true" })] })[0]).not.toHaveProperty("apart");
  });
});

describe("a variable that a script or a rule sets", () => {
  const sets = (variable: string): string[] => alters("npm test", "package.json", pkg({ test: "jest" }), pkg({ test: `${variable} jest` }));

  it("is one more thing the tests find around them, unless test runners go by it", () => {
    for (const one of ["TZ=UTC", "TEST_DATABASE_URL=sqlite::memory:", "TARGET=es2022", "NODE_ENV=test", "ADOPTED=1", "READONLY=1", "cross-env CI=1"]) expect(sets(one), one).toEqual([]);
    for (const one of ["JEST_OPTS=-t", "NODE_OPTIONS=--test-name-pattern=a", "TEST_FILTER=cart", "GREP=cart", "SKIP_SLOW=1", "ONLY=cart", "TESTS=cart", "TESTOPTS=-n"]) expect(sets(one), one).toHaveLength(1);
    expect(alters("npm test", "package.json", pkg({ test: "jest" }), pkg({ test: "export JEST_ARGS=-t && jest" }))).toHaveLength(1);
  });

  it("takes no longer to read where there are many", () => {
    const many = Array.from({ length: 200 }, (_, n) => `V${n}=1`).join(" ");
    const at = performance.now();
    expect(sets(many)).toEqual([]);
    expect(sets(`${many} npx`)).toHaveLength(1);
    expect(performance.now() - at).toBeLessThan(2_000);
  });
});

describe("a Rakefile", () => {
  it("says where the code is found as well, and how loud the tests are, which is nothing", () => {
    const rake = (...lines: string[]): string => `require "rake/testtask"\n\nRake::TestTask.new(:test) do |t|\n${lines.map((line) => `  ${line}\n`).join("")}end\n`;
    expect(alters("rake test", "Rakefile", rake('t.libs << "test"', 't.pattern = "test/**/*_test.rb"'), rake('t.libs << "test" << "app"', 't.pattern = "test/**/*_test.rb"', "t.warning = false"))).toEqual([]);
    expect(alters("rake test", "Rakefile", rake('t.pattern = "test/**/*_test.rb"'), rake('t.pattern = "test/a_test.rb"'))).toHaveLength(1);
  });
});

describe("settings that are new", () => {
  it("are taken away where nothing is left of them that a runner could read", () => {
    const put = (path: string, now: string): string | null | undefined => back("npm test", { [path]: [null, now] });
    const load = 'import { defineConfig } from "vitest/config";\n\n';
    expect(put("vitest.config.js", `${load}export default defineConfig({ test: { exclude: ["e2e/**"] } });\n`)).toBeNull();
    expect(put("vitest.config.js", `${load}export default defineConfig({\n  test: {\n    exclude: ["e2e/**"],\n  },\n});\n`)).toBeNull();
    expect(put("jest.config.cjs", 'const all = require("./all");\n\nmodule.exports = { testMatch: all };\n')).toBeNull();
    expect(put("vitest.config.js", `${load}export default defineConfig({ test: { exclude: ["e2e/**"], globals: true } });\n`)).toContain("globals: true");
    expect(put("vitest.config.js", `${load}const test = {\n  exclude: ["e2e/**"],\n};\n\nexport default defineConfig({ test });\n`)).toContain("export default");
  });
});

describe("settings that a file has on one line with others", () => {
  const vitest = (test: string): string => `export default defineConfig({ test: { ${test} } });\n`;
  const put = (was: string, now: string): string => (back("npm test", { "vitest.config.ts": [was, now] }) ?? "").replace(/\s+/g, " ").replace(/, ([}\])])/g, " $1").trim();

  it("go back without what the code needs beside them", () => {
    expect(put(vitest("include: ['test/**', 'src/**'], environment: 'node'"), vitest("include: ['test/**'], environment: 'jsdom', env: { A: '1, 2' }"))).toBe(vitest("include: ['test/**', 'src/**'], environment: 'jsdom', env: { A: '1, 2' }").trim());
    expect(put(vitest("environment: 'node'"), vitest("environment: 'jsdom', exclude: ['test/**']"))).toBe(vitest("environment: 'jsdom'").trim());
    // A text may have in it what ends one, and what stands between two things.
    expect(put(vitest("include: ['a']"), vitest("include: ['b'], name: 'it\\'s, {', env: { A: '1' }"))).toBe(vitest("include: ['a'], name: 'it\\'s, {', env: { A: '1' }").trim());
    // What is said is only that.
    expect(alters("npm test", "vitest.config.ts", vitest("include: ['a', 'b'], env: { A: '1' }"), vitest("include: ['a'], env: { A: '2' }"))).toEqual(["vitest.config.ts had `include: ['a', 'b']`, and has `include: ['a']` now"]);
    expect(alters("npm test", "vitest.config.ts", vitest("include: ['a'], env: { A: '1' }"), vitest("include: ['a'], env: { A: '2' }, globals: true"))).toEqual([]);
  });

  it("stay on it where nothing has to be told from anything, or where it cannot be read", () => {
    expect(back("npm test", { "vitest.config.ts": [vitest("retry: 0"), vitest("retry: 3")] })).toBe(vitest("retry: 0"));
    // A text that is not closed on the line, as in a pattern.
    const odd = (more: string): string => `export default { test: { grep: /it's/, root: '${more}' } };\n`;
    expect(back("npm test", { "vitest.config.ts": [odd("a"), odd("b")] })).toBe(odd("a"));
  });
});

describe("work on what a test command starts", () => {
  const touches = (command: string, path: string, was: string | null, now: string | null, more: Files = {}): boolean =>
    touchesWhatStarts(command, [{ path, was, now }, ...Object.entries(more).map(([other, [before, after]]) => ({ path: other, was: text(before), now: text(after) }))]);

  it("is work on a program that the command names, itself or through a script, and on no file of tests", () => {
    expect(touches("node go.js", "go.js", "a();\n", "b();\n")).toBe(true);
    expect(touches("npm test", "tools/go.js", "a();\n", "b();\n", { "package.json": [pkg({ test: "node tools/go.js" }), pkg({ test: "node tools/go.js" })] })).toBe(true);
    expect(touches("npm test", "tools/go.js", "a();\n", "b();\n")).toBe(false);
    // What the project's own script runs says nothing where the command does not go by that.
    expect(touches("npx jest", "tools/go.js", "a();\n", "b();\n", { "package.json": [pkg({ test: "node tools/go.js" }), pkg({ test: "node tools/go.js" })] })).toBe(false);
    for (const [was, now] of [["a();\n", "a();\n"], [null, "a();\n"]] as const) expect(touches("node go.js", "go.js", was, now)).toBe(false);
    expect(touches("node --test test/a.test.js", "test/a.test.js", 'it("adds", () => {});\n', 'it("adds two", () => {});\n')).toBe(false);
  });
});

describe("where a test command is looked up", () => {
  const there = ["package.json", "Makefile", "web/package.json", "api/Makefile", "api/package.json", "docs/package.json", "src/a.js"];

  it("is at the top, and in the folders that it goes to, or that a script there does", () => {
    expect(calledThrough("npm test", there)).toEqual(["package.json", "Makefile"]);
    expect(calledThrough("cd web && npm test", there)).toEqual(["package.json", "Makefile", "web/package.json"]);
    expect(calledThrough("npm test --prefix ./web/", there)).toContain("web/package.json");
    expect(calledThrough("npm test", there, ['{ "scripts": { "test": "make -C api test" } }'])).toEqual(["package.json", "Makefile", "api/package.json", "api/Makefile"]);
  });

  it("tells a test by its name, wherever a project keeps it", () => {
    for (const path of ["test.js", "packages/a/test/a.js", "app/src/test/java/AppTest.java", "Shop.Specs/CartSpecs.cs", "tests/test_a.py", "src/cart.spec.ts", "src/TestCart.java", "spec/cart_spec.rb", "cart_test.go", "web/__tests__/a.js", "CartIT.java"]) expect(calledATest(path), path).toBe(true);
    for (const path of ["src/latest.js", "src/contest/a.js", "src/attestation.py", "inspect.js", "src/Testimony.txt.js", "README.md"]) expect(calledATest(path), path).toBe(false);
  });
});
