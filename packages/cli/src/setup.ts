/**
 * Getting the app ready on a machine: a check-up that says what the machine has and lacks, and a setup that
 * asks the few things the app has to be told.
 *
 * The check-up changes nothing and spends nothing. It looks, and says in a line each what is there, what is
 * worth knowing, and what has to be fixed before the app will work as it should.
 *
 * The setup asks for a model service and its key, a model, and a day's limit, and keeps them where the app
 * keeps its settings: in a file only this account can read. A key is typed without being shown, is put to its
 * service before it is kept, and is never printed. It writes nowhere but the app's own data folder.
 */
import { execFile } from "node:child_process";
import { access, chmod, constants, stat, statfs } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { ANTHROPIC_URL, defaultSandbox, describeSandbox, type SandboxStatus } from "@ensemble/core";
import { ModelAccess, RunError, SettingsStore, readCommit, type SavedService } from "@ensemble/server";
import { wrap } from "./term.js";

/** The model the team uses when nobody has chosen one. */
export const DEFAULT_MODEL = "gemma4:31b";
/** Where the app answers when nobody has said otherwise. */
export const DEFAULT_SERVER = "http://localhost:4317";
/** The oldest Node the app runs on, and the oldest git its record of commits works with. */
const NODE_NEEDED = 22;
const GIT_NEEDED = [2, 32] as const;

/** Where the app keeps what it knows, unless told otherwise. */
export const defaultDataDir = (): string => path.join(homedir(), ".ensemble");

/**
 * Switchyard, where the environment names it: SWITCHYARD_URL for where its OpenAI API is, and SWITCHYARD_API_KEY
 * for a key it made. Its models are then written switchyard/NAME, NAME being one of its routes.
 */
function switchyardFrom(env: NodeJS.ProcessEnv): SavedService[] {
  const key = env["SWITCHYARD_API_KEY"]?.trim();
  const url = env["SWITCHYARD_URL"]?.trim();
  if (!key && !url) return [];
  if (!key) throw new Error("SWITCHYARD_URL is set without SWITCHYARD_API_KEY. Switchyard answers only a key it made: set both, or neither.");
  if (!url) throw new Error("SWITCHYARD_API_KEY is set without SWITCHYARD_URL. Set it to where Switchyard's API is, such as http://switchyard:8080/v1.");
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("not http");
  } catch {
    throw new Error(`SWITCHYARD_URL must be an address in full, up to /v1, such as http://switchyard:8080/v1. It is "${url}".`);
  }
  return [{ id: "switchyard", kind: "switchyard", name: "Switchyard", baseUrl: url.replace(/\/+$/, ""), apiKey: key }];
}

/** The services beside Ollama that the environment sets up, each by its key: the same names other tools read. */
export function servicesIn(env: NodeJS.ProcessEnv): SavedService[] {
  return [
    ...(env["ANTHROPIC_API_KEY"]?.trim() ? [{ id: "anthropic", kind: "anthropic" as const, name: "Anthropic", baseUrl: env["ANTHROPIC_BASE_URL"]?.trim() || ANTHROPIC_URL, apiKey: env["ANTHROPIC_API_KEY"].trim() }] : []),
    ...(env["OPENAI_API_KEY"]?.trim() ? [{ id: "openai", kind: "openai" as const, name: "OpenAI", baseUrl: env["OPENAI_BASE_URL"]?.trim() || "https://api.openai.com/v1", apiKey: env["OPENAI_API_KEY"].trim() }] : []),
    ...(env["OPENROUTER_API_KEY"]?.trim() ? [{ id: "openrouter", kind: "openai" as const, name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: env["OPENROUTER_API_KEY"].trim() }] : []),
    ...switchyardFrom(env),
  ];
}

/** A model access as the app builds it: from what is kept, and from what the environment names. */
export async function accessFor(dataDir: string, env: NodeJS.ProcessEnv, more: { fetch?: typeof fetch } = {}): Promise<{ store: SettingsStore; access: ModelAccess }> {
  const dailyTokens = env["ENSEMBLE_DAILY_TOKENS"]?.trim() ? Number(env["ENSEMBLE_DAILY_TOKENS"]) : undefined;
  if (dailyTokens !== undefined && (!Number.isInteger(dailyTokens) || dailyTokens < 0)) throw new Error("ENSEMBLE_DAILY_TOKENS must be a whole number of tokens; 0 means no limit");
  const dailyUsd = env["ENSEMBLE_DAILY_USD"]?.trim() ? Number(env["ENSEMBLE_DAILY_USD"]) : undefined;
  if (dailyUsd !== undefined && (!Number.isFinite(dailyUsd) || dailyUsd < 0)) throw new Error("ENSEMBLE_DAILY_USD must be an amount in dollars; 0 means no limit");
  // A key in the environment sets a service up without the app.
  const envServices = servicesIn(env);
  // Opening the settings reads them and makes nothing: no folder and no file until something is kept.
  const store = await SettingsStore.open(dataDir);
  const access = new ModelAccess({
    store,
    envServices,
    ...(more.fetch === undefined ? {} : { fetch: more.fetch }),
    ...(env["OLLAMA_API_KEY"] ? { envKey: env["OLLAMA_API_KEY"] } : {}),
    // A name that is set and empty names no server: it is the same as no name.
    ...(env["OLLAMA_HOST"]?.trim() ? { host: env["OLLAMA_HOST"].trim() } : {}),
    ...(dailyTokens === undefined ? {} : { envDailyTokens: dailyTokens }),
    ...(dailyUsd === undefined ? {} : { envDailyUsd: dailyUsd }),
    ...(env["ENSEMBLE_EMBED_MODEL"] !== undefined ? { envEmbedModel: env["ENSEMBLE_EMBED_MODEL"].trim() } : {}),
    ...(env["ENSEMBLE_EMBED_HOST"]?.trim() ? { embedHost: env["ENSEMBLE_EMBED_HOST"].trim() } : {}),
  });
  return { store, access };
}

// ------------------------------------------------------------------ the check-up

/** What was found on the machine. The check-up is worked out from this and nothing else. */
export interface Facts {
  node: string;
  /** The version of git, or undefined when there is none. */
  git: string | undefined;
  platform: NodeJS.Platform;
  sandbox: SandboxStatus;
  /** The languages whose tools run where a run's commands run, and the ones whose do not, when that was asked. */
  languages?: { has: string[]; lacks: string[] };
  /** Whether the app's own files have been built. */
  built: { app: boolean; web: boolean };
  /** The version of the app's files here, where they are a checkout. */
  version?: string;
  data: {
    dir: string;
    exists: boolean;
    /** Whether the folder, or the place it would be made in, can be written to. */
    writable: boolean;
    /** Who may read the settings file, as the system has it, when there is one. */
    settingsMode?: number;
    freeBytes?: number;
  };
  model: {
    /** Whether any model service can be asked. */
    canRun: boolean;
    /** The services that are set up, by what a person calls them, and how many models each listed if it was asked. */
    services: { name: string; models?: number }[];
  };
  /** Why the app would refuse to start as things are, in its own words. */
  wrong?: string;
  /** The app, when it is running and answered. Its version is there where it says which it runs. */
  app?: { url: string; version?: string };
  /** Where the app was looked for. */
  server: string;
  discord: { on: boolean; answers: boolean };
  github: { on: boolean; repos: number };
}

export interface Finding {
  /** What was looked at, for a program that reads the check-up. */
  about: "node" | "git" | "sandbox" | "languages" | "built" | "data" | "settings" | "space" | "start" | "model" | "discord" | "github" | "app";
  /** ok: as it should be. note: works, and worth knowing. fix: something will not work until this is seen to. */
  state: "ok" | "note" | "fix";
  says: string;
}

const size = (bytes: number): string => (bytes >= 1024 ** 3 ? `${Math.floor(bytes / 1024 ** 3)} GB` : `${Math.max(1, Math.floor(bytes / 1024 ** 2))} MB`);
const numbers = (version: string): number[] => (version.match(/\d+/g) ?? []).map(Number);
const count = (n: number): string => n.toLocaleString("en-US");
/** Names in a row, the way they are said: A, B and C. */
const row = (names: readonly string[]): string => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** What the facts come to: one line for each thing looked at. */
export function checkUp(facts: Facts): Finding[] {
  const out: Finding[] = [];
  const found = (about: Finding["about"], state: Finding["state"], says: string): void => void out.push({ about, state, says });

  const node = numbers(facts.node)[0] ?? 0;
  if (node >= NODE_NEEDED) found("node", "ok", `Node ${facts.node}`);
  else found("node", "fix", `Node ${NODE_NEEDED} or newer is needed, and this is ${facts.node}. Get it from nodejs.org, or with your system's package manager.`);

  if (facts.git === undefined) {
    found("git", "note", "git is not installed. A run on a repository from GitHub cannot start without it, and no run's commits are recorded. Install git.");
  } else {
    const [major = 0, minor = 0] = numbers(facts.git);
    const enough = major > GIT_NEEDED[0] || (major === GIT_NEEDED[0] && minor >= GIT_NEEDED[1]);
    if (enough) found("git", "ok", `git ${facts.git}`);
    else found("git", "note", `git ${facts.git} is older than ${GIT_NEEDED.join(".")}, which the record of a run's commits needs. Runs still work, without that record.`);
  }

  // The sandbox says for itself why it cannot be had, and what to install where that would mend it.
  found("sandbox", facts.sandbox.kind !== "none" ? "ok" : facts.sandbox.refuses ? "fix" : "note", describeSandbox(facts.sandbox));

  // What a run can be made on here. The tools are looked for where a run's commands run, which is not always
  // where a person's own terminal finds them.
  if (facts.languages !== undefined) {
    const { has, lacks } = facts.languages;
    const missing = lacks.length === 0 ? "" : ` Not found where a run's commands run: ${row(lacks)}.`;
    if (has.length === 0) found("languages", "note", `No language's tools were found where a run's commands run, so a run on a project of your own cannot install or test it.${missing}`);
    else found("languages", "ok", `A run can install and test projects in ${row(has)}.${missing}`);
  }

  if (facts.built.app && facts.built.web) found("built", "ok", `The app is built${facts.version === undefined ? "" : `, at version ${facts.version}`}.`);
  else found("built", "fix", `The app has not been built here${facts.built.app ? ": its pages are missing" : ""}. Run ./install.sh in the app's folder, or npm ci, npm run build and npm run build:web.`);

  const { data } = facts;
  if (!data.writable) found("data", "fix", `The app keeps what it knows in ${data.dir}, and this account cannot write there. Choose another place with --data, or change who may write to it.`);
  else if (!data.exists) found("data", "ok", `The app will keep what it knows in ${data.dir}, which is made when something is first kept.`);
  else found("data", "ok", `The app keeps what it knows in ${data.dir}.`);
  if (data.settingsMode !== undefined && (data.settingsMode & 0o077) !== 0) {
    found("settings", "fix", `The settings file, where keys are kept, can be read by other accounts on this machine. Run: chmod 600 ${path.join(data.dir, "settings.json")}`);
  }
  if (data.freeBytes !== undefined && data.freeBytes < 1024 ** 3) {
    found("space", "note", `There is ${size(data.freeBytes)} free where the app keeps its runs. A run works on copies of its project, so a large project may not fit.`);
  }

  if (facts.wrong !== undefined) found("start", "fix", `The app would not start as things are: ${facts.wrong}.`);
  const { model } = facts;
  const asked = model.services.filter((service) => service.models !== undefined);
  if (!model.canRun) {
    if (facts.wrong === undefined) found("model", "note", "No model service is set up, so only the demo runs. Run ensemble setup, or add a key in the app's Settings.");
  } else if (asked.length === 0) {
    const one = model.services.length === 1;
    found("model", "ok", `${one ? "A model service is" : "Model services are"} set up: ${row(model.services.map((service) => service.name))}. ${one ? "It was" : "They were"} not asked.`);
  } else {
    for (const service of asked) {
      if (service.models === 0) found("model", "fix", `${service.name} did not answer with any models. Check its key and its address in the app's Settings, and that this machine can reach it.`);
      else found("model", "ok", `${service.name} answered, with ${service.models === 1 ? "one model" : `${count(service.models ?? 0)} models`} to choose from.`);
    }
  }

  if (facts.discord.on) {
    if (facts.discord.answers) found("discord", "ok", "The bot on Discord is on, and knows whom it answers.");
    else found("discord", "note", "The bot on Discord is on and answers nobody yet. Settings shows the code to send it.");
  }
  if (facts.github.on) found("github", "ok", `Pull requests on GitHub are on, for ${facts.github.repos === 1 ? "one repository" : `${facts.github.repos} repositories`}.`);

  if (facts.app === undefined) found("app", "note", `The app did not answer at ${facts.server}. Start it with: ensemble ui. If it runs somewhere else, say where with --server.`);
  else if (facts.app.version !== undefined && facts.version !== undefined && facts.app.version !== facts.version) {
    found("app", "note", `The app is running at ${facts.app.url}, at version ${facts.app.version}. The files here are at ${facts.version}: restart the app to take them up.`);
  } else found("app", "ok", `The app is running at ${facts.app.url}${facts.app.version === undefined ? "" : `, at version ${facts.app.version}`}.`);
  return out;
}

const run = (file: string, args: string[]): Promise<string | undefined> =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: 10_000 }, (error, stdout) => resolve(error ? undefined : String(stdout)));
  });
const there = (target: string, mode = constants.F_OK): Promise<boolean> =>
  access(target, mode).then(
    () => true,
    () => false,
  );

export interface LookOptions {
  dataDir: string;
  env: NodeJS.ProcessEnv;
  /** The folder the app's own files are in. */
  root: string;
  /** Where the app answers, when it is running. */
  server: string;
  /** Ask the model services whether they answer. It costs nothing, and takes a moment. */
  online: boolean;
  fetch?: typeof fetch;
  /** Asks the machine which languages' tools it has. Left out, that is not looked at. */
  languages?: () => Promise<{ has: string[]; lacks: string[] }>;
}

/** Look at the machine. Nothing is changed: a data folder that is not there is not made. */
export async function look(options: LookOptions): Promise<Facts> {
  const ask = options.fetch ?? fetch;
  const { dataDir } = options;
  const exists = await there(dataDir);
  // Where there is no folder yet, what matters is whether one can be made: the nearest folder above that exists.
  let above = dataDir;
  while (!(await there(above)) && path.dirname(above) !== above) above = path.dirname(above);
  const writable = await there(above, constants.W_OK);
  const settings = await stat(path.join(dataDir, "settings.json")).catch(() => undefined);
  const free = await statfs(above).then(
    (found) => found.bavail * found.bsize,
    () => undefined,
  );

  let model: Facts["model"] = { canRun: false, services: [] };
  let wrong: string | undefined;
  let discord = { on: false, answers: false };
  let github = { on: false, repos: 0 };
  try {
    const { store, access: models } = await accessFor(dataDir, options.env, options.fetch === undefined ? {} : { fetch: options.fetch });
    const ready = models.services.filter((service) => service.ready);
    const listed = models.canRun && options.online ? await models.listModels().catch(() => [] as string[]) : undefined;
    // A model on any service but Ollama's own is named with its service in front.
    const of = (id: string): number => (listed ?? []).filter((name) => name.startsWith(`${id}/`)).length;
    const elsewhere = ready.filter((service) => service.kind !== "ollama").reduce((sum, service) => sum + of(service.id), 0);
    model = {
      canRun: models.canRun,
      services: ready.map((service) => ({ name: service.name, ...(listed === undefined ? {} : { models: service.kind === "ollama" ? listed.length - elsewhere : of(service.id) }) })),
    };
    discord = { on: store.discord.on, answers: store.discord.owner !== undefined };
    github = { on: store.github.on, repos: store.github.repos.length };
  } catch (error) {
    wrong = error instanceof Error ? error.message : String(error);
  }

  // Anything may be listening at that address. Only the app says whether it asks for a password, and it says so
  // to anyone; which version it runs it says only to its owner, or where it asks for no password.
  const said = (pathname: string): Promise<unknown> =>
    ask(`${options.server}${pathname}`, { signal: AbortSignal.timeout(3000), redirect: "error" }).then(
      (response) => (response.ok ? response.json().catch(() => undefined) : undefined),
      () => undefined,
    );
  const session = (await said("/api/session")) as { required?: unknown } | undefined;
  let app: Facts["app"];
  if (typeof session?.required === "boolean") {
    const state = (await said("/api/state")) as { version?: { commit?: unknown } } | undefined;
    app = { url: options.server, ...(typeof state?.version?.commit === "string" ? { version: state.version.commit } : {}) };
  }

  const git = /(\d+\.\d+(\.\d+)?)/.exec((await run("git", ["--version"])) ?? "")?.[1];
  const version = await readCommit(options.root).catch(() => undefined);
  const sandbox = (await defaultSandbox()).status;
  // Where no command of a run may start at all, there is nothing to ask.
  const languages = sandbox.kind === "none" && sandbox.refuses ? undefined : await options.languages?.().catch(() => undefined);
  return {
    node: process.versions.node,
    git,
    platform: process.platform,
    sandbox,
    ...(languages === undefined ? {} : { languages }),
    built: { app: await there(path.join(options.root, "packages", "server", "dist", "index.js")), web: await there(path.join(options.root, "packages", "web", "dist", "index.html")) },
    ...(version === undefined ? {} : { version }),
    data: { dir: dataDir, exists, writable, ...(settings === undefined ? {} : { settingsMode: settings.mode & 0o777 }), ...(free === undefined ? {} : { freeBytes: free }) },
    model,
    ...(wrong === undefined ? {} : { wrong }),
    ...(app === undefined ? {} : { app }),
    server: options.server,
    discord,
    github,
  };
}

const MARK: Record<Finding["state"], string> = { ok: "ok  ", note: "note", fix: "FIX " };

/** A line folded to a screen's width, with what it starts with standing to the left of all the rest. */
const hang = (lead: string, text: string, width: number | undefined): string =>
  width === undefined ? `${lead}${text}` : `${lead}${wrap(text, Math.min(width, 100), " ".repeat(lead.length)).slice(lead.length)}`;

/** Say what a check-up found, and in a last line what it comes to. Given a width, every line is folded to it. */
export function report(findings: readonly Finding[], width?: number): string {
  const fixes = findings.filter((one) => one.state === "fix").length;
  const notes = findings.filter((one) => one.state === "note").length;
  const things = (n: number, one: string, many: string): string => (n === 1 ? one : many.replace("N", String(n)));
  const last =
    fixes > 0
      ? `${things(fixes, "One thing has", "N things have")} to be fixed before the app will work as it should. ${fixes === 1 ? "It is" : "They are"} marked FIX above.`
      : notes > 0
        ? `Nothing has to be fixed. ${things(notes, "One thing is", "N things are")} worth knowing, marked note above.`
        : "Everything the app needs is here.";
  return `${findings.map((one) => hang(`${MARK[one.state]}  `, one.says, width)).join("\n")}\n\n${hang("", last, width)}\n`;
}

/** The check-up, from its arguments to its last line. Returns the code to leave with: 1 when something has to be fixed. */
export async function doctor(options: Omit<LookOptions, "online"> & { online?: boolean; json?: boolean; width?: number }, write: (text: string) => void): Promise<number> {
  const facts = await look({ ...options, online: options.online ?? true });
  const findings = checkUp(facts);
  write(options.json === true ? `${JSON.stringify({ findings, facts }, null, 2)}\n` : report(findings, options.width));
  return findings.some((one) => one.state === "fix") ? 1 : 0;
}

// ------------------------------------------------------------------ the setup

/** How many names of models are shown at once. */
const SHOWN = 12;

/** What the setup says things with, and asks with. */
export interface Desk {
  write(text: string): void;
  ask(question: string): Promise<string>;
  /** Ask for one line that is not shown as it is typed. */
  secret(question: string): Promise<string>;
  /** Whether there is a person to ask. */
  interactive: boolean;
  /** How wide the screen is, where what is said should be folded to fit it. */
  columns?: number;
}

/**
 * A keyboard and a screen for the setup: lines asked for one at a time, and one kind that is not shown.
 * `left` is called when the person leaves before the end, with Ctrl-C or by closing the input.
 */
export function keyboard(left: () => void, input: NodeJS.ReadStream = process.stdin, output: NodeJS.WriteStream = process.stdout): Desk & { close(): void } {
  const person = input.isTTY === true && output.isTTY === true;
  let muted = false;
  let done = false;
  const screen = new Writable({
    write(chunk: Buffer | string, _encoding, written) {
      if (muted) written();
      else output.write(chunk, () => written());
    },
  });
  const lines = person ? createInterface({ input, output: screen, terminal: true }) : createInterface({ input, terminal: false });
  const leave = (): void => {
    if (done) return;
    done = true;
    muted = false;
    left();
  };
  lines.on("SIGINT", leave);
  lines.on("close", leave);
  return {
    write: (text) => void output.write(text),
    ask: (question) => new Promise((resolve) => lines.question(question, resolve)),
    secret: (question) =>
      new Promise((resolve) => {
        // The question is written by hand, and then the screen says nothing until the line is in.
        output.write(question);
        muted = person;
        lines.question("", (answer) => {
          muted = false;
          if (person) output.write("\n");
          resolve(answer);
        });
      }),
    interactive: person,
    // A terminal that does not know its own width says 0: nothing is folded for it.
    ...(person && typeof output.columns === "number" && output.columns > 0 ? { columns: output.columns } : {}),
    close: () => {
      done = true;
      lines.close();
    },
  };
}

/** A count of tokens as a person types it: 2000000, 2,000,000, 500k or 2m. Not a number when it is none of these. */
export function tokensTyped(typed: string): number {
  const found = /^(\d+)(?:\.(\d+))?\s*([km])?$/i.exec(typed.trim().replaceAll(",", "").replaceAll("_", ""));
  if (found === null) return Number.NaN;
  const [, whole = "", part, unit] = found;
  // A part of a token is no count. Half a million is.
  if (unit === undefined) return part === undefined ? Number(whole) : Number.NaN;
  const amount = Number(`${whole}.${part ?? "0"}`) * (unit.toLowerCase() === "k" ? 1_000 : 1_000_000);
  return Number.isInteger(amount) ? amount : Math.round(amount);
}

interface Choice {
  name: "ollama" | "local" | "anthropic" | "openrouter" | "none";
  says: string;
}
const SERVICES: Choice[] = [
  { name: "ollama", says: "Ollama Cloud, with a key from ollama.com/settings/keys" },
  { name: "local", says: "A model server on this machine or your network that speaks the OpenAI API, such as Ollama or LM Studio" },
  { name: "anthropic", says: "Anthropic, with a key from console.anthropic.com" },
  { name: "openrouter", says: "OpenRouter, with a key from openrouter.ai/keys" },
  { name: "none", says: "None for now. Only the demo runs until one is added in the app's Settings" },
];
const NONE = SERVICES.findIndex((choice) => choice.name === "none") + 1;
const LOCAL_ADDRESS = "http://localhost:11434/v1";

export interface SetupOptions {
  dataDir: string;
  env: NodeJS.ProcessEnv;
  root: string;
  server: string;
  /** Ask nothing where a model service is already set up: for an install that is run again to bring the app up to date. */
  ifNeeded?: boolean;
  fetch?: typeof fetch;
}

/**
 * Ask what the app has to be told, and keep it. Returns the code to leave with: 0 when the app is ready to be
 * started, 1 when something has to be fixed first, 2 when nobody was there to ask.
 */
export async function setup(options: SetupOptions, desk: Desk): Promise<number> {
  const say = (text = "", lead = ""): void => desk.write(`${hang(lead, text, desk.columns)}\n`);
  if (!desk.interactive) {
    say("Setup asks a few questions, and nobody is here to answer them. Run it in a terminal.");
    say("To set the app up without questions, name the model key where the app is started: OLLAMA_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, OPENROUTER_API_KEY, or SWITCHYARD_API_KEY with SWITCHYARD_URL.");
    return 2;
  }
  // What is kept is read before a word is said, so that the first lines fit what is found. Reading makes nothing.
  const opened = await accessFor(options.dataDir, options.env, options.fetch === undefined ? {} : { fetch: options.fetch }).catch(() => undefined);
  const asking = !(options.ifNeeded === true && opened?.access.canRun === true);
  say("Ensemble setup");
  if (asking) say(`It asks for a model service, a model and a day's limit, and keeps them in ${options.dataDir}. Nothing else on this machine is changed.`);
  say();

  // The file the keys are in is the app's own. Where other accounts can read it, that is put right before a key goes in.
  const file = path.join(options.dataDir, "settings.json");
  const kept = await stat(file).catch(() => undefined);
  if (kept !== undefined && (kept.mode & 0o077) !== 0 && (await chmod(file, 0o600).then(() => true, () => false))) {
    say("The settings file could be read by other accounts on this machine. Only this account can read it now.");
    say();
  }

  // What has to be right before anything is asked: the machine can run the app at all.
  const facts = await look({ ...options, online: false });
  const before = checkUp(facts).filter((one) => one.state === "fix");
  // Settings that could not be read are among what has to be fixed: the app would not start over them either.
  if (before.length > 0 || opened === undefined) {
    desk.write(report(before, desk.columns));
    return 1;
  }
  const models = opened.access;
  // The app reads its settings when it starts, and writes all of them back when one changes.
  if (asking && facts.app !== undefined) {
    say(`The app is running at ${facts.app.url}. It reads its settings when it starts and writes them back when one changes, so what is set here while it runs can be lost.`);
    say("Change these in the app's Settings instead, or stop the app and run setup again.");
    return 1;
  }
  const failed = (error: unknown): string => (error instanceof RunError ? error.message : `That did not work: ${error instanceof Error ? error.message : String(error)}`);
  /** A yes or a no. An empty line is the answer in capitals. */
  const yes = async (question: string, otherwise: boolean): Promise<boolean> => {
    for (;;) {
      const answer = (await desk.ask(`${question} ${otherwise ? "[Y/n]" : "[y/N]"} `)).trim().toLowerCase();
      if (answer === "") return otherwise;
      if (answer === "y" || answer === "yes") return true;
      if (answer === "n" || answer === "no") return false;
      say("Answer y or n.");
    }
  };
  /** Ask for a key and try it, up to three times. Gives back whether one was kept. */
  const keyed = async (keep: (key: string) => Promise<void>): Promise<boolean> => {
    for (let tries = 0; tries < 3; tries++) {
      const key = (await desk.secret("The key, which is not shown as you type: ")).trim();
      if (key === "") {
        say("No key was given.");
        return false;
      }
      try {
        await keep(key);
        return true;
      } catch (error) {
        say(failed(error));
      }
    }
    say("That is three tries.");
    return false;
  };
  /** Set one kind of service up. Gives back the name its models go by when it is kept, and nothing when it is not. */
  const take = async (chosen: Choice["name"]): Promise<string | undefined> => {
    if (chosen === "ollama") {
      if (models.keySource === "environment") {
        say("Its key is named where the app is started (OLLAMA_API_KEY), and that one is used.");
        return "";
      }
      if (!(await keyed((key) => models.setKey(key)))) return undefined;
      say("The key is kept.");
      return "";
    }
    if (chosen === "local") {
      const address = (await desk.ask(`Its address [${LOCAL_ADDRESS}] `)).trim() || LOCAL_ADDRESS;
      try {
        await models.setService({ kind: "openai", id: "local", name: "Local", address });
      } catch (error) {
        say(failed(error));
        return undefined;
      }
      say(`It is kept as "local", at ${address}.`);
      return "local/";
    }
    const name = chosen === "anthropic" ? "Anthropic" : "OpenRouter";
    if (!(await keyed((key) => models.setService({ kind: chosen === "anthropic" ? "anthropic" : "openai", id: chosen, name, key })))) return undefined;
    say(`${name} is set up, and its key is kept.`);
    return `${chosen}/`;
  };

  const ready = models.services.filter((service) => service.ready);
  if (!asking) {
    say(`${row(ready.map((service) => service.name))} ${ready.length === 1 ? "is" : "are"} already set up, so nothing is asked. To change that, run ensemble setup, or use the app's Settings.`);
    say();
  }
  // Everything from here to the last look at the machine is the asking.
  if (asking) say("1. The model service");
  let choose = asking;
  if (asking && ready.length > 0) {
    say(`Already set up: ${row(ready.map((service) => `${service.name}${service.hint === "" ? "" : ` (a key ending in ${service.hint})`}`))}.`);
    choose = await yes("Add another, or change one?", false);
  }
  // The service whose models are offered first: the one just set up.
  let prefix: string | undefined;
  while (choose) {
    for (const [index, choice] of SERVICES.entries()) say(choice.says, `  ${index + 1}  `);
    let chosen: Choice["name"];
    for (;;) {
      const answer = (await desk.ask(`Which one? [1-${SERVICES.length}] `)).trim();
      const picked = /^\d+$/.test(answer) ? SERVICES[Number(answer) - 1] : undefined;
      if (picked !== undefined) {
        chosen = picked.name;
        break;
      }
      say(`Answer with a number from 1 to ${SERVICES.length}.`);
    }
    if (chosen === "none") {
      say(models.canRun ? "Nothing was added." : "No model service. The demo still runs, and one can be added in the app's Settings.");
      break;
    }
    prefix = await take(chosen);
    if (prefix !== undefined) break;
    say(`Nothing was kept. Choose again, or ${NONE} to go on without.`);
  }
  if (asking) say();

  if (asking && models.canRun) {
    say("2. The model");
    const now = models.models;
    let pick = true;
    if (now.strong !== undefined) {
      const others = [now.fast !== undefined && now.fast !== now.strong ? `its lighter roles ${now.fast}` : "", now.aide !== undefined && now.aide !== now.strong ? `the aide ${now.aide}` : ""].filter((one) => one !== "");
      say(`Chosen already: the team uses ${row([now.strong, ...others])}.`);
      pick = await yes("Choose another?", false);
    }
    if (pick) {
      const listed = (await models.listModels().catch(() => [] as string[])).sort();
      // The models of the service just set up come first: they are what the person came for.
      const mine = prefix === undefined || prefix === "" ? listed : listed.filter((name) => name.startsWith(prefix as string));
      const show = (names: readonly string[], one: string, many: string): void => {
        say(`${names.length === 1 ? one : many.replace("N", count(names.length))}${names.length > SHOWN ? `. The first ${SHOWN}` : ""}:`);
        for (const name of names.slice(0, SHOWN)) say(`  ${name}`);
      };
      const elsewhere = prefix !== undefined && prefix !== "";
      if (mine.length > 0) show(mine, "One model can be used", "N models can be used");
      else say(`The service did not list its models just now. Name one as the service spells it${elsewhere ? `, with ${prefix} in front` : ""}.`);
      // A bare name can only be meant for the service just set up, where Ollama's own is not there to take it.
      const services = models.services.filter((service) => service.ready);
      const fronts = services.filter((service) => service.kind !== "ollama").map((service) => `${service.id}/`);
      const whole = (name: string): string => (elsewhere && !services.some((service) => service.kind === "ollama") && !fronts.some((front) => name.startsWith(front)) ? `${prefix}${name}` : name);
      if (mine.length > SHOWN) say("Type part of a name to see the ones that match.");
      const wanted = now.strong ?? (options.env["ENSEMBLE_MODEL"]?.trim() || DEFAULT_MODEL);
      let offer = elsewhere ? (mine[0] ?? "") : listed.length === 0 || listed.includes(wanted) ? wanted : (mine[0] ?? "");
      say("Name the model the team and the aide should use.");
      for (;;) {
        const typed = (await desk.ask(offer === "" ? "Model: " : `Model [${offer}]: `)).trim() || offer;
        if (typed === "") {
          say("Name a model, as its service spells it.");
          continue;
        }
        // Part of a name is answered with the names it is part of.
        const matches = listed.includes(typed) ? [] : listed.filter((name) => name.toLowerCase().includes(typed.toLowerCase()));
        if (matches.length > 0) {
          show(matches, "One model has that in its name", "N models have that in their names");
          offer = matches[0] ?? offer;
          continue;
        }
        const answer = listed.includes(typed) ? typed : whole(typed);
        try {
          await models.setModels({ ...now, strong: answer, fast: answer, aide: answer });
          say(`The team and the aide use ${answer}. Settings can give single roles another.`);
          break;
        } catch (error) {
          say(failed(error));
        }
      }
    }
    say();

    say("3. A day's limit");
    const limit = models.dailyTokens;
    say(`The most tokens all runs together may use in a day: a count such as 2m, or 0 for no limit. An empty line keeps ${limit === 0 ? "no limit" : count(limit)}.`);
    for (;;) {
      const answer = (await desk.ask("Tokens in a day: ")).trim();
      if (answer === "") break;
      const tokens = tokensTyped(answer);
      try {
        await models.setDailyTokens(tokens);
        say(tokens === 0 ? "No limit." : `Runs stop for the day at ${count(tokens)} tokens.`);
        break;
      } catch (error) {
        say(failed(error));
      }
    }
    say();
  }

  say("What this machine has");
  const after = await look({ ...options, online: true });
  // That the app is not running yet is what the last lines are about, so it is not said twice.
  const findings = checkUp(after).filter((one) => !(one.about === "app" && after.app === undefined));
  desk.write(report(findings, desk.columns));
  if (after.app === undefined) {
    say();
    say("Start the app with: ensemble ui");
    say(`Then open ${DEFAULT_SERVER} in a browser. Everything asked here can be changed in its Settings.`);
    if (!after.discord.on && !after.github.on) say("Messages on Discord and draft pull requests on GitHub are off. Both are turned on in Settings.");
  }
  return findings.some((one) => one.state === "fix") ? 1 : 0;
}
