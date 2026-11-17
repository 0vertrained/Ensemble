#!/usr/bin/env node
// The tools proof: one real run, through the real app, that has to look outside the project to do its job.
//
// It starts the app the way a person does, and then does through the app's own API what a person does in
// Settings: turns the web on, connects a small tool server, and says who may use both. It starts a run on the
// sample project whose request cannot be met from memory: part of the answer is on the web, and part is on the
// tool server. It approves the plan when the run asks, waits for the run to end, and reads the run's log.
//
// The proof passes when the log shows a real model searching the web and using the connected tool. Whether the
// run then went on to finish is reported beside it, and is a matter for the model as much as for the harness.
//
// Needs OLLAMA_API_KEY in the environment. Nothing outside the data folder it is given is changed.
import { spawn } from "node:child_process";
import { appendFile, copyFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { values } = parseArgs({
  options: {
    data: { type: "string" },
    port: { type: "string", default: "4391" },
    "max-calls": { type: "string", default: "90" },
    title: { type: "string", default: "Add an about command that follows the house rules" },
    body: {
      type: "string",
      default:
        "Add a command `about` that prints one line: the name of the app, and the newest long-term-support release line of Node.js. " +
        "Search the web for which Node.js release line is the current long-term-support one. Do not answer that from memory, and say in the release note which page it was read from. " +
        "What the command prints has to follow the team's house rules. They are kept on the connected tool server `rules`: ask its tool `house_rules` for them before you write the requirements. " +
        "Everything that works today must keep working, and the existing tests must still pass. Plain ES modules, no dependencies.",
    },
    "skip-web": { type: "boolean", default: false },
    minutes: { type: "string", default: "40" },
  },
});
if (values.data === undefined) {
  console.error("Say where the proof may keep its data: --data <folder>");
  process.exit(2);
}
if (!process.env.OLLAMA_API_KEY && !process.env.OLLAMA_HOST) {
  console.error("OLLAMA_API_KEY is not set, so there is no model to ask.");
  process.exit(2);
}
const dataDir = path.resolve(values.data);
const base = `http://localhost:${values.port}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const say = (line = "") => console.log(line);
const summary = async (text) => {
  say(text);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
};

// The app, started as the deploy guide starts it.
const app = spawn(process.execPath, [path.join(root, "packages", "cli", "dist", "main.js"), "ui", "--port", values.port, "--data", dataDir], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
let appLog = "";
app.stdout.on("data", (chunk) => (appLog += chunk));
app.stderr.on("data", (chunk) => (appLog += chunk));
const stop = () => app.kill("SIGTERM");
const fail = async (why) => {
  await summary(`\n**The proof could not be made.** ${why}`);
  stop();
  process.exit(1);
};

for (let waited = 0; !appLog.includes("Ensemble is open at"); waited += 250) {
  if (app.exitCode !== null || waited > 60_000) await fail(`The app did not start:\n${appLog.slice(-800)}`);
  await sleep(250);
}

// Every change goes through the app's API with the token its own page carries, as a person's page would send it.
const page = await (await fetch(`${base}/`)).text();
const token = /<meta name="ensemble-token" content="([^"]+)"/.exec(page)?.[1];
if (token === undefined) await fail("The app's page carries no token. Was the web app built (npm run build:web)?");
const post = async (route, body = {}) => {
  const response = await fetch(`${base}${route}`, { method: "POST", headers: { "content-type": "application/json", "x-ensemble-token": token }, body: JSON.stringify(body) });
  const answer = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, answer };
};
const get = async (route) => (await fetch(`${base}${route}`)).json();

const TEAM = ["product_owner", "architect", "tech_lead", "developer", "qa"];
await summary("## Tools proof\n");

if (!values["skip-web"]) {
  // Turning the web on makes the app try one search with the key, so a key that may not search is found out here.
  const web = await post("/api/settings/web", { on: true, users: TEAM });
  if (!web.ok) await fail(`The web could not be switched on: ${web.answer.error ?? `HTTP ${web.status}`}`);
  await summary("- The web was switched on for the team. Ollama's web search answered with this key.");
}

// The tool server's program runs inside the sandbox, which shows it nothing of this repository when the
// repository is under the home folder. So the program is put in the one folder it is shown: its own.
const work = path.join(dataDir, "tools", "rules", "work");
await mkdir(work, { recursive: true });
await copyFile(path.join(root, "scripts", "proof", "rules-server.mjs"), path.join(work, "server.mjs"));
const added = await post("/api/settings/tools", { id: "rules", name: "House rules", kind: "command", command: "node server.mjs" });
if (!added.ok) await fail(`The tool server could not be connected: ${added.answer.error ?? `HTTP ${added.status}`}`);
const given = await post("/api/settings/tools/rules/access", { users: TEAM });
if (!given.ok) await fail(`The team could not be given the tool server: ${given.answer.error ?? `HTTP ${given.status}`}`);
const state = await get("/api/state");
const server = state.outside.servers.find((one) => one.id === "rules");
await summary(`- A tool server was connected and given to the team: ${server.tools.map((tool) => `\`${tool.name}\` (${tool.permission === "free" ? "runs freely" : tool.permission})`).join(", ")}. ${state.outside.isolation.isolated ? "Its program runs inside the sandbox." : `Its program is not isolated here: ${state.outside.isolation.detail}`}`);

const started = await post("/api/runs", { source: "sample", sample: "tasklist", title: values.title, body: values.body, testCommand: "node --test", maxModelCalls: Number(values["max-calls"]) });
if (!started.ok) await fail(`The run could not be started: ${started.answer.error ?? `HTTP ${started.status}`}`);
const id = started.answer.id;
await summary(`- The run \`${id}\` was started on a copy of the sample project, with ${state.defaultModel || "the app's model"}.\n`);

const deadline = Date.now() + Number(values.minutes) * 60_000;
let approved = false;
let lastSeen = 0;
for (;;) {
  const run = await get(`/api/runs/${id}`);
  if (run.modelCalls !== lastSeen) {
    lastSeen = run.modelCalls;
    say(`  ${run.status}, ${run.modelCalls} model calls`);
  }
  if (!run.live) break;
  if (run.status === "awaiting_approval" && !approved) {
    // The plan is approved as it stands. A person would read it first; the proof is of the tools, not of the plan.
    approved = (await post(`/api/runs/${id}/approval`, { approved: true })).ok;
  }
  if (Date.now() > deadline) {
    await post(`/api/runs/${id}/stop`);
    say("  out of time: the run was stopped");
  }
  await sleep(3000);
}

const events = (await readFile(path.join(dataDir, "runs", id, "events.jsonl"), "utf8")).split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line));
const uses = events.filter((event) => event.type === "tool.used" && ["web_search", "web_read", "mcp"].includes(event.tool));
const finished = events.findLast((event) => event.type === "run.finished");
const searched = uses.some((use) => use.tool === "web_search" && use.ok);
const read = uses.some((use) => use.tool === "web_read" && use.ok);
const asked = uses.some((use) => use.tool === "mcp" && use.ok);

await summary("### What the team used from outside the project\n");
if (uses.length === 0) await summary("Nothing. No role asked for the web or for the tool server.");
else {
  await summary("| Who | What | For | Worked |\n| --- | --- | --- | --- |");
  for (const use of uses) await summary(`| ${use.agent} | ${use.tool === "mcp" ? "connected tool" : use.tool === "web_search" ? "web search" : "read a web page"} | ${String(use.target).replaceAll("|", "\\|").slice(0, 120)} | ${use.ok ? "yes" : "no"} |`);
}
const passed = asked && (values["skip-web"] || searched);
await summary(
  `\n### Result\n\n` +
    `- Searched the web: ${values["skip-web"] ? "not asked for in this proof" : searched ? "yes" : "**no**"}\n` +
    `- Read a page: ${values["skip-web"] ? "not asked for in this proof" : read ? "yes" : "no (a search result can be enough)"}\n` +
    `- Used the connected tool: ${asked ? "yes" : "**no**"}\n` +
    `- The run itself: ${finished?.status ?? "did not end"}${finished?.reason ? ` (${finished.reason})` : ""}\n\n` +
    (passed ? "**The proof passes:** a real model looked outside the project through the harness, and every use is in the run's log." : "**The proof does not pass:** the model did not use what it was given. The run's log is kept with this job."),
);
stop();
process.exit(passed ? 0 : 1);
