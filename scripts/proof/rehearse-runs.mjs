#!/usr/bin/env node
// Rehearse what the workflows do around a real run, without a model: a Switchyard of the job's own is started and
// tried, a run and a benchmark go through it, and its account is read when they are over. The gateway, the command
// line and the scoring are the real ones. The models behind the gateway are a stand-in that plays the team from a
// script, under two names, so there is a first choice and a backup.
//
//   node scripts/proof/rehearse-runs.mjs --source <a checkout of Switchyard> [--python <its interpreter>]
//
// It passes when the account says what the runs' own logs say, call for call and token for token, when a first
// choice that does not take its key is told apart from one that answers, when a run stops at the dollars it was
// given and is not scored for it, and when nothing is started that no model would answer.
import { spawn } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { answersAtOnce, rewords, startStandIn } from "./stand-in-model.mjs";

const { values } = parseArgs({ options: { source: { type: "string" }, python: { type: "string" } } });
if (values.source === undefined) {
  console.error("Say where a checkout of Switchyard is: --source <folder>");
  process.exit(2);
}
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const own = path.join(root, "scripts", "switchyard.mjs");
const cli = path.join(root, "packages", "cli", "dist", "main.js");

let failed = false;
const lines = [];
const check = (what, ok, more = "") => {
  if (!ok) failed = true;
  lines.push(`${ok ? "ok  " : "FAIL"} ${what}${ok || more === "" ? "" : `\n     ${more}`}`);
};

const run = (args, env = {}) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    let said = "";
    child.stdout.on("data", (chunk) => (said += chunk));
    child.stderr.on("data", (chunk) => (said += chunk));
    child.on("close", (code) => resolve({ code, said }));
  });
const read = (file) => readFile(file, "utf8").catch(() => "");
const json = async (file) => JSON.parse((await read(file)) || "null");
const events = async (file) => (await read(file)).split("\n").filter((line) => line !== "").map((line) => JSON.parse(line));
const running = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** What a job has: a folder, the files GitHub reads, and an environment with none of this machine's keys in it. */
async function job({ seats = {}, fails, keys = {} } = {}) {
  const model = await startStandIn({ seats, ...(fails === undefined ? {} : { fails }) });
  const dir = await mkdtemp(path.join(tmpdir(), "ensemble-runs-rehearsal-"));
  const at = (name) => path.join(dir, name);
  const config = at("routing.yaml");
  // The first choice needs a key and the backup does not, as the owner's route needs one of each service.
  const service = (name, key) => `  ${name}:\n    kind: openai\n    base_url: ${model.host}/${name}/v1\n${key === undefined ? "" : `    api_key_env: ${key}\n`}    timeouts: {connect: 2, first_token: 60, total: 300}\n    max_retries: 0\n`;
  await writeFile(
    config,
    `providers:\n${service("primary", "PRIMARY_API_KEY")}${service("backup")}routes:\n  team:\n    targets:\n      - {provider: primary, model: stand-in}\n      - {provider: backup, model: stand-in}\n` +
      "pricing:\n  primary/stand-in: {input_per_mtok: 1.0, output_per_mtok: 5.0}\n  backup/stand-in: {input_per_mtok: 1.0, output_per_mtok: 5.0}\n",
  );
  const base = { PATH: process.env.PATH, HOME: process.env.HOME, NO_COLOR: "1" };
  const github = { ...base, GITHUB_ACTIONS: "true", GITHUB_OUTPUT: at("output"), GITHUB_STEP_SUMMARY: at("summary.md") };
  return {
    model,
    at,
    start: (args) => run([own, "start", "--source", values.source, ...(values.python === undefined ? [] : ["--python", values.python]), "--config", config, "--dir", at("switchyard"), "--version", "the-commit", ...args], { ...github, ...keys }),
    /** The command line as a workflow starts it: with the address and the key the step before left, and no other. */
    async ensemble(args) {
      const left = Object.fromEntries((await read(at("output"))).trim().split("\n").map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
      return run([cli, ...args], { ...base, SWITCHYARD_URL: left.url ?? "", SWITCHYARD_API_KEY: left.key ?? "", ENSEMBLE_MODEL: "switchyard/team", OLLAMA_API_KEY: "" });
    },
    account: async () => ({ ...(await run([own, "account", "--dir", at("switchyard"), "--out", at("account.json")], github)), made: await json(at("account.json")), summary: await read(at("summary.md")) }),
    state: () => json(path.join(dir, "switchyard", "switchyard.json")),
    end: async () => {
      await model.stop();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

const spent = (log) => log.filter((event) => event.type === "model.responded").reduce((sum, event) => ({ calls: sum.calls + 1, inputTokens: sum.inputTokens + event.inputTokens, outputTokens: sum.outputTokens + event.outputTokens }), { calls: 0, inputTokens: 0, outputTokens: 0 });
const same = (account, log) => account !== undefined && ["calls", "inputTokens", "outputTokens"].every((what) => account[what] === log[what]);
const KEYS = { PRIMARY_API_KEY: "a-key-of-the-first-service" };

/** A benchmark, as the Benchmark workflow runs one: the team, then one agent alone, each task twice. The team plans first, so that every role has calls to its name. */
async function benchmark() {
  const one = await job({ seats: { prd: answersAtOnce }, keys: KEYS });
  const started = await one.start(["--model", "switchyard/team", "--dollars", "2"]);
  const state = await one.state();
  check("the gateway starts, and the model is asked one question before a run counts on it", started.code === 0 && started.said.includes("switchyard/team is answered by primary/stand-in, and the run may spend $2.00.") && one.model.asked.join() === "openai", started.said);
  check(
    "its key and its admin token are masked in the job's log, and neither the services' key nor anything else is said",
    [state?.key, state?.admin].every((secret) => secret !== undefined && started.said.split(secret).length === 2 && started.said.includes(`::add-mask::${secret}\n`)) && !started.said.includes(KEYS.PRIMARY_API_KEY) && !(await read(one.at("switchyard/switchyard.json"))).includes(KEYS.PRIMARY_API_KEY),
  );
  const bench = await one.ensemble(["bench", "--who", "both", "--team", "planned", "--only", "rename", "--repeats", "2", "--parallel", "2", "--out", one.at("bench"), "--max-calls", "60"]);
  check("the benchmark runs to its end through it", bench.code === 0 && bench.said.includes(`Switchyard at ${state?.url}`), bench.said.slice(-1500));
  const report = await json(one.at("bench/benchmark.json"));
  check(
    "its report names the model behind the route, for every run",
    report?.tasks?.length === 4 && report.tasks.every((task) => task.models.join() === "switchyard/primary/stand-in") && (await read(one.at("bench/summary.txt"))).includes("\nAnswered  by switchyard/primary/stand-in\n"),
    JSON.stringify(report?.tasks?.map((task) => task.models)),
  );
  const { code, made, summary, said } = await one.account();
  check("the account is read, saved beside the results and written to the job's summary", code === 0 && made?.switchyard === "the-commit" && made.limitUsd === 2 && summary.includes("## What it cost, by Switchyard's account") && summary.includes("| rename-alone-2 |"), said.slice(-1200));
  const logs = Object.fromEntries(await Promise.all(["rename", "rename-2", "rename-alone", "rename-alone-2"].map(async (name) => [name, spent(await events(one.at(`bench/${name}/events.jsonl`)))])));
  const sessions = Object.fromEntries((made?.sessions ?? []).map((session) => [session.session.split(":").at(-1), session]));
  check(
    "each go at the task is in it by itself, with the calls and the tokens its own log has",
    Object.keys(sessions).sort().join() === "rename,rename-2,rename-alone,rename-alone-2,start" && Object.entries(logs).every(([name, log]) => log.calls > 0 && same(sessions[name], log)),
    JSON.stringify({ logs, sessions }),
  );
  check("every call the models were asked went through the gateway", made?.total.calls === one.model.asked.length && made.total.failed === 0, `${made?.total.calls} in the account, ${one.model.asked.length} asked`);
  const roles = (made?.roles ?? []).map((row) => row.role);
  const oneAlone = Object.entries(sessions).filter(([name]) => name.includes("-alone")).reduce((sum, [, session]) => sum + session.calls, 0);
  check(
    "each role of the team has its own line, and the agent alone has one that is not put with the team's developer",
    ["product owner", "architect", "tech lead", "developer", "reviewer", "qa", "security", "release"].every((role) => roles.includes(role)) && made?.roles.find((row) => row.role === "one agent alone")?.calls === oneAlone && oneAlone > 0,
    JSON.stringify(made?.roles),
  );
  check("the parts add up to the whole, at the prices of the config", Math.abs(made?.roles.reduce((sum, row) => sum + row.costUsd, 0) - made?.total.costUsd) < 1e-6 && Math.abs((made?.total.inputTokens * 1 + made?.total.outputTokens * 5) / 1e6 - made?.total.costUsd) < 1e-5, JSON.stringify(made?.total));
  check("the gateway is stopped once its account is read", state !== null && !running(state.pid));
  await one.end();
}

/** A single run whose route has no key for its first choice, as before the owner has given GitHub one. */
async function withoutTheFirstKey() {
  const one = await job({ seats: rewords({}), fails: (name) => name === "primary" && 401 });
  const started = await one.start(["--model", "switchyard/team"]);
  check(
    "a first choice with no key is said out loud, with the key that is missing, and who answers in its place",
    started.code === 0 && started.said.includes("::warning::primary/stand-in, the first choice of switchyard/team, did not answer: PRIMARY_API_KEY is not in this repository's secrets. backup/stand-in answers in its place, and the account of the run will say so."),
    started.said,
  );
  const project = one.at("project");
  await cp(path.join(root, "examples", "tasklist"), project, { recursive: true });
  const ran = await one.ensemble(["run", "--dir", project, "--data", one.at("data"), "--title", "Say 'Nothing to do.' when the list is empty", "--body", "An empty list should say 'Nothing to do.'.", "--team", "whole", "--yes"]);
  const log = await events(path.join(project, ".ensemble", "events.jsonl"));
  check("the run goes on with the backup, and its log says so", ran.code === 0 && spent(log).calls > 5 && log.filter((event) => event.type === "model.responded").every((event) => event.model === "switchyard/backup/stand-in"), ran.said.slice(-1500));
  const { made } = await one.account();
  check(
    "so does the account, under the id the run has in its log",
    made?.models.map((row) => row.model).join() === "backup/stand-in" && same(made.sessions.find((session) => session.session === `run:${log[0]?.runId}`), spent(log)) && made.total.fellBack === made.total.calls,
    JSON.stringify(made?.sessions),
  );
  await one.end();
}

/** A run that is given less than it takes, which a team's plan alone is enough for. */
async function outOfMoney() {
  const one = await job({ seats: { prd: answersAtOnce }, keys: KEYS });
  await one.start(["--model", "switchyard/team", "--dollars", "0.01"]);
  const bench = await one.ensemble(["bench", "--only", "rename", "--team", "planned", "--out", one.at("bench"), "--max-calls", "60"]);
  const { made } = await one.account();
  check("a run stops at the dollars it was given", made !== null && made.total.costUsd >= 0.01 && made.total.costUsd < 0.02 && made.total.calls === one.model.asked.length, JSON.stringify(made?.total));
  check("and is not scored for it, as after any limit", bench.code === 1 && bench.said.includes("[rename] NOT SCORED: cut_off") && bench.said.includes("Switchyard says this key has spent its daily budget"), bench.said.slice(-1200));
  await one.end();
}

/** What is not to be started at all. */
async function notStarted() {
  const down = await job({ fails: () => true, keys: KEYS });
  const none = await down.start(["--model", "switchyard/team"]);
  check("where no model answers, the job ends there and says so", none.code === 1 && /::error::No model answered for switchyard\/team \(HTTP 50\d: every target failed/.test(none.said), none.said);
  const unknown = await down.start(["--model", "switchyard/nobody"]);
  check("a name Switchyard does not have is answered with the names it has", unknown.code === 1 && unknown.said.includes("::error::Switchyard has no model called nobody. It has: switchyard/team, switchyard/primary/stand-in, switchyard/backup/stand-in."), unknown.said);
  // The first service's own model, with no key for that service: nothing is behind it that could answer.
  const keyless = await job();
  const alone = await keyless.start(["--model", "switchyard/primary/stand-in"]);
  check("a model whose service has no key here is not even tried", alone.code === 1 && alone.said.includes("::error::None of the models behind switchyard/primary/stand-in has a key: PRIMARY_API_KEY is not in this repository's secrets.") && keyless.model.asked.length === 0, alone.said);
  await keyless.end();
  const past = await down.start(["--model", "gemma4:31b"]);
  check("a model that would go past Switchyard is turned down", past.code === 1 && past.said.includes('"gemma4:31b" does not.'), past.said);
  check("and no gateway is left running, and no key left behind", (await down.state()) === null && (await read(down.at("output"))) === "");
  const { code, said } = await down.account();
  check("asked for an account then, there is none, and that ends nothing", code === 0 && said.includes("Switchyard was not started here"), said);
  await down.end();
}

// Side by side: each has a stand-in, a gateway and a folder of its own.
await Promise.all([benchmark(), withoutTheFirstKey(), outOfMoney(), notStarted()]);
console.log(lines.join("\n"));
if (process.env.GITHUB_STEP_SUMMARY) await writeFile(process.env.GITHUB_STEP_SUMMARY, `## Runs through a Switchyard of the job's own\n\n${lines.map((line) => `- ${line.split("\n")[0]}`).join("\n")}\n`, { flag: "a" });
console.log(failed ? "\nThe rehearsal of the runs did not pass." : "\nThe rehearsal of the runs passed.");
process.exit(failed ? 1 : 0);
