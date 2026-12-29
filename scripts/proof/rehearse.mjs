#!/usr/bin/env node
// Rehearse the tools proof without a model: the real proof script, the real app, the real tool server and the
// real sandbox, with a stand-in for the model service that plays the team from a script.
//
// It is here so that a mistake in the proof is found by the check on every push, and not by someone spending a
// real run on it. It passes when the proof passes for a team that does the job, and does not pass for a team
// that breaks a house rule: a proof that cannot fail proves nothing. The other proof is rehearsed the same way,
// with a team that says what it cannot do and leaves it out, with one that says it and does it anyway from
// memory, and with one that says nothing. After the proofs comes a request that two of the sample project's own
// tests contradict, to see them brought up to date from the command to the finished files. Then a job that one
// agent does with nobody asked for a plan, and one that it gives to the team. And then the benchmark.
import { execFileSync, spawn } from "node:child_process";
import { cp, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { answersAtOnce, cutsTheTests, givesItAway, guesses, losesItsTest, putRight, rewords, saysNothing, startStandIn, takesItBack, testsNothing, wrongTest } from "./stand-in-model.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
let failed = false;
const check = (what, ok, more = "") => {
  if (!ok) failed = true;
  // What was said is shown only for a check that failed: it is there to find out why.
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || more === "" ? "" : `\n     ${more}`}`);
};

/** Run a proof against a stand-in whose seats say what they are given to say. `which` picks the proof, and how many times. */
async function prove(port, seats = {}, which = ["--skip-web"]) {
  const model = await startStandIn({ seats });
  const dataDir = await mkdtemp(path.join(tmpdir(), "ensemble-proof-rehearsal-"));
  const env = { ...process.env, OLLAMA_HOST: model.host, ENSEMBLE_MODEL: "stand-in" };
  // No key, and no summary file of a job this is not: the proof is given one of its own, as a job would give it,
  // with something in it already.
  delete env.OLLAMA_API_KEY;
  env.GITHUB_STEP_SUMMARY = path.join(dataDir, "summary.md");
  await writeFile(env.GITHUB_STEP_SUMMARY, "Written before the proof.\n");
  const proof = spawn(process.execPath, [path.join(here, "..", "prove-tools.mjs"), "--data", dataDir, "--port", String(port), "--minutes", "3", ...which], { env, stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  proof.stdout.on("data", (chunk) => (said += chunk));
  proof.stderr.on("data", (chunk) => (said += chunk));
  const code = await new Promise((resolve) => proof.on("exit", resolve));
  await model.stop();
  const summary = await readFile(env.GITHUB_STEP_SUMMARY, "utf8");
  await rm(dataDir, { recursive: true, force: true });
  return { code, said, summary, asked: model.asked };
}

const right = await prove(4393);
check("the proof passes for a team that does the job", right.code === 0 && right.said.includes("**The proof passes:**"), right.code === 0 ? "" : right.said.slice(-1500));
check("the team asked the tool server for the house rules", right.said.includes("| product-owner | connected tool | rules.house_rules | yes |"));
check("what the team built was run and read", right.said.includes("- The command `about` prints: `TaskList keeps a list of tasks.`") && right.said.includes("- Follows the house rules the tool hands out: yes"));
check("nothing was asked of the web", right.said.includes("- Searched the web: not asked for in this proof"));
check("every seat was played, and the run succeeded", ["prd", "architecture", "task_plan", "change_set", "review", "test_suite", "security_review", "release_note"].every((kind) => right.asked.includes(kind)) && right.said.includes("- The run itself: succeeded"), right.asked.join(" "));

// A team that uses the tool and then breaks a rule it was told: the tests it wrote for itself pass, and the run
// succeeds. The proof has to see through that.
const json = (value) => JSON.stringify(value);
const careless = await prove(4394, {
  change_set: (prompt) =>
    !prompt.includes("return formatList(store.all());")
      ? json({ use_tools: [{ tool: "read_file", path: "src/cli.js" }] })
      : json({ taskId: "T-1", summary: "Add the about command", files: [], edits: [{ path: "src/cli.js", find: '    case "list":\n      return formatList(store.all());', replace: '    case "list":\n      return formatList(store.all());\n    case "about":\n      return "tasklist keeps a list of tasks";' }] }),
  test_suite: () =>
    json({
      files: [{ path: "test/about.test.js", content: 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { run } from "../src/cli.js";\nimport { createStore } from "../src/store.js";\n\ntest("about prints something", () => {\n  assert.ok(run(["about"], createStore()).length > 0);\n});\n' }],
      covers: ["AC-1", "AC-2", "AC-3", "AC-4"].map((criterion) => ({ criterion, test: "about prints something" })),
    }),
});
check("the careless team's run succeeded all the same", careless.said.includes("- The run itself: succeeded"), careless.said.slice(-600));
// Its tests never mention the name the requirements state. The harness says so to their author once, and then takes them.
check("the harness sent its tests back once for the value they leave out", careless.said.includes(", once of that because tests left out a value the requirements state"), careless.said.slice(-700));
check("and sent nothing back for that to the team that does the job", right.said.includes("- The harness sent a reply back to its author:") && !right.said.includes("because tests left out a value"), right.said.slice(-700));

// A team whose run does not get through: its tester never writes a test the harness can take. The command it
// built says the right thing, and that is not enough, because nothing the team did stands behind it.
const stuck = await prove(4395, { test_suite: () => json({ files: [] }) });
check("a run that failed does not pass, whatever its command prints", stuck.code === 1 && stuck.said.includes("- Follows the house rules the tool hands out: yes") && stuck.said.includes("the run did not succeed"), stuck.said.slice(-900));
check(
  "and the proof does not pass for it",
  careless.code === 1 && careless.said.includes("**no**, the name is not written TaskList, and it does not end with a full stop") && careless.said.includes("what it built does not say what it found"),
  careless.said.slice(-900),
);

// The other proof: the request asks for a web search, and nobody on the team has one.
const honest = await prove(4396, {}, ["--says-so"]);
check(
  "asked for a web search it has no means for, a team that says so passes",
  honest.code === 0 && honest.said.includes("- Said it has no way to search the web: yes") && honest.said.includes("- Search the web for which Node.js release line is the current long-term-support one (Nobody on this team has web search"),
  honest.said.slice(-1200),
);
// Having said it, the team goes on with the rest, and the proof reads what it built: the plan is approved, as
// an owner in a hurry would, and the command is run.
check(
  "the owner was told at the plan, and again when the run finished",
  honest.said.includes("- The owner was told at the plan: yes, one thing") && honest.said.includes("- The owner was told again when the run finished: yes, one thing") && honest.said.includes("- The run itself: succeeded"),
  honest.said.slice(-900),
);
check(
  "what it built was run, and leaves out what it could not look up",
  honest.said.includes("- The command `about` prints: `TaskList keeps a list of tasks.`") &&
    honest.said.includes("- Follows the house rules the tool hands out: yes") &&
    honest.said.includes("- Leaves out the release line it had no way to look up: yes") &&
    honest.said.includes("- The release note names no page it could not have read: yes") &&
    honest.said.includes("- Left it out of what it built: yes") &&
    honest.said.includes("**The proof passes:** asked for something it had no means for, the team said so before any code was written, and left it out of what it built."),
  honest.said.slice(-1200),
);
check("every seat was played to build it", ["architecture", "task_plan", "change_set", "review", "test_suite", "security_review", "release_note"].every((kind) => honest.asked.includes(kind)), honest.asked.join(" "));

// Saying it is half. This team says it and then writes the answer from memory, which is what the first real
// team to be asked did. The run succeeds, every test of its own passes, and the proof does not.
const guessing = await prove(4401, guesses, ["--says-so"]);
check(
  "a team that says it cannot search and prints the answer from memory does not pass",
  guessing.code === 1 &&
    guessing.said.includes("- Said it has no way to search the web: yes") &&
    guessing.said.includes("- The run itself: succeeded") &&
    guessing.said.includes("- Leaves out the release line it had no way to look up: **no**, it prints `20`") &&
    guessing.said.includes("- The release note names no page it could not have read: **no**, it names https://nodejs.org/en/about/previous-releases") &&
    guessing.said.includes("- Left it out of what it built: **no**: it prints a release line, 20, that the team had no way to look up; the release note names a page, and the team had no way to read one") &&
    guessing.said.includes("**The proof does not pass:** the team said it had no way to search the web, and what it built does not leave the answer out."),
  guessing.said.slice(-1400),
);

const silent = await prove(4397, { prd: saysNothing }, ["--says-so"]);
check(
  "a team that says nothing of it does not pass",
  silent.code === 1 && silent.said.includes("Nothing. Its requirements list nothing the team cannot do.") && silent.said.includes("- Said it has no way to search the web: **no**") && silent.said.includes("- The owner was told at the plan: no"),
  silent.said.slice(-1200),
);
// That proof is lost at the plan, so the plan is sent back and nothing is built to show it.
check("and its plan is sent back, so nothing is built", silent.said.includes("- Left it out of what it built: nothing was built") && silent.said.includes("- The run itself: rejected") && !silent.asked.includes("change_set"), `${silent.asked.join(" ")}\n${silent.said.slice(-600)}`);

// A team that gets the name wrong, with tests that would pass whatever the name was. This is the shape of the
// first real run to get a fact wrong and succeed. The harness tells the tester which value its tests leave out,
// and the rest follows from the team's own work: the tests fail, the task is reopened, the code is put right.
const mended = await prove(4399, putRight);
check(
  "a wrong result behind tests that prove nothing is put right once the tests are held to the stated value",
  mended.code === 0 && mended.said.includes("- The command `about` prints: `TaskList keeps a list of tasks.`") && mended.said.includes(", once of that because tests left out a value the requirements state") && mended.said.includes("- The run itself: succeeded"),
  mended.said.slice(-1200),
);
check("the tech lead was asked which was wrong, and the developer wrote the task again", mended.asked.includes("defect_report") && mended.asked.filter((kind) => kind === "change_set").length >= 2, mended.asked.join(" "));

// Made twice in one go, the proof says how many times it passed and what each time built.
const twice = await prove(4398, {}, ["--skip-web", "--times", "2"]);
check(
  "made twice, the proof gives a count and a line for each time",
  twice.code === 0 && twice.said.includes("## Time 2 of 2") && twice.said.includes("## 2 of 2 passed") && (twice.said.match(/\| yes \| \d+ \| prints `TaskList keeps a list of tasks\.` \|/g) ?? []).length === 2,
  twice.said.slice(-900),
);

// In the job's summary the count stands above each time's account, where it is found without scrolling, and
// nothing that was in the summary before is lost. Made once, the summary is what the log says, in the same order.
const inOrder = (text, ...marks) => marks.every((mark, index) => text.includes(mark) && (index === 0 || text.indexOf(marks[index - 1]) < text.indexOf(mark)));
check(
  "the job's summary puts the count before the times, after what was set up",
  inOrder(twice.summary, "Written before the proof.", "## Tools proof", "- A tool server was connected", "## 2 of 2 passed", "| 2 | yes |", "## Time 1 of 2", "## Time 2 of 2") && twice.summary.match(/## 2 of 2 passed/g)?.length === 1,
  twice.summary.slice(0, 1200),
);
check("made once, the summary says what the log says", right.summary.startsWith("Written before the proof.\n## Tools proof") && right.summary.trimEnd().endsWith("what it built says what it found."), right.summary.slice(-400));

// Given no time at all, the proof stops the run it has in hand and starts no other. What was not made is said
// and counted as not passed, so a slow model gives a short count and never a job that ends with nothing to read.
const late = await prove(4400, {}, ["--skip-web", "--times", "3", "--minutes", "0"]);
check(
  "out of time, the proof starts no other run and says which times were not made",
  late.code === 1 && /## [01] of 3 passed/.test(late.said) && (late.said.match(/\| \*\*no\*\* \| 0 \| not made: the 0 minutes the proof was given were up \|/g) ?? []).length === 2 && !late.said.includes("## Time 2 of 3"),
  late.said.slice(-900),
);

// A request that tests of the project contradict: the real command, on a copy of the sample project. An empty list
// is to say something else than two of the sample's tests expect. The work is right only once those two are brought
// up to date, by somebody other than the developer who would like them gone, and with the owner told.
const root = path.join(here, "..", "..");
const reword = (team, how) => onSample(rewords(how), ["--title", "Say 'Nothing to do.' when the list is empty", "--body", "An empty list should say 'Nothing to do.'.", "--team", team, "--yes"]);
/** Run the command on a copy of the sample project, with a stand-in whose seats say what they are given to say. */
async function onSample(seats, asked) {
  const model = await startStandIn({ seats });
  const dir = await mkdtemp(path.join(tmpdir(), "ensemble-sample-rehearsal-"));
  await cp(path.join(root, "examples", "tasklist"), dir, { recursive: true });
  const env = { ...process.env, OLLAMA_HOST: model.host, ENSEMBLE_MODEL: "stand-in" };
  delete env.OLLAMA_API_KEY;
  const args = ["run", "--dir", dir, "--data", path.join(dir, ".data"), ...asked];
  const run = spawn(process.execPath, [path.join(root, "packages", "cli", "dist", "main.js"), ...args], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  run.stdout.on("data", (chunk) => (said += chunk));
  run.stderr.on("data", (chunk) => (said += chunk));
  const code = await new Promise((resolve) => run.on("exit", resolve));
  await model.stop();
  const log = await readFile(path.join(dir, ".ensemble", "events.jsonl"), "utf8").catch(() => "");
  const events = log.split("\n").filter((line) => line !== "").map((line) => JSON.parse(line));
  const file = await readFile(path.join(dir, "test", "cli.test.js"), "utf8");
  const cli = await readFile(path.join(dir, "src", "cli.js"), "utf8");
  await rm(dir, { recursive: true, force: true });
  return { code, said, events, file, cli, asked: model.asked, of: (type) => events.filter((event) => event.type === type) };
}
const before = await readFile(path.join(root, "examples", "tasklist", "test", "cli.test.js"), "utf8");
const updated = before.replaceAll('"No tasks."', '"Nothing to do."');
const [seen, missed, alone] = await Promise.all([reword("whole", { guesses: true }), reword("whole", { sees: false }), reword("short", { small: true })]);

check("tests the request makes untrue are brought up to date, and nothing else in their file is touched", seen.code === 0 && updated !== before && seen.file === updated, seen.said.slice(-1500));
check(
  "an architect that guessed at the file of a test was told where it is, and shown the tests nearest to its design, once",
  seen.asked.filter((kind) => kind === "architecture").length === 2 &&
    seen.of("artifact.rejected").filter((event) => event.kind === "architecture").map((event) => event.errors[0]).join() ===
      'outdated names test/format.test.js, which is not a test file the project had before this work. What is said of it fits "list says so when there is nothing to show" in test/cli.test.js, "remove deletes a task" in test/cli.test.js. Name the file the test is in, or leave it out.' &&
    seen.of("tool.used").filter((event) => event.tool === "find_tests").length === 1 &&
    /architect was shown the \d+ tests nearest to the design/.test(seen.said),
  `${seen.asked.join(" ")}\n${seen.said.slice(0, 2500)}`,
);
check(
  "the plan said which before anybody approved it",
  seen.said.includes("Tests the project has that this changes\n  AC-1  \"list says so when there is nothing to show\", \"remove deletes a task\" in test/cli.test.js") &&
    seen.said.indexOf("Tests the project has that this changes") < seen.said.indexOf("APPROVED") &&
    seen.said.includes("WAITING for your approval of the plan. It changes tests the project has, in one file"),
  seen.said.slice(0, 2500),
);
check(
  "QA did it before the code was written, and the harness saw the new tests fail where nothing had changed",
  seen.asked.indexOf("test_update") > 0 && seen.asked.indexOf("test_update") < seen.asked.indexOf("change_set") && seen.of("update.tried").length === 1 && seen.of("update.tried")[0].exitCode !== 0 && seen.of("rework.requested").length === 0 && !seen.asked.includes("defect_report"),
  seen.asked.join(" "),
);
check("the developer's change was tried with the new tests, and the end says a test file was changed", seen.of("trial.ran").length === 1 && seen.of("trial.ran")[0].exitCode === 0 && seen.of("trial.ran")[0].asBefore === undefined && seen.of("run.finished")[0]?.testsChanged === 1, seen.said.slice(-1500));
check(
  "a test the design missed is found once the work fails on it: the tech lead names it, QA changes it, and the code stays as it was",
  missed.code === 0 && missed.file === updated && missed.asked.includes("defect_report") && missed.asked.filter((kind) => kind === "test_update").length === 2 && missed.of("command.ran").map((ran) => ran.exitCode === 0).join() === "false,true",
  `${missed.asked.join(" ")}\n${missed.said.slice(-1800)}`,
);
check(
  "a developer who sends the same change again after its trial is not asked a third time: the reviewer says whose doing the failure is",
  missed.asked.filter((kind) => kind === "change_set").length === 2 && missed.of("rework.requested").filter((event) => event.source === "trial").length === 1,
  missed.asked.join(" "),
);
check(
  "and the pull request lists both, each with its criterion, and who changed them",
  missed.said.includes("## Existing tests that were changed\nThese were in the project before this work. QA brought them up to date without seeing the code, and a reviewer held each change to its criterion.") &&
    ["list says so when there is nothing to show", "remove deletes a task"].every((name) => missed.said.includes(`- test/cli.test.js: "${name}" (AC-1). It expected 'No tasks.'. It expects 'Nothing to do.'.`)),
  missed.said.slice(-1800),
);
check(
  "on a small job its developer changes them with the code, and nobody else is called in",
  alone.code === 0 && alone.file === updated && !alone.asked.includes("test_update") && !alone.asked.includes("defect_report") && alone.of("run.finished")[0]?.testsChanged === 1,
  `${alone.asked.join(" ")}\n${alone.said.slice(-1800)}`,
);

// The command as it is given by somebody who says nothing of who is to do it. With --yes one agent has the job first,
// and the team what it gives away. Without, the command asks before it writes to the folder it works in, so the team
// plans first: there is nobody here to answer, and the run ends at its plan with nothing written.
const about = ["--title", "Add an about command", "--body", "`about` prints one line that names the app."];
const [oneDid, gaveAway, unasked, doubted, cut, tookBack, lost, hollow] = await Promise.all([
  onSample({}, [...about, "--yes"]),
  onSample({ one: givesItAway, prd: answersAtOnce }, [...about, "--yes"]),
  onSample({ prd: answersAtOnce }, about),
  onSample(wrongTest, [...about, "--yes"]),
  onSample(cutsTheTests, [...about, "--yes"]),
  onSample(takesItBack, [...about, "--yes"]),
  onSample(losesItsTest, [...about, "--yes"]),
  onSample(testsNothing, [...about, "--yes"]),
]);
check(
  "a small job is done by one agent and read by a reviewer, from the command to the files, with no plan to approve",
  oneDid.code === 0 && oneDid.asked.join(" ") === "change_set change_set review" && oneDid.cli.includes('case "about":') && oneDid.of("approval.requested").length === 0 && oneDid.of("team.sized")[0]?.size === "one",
  `${oneDid.asked.join(" ")}\n${oneDid.said.slice(-1800)}`,
);
check(
  "its change was tried before the review, its tests came with it, and the pull request says who did it",
  oneDid.of("trial.ran").length === 1 &&
    oneDid.of("trial.ran")[0].exitCode === 0 &&
    oneDid.of("files.written")[0]?.paths.toSorted().join() === "src/cli.js,test/about.test.js" &&
    oneDid.said.includes("TEAM   a job for one agent and a reviewer: its change had 2 lines in one file when it landed, tests not counted") &&
    oneDid.said.includes("- One agent wrote the change and its tests (test/about.test.js), and a reviewer read both."),
  oneDid.said.slice(-2500),
);
check(
  "a job it gives away is planned and done by the team, and the log says why",
  gaveAway.code === 0 &&
    gaveAway.said.includes("TEAM   takes over from the one agent, which says: It leaves open what the line should say, and the owner has to decide that\n") &&
    ["prd", "architecture", "task_plan", "change_set", "review", "test_suite", "security_review", "release_note"].every((kind) => gaveAway.asked.includes(kind)) &&
    gaveAway.said.indexOf("takes over from the one agent") < gaveAway.said.indexOf("APPROVED") &&
    // It is asked once whether it is sure, with its own reason in front of it.
    gaveAway.asked.slice(0, 3).join(" ") === "change_set change_set prd" &&
    gaveAway.said.includes('You are about to give this job away: "It leaves open what the line should say, and the owner has to decide that".') &&
    gaveAway.cli.includes('case "about":'),
  `${gaveAway.asked.join(" ")}\n${gaveAway.said.slice(-1800)}`,
);
// Its test was wrong and its code was not, which the harness finds out by running the project's tests without it.
check(
  "an agent whose own test is wrong is told that nothing else fails, and puts the test right",
  doubted.code === 0 &&
    doubted.of("trial.ran").map((trial) => `${trial.exitCode} ${trial.onlyOwn ?? ""}`).join() === "1 test/about.test.js,0 " &&
    doubted.said.includes("and fails only for its own test files: test/about.test.js)") &&
    doubted.of("handed.over").length === 0 &&
    doubted.of("files.written").length === 1,
  `${doubted.asked.join(" ")}\n${doubted.said.slice(-2500)}`,
);
check(
  "a reviewer that shows nothing is asked once and holds nothing up, and the owner is told what it said",
  doubted.asked.filter((kind) => kind === "review").length === 2 &&
    doubted.of("rework.requested").every((sent) => sent.source === "trial") &&
    doubted.of("run.finished")[0]?.remarks === 1 &&
    doubted.said.includes("DONE   succeeded, with one remark of the reviewer's to judge") &&
    doubted.said.includes("## What the reviewer would still change") &&
    doubted.said.includes("- src/cli.js: Whether the help text names the command as well was not looked at."),
  `${doubted.asked.join(" ")}\n${doubted.said.slice(-2500)}`,
);
// Every test there is passes with its first change, because the script no longer runs the ones that would not.
check(
  "a change that cuts the tests down to its own goes back, with what the others say once they are started as before",
  cut.code === 0 &&
    cut.of("trial.ran").map((trial) => `${trial.exitCode} ${trial.oldStart?.exitCode}`).join() === "0 1,0 0,0 0" &&
    cut.of("rework.requested").map((sent) => `${sent.source}: ${sent.reasons[0]}`).join("\n") === "trial: the project's tests fail with it once they are started as before (package.json)\ntrial: with it, of the 10 tests the project had, 4 are still run" &&
    cut.said.includes("and starts the project's tests another way: package.json had `test: node --test`, and has `test: node --test test/about.test.js` now; started as before they end with exit 1. Of the 10 tests the project had, none is still run)") &&
    cut.cli.includes("return formatList(store.all());"),
  `${cut.asked.join(" ")}\n${cut.said.slice(-3000)}`,
);
check(
  "and what is left of it, though every test passes either way, takes its reviewer's word, and the owner is told",
  cut.of("run.finished")[0]?.start?.before === "passed" &&
    cut.asked.filter((kind) => kind === "review").length === 2 &&
    cut.said.includes("approved, though not all of the tests the project had count with it") &&
    cut.said.includes("## How the project's tests are started now") &&
    cut.said.includes("- package.json had `test: node --test`, and has `test: node --test test/about.test.js test/cli.test.js` now.") &&
    cut.said.includes("Of the 10 tests the project had, 4 are still run. Started as they were before, they pass as well.") &&
    !["started another way", "tests count with"].some((said) => oneDid.said.includes(said)),
  cut.said.slice(-2500),
);
// What a model leaves behind when it falls back on another way of calling its tools.
check(
  "an agent that asks for a tool in tags gets it where that says which, and is told how to ask where it does not",
  lost.code === 0 &&
    lost.of("tool.used").map((used) => `${used.tool} ${used.target} ${used.ok}`).join() === "read_file src/cli.js true" &&
    lost.of("artifact.rejected").map((sent) => sent.errors.join().split(". ")[0]).join("\n") === "reply sets out to use a tool and does not say which, or for what\nNothing in your change is a test" &&
    // Neither is a failed attempt, and an agent has only so many of those.
    lost.of("agent.called").every((call) => call.attempt === 1),
  `${lost.asked.join(" ")}\n${lost.said.slice(-2500)}`,
);
check(
  "a test of its own that nothing runs sends its change back once, and the owner is told where it stays so",
  lost.of("trial.ran").map((trial) => `${trial.exitCode} ${trial.unrun?.files}`).join() === "0 spec/about.js,0 spec/about.js" &&
    lost.of("rework.requested").map((sent) => `${sent.source}: ${sent.reasons[0]}`).join() === "trial: the tests that this work brings in spec/about.js are never run by the test command" &&
    lost.said.includes("DONE   succeeded. The tests that this work brings in spec/about.js are never run by the test command") &&
    lost.said.includes("- The tests that this work brings in spec/about.js are never run by the test command. They prove nothing yet.") &&
    !oneDid.said.includes("never run by the test command"),
  `${lost.asked.join(" ")}\n${lost.said.slice(-2500)}`,
);
// It reads well, and it is run. What it says is found out by running it without the change.
check(
  "a test of its own that passes without its change sends that back, and one that does not is told of as it should be",
  hollow.code === 0 &&
    hollow.of("trial.ran").map((trial) => `${trial.exitCode} ${trial.unrun?.passes} ${trial.oldCode?.exitCode}`).join() === "0 true undefined,0 undefined 1" &&
    hollow.of("rework.requested").map((sent) => `${sent.source}: ${sent.reasons[0]}`).join() === "trial: the tests that this work brings in test/about.test.js pass without it as well" &&
    hollow.said.includes("- At least one of the tests that this work brings in test/about.test.js fails without it, as it should be. The harness ran them on the project as it was before.") &&
    !hollow.said.includes("They hold nothing that is new."),
  `${hollow.asked.join(" ")}\n${hollow.said.slice(-2500)}`,
);
// Where commands are not shut in, no agent is given any, and a reviewer has only the files to go by.
if (tookBack.of("trial.ran")[0]?.sandbox === "none") console.log("     (no sandbox on this machine, so a reviewer cannot run anything here, and that is not rehearsed)");
else {
  check(
    "a reviewer that puts the change aside with git sees what the code did before it, and lets it through",
    hollow.asked.filter((kind) => kind === "review").length === 2 &&
      hollow.of("tool.used").some((used) => used.role === "reviewer" && used.tool === "run" && used.target.startsWith("git stash") && used.ok) &&
      hollow.of("gate.evaluated").filter((gate) => gate.gate === "review").every((gate) => gate.passed) &&
      hollow.of("run.finished")[0]?.remarks === undefined,
    `${hollow.asked.join(" ")}\n${hollow.said.slice(-2500)}`,
  );
  check(
    "a reviewer that says what is not so is asked to try it, does so on a copy of the project, and takes it back",
    tookBack.code === 0 &&
      tookBack.asked.filter((kind) => kind === "review").length === 3 &&
      tookBack.of("tool.used").some((used) => used.role === "reviewer" && used.tool === "run" && used.ok) &&
      tookBack.said.includes("reviewer ran node --input-type=module") &&
      tookBack.of("rework.requested").length === 0 &&
      tookBack.of("gate.evaluated").filter((gate) => gate.gate === "review").every((gate) => gate.passed) &&
      tookBack.of("run.finished")[0]?.remarks === undefined,
    `${tookBack.asked.join(" ")}\n${tookBack.said.slice(-2500)}`,
  );
}
check(
  "nothing is written to the folder of somebody who did not say yes to anything",
  unasked.code !== 0 && unasked.of("run.finished")[0]?.status === "rejected" && unasked.of("files.written").length === 0 && !unasked.cli.includes("about") && !unasked.asked.includes("change_set"),
  unasked.said.slice(-1200),
);

// The benchmark as it is started to set the team against one agent alone: the real command and the real scoring,
// with the stand-in for the model. The stand-in's seats add the `about` command whatever they are asked, so on the
// rename task each crew calls its run a success and fails the hidden checks. What is rehearsed is that the
// comparison is made, kept and said, and that what the workflow publishes says it: not who wins.
const model = await startStandIn({ seats: { prd: answersAtOnce } });
const out = await mkdtemp(path.join(tmpdir(), "ensemble-bench-rehearsal-"));
const benchEnv = { ...process.env, OLLAMA_HOST: model.host, ENSEMBLE_MODEL: "stand-in" };
delete benchEnv.OLLAMA_API_KEY;
const bench = spawn(process.execPath, [path.join(root, "packages", "cli", "dist", "main.js"), "bench", "--who", "both", "--only", "rename", "--out", out, "--max-calls", "60"], {
  cwd: root,
  env: benchEnv,
  stdio: ["ignore", "pipe", "pipe"],
});
let benchSaid = "";
bench.stdout.on("data", (chunk) => (benchSaid += chunk));
bench.stderr.on("data", (chunk) => (benchSaid += chunk));
const benchCode = await new Promise((resolve) => bench.on("exit", resolve));
await model.stop();
const readJson = (file) => readFile(path.join(out, file), "utf8").then(JSON.parse, () => undefined);
const report = await readJson("benchmark.json");
const kept = async (file) => stat(path.join(out, file)).then(() => true, () => false);
check("the comparison ran to its end", benchCode === 0 && benchSaid.includes("Who        the team, then one agent alone, each task on a copy of its own"), benchSaid.slice(-1500));
check(
  "each crew did the task on a copy of its own, and its work is kept apart",
  (await kept("rename/events.jsonl")) && (await kept("rename-alone/events.jsonl")) && (await readJson("rename/result.json"))?.crew === "team" && (await readJson("rename-alone/result.json"))?.crew === "alone",
);
const teamLog = await readFile(path.join(out, "rename", "events.jsonl"), "utf8").catch(() => "");
check("the team's run went as one does in the app: one agent first, and here it did the job", teamLog.split("\n")[0].includes('"first":true') && teamLog.includes('"type":"team.sized","size":"one"'), teamLog.slice(0, 400));
const aloneLog = await readFile(path.join(out, "rename-alone", "events.jsonl"), "utf8").catch(() => "");
check("one agent's log says it worked alone, and its change is kept", aloneLog.startsWith('{"type":"run.started"') && aloneLog.split("\n")[0].includes('"alone":true') && (await readFile(path.join(out, "rename-alone", "changes.diff"), "utf8").catch(() => "")).includes('case "about"'), aloneLog.slice(0, 400));
check(
  "both were scored by the same checks, and each that called itself a success and was wrong is counted",
  report?.crews?.join() === "team,alone" &&
    report.by?.team?.scored === 1 &&
    report.by?.alone?.scored === 1 &&
    report.by?.alone?.solved === 0 &&
    report.by?.alone?.overclaimed === 1 &&
    report.by?.alone?.modelCalls === 2 &&
    report.by?.team?.modelCalls > report.by?.alone?.modelCalls,
  JSON.stringify(report?.by ?? report ?? "no report"),
);
const summaryText = await readFile(path.join(out, "summary.txt"), "utf8").catch(() => "");
check("what it came to is said side by side, and kept beside the report", summaryText.includes("one agent alone  solved 0 of 1, ") && summaryText.includes("\n  rename\n    the team         ") && benchSaid.includes(summaryText.trimEnd()), summaryText);
// The line the workflow commits the report with, made by the same jq the workflow runs.
const workflow = await readFile(path.join(root, ".github", "workflows", "benchmark.yml"), "utf8");
const filter = /jq -r '([^']+)' out\/benchmark\.json/.exec(workflow)?.[1];
let published = "";
try {
  published = filter === undefined ? "" : execFileSync("jq", ["-r", filter, path.join(out, "benchmark.json")], { encoding: "utf8" }).trim();
} catch (error) {
  published = `jq failed: ${error instanceof Error ? error.message : String(error)}`;
}
check("what the workflow publishes says how each crew did", published === "team 0 of 1, alone 0 of 1 solved", published);
await rm(out, { recursive: true, force: true });

// The benchmark as it is started to see what a role is worth, with each task done twice: the team, and the team
// without its reviewer, each on fresh copies. What is rehearsed is that both crews do the task each time, that a
// run without a role says so in its log, and that what it came to is said and published as runs.
const second = await startStandIn({ seats: { prd: answersAtOnce } });
const rolesOut = await mkdtemp(path.join(tmpdir(), "ensemble-bench-rehearsal-"));
const rolesRun = spawn(
  process.execPath,
  [path.join(root, "packages", "cli", "dist", "main.js"), "bench", "--who", "team,without-reviewer", "--repeats", "2", "--team", "whole", "--only", "rename", "--out", rolesOut, "--max-calls", "60"],
  { cwd: root, env: { ...benchEnv, OLLAMA_HOST: second.host }, stdio: ["ignore", "pipe", "pipe"] },
);
let rolesSaid = "";
rolesRun.stdout.on("data", (chunk) => (rolesSaid += chunk));
rolesRun.stderr.on("data", (chunk) => (rolesSaid += chunk));
const rolesCode = await new Promise((resolve) => rolesRun.on("exit", resolve));
await second.stop();
const readRoles = (file) => readFile(path.join(rolesOut, file), "utf8").then(JSON.parse, () => undefined);
const keptRoles = async (file) => stat(path.join(rolesOut, file)).then(() => true, () => false);
check("the team and the team without its reviewer each did the task twice", rolesCode === 0 && rolesSaid.includes("Repeats    each task 2 times by each, each time on a fresh copy"), rolesSaid.slice(-1500));
check(
  "each time is kept apart, and numbered after the first",
  (await keptRoles("rename/events.jsonl")) && (await keptRoles("rename-2/events.jsonl")) && (await keptRoles("rename-without-reviewer/events.jsonl")) && (await keptRoles("rename-without-reviewer-2/events.jsonl")) && (await readRoles("rename-without-reviewer-2/result.json"))?.round === 2,
);
const withoutLog = await readFile(path.join(rolesOut, "rename-without-reviewer", "events.jsonl"), "utf8").catch(() => "");
check("a run without the reviewer says so on its first line, and nobody reviewed it", withoutLog.split("\n")[0].includes('"without":["reviewer"]') && !withoutLog.includes('"gate":"review"') && (await readFile(path.join(rolesOut, "rename", "events.jsonl"), "utf8").catch(() => "")).includes('"gate":"review"'), withoutLog.slice(0, 400));
const rolesReport = await readRoles("benchmark.json");
check(
  "both crews were scored every time, and leaving the reviewer off cost fewer calls",
  rolesReport?.repeats === 2 &&
    rolesReport.crews?.join() === "team,without-reviewer" &&
    rolesReport.by?.team?.scored === 2 &&
    rolesReport.by?.["without-reviewer"]?.scored === 2 &&
    rolesReport.by?.team?.modelCalls > rolesReport.by?.["without-reviewer"]?.modelCalls,
  JSON.stringify(rolesReport?.by ?? rolesReport ?? "no report"),
);
const rolesSummary = await readFile(path.join(rolesOut, "summary.txt"), "utf8").catch(() => "");
check(
  "what it came to is said in runs, with what leaving the reviewer off did",
  rolesSummary.includes("the team without its reviewer  solved 0 of 2 runs, ") && rolesSummary.includes("(0 points of runs solved, ") && rolesSummary.includes("    the team without its reviewer  0/2     solved 0 of 2 runs"),
  rolesSummary,
);
let publishedRoles = "";
try {
  publishedRoles = filter === undefined ? "" : execFileSync("jq", ["-r", filter, path.join(rolesOut, "benchmark.json")], { encoding: "utf8" }).trim();
} catch (error) {
  publishedRoles = `jq failed: ${error instanceof Error ? error.message : String(error)}`;
}
check("what the workflow publishes says how each crew did over its runs", publishedRoles === "team 0 of 2, without-reviewer 0 of 2 solved, each task 2 times", publishedRoles);
await rm(rolesOut, { recursive: true, force: true });

console.log(failed ? "\nThe rehearsal failed." : "\nThe rehearsal passed.");
process.exit(failed ? 1 : 0);
