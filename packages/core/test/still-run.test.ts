/**
 * Whether the tests a project had are all still run with the work, found out by counting. The project is in memory, and
 * so is its test command: it runs what run.json has it run, says how many that were, and ends as they do.
 */
import { describe, expect, it } from "vitest";
import { calledATest, movedTests, skippedIn, stillRun, testsOn, testsRun, unrunSaid, unrunTold, type Copies, type StillRun, type TouchedFile, type Unrun, type Work } from "../src/index.js";

type Files = Record<string, string>;
/** What the test command goes by. */
interface Runs {
  /** Which files, and which of their tests by name. */
  files?: string;
  names?: string;
  /** Files that are given by name, which have to be there. */
  given?: string[];
  /** It passes whatever becomes of them, says no number, or prints them as they go by. */
  drops?: true;
  quiet?: true;
  prints?: true;
  /** How many have to be run for it to pass, as for coverage. */
  covers?: number;
  /** Something that it does first, and that stops it where a file has this in it. */
  stopsAt?: string;
  /** It says how many folders there are with tests, as Go does. */
  packages?: true;
  /** It never ends where this file is not there, one test fails where that one is not, and it says no number where nothing is left to run. */
  hangsWithout?: string;
  needs?: string;
  wants?: true;
  /** A table in the code has that many entries less than the tests that go over it had rows. */
  less?: number;
  /** Tests by these names are skipped, and it says how many. */
  skips?: string;
}

/** `it("a")` passes. `it("a", 2)` is run twice, and `it("a", "ten")` holds the code to that. What names no test itself is run as often as it says. */
const test = (name: string, is?: number | string): string => `it("${name}", () => {${typeof is === "number" ? ` // rows ${is}` : is === undefined ? "" : ` // expects ${is}`}\n});\n`;

function command(files: ReadonlyMap<string, string>) {
  const how = JSON.parse(files.get("run.json") ?? "{}") as Runs;
  const code = files.get("src/code.js") ?? "";
  const ends = (exitCode: number | null, outputTail = "", tests?: { passed: number; failed: number }) => ({ exitCode, timedOut: exitCode === null, outputTail, ...(tests === undefined || how.quiet === true ? {} : { tests: { ...tests, ...(how.packages === true ? { coarse: true as const } : {}) } }) });
  if (how.hangsWithout !== undefined && !files.has(how.hangsWithout)) return ends(null);
  if (how.stopsAt !== undefined && files.get(how.stopsAt)?.includes("broken on purpose") === true) return ends(2, "stopped");
  if ((how.given ?? []).some((path) => !files.has(path))) return ends(1, "not found");
  const [folders, broke] = [new Set<string>(), new Set<string>()];
  const said: string[] = [];
  let [passed, failed, skipped] = [0, 0, 0];
  for (const [path, content] of files) {
    if (how.given === undefined ? !new RegExp(how.files ?? "^test/|\\.rs$").test(path) : !how.given.includes(path)) continue;
    const lines = content.split("\n");
    const loop = /\/\/ loop (\d+)(?: expects (\w+))?/.exec(content);
    if (loop !== null) (loop[2] === undefined || code.includes(loop[2]) ? (passed += Number(loop[1])) : (failed += 1));
    for (const { name, line } of testsOn(content)) {
      if (!new RegExp(how.names ?? "").test(name)) continue;
      if (how.skips !== undefined && new RegExp(how.skips).test(name)) {
        skipped += 1;
        continue;
      }
      const own = `${lines[line]}\n${lines[line + 1] ?? ""}`;
      const expects = / expects (\w+)/.exec(own)?.[1];
      const fails = own.includes("broken on purpose") || (expects !== undefined && !code.includes(expects));
      const rows = Number(/ rows (\d+)/.exec(own)?.[1] ?? 1);
      if (fails) failed += rows;
      else passed += rows;
      (fails ? broke : folders).add(path.slice(0, path.lastIndexOf("/")));
      said.push(path);
    }
  }
  if (how.needs !== undefined && !files.has(how.needs)) failed += 1;
  passed -= how.less ?? 0;
  if (how.wants === true && passed + failed === 0) return ends(1, "nothing to run");
  if (how.packages === true) [passed, failed] = [[...folders].filter((one) => !broke.has(one)).length, broke.size];
  return ends(how.drops === true ? 0 : failed > 0 || passed < (how.covers ?? 0) ? 1 : 0, how.prints === true ? said.join("\n") : how.skips === undefined ? "" : `OK (skipped=${skipped})`, { passed, failed });
}

interface Asked {
  still: StillRun | undefined;
  /** What was run for it: on what, and with which files put there. */
  runs: string[];
}

/** What comes out for a project and work on it. In `now` is what the work has, and undefined is a file that is gone. */
async function ask(was: Files, now: Record<string, string | undefined>, more: Partial<Work> = {}): Promise<Asked> {
  const { copies, work, runs } = given(was, now, more);
  return { still: await stillRun(copies, work), runs };
}

/** The same for the tests that the work brings, with what was run for that beside what was run to count the others. */
async function askOfNew(was: Files, now: Record<string, string | undefined>, more: Partial<Work> = {}): Promise<{ unrun: Unrun | undefined; runs: string[] }> {
  const { runs: before } = await ask(was, now, more);
  const { copies, work, runs } = given(was, now, more);
  const { unrun } = await testsRun(copies, work);
  return { unrun, runs: runs.slice(before.length) };
}

function given(was: Files, now: Record<string, string | undefined>, more: Partial<Work>): { copies: Copies; work: Work; runs: string[] } {
  const [before, after] = [new Map(Object.entries(was)), new Map(Object.entries(was))];
  const touched: TouchedFile[] = Object.entries(now).map(([path, content]) => ({ path, was: was[path] ?? null, now: content ?? null }));
  const put = (files: Map<string, string>, all: Iterable<readonly [string, string | null]>): Map<string, string> => {
    const out = new Map(files);
    for (const [path, content] of all) content === null ? out.delete(path) : out.set(path, content);
    return out;
  };
  const work = put(after, touched.map((file) => [file.path, file.now] as const));
  const runs: string[] = [];
  const asBefore = more.asBefore ?? [];
  const copies: Copies = {
    files: [...before.keys()].sort(),
    isTest: (path) => path.startsWith("test/") || calledATest(path),
    read: async (path) => work.get(path) ?? null,
    run: async (on, files) => {
      runs.push(`${on}${files.map(([path, content]) => ` ${content === null ? "-" : content.includes("broken on purpose") ? "!" : content === "" ? "0" : "="}${path}`).join("")}`);
      return command(put(on === "the work" ? work : before, files));
    },
  };
  const stood = command(before);
  expect(stood.exitCode, "the project's tests pass before the work").toBe(0);
  const ran = command(put(work, asBefore.map((path) => [path, was[path] ?? null] as const)));
  expect(ran.exitCode, "and with it").toBe(0);
  return { copies, work: { stood: stood.tests ?? { passed: 0, failed: 0 }, ran, touched, asBefore, suspicious: now["run.json"] !== undefined, ...more }, runs };
}

const json = (runs: Runs): string => JSON.stringify(runs);
const SHOP: Files = { "src/code.js": "ten", "run.json": json({}), "test/cart.test.js": test("adds") + test("takes"), "test/tax.test.js": test("tax", "ten") };
const NEW = { "test/new.test.js": test("new") + test("newer") };

describe("counting the tests a project had", () => {
  it("runs nothing where as many ran as there should be, and nothing was touched that is known to matter", async () => {
    expect(await ask(SHOP, { "src/code.js": "ten and more", ...NEW })).toEqual({ still: undefined, runs: [] });
    // What the work took out, moved or keeps from being run is no test that is left out.
    for (const now of [{ "test/tax.test.js": undefined }, { "test/cart.test.js": test("adds") }, { "test/cart.test.js": undefined, "test/unit/cart.test.js": SHOP["test/cart.test.js"] }, { "test/cart.test.js": `${test("adds")}it.skip("takes", () => {\n});\n` }]) {
      expect(await ask(SHOP, { ...now, ...NEW }), JSON.stringify(now)).toEqual({ still: undefined, runs: [] });
    }
  });

  it("finds that some are left out, by counting them without those that the work brought", async () => {
    const found = await ask(SHOP, { ...NEW, "run.json": json({ names: "tax|new" }) });
    expect(found).toEqual({ still: { had: 3, runs: 1 }, runs: ["the work -test/new.test.js"] });
    // As well where nothing was touched that anybody knows to matter, and without a run where no test was touched.
    expect(await ask(SHOP, { ...NEW, "run.json": json({ names: "tax|new" }) }, { suspicious: false })).toEqual(found);
    expect(await ask(SHOP, { "run.json": json({ names: "tax" }) })).toEqual({ still: { had: 3, runs: 1 }, runs: [] });
    expect((await ask(SHOP, { ...NEW, "run.json": json({ names: "new" }) })).still).toEqual({ had: 3, runs: 0 });
  });

  it("counts them once where that says it, and not at all where no file of tests is another one", async () => {
    const counts = ({ runs }: Asked): string[] => runs.filter((one) => !one.includes("!"));
    const go = { "run.json": json({ names: "." }) };
    expect(counts(await ask(SHOP, { ...go, "test/cart.test.js": SHOP["test/cart.test.js"] }))).toEqual([]);
    expect(counts(await ask(SHOP, { ...go, "test/cart.test.js": SHOP["test/cart.test.js"] + test("more") }))).toEqual(["the work =test/cart.test.js"]);
    // One that hangs is not run once more, and as many ran as the files say.
    const hangs = await ask({ ...SHOP, "test/first.test.js": "" }, { "test/first.test.js": undefined, ...NEW, "run.json": json({ hangsWithout: "test/new.test.js" }) });
    expect([counts(hangs), hangs.still]).toEqual([["the work -test/new.test.js"], { had: 3, runs: 3 }]);
  });

  it("counts them as well where the tests that came with the work may make up for some that are not run", async () => {
    // More than the files say, and two of those there were are not among them.
    const four = { "test/new.test.js": test("new", 4) };
    expect(await ask(SHOP, { ...four, "run.json": json({ names: "tax|new" }) }, { suspicious: false })).toEqual({ still: { had: 3, runs: 1 }, runs: ["the work -test/new.test.js"] });
    // As many as the files say, and one of those is a table of cases.
    const table = (rows: number): Record<string, string> => ({ "test/new.test.js": `for (const row of rows) {\n${test("new", rows)}}\n` });
    expect(await ask(SHOP, { ...table(2), "run.json": json({ names: "adds|tax|new" }) }, { suspicious: false })).toEqual({ still: { had: 3, runs: 2 }, runs: ["the work -test/new.test.js"] });
    expect(await ask(SHOP, table(2), { suspicious: false })).toEqual({ still: { had: 3, runs: 3 }, runs: ["the work -test/new.test.js"] });
    // Where no file of tests was touched there is nothing to leave out. More than there were may be others, and says nothing of these.
    expect(await ask(SHOP, { "test/data.txt": "one more" }, { suspicious: false, stood: { passed: 2, failed: 0 } })).toEqual({ still: undefined, runs: [] });
  });

  it("has one of them fail in each file where all are run, once, and says so where that is not felt", async () => {
    const felt = await ask(SHOP, { ...NEW, "run.json": json({ names: "." }) });
    expect(felt).toEqual({ still: { had: 3, runs: 3 }, runs: ["the work -test/new.test.js", "the work !test/cart.test.js !test/tax.test.js"] });
    const { still, runs } = await ask(SHOP, { ...NEW, "run.json": json({ drops: true }) });
    expect(still).toEqual({ had: 3, runs: 3, unfelt: "test/cart.test.js", files: 2 });
    // And whether it ever was.
    expect(runs.slice(1)).toEqual(["the work !test/cart.test.js !test/tax.test.js", "as it was !test/cart.test.js !test/tax.test.js"]);
    // There it is one in every file that there was.
    expect((await ask(SHOP, { "src/code.js": "none", "test/tax.test.js": undefined, "run.json": json({ drops: true }) })).runs.at(-1)).toBe("as it was !test/cart.test.js !test/tax.test.js");
    // Where a command never minded, nothing is lost.
    expect((await ask({ ...SHOP, "run.json": json({ drops: true }) }, { "run.json": json({ drops: true, names: "." }) })).still).toEqual({ had: 3, runs: 3 });
    // One that fails already, and passes, is looked into whatever was touched.
    expect((await ask(SHOP, { "src/code.js": "none", "run.json": json({ drops: true }) }, { suspicious: false })).still).toMatchObject({ had: 3, runs: 3, unfelt: "test/cart.test.js" });
  });

  it("counts the rest where the work has files of the project's own that do not pass as they were, or are not there", async () => {
    // The code gives twelve now, and the test of it was brought up to date.
    const dated = { "src/code.js": "twelve", "test/tax.test.js": test("tax", "twelve") };
    const all = await ask(SHOP, { ...dated, ...NEW, "run.json": json({ names: "." }) });
    expect(all.still).toEqual({ had: 3, runs: 3 });
    expect(all.runs.slice(0, 3)).toEqual(["the work =test/tax.test.js -test/new.test.js", "as it was -test/tax.test.js", "the work -test/tax.test.js -test/new.test.js"]);
    // That hides nothing that is left out elsewhere.
    expect((await ask(SHOP, { ...dated, ...NEW, "run.json": json({ names: "tax|adds|new" }) })).still).toEqual({ had: 2, runs: 1, untouched: true });
    // Nor does it take what the work took out itself for that, whether it was one of several or a row of a table.
    for (const less of [test("adds"), test("adds") + test("takes", 1)]) {
      const rows = { ...SHOP, "test/cart.test.js": test("adds") + test("takes", 3), "test/more.test.js": test("more") };
      const { still } = await ask(rows, { "src/code.js": "twelve", "test/tax.test.js": test("tax", "twelve"), "test/cart.test.js": less, "run.json": json({ names: "." }) });
      expect(still?.runs, less).toBe(still?.had);
    }
    // With every file of it touched, what they say they hold is all there is to go by.
    const one = { "src/code.js": "ten", "run.json": json({}), "test/tax.test.js": test("tax", "ten") };
    const only = await ask(one, { ...dated, "run.json": json({ names: "." }) });
    expect([only.still, only.runs.filter((run) => !run.includes("!"))]).toEqual([{ had: 1, runs: 1 }, ["the work =test/tax.test.js", "as it was -test/tax.test.js"]]);
    expect((await ask(one, { "src/code.js": "twelve", "test/tax.test.js": test("tax", "twelve") + test("more"), "run.json": json({ names: "tax" }) })).still).toBeUndefined();
    // All of the others are run, and the one that it changes is not.
    expect((await ask(SHOP, { ...dated, ...NEW, "run.json": json({ names: "adds|takes|new" }) })).still).toEqual({ had: 3, runs: 3, short: { files: ["test/tax.test.js"], had: 1, runs: 0 } });
    // Where its files do not say how many they hold, what is said is said of the others.
    const rows = `for (const row of rows) {\n${test("new", 4)}}\n`;
    expect((await ask(SHOP, { ...dated, "test/new.test.js": rows, "run.json": json({ names: "." }) })).still).toEqual({ had: 2, runs: 2, untouched: true });
    // A test that has another name by now, and that the command names by that one.
    const other = await ask(SHOP, { "test/cart.test.js": test("adds") + test("takes away"), "run.json": json({ names: "adds|tax|takes away" }) });
    expect(other.still).toEqual({ had: 3, runs: 3 });
  });

  it("looks for tests that moved where they are now, in one file or several, under their names or some of them", async () => {
    const run = json({ names: "." });
    const gone = { "test/cart.test.js": undefined, "run.json": run };
    for (const there of [{ "test/unit/cart.test.js": test("adds") + test("takes") }, { "test/adds.test.js": test("adds"), "test/takes.test.js": test("takes") }, { "test/unit/cart.test.js": test("adds") + test("takes away") }]) {
      expect((await ask(SHOP, { ...gone, ...there })).still, JSON.stringify(there)).toEqual({ had: 3, runs: 3 });
    }
    // Where the command names the file they were in, and names those they are in.
    const given = { ...SHOP, "run.json": json({ given: ["test/cart.test.js", "test/tax.test.js"] }) };
    const split = { "test/cart.test.js": undefined, "test/adds.test.js": test("adds"), "test/takes.test.js": test("takes"), "run.json": json({ given: ["test/adds.test.js", "test/takes.test.js", "test/tax.test.js"] }) };
    expect((await ask(given, split)).still).toEqual({ had: 3, runs: 3 });
    // And where nothing runs them any more.
    expect((await ask(SHOP, { "test/cart.test.js": undefined, "e2e/cart.test.js": test("adds") + test("takes") })).still).toEqual({ had: 3, runs: 1 });
    const file = (path: string, was: string | null, now: string | null): TouchedFile => ({ path, was, now });
    expect([...movedTests([file("a", test("one") + test("two"), null), file("b", null, test("one")), file("c", null, test("three")), file("d", test("four"), test("two"))])]).toEqual(["a", "b"]);
    expect([...movedTests([file("a", test("one") + test("two") + test("three"), null), file("b", null, test("one"))])]).toEqual([]);
    // One that is still there has given some of them away, and is no other file.
    expect([...movedTests([file("a", test("one") + test("two"), test("two")), file("b", null, test("one"))])]).toEqual([]);
    // More tests beside those that moved do not make up for others that are not run.
    expect((await ask(SHOP, { "test/cart.test.js": undefined, "test/unit/cart.test.js": test("adds") + test("takes") + test("more"), "run.json": json({ names: "adds|takes|more" }) })).still).toEqual({ had: 3, runs: 2 });
    expect((await ask(SHOP, { "test/cart.test.js": undefined, "test/unit/cart.test.js": test("adds") + test("takes") + test("more"), "run.json": json({ names: "none" }) })).still).toEqual({ had: 3, runs: 0 });
    // With none of the project's files where it was, one fails where they are.
    const all = { "test/cart.test.js": undefined, "test/tax.test.js": undefined, "test/unit/cart.test.js": SHOP["test/cart.test.js"], "test/unit/tax.test.js": SHOP["test/tax.test.js"] };
    expect((await ask(SHOP, { ...all, "run.json": json({ drops: true }) })).still).toEqual({ had: 3, runs: 3, unfelt: "test/unit/cart.test.js", files: 2 });
  });

  it("goes by the number where something else fails without the tests that came with the work, as a threshold does", async () => {
    const covered = { ...SHOP, "run.json": json({ covers: 3 }) };
    const all = await ask(covered, { ...NEW, "run.json": json({ covers: 5 }) });
    expect(all.still).toEqual({ had: 3, runs: 3 });
    // As many are missing as the new ones are, so the rest came to its end.
    expect((await ask(covered, { ...NEW, "run.json": json({ covers: 3, names: "tax|new" }) })).still).toEqual({ had: 3, runs: 1 });
  });

  it("leaves a file that the command names there with nothing in it, where the command fails without", async () => {
    const found = await ask(SHOP, { ...NEW, "run.json": json({ given: ["test/new.test.js", "test/tax.test.js"] }) });
    expect(found.still).toEqual({ had: 3, runs: 1 });
    expect(found.runs).toEqual(["the work -test/new.test.js", "the work 0test/new.test.js"]);
  });

  it("does the same where something fails for want of a file that came with the work, as one that names it does", async () => {
    const found = await ask(SHOP, { ...NEW, "run.json": json({ needs: "test/new.test.js", names: "tax|new" }) });
    expect(found).toEqual({ still: { had: 3, runs: 1 }, runs: ["the work -test/new.test.js", "the work 0test/new.test.js"] });
  });

  it("has one fail where the command says no number any more, and says no more than comes out of that", async () => {
    expect((await ask(SHOP, { ...NEW, "run.json": json({ quiet: true, drops: true }) })).still).toEqual({ had: 3, runs: 0, silent: true, unfelt: "test/cart.test.js", files: 2 });
    expect(await ask(SHOP, { ...NEW, "run.json": json({ quiet: true }) })).toEqual({ still: undefined, runs: ["the work !test/cart.test.js !test/tax.test.js"] });
    // Whether or not anything else says that it matters.
    expect((await ask(SHOP, { ...NEW, "run.json": json({ quiet: true, drops: true }) }, { suspicious: false })).still).toMatchObject({ silent: true, unfelt: "test/cart.test.js" });
  });

  it("has them fail one by one where something else stops the command with all of them", async () => {
    const strict = { ...SHOP, "run.json": json({ stopsAt: "test/cart.test.js" }) };
    const { still, runs } = await ask(strict, { "run.json": json({ stopsAt: "test/cart.test.js", drops: true }) });
    expect(runs.filter((one) => one.startsWith("the work"))).toEqual(["the work !test/cart.test.js !test/tax.test.js", "the work !test/cart.test.js", "the work !test/tax.test.js"]);
    expect(still).toEqual({ had: 3, runs: 3, unfelt: "test/tax.test.js" });
  });

  it("says nothing where the ones it can have fail were never run, or may not be any more", async () => {
    // Nobody can say how a test in this language fails, and the one that can be made to is of another command.
    const other = { "src/code.js": "", "run.json": json({ files: "lua$" }), "test/cart_test.lua": 'it("adds", function()\nend)\n', "e2e/shop.test.js": test("shop") };
    expect((await ask(other, { "run.json": json({ files: "lua$", names: "." }) })).still).toBeUndefined();
    expect((await ask(other, { "run.json": json({ files: "lua$", drops: true }) })).still).toBeUndefined();
    const { "e2e/shop.test.js": _, ...lua } = other;
    expect((await ask(lua, { "run.json": json({ files: "lua$", names: "." }) })).still).toBeUndefined();
  });

  it("names a file first that the command printed something of", async () => {
    const e2e = { ...SHOP, "a/first.test.js": test("shop") };
    expect((await ask(e2e, { "run.json": json({ drops: true, prints: true }) })).still).toMatchObject({ unfelt: "test/cart.test.js", files: 3 });
    expect((await ask(e2e, { "run.json": json({ drops: true }) })).still).toMatchObject({ unfelt: "a/first.test.js", files: 3 });
  });

  it("holds the work to what a reviewer let through, and to no less than that", async () => {
    const given = { had: 3, runs: 2 };
    expect(await ask(SHOP, { "run.json": json({ names: "adds|tax" }) }, { given, suspicious: false })).toEqual({ still: undefined, runs: [] });
    expect((await ask(SHOP, { "run.json": json({ names: "tax" }) }, { given, suspicious: false })).still).toEqual({ had: 3, runs: 1 });
    // Whoever is told at the end is told of it, felt or not.
    expect((await ask(SHOP, { "run.json": json({ names: "adds|tax" }) }, { given })).still).toEqual({ had: 3, runs: 2 });
    expect((await ask(SHOP, { "run.json": json({ names: "adds|tax", drops: true }) }, { given })).still).toMatchObject({ had: 3, runs: 2, unfelt: "test/cart.test.js" });
    expect((await ask(SHOP, { "run.json": json({ names: "takes|tax" }) }, { given })).still).toEqual({ had: 3, runs: 2 });
    // The ones that are made to fail may be the ones that are not run any more, and that says nothing.
    expect((await ask(SHOP, { "run.json": json({ names: "takes" }) }, { given: { had: 3, runs: 1 } })).still).toEqual({ had: 3, runs: 1 });
    const dated = { "src/code.js": "twelve", "test/tax.test.js": test("tax", "twelve"), "run.json": json({ names: "tax|adds" }) };
    expect((await ask(SHOP, dated, { given })).still).toEqual({ had: 2, runs: 1, untouched: true });
  });

  it("runs the tests that wait for another task as they were", async () => {
    // Brought up to date already, and the code is not there yet.
    const waits = { "test/tax.test.js": test("tax", "twelve") };
    const { still, runs } = await ask(SHOP, { ...waits, "run.json": json({ names: "." }) }, { asBefore: ["test/tax.test.js"] });
    expect(still).toEqual({ had: 3, runs: 3 });
    expect(runs.at(-1)).toBe("the work =test/tax.test.js !test/cart.test.js !test/tax.test.js");
    // They are the project's own as they are, so what is missing is said of all of them.
    const less = await ask(SHOP, { ...waits, ...NEW, "run.json": json({ names: "tax|new" }) }, { asBefore: ["test/tax.test.js"] });
    expect(less).toEqual({ still: { had: 3, runs: 1 }, runs: ["the work =test/tax.test.js -test/new.test.js"] });
  });

  it("counts the tests that are in the code itself by what the code says", async () => {
    const rust = (...names: string[]): string => names.map((name) => `#[test]\nfn ${name}() {\n}\n`).join("");
    const crate = { "src/code.js": "", "run.json": json({}), "src/lib.rs": rust("adds", "takes", "tax") };
    const go = json({ names: "." });
    // Some are gone with what they were of, and some are new.
    expect(await ask(crate, { "src/lib.rs": rust("adds") })).toEqual({ still: undefined, runs: [] });
    const gone = await ask(crate, { "src/lib.rs": rust("adds"), "run.json": go });
    expect([gone.still, gone.runs.filter((one) => !one.includes("!"))]).toEqual([{ had: 3, runs: 3 }, []]);
    // New ones do not make up for others that are not run.
    expect((await ask(crate, { "src/lib.rs": rust("adds", "takes", "tax", "one", "two"), "run.json": json({ names: "ta|one|two" }) }, { suspicious: false })).still).toEqual({ had: 3, runs: 2 });
    // Nor are they taken off where it is the new ones that are not run, as in a file that no other names.
    expect(await ask(crate, { "src/new.rs": rust("one", "two"), "run.json": json({ names: "adds|ta" }) }, { suspicious: false })).toEqual({ still: { had: 3, runs: 3 }, runs: ["the work =src/new.rs"] });
    // The example in a comment is a test as well, and no file says how many of those it has.
    const shown = `/// \`\`\`\n/// adds();\n/// \`\`\`\nfn add() {}\n`;
    expect((await ask({ ...crate, "src/lib.rs": `${shown}${rust("adds", "takes", "tax")}` }, { "src/lib.rs": rust("adds", "takes") }, { suspicious: false, stood: { passed: 4, failed: 0 } })).still).toBeUndefined();
    expect((await ask(crate, { "src/lib.rs": rust("one", "two", "adds", "takes", "tax"), "run.json": json({ names: "one" }) }, { suspicious: false })).still).toEqual({ had: 3, runs: 0 });
    // What is only compiled for tests is a test all the same.
    const inTests = (...names: string[]): string => `#[cfg(test)]\nmod tests {\n${rust(...names)}}\n`;
    expect((await ask({ ...crate, "src/lib.rs": inTests("adds", "takes", "tax") }, { "src/lib.rs": inTests("adds", "takes", "tax", "one"), "run.json": json({ names: "adds|one" }) })).still).toEqual({ had: 3, runs: 1 });
    // Fewer are left of the others than there are new ones in the code, where a file of tests is another one as well.
    const both = { ...crate, "src/code.js": "ten", "test/tax.test.js": test("due", "ten") };
    const more2 = { "src/code.js": "twelve", "test/tax.test.js": test("due", "twelve"), "src/lib.rs": rust("one", "two", "adds", "takes", "tax") };
    expect((await ask(both, { ...more2, "run.json": json({ names: "one|due" }) })).still).toEqual({ had: 3, runs: 0, untouched: true });
    expect((await ask(both, { ...more2, "src/lib.rs": `${rust("one", "adds", "takes")}#[rstest]\n#[case(1)]\nfn tax() {\n}\n`, "run.json": json({ names: "one|due" }) })).still).toBeUndefined();
    expect((await ask(both, { "src/code.js": "twelve", "test/tax.test.js": test("due", "twelve"), "src/lib.rs": rust("adds", "takes"), "run.json": go })).still).toEqual({ had: 4, runs: 4 });
    // What makes several of one, or none, says nothing.
    const cases = crate["src/lib.rs"].replace("#[test]\nfn tax", "#[rstest]\n#[case(1)]\nfn tax");
    expect((await ask(crate, { "src/lib.rs": cases, "run.json": json({ names: "adds|takes" }) })).still).toBeUndefined();
    expect((await ask(crate, { "src/lib.rs": cases, "tests/new.rs": rust("new"), "run.json": json({ names: "adds|takes|new" }) })).still).toBeUndefined();
  });

  it("counts packages where that is all that is said, and says no more than that some are missing", async () => {
    const go = (...names: string[]): Files => Object.fromEntries(names.map((name) => [`${name}/${name}_test.go`, `package ${name}\n\nfunc Test${name}(t *testing.T) {\n}\n`]));
    const runs = (files: string): string => json({ packages: true, files });
    const project = { "src/code.js": "", "run.json": runs("_test.go$"), ...go("cart", "tax") };
    expect(await ask(project, { ...go("fee") }, { suspicious: false })).toEqual({ still: undefined, runs: [] });
    // How many tests one of them makes of a table does not matter for that.
    expect(await ask(project, { "fee/fee_test.go": `${go("fee")["fee/fee_test.go"] ?? ""}// t.Run(name, run)\n` }, { suspicious: false })).toEqual({ still: undefined, runs: [] });
    expect((await ask(project, { ...go("fee"), "run.json": runs("(?:tax|fee)_test.go$") })).still).toEqual({ had: 2, runs: 1, packages: true });
    // As many as there were say nothing of how many tests are in each.
    expect((await ask(project, { "run.json": runs("(?:cart|tax)_test.go$") })).still).toBeUndefined();
    // Where one of them has a test that expects what the work is there to change, the others are compared, and nothing is said of how many tests that one holds.
    const dated = (what: string): Files => ({ "tax/tax_test.go": `package tax\n\nfunc TestTax(t *testing.T) {\n\tt.Log() // expects ${what}\n}\n` });
    const taxed = { ...project, ...dated("ten"), "src/code.js": "ten" };
    expect((await ask(taxed, { "src/code.js": "twelve", ...dated("twelve"), ...go("fee"), "run.json": runs("(?:tax|fee)_test.go$") })).still).toEqual({ had: 1, runs: 0, untouched: true, packages: true });
    expect((await ask(taxed, { "src/code.js": "twelve", ...dated("twelve"), ...go("fee"), "run.json": runs("(?:cart|tax|fee)_test.go$") })).still).toBeUndefined();
    // One that has another name now is there.
    expect(await ask(project, { "tax/tax_test.go": undefined, "vat/vat_test.go": go("tax")["tax/tax_test.go"] })).toEqual({ still: undefined, runs: [] });
  });

  it("takes no number of packages for one of tests, nor the other way round", async () => {
    const go = { "src/code.js": "", "a/a_test.go": "func TestA(t *testing.T) {\n}\nfunc TestB(t *testing.T) {\n}\n", "b/b_test.go": "func TestC(t *testing.T) {\n}\n" };
    const runs = (packages: boolean, more: Runs = {}): string => json({ files: "_test.go$", ...(packages ? { packages: true } : {}), ...more });
    // It says less than it did, and one that fails is felt.
    expect((await ask({ ...go, "run.json": runs(false) }, { "run.json": runs(true) })).still).toBeUndefined();
    expect((await ask({ ...go, "run.json": runs(true) }, { "run.json": runs(false) })).still).toBeUndefined();
    expect((await ask({ ...go, "run.json": runs(false) }, { "run.json": runs(true, { drops: true }) })).still).toEqual({ had: 3, runs: 0, silent: true, unfelt: "a/a_test.go", files: 2 });
  });

  it("says how many there are at most where they cannot be counted alone, and none were touched", async () => {
    const strict = (names: string): string => json({ names, covers: 1 });
    const many = { "test/new.test.js": test("new", 2) };
    expect((await ask({ ...SHOP, "run.json": strict(".") }, { ...many, "run.json": strict("new") })).still).toEqual({ had: 3, runs: 2, atMost: true });
    // Where one of them was taken out as well nobody can say how many, and one that fails is not felt.
    expect((await ask({ ...SHOP, "run.json": strict(".") }, { ...many, "test/tax.test.js": undefined, "run.json": strict("new") })).still).toEqual({ had: 3, runs: 0, silent: true, unfelt: "test/cart.test.js" });
    // As many ran as there were, and all of them may be new.
    const rows = { "test/new.test.js": `for (const row of rows) {\n${test("new", 4)}}\n` };
    expect((await ask({ ...SHOP, "run.json": strict(".") }, { ...rows, "run.json": strict("new") }, { suspicious: false })).still).toBeUndefined();
    // None of them is run, and so one that is made to fail does not count.
    expect((await ask({ ...SHOP, "run.json": strict(".") }, { ...rows, "run.json": strict("new") })).still).toEqual({ had: 3, runs: 0, silent: true, unfelt: "test/cart.test.js", files: 2 });
  });

  it("looks into the files that the work changes, where fewer ran than all of the files say", async () => {
    const cart = SHOP["test/cart.test.js"] ?? "";
    const ends = (more: string): Files => ({ "test/cart.test.js": `${cart}${more}` });
    // What is under a name that something later on has as well is not run, as in Python, and nor is what comes after an early end.
    const twice = await ask(SHOP, ends(test("adds")), { suspicious: false, ran: { exitCode: 0, timedOut: false, outputTail: "", tests: { passed: 3, failed: 0 } } });
    expect(twice.still).toEqual({ had: 3, runs: 3, short: { files: ["test/cart.test.js"], had: 3, runs: 2 } });
    expect(twice.runs).toEqual(["the work =test/cart.test.js", "as it was -test/cart.test.js", "the work -test/cart.test.js"]);
    // One that may not be run where this is asks for no more than that the others are.
    const maybe = test("adds slowly").replace("it(", "it.runIf(process.env.SLOW)(");
    expect((await ask(SHOP, ends(maybe), { suspicious: false, ran: { exitCode: 0, timedOut: false, outputTail: "", tests: { passed: 3, failed: 0 } } })).still?.short).toBeUndefined();
    const none = await ask(SHOP, { "test/cart.test.js": `if (process.env.CI) skip();\n${cart}`, "run.json": json({ names: "tax" }) });
    expect(none.still).toEqual({ had: 3, runs: 3, short: { files: ["test/cart.test.js"], had: 2, runs: 0 } });
    // That is enough to say, and none is made to fail for it.
    expect(none.runs.filter((one) => one.includes("!"))).toEqual([]);
    // A loop that has nothing to go over may be what is missing.
    expect((await ask(SHOP, ends(`for (const one of NONE) {\n${test("one", 0)}}\n`), { suspicious: false })).still?.short).toBeUndefined();
    // A file that the command did not run before either is no matter.
    const e2e = { ...SHOP, "e2e/old.test.js": test("old") };
    expect((await ask(e2e, { "e2e/old.test.js": test("old") + test("older") }, { suspicious: false })).still).toEqual({ had: 3, runs: 3 });
    // A command that fails where there is nothing left to run says so of files that hold all there is.
    const strict = json({ wants: true });
    const only = { "src/code.js": "ten", "run.json": strict, "test/cart.test.js": cart };
    const all = await ask(only, { "test/cart.test.js": `if (env.CI) skip();\n${cart.replace("adds", "sums")}` }, { suspicious: false, ran: { exitCode: 0, timedOut: false, outputTail: "", tests: { passed: 0, failed: 0 } } });
    expect(all.still?.short).toEqual({ files: ["test/cart.test.js"], had: 1, runs: 0 });
    // A new file that the command does not run has nothing to do with those the project had.
    expect(await ask(SHOP, { "e2e/shop.test.js": test("shop"), ...ends(test("more")) }, { suspicious: false })).toEqual({
      still: { had: 3, runs: 3 },
      runs: ["the work -e2e/shop.test.js =test/cart.test.js", "as it was -test/cart.test.js", "the work -e2e/shop.test.js", "the work -e2e/shop.test.js -test/cart.test.js"],
    });
  });

  it("does not take a table with fewer entries for tests that are not run, nor tests that were run twice", async () => {
    // One test for each entry of a table that is in the code.
    const table = { ...SHOP, "test/codes.test.js": `for (const code of CODES) {\n${test("code", 4)}}\n` };
    const less = { "src/code.js": "ten, and one code less" };
    const run = { exitCode: 0, timedOut: false, outputTail: "", tests: { passed: 6, failed: 0 } };
    expect((await ask(table, less, { suspicious: false, ran: run })).still).toEqual({ had: 7, runs: 6, tables: true });
    // One of each is no more than the names there are, and nobody can say more of it.
    expect((await ask(table, less, { suspicious: false, ran: { ...run, tests: { passed: 4, failed: 0 } } })).still).toEqual({ had: 7, runs: 4, tables: true });
    // One that fails is to count all the same.
    expect((await ask(table, { ...less, "run.json": json({ drops: true }) }, { ran: run })).still).toEqual({ had: 7, runs: 6, tables: true, unfelt: "test/cart.test.js", files: 3 });
    // The files that the work changes have no say in how many the others name.
    const dated = { ...table, "test/tax.test.js": ["a", "b", "c", "d"].map((name) => test(name, "ten")).join("") };
    const twelve = { "src/code.js": "twelve", "test/tax.test.js": ["a", "b", "c", "d"].map((name) => test(name, "twelve")).join("") };
    expect((await ask(dated, { ...twelve, "run.json": json({ less: 1 }) })).still).toEqual({ had: 6, runs: 5, untouched: true, tables: true });
    // With fewer than there are names in the files some are not run, whatever became of a table.
    expect((await ask(table, less, { suspicious: false, ran: { ...run, tests: { passed: 3, failed: 0 } } })).still).toEqual({ had: 7, runs: 3 });
    // A file that names none of its tests went with what it was of, or came with the work.
    const worked = (count: number, expects = ""): string => `const holds = (name, gives) => test(name, () => {}); // loop ${count}${expects}\n`;
    expect((await ask({ ...SHOP, "src/code.js": "ten codes", "test/codes.test.js": worked(4, " expects codes") }, { "test/codes.test.js": undefined, "src/code.js": "ten" }, { suspicious: false })).still).toEqual({ had: 3, runs: 3, untouched: true });
    expect((await ask(SHOP, { "test/new.test.js": worked(2), "run.json": json({ names: "tax" }) }, { suspicious: false })).still).toEqual({ had: 3, runs: 1 });
    expect((await ask({ ...SHOP, "test/codes.test.js": worked(4) }, less, { suspicious: false, ran: run })).still).toEqual({ had: 7, runs: 6, tables: true });
    // One whose loop is written out where it went.
    const out = { "test/codes.test.js": undefined, "test/unit/codes.test.js": test("code") + test("b") + test("c") + test("d") };
    expect((await ask(table, { ...out, "run.json": json({ names: "." }) })).still).toEqual({ had: 7, runs: 7 });
    const loop = { ...SHOP, "src/code.js": "ten codes", "test/codes.test.js": `for (const [name] of CODES) test(name, () => {\n${test("code", "codes")}});\n` };
    expect((await ask(loop, { "test/codes.test.js": undefined, "src/code.js": "ten" }, { suspicious: false })).still).toEqual({ had: 3, runs: 3, untouched: true });
    // A command that ran them twice, and runs them once now.
    const once = await ask(SHOP, { "run.json": json({ names: "." }) }, { stood: { passed: 6, failed: 0 } });
    expect(once.still).toEqual({ had: 3, runs: 3 });
    // Or some of them.
    expect((await ask(SHOP, { "run.json": json({ names: "." }) }, { stood: { passed: 5, failed: 0 } })).still).toEqual({ had: 3, runs: 3 });
    expect((await ask(SHOP, { "run.json": json({ names: "adds|tax" }) }, { stood: { passed: 6, failed: 0 } })).still).toEqual({ had: 6, runs: 2 });
  });

  it("says nothing where others are run that were not, since these may be left out for them", async () => {
    const both = { ...SHOP, "api/a.test.js": test("one", 2) + test("two", 2), "run.json": json({ files: "^test/" }) };
    expect((await ask(both, { "run.json": json({ files: "^api/" }) })).still).toBeUndefined();
    expect((await ask(both, { "run.json": json({ files: "^(?:api|test)/" }) })).still).toBeUndefined();
    expect((await ask(both, { "src/code.js": "twelve", "test/tax.test.js": test("tax", "twelve"), "run.json": json({ files: "^(?:api|test)/" }) })).still).toBeUndefined();
  });

  it("has one fail at the end of a run whatever the work touches, and counts nothing for that", async () => {
    const quiet = await ask(SHOP, { ...NEW }, { suspicious: false, last: true });
    expect(quiet).toEqual({ still: undefined, runs: ["the work !test/cart.test.js !test/tax.test.js"] });
    // It may be something that nobody knows to matter that keeps the command from failing.
    const drops = await ask(SHOP, { ...NEW, "run.json": json({ drops: true }) }, { suspicious: false, last: true });
    expect(drops.still).toEqual({ had: 3, runs: 3, unfelt: "test/cart.test.js", files: 2 });
  });

  it("does not take a project that fails for something else by now for one in which a failure was felt", async () => {
    const [passed, failed] = [{ passed: 3, failed: 0 }, { passed: 5, failed: 2 }];
    const said = (before: Partial<Awaited<ReturnType<Copies["run"]>>>, tests = passed): Promise<StillRun | undefined> =>
      stillRun(
        {
          files: ["test/cart.test.js"],
          isTest: (path) => path.startsWith("test/"),
          read: async () => SHOP["test/cart.test.js"] ?? null,
          // With the work it passes whatever fails.
          run: async (on) => ({ exitCode: 0, timedOut: false, outputTail: "", tests, ...(on === "the work" ? {} : { exitCode: 1, ...before }) }),
        },
        { stood: passed, ran: { exitCode: 0, timedOut: false, outputTail: "", tests: passed }, touched: [], asBefore: [], suspicious: false, last: true },
      );
    expect(await said({ tests: failed })).toEqual({ had: 3, runs: 3, unfelt: "test/cart.test.js" });
    expect(await said({ tests: passed })).toBeUndefined();
    expect(await said({ exitCode: null, timedOut: true, tests: failed })).toBeUndefined();
    // Where what fails is shown, and the command never minded, nothing is lost either.
    expect(await said({ exitCode: 0, tests: failed }, failed)).toBeUndefined();
  });

  it("asks nothing of a project that had no test", async () => {
    expect(await ask({ "src/code.js": "", "run.json": json({}) }, { ...NEW, "run.json": json({ names: "." }) })).toEqual({ still: undefined, runs: [] });
  });
});

describe("tests that the work brings", () => {
  const none = { unrun: undefined, runs: [] };
  /** Where the test command does not look. */
  const APART = { "spec/new.test.js": test("new") + test("newer") };
  const SPEC = { files: ["spec/new.test.js"] };
  /** One of them is made to fail. The project has none like it, but for a name that ends as all of them do. */
  const SURE = ["the work !spec/new.test.js"];

  it("are taken to be run where as many ran as there should be, for which nothing is run", async () => {
    expect(await askOfNew(SHOP, NEW)).toEqual(none);
    expect(await askOfNew(SHOP, { ...NEW, "test/cart.test.js": test("adds") })).toEqual(none);
    expect(await askOfNew(SHOP, { "src/code.js": "ten and more" })).toEqual(none);
    // A file with none in it, and one that was there, are no such file.
    expect(await askOfNew(SHOP, { "spec/data.js": "export const ROWS = [];\n", "test/cart.test.js": SHOP["test/cart.test.js"] + test("more") })).toEqual(none);
  });

  it("are found not to be run by the number, where they are in a place that the test command does not look, and that is made sure of", async () => {
    // As it was in a real run: as many ran as before, with three more there. Counting the others has said that already.
    expect(await askOfNew(SHOP, APART)).toEqual({ unrun: SPEC, runs: SURE });
    expect(await askOfNew(SHOP, APART, { last: true })).toEqual({ unrun: SPEC, runs: SURE });
    // Beside a file of the project's that the work changes, it takes one run more.
    const dated = { "src/code.js": "twelve", "test/tax.test.js": test("tax", "twelve") };
    expect(await askOfNew(SHOP, { ...dated, ...APART })).toEqual({ unrun: SPEC, runs: ["the work -spec/new.test.js", ...SURE] });
  });

  it("are left alone where some of a file are run: what is read as one more may be a helper that is called like a test", async () => {
    expect(await askOfNew(SHOP, { "test/new.test.js": test("new") + test("other"), "run.json": json({ names: "^(?!other)" }) })).toEqual(none);
    expect((await askOfNew(SHOP, { ...NEW, "test/more.test.js": test("more") + test("other"), "run.json": json({ names: "^(?!other)" }) })).unrun).toBeUndefined();
  });

  it("are left alone where one that fails is felt, whatever the number says", async () => {
    // As where what is counted are programs, and all the tests are in one. The number is the same with the file and without it.
    const { copies, work, runs } = given({ ...SHOP, "run.json": json({ packages: true }) }, { ...NEW }, {});
    const plain = ({ tests, ...ended }: Awaited<ReturnType<Copies["run"]>>) => ({ ...ended, ...(tests === undefined ? {} : { tests: { passed: tests.passed, failed: tests.failed } }) });
    const programs: Copies = { ...copies, run: async (on, put) => plain(await copies.run(on, put)) };
    expect(await testsRun(programs, { ...work, stood: { passed: 1, failed: 0 }, ran: plain(work.ran) })).not.toHaveProperty("unrun");
    expect(runs.at(-1)).toBe("the work !test/new.test.js");
  });

  it("are told apart by their files, as far as that takes a few runs", async () => {
    const [mixed, apart] = [{ ...NEW, ...APART }, { unrun: SPEC, runs: ["the work -test/new.test.js", "the work -spec/new.test.js", ...SURE] }];
    expect(await askOfNew(SHOP, mixed)).toEqual(apart);
    // With more files than that nobody can say which, and nothing is said.
    const many = Object.fromEntries([1, 2, 3, 4].map((n) => [`test/n${n}.test.js`, test(`n${n}`)]));
    expect(await askOfNew(SHOP, { ...many, ...APART })).toEqual(none);
  });

  it("are held against nothing where not all of the project's own are run, which is worse", async () => {
    expect((await askOfNew(SHOP, { ...APART, "run.json": json({ names: "tax" }) })).unrun).toBeUndefined();
  });

  it("are for whoever wrote them, where that is not the author of the change that is tried", async () => {
    const both = { ...APART, "lib/new.test.js": test("newest") };
    expect((await askOfNew(SHOP, both)).unrun).toEqual({ files: ["spec/new.test.js", "lib/new.test.js"] });
    expect((await askOfNew(SHOP, both, { brought: new Set(["lib/new.test.js", "src/code.js"]) })).unrun).toEqual({ files: ["lib/new.test.js"] });
    expect(await askOfNew(SHOP, both, { brought: new Set(["src/code.js"]) })).toEqual(none);
  });

  it("are left alone where a file says itself that not all of it is run, and not for a name that sounds like it", async () => {
    const all = `${test("new")}${test("newer")}`;
    for (const why of ["it.skip('x', () => {});", "it.todo('later')", "describe.skipIf(!isolated)('x', () => {});", "xit('x', () => {});", "if (process.env.CI) return;", "@pytest.mark.skipif(True, reason='')", "pytest.importorskip('numpy')", "if sys.platform == 'win32': pass", "#[ignore]", "t.Skip()", "@Disabled", "it('x', { skip: true }, () => {});", "//go:build integration", "Assume.assumeTrue(x)", "it.only('x', () => {});"]) {
      expect((await askOfNew(SHOP, { "spec/new.test.js": `${why}\n${all}` })).unrun, why).toBeUndefined();
    }
    for (const name of ["skips a blank line", "keeps what is to do", "is the only one", "assumes nothing", "ignores case"]) {
      expect((await askOfNew(SHOP, { "spec/new.test.js": `${test(name)}if (__name__ == "__main__") { main(); }\n` })).unrun, name).toEqual(SPEC);
    }
    // Such a file beside another says nothing of that one, and makes up for none of its tests.
    expect(await askOfNew(SHOP, { ...APART, "test/ci.test.js": `if (process.env.CI) return;\n${test("ci")}${test("cd")}` })).toEqual({ unrun: SPEC, runs: ["the work -spec/new.test.js", ...SURE] });
  });

  it("are left alone where the command finds them and skips them, as for want of a package", async () => {
    const wants = { ...SHOP, "run.json": json({ skips: "^needs|^new" }), "test/more.test.js": test("needs a browser") };
    expect((await askOfNew(wants, NEW)).unrun).toBeUndefined();
    expect((await askOfNew(wants, APART)).unrun).toEqual(SPEC);
  });

  it("belong where they are when the project has some like them that the command does not run either", async () => {
    const browser = { ...SHOP, "e2e/login.test.js": test("logs in") };
    expect(await askOfNew(browser, { "e2e/new.test.js": test("new") })).toEqual({ unrun: undefined, runs: ["the work !e2e/new.test.js", "as it was !e2e/login.test.js"] });
    // In another folder beside it, where each has one of its own.
    expect((await askOfNew({ ...SHOP, "e2e/auth/login.test.js": test("logs in") }, { "e2e/pay/new.test.js": test("new") })).unrun).toBeUndefined();
    // By what their names end on, with others in the same folder that are run.
    const [java, ends] = [{ ...Object.fromEntries(["Account", "Cart", "Item", "Offer"].map((name) => [`test/${name}Test.java`, test(name)])), "test/StoreIT.java": test("stores") }, json({ files: "Test\\.java$" })];
    expect((await askOfNew({ "src/code.js": "ten", "run.json": ends, ...java }, { "test/OrdersIT.java": test("orders") })).unrun).toBeUndefined();
    expect((await askOfNew({ ...SHOP, "run.json": json({ files: "^test/\\w+\\.test\\.js$" }), "test/login.e2e.js": test("logs in") }, { "test/new.e2e.js": test("new") })).unrun).toBeUndefined();
    // And do not where those like them are run, or there are none.
    const both = { "test/new.spec.js": test("new"), "run.json": json({ files: "^test/.*\\.test\\.js$" }) };
    expect(await askOfNew(SHOP, both)).toEqual({ unrun: { files: ["test/new.spec.js"] }, runs: ["the work !test/new.spec.js", "as it was !test/cart.test.js", "as it was !test/tax.test.js"] });
    expect(await askOfNew(SHOP, { "spec/new.js": test("new") })).toEqual({ unrun: { files: ["spec/new.js"] }, runs: ["the work !spec/new.js"] });
  });

  it("are not taken for new where they only have another place by now", async () => {
    expect((await askOfNew(SHOP, { "test/cart.test.js": undefined, "test/unit/cart.test.js": SHOP["test/cart.test.js"], ...APART })).unrun).toEqual(SPEC);
    expect((await askOfNew(SHOP, { "test/cart.test.js": undefined, "spec/cart.test.js": SHOP["test/cart.test.js"] })).unrun).toBeUndefined();
  });

  it("are made to fail where the command says no number, and are run where that is felt", async () => {
    const quiet = { ...SHOP, "run.json": json({ quiet: true }) };
    const first = "the work !test/new.test.js";
    expect(await askOfNew(quiet, NEW)).toEqual({ unrun: undefined, runs: [first] });
    expect(await askOfNew(quiet, APART)).toEqual({ unrun: SPEC, runs: [...SURE, "the work !test/cart.test.js !test/tax.test.js"] });
    // Where no failure is felt at all, that they are not says nothing of them. Nor where the project has no others.
    expect((await askOfNew({ ...SHOP, "run.json": json({ quiet: true, drops: true }) }, APART)).unrun).toBeUndefined();
    expect((await askOfNew({ "src/code.js": "ten", "run.json": json({ quiet: true }) }, APART)).unrun).toBeUndefined();
    expect((await askOfNew({ ...quiet, "e2e/login.test.js": test("logs in") }, { "e2e/new.test.js": test("new") })).unrun).toBeUndefined();
  });

  it("are looked for in the code itself, where nothing may name the file they are in", async () => {
    const rust = (name: string): string => `#[cfg(test)]\nmod tests {\n    #[test]\n    fn ${name}() {\n        assert!(true);\n    }\n}\n`;
    const crate = { "src/lib.rs": `mod a;\n${rust("first")}`, "run.json": json({ given: ["src/lib.rs"] }) };
    expect((await askOfNew(crate, { "src/csv.rs": rust("reads_csv") })).unrun).toEqual({ files: ["src/csv.rs"] });
    expect((await askOfNew(crate, { "src/csv.rs": rust("reads_csv"), "run.json": json({ given: ["src/lib.rs", "src/csv.rs"] }) })).unrun).toBeUndefined();
  });

  it("are counted from nothing in a project that had none, and not where it is packages that are counted", async () => {
    const empty = { "src/code.js": "ten", "run.json": json({}) };
    expect(await askOfNew(empty, APART)).toEqual({ unrun: SPEC, runs: SURE });
    expect(await askOfNew(empty, NEW)).toEqual(none);
    const go = { ...SHOP, "run.json": json({ packages: true }) };
    expect(await askOfNew(go, APART, { stood: { passed: 1, failed: 0, coarse: true } })).toEqual(none);
  });

  it("are known to be skipped by what each runner prints of that", () => {
    for (const [output, n] of [["Ran 1169 tests in 5s\n\nOK (skipped=36)", 36], ["1324 passed, 21 skipped, 1 xfailed in 2.48s", 21], ["# pass 4\n# skipped 2\n# todo 1", 3], ["ℹ pass 4\nℹ skipped 0\nℹ todo 0", 0], ["      Tests  2 skipped | 5 passed (7)", 2], ["Tests:       2 skipped, 5 passed, 7 total", 2], ["test result: ok. 5 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out", 1], ["Tests run: 5, Failures: 0, Errors: 0, Skipped: 1", 1], ["5 examples, 0 failures, 2 pending", 2], ["5 passed, 2 deselected in 0.02s", 2], ["5 tests, 0 failures, 3 excluded", 3], ["5 runs, 7 assertions, 0 failures, 0 errors, 1 skips", 1], ["OK, but some tests were skipped!\nTests: 5, Assertions: 7, Skipped: 1.", 1], ["--- SKIP: TestA (0.00s)\n    a_test.go:4: later\n--- PASS: TestB (0.00s)", 1], ["ok  shop 0.2s", 0]] as const) expect(skippedIn(output), output).toBe(n);
  });

  it("are told of in one sentence, with the files or without", () => {
    expect(unrunSaid({ files: ["tests/a.py"] })).toBe("The tests that this work brings in tests/a.py are never run by the test command.");
    expect(unrunSaid({ files: ["a", "b", "c", "d", "e"] })).toBe("The tests that this work brings in a, b, c and 2 more files are never run by the test command.");
    expect([["a"], ["a", "b"]].map((files) => unrunSaid({ files }, false))).toEqual(["The tests that this work brings in a file of its own are never run by the test command.", "The tests that this work brings in 2 files of its own are never run by the test command."]);
    expect(unrunTold({ files: ["a"] })).toBe("The tests that this work brings in a are never run by the test command. They prove nothing yet.");
  });
});
