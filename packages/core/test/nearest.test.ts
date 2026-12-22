import { describe, expect, it } from "vitest";
import { calledAfter, nearestTests, sentencesOf, showNearest, testsMeant, type FileWrite, type NearTest, type ScriptedReply } from "../src/index.js";
import { CART_TEST, COUNT, OUTDATED, TOTAL, asked, cents, eurosScript, ofType, refused, runEuros, smallEurosScript, times } from "./euros.js";

/** A file of tests, each with a line that says what it expects. */
const file = (path: string, tests: Record<string, string>, uses = ""): FileWrite => ({
  path,
  content: `${uses}\n${Object.entries(tests).map(([name, line]) => `test("${name}", () => {\n  ${line}\n});\n`).join("\n")}`,
});
const names = (tests: readonly { name: string }[]): string[] => tests.map(({ name }) => name);

describe("the tests nearest to a change", () => {
  // The project of the first run with a real model, in short: what its architect was never shown.
  const tasklist = [
    file("test/cli.test.js", {
      "add prints the number of the task": 'assert.match(run("add", "Buy milk"), /Added 1/);',
      "list says so when there is nothing to show": 'assert.equal(run("list"), "No tasks.");',
      "done marks a task": 'assert.match(run("done", "1"), /Done/);',
    }, 'const cli = new URL("../src/cli.js", import.meta.url);'),
    file("test/store.test.js", { "keeps tasks between runs": "assert.equal(load().length, 2);", "gives each task the next number": "assert.equal(add('b').id, 2);" }, 'import { add, load } from "../src/store.js";'),
  ];

  it("are the ones that hold what a criterion or the design itself puts in quotes, whatever file it named", () => {
    const said = ["The test expects 'No tasks.' but AC-8 requires 'Nothing to do.'"];
    expect(nearestTests(tasklist, said, ["src/format.js"])[0]).toMatchObject({ path: "test/cli.test.js", name: "list says so when there is nothing to show", from: 6, to: 8, text: 'test("list says so when there is nothing to show", () => {\n  assert.equal(run("list"), "No tasks.");\n});' });
    // By words too, where nothing is in quotes.
    expect(names(nearestTests(tasklist, ["list says Nothing to do when there is nothing to show"], ["src/cli.js"]))[0]).toBe("list says so when there is nothing to show");
  });

  it("end with those that share nothing with what is asked for, where they are of the code that changes, and leave out any other", () => {
    expect(names(nearestTests(tasklist, ["done marks nothing"], ["src/cli.js"]))).toEqual(["done marks a task", "list says so when there is nothing to show", "add prints the number of the task"]);
    expect(nearestTests(tasklist, ["Zebra crossings"], ["src/pace.js"])).toEqual([]);
    expect(nearestTests([{ path: "test/helpers.js", content: "export const tasks = 1;\n" }], ["tasks"], [])).toEqual([]);
    expect(nearestTests([], ["tasks"], ["src/cli.js"])).toEqual([]);
  });

  it("come first from a file that is called after a changed one, then from one that uses it, then from any other", () => {
    const line = "assert.equal(shown(), 1);";
    const files = [
      file("test/a.test.js", { "a pace is shown": line }),
      file("test/b.test.js", { "a pace is shown too": line }, 'import { shown } from "../src/format.js";'),
      file("test/format.test.js", { "a pace is shown as well": line }),
    ];
    const near = nearestTests(files, ["Show the pace"], ["src/format.js"]);
    expect(near.map(({ path, ofChange }) => [path, ofChange])).toEqual([["test/format.test.js", true], ["test/b.test.js", true], ["test/a.test.js", false]]);
    // With nothing to go by but the words, they stand as they did.
    expect(nearestTests(files, ["Show the pace"], []).map(({ ofChange }) => ofChange)).toEqual([false, false, false]);
    // A document the change is made in makes no test near.
    expect(nearestTests([file("test/readme.test.js", { "a pace is shown": line })], ["Show the pace"], ["README.md"])[0]?.ofChange).toBe(false);
  });

  it.each([
    ["src/format.js", "test/format.test.js"],
    ["src/format.ts", "src/__tests__/format.spec.ts"],
    ["src/task-list.ts", "test/task_list.test.ts"],
    ["click/core.py", "tests/test_core.py"],
    ["command.go", "command_test.go"],
    ["lib/format.rb", "spec/format_spec.rb"],
    ["src/Format.java", "src/test/FormatTest.java"],
    ["src/Format.cs", "tests/FormatTests.cs"],
    ["src/store/index.js", "test/store.test.js"],
    ["pkg/store/__init__.py", "tests/test_store.py"],
    // A folder every project has says nothing, so there the file's own name does.
    ["src/main.js", "test/main.test.js"],
  ])("know %s by %s", (changed, test) => {
    expect(calledAfter(test, changed)).toBe(true);
  });

  it.each([
    ["src/format.js", "test/formatter.test.js"],
    ["src/contest.js", "test/con.test.js"],
    ["src/index.js", "test/store.test.js"],
    ["src/test.js", "test/spec.js"],
  ])("do not take %s for what %s is called after", (changed, test) => {
    expect(calledAfter(test, changed)).toBe(false);
  });

  const usedBy = (path: string, uses: string, changed: string): boolean | undefined =>
    nearestTests([{ path, content: `${uses}\n${path.endsWith(".py") ? "def test_pace():\n    assert pace()\n" : path.endsWith(".go") ? "func TestPace(t *testing.T) {\n}\n" : path.endsWith(".java") ? "@Test\nvoid pace() {\n}\n" : 'test("pace", () => {\n});\n'}` }], ["pace"], [changed])[0]?.ofChange;

  it.each([
    ["an import", "test/a.test.js", 'import { x } from "../src/format.js";', "src/format.js", true],
    ["an import without the ending", "test/a.test.ts", "import { x } from '../src/format';", "src/format.ts", true],
    ["an import of a folder", "test/a.test.ts", 'import { x } from "../src/store";', "src/store/index.ts", true],
    ["a path a program is started from", "test/a.test.js", 'const cli = path.join(root, "cli.js");', "src/cli.js", true],
    ["a module of Python's", "tests/test_a.py", "from click.core import Command", "src/click/core.py", true],
    ["a module of Python's, by its name", "tests/test_a.py", "from sqlparse import tokens", "sqlparse/tokens.py", true],
    ["a package of Go's", "cmd/a_test.go", "package cmd", "cmd/root.go", true],
    ["a class", "src/test/OtherTest.java", "Format format = new Format();", "src/main/Format.java", true],
    ["another package of Go's", "other/a_test.go", "package other", "cmd/root.go", false],
    ["a name taken from somewhere else", "test/a.test.js", 'import { format } from "node:util";', "src/format.js", false],
    ["the word in quotes, which may be anything", "test/a.test.js", 'git("checkout", "main");', "src/main.js", false],
    ["the word in the text of a test", "tests/test_a.py", "core = 1", "src/click/core.py", false],
    ["a name too short to tell", "test/other.test.js", 'import { x } from "../src/a.js";', "src/a.js", false],
  ])("tell what uses a changed file: %s", (_, path, uses, changed, used) => {
    expect(usedBy(path, uses, changed)).toBe(used);
  });

  it("weigh each sentence of a request by itself, so that a long one buries none", () => {
    expect(sentencesOf("Show the pace.\r\n\r\nWhen a list is empty, say 'Nothing to do.' Keep everything else as it is today: exactly so.\n\n- And sort it.")).toEqual([
      "Show the pace.",
      "When a list is empty, say 'Nothing to do.' Keep everything else as it is today: exactly so.",
      "- And sort it.",
    ]);
    const does = ["sorts cheap parcels before heavy ones", "groups late orders under their courier", "hides refunded invoices from customers", "rounds foreign prices upwards", "counts returned boxes twice", "prints long addresses across lines", "skips weekends and holidays", "names every missing warehouse"];
    const files = [
      file("test/report.test.js", { "a report": "assert.ok(report());", ...Object.fromEntries(does.map((one) => [one, "assert.ok(out());"])) }),
      file("test/list.test.js", { "an empty list says nothing is there": "assert.ok(list([]));" }),
    ];
    // One test has a word of every sentence but one, and answers none of them.
    const near = names(nearestTests(files, [...does.map((one) => `The report ${one}.`), "An empty list says that nothing is there."], []));
    expect(near).toHaveLength(10);
    expect(near.at(-1)).toBe("a report");
  });

  it("go by what is in quotes even where it is no word, and first by the quote that fewest of them hold", () => {
    const files = [file("test/a.test.js", { "add tells the number": 'assert.equal(add("Milk"), "=> 1");', "remove tells the number": 'assert.equal(remove(1), "=> 1");', "both work together": 'assert.equal(list(), "[ ] 1 Milk");' })];
    expect(names(nearestTests(files, ["The number is shown as '=> 1', and what is open as '[ ]'."], []))).toEqual(["both work together", "add tells the number", "remove tells the number"]);
  });
});

describe("the nearest tests, as a role is shown them", () => {
  const near = (path: string, name: string, from: number, text: string, more: Partial<NearTest> = {}): NearTest => ({ path, name, from, to: from + text.split("\n").length - 1, text, ofChange: false, ...more });

  it("are the first ones as they stand in their files, and more by name", () => {
    const tests = Array.from({ length: 34 }, (_, i) => near(`test/${i % 2 === 0 ? "a" : "b"}.test.js`, `test ${i}`, 10 * i + 1, `test("test ${i}", () => {\n  ok(${i});\n});`));
    const shown = showNearest(tests);
    expect(shown?.output.startsWith('The nearest first.\n\ntest/a.test.js, lines 1-3:\ntest("test 0", () => {\n  ok(0);\n});\n\ntest/b.test.js, lines 11-13:')).toBe(true);
    expect(shown?.output).toContain("ok(11);");
    expect(shown?.output).not.toContain("ok(12);");
    expect(shown?.output).toContain('More of them, by name only:\n- test/a.test.js: "test 12" (line 121), "test 14" (line 141),');
    // Thirty in all. What comes after is too far off to be worth its place.
    expect(shown?.output).toContain('"test 29" (line 291)');
    expect(shown?.output).not.toContain("test 30");
    expect(shown).toMatchObject({ tests: 30, files: ["test/a.test.js", "test/b.test.js"], ofChange: false });
    expect(names(shown?.whole ?? [])).toEqual(Array.from({ length: 12 }, (_, i) => `test ${i}`));
  });

  it("say where one is cut, and do not take it for one that was read", () => {
    const long = near("test/a.test.js", "long", 1, Array.from({ length: 50 }, (_, i) => `  line ${i};`).join("\n"), { ofChange: true });
    const shown = showNearest([long, near("test/a.test.js", "short", 60, "short")]);
    expect(shown?.output).toContain("  line 39;\n[cut: read the file for the rest]");
    expect(shown?.output).not.toContain("line 40;");
    expect(names(shown?.whole ?? [])).toEqual(["short"]);
    expect(shown?.ofChange).toBe(true);
  });

  it("stay within what may be shown, however long each is, and name the rest", () => {
    const tests = Array.from({ length: 12 }, (_, i) => near(`test/${i}.test.js`, `test ${i}`, 1, `${i}${"x".repeat(1_300)}`));
    const shown = showNearest(tests);
    expect(shown?.whole).toHaveLength(6);
    expect(shown?.tests).toBe(12);
    expect(shown?.output.length).toBeLessThan(9_000);
    expect(shown?.output).toContain('- test/11.test.js: "test 11" (line 1)');
  });

  it("show a test inside of another once, whichever is nearer", () => {
    const group = near("a_test.go", "TestList", 1, "func TestList() {\n  t.Run(\"empty\")\n}");
    const inside = near("a_test.go", "empty", 2, "  t.Run(\"empty\")");
    expect(names(showNearest([group, inside])?.whole ?? [])).toEqual(["TestList"]);
    expect(names(showNearest([inside, group])?.whole ?? [])).toEqual(["empty"]);
    // Another file's lines have nothing to do with it.
    expect(showNearest([group, { ...inside, path: "b_test.go" }])?.tests).toBe(2);
  });

  it("leave out what has been read, and are nothing when that is all of them", () => {
    const tests = [near("test/a.test.js", "a", 1, "a"), near("test/b.test.js", "b", 1, "b")];
    expect(names(showNearest(tests, new Set(["test/a.test.js"]))?.whole ?? [])).toEqual(["b"]);
    expect(showNearest(tests, new Set(["test/a.test.js", "test/b.test.js"]))).toBeUndefined();
    expect(showNearest([])).toBeUndefined();
  });
});

describe("a test somebody means", () => {
  const files = [
    file("test/cli.test.js", { "list says so": 'assert.equal(run("list"), "No tasks.");', "remove deletes a task": 'assert.equal(run("list"), "No tasks.");', "add": 'assert.ok("Added");' }),
    file("test/store.test.js", { "keeps them": 'assert.ok("Added");' }),
  ];

  it("is the one of that name, wherever it is", () => {
    expect(testsMeant(files, ["keeps them"], "It expects 'No tasks.'")).toMatchObject([{ path: "test/store.test.js", name: "keeps them" }]);
  });

  it("is one that holds what is said of it in quotes, going by the quote that fewest hold", () => {
    expect(names(testsMeant(files, ["shows nothing"], "It expects 'No tasks.' and the criterion says 'Nothing to do.'"))).toEqual(["list says so", "remove deletes a task"]);
    expect(names(testsMeant([...files, file("test/c.test.js", { "all of it": "ok('Added', 'No tasks.', 'Never')" })], ["x"], "It has 'Added', 'No tasks.' and 'Never'."))).toEqual(["all of it"]);
  });

  it("is none where nothing fits", () => {
    expect(testsMeant(files, ["shows nothing"], "It is wrong.")).toEqual([]);
    expect(testsMeant(files, ["shows nothing"], "It says 'a' and 'nowhere'.")).toEqual([]);
  });
});

describe("an architect that has not looked at the tests", () => {
  const [, design] = eurosScript()["architecture"] as [ScriptedReply, Record<string, unknown>];
  const read = (...paths: string[]): ScriptedReply => ({ use_tools: paths.map((path) => ({ tool: "read_file", path })) });
  const looked = (events: Parameters<typeof ofType>[0]): string[] => ofType(events, "tool.used").filter((e) => e.agent === "architect").map((e) => `${e.tool} ${e.target}`);

  it("is shown the ones nearest to its design, with the file it named wrongly and the code it had not read, all at once", async () => {
    // As the first run with a real model went: a guess at the file, from its name alone.
    const guess = { ...design, outdated: [{ ...OUTDATED, file: "test/money.test.js", tests: ["shows the total"], why: "The test expects 600 but AC-1 requires '6.00'." }] };
    const { result, provider, events, workspace } = await runEuros({ ...eurosScript(), architecture: [guess, design as ScriptedReply] });
    expect(result.status).toBe("succeeded");
    expect(times(provider, "architecture")).toBe(2);
    expect(refused(events, "architecture")).toHaveLength(1);
    const [why = ""] = refused(events, "architecture");
    expect(why).toContain("outdated names test/money.test.js, which is not a test file the project had before this work. The project's tests are in test/cart.test.js. Name the file the test is in, or leave it out.");
    expect(why).toContain("Your reply relies on src/cart.js, which you had not read.");
    expect(why).toContain('The project\'s tests nearest to this design are now under "What you have looked at so far".');
    expect(looked(events)).toEqual(["read_file src/cart.js", "find_tests the 2 tests nearest to the design"]);
    expect(ofType(events, "tool.used").find((e) => e.tool === "find_tests")).toMatchObject({ ok: true, found: ["test/cart.test.js"] });
    const { prompt } = asked(provider, "architecture");
    expect(prompt).toContain(`### the 2 tests nearest to the design\nThe nearest first.\n\ntest/cart.test.js, lines 7-9:\ntest("${TOTAL}", () => {\n  assert.equal(total(ITEMS), 600);\n});`);
    // So the owner reads it in the plan, and it is brought up to date before the code is written.
    expect(ofType(events, "approval.requested")[0]).toMatchObject({ outdated: 1 });
    expect(times(provider, "defect_report")).toBe(0);
    expect(await workspace.read("test/cart.test.js")).toContain('"6.00"');
  });

  it("is shown what fits what it said of a test, though nothing else in the request points there", async () => {
    const guess = { ...design, outdated: [{ ...OUTDATED, file: "test/money.test.js", tests: ["the notice"], why: "It expects 'free of charge', which is no longer so." }] };
    const notice = { path: "test/notice.test.js", content: 'test("a notice", () => {\n  assert.equal(shown(), "free of charge");\n});\n\ntest("another one", () => {\n  assert.equal(shown(), "elsewhere");\n});\n' };
    const { provider, events } = await runEuros({ ...eurosScript(), architecture: [guess, design as ScriptedReply] }, { workspace: await cents([notice]) });
    expect(refused(events, "architecture")[0]).toContain('What is said of it fits "a notice" in test/notice.test.js.');
    expect(asked(provider, "architecture").prompt).toContain('test/notice.test.js, lines 1-3:\ntest("a notice", () => {');
    expect(asked(provider, "architecture").prompt).not.toContain("another one");
  });

  it("is sent back for them once, and may say that none is out of date", async () => {
    const without = { ...design, outdated: [] };
    const { provider, events } = await runEuros({ ...eurosScript([]), architecture: [read("src/cart.js"), without] }, { config: { limits: { testRounds: 0 } } });
    expect(times(provider, "architecture")).toBe(3);
    expect(refused(events, "architecture")).toHaveLength(1);
    expect(refused(events, "architecture")[0]).not.toContain("which you had not read");
    expect(asked(provider, "architecture").prompt).not.toContain("Sending the same reply again will be rejected again");
    expect(ofType(events, "approval.requested")[0]).not.toHaveProperty("outdated");
  });

  it("is not sent back for them when it has opened tests by itself, or when none uses what it changes", async () => {
    const more = { path: "test/count.test.js", content: CART_TEST.replace(TOTAL, "a total of cents") };
    const own = await runEuros({ ...eurosScript([]), architecture: [read("src/cart.js", "test/cart.test.js"), { ...design, outdated: [] }] }, { workspace: await cents([more]), config: { limits: { testRounds: 0 } } });
    expect(refused(own.events, "architecture")).toEqual([]);
    expect(looked(own.events)).toEqual(["read_file src/cart.js", "read_file test/cart.test.js"]);

    // A design of one new file. A test of other code cannot be made untrue by it.
    const apart = { ...design, components: [{ name: "money", responsibility: "Write cents as euros", files: ["src/money.js"] }], interfaces: [{ file: "src/money.js", contract: "euros(cents: number): string" }], outdated: [] };
    const plan = { tasks: [{ id: "T-1", title: "Write euros", description: "Create euros.", files: ["src/money.js"], dependsOn: [], criteria: ["AC-1", "AC-2"] }] };
    const other = await runEuros({ ...eurosScript([]), architecture: [apart], task_plan: [plan] }, { config: { limits: { testRounds: 0 } } });
    expect(refused(other.events, "architecture")).toEqual([]);
    expect(looked(other.events)).toEqual([]);
    // Nor by one that a test there is called after, or that would stand in one package with it.
    const beside = [{ path: "test/money.test.js", content: CART_TEST.replace(TOTAL, "the total in euros") }];
    const after = await runEuros({ ...eurosScript([]), architecture: [apart], task_plan: [plan] }, { workspace: await cents(beside), config: { limits: { testRounds: 0 } } });
    expect(refused(after.events, "architecture")).toEqual([]);
  });

  it("need not have a file read for a test it was shown whole, and does for one it was not", async () => {
    const lines = Array.from({ length: 60 }, (_, i) => `  assert.equal(count(ITEMS), 3, "round ${i}");`).join("\n");
    const long = CART_TEST.replace("  assert.equal(total(ITEMS), 600);", `${lines}\n  assert.equal(total(ITEMS), 600);`);
    const { provider, events } = await runEuros({ ...eurosScript(), architecture: [read("src/cart.js"), { ...design, outdated: [] }, design as ScriptedReply] }, { workspace: await cents([{ path: "test/cart.test.js", content: long }]) });
    expect(refused(events, "architecture")).toHaveLength(2);
    expect(refused(events, "architecture")[1]).toContain("Your reply relies on test/cart.test.js, which you had not read.");
    expect(times(provider, "architecture")).toBe(4);
    expect(asked(provider, "architecture").prompt).toContain("assert.equal(total(ITEMS), 600);");
  });

  it("is shown the ones of a file it has seen only the beginning of, and not again those of one it has read", async () => {
    const sees = async (content: string): Promise<string[]> => {
      const { events } = await runEuros({ ...eurosScript([]), architecture: [read("test/cart.test.js"), { ...design, outdated: [] }] }, { workspace: await cents([{ path: "test/cart.test.js", content }]), config: { limits: { testRounds: 0 } } });
      return looked(events);
    };
    const far = CART_TEST.replace(`test("${TOTAL}"`, `${"// Later.\n".repeat(400)}test("${TOTAL}"`);
    expect(await sees(far)).toEqual(["read_file test/cart.test.js", "read_file src/cart.js", "find_tests the 2 tests nearest to the design"]);
    expect(await sees(CART_TEST)).toEqual(["read_file test/cart.test.js", "read_file src/cart.js"]);
  });

  it("is shown them on a small job too, whose developer changes them, and never where nobody can", async () => {
    const small = await runEuros({ ...smallEurosScript({ tests: ["test/euros.test.js"] }), architecture: [read("src/cart.js"), { ...design, tests: ["test/euros.test.js"], outdated: [] }, { ...design, tests: ["test/euros.test.js"] }] }, { config: { team: "sized" } });
    expect(small.result.status).toBe("succeeded");
    expect(looked(small.events)).toEqual(["read_file src/cart.js", "find_tests the 2 tests nearest to the design"]);
    const nobody = await runEuros({ ...eurosScript([]), architecture: [read("src/cart.js"), { ...design, outdated: [] }] }, { config: { without: ["qa"], limits: { testRounds: 0 } } });
    expect(looked(nobody.events)).toEqual(["read_file src/cart.js"]);
  });

  it("is not shown what may hold credentials", async () => {
    const secret = CART_TEST.replace(COUNT, "logs in with the key 600-secret");
    const { provider } = await runEuros({ ...eurosScript(), architecture: [read("src/cart.js"), { ...design, outdated: [] }, design as ScriptedReply] }, { workspace: await cents([{ path: "test/credentials.js", content: secret }]) });
    expect(asked(provider, "architecture").prompt).toContain(TOTAL);
    expect(asked(provider, "architecture").prompt).not.toContain("600-secret");
  });
});
