#!/usr/bin/env node
// Rehearse the tools proof without a model: the real proof script, the real app, the real tool server and the
// real sandbox, with a stand-in for the model service that plays the team from a script.
//
// It is here so that a mistake in the proof is found by the check on every push, and not by someone spending a
// real run on it. It passes when the proof passes for a team that does the job, and does not pass for a team
// that breaks a house rule: a proof that cannot fail proves nothing.
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startStandIn } from "./stand-in-model.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
let failed = false;
const check = (what, ok, more = "") => {
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${more === "" ? "" : `\n     ${more}`}`);
};

/** Run the proof against a stand-in whose seats say what they are given to say. */
async function prove(port, seats = {}) {
  const model = await startStandIn({ seats });
  const dataDir = await mkdtemp(path.join(tmpdir(), "ensemble-proof-rehearsal-"));
  const env = { ...process.env, OLLAMA_HOST: model.host, ENSEMBLE_MODEL: "stand-in" };
  // No key, and no summary file of a job this is not.
  delete env.OLLAMA_API_KEY;
  delete env.GITHUB_STEP_SUMMARY;
  const proof = spawn(process.execPath, [path.join(here, "..", "prove-tools.mjs"), "--data", dataDir, "--port", String(port), "--skip-web", "--minutes", "3"], { env, stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  proof.stdout.on("data", (chunk) => (said += chunk));
  proof.stderr.on("data", (chunk) => (said += chunk));
  const code = await new Promise((resolve) => proof.on("exit", resolve));
  await model.stop();
  await rm(dataDir, { recursive: true, force: true });
  return { code, said, asked: model.asked };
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

// A team whose run does not get through: its tester never writes a test the harness can take. The command it
// built says the right thing, and that is not enough, because nothing the team did stands behind it.
const stuck = await prove(4395, { test_suite: () => json({ files: [] }) });
check("a run that failed does not pass, whatever its command prints", stuck.code === 1 && stuck.said.includes("- Follows the house rules the tool hands out: yes") && stuck.said.includes("the run did not succeed"), stuck.said.slice(-900));
check(
  "and the proof does not pass for it",
  careless.code === 1 && careless.said.includes("**no**, the name is not written TaskList, and it does not end with a full stop") && careless.said.includes("what it built does not say what it found"),
  careless.said.slice(-900),
);

console.log(failed ? "\nThe rehearsal failed." : "\nThe rehearsal passed.");
process.exit(failed ? 1 : 0);
