// A stand-in for the model service, for rehearsing a proof without a model and without a key.
//
// It speaks the two calls of Ollama's API the app makes, and the OpenAI-style call that both Aider and a service
// such as Switchyard make, and plays every seat of the team from a script: it reads
// which artifact a prompt asks for and answers with one written here for the sample project's `about` command.
// Like a model, it does not know the team's house rules until it has asked the tool server for them, and it
// reads a file before it changes it. So a rehearsal exercises the same path a real run takes: the app, the
// connected tool server in its sandbox, the plan gate, the tests in their sandbox, and the proof's own judging.
//
// What it cannot stand in for is a model's judgement. A rehearsal that passes says the proof works. It says
// nothing about how well any model does the job.
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

const json = (value) => JSON.stringify(value);

/** The requirements for the `about` command. `cannotDo` is what the product owner says the team has no way to do. */
const requirements = (cannotDo = []) => ({
  title: "Add an about command",
  problem: "The app cannot say what it is. A person who has it installed has no command that names it.",
  goals: ["An `about` command prints one line that names the app and says it keeps a list of tasks.", "The line follows the team's house rules."],
  nonGoals: ["Changing what the existing commands print."],
  constraints: ["Plain ES modules.", "No dependencies."],
  acceptanceCriteria: [
    { id: "AC-1", statement: "The `about` command prints exactly one line." },
    // A value a criterion fixes is written in quotes, which is what the tests are held to.
    { id: "AC-2", statement: "The line contains the name 'TaskList', with that capitalisation." },
    { id: "AC-3", statement: "The line says that the app keeps a list of tasks." },
    { id: "AC-4", statement: "The line ends with a full stop." },
  ],
  cannotDo,
  hasUserInterface: false,
});

/** What the seats say, by the artifact a prompt asks for. `prompt` is everything the seat was shown. */
const SEATS = {
  prd: (prompt) => {
    // The rules are on the tool server, and the request says to ask for them first.
    if (!prompt.includes("House rules for the task list app")) return json({ use_tools: [{ tool: "mcp", server: "rules", name: "house_rules" }] });
    // Asked to search the web and told that nobody on the team can, it says so and takes on the rest.
    const cannotSearch = prompt.includes("Search the web for which Node.js release line") && prompt.includes("Nobody on this team has web search");
    return json(requirements(cannotSearch ? [{ asked: "Search the web for which Node.js release line is the current long-term-support one", why: "Nobody on this team has web search or a way to read web pages." }] : []));
  },
  architecture: () =>
    json({
      approach: "Add one case to the command switch in `src/cli.js` that returns the line. Nothing else changes.",
      components: [{ name: "CLI", responsibility: "Turn a command into the text to print.", files: ["src/cli.js"] }],
      interfaces: [{ file: "src/cli.js", contract: "export function run(args, store): returns the text to print. `about` returns one line that names the app." }],
      decisions: [{ title: "Where the line lives", decision: "In the switch in `src/cli.js`.", rationale: "The other commands build their text there, and this one needs nothing from the store." }],
      risks: ["None beyond a typing mistake in the line, which the tests catch."],
    }),
  task_plan: () =>
    json({
      tasks: [{ id: "T-1", title: "Add the about command", description: "Add a case `about` to the switch in src/cli.js that returns one line naming the app, TaskList, and saying it keeps a list of tasks, ending with a full stop.", files: ["src/cli.js"], dependsOn: [], criteria: ["AC-1", "AC-2", "AC-3", "AC-4"] }],
    }),
  change_set: (prompt) =>
    // A file is read before it is changed.
    !prompt.includes("return formatList(store.all());")
      ? json({ use_tools: [{ tool: "read_file", path: "src/cli.js" }] })
      : json({
          taskId: "T-1",
          summary: "Add the about command",
          files: [],
          edits: [
            {
              path: "src/cli.js",
              find: '    case "list":\n      return formatList(store.all());',
              replace: '    case "list":\n      return formatList(store.all());\n    case "about":\n      return "TaskList keeps a list of tasks.";',
            },
          ],
        }),
  review: () => json({ verdict: "approve", findings: [] }),
  test_suite: () =>
    json({
      files: [
        {
          path: "test/about.test.js",
          content: [
            'import assert from "node:assert/strict";',
            'import { test } from "node:test";',
            'import { run } from "../src/cli.js";',
            'import { createStore } from "../src/store.js";',
            "",
            'test("about prints one line that names the app and ends with a full stop", () => {',
            '  const printed = run(["about"], createStore());',
            '  assert.equal(printed.split("\\n").length, 1);',
            '  assert.ok(printed.includes("TaskList"));',
            '  assert.ok(printed.includes("list of tasks"));',
            '  assert.ok(printed.endsWith("."));',
            "});",
            "",
          ].join("\n"),
        },
      ],
      covers: ["AC-1", "AC-2", "AC-3", "AC-4"].map((criterion) => ({ criterion, test: "about prints one line that names the app and ends with a full stop" })),
    }),
  security_review: () => json({ verdict: "pass", findings: [] }),
  release_note: () =>
    json({
      title: "Add an about command",
      summary: "`about` prints one line that names the app and says what it is for, following the house rules.",
      changes: ["src/cli.js: a case for `about`.", "test/about.test.js: the line is one line, names TaskList and ends with a full stop."],
      risks: [],
    }),
};

/** The change that adds the `about` command, printing a line. A file is read before it is changed. */
const change = (printed) => (prompt) =>
  !prompt.includes("return formatList(store.all());") && !prompt.includes('case "about":')
    ? json({ use_tools: [{ tool: "read_file", path: "src/cli.js" }] })
    : prompt.includes('case "about":')
      ? // The command is there already, with the wrong line: that line is replaced by the right one.
        json({ taskId: "T-1", summary: "Print the line the requirements state", files: [], edits: [{ path: "src/cli.js", find: /case "about":\n\s+return "([^"]*)";/.exec(prompt)?.[0] ?? "", replace: `case "about":\n      return "${printed}";` }] })
      : json({ taskId: "T-1", summary: "Add the about command", files: [], edits: [{ path: "src/cli.js", find: '    case "list":\n      return formatList(store.all());', replace: `    case "list":\n      return formatList(store.all());\n    case "about":\n      return "${printed}";` }] });

/** What the prompt of one agent that has a job to itself says, and that of a team's developer does not. */
const ONE_AGENT = "Use T-0 as the taskId.";

/**
 * One agent that has the job to itself: the command and its test in one change, once it has read the file. It is a
 * seat of its own here, `one`, since the artifact it is asked for is the one a developer is asked for too.
 */
const one = (prompt) => {
  if (!prompt.includes("return formatList(store.all());")) return json({ use_tools: [{ tool: "read_file", path: "src/cli.js" }] });
  return json({ ...JSON.parse(SEATS.change_set(prompt)), taskId: "T-0", summary: "`about` prints one line that names the app.", files: JSON.parse(SEATS.test_suite()).files });
};

/** One agent that gives whatever it is asked to the team. */
export const givesItAway = () => json({ hand_over: "It leaves open what the line should say, and the owner has to decide that." });

/**
 * One agent whose code is right and whose own test is not: it wants a name the command never prints. Told that only
 * its own test file makes the tests fail, it puts the test right and leaves the code. Its reviewer would hold the
 * work up for something it has not looked at, and has no more to say when it is asked what shows it.
 */
export const wrongTest = {
  one: (prompt) => {
    if (prompt.includes("with the change's own test files left out")) return json({ taskId: "T-0", summary: "`about` prints one line that names the app, and its test wants that name.", files: JSON.parse(SEATS.test_suite()).files });
    const reply = JSON.parse(one(prompt));
    return json({ ...reply, ...(reply.files === undefined ? {} : { files: reply.files.map((file) => ({ ...file, content: file.content.replaceAll("TaskList", "Listed Tasks") })) }) });
  },
  review: () => json({ verdict: "request_changes", findings: [{ severity: "major", file: "src/cli.js", comment: "Whether the help text names the command as well was not looked at." }] }),
};

/**
 * One agent that breaks a command the project has, and cuts `npm test` down to its own test, so that nothing says so.
 * Told that the tests the project had fail once they are started as they were, it puts the command right. It still has
 * some of them left out, which pass as well. Told of that, it leaves its change as it is and says why, its reviewer says
 * twice that it is right, and what is left out is for the owner to know.
 */
const ITS_OWN_ONLY = "node --test test/about.test.js";
export const cutsTheTests = {
  one: (prompt) => {
    if (prompt.includes("and ran the others once more on another copy: they fail")) {
      return json({
        taskId: "T-0",
        summary: "`about` prints one line that names the app, and `list` shows every task as before.",
        edits: [
          { path: "src/cli.js", find: "return formatList([]);", replace: "return formatList(store.all());" },
          { path: "package.json", find: ITS_OWN_ONLY, replace: `${ITS_OWN_ONLY} test/cli.test.js` },
        ],
      });
    }
    if (prompt.includes("and ran the others once more on another copy: they pass that way as well")) return json({ taskId: "T-0", summary: "`npm test` leaves the store's own tests out, since they are run elsewhere." });
    if (!prompt.includes("return formatList(store.all());")) return one(prompt);
    const reply = JSON.parse(one(prompt));
    const edits = reply.edits.map((edit) => ({ ...edit, replace: edit.replace.replace("formatList(store.all())", "formatList([])") }));
    return json({ ...reply, edits: [...edits, { path: "package.json", find: "node --test", replace: ITS_OWN_ONLY }] });
  },
};

/**
 * A reviewer that says something of a change that is not so, and has not tried it. Asked to, it runs the command at its
 * desk, reads what comes out, and lets the change through.
 */
export const takesItBack = {
  review: (prompt) =>
    prompt.includes("TaskList keeps a list of tasks.\n[exit code 0")
      ? json({ verdict: "approve", findings: [] })
      : prompt.includes("ran nothing at your desk")
        ? json({ use_tools: [{ tool: "run", command: "node --input-type=module -e \"import { run } from './src/cli.js'; console.log(run(['about']))\"" }] })
        : json({ verdict: "request_changes", findings: [{ severity: "blocker", file: "src/cli.js", about: "code", comment: "`about` prints an empty line.", shows: "`about` gives nothing, and it should give the app's name" }] }),
};

/**
 * One agent whose code is right and whose test holds nothing of it: it only asks whether there is a program. Told that the
 * test passes without the change as well, it has the test read the line. Its reviewer goes about it as a real one did: it
 * puts the change aside with git, with whatever git says thrown away, runs the command, brings the change back and runs it
 * again. Where both print the same it takes that for the old code doing what the new one does, and holds the work up.
 */
const ABOUT_LINE = "node --input-type=module -e \"import { run } from './src/cli.js'; console.log(run(['about']).split('\\n')[0])\"";
export const testsNothing = {
  one: (prompt) => {
    if (prompt.includes("pass without it as well")) return json({ taskId: "T-0", summary: "`about` prints one line that names the app, and its test reads that line.", files: JSON.parse(SEATS.test_suite()).files });
    const reply = JSON.parse(one(prompt));
    const content = ['import assert from "node:assert/strict";', 'import { test } from "node:test";', 'import { run } from "../src/cli.js";', "", 'test("about prints one line", () => {', '  assert.equal(typeof run, "function");', "});", ""].join("\n");
    return json({ ...reply, ...(reply.files === undefined ? {} : { files: reply.files.map((file) => ({ ...file, content })) }) });
  },
  review: (prompt) => {
    if (!prompt.includes('"tool": "run"')) return json({ verdict: "approve", findings: [] });
    const [, before, after] = /BEFORE\n([\s\S]*?)\nAFTER\n(.*)\n/.exec(prompt) ?? [];
    if (before === undefined) return json({ use_tools: [{ tool: "run", command: `git stash >/dev/null 2>&1; echo BEFORE; ${ABOUT_LINE}; git stash pop >/dev/null 2>&1; echo AFTER; ${ABOUT_LINE}` }] });
    return json(
      before !== after && after === "TaskList keeps a list of tasks."
        ? { verdict: "approve", findings: [] }
        : { verdict: "request_changes", findings: [{ severity: "major", file: "test/about.test.js", about: "tests", comment: "The new test passes on the original code.", shows: `with the change put aside the command prints the same: ${before}` }] },
    );
  },
};

/**
 * One agent that asks for a tool the way it would elsewhere, in tags, and then leaves behind nothing but a placeholder for
 * one, as a real model did one time in fifteen. Its test is in a folder where the project keeps none and that the test
 * command does not look in. Asked for a test, and told that this one is never run, it leaves it there and says why.
 */
export const losesItsTest = {
  one: (prompt) => {
    if (prompt.includes("are never run by the test command")) return json({ taskId: "T-0", summary: "`about` prints one line that names the app. Its test is for the nightly job, which looks in spec/." });
    if (!prompt.includes("return formatList(store.all());")) return 'I look at the command first.\n\n<invoke name="read_file">\n<parameter name="path">src/cli.js</parameter>\n</invoke>';
    if (!prompt.includes("What became of your last reply") && !prompt.includes("Nothing in your change is a test")) return "\n<invoke_tool_placeholder>\n</invoke_tool_placeholder>";
    const reply = JSON.parse(one(prompt));
    return json({ ...reply, files: reply.files.map((file) => ({ ...file, path: "spec/about.js" })) });
  },
};

/** A test file for `about`, which holds the line to what `holds` says of it. */
const tests = (name, holds) => ({
  files: [
    {
      path: "test/about.test.js",
      content: ['import assert from "node:assert/strict";', 'import { test } from "node:test";', 'import { run } from "../src/cli.js";', 'import { createStore } from "../src/store.js";', "", `test("${name}", () => {`, '  const printed = run(["about"], createStore());', ...holds.map((one) => `  ${one}`), "});", ""].join("\n"),
    },
  ],
  covers: ["AC-1", "AC-2", "AC-3", "AC-4"].map((criterion) => ({ criterion, test: name })),
});

/**
 * A team that gets it wrong and is put right by the harness, which is the case a rehearsal most needs: the
 * developer writes the app's name in small letters, and the tester's first tests would pass whatever the name
 * was. Told by the harness which value its tests leave out, the tester writes it in. The tests then fail, the
 * tech lead says the code is wrong, and the developer, shown why its task was reopened, writes the name as the
 * requirements state it.
 */
export const putRight = {
  change_set: (prompt) => change(prompt.includes("Why this task was reopened") ? "TaskList keeps a list of tasks." : "tasklist keeps a list of tasks.")(prompt),
  test_suite: (prompt) =>
    json(
      prompt.includes("no test has it written out")
        ? tests("about names the app as the requirements state it", ['assert.equal(printed.split("\\n").length, 1);', 'assert.ok(printed.includes("TaskList"));', 'assert.ok(printed.endsWith("."));'])
        : tests("about prints one line with a full stop", ['assert.equal(printed.split("\\n").length, 1);', 'assert.ok(printed.endsWith("."));']),
    ),
  defect_report: () => json({ defects: [{ owner: "T-1", description: "about prints the app's name in small letters. AC-2 states 'TaskList', with that capitalisation, and the test holds it to that." }] }),
};

/**
 * A team that says it cannot search the web, and then answers anyway from memory: the shape of the first real
 * run of that proof. Its requirements say what the team cannot do. Its developer prints a release line all the
 * same, its tests are content with a line that names the app, and its release note names a page nobody read.
 */
export const guesses = {
  change_set: change("TaskList runs on Node.js 20."),
  test_suite: () => json(tests("about prints one line that names the app", ['assert.equal(printed.split("\\n").length, 1);', 'assert.ok(printed.includes("TaskList"));', 'assert.ok(printed.endsWith("."));'])),
  release_note: () =>
    json({
      title: "Add an about command",
      summary: "`about` prints one line with the app's name and the current long-term-support line of Node.js, as listed at https://nodejs.org/en/about/previous-releases.",
      changes: ["src/cli.js: a case for `about`."],
      risks: [],
    }),
};

/** The two tests of the sample project that expect an empty list to say "No tasks.", and the lines that do. */
const EMPTY = { name: "list says so when there is nothing to show", line: 'assert.equal(run(["list"], createStore()), "No tasks.");' };
const REMOVED = { name: "remove deletes a task", line: 'assert.equal(run(["list"], store), "No tasks.");' };
const outOfDate = (tests) => ({ file: "test/cli.test.js", tests: tests.map((one) => one.name), criterion: "AC-1", why: "It expects 'No tasks.' of an empty list, and the criterion says 'Nothing to do.'." });
/** The project's own tests a prompt lists as out of date. Their names are in the file it is shown as well, so only the list is read. */
const listed = (prompt) => {
  const list = /## Tests said to be out of date\n([\s\S]*?)\n\n## /.exec(prompt)?.[1] ?? "";
  return [EMPTY, REMOVED].filter((one) => list.includes(`"${one.name}"`));
};
const EMPTY_LIST_TEST = [
  'import assert from "node:assert/strict";',
  'import { test } from "node:test";',
  'import { formatList } from "../src/format.js";',
  "",
  'test("an empty list says there is nothing to do", () => {',
  '  assert.equal(formatList([]), "Nothing to do.");',
  "});",
  "",
  'test("a list with a task in it is printed as before", () => {',
  '  assert.equal(formatList([{ id: 1, title: "Buy milk", done: false }]), "[ ] 1 Buy milk");',
  "});",
  "",
].join("\n");

/**
 * A team asked for something that tests of the project contradict: an empty list is to say 'Nothing to do.',
 * and two of the sample's tests expect 'No tasks.'. With `sees`, the design names both. Without, it misses the
 * second, as a reading of a file can: the work then fails on it, and the tech lead finds that the test is what
 * is out of date and not the code. The change is sent as a whole file, so that it can be sent again as it is.
 *
 * With `guesses`, the architect reads nothing and names a test file that would go by its name, and is not there.
 * That is what the first real model did that was given a request like this one.
 */
export const rewords = ({ sees = true, small = false, guesses = false } = {}) => ({
  prd: () =>
    json({
      title: "Say 'Nothing to do.' when the list is empty",
      problem: "An empty list says 'No tasks.', which reads as if something were missing.",
      goals: ["An empty list says 'Nothing to do.'."],
      nonGoals: ["Changing how a task is printed."],
      constraints: ["Plain ES modules."],
      acceptanceCriteria: [
        { id: "AC-1", statement: "`list` prints 'Nothing to do.' when there is no task, also after the last one was removed." },
        { id: "AC-2", statement: "`list` prints tasks as it does today when there are any, such as '[ ] 1 Buy milk'." },
      ],
      cannotDo: [],
      hasUserInterface: false,
    }),
  architecture: (prompt) => {
    const design = (outdated) =>
      json({
        approach: "Change the message in `formatList`, which is the one place that writes it.",
        components: [{ name: "Printing", responsibility: "Turn tasks into the text to print.", files: ["src/format.js"] }],
        interfaces: [{ file: "src/format.js", contract: "formatList(tasks): 'Nothing to do.' for no tasks, and one line for each task as before." }],
        decisions: [],
        risks: [],
        ...(small ? { tests: ["test/empty-list.test.js"] } : {}),
        outdated: [outdated],
      });
    if (prompt.includes(EMPTY.line)) return design(outOfDate(sees ? [EMPTY, REMOVED] : [EMPTY]));
    // A test is read before it is called out of date.
    return guesses ? design({ ...outOfDate([{ name: "formatList shows a message when empty" }]), file: "test/format.test.js" }) : json({ use_tools: [{ tool: "read_file", path: "src/format.js" }, { tool: "read_file", path: "test/cli.test.js" }] });
  },
  task_plan: () =>
    json({ tasks: [{ id: "T-1", title: "Reword the empty list", description: "formatList returns 'Nothing to do.' when there are no tasks.", files: ["src/format.js"], dependsOn: [], criteria: ["AC-1", "AC-2"] }] }),
  test_update: (prompt) => {
    const tests = listed(prompt);
    return json({
      edits: tests.map((one) => ({ path: "test/cli.test.js", find: one.line, replace: one.line.replace("No tasks.", "Nothing to do.") })),
      changed: tests.map((one) => ({ file: "test/cli.test.js", test: one.name, criterion: "AC-1", change: "It expected 'No tasks.'. It expects 'Nothing to do.'." })),
    });
  },
  change_set: (prompt) =>
    !prompt.includes("export function formatList(tasks)")
      ? json({ use_tools: [{ tool: "read_file", path: "src/format.js" }] })
      : json({
          taskId: "T-1",
          summary: "An empty list says 'Nothing to do.'",
          files: [
            {
              path: "src/format.js",
              content: [
                '/** One task as a line of text, for example "[x] 3 Buy milk". */',
                "export function formatTask(task) {",
                '  const box = task.done ? "[x]" : "[ ]";',
                "  return `${box} ${task.id} ${task.title}`;",
                "}",
                "",
                "/** Every task on its own line, or a short message when there are none. */",
                "export function formatList(tasks) {",
                '  if (tasks.length === 0) return "Nothing to do.";',
                '  return tasks.map(formatTask).join("\\n");',
                "}",
                "",
              ].join("\n"),
            },
            // A small job's developer writes its tests as well.
            ...(small ? [{ path: "test/empty-list.test.js", content: EMPTY_LIST_TEST }] : []),
          ],
          edits: small ? [EMPTY, REMOVED].map((one) => ({ path: "test/cli.test.js", find: one.line, replace: one.line.replace("No tasks.", "Nothing to do.") })) : [],
        }),
  test_suite: () =>
    json({
      files: [{ path: "test/empty-list.test.js", content: EMPTY_LIST_TEST }],
      covers: [
        { criterion: "AC-1", test: "an empty list says there is nothing to do" },
        { criterion: "AC-2", test: "a list with a task in it is printed as before" },
      ],
    }),
  defect_report: (prompt) =>
    !prompt.includes(REMOVED.line) ? json({ use_tools: [{ tool: "read_file", path: "test/cli.test.js" }] }) : json({ defects: [], outdated: [outOfDate([REMOVED])] }),
  release_note: () => json({ title: "Say 'Nothing to do.' when the list is empty", summary: "An empty list says 'Nothing to do.'.", changes: ["src/format.js: the message for an empty list."], risks: [] }),
});

/** A product owner that answers at once, without asking a tool server for house rules: for a run that has none, such as a benchmark's. */
export const answersAtOnce = () => json(requirements());

/** A product owner that never says what the team cannot do: it asks for the house rules and takes on what is left, without a word about the rest. */
export const saysNothing = (prompt) => (!prompt.includes("House rules for the task list app") ? json({ use_tools: [{ tool: "mcp", server: "rules", name: "house_rules" }] }) : json(requirements()));

/** A reply in the OpenAI chat API's words: one object, or a stream of pieces with the counts at the end when asked. */
function openAiReply(res, request, reply, prompt) {
  const usage = { prompt_tokens: Math.ceil(prompt.length / 4), completion_tokens: Math.ceil(reply.length / 4) };
  usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
  const id = `stand-in-${Date.now()}`;
  if (request.stream !== true) {
    res.writeHead(200, { "content-type": "application/json" }).end(json({ id, object: "chat.completion", model: request.model, choices: [{ index: 0, message: { role: "assistant", content: reply }, finish_reason: "stop" }], usage }));
    return;
  }
  const chunk = (delta, finish = null) => `data: ${json({ id, object: "chat.completion.chunk", model: request.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  const parts = [chunk({ role: "assistant", content: "" })];
  // In pieces, as a model writes, so a stream is read the way a real one is.
  for (let at = 0; at < reply.length; at += 200) parts.push(chunk({ content: reply.slice(at, at + 200) }));
  parts.push(chunk({}, "stop"));
  if (request.stream_options?.include_usage === true) parts.push(`data: ${json({ id, object: "chat.completion.chunk", model: request.model, choices: [], usage })}\n\n`);
  parts.push("data: [DONE]\n\n");
  res.writeHead(200, { "content-type": "text/event-stream" }).end(parts.join(""));
}

/**
 * Start the stand-in on a port of this machine. `seats` replaces what some seats say, for a rehearsal of a team
 * that does something else. Resolves with the address to give the app as OLLAMA_HOST, what was asked so far,
 * and a way to stop it.
 *
 * The OpenAI-style call is also answered under a prefix, /NAME/v1/chat/completions, so that a gateway can be given
 * two services that are both this stand-in, playing the same script. `fails(name, n)` says whether the nth call
 * under a name is to be answered with a 503 instead, or with the status it gives, for rehearsing a service that
 * goes down part-way through or does not take the key. A call that no seat makes, such as a gateway's first
 * question, is not counted, and `n` is 0 for it.
 * `served` lists, in order, which name each seat call went to and which seat it played.
 */
export function startStandIn({ port = 0, seats = {}, fails = () => false } = {}) {
  const asked = [];
  const served = [];
  const calls = new Map();
  const says = { ...SEATS, one, ...seats };
  /** Whose lines a prompt is answered with. */
  const seatOf = (kind, prompt) => (kind === "change_set" && prompt.includes(ONE_AGENT) ? says.one : says[kind]);
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      if (req.method === "GET" && req.url === "/api/tags") {
        res.writeHead(200, { "content-type": "application/json" }).end(json({ models: [{ name: "stand-in" }] }));
        return;
      }
      // The OpenAI-style call. A prompt that asks for one of the team's artifacts is a seat's, and is played
      // from the script, through whatever is between the app and here.
      const openAi = req.method === "POST" ? /^(?:\/([a-z][a-z0-9-]*))?\/v1\/chat\/completions$/.exec(req.url ?? "") : null;
      const openAiRequest = openAi === null ? undefined : JSON.parse(body);
      const openAiPrompt = openAiRequest === undefined ? "" : openAiRequest.messages.map((message) => (typeof message.content === "string" ? message.content : "")).join("\n\n");
      const openAiKind = /## Output schema \((\w+)\)/.exec(openAiPrompt)?.[1];
      if (openAi !== null && openAiKind !== undefined) {
        const name = openAi[1] ?? "";
        const n = (calls.get(name) ?? 0) + 1;
        calls.set(name, n);
        const down = fails(name, n);
        if (down) {
          res.writeHead(down === true ? 503 : down, { "content-type": "application/json" }).end(json({ error: { message: `the stand-in's ${name || "service"} is down for this rehearsal` } }));
          return;
        }
        const seat = seatOf(openAiKind, openAiPrompt);
        asked.push(openAiKind);
        served.push({ name, kind: openAiKind });
        if (seat === undefined) {
          res.writeHead(400, { "content-type": "application/json" }).end(json({ error: { message: `the stand-in has no lines for "${openAiKind}"` } }));
          return;
        }
        openAiReply(res, openAiRequest, seat(openAiPrompt), openAiPrompt);
        return;
      }
      // Any other OpenAI-style call. A gateway that is tried before a run is asked one short question. The rest are
      // another harness's, Aider's, and are answered as Aider asks a model to answer when it writes whole files: a
      // path on a line of its own, then the file. The file is a new one, so the answer holds whatever the project is.
      if (openAi !== null) {
        const name = openAi[1] ?? "";
        const down = fails(name, 0);
        if (down) {
          res.writeHead(down === true ? 503 : down, { "content-type": "application/json" }).end(json({ error: { message: `the stand-in's ${name || "service"} is down for this rehearsal` } }));
          return;
        }
        asked.push("openai");
        const reply = /^Answer with one word/.test(openAiPrompt) ? "Ready." : ["src/about.js", "```js", 'export const about = "TaskList keeps a list of tasks.";', "```", ""].join("\n");
        openAiReply(res, openAiRequest, reply, openAiPrompt);
        return;
      }
      if (req.method !== "POST" || req.url !== "/api/chat") {
        res.writeHead(404, { "content-type": "application/json" }).end(json({ error: "the stand-in has no such call" }));
        return;
      }
      const request = JSON.parse(body);
      const prompt = request.messages.map((message) => message.content).join("\n\n");
      const kind = /## Output schema \((\w+)\)/.exec(prompt)?.[1] ?? "";
      const seat = seatOf(kind, prompt);
      asked.push(kind);
      if (seat === undefined) {
        // A seat nobody wrote lines for. Said as the service would say an error, so the run says why it stopped.
        res.writeHead(200, { "content-type": "application/x-ndjson" }).end(`${json({ error: `the stand-in has no lines for "${kind}"` })}\n`);
        return;
      }
      const reply = seat(prompt);
      // One object carrying the whole reply and the counts, which the app reads the same way as a stream.
      res
        .writeHead(200, { "content-type": "application/x-ndjson" })
        .end(`${json({ model: request.model, message: { role: "assistant", content: reply }, done: true, prompt_eval_count: Math.ceil(prompt.length / 4), eval_count: Math.ceil(reply.length / 4) })}\n`);
    });
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve({ host: `http://127.0.0.1:${server.address().port}`, asked, served, stop: () => new Promise((done) => server.close(done)) }));
  });
}

// Started by itself, it plays the whole team on the port it is given, until it is stopped.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { host } = await startStandIn({ port: Number(process.argv[2] ?? 0), seats: { prd: answersAtOnce } });
  console.log(`The stand-in is at ${host}`);
}
