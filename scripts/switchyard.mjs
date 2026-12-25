#!/usr/bin/env node
// A Switchyard of a job's own, for the workflows that ask real models. Every call of such a run goes through it, by
// the route the owner's own Switchyard has for Ensemble. So the team is tried with the models it really works
// with, a limit in dollars holds, and what each role cost can be read off when the run is over.
//
//   node scripts/switchyard.mjs start --source <a checkout of Switchyard> --dir <folder> --dollars 2 --model switchyard/ensemble
//   node scripts/switchyard.mjs account --dir <folder> --out <file.json>
//
// `start` starts the gateway from its source, with the interpreter its dependencies are installed for (--python, or
// the .venv in the checkout), on a free port of this machine and nowhere else. It makes one key, which may spend
// so many dollars, and asks the model one short question with it, to say who answers before a run counts on it. It
// leaves the address and the key in $GITHUB_OUTPUT, and in switchyard.json in the folder, which only this account
// can read. The model services' own keys come from the environment, by the names the routing config gives them,
// and go to the gateway and to nothing else.
//
// `account` reads the gateway's ledger, writes what each model, role and session cost to a file and to the job's
// summary, and stops the gateway. The gateway keeps no prompt and no reply, and its ledger only in memory.
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { openSync } from "node:fs";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { parseArgs, promisify } from "node:util";

const READY_MS = 60_000;
/** One short question. A model that reasons first can take a while over it, and a route may try several models. */
const TRY_MS = 180_000;
const onGithub = process.env.GITHUB_ACTIONS === "true";

const fail = (message) => {
  console.error(onGithub ? `::error::${message}` : message);
  process.exit(1);
};
const warn = (message) => console.log(onGithub ? `::warning::${message}` : `Note: ${message}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const dollars = (amount) => (amount > 0 && amount < 0.0001 ? "under $0.0001" : `$${amount.toFixed(amount > 0 && amount < 0.1 ? 4 : 2)}`);
const many = (count, one) => `${count} ${one}${count === 1 ? "" : "s"}`;

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

const ask = async (url, token, { method = "GET", body, headers = {}, timeoutMs = 30_000 } = {}) => {
  const response = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let reply;
  try {
    reply = JSON.parse(text);
  } catch {
    reply = undefined;
  }
  return { ok: response.ok, status: response.status, headers: response.headers, reply, said: reply?.error?.message ?? text.slice(0, 300) };
};

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Stop the gateway, and see it gone: it holds the model services' keys for as long as it runs. */
async function stop(pid) {
  if (pid === undefined) return;
  for (const signal of ["SIGTERM", "SIGKILL"]) {
    if (!alive(pid)) return;
    process.kill(pid, signal);
    for (const until = Date.now() + 10_000; alive(pid) && Date.now() < until; ) await sleep(50);
  }
}

/** The routing config as the gateway reads it. It is written in YAML, which the gateway's own interpreter can read and Node cannot. */
async function routingIn(python, config) {
  const script = "import json, sys, yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1], encoding='utf-8'))))";
  const { stdout } = await promisify(execFile)(python, ["-c", script, config], { maxBuffer: 16_000_000 }).catch((error) => fail(`The routing config ${config} could not be read: ${String(error.stderr || error.message).trim().split("\n").at(-1)}`));
  return JSON.parse(stdout);
}

async function start(values) {
  const source = path.resolve(values.source ?? fail("Say where Switchyard's source is: --source <folder>"));
  const dir = path.resolve(values.dir);
  const limit = Number(values.dollars);
  if (!Number.isFinite(limit) || limit <= 0) fail(`The most a run may spend is an amount in dollars, such as 2, not "${values.dollars}".`);
  const model = values.model ?? "";
  if (!model.startsWith("switchyard/") || model === "switchyard/") {
    fail(`Every model of a run here is asked through Switchyard, so its name starts with switchyard/: switchyard/ensemble for the route the app uses, or a single model such as switchyard/ollama-cloud/gemma4:31b. "${model}" does not.`);
  }
  const config = path.resolve(values.config || path.join(source, "config", "ensemble.yaml"));
  const python = path.resolve(values.python || path.join(source, ".venv", "bin", "python"));
  const routing = await routingIn(python, config);
  const providers = routing?.providers ?? {};
  const name = model.slice("switchyard/".length);
  // The models that may answer, first choice first: a route's, or the one whose own name was given.
  const behind = routing?.routes?.[name]?.targets ?? [{ provider: name.split("/")[0], model: name.slice(name.indexOf("/") + 1) }];
  const isSet = (variable) => Boolean(process.env[variable]?.trim());
  const without = behind.flatMap(({ provider }) => (providers[provider]?.api_key_env && !isSet(providers[provider].api_key_env) ? [providers[provider].api_key_env] : []));
  const missing = [...new Set(without)];
  const inSecrets = onGithub ? "this repository's secrets" : "the environment";
  if (without.length === behind.length) fail(`None of the models behind ${model} has a key: ${missing.join(" and ")} ${missing.length === 1 ? "is" : "are"} not in ${inSecrets}.`);

  // The gateway is told where programs are, how to reach the network from here, and what its config names: not the
  // rest of what a job has in its environment.
  const named = Object.values(providers).flatMap((provider) => [provider.api_key_env, provider.base_url_env]).filter((variable) => typeof variable === "string");
  const usual = ["PATH", "HOME", "LANG", "TMPDIR", "SSL_CERT_FILE", "SSL_CERT_DIR", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy"];
  const passed = Object.fromEntries([...new Set([...usual, ...named])].filter(isSet).map((variable) => [variable, process.env[variable].trim()]));

  await mkdir(dir, { recursive: true });
  const port = await freePort();
  const admin = randomBytes(24).toString("hex");
  if (onGithub) console.log(`::add-mask::${admin}`);
  const log = path.join(dir, "gateway.log");
  const out = openSync(log, "w", 0o600);
  const gateway = spawn(python, ["-m", "switchyard_gateway"], {
    cwd: source,
    detached: true,
    stdio: ["ignore", out, out],
    env: {
      ...passed,
      PYTHONPATH: path.join(source, "gateway", "src"),
      PYTHONUNBUFFERED: "1",
      SWITCHYARD_CONFIG_PATH: config,
      SWITCHYARD_HOST: "127.0.0.1",
      SWITCHYARD_PORT: String(port),
      SWITCHYARD_ADMIN_TOKEN: admin,
      SWITCHYARD_PROMPT_HASH_KEY: randomBytes(24).toString("hex"),
      SWITCHYARD_REQUEST_LOG_DIR: path.join(dir, "request-logs"),
      // Each go at a task is to be a go of its own: another harness asks with nothing left to chance, and would be
      // given back the reply to the same question from the time before.
      SWITCHYARD_RESPONSE_CACHE_ENTRIES: "0",
    },
  });
  let ended;
  gateway.on("error", (error) => (ended = error.message));
  gateway.on("exit", (code) => (ended ??= `it left with ${code}`));
  gateway.unref();

  const base = `http://127.0.0.1:${port}`;
  const giveUp = async (why) => {
    await stop(gateway.pid);
    fail(why);
  };
  for (const until = Date.now() + READY_MS; ; await sleep(200)) {
    if (ended === undefined && (await fetch(`${base}/readyz`, { signal: AbortSignal.timeout(2_000) }).then((response) => response.ok, () => false))) break;
    if (ended === undefined && Date.now() < until) continue;
    // Nothing has been asked of a model yet, so there is nothing in its log but how it started.
    console.log((await readFile(log, "utf8")).split("\n").slice(-30).join("\n"));
    await giveUp(`Switchyard did not start: ${ended ?? `it was not ready after ${READY_MS / 1000} seconds`}.`);
  }

  const made = await ask(`${base}/admin/keys`, admin, { method: "POST", body: { name: "ensemble-run", team: "ensemble", daily_budget_usd: limit } });
  if (!made.ok) await giveUp(`Switchyard did not make a key (HTTP ${made.status}: ${made.said}).`);
  const key = made.reply.api_key;
  if (onGithub) console.log(`::add-mask::${key}`);

  const tried = await ask(`${base}/v1/chat/completions`, key, {
    method: "POST",
    headers: { "X-Switchyard-Task": "ensemble.start.try", "X-Switchyard-Session": "start" },
    body: { model: name, messages: [{ role: "user", content: "Answer with one word: ready." }], max_tokens: 200 },
    timeoutMs: TRY_MS,
  }).catch((error) => ({ ok: false, status: 0, said: error instanceof Error ? error.message : String(error) }));
  if (!tried.ok) {
    if (tried.status === 404) {
      const listed = await ask(`${base}/v1/models`, key).catch(() => undefined);
      await giveUp(`Switchyard has no model called ${name}. It has: ${(listed?.reply?.data ?? []).map((one) => `switchyard/${one.id}`).join(", ")}.`);
    }
    await giveUp(`No model answered for ${model} (${tried.status === 0 ? "" : `HTTP ${tried.status}: `}${tried.said}).${missing.length === 0 ? "" : ` ${missing.join(" and ")} ${missing.length === 1 ? "is" : "are"} not in ${inSecrets}.`}`);
  }
  const answered = `${tried.headers.get("x-switchyard-provider")}/${tried.headers.get("x-switchyard-model")}`;
  console.log(`Switchyard is up at ${base}/v1. ${model} is answered by ${answered}, and the run may spend ${dollars(limit)}.`);
  if (Number(tried.headers.get("x-switchyard-fallbacks")) > 0) {
    const [first] = behind;
    const key = providers[first.provider]?.api_key_env;
    const why = missing.includes(key) ? `${key} is not in ${inSecrets}` : key ? `${key} may be wrong, or its service down` : "its service may be down";
    warn(`${first.provider}/${first.model}, the first choice of ${model}, did not answer: ${why}. ${answered} answers in its place, and the account of the run will say so.`);
  }

  const state = { url: `${base}/v1`, key, admin, pid: gateway.pid, model, limitUsd: limit, startedAt: new Date().toISOString(), version: values.version ?? "", config: path.basename(config) };
  await writeFile(path.join(dir, "switchyard.json"), `${JSON.stringify(state, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `url=${state.url}\nkey=${key}\n`);
}

/** What each part of a run cost: calls that were answered, and the tokens and dollars of all of them, those cut short included. */
const sum = (rows) =>
  rows.reduce(
    (all, row) => ({
      calls: all.calls + row.requests - row.errors,
      failed: all.failed + row.errors,
      fellBack: all.fellBack + row.fell_back,
      inputTokens: all.inputTokens + row.input_tokens,
      outputTokens: all.outputTokens + row.output_tokens,
      costUsd: Number((all.costUsd + row.cost_usd).toFixed(8)),
    }),
    { calls: 0, failed: 0, fellBack: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 },
  );
/** The rows put together by a name, what cost most first. */
const by = (what, rows, nameOf) => {
  const groups = new Map();
  for (const row of rows) groups.set(nameOf(row), [...(groups.get(nameOf(row)) ?? []), row]);
  return [...groups].map(([name, of]) => ({ [what]: name, ...sum(of) })).sort((a, b) => b.costUsd - a.costUsd || b.calls - a.calls || a[what].localeCompare(b[what]));
};
/** Who did a task of a benchmark, from the name of its session, where it was not the whole team. */
const CREW = /^bench:\d+:.+?-(alone|aider|without-([a-z_]+))(?:-\d+)?$/;
/**
 * Whose a call was: the role it was tagged with, as in ensemble.tech_lead.task_plan. In a benchmark that sets the
 * team against others, theirs are not put with the team's: each of them has a line of its own.
 */
const roleOf = (session, task) => {
  const [, crew, without] = CREW.exec(session) ?? [];
  if (crew !== undefined) return crew === "alone" ? "one agent alone" : crew === "aider" ? "Aider" : `the team without its ${without.replaceAll("_", " ")}`;
  const role = task.split(".")[1] ?? task;
  return session === "start" ? "the first question" : role.replaceAll("_", " ");
};

/** The gateway's account of everything asked of it since it was started. */
async function accountOf(state) {
  const base = state.url.replace(/\/v1$/, "");
  const read = async (route, init) => {
    const { ok, status, reply, said } = await ask(`${base}/admin${route}`, state.admin, init);
    if (!ok) throw new Error(`Switchyard answered ${route} with HTTP ${status}: ${said}`);
    return reply;
  };
  // Its ledger is written in batches, so what is still to be written is written first.
  await read("/flush", { method: "POST" });
  const endedAt = new Date().toISOString();
  const names = new Set();
  // Sessions are listed by the day, in UTC, and a run may go on past midnight.
  for (let day = Date.parse(state.startedAt.slice(0, 10)); day <= Date.parse(endedAt); day += 24 * 60 * 60 * 1000) {
    const listed = (await read(`/ledger/sessions?day=${new Date(day).toISOString().slice(0, 10)}&limit=1000`)).data;
    if (listed.length === 1000) warn("More than 1000 sessions were made in a day, and the account has the last 1000 of them.");
    for (const one of listed) names.add(one.session);
  }
  const sessions = [];
  for (const name of names) sessions.push(await read(`/ledger/sessions/${encodeURIComponent(name)}`));
  const answered = (session) => session.by_model.filter((row) => row.requests > row.errors);
  return {
    model: state.model,
    switchyard: state.version,
    config: state.config,
    startedAt: state.startedAt,
    endedAt,
    limitUsd: state.limitUsd,
    total: sum(sessions.map((session) => session.totals)),
    models: by("model", sessions.flatMap(answered), (row) => `${row.provider}/${row.model}`),
    roles: by("role", sessions.flatMap((session) => session.by_task.map((row) => ({ ...row, role: roleOf(session.session, row.task) }))), (row) => row.role),
    sessions: sessions.map((session) => ({ session: session.session, ...sum([session.totals]), models: answered(session).map((row) => `${row.provider}/${row.model}`) })).sort((a, b) => a.session.localeCompare(b.session)),
  };
}

function told(account) {
  const { total } = account;
  const line = (name, row) => `| ${name} | ${row.calls} | ${row.inputTokens.toLocaleString("en-US")} | ${row.outputTokens.toLocaleString("en-US")} | ${dollars(row.costUsd)} |`;
  const table = (what, rows) => [`| ${what} | Calls | Tokens in | Tokens out | Cost |`, "| --- | ---: | ---: | ---: | ---: |", ...rows, ""];
  const tasks = account.sessions.filter((session) => session.session.startsWith("bench:"));
  return [
    "## What it cost, by Switchyard's account",
    "",
    `**${dollars(total.costUsd)}** of the ${dollars(account.limitUsd)} it might spend, at the prices in Switchyard's config, in ${many(total.calls, "call")}${total.failed === 0 ? "" : ` and ${total.failed} more that got no answer`}.`,
    `${account.model} was answered by ${account.models.map((row) => `${row.model} (${many(row.calls, "call")})`).join(" and ") || "no model"}.`,
    "",
    ...table("Role", account.roles.map((row) => line(row.role, row))),
    ...(tasks.length === 0 ? [] : table("Task", tasks.map((row) => line(row.session.split(":").slice(2).join(":"), row)))),
  ].join("\n");
}

async function account(values) {
  const file = path.join(path.resolve(values.dir), "switchyard.json");
  const state = await readFile(file, "utf8").then(JSON.parse, () => undefined);
  if (state === undefined) return console.log("Switchyard was not started here, so there is no account to read.");
  try {
    const made = await accountOf(state);
    const text = told(made);
    console.log(text);
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
    if (values.out !== undefined) {
      await mkdir(path.dirname(path.resolve(values.out)), { recursive: true });
      await writeFile(path.resolve(values.out), `${JSON.stringify(made, null, 2)}\n`, "utf8");
    }
  } catch (error) {
    // The run is over and what it made is worth keeping, so an account that cannot be read ends nothing.
    warn(`Switchyard's account could not be read: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await stop(state.pid);
  }
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    source: { type: "string" },
    python: { type: "string" },
    config: { type: "string" },
    dir: { type: "string" },
    dollars: { type: "string", default: "1" },
    model: { type: "string" },
    // The commit of the source, for the account to say.
    version: { type: "string" },
    out: { type: "string" },
  },
});
const command = { start, account }[positionals[0]];
if (command === undefined || values.dir === undefined) fail("Usage: node scripts/switchyard.mjs start|account --dir <folder> ...");
await command(values);
