import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, readlink, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  NEEDS_ISOLATION,
  ScriptedProvider,
  answerTask,
  checkKey,
  detectSandbox,
  fetchSource,
  loadBenchmark,
  pickTasks,
  prepareTask,
  runBenchmark,
  keysReport,
  shareOf,
  summarizeKeys,
  type LoadedTask,
} from "../src/index.js";

const SLUG_BEFORE = `export const slug = (text) => text.trim().replace(/\\s+/g, "-");\n`;
const SLUG_AFTER = `export const slug = (text) => text.trim().toLowerCase().replace(/\\s+/g, "-");\n`;
const TESTS_BEFORE = `import assert from "node:assert/strict";
import { test } from "node:test";
import { slug } from "../src/slug.js";

test("spaces become dashes", () => assert.equal(slug("a b  c"), "a-b-c"));
`;
const TESTS_AFTER = `${TESTS_BEFORE}
test("a slug is lower case", () => assert.equal(slug("Hello World"), "hello-world"));
`;
// A fixture that is not text: scoring has to put it back as it was, or the test that reads it fails.
const FIXTURE = Buffer.from([0, 1, 2, 255]);
const FIXTURE_TEST = `import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("the fixture is intact", () => assert.deepEqual([...readFileSync(new URL("./fixture.bin", import.meta.url))], [0, 1, 2, 255]));
`;

async function put(file: string, content: string | Buffer): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
}

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();

/**
 * A repository of our own, standing in for a public one: a small project, then a real change to it that fixes
 * a bug, removes a file it no longer needs, and adds a test that shows the bug. `change` says what that second
 * commit does instead, for the changes a task cannot be taken from.
 */
async function upstream(change: "fix" | "no-test" | "drops-a-test" = "fix") {
  const repo = await mkdtemp(path.join(tmpdir(), "ensemble-upstream-"));
  git(repo, "init", "-q");
  await put(path.join(repo, "package.json"), '{ "name": "tiny", "type": "module" }\n');
  await put(path.join(repo, "src/slug.js"), SLUG_BEFORE);
  await put(path.join(repo, "src/old.js"), "export const unused = 1;\n");
  await put(path.join(repo, "test/slug.test.js"), TESTS_BEFORE);
  await put(path.join(repo, "test/fixture.bin"), FIXTURE);
  await put(path.join(repo, "test/fixture.test.js"), FIXTURE_TEST);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "Start");
  const base = git(repo, "rev-parse", "HEAD");

  await put(path.join(repo, "src/slug.js"), SLUG_AFTER);
  if (change === "fix") {
    await put(path.join(repo, "test/slug.test.js"), TESTS_AFTER);
    await put(path.join(repo, "CHANGELOG.md"), "Slugs are lower case.\n");
    git(repo, "rm", "-q", "src/old.js");
  }
  if (change === "drops-a-test") git(repo, "rm", "-q", "test/fixture.test.js");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "Lower-case slugs");
  return { repo, base, fix: git(repo, "rev-parse", "HEAD") };
}

/** A benchmark with one task taken from that repository, as a task from a public one is written. */
async function taken(from: { base: string; fix: string }, extra: object = {}): Promise<{ root: string; task: LoadedTask }> {
  const root = await mkdtemp(path.join(tmpdir(), "ensemble-real-bench-"));
  await put(
    path.join(root, "bench/tiny-slug/task.json"),
    JSON.stringify({
      id: "tiny-slug",
      kind: "bugfix",
      title: "Slugs keep capital letters",
      body: "slug should give the same slug whatever the case of the text.",
      source: { repo: "someone/tiny", base: from.base, fix: from.fix, link: "https://github.com/someone/tiny/pull/1", license: "MIT" },
      testCommand: "node --test",
      testDir: "test/",
      checks: [
        { name: "The project's original tests still pass", command: "node --test --test-skip-pattern 'lower case'" },
        { name: "A slug is lower case", command: "node --test --test-name-pattern 'lower case'" },
      ],
      ...extra,
    }),
  );
  const [task] = await loadBenchmark(path.join(root, "bench"), root);
  if (task === undefined) throw new Error("the task did not load");
  return { root, task };
}

const files = async (dir: string, prefix = ""): Promise<string[]> => {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...(await files(path.join(dir, entry.name), relative)));
    else out.push(relative);
  }
  return out.sort();
};
const gone = (target: string) => stat(target).then(() => false, () => true);
const isolated = (await detectSandbox()).status.kind !== "none";

describe("a task taken from a public repository", () => {
  it("is fetched as the project at the start, the tests the change came with, and the rest of the change", async () => {
    const from = await upstream();
    const { root, task } = await taken(from);
    expect(task.base).toBe(path.join(root, "external", "tasks", "tiny-slug", "base"));

    const { fetched, already } = await fetchSource(task, () => `file://${from.repo}`);
    expect(already).toBe(false);
    expect(fetched).toEqual({ repo: "someone/tiny", base: from.base, fix: from.fix, tests: ["test/slug.test.js"], changed: ["CHANGELOG.md", "src/slug.js"], removed: ["src/old.js"] });

    expect(await files(task.base)).toEqual(["package.json", "src/old.js", "src/slug.js", "test/fixture.bin", "test/fixture.test.js", "test/slug.test.js"]);
    expect(await readFile(path.join(task.base, "src/slug.js"), "utf8")).toBe(SLUG_BEFORE);
    expect(await readFile(path.join(task.base, "test/fixture.bin"))).toEqual(FIXTURE);
    expect(await files(task.hidden)).toEqual(["test/slug.test.js"]);
    expect(await readFile(path.join(task.hidden, "test/slug.test.js"), "utf8")).toBe(TESTS_AFTER);
    expect(await files(task.solution)).toEqual(["CHANGELOG.md", "src/slug.js"]);
    // Nothing of git is kept beside the copy, and nothing of it is in the copy the team is given.
    expect(await files(path.join(root, "external", "tasks", "tiny-slug"))).not.toContain("git/HEAD");
    expect(await gone(path.join(task.base, ".git"))).toBe(true);

    // The same commits are not fetched twice.
    expect((await fetchSource(task, () => "file:///nowhere")).already).toBe(true);
  });

  it("is copied with its links as they are written, pointing beside them and not back where they came from", async () => {
    const from = await upstream();
    const { task } = await taken(from);
    await fetchSource(task, () => `file://${from.repo}`);
    await symlink("../src/slug.js", path.join(task.base, "test", "slug-link.js"));
    const workspace = await prepareTask(task, await mkdtemp(path.join(tmpdir(), "ensemble-links-")));
    expect(await readlink(path.join(workspace.root, "test", "slug-link.js"))).toBe("../src/slug.js");
    expect(await readFile(path.join(workspace.root, "test", "slug-link.js"), "utf8")).toBe(SLUG_BEFORE);
  });

  it("puts the real change in place as the known answer, removing what it removed", async () => {
    const from = await upstream();
    const { task } = await taken(from);
    await fetchSource(task, () => `file://${from.repo}`);
    const workspace = await prepareTask(task, await mkdtemp(path.join(tmpdir(), "ensemble-answer-")));
    await answerTask(task, workspace);
    expect(await workspace.read("src/slug.js")).toBe(SLUG_AFTER);
    expect(await workspace.read("src/old.js")).toBeNull();
    // The tests are the project's own until scoring puts the hidden ones in.
    expect(await workspace.read("test/slug.test.js")).toBe(TESTS_BEFORE);
  });

  it.runIf(isolated)("has an answer key that holds: the change's test fails at the start and passes with the change", async () => {
    const from = await upstream();
    const { task } = await taken(from);
    await fetchSource(task, () => `file://${from.repo}`);
    const key = await checkKey(task);
    expect(key.problems).toEqual([]);
    expect(key).toMatchObject({ id: "tiny-slug", repo: "someone/tiny", status: "checked", holds: true });
    expect(key.start.map((check) => check.passed)).toEqual([true, false]);
    expect(key.answered.map((check) => check.passed)).toEqual([true, true]);
  }, 60_000);

  it.runIf(isolated)("says what is wrong with a key that does not hold", async () => {
    const from = await upstream();
    // A check that runs every test, the new one too, fails before any change; one that names no test passes there.
    const { task } = await taken(from, {
      checks: [
        { name: "The project's original tests still pass", command: "node --test" },
        { name: "A slug is lower case", command: "node --test --test-name-pattern 'no such test'" },
      ],
    });
    await fetchSource(task, () => `file://${from.repo}`);
    const key = await checkKey(task);
    expect(key.holds).toBe(false);
    expect(key.problems).toEqual([
      `"The project's original tests still pass" fails before any change, so no answer could pass it`,
      `"A slug is lower case" passes before any change, so it cannot tell an answer from none`,
    ]);
    expect(summarizeKeys(keysReport("", [key]))).toContain("WRONG  tiny-slug (someone/tiny): 2 checks");
  }, 60_000);

  it("is never run where its commands cannot be isolated", async () => {
    const from = await upstream();
    const { task } = await taken(from);
    await fetchSource(task, () => `file://${from.repo}`);
    const open = await detectSandbox({ mode: "off" });

    const key = await checkKey(task, open);
    expect(key).toMatchObject({ status: "skipped", reason: NEEDS_ISOLATION, holds: false });

    const report = await runBenchmark({ tasks: [task], provider: new ScriptedProvider({}), sandbox: open });
    expect(report.tasks[0]).toMatchObject({ status: "skipped", reason: NEEDS_ISOLATION, source: { repo: "someone/tiny", link: "https://github.com/someone/tiny/pull/1" }, modelCalls: 0 });
  });

  it("is not run before it has been fetched", async () => {
    const from = await upstream();
    const { task } = await taken(from);
    const report = await runBenchmark({ tasks: [task], provider: new ScriptedProvider({}) });
    expect(report.tasks[0]?.reason).toBe("the project it starts from has not been fetched from someone/tiny (see ensemble fetch-tasks)");
    expect((await checkKey(task)).status).toBe("skipped");
  });

  it("cannot be taken from a change with no test, or one that removes a test", async () => {
    for (const [change, said] of [
      ["no-test", "the change adds or changes no test under test/, so nothing would score the task"],
      ["drops-a-test", "the change removes the test test/fixture.test.js, and a task whose change removes a test cannot be scored here"],
    ] as const) {
      const from = await upstream(change);
      const { task } = await taken(from);
      await expect(fetchSource(task, () => `file://${from.repo}`)).rejects.toThrow(said);
      // Nothing is left behind for a benchmark to take for a copy.
      expect(await gone(task.fetched ?? "")).toBe(true);
    }
  });

  it.runIf(isolated)("runs the project's original tests before the change's tests are put in, where it is asked to", async () => {
    const from = await upstream();
    // Run over every test, the change's included, the project's own tests fail at the start. Run before the
    // change's tests are written in, the same command is the project's own tests as they were.
    const { task } = await taken(from, {
      checks: [
        { name: "The project's original tests still pass", command: "node --test", original: true },
        { name: "A slug is lower case", command: "node --test --test-name-pattern 'lower case'" },
      ],
    });
    await fetchSource(task, () => `file://${from.repo}`);
    const key = await checkKey(task);
    expect(key.problems).toEqual([]);
    expect(key.start.map((check) => [check.name, check.passed])).toEqual([
      ["The project's original tests still pass", true],
      ["A slug is lower case", false],
    ]);
  }, 60_000);

  it("takes its tests by the names the task gives them, for a project whose tests are beside its code", async () => {
    const from = await upstream();
    const { task } = await taken(from, { testDir: "", testFiles: ["*.test.js"] });
    const { fetched } = await fetchSource(task, () => `file://${from.repo}`);
    expect(fetched.tests).toEqual(["test/slug.test.js"]);
  });

  it("is refused with a base folder as well as a source, or with nowhere for its tests", async () => {
    const from = await upstream();
    await expect(taken(from, { base: "tiny" })).rejects.toThrow(/either a base folder or a source/);
    await expect(taken(from, { testDir: "" })).rejects.toThrow(/a folder for its tests, or testFiles to name them/);
    await expect(taken(from, { source: { repo: "someone/tiny", base: "main", fix: from.fix, link: "https://github.com/someone/tiny/pull/1", license: "MIT" } })).rejects.toThrow(/source.base: must be a full commit id/);
  });
});

const repository = path.resolve(import.meta.dirname, "../../..");
const all = await loadBenchmark(path.join(repository, "benchmarks"), repository);

describe("choosing tasks", () => {
  const ids = (tasks: readonly LoadedTask[]) => tasks.map((one) => one.task.id);

  it("takes names, and names in which * stands for any run of characters", () => {
    expect(ids(pickTasks(all, []))).toEqual(ids(all));
    expect(ids(pickTasks(all, ["cents", " un* ", ""]))).toEqual(["cents", "undo"]);
    expect(ids(pickTasks(all, ["*-*"])).every((id) => id.includes("-"))).toBe(true);
    expect(() => pickTasks(all, ["cents", "nothing-*"])).toThrow(/^no benchmark task is named nothing-\*\. Tasks: /);
  });

  it("shares tasks out between machines by turns, each task to exactly one", () => {
    const shares = [1, 2, 3].map((which) => ids(shareOf(all, `${which}/3`)));
    expect(shares[0]?.[0]).toBe(all[0]?.task.id);
    expect(shares.flat().sort()).toEqual(ids(all).sort());
    expect(ids(shareOf(all, "1/1"))).toEqual(ids(all));
    for (const wrong of ["0/3", "4/3", "two", "1/0"]) expect(() => shareOf(all, wrong)).toThrow(/a share is written as 2\/4/);
  });
});
