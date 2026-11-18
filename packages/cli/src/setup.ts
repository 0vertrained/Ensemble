/**
 * Getting the app ready on a machine: a check-up that says what the machine has and lacks.
 *
 * The check-up changes nothing and spends nothing. It looks, and says in a line each what is there, what is
 * worth knowing, and what has to be fixed before the app will work as it should.
 */
import { execFile } from "node:child_process";
import { access, constants, stat, statfs } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { ANTHROPIC_URL, defaultSandbox, describeSandbox, type SandboxStatus } from "@ensemble/core";
import { ModelAccess, SettingsStore, readCommit, type SavedService } from "@ensemble/server";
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

/** A model access as the app builds it: from what is kept, and from what the environment names. */
export async function accessFor(dataDir: string, env: NodeJS.ProcessEnv, more: { fetch?: typeof fetch } = {}): Promise<{ store: SettingsStore; access: ModelAccess }> {
  const dailyTokens = env["ENSEMBLE_DAILY_TOKENS"]?.trim() ? Number(env["ENSEMBLE_DAILY_TOKENS"]) : undefined;
  if (dailyTokens !== undefined && (!Number.isInteger(dailyTokens) || dailyTokens < 0)) throw new Error("ENSEMBLE_DAILY_TOKENS must be a whole number of tokens; 0 means no limit");
  const dailyUsd = env["ENSEMBLE_DAILY_USD"]?.trim() ? Number(env["ENSEMBLE_DAILY_USD"]) : undefined;
  if (dailyUsd !== undefined && (!Number.isFinite(dailyUsd) || dailyUsd < 0)) throw new Error("ENSEMBLE_DAILY_USD must be an amount in dollars; 0 means no limit");
  // A key in the environment sets a service up without the app: the same names other tools read.
  const envServices: SavedService[] = [
    ...(env["ANTHROPIC_API_KEY"]?.trim() ? [{ id: "anthropic", kind: "anthropic" as const, name: "Anthropic", baseUrl: env["ANTHROPIC_BASE_URL"]?.trim() || ANTHROPIC_URL, apiKey: env["ANTHROPIC_API_KEY"].trim() }] : []),
    ...(env["OPENAI_API_KEY"]?.trim() ? [{ id: "openai", kind: "openai" as const, name: "OpenAI", baseUrl: env["OPENAI_BASE_URL"]?.trim() || "https://api.openai.com/v1", apiKey: env["OPENAI_API_KEY"].trim() }] : []),
    ...(env["OPENROUTER_API_KEY"]?.trim() ? [{ id: "openrouter", kind: "openai" as const, name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: env["OPENROUTER_API_KEY"].trim() }] : []),
  ];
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
  about: "node" | "git" | "sandbox" | "built" | "data" | "settings" | "space" | "start" | "model" | "discord" | "github" | "app";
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
  if (facts.github.on) found("github", "ok", `Pull requests on GitHub are on, for ${facts.github.repos === 1 ? "one fork" : `${facts.github.repos} forks`}.`);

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
  return {
    node: process.versions.node,
    git,
    platform: process.platform,
    sandbox: (await defaultSandbox()).status,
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
