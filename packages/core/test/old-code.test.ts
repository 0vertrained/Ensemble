/**
 * Whether the tests that come with work would notice if it were taken out again: which files go back for that, and what
 * the way they end says. The runs are made up here. In held.test.ts they are real.
 */
import { describe, expect, it } from "vitest";
import { calledATest, onOldCode, type CommandResult, type Put, type TouchedFile } from "../src/index.js";

type Ended = Pick<CommandResult, "exitCode" | "timedOut" | "outputTail" | "tests">;
const ended = (exitCode: number | null, passed?: number, failed = 0, more: Partial<Ended> = {}): Ended => ({ exitCode, timedOut: false, outputTail: "what they printed", ...(passed === undefined ? {} : { tests: { passed, failed } }), ...more });

const test = (name: string, body = "assert.equal(total(1), 1);"): string => `test("${name}", () => {\n  ${body}\n});\n`;
const code: TouchedFile = { path: "src/cart.js", was: "old\n", now: "new\n" };
const added: TouchedFile = { path: "test/codes.test.js", was: null, now: test("SAVE10") };

/** What was put on the work for each run, and what is said in the end. The last of `ends` goes for all that come after it. */
async function held(touched: readonly TouchedFile[], ends: Ended | readonly Ended[] = ended(1, 1, 1), ran: Ended = ended(0, 2), isNamed = (_: string): boolean => false) {
  const runs: Put[] = [];
  const all = Array.isArray(ends) ? (ends as readonly Ended[]) : [ends as Ended];
  const said = await onOldCode({ touched, ran, isTest: calledATest, isNamed, run: async (put) => (runs.push(put), all[runs.length - 1] ?? (all.at(-1) as Ended)) });
  return { said, runs: runs.map((put) => Object.fromEntries(put)) };
}
const files = ["test/codes.test.js"];
/** They pass without the work, and a new one that is made to fail there is felt. */
const HOLLOW = [ended(0, 2), ended(1, 2, 1)];
const NOTHING = { unrun: { files, passes: true } };

describe("the project as it was, with the tests that came with the work", () => {
  it("has every file back as it was but those, whatever it is, and one that is gone among them", async () => {
    const { runs } = await held([code, added, { path: "src/new.js", was: null, now: "x\n" }, { path: "src/gone.js", was: "y\n", now: null }, { path: "locales/en.json", was: "{}\n", now: '{"a":1}\n' }, { path: "src/same.js", was: "z\n", now: "z\n" }]);
    expect(runs).toEqual([{ "src/cart.js": "old\n", "src/new.js": null, "src/gone.js": "y\n", "locales/en.json": "{}\n" }]);
  });

  /** What came with the tests besides: how they are started, what they read, and what they share. */
  const STARTS = ["package.json", "conftest.py", "go.js"];
  const READ = ["lib/testdata/a.txt", "lib/fixtures/a.json", "lib/__mocks__/fs.js", "test/helpers.js"];
  const came = (paths: readonly string[]): TouchedFile[] => paths.map((path) => ({ path, was: null, now: "x\n" }));
  const isNamed = (path: string): boolean => path === "go.js";
  const there = ended(1, 1, 1, { outputTail: "with those there" });

  it("is not all that they have to fail on, where what they need to be run at all came with them: then nothing but the code goes back", async () => {
    const all = { "src/cart.js": "old\n", ...Object.fromEntries([...STARTS, ...READ].map((path) => [path, null])) };
    const { runs, said } = await held([code, added, ...came([...STARTS, ...READ])], [ended(1, 0, 1), there, ended(0, 1)], undefined, isNamed);
    expect(runs).toEqual([all, { "src/cart.js": "old\n" }, { "src/cart.js": "old\n", "test/codes.test.js": null }]);
    expect(said).toEqual({ oldCode: { files, exitCode: 1, tests: { passed: 1, failed: 1 }, outputTail: "with those there" } });
    // They fail for want of settings, and pass with those on the old code. What they hold is that, or nothing, and nobody can say, though they are run there. Nor where the command fails there for something else, which takes no run more.
    for (const then of [[ended(0, 2), ended(1, 2, 1)], [ended(1, 2)]]) {
      const { runs, said } = await held([code, added, ...came([...STARTS, ...READ])], [ended(1, 0, 1), ...then], undefined, isNamed);
      expect([runs.length, said]).toEqual([2, {}]);
    }
    // A package's own first file has code in it, though pytest reads it for something as well.
    expect((await held([{ path: "shop/__init__.py", was: "old\n", now: "new\n" }, added])).runs).toEqual([{ "shop/__init__.py": "old\n" }]);
  });

  it("is told apart from what the project's own tests fail for there, as with a helper that they go by too and that is written for the new code", async () => {
    // With the new ones taken out, or as they were, as many fail: it is none of them. With one fewer it is.
    const also = [code, { path: "test/codes.test.js", was: test("old"), now: test("old") + test("new") }, ...came(READ)];
    const { runs, said } = await held(also, [ended(1, 0, 1), there, ended(1, 0, 1)]);
    expect(runs[2]).toEqual({ "src/cart.js": "old\n", "test/codes.test.js": test("old") });
    expect(said).toEqual({});
    expect((await held(also, [ended(1, 0, 1), ended(1, 0, 2), ended(1, 0, 1)])).said).toMatchObject({ oldCode: { tests: { failed: 2 } } });
    // Without a number only a command that passes then tells, and so it does where they hang.
    expect((await held(also, [ended(1, 0, 1), there, ended(1)])).said).toEqual({});
    expect((await held(also, [ended(1), ended(1), ended(1)], ended(0))).said).toEqual({});
    expect((await held(also, [ended(1), ended(1), ended(0)], ended(0))).said).toMatchObject({ oldCode: { exitCode: 1 } });
    const hangs = ended(null, undefined, 0, { timedOut: true });
    expect((await held(also, [ended(1, 0, 1), hangs, ended(0, 1)])).said).toMatchObject({ oldCode: { timedOut: true } });
    expect((await held(also, [ended(1, 0, 1), hangs, hangs])).said).toEqual({});
  });

  it("is all there is to it where the project's own tests only moved, or one was taken out: that takes no run more", async () => {
    const [had, less] = [test("one") + test("two"), test("one")];
    for (const file of [[{ path: "test/cart.test.js", was: had, now: less }], [{ path: "test/cart.test.js", was: had, now: null }, { path: "test/unit/cart.test.js", was: null, now: had }], [{ path: "test/cart.test.js", was: had, now: null }]]) {
      const { runs, said } = await held([code, added, ...file], [ended(1, 0, 1), ended(0, 2)]);
      expect([runs.length, said.oldCode?.files]).toEqual([1, files]);
    }
  });

  it("is enough with what tests read and share beside it to say that they hold nothing of the code, once each is known to be run there", async () => {
    // Each of them is enough by itself.
    for (const one of READ) expect((await held([code, added, ...came([one])], [ended(1, 0, 1), ended(0, 2), ended(1, 2, 1)])).said).toEqual(NOTHING);
    const { runs, said } = await held([code, added, ...came(READ)], [ended(1, 0, 1), ended(0, 2), ended(1, 2, 1)]);
    expect(said).toEqual(NOTHING);
    expect(runs[2]).toMatchObject({ "src/cart.js": "old\n", "test/codes.test.js": expect.stringContaining("broken on purpose") });
    expect(Object.keys(runs[2] ?? {})).toHaveLength(2);
    expect((await held([code, added, ...came(READ)], [ended(1, 0, 1), ended(0, 2), ended(0, 2)])).said).toEqual({});
  });

  it("is enough to say that they hold nothing: with a helper that was changed with the code the project's own may fail, which says nothing of them", async () => {
    const helper: TouchedFile = { path: "test/helpers.js", was: "old\n", now: "new\n" };
    const { runs, said } = await held([code, helper, added], HOLLOW);
    expect(said).toEqual(NOTHING);
    expect(runs[0]).toEqual({ "src/cart.js": "old\n", "test/helpers.js": "old\n" });
    // So it is with settings that the old code cannot do with, and with code that is only called as a test is.
    for (const path of ["package.json", "src/openapi-spec/read.js"]) expect((await held([code, { path, was: "old\n", now: "new\n" }, added], HOLLOW)).said).toEqual(NOTHING);
  });
});

describe("tests that pass there", () => {
  const broken = (runs: readonly Record<string, string | null>[]): string[] => (runs[1]?.["test/codes.test.js"] ?? "").split("\n").filter((line) => line.includes("broken on purpose"));
  const made = (content: string, was: string | null = null): TouchedFile => ({ path: "test/codes.test.js", was, now: content });

  it("are said to only once each of them is known to be run: all that are new are made to fail, and all of those have to", async () => {
    const two = made(test("one") + test("two"));
    const { runs, said } = await held([code, two], [ended(0, 3), ended(1, 3, 2)], ended(0, 3));
    expect(said).toEqual(NOTHING);
    // Each has one of its own that fails, under its name.
    expect(broken(runs)).toHaveLength(2);
    expect(runs[1]?.["test/codes.test.js"]?.split("\n").filter((line) => line.startsWith("test("))).toEqual(["one", "one", "two", "two"].map((name) => `test("${name}", () => {`));
    expect(runs[1]).toMatchObject({ "src/cart.js": "old\n" });
    // One of them is not felt, or neither: it is skipped for want of something, or never run.
    for (const felt of [ended(1, 3, 1), ended(0, 3), ended(null), ended(1, 0, 0, { timedOut: true })]) expect((await held([code, two], [ended(0, 3), felt], ended(0, 3))).said).toEqual({});
    // Of a file that was there only what is new counts, and where that is an entry of a table, any that may go by it.
    const more = await held([code, made(test("old") + test("new"), test("old"))], [ended(0, 3), ended(1, 3, 1)], ended(0, 3));
    expect([more.said, broken(more.runs)]).toEqual([NOTHING, [expect.any(String)]]);
    const table = (cases: string): string => `const CASES = [\n${cases}];\nfor (const one of CASES) ${test("works")}`;
    expect((await held([code, made(table('  "a",\n  "b",\n'), table('  "a",\n'))], [ended(0, 3), ended(1, 1, 2)], ended(0, 3))).said).toEqual(NOTHING);
  });

  it("are not said to where they say themselves that they may not be run, or where nobody can have one of them fail", async () => {
    const skips = `test("SAVE10", { skip: process.env.DATABASE_URL === undefined }, () => {\n  assert.equal(total(1), 1);\n});\n`;
    expect((await held([code, made(skips)], HOLLOW)).said).toEqual({});
    // One that ends before it comes to anything passes, whatever stands beside it and fails.
    const leaves = test("SAVE10", "if (process.env.DATABASE_URL === undefined) return;");
    expect((await held([code, made(leaves)], HOLLOW)).said).toEqual({});
    // Somebody else's in the same file may be, and that says nothing of the new one, whose failing is felt.
    expect((await held([code, made(skips + test("new"), skips)], HOLLOW)).said).toEqual(NOTHING);
    expect((await held([code, { path: "test/codes.test.lua", was: null, now: 'test("SAVE10", function()\nend)\n' }], HOLLOW)).said).toEqual({});
  });

  it("take a word more where no number is given: one file, with nothing in it that may keep a test from being run", async () => {
    const plain = [ended(0), ended(1)];
    expect((await held([code, added], plain, ended(0))).said).toEqual(NOTHING);
    expect((await held([code, added], [ended(0), ended(0)], ended(0))).said).toEqual({});
    expect((await held([code, added, { path: "test/more.test.js", was: null, now: test("more") }], plain, ended(0))).said).toEqual({});
    expect((await held([code, made(`test.skip("later", () => {});\n${test("new")}`, 'test.skip("later", () => {});\n')], plain, ended(0))).said).toEqual({});
    // A count of packages is none of tests.
    const packages = (passed: number, failed = 0): Partial<Ended> => ({ tests: { passed, failed, coarse: true } });
    // However many are made to fail in one, that is one of them.
    for (const one of [added, made(test("one") + test("two"))]) expect((await held([code, one], [ended(0, 0, 0, packages(2)), ended(1, 0, 0, packages(1, 1))], ended(0, 0, 0, packages(2)))).said).toEqual(NOTHING);
  });
});

describe("the tests that work brings", () => {
  // Where others came with them, there is one run more in which nothing but them is gone, and in which all is well.
  const brought = async (...touched: TouchedFile[]): Promise<string[] | undefined> => (await held([code, ...touched], [ended(1, 1, 1), ended(1, 1, 1), ended(0, 1)])).said.oldCode?.files;
  const there = (was: string, now: string): TouchedFile => ({ path: "test/cart.test.js", was, now });
  const two = test("one") + test("two");

  it("are new files, and those with a test, or a line their tests share, that was not there as it is", async () => {
    expect(await brought(added)).toEqual(["test/codes.test.js"]);
    expect(await brought(there(two, two + test("three")))).toEqual(["test/cart.test.js"]);
    expect(await brought(there(two, test("one") + test("two", "assert.equal(total(2), 2);")))).toEqual(["test/cart.test.js"]);
    // One more entry of a table is one more test.
    const table = (cases: string): string => `const CASES = [\n${cases}];\nfor (const one of CASES) ${test("works")}`;
    expect(await brought(there(table('  "a",\n'), table('  "a",\n  "b",\n')))).toEqual(["test/cart.test.js"]);
  });

  it("are not those that only lost a test, or have another place now, and no file of theirs without one", async () => {
    expect(await brought(there(two, test("one")))).toBeUndefined();
    expect(await brought({ path: "test/cart.test.js", was: two, now: null }, { path: "test/unit/cart.test.js", was: null, now: two })).toBeUndefined();
    expect(await brought({ path: "test/cart.test.js", was: two, now: null })).toBeUndefined();
    expect(await brought({ path: "test/helpers.js", was: null, now: "export const one = 1;\n" }, { path: "test/README.md", was: null, now: "# Tests\n" })).toBeUndefined();
    // And with one of those beside one that is new, only that one is told of.
    expect(await brought(there(two, test("one")), added)).toEqual(["test/codes.test.js"]);
  });

  it("are looked into only beside code that can go back without them", async () => {
    expect((await held([added])).runs).toEqual([]);
    expect((await held([added, { path: "README.md", was: "a\n", now: "b\n" }])).runs).toEqual([]);
    expect((await held([added, { path: "package.json", was: "{}\n", now: '{"a":1}\n' }])).runs).toEqual([]);
    // What starts the tests may be code as well, and is none that they are of.
    expect((await held([added, { path: "conftest.py", was: "a\n", now: "b\n" }, { path: "README.md", was: "a\n", now: "b\n" }])).runs).toEqual([]);
    // Rust has them in the file with the code.
    const rust = (code: string, name: string): string => `${code}\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn ${name}() {}\n}\n`;
    const apart: TouchedFile = { path: "tests/api.rs", was: null, now: "#[test]\nfn it_adds() {}\n" };
    expect((await held([{ path: "src/lib.rs", was: rust("fn a() {}", "one"), now: rust("fn b() {}", "two") }, apart])).runs).toEqual([]);
    expect((await held([{ path: "src/new.rs", was: null, now: rust("fn b() {}", "two") }, apart])).runs).toEqual([]);
    // Where none of those is new, it goes back with them.
    expect((await held([{ path: "src/lib.rs", was: rust("fn a() {}", "one"), now: rust("fn b() {}", "one") }, apart])).runs).toEqual([{ "src/lib.rs": rust("fn a() {}", "one") }]);
  });
});

describe("how they end there", () => {
  it("says that they hold something where more of them fail, whatever the command makes of it", async () => {
    expect((await held([code, added], ended(1, 1, 1))).said).toEqual({ oldCode: { files, exitCode: 1, tests: { passed: 1, failed: 1 }, outputTail: "what they printed" } });
    expect((await held([code, added], ended(0, 1, 1))).said).toMatchObject({ oldCode: { exitCode: 0, tests: { failed: 1 } } });
    // Some failed before and do with the work, and pass for that all the same.
    expect((await held([code, added], [ended(0, 1, 1), ended(1, 1, 2)], ended(0, 1, 1))).said).toEqual(NOTHING);
  });

  it("says so where the runner gives no count, where what they are of does not compile, and where they do not come to an end", async () => {
    expect((await held([code, added], ended(2), ended(0))).said).toMatchObject({ oldCode: { exitCode: 2 } });
    expect((await held([code, added], ended(1, 1, 0), ended(0, 3))).said).toMatchObject({ oldCode: { exitCode: 1, tests: { passed: 1, failed: 0 } } });
    expect((await held([code, added], ended(null, undefined, 0, { timedOut: true }))).said).toMatchObject({ oldCode: { exitCode: null, timedOut: true } });
  });

  it("says nothing where the command fails for something else, or was stopped by somebody", async () => {
    // As many ran and none of them failed: it may be a threshold for coverage.
    expect((await held([code, added], ended(1, 2))).said).toEqual({});
    expect((await held([code, added], ended(null))).said).toEqual({});
  });

  it("keeps the end of what they printed, where the ones that do not pass stand", async () => {
    const { said } = await held([code, added], ended(1, 1, 1, { outputTail: `${"x".repeat(9_000)}the last of it` }));
    expect(said.oldCode?.outputTail).toHaveLength(3_000);
    expect(said.oldCode?.outputTail).toMatch(/the last of it$/);
  });
});
