// Rehearse the benchmark's comparison with Aider, with no model and no key: the real command, real Aider, the
// real sandbox and the real scoring, with the stand-in playing the model. Aider is not part of this repository.
// It has to be installed first, and named by ENSEMBLE_AIDER where it is not on PATH. The workflow named
// "Rehearse Aider on the benchmark" does both.
//
// It runs what the Benchmark workflow runs for "The team, then Aider". The stand-in answers Aider with a new file
// whatever it is asked, so the task is not solved. What is rehearsed is that Aider is started, reaches the model
// only through the count, writes in the task's copy, has its test command run in the sandbox, and is scored and
// reported beside the team. Not how well it does.
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { answersAtOnce, startStandIn } from "./stand-in-model.mjs";

const here = import.meta.dirname;
const root = path.join(here, "..", "..");
let failed = false;
const check = (what, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || detail === "" ? "" : `\n     ${String(detail).replace(/\n/g, "\n     ")}`}`);
  if (!ok) failed = true;
};

const program = process.env.ENSEMBLE_AIDER?.trim() || "aider";
let version = "";
try {
  version = execFileSync(program, ["--version"], { encoding: "utf8" }).trim();
} catch (error) {
  console.log(`Aider is not here (${program}): ${error instanceof Error ? error.message.split("\n")[0] : String(error)}. Install it, or name it with ENSEMBLE_AIDER.`);
  process.exit(1);
}
console.log(`Rehearsing with ${version}\n`);

const model = await startStandIn({ seats: { prd: answersAtOnce } });
const out = await mkdtemp(path.join(tmpdir(), "ensemble-aider-rehearsal-"));
const env = { ...process.env, OLLAMA_HOST: model.host, ENSEMBLE_MODEL: "stand-in", ENSEMBLE_AIDER: program, ENSEMBLE_AIDER_EDIT_FORMAT: "whole" };
delete env.OLLAMA_API_KEY;
const bench = spawn(process.execPath, [path.join(root, "packages", "cli", "dist", "main.js"), "bench", "--who", "team,aider", "--only", "rename", "--out", out, "--max-calls", "60"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
let said = "";
bench.stdout.on("data", (chunk) => (said += chunk));
bench.stderr.on("data", (chunk) => (said += chunk));
const code = await new Promise((resolve) => bench.on("exit", resolve));
await model.stop();

const readJson = (file) => readFile(path.join(out, file), "utf8").then(JSON.parse, () => undefined);
const kept = (file) => stat(path.join(out, file)).then(() => true, () => false);
const report = await readJson("benchmark.json");
const result = report?.tasks?.find((task) => task.crew === "aider");
check("the benchmark ran the team and then Aider on the task, each to its end", code === 0 && report?.crews?.join() === "team,aider" && report.by?.team?.scored === 1 && result !== undefined, said.slice(-2000));
check("Aider asked the model only through the count, and every call is in the run's log", model.asked.includes("openai") && result?.modelCalls === model.asked.filter((kind) => kind === "openai").length && result?.modelCalls >= 1, JSON.stringify({ asked: model.asked, calls: result?.modelCalls }));
check("Aider wrote in the task's copy, and what it wrote is kept", result?.filesChanged?.includes("src/about.js") === true && (await readFile(path.join(out, "rename-aider", "changes.diff"), "utf8").catch(() => "")).includes("TaskList keeps a list of tasks."), JSON.stringify(result?.filesChanged));
const log = await readFile(path.join(out, "rename-aider", "events.jsonl"), "utf8").catch(() => "");
check("its test command ran the project's tests in the sandbox", /"type":"command\.ran"[^\n]*"sandbox":"bubblewrap"/.test(log) && (result?.testRuns ?? 0) >= 1, log.split("\n").filter((line) => line.includes("command.ran")).join("\n").slice(0, 600));
check("its log says Aider did the run", log.split("\n")[0]?.includes('"harness":"aider"') === true, log.slice(0, 300));
check("its chat is kept beside the log", await kept("rename-aider/aider.chat.md"));
const summary = await readFile(path.join(out, "summary.txt"), "utf8").catch(() => "");
check(
  "it was scored by the task's hidden checks, and the summary puts it beside the team",
  (result?.checks?.length ?? 0) > 0 && result?.overclaimed === false && summary.includes("Who       the team, then Aider, each on a fresh copy of each task, with the same budget, and Aider with the model that writes the team's code") && /^Aider\s+solved 0 of 1, .*no claim of success/m.test(summary),
  summary,
);
// The line the workflow commits the report with, made by the same jq the workflow runs.
const workflow = await readFile(path.join(root, ".github", "workflows", "benchmark.yml"), "utf8");
const filter = /jq -r '([^']+)' out\/benchmark\.json/.exec(workflow)?.[1];
let published = "";
try {
  published = filter === undefined ? "" : execFileSync("jq", ["-r", filter, path.join(out, "benchmark.json")], { encoding: "utf8" }).trim();
} catch (error) {
  published = `jq failed: ${error instanceof Error ? error.message : String(error)}`;
}
check("what the workflow publishes says how the team and Aider did", published === "team 0 of 1, aider 0 of 1 solved", published);
check("the workflow offers the comparison, and installs Aider for it", workflow.includes('"The team, then Aider") who="team,aider"') && workflow.includes("pip install -q aider-chat==") && workflow.includes("if: inputs.who == 'The team, then Aider'"));
await rm(out, { recursive: true, force: true });

console.log(failed ? "\nThe rehearsal with Aider failed." : "\nThe rehearsal with Aider passed.");
process.exit(failed ? 1 : 0);
