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
