#!/usr/bin/env node
// Rehearse a run through Switchyard, the LLM gateway, without a model: the real app and the real tools proof,
// with Switchyard between the app and a stand-in that plays the team from a script.
//
// Part-way through the run the stand-in's first service goes down, as a real one does, and the gateway moves
// the calls to its backup. The run must not notice. Then the gateway's own account of the run is held up
// against the run's log: the same calls, the same tokens, each one under the role and artifact it was for.
//
// Switchyard must be running with switchyard-rehearsal.yaml, beside this file, which points it at the stand-in
// on port 11435. Then:
//
//   SWITCHYARD_URL=http://127.0.0.1:8080/v1 SWITCHYARD_ADMIN_TOKEN=... node scripts/proof/rehearse-switchyard.mjs
//
// The rehearsal makes its own key, one that keeps a sample of every call, and reads the gateway's ledger and
// samples with the admin token. It passes when the proof passes and every check below holds.
import { spawn } from "node:child_process";
import { appendFile, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startStandIn } from "./stand-in-model.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const url = process.env.SWITCHYARD_URL?.replace(/\/+$/, "");
const adminToken = process.env.SWITCHYARD_ADMIN_TOKEN;
if (!url || !adminToken) {
  console.error("Set SWITCHYARD_URL (such as http://127.0.0.1:8080/v1) and SWITCHYARD_ADMIN_TOKEN.");
  process.exit(2);
}
const gateway = url.replace(/\/v1$/, "");
const admin = async (route, init = {}) => {
  const response = await fetch(`${gateway}${route}`, { ...init, headers: { authorization: `Bearer ${adminToken}`, "content-type": "application/json", ...init.headers } });
  if (!response.ok) throw new Error(`Switchyard answered ${route} with HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
  return response.json();
};

let failed = false;
const lines = [];
const check = (what, ok, more = "") => {
  if (!ok) failed = true;
  const line = `${ok ? "ok  " : "FAIL"} ${what}${more === "" ? "" : ` (${more})`}`;
  lines.push(line);
  console.log(line);
};

// A key of the rehearsal's own, keeping a sample of every call, so what is kept can be checked too.
const made = await admin("/admin/keys", { method: "POST", body: JSON.stringify({ name: "ensemble-rehearsal", team: "ensemble", sample_rate: 1 }) });
const key = made.api_key;
const keyId = made.key.key_id;

// The first service goes down for its third, fourth and fifth calls. The gateway gives up on it after two
// failures in a row, skips it while it cools down, and tries it again after.
const model = await startStandIn({ port: 11435, fails: (name, n) => name === "primary" && n >= 3 && n <= 5 });
const dataDir = await mkdtemp(path.join(tmpdir(), "ensemble-switchyard-rehearsal-"));
const env = { ...process.env, OLLAMA_HOST: model.host, ENSEMBLE_MODEL: "switchyard/stand-in", SWITCHYARD_URL: url, SWITCHYARD_API_KEY: key };
delete env.OLLAMA_API_KEY;
delete env.SWITCHYARD_ADMIN_TOKEN;
env.GITHUB_STEP_SUMMARY = path.join(dataDir, "summary.md");
await writeFile(env.GITHUB_STEP_SUMMARY, "");

const proof = spawn(process.execPath, [path.join(here, "..", "prove-tools.mjs"), "--data", dataDir, "--port", "4411", "--minutes", "5", "--skip-web"], { env, stdio: ["ignore", "pipe", "pipe"] });
let said = "";
proof.stdout.on("data", (chunk) => (said += chunk));
proof.stderr.on("data", (chunk) => (said += chunk));
const code = await new Promise((resolve) => proof.on("exit", resolve));
await model.stop();
const proofSummary = await readFile(env.GITHUB_STEP_SUMMARY, "utf8");

check("the tools proof passes with every call going through Switchyard", code === 0 && proofSummary.includes("- The run itself: succeeded"), code === 0 ? "" : said.slice(-800));

const [id] = await readdir(path.join(dataDir, "runs")).catch(() => []);
const events = id === undefined ? [] : (await readFile(path.join(dataDir, "runs", id, "events.jsonl"), "utf8")).split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line));
const replies = events.filter((event) => event.type === "model.responded");
const switched = events.filter((event) => event.type === "model.switched");
const tokens = replies.reduce((sum, event) => ({ input: sum.input + event.inputTokens, output: sum.output + event.outputTokens }), { input: 0, output: 0 });

// The gateway's account, read now the run is over. Its ledger is written in batches, so it is flushed first.
await admin("/admin/flush", { method: "POST" });
const session = id === undefined ? undefined : await admin(`/admin/ledger/sessions/run:${id}`).catch(() => undefined);
const totals = session?.totals;
const billed = totals === undefined ? 0 : totals.requests - totals.errors - totals.cache_hits;

check("the gateway counted the run under its id", totals !== undefined, id === undefined ? "no run was found" : `run:${id}`);
check("the gateway counted every reply the team was given", billed === replies.length, `${billed} in the ledger, ${replies.length} in the run's log`);
check(
  "and the same tokens, to the token",
  totals !== undefined && totals.input_tokens === tokens.input && totals.output_tokens === tokens.output,
  `ledger ${totals?.input_tokens ?? 0} in and ${totals?.output_tokens ?? 0} out, run log ${tokens.input} in and ${tokens.output} out`,
);
const byPrimary = model.served.filter((call) => call.name === "primary").length;
const byBackup = model.served.filter((call) => call.name === "backup").length;
check("the gateway moved calls to the backup while the first service was down", byBackup > 0 && (totals?.fell_back ?? 0) > 0, `${byPrimary} answered by the first service, ${byBackup} by the backup, ${totals?.fell_back ?? 0} calls fell back`);
check("and the run never had to switch models itself", switched.length === 0, `${switched.length} switches in the run's log`);

const expected = ["ensemble.product_owner.prd", "ensemble.architect.architecture", "ensemble.tech_lead.task_plan", "ensemble.developer.change_set", "ensemble.reviewer.review", "ensemble.qa.test_suite"];
const tasks = new Map((session?.by_task ?? []).map((row) => [row.task, row]));
check("each call was counted under the role and artifact it was for", expected.every((task) => tasks.has(task)), [...tasks.keys()].join(", "));

const samples = (await admin(`/admin/samples?key_id=${keyId}&limit=500`)).data;
check("a sample of every call was kept, as the key asked", samples.length === billed && samples.every((sample) => sample.session === `run:${id}`), `${samples.length} samples`);

// What it all came to, for whoever reads the job's summary.
const table = [
  "| Task | Calls | Tokens in | Tokens out | Cost (made-up prices) |",
  "| --- | ---: | ---: | ---: | ---: |",
  ...(session?.by_task ?? []).map((row) => `| ${row.task} | ${row.requests} | ${row.input_tokens} | ${row.output_tokens} | $${row.cost_usd.toFixed(6)} |`),
  `| **Whole run** | **${totals?.requests ?? 0}** | **${totals?.input_tokens ?? 0}** | **${totals?.output_tokens ?? 0}** | **$${(totals?.cost_usd ?? 0).toFixed(6)}** |`,
].join("\n");
console.log(`\n${table}\n`);
if (process.env.GITHUB_STEP_SUMMARY) {
  await appendFile(process.env.GITHUB_STEP_SUMMARY, `## A run through Switchyard\n\n${lines.map((line) => `- ${line}`).join("\n")}\n\n${table}\n`);
}

// Nothing of the rehearsal is left in the gateway: its samples go, and its key with them.
await admin(`/admin/samples?key_id=${keyId}`, { method: "DELETE" });
await admin(`/admin/keys/${keyId}/revoke`, { method: "POST" });
await rm(dataDir, { recursive: true, force: true });
console.log(failed ? "\nThe rehearsal through Switchyard did not pass." : "\nThe rehearsal through Switchyard passed.");
process.exit(failed ? 1 : 0);
