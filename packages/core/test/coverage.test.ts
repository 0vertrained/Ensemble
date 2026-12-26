import { describe, expect, it } from "vitest";
import { demoScript, statedValues, unheldValues, unprovenValues, type RunEvent } from "../src/index.js";
import { runDemo } from "./helpers.js";

/** The scripted team's requirements, with what its first criterion states changed. */
const prdStating = (statement: string): object => {
  const prd = demoScript()["prd"]?.at(-1) as { acceptanceCriteria: { id: string; statement: string }[] };
  return { ...prd, acceptanceCriteria: prd.acceptanceCriteria.map((criterion) => (criterion.id === "AC-1" ? { ...criterion, statement } : criterion)) };
};
const sentBack = (events: readonly RunEvent[], kind: string): Extract<RunEvent, { type: "artifact.rejected" }>[] =>
  events.filter((event): event is Extract<RunEvent, { type: "artifact.rejected" }> => event.type === "artifact.rejected" && event.kind === kind);

describe("the values an acceptance criterion states", () => {
  it("are what it puts in single or double quotes", () => {
    // As a real model wrote it, in the run that got the fact right.
    expect(statedValues("The printed line contains the app name 'TaskList' and the current Node.js LTS release line '26'.")).toEqual(["TaskList", "26"]);
    expect(statedValues('With no tasks, list prints "No tasks yet." and nothing else.')).toEqual(["No tasks yet."]);
    expect(statedValues("slugify('Hello, World!') returns 'hello-world'.")).toEqual(["Hello, World!", "hello-world"]);
    // Curled quotes are quotes, and a message keeps the apostrophe it has inside double quotes.
    expect(statedValues("It prints ‘v26’ and then “It's done.”")).toEqual(["v26", "It's done."]);
    expect(statedValues('It prints "It\'s done." when the list is empty.')).toEqual(["It's done."]);
    // In the order the criterion gives them, whichever kind of quote each is in.
    expect(statedValues('First "one", then \'two\', then "three".')).toEqual(["one", "two", "three"]);
    // The same value twice is one value, and a criterion that quotes nothing states none.
    expect(statedValues("'v26' is printed, and 'v26' only.")).toEqual(["v26"]);
    expect(statedValues("truncate returns the input unchanged when it already fits the limit.")).toEqual([]);
  });

  it("are not what it puts in backticks, which mark a command, a path or a piece of code", () => {
    expect(statedValues("The `about` command prints exactly one line.")).toEqual([]);
    expect(statedValues("Everything still passes under `node --test`, and `src/cli.js` exports `run`.")).toEqual([]);
    // As the same model wrote it in the run that got the fact wrong: the value is in brackets, and its architect read it as an example.
    expect(statedValues("The output of the 'about' command contains the text 'TaskList' and the current Node.js LTS release line (v26).")).toEqual(["about", "TaskList"]);
  });

  it("are not the words between two things that are quoted", () => {
    // From the requirements and the requests of real runs, where a quotation mark was what the work was about.
    expect(statedValues("from_str for the input '\\'' returns the char ' with no error.")).toEqual(["\\"]);
    expect(statedValues("RON reads \'\'\' as the char \' and b\'\'\' as the byte \', though its grammar says otherwise.")).toEqual([]);
    expect(statedValues('"#![enable(implicit_some)][1]" gives line 2, column 12, and "#![enable(implicit_some)][2]" line 2, column 24.')).toEqual(["#![enable(implicit_some)][1]", "#![enable(implicit_some)][2]"]);
    // What follows such words is read, though their last mark is its first.
    expect(statedValues('It is written as \' and shown as "a \'b\' c".')).toEqual(["a 'b' c", "b"]);
    // A value may have a space at one end, where its quotes stand as quotes do.
    expect(statedValues("Each late task ends with ' (late)', and the parts are joined with '-- '.")).toEqual(["(late)", "--"]);
  });

  it("are found in a long text that is full of quotation marks without taking long", () => {
    const began = process.cpuUsage();
    for (const text of ["' ".repeat(200_000), "x' y".repeat(100_000), `"${"' ' ".repeat(100_000)}`, "instead of 'a' ".repeat(50_000)]) statedValues(text);
    const { user, system } = process.cpuUsage(began);
    expect((user + system) / 1000).toBeLessThan(5_000);
  });

  it("are not what the result is no longer to have", () => {
    expect(statedValues('Its message becomes "No such option \'--cat\'." instead of "No such option: --cat".')).toEqual(["No such option '--cat'.", "--cat"]);
    expect(statedValues("It prints 'one' rather than  'two', and 'three'.")).toEqual(["one", "three"]);
  });

  it("are not opened by an apostrophe inside a word", () => {
    expect(statedValues("The user's list isn't empty after the first add.")).toEqual([]);
    expect(statedValues("The users' list keeps its order, and the 'done' flag is kept.")).toEqual(["done"]);
    expect(statedValues("It's printed as 'fine' when it's done.")).toEqual(["fine"]);
    // Empty quotes, a quotation that runs over a line, and one too long to be a value state nothing.
    expect(statedValues("An empty title '' is refused.")).toEqual([]);
    expect(statedValues("It prints 'one\ntwo' on two lines.")).toEqual([]);
    expect(statedValues(`It prints '${"x".repeat(121)}'.`)).toEqual([]);
    expect(statedValues(`It prints '${"x".repeat(120)}'.`)).toEqual(["x".repeat(120)]);
  });
});

describe("holding the tests to the values the criteria state", () => {
  const criteria = [
    { id: "AC-1", statement: "When the user executes the 'about' command, the application prints exactly one line of text." },
    { id: "AC-2", statement: "The line contains the name 'TaskList' and the release line 'v26'." },
    { id: "AC-3", statement: "The line ends with a full stop." },
  ];
  /** What the tests' author is told to do about what is missing, after the lines that say what is. */
  const WHAT_TO_DO =
    "A test proves a criterion by holding the result to what the criterion states. Write each value above into a test that fails when the result does not have it. " +
    "Do not work a value out the way the code would: a test that computes its expectation as the code computes its answer passes whatever the code does. " +
    "A quoted word that only names something and is no part of the result, such as a command or a file, needs no test of its own: where that is all that is listed, send the same tests again.";

  it("finds nothing where every stated value is written out in a test", () => {
    const tests = [{ content: 'test("about", () => {\n  const line = run(["about"], createStore());\n  assert.ok(line.includes("TaskList"));\n  assert.ok(line.includes("v26"));\n});\n' }];
    expect(unprovenValues(criteria, tests)).toEqual([]);
    // Across files is as good as in one.
    expect(unprovenValues(criteria, [{ content: 'run(["about"]) // TaskList' }, { content: "v26" }])).toEqual([]);
  });

  it("names the criterion and the value when a test works it out the way the code does", () => {
    // What the tester of the first real run to get a fact wrong wrote: the expectation is computed as the code computes its answer.
    const mirrors = [
      {
        content:
          'test("about command contains TaskList and correct Node.js release line", () => {\n  const majorVersion = process.version.split(".")[0];\n  const result = run(["about"], createStore());\n' +
          '  assert.ok(result.includes("TaskList"));\n  assert.ok(result.includes(majorVersion));\n});\n',
      },
    ];
    expect(unprovenValues(criteria, mirrors)).toEqual(["AC-2 states 'v26', and no test has it written out.", WHAT_TO_DO]);
    // Two values of one criterion are named together, each criterion is spoken of once, and what to do is said once.
    expect(unprovenValues(criteria, [{ content: "nothing at all" }])).toEqual([
      "AC-1 states 'about', and no test has it written out.",
      "AC-2 states 'TaskList' and 'v26', and no test has them written out.",
      WHAT_TO_DO,
    ]);
    expect(unprovenValues([], mirrors)).toEqual([]);
    // The same finding, as it is kept for whoever reads about the work afterwards.
    expect(unheldValues(criteria, mirrors)).toEqual([{ criterion: "AC-2", values: ["v26"] }]);
    expect(unheldValues(criteria, [{ content: "about TaskList v26" }])).toEqual([]);
  });
});

describe("a value that a test writes out in its own way", () => {
  /** What a criterion states and these tests do not have. */
  const missing = (statement: string, ...tests: string[]): string[] =>
    unheldValues([{ id: "AC-1", statement }], tests.map((content) => ({ content }))).flatMap(({ values }) => values);

  // The criterion and the calls are a real model's, which was sent back for them twice in one run and once in the run before.
  const LEVELS = "When the 'add' command is used with '--priority high', '--priority normal', or '--priority low', the task is saved with that specific priority level.";
  const CALLS = `test("AC-2: add with priority flag saves specific level", () => {
  run(["add", "--priority", "high", "High Task"], store);
  run(["add", "--priority", "low", "Low Task"], storeLow);
  run(["add", "--priority", "normal", "Normal Task"], storeNormal);
});
`;

  it("may be a command whose words it passes one after another", () => {
    expect(missing(LEVELS, CALLS)).toEqual([]);
    // One that no test passes is still missed, and so is one whose words stand in two calls.
    expect(missing(LEVELS, CALLS.replace('"low"', "level"))).toEqual(["--priority low"]);
    expect(missing(LEVELS, CALLS.replace('"--priority", "low"', '"--priority"], store);\n  run(["low"'))).toEqual(["--priority low"]);
  });

  it.each([
    ["JavaScript, over several lines", 'run(\n  [\n    "add",\n    "Buy milk",\n    "--priority",\n    "high",\n  ],\n  store,\n);'],
    ["JavaScript, a word at a time", "run(['add', 'Buy', 'milk', '--priority', 'high'], store);"],
    ["JavaScript, as a shell takes it", "execSync('node src/cli.js add Buy milk --priority high');"],
    ["Python", 'result = runner.invoke(cli, ["add", "Buy milk", "--priority", "high"])'],
    ["Go", 'cmd := exec.Command("tasks", "add", "Buy milk", "--priority", "high")'],
    ["Rust", 'Command::cargo_bin("tasks")?\n    .arg("add")\n    .arg("Buy milk")\n    .args(["--priority", "high"])\n    .assert();'],
    ["Java", 'int code = commandLine.execute("add", "Buy milk", "--priority", "high");'],
  ])("is found in %s", (_, test) => {
    expect(missing("'add Buy milk --priority high' saves the task with that priority.", test)).toEqual([]);
    expect(missing("'add Buy milk --priority low' saves the task with that priority.", test)).toEqual(["add Buy milk --priority low"]);
  });

  it("is found without the quotes that a shell takes off, where its words are passed one after another", () => {
    const states = "'add \"Buy milk\" --priority high' saves the task with that priority.";
    expect(missing(states, 'run(["add", "Buy milk", "--priority", "high"], store);')).toEqual([]);
    // In one string they are part of what is said: a message that quotes a name is not one that does not.
    expect(missing(states, "execSync('node src/cli.js add Buy milk --priority high');")).toEqual(['add "Buy milk" --priority high']);
    expect(missing("It fails with \"No such command 'pause'.\"", 'assert.equal(message, "No such command pause.");')).toEqual(["No such command 'pause'."]);
  });

  it("is found however many spaces are around its words", () => {
    // As a real product owner wrote it, and as the tests of that run had it.
    const states = "'rename 2   Call Sam back' gives task 2 the title 'Call Sam back'.";
    expect(missing(states, 'run(["rename", "2", "  Call Sam back  "], store);')).toEqual([]);
    expect(missing(states, 'run(["rename", "2", "Call Sam back"], store);')).toEqual([]);
  });

  it("is found where PHP gives an option its value with an arrow", () => {
    expect(missing("'--priority high' saves the task with that priority.", "$tester->execute(['title' => 'Buy milk', '--priority' => 'high']);")).toEqual([]);
  });

  it("is not found where its words stand in another order, have one between them, or are parts of other words", () => {
    const states = "'--priority high' is accepted.";
    expect(missing(states, 'run(["add", "high", "--priority"], store);')).toEqual(["--priority high"]);
    expect(missing(states, 'run(["add", "--priority", "low", "high"], store);')).toEqual(["--priority high"]);
    expect(missing(states, 'run(["add", "--priority", "highest"], store);')).toEqual(["--priority high"]);
    expect(missing(states, 'run(["add", "--priority"], store); expect(level).toBe("high");')).toEqual(["--priority high"]);
  });

  it("is a command only as far as it goes: one that goes on is another", () => {
    const states = "'rename 2' without a title is an error.";
    expect(missing(states, 'run(["rename", "2", "Call Sam"], store);')).toEqual(["rename 2"]);
    expect(missing(states, 'run(["rename", "2", "Call Sam"], store);\nrun(["rename", "2"], store);')).toEqual([]);
    // After the name of the program it is the same command. An option is none, and may stand before other words.
    expect(missing(states, 'execFileSync("node", ["src/cli.js", "rename", "2"]);')).toEqual([]);
    expect(missing("'--priority high' is accepted.", 'parse(["--priority", "high", "Buy milk"]);')).toEqual([]);
  });

  it("is found whatever a string or a pattern needs a backslash for", () => {
    expect(missing('It prints "It\'s done." at the end.', "assert.equal(out, 'It\\'s done.');")).toEqual([]);
    expect(missing("It prints '[ ] 1 Buy milk (high)'.", "assert.match(out, /^\\[ \\] 1 Buy milk \\(high\\)$/m);")).toEqual([]);
    expect(missing("It fails with 'No task (7)'.", "assert.throws(run, { message: /No task \\(7\\)/ });")).toEqual([]);
    expect(missing("It fails with 'No task (7)'.", "assert.throws(run, { message: /No task \\(8\\)/ });")).toEqual(["No task (7)"]);
  });

  it("is looked for in a file of any length without delay", () => {
    const from = performance.now();
    for (const long of [`"a"${" ".repeat(100_000)}"b"`, `(${" ".repeat(100_000)}/x`, "\\'".repeat(200_000)]) expect(missing("'--priority high' is accepted.", long)).toHaveLength(1);
    expect(performance.now() - from).toBeLessThan(2_000);
  });
});

describe("a value that is a form with a blank in it", () => {
  const missing = (statement: string, ...tests: string[]): string[] =>
    unheldValues([{ id: "AC-1", statement }], tests.map((content) => ({ content }))).flatMap(({ values }) => values);

  it("is found where a test has what stands around the blank, as no test can have the blank itself", () => {
    // Each of these is how a real product owner wrote it, and how the tests of that run had it.
    expect(missing("The system replies 'Added [ID]: [title]'.", "assert.match(result, /^Added \\d+: Buy milk$/);")).toEqual([]);
    expect(missing("Each replies with the usual 'Added <id>: <title>' message.", 'assert.equal(run(["add", "A"], store), "Added 1: A");')).toEqual([]);
    expect(missing("A task is displayed as '[ ] [ID] [title] (due YYYY-MM-DD)'.", 'assert.ok(result.includes("[ ] 1 Buy milk (due 2025-12-25)"));')).toEqual([]);
    expect(missing("When running 'overdue YYYY-MM-DD', late tasks are listed.", 'const result = run(["overdue", "2025-01-01"], store);')).toEqual([]);
    expect(missing("Running undo replies 'Undid remove N'.", 'assert.equal(run(["undo"], store), "Undid remove 2");')).toEqual([]);
    expect(missing("It replies 'Added 1: ...' rather than 'Added ...'.", 'assert.equal(run(["add", "A"], store), "Added 1: A");')).toEqual([]);
    expect(missing("'rename [not-an-id] [title]' replies 'Not a task id: [not-an-id]'.", 'assert.throws(() => run(["rename", "abc", "Call Sam"], store), /Not a task id: abc/);')).toEqual([]);
    // And one that says how a time is written, one in braces, and one that a test fills in as it runs.
    expect(missing("The list starts with 'At HH:MM' and ends with '{count} left'.", "expect(lines[0]).toBe(\"At 09:30\");\nexpect(lines[1]).toBe(`${open.length} left`);")).toEqual([]);
  });

  it("is missed where a test has no more than a part of it, or nothing in the blank", () => {
    const states = "The system replies 'Added [ID]: [title]'.";
    for (const reply of ["Added 1", "Added 1: ", "Added: Buy milk", "1: Buy milk", "Buy milk: Added 1"]) expect(missing(states, `assert.equal(reply, "${reply}");`), reply).toEqual(["Added [ID]: [title]"]);
    // A blank is not filled by what stands on the next line, or in another string.
    expect(missing(states, 'assert.equal(reply, "Added 1\\n2: Buy milk");')).toEqual(["Added [ID]: [title]"]);
    expect(missing(states, 'assert.ok(reply.startsWith("Added ") && reply.includes(": Buy milk"));')).toEqual(["Added [ID]: [title]"]);
  });

  it("still shows what the first real run on the sample project never tested", () => {
    // Its tests stored tasks by calling the store, and ran the command with a level that is refused and with no other.
    const states = "When a task is added using 'add [title] --priority high', the task is saved with high priority. 'add [title] --priority urgent' is an error.";
    const tests = [
      "test('AC-2: add task with high priority', () => {\n  saveTask({ title: 'High Task' }, 'high');\n  assert.strictEqual(getTasks()[0].priority, 'high');\n});",
      "test('AC-5: CLI returns error for unsupported priority', () => {\n  execSync('node src/cli.js add \"Urgent Task\" --priority urgent');\n});",
    ];
    expect(missing(states, ...tests)).toEqual(["add [title] --priority high"]);
    expect(missing(states, ...tests, 'run(["add", "High Task", "--priority", "high"], store);')).toEqual([]);
  });

  it("is not found in what a test or a group of tests is called", () => {
    const states = "When running 'overdue YYYY-MM-DD', late tasks are listed.";
    const named = 'describe("the overdue command", () => {\n  test("overdue lists what is late", () => {\n    assert.equal(store.overdue("2026-12-15").length, 1);\n  });\n});';
    expect(missing(states, named)).toEqual(["overdue YYYY-MM-DD"]);
    expect(missing(states, named.replace("store.overdue(", 'run(["overdue", '))).toEqual([]);
    // A test that is called after a command takes nothing away from the command.
    expect(missing("'done 3' completes the task.", 'test("done", () => { run(["done", "3"], store); });')).toEqual([]);
  });

  it("is told apart from what is printed as it is written", () => {
    expect(missing("A done task is shown as '[x] 1 Buy milk'.", 'assert.equal(line, "[ ] 1 Buy milk");')).toEqual(["[x] 1 Buy milk"]);
    expect(missing("It logs '[ERROR] No such task'.", 'assert.equal(line, "Error: No such task");')).toEqual(["[ERROR] No such task"]);
    expect(missing("truncate('Hello, World!', 8) returns 'Hello...'.", 'assert.equal(truncate("Hello, World!", 8), shorten("Hello, World!"));')).toEqual(["Hello..."]);
    expect(missing("The page has '<h1>Tasks</h1>'.", 'assert.ok(page.includes("<h2>Tasks</h1>"));')).toEqual(["<h1>Tasks</h1>"]);
    expect(missing("It prints 'Usage: tasks add <title>'.", 'assert.equal(out, "Usage: tasks add TITLE");')).toEqual(["Usage: tasks add <title>"]);
    expect(missing("It is typed as 'Promise<string>'.", 'assert.equal(typed, "Promise<number>");')).toEqual(["Promise<string>"]);
    expect(missing("It asks 'Sure? [y/N]' first.", 'assert.equal(asked, "Sure? [y/n]");')).toEqual(["Sure? [y/N]"]);
    expect(missing("The entry '[3, 4]' is used as it is.", 'assert.equal(entry, "(3, 4)");')).toEqual(["[3, 4]"]);
    // Nothing but a blank says nothing to look for, and is looked for as it stands.
    expect(missing("The file has a section '[dependencies]'.", 'assert.equal(section, "[packages]");')).toEqual(["[dependencies]"]);
    expect(missing("The file has a section '[dependencies]'.", 'assert.equal(section, "[dependencies]");')).toEqual([]);
  });

  it("is put to the tests' author with what to do about the blank", () => {
    const [, what] = unprovenValues([{ id: "AC-1", statement: "'add [title] --priority high' saves the task." }], [{ content: "nothing at all" }]);
    expect(what).toContain("Where a value has a blank in it, as '[title]' is one, write it with the blank filled in. Do not work a value out");
    const [, plain] = unprovenValues([{ id: "AC-1", statement: "It prints '[x] 1 Buy milk' and '[title]'." }], [{ content: "nothing at all" }]);
    expect(plain).not.toContain("blank");
  });
});

describe("a tester whose tests leave out a value a criterion states", () => {
  it("is sent back once, told which value, and whatever comes back is taken", async () => {
    // The scripted tester does not have this value in its tests, and says the same thing however often it is asked.
    const { result, provider } = await runDemo({ script: { prd: [prdStating("slugify of 'Zebra Crossing' is 'zebra-crossing', with no punctuation.")] } });
    expect(result.status).toBe("succeeded");
    const back = sentBack(result.events, "test_suite");
    expect(back).toHaveLength(1);
    expect(back[0]?.errors[0]).toBe("AC-1 states 'Zebra Crossing' and 'zebra-crossing', and no test has them written out.");
    // It is told what to do, and that a word quoted only to name something needs nothing done.
    expect(back[0]?.errors[1]).toContain("Write each value above into a test that fails when the result does not have it.");
    expect(back[0]?.errors[1]).toContain("where that is all that is listed, send the same tests again");
    expect(back[0]?.errors).toHaveLength(2);
    // It is not a failed attempt: the tester is asked again as for the first time, shown its reply and what is missing.
    const asked = result.events.filter((event) => event.type === "agent.called" && event.kind === "test_suite");
    expect(asked.map((event) => (event.type === "agent.called" ? event.attempt : 0))).toEqual([1, 1]);
    const second = provider.requests.filter((request) => request.role === "qa")[1]?.prompt ?? "";
    expect(second).toContain("## Why it was rejected\nGo through each item below, change your previous reply wherever an item calls for it, and send the complete artifact again.\n- AC-1 states 'Zebra Crossing' and 'zebra-crossing'");
    // It is not told that the same reply will be turned down: for a word quoted only to name something, the same reply is the right one.
    expect(second).not.toContain("Sending the same reply again will be rejected again");
    // The check reads text and can be wrong, so it had its one say: the same tests were then taken, and run.
    expect(result.events.filter((event) => event.type === "artifact.accepted" && event.kind === "test_suite")).toHaveLength(1);
    expect(result.events.some((event) => event.type === "command.ran" && event.exitCode === 0)).toBe(true);
    // The tests passed, which says nothing about a value they leave out. So the pull request says it, from the harness.
    expect(result.pullRequest?.body).toContain("## Stated in the requirements and in no test\nThe harness looks in the tests for each value the requirements put in quotes.");
    expect(result.pullRequest?.body).toContain("\n- AC-1: 'Zebra Crossing' and 'zebra-crossing'\n");
  });

  it("is not sent back when its tests have the value written out", async () => {
    // "hello-world" is in the scripted tester's tests.
    const { result } = await runDemo({ script: { prd: [prdStating("slugify of a title with punctuation is 'hello-world'.")] } });
    expect(result.status).toBe("succeeded");
    expect(sentBack(result.events, "test_suite")).toEqual([]);
    expect(result.pullRequest?.body).not.toContain("in no test");
  });

  it("is not sent back when its tests pass a command word by word, or fill in the blank of a form", async () => {
    const suite = structuredClone(demoScript()["test_suite"]?.at(-1)) as { files: { content: string }[] };
    (suite.files[0] as { content: string }).content += `\ntest("the same from a list of words", () => {\n  assert.equal(["Hello", "World"].map(slugify).join("-"), "hello-world");\n});\n`;
    const statement = "slugify of 'Hello World' is 'hello-[word]', with no punctuation.";
    const { result } = await runDemo({ script: { prd: [prdStating(statement)], test_suite: [suite] } });
    expect(result.status).toBe("succeeded");
    expect(sentBack(result.events, "test_suite")).toEqual([]);
    expect(result.pullRequest?.body).not.toContain("in no test");
  });

  it("tells each seat the one rule: what the requirements state is what the result has to be", async () => {
    const { provider } = await runDemo();
    const told = (role: string): string => provider.requests.find((request) => request.role === role)?.prompt ?? "";
    expect(told("product_owner")).toContain("write that value in single quotes, and not in brackets or as an example: the design and the tests are held to what is quoted");
    expect(told("architect")).toContain("A value the requirements give in quotes is exact. Design the change so that the result has that value where the criterion says so");
    expect(told("architect")).toContain("do not take the value from somewhere it could come out different, such as the machine the code runs on");
    expect(told("reviewer")).toContain("the change has to produce exactly that value where the criterion says so");
    expect(told("reviewer")).toContain("breaks the criterion whatever the architecture says");
    expect(told("qa")).toContain("Never work an expected value out the way the code would: a test that computes its expectation as the code computes its answer passes whatever the code does.");
  });
});
