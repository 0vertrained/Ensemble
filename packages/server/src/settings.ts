/**
 * What the owner sets in the app itself: the model services and their keys, which model does what, the daily
 * limit, what is let in from outside (the web, and tool servers with their keys), and where a message goes
 * when something needs them.
 *
 * A key is entered in the app, over the private network, and kept in one
 * file inside the data folder. That folder is hidden from every command a
 * run executes, and no agent can read it. A key is never sent back to a
 * page: a page learns only where the key comes from and its last characters.
 */
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  ANTHROPIC_URL,
  AnthropicProvider,
  BackedProvider,
  OLLAMA_CLOUD_URL,
  OllamaEmbedder,
  OllamaProvider,
  OpenAiProvider,
  ROLES,
  RoutedProvider,
  SERVICE_ID,
  joinModel,
  splitModel,
  switchyardProvider,
  type ModelProvider,
  type RoleId,
} from "@ensemble/core";
import { OllamaAccount } from "./account.js";
import { savedDiscord, type SavedDiscord } from "./discord.js";
import { savedGithub, type SavedGithub } from "./github.js";
import { savedNotify, type SavedNotify } from "./notify.js";
import { savedServers, savedWeb, type SavedToolServer, type SavedWeb } from "./outside.js";
import { RunError } from "./runs.js";

/**
 * The ways a service beside Ollama can be spoken to. Switchyard speaks the OpenAI API and is also told, on each
 * call, which role made it and which run it belongs to, for the account it keeps.
 */
export type ServiceKind = "openai" | "anthropic" | "switchyard";

/** A model service beside Ollama, as it is kept. */
export interface SavedService {
  /** What it goes by in a model's name: anthropic/claude-sonnet-5-5. */
  id: string;
  kind: ServiceKind;
  /** What a person calls it. */
  name: string;
  baseUrl: string;
  apiKey?: string;
}

/** Which model does what, where the owner has chosen. Anything left out falls to the model the app was started with. */
export interface ModelChoices {
  /** For the roles that design, write and check code. */
  strong?: string;
  /** For the lighter roles. */
  fast?: string;
  /** For the aide a person talks with. */
  aide?: string;
  /** For one role, whatever its tier's model is. */
  roles?: Partial<Record<RoleId, string>>;
  /** The models to turn to, in order, when one does not answer. */
  backups?: string[];
}

/** What a page may know about a model service. Never its key. */
export interface ServiceView {
  id: string;
  kind: "ollama" | ServiceKind;
  name: string;
  address: string;
  /** Where its key comes from. A service with none is one that needs none, or one that is not set up. */
  key: KeySource;
  /** The end of the key, so the owner can tell which one is in use. */
  hint: string;
  /** Whether a model on it can be asked. Ollama is always listed, and is ready only with a key or a server of its own. */
  ready: boolean;
  /** Whether it can be removed here. Not Ollama, and not one set where the app was started. */
  removable: boolean;
}

/** The service a model's name belongs to when it names none. */
export const STANDARD_SERVICE = "ollama";

/** How many backups a call may go through. Each one is a whole round of attempts on another service. */
export const MOST_BACKUPS = 3;

interface Saved {
  ollamaApiKey?: string;
  dailyTokens?: number;
  dailyUsd?: number;
  boostModel?: string;
  embedModel?: string;
  services?: SavedService[];
  models?: ModelChoices;
  /** Whether the web can be looked at, and by whom. */
  web?: SavedWeb;
  /** The tool servers the owner connected, with their keys and what each tool is allowed. */
  toolServers?: SavedToolServer[];
  /** Whether the owner is sent a message when something needs them, and where it goes. */
  notify?: SavedNotify;
  /** Whether a finished run may be offered as a pull request, with which token, and on which repositories. */
  github?: SavedGithub;
  /** The bot on Discord the owner talks to: its token, and the one account it answers. */
  discord?: SavedDiscord;
}

/** The embedding model the wiki's search by meaning starts with. Any model the service embeds with can take its place. */
export const DEFAULT_EMBED_MODEL = "embeddinggemma";

export class SettingsStore {
  private constructor(
    private readonly file: string,
    private saved: Saved,
  ) {}

  static async open(dataDir: string): Promise<SettingsStore> {
    const file = path.join(dataDir, "settings.json");
    let saved: Saved = {};
    try {
      const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
      if (typeof parsed === "object" && parsed !== null) saved = parsed as Saved;
    } catch {
      // No file yet, or one that cannot be read: start empty.
    }
    return new SettingsStore(file, saved);
  }

  get ollamaApiKey(): string | undefined {
    return typeof this.saved.ollamaApiKey === "string" && this.saved.ollamaApiKey !== "" ? this.saved.ollamaApiKey : undefined;
  }

  get dailyTokens(): number | undefined {
    return typeof this.saved.dailyTokens === "number" ? this.saved.dailyTokens : undefined;
  }

  get dailyUsd(): number | undefined {
    return typeof this.saved.dailyUsd === "number" ? this.saved.dailyUsd : undefined;
  }

  get boostModel(): string | undefined {
    return typeof this.saved.boostModel === "string" && this.saved.boostModel !== "" ? this.saved.boostModel : undefined;
  }

  /** The embedding model the owner chose. An empty name is a choice too: search by words alone. */
  get embedModel(): string | undefined {
    return typeof this.saved.embedModel === "string" ? this.saved.embedModel : undefined;
  }

  /** The services added in the app. A file edited by hand into something else gives none of the broken ones. */
  get services(): SavedService[] {
    if (!Array.isArray(this.saved.services)) return [];
    return this.saved.services.filter(
      (service): service is SavedService =>
        typeof service === "object" &&
        service !== null &&
        typeof service.id === "string" &&
        SERVICE_ID.test(service.id) &&
        service.id !== STANDARD_SERVICE &&
        (service.kind === "openai" || service.kind === "anthropic" || service.kind === "switchyard") &&
        typeof service.name === "string" &&
        typeof service.baseUrl === "string",
    );
  }

  get models(): ModelChoices {
    const kept = this.saved.models;
    if (typeof kept !== "object" || kept === null) return {};
    const name = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
    const roles: Partial<Record<RoleId, string>> = {};
    for (const [role, model] of Object.entries(typeof kept.roles === "object" && kept.roles !== null ? kept.roles : {})) {
      if (role in ROLES && name(model) !== undefined) roles[role as RoleId] = model as string;
    }
    const strong = name(kept.strong);
    const fast = name(kept.fast);
    const aide = name(kept.aide);
    return {
      ...(strong === undefined ? {} : { strong }),
      ...(fast === undefined ? {} : { fast }),
      ...(aide === undefined ? {} : { aide }),
      roles,
      backups: (Array.isArray(kept.backups) ? kept.backups : []).flatMap((model) => name(model) ?? []).slice(0, MOST_BACKUPS),
    };
  }

  /** Whether the web can be looked at, and by whom. Off until the owner turns it on. */
  get web(): SavedWeb {
    return savedWeb(this.saved.web);
  }

  /** The tool servers the owner connected. Their keys are in here, so this is never sent to a page as it is. */
  get toolServers(): SavedToolServer[] {
    return savedServers(this.saved.toolServers);
  }

  /** Whether the owner is sent a message when something needs them, and where. A token is in here, so this is never sent to a page as it is. */
  get notify(): SavedNotify {
    return savedNotify(this.saved.notify);
  }

  /** The bot on Discord and whom it answers. The token is in here, so this is never sent to a page as it is. */
  get discord(): SavedDiscord {
    return savedDiscord(this.saved.discord);
  }

  /** Whether pull requests may be opened, and where. The token is in here, so this is never sent to a page as it is. */
  get github(): SavedGithub {
    return savedGithub(this.saved.github);
  }

  async update(change: (saved: Saved) => void): Promise<void> {
    const next = { ...this.saved };
    change(next);
    await mkdir(path.dirname(this.file), { recursive: true });
    // Written beside the file and moved into place, readable by this account only from its first byte.
    const draft = `${this.file}.${process.pid}.tmp`;
    await writeFile(draft, JSON.stringify(next, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    await chmod(draft, 0o600);
    await rename(draft, this.file);
    this.saved = next;
  }
}

export interface ModelAccessOptions {
  store: SettingsStore;
  /** OLLAMA_API_KEY. When set it wins, and the app cannot change it. */
  envKey?: string;
  /** OLLAMA_HOST. A server on this machine needs no key. */
  host?: string;
  /** ENSEMBLE_DAILY_TOKENS: the limit until the owner sets one in the app. 0 or absent is no limit. */
  envDailyTokens?: number;
  /** ENSEMBLE_DAILY_USD: the same, in dollars, checked against what the model service says the account spent. */
  envDailyUsd?: number;
  /** ENSEMBLE_EMBED_MODEL: the embedding model for the wiki's search, until the owner names one in the app. */
  envEmbedModel?: string;
  /**
   * ENSEMBLE_EMBED_HOST: an Ollama that makes the embeddings, where the one that serves the team does not. It is
   * never sent the model key: that key belongs to the service the team talks to.
   */
  embedHost?: string;
  /**
   * Services named where the app was started, by a key in its environment (ANTHROPIC_API_KEY and the like). They
   * are there without being added in the app, and the app cannot change or remove them.
   */
  envServices?: SavedService[];
  /** The clock, for the account's figures. Replaced in tests. */
  now?: () => Date;
  /** The least time between two reads of the account's figures. */
  accountRefreshMs?: number;
  fetch?: typeof fetch;
}

/** What speaks to a service beside Ollama, in the way of its kind. */
export function adapterFor(service: SavedService, fetchImpl?: typeof fetch): AnthropicProvider | OpenAiProvider {
  const shared = fetchImpl === undefined ? {} : { fetch: fetchImpl };
  if (service.kind === "anthropic") return new AnthropicProvider({ ...shared, apiKey: service.apiKey ?? "", baseUrl: service.baseUrl });
  const options = { ...shared, baseUrl: service.baseUrl, label: service.name, ...(service.apiKey ? { apiKey: service.apiKey } : {}) };
  return service.kind === "switchyard" ? switchyardProvider(options) : new OpenAiProvider(options);
}

export type KeySource = "environment" | "saved" | "none";

/** Where the model key comes from, and how much may be spent in a day. */
export class ModelAccess {
  private readonly fetchImpl: typeof fetch;
  /** What the model account reports about its own spending. Only Ollama's own service has it. */
  readonly account: OllamaAccount;
  constructor(private readonly options: ModelAccessOptions) {
    this.fetchImpl = options.fetch ?? fetch;
    this.account = new OllamaAccount({
      base: () => this.base,
      key: () => this.key,
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.now ? { now: options.now } : {}),
      ...(options.accountRefreshMs === undefined ? {} : { refreshMs: options.accountRefreshMs }),
    });
  }

  private get base(): string {
    return (this.options.host ?? OLLAMA_CLOUD_URL).replace(/\/+$/, "");
  }

  private get key(): string | undefined {
    return this.options.envKey || this.options.store.ollamaApiKey;
  }

  get keySource(): KeySource {
    return this.options.envKey ? "environment" : this.options.store.ollamaApiKey ? "saved" : "none";
  }

  /**
   * The key for Ollama's own service, for the parts of the app that ask that service for something other than a
   * model's reply: its web search takes the same key its models do. Never sent to a page.
   */
  get ollamaKey(): string | undefined {
    return this.key;
  }

  /** The end of the key, so the owner can tell which one is in use. Never the key. */
  get keyHint(): string {
    const key = this.key;
    return key === undefined || key.length < 12 ? "" : key.slice(-4);
  }

  /** Whether Ollama can be asked: a key is known, or the models are served by this machine. */
  private get ollamaReady(): boolean {
    return this.key !== undefined || this.options.host !== undefined;
  }

  /** Whether a real run can start: some model service can be asked. */
  get canRun(): boolean {
    return this.ollamaReady || this.others.length > 0;
  }

  /** The services beside Ollama: the ones named where the app was started, then the ones added in it. */
  private get others(): (SavedService & { fromEnv: boolean })[] {
    const env = (this.options.envServices ?? []).map((service) => ({ ...service, fromEnv: true }));
    const named = new Set(env.map((service) => service.id));
    return [...env, ...this.options.store.services.filter((service) => !named.has(service.id)).map((service) => ({ ...service, fromEnv: false }))];
  }

  /** Every model service a page may show, Ollama first. */
  get services(): ServiceView[] {
    const hint = (key: string | undefined): string => (key === undefined || key.length < 12 ? "" : key.slice(-4));
    return [
      { id: STANDARD_SERVICE, kind: "ollama", name: "Ollama", address: this.base, key: this.keySource, hint: this.keyHint, ready: this.ollamaReady, removable: false },
      ...this.others.map(
        (service): ServiceView => ({
          id: service.id,
          kind: service.kind,
          name: service.name,
          address: service.baseUrl,
          key: service.apiKey ? (service.fromEnv ? "environment" : "saved") : "none",
          hint: hint(service.apiKey),
          ready: true,
          removable: !service.fromEnv,
        }),
      ),
    ];
  }

  private ollama(): OllamaProvider {
    const key = this.key;
    return new OllamaProvider({ baseUrl: this.base, ...(key ? { apiKey: key } : {}), ...(this.options.fetch ? { fetch: this.options.fetch } : {}) });
  }

  private adapter(service: SavedService): AnthropicProvider | OpenAiProvider {
    return adapterFor(service, this.options.fetch);
  }

  /**
   * What a run or a conversation asks its models through: every service that is set up, each model going to the
   * service its name says, and the backups behind them. Made anew for each run, so a run sees the services as
   * they stood when it started and keeps its own count of which models are resting.
   */
  provider(): ModelProvider {
    if (!this.canRun) throw new Error("No model key is set. Add one in Settings.");
    const services = new Map<string, ModelProvider>();
    if (this.ollamaReady) services.set(STANDARD_SERVICE, this.ollama());
    for (const service of this.others) services.set(service.id, this.adapter(service));
    return new BackedProvider(new RoutedProvider(services, STANDARD_SERVICE), { backups: () => this.models.backups ?? [] });
  }

  /**
   * The models every service offers, each by the name a run would use for it. A service that cannot be asked
   * right now adds nothing, and does not keep the others from being listed.
   */
  async listModels(): Promise<string[]> {
    const lists = await Promise.all([
      this.ollamaReady ? this.ollama().listModels().catch(() => [] as string[]) : Promise.resolve([] as string[]),
      ...this.others.map((service) =>
        this.adapter(service)
          .listModels()
          .then((names) => names.map((name) => joinModel(service.id, name, STANDARD_SERVICE)))
          .catch(() => [] as string[]),
      ),
    ]);
    return lists.flat();
  }

  /** Which model does what, where the owner has chosen. */
  get models(): ModelChoices {
    return this.options.store.models;
  }

  /**
   * Turn down a model's name that could only fail: one a service was asked for and does not list. Where a list
   * cannot be read there is nothing to check the name against, and it is kept.
   */
  private async known(name: string, lists: Map<string, Promise<string[]>>): Promise<void> {
    const others = this.others;
    const { service, model } = splitModel(name, [STANDARD_SERVICE, ...others.map((other) => other.id)], STANDARD_SERVICE);
    const found = others.find((other) => other.id === service);
    if (service === STANDARD_SERVICE && !this.ollamaReady) {
      throw new RunError(400, others.length === 0 ? "Add a model key before choosing models." : `"${name}" names no model service, and Ollama has no key. Write it with its service in front, such as ${others[0]?.id}/${model}.`);
    }
    if (!lists.has(service)) lists.set(service, (found === undefined ? this.ollama().listModels() : this.adapter(found).listModels()).catch(() => [] as string[]));
    const listed = (await lists.get(service)) ?? [];
    if (listed.length > 0 && !listed.includes(model)) throw new RunError(400, `${found?.name ?? "Ollama"} does not list a model called ${model}.`);
  }

  /** Choose which model does what. A name left empty goes back to the model the app was started with. */
  async setModels(given: unknown): Promise<void> {
    const body = typeof given === "object" && given !== null ? (given as Record<string, unknown>) : {};
    const spelled = (value: unknown, what: string): string => {
      if (value === undefined || value === null) return "";
      if (typeof value !== "string" || value.length > 200 || /[\u0000-\u0020\u007f]/.test(value.trim())) {
        throw new RunError(400, `Give ${what} as its service spells it, such as glm-5.3 or anthropic/claude-sonnet-5-5. Leave it empty for no choice.`);
      }
      return value.trim();
    };
    const next: ModelChoices = { roles: {}, backups: [] };
    const strong = spelled(body["strong"], "the team's model");
    const fast = spelled(body["fast"], "the model for the lighter roles");
    const aide = spelled(body["aide"], "the aide's model");
    if (strong !== "") next.strong = strong;
    if (fast !== "") next.fast = fast;
    if (aide !== "") next.aide = aide;
    const roles = body["roles"];
    if (roles !== undefined && (typeof roles !== "object" || roles === null || Array.isArray(roles))) throw new RunError(400, "Give the model for each role by the role's name.");
    for (const [role, value] of Object.entries((roles ?? {}) as Record<string, unknown>)) {
      if (!(role in ROLES)) throw new RunError(400, `There is no role called ${role.slice(0, 40)}.`);
      const model = spelled(value, `the model for the ${ROLES[role as RoleId].title.toLowerCase()}`);
      if (model !== "") (next.roles ??= {})[role as RoleId] = model;
    }
    const backups = body["backups"];
    if (backups !== undefined && !Array.isArray(backups)) throw new RunError(400, "Give the backup models as a list, first choice first.");
    const line = ((backups ?? []) as unknown[]).map((value) => spelled(value, "a backup model")).filter((model) => model !== "");
    if (line.length > MOST_BACKUPS) throw new RunError(400, `Name ${MOST_BACKUPS} backup models at most. Each one is a whole round of attempts on another model.`);
    next.backups = [...new Set(line)];

    const lists = new Map<string, Promise<string[]>>();
    for (const name of new Set([next.strong, next.fast, next.aide, ...Object.values(next.roles ?? {}), ...next.backups])) {
      if (name !== undefined) await this.known(name, lists);
    }
    await this.options.store.update((saved) => {
      saved.models = next;
    });
  }

  /** Where each kind of service is, unless the owner says otherwise. */
  static readonly ADDRESSES: Record<string, string> = { anthropic: ANTHROPIC_URL, openai: "https://api.openai.com/v1", openrouter: "https://openrouter.ai/api/v1" };

  /**
   * Add a model service, or change one, after asking it whether it takes the key. Only a plain "no" turns a key
   * down: a service that is busy, or has no list of models to show, says nothing about the key.
   */
  async setService(given: unknown): Promise<void> {
    const body = typeof given === "object" && given !== null ? (given as Record<string, unknown>) : {};
    const kind = body["kind"];
    if (kind !== "openai" && kind !== "anthropic" && kind !== "switchyard") {
      throw new RunError(400, "Say which kind of service this is: Anthropic, Switchyard, or one that speaks the OpenAI API.");
    }
    const id = typeof body["id"] === "string" ? body["id"].trim().toLowerCase() : "";
    if (!SERVICE_ID.test(id)) throw new RunError(400, "Give the service a short name to go in front of its models: lower-case letters, digits and dashes, starting with a letter, such as openrouter.");
    if (id === STANDARD_SERVICE) throw new RunError(400, "Ollama is set up with its own key, above. Give this service another name.");
    if ((this.options.envServices ?? []).some((service) => service.id === id)) {
      throw new RunError(409, `The service ${id} is set where this app was started, so it cannot be changed here.`);
    }
    const name = typeof body["name"] === "string" && body["name"].trim() !== "" ? body["name"].trim().slice(0, 40) : id;
    // Switchyard is wherever its owner runs it, so it has no address of its own to fall back on.
    const standard = kind === "anthropic" ? ANTHROPIC_URL : kind === "switchyard" ? "" : (ModelAccess.ADDRESSES[id] ?? "");
    const address = typeof body["address"] === "string" && body["address"].trim() !== "" ? body["address"].trim() : standard;
    let baseUrl: string;
    try {
      const url = new URL(address);
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("not http");
      baseUrl = url.toString().replace(/\/+$/, "");
    } catch {
      throw new RunError(
        400,
        kind === "switchyard"
          ? "Give Switchyard's address in full, up to /v1, such as http://switchyard:8080/v1."
          : "Give the service's address in full, such as https://openrouter.ai/api/v1 or http://localhost:1234/v1.",
      );
    }
    const existing = this.options.store.services.find((service) => service.id === id);
    const typed = typeof body["key"] === "string" ? body["key"].trim() : "";
    if (typed.length > 500 || /\s/.test(typed)) throw new RunError(400, "That does not look like a key: it has spaces in it, or it is far too long.");
    // A key already kept stays when the form is sent without one, so an address can be changed without pasting it again.
    const apiKey = typed !== "" ? typed : existing?.baseUrl === baseUrl ? existing.apiKey : undefined;
    if (kind === "anthropic" && !apiKey) throw new RunError(400, "Paste the key first. Anthropic does not answer without one.");
    if (kind === "switchyard" && !apiKey) throw new RunError(400, "Paste the key first. Switchyard answers only a key it made.");
    const service: SavedService = { id, kind, name, baseUrl, ...(apiKey ? { apiKey } : {}) };
    try {
      await this.adapter(service).listModels();
    } catch (error) {
      const status = /HTTP (\d{3})/.exec(error instanceof Error ? error.message : "")?.[1];
      if (status === "401" || status === "403") throw new RunError(400, `${name} did not accept that key, so it was not saved. Check that all of it was copied.`);
      if (status === undefined) throw new RunError(502, `${name} could not be reached at ${baseUrl}, so it was not saved. Check the address, or try again in a moment.`);
    }
    await this.options.store.update((saved) => {
      saved.services = [...(Array.isArray(saved.services) ? saved.services.filter((kept) => kept?.id !== id) : []), service];
    });
  }

  /** Take a service away. Not while a model on it is still chosen for something: that choice would start failing. */
  async removeService(id: string): Promise<void> {
    if ((this.options.envServices ?? []).some((service) => service.id === id)) {
      throw new RunError(409, `The service ${id} is set where this app was started, so it cannot be removed here.`);
    }
    const found = this.options.store.services.find((service) => service.id === id);
    if (found === undefined) throw new RunError(404, "There is no model service by that name.");
    const ids = [STANDARD_SERVICE, ...this.others.map((service) => service.id)];
    const chosen = this.models;
    const uses = [chosen.strong, chosen.fast, chosen.aide, ...Object.values(chosen.roles ?? {}), ...(chosen.backups ?? []), this.boostModel].filter(
      (model): model is string => model !== undefined && splitModel(model, ids, STANDARD_SERVICE).service === id,
    );
    if (uses.length > 0) {
      throw new RunError(409, `${[...new Set(uses)].join(" and ")} ${new Set(uses).size === 1 ? "is" : "are"} still chosen under Models. Choose another model there first, then remove ${found.name}.`);
    }
    await this.options.store.update((saved) => {
      saved.services = (Array.isArray(saved.services) ? saved.services : []).filter((kept) => kept?.id !== id);
    });
  }

  /** The model the wiki's search by meaning embeds with. Empty when the owner chose to search by words alone. */
  get embedModel(): string {
    return this.options.store.embedModel ?? this.options.envEmbedModel ?? DEFAULT_EMBED_MODEL;
  }

  /** Whether embeddings come from a server of their own, which the model account is not billed for. */
  get embedsElsewhere(): boolean {
    return this.options.embedHost !== undefined;
  }

  /** Where embeddings are asked for, with the key and the model as they stand now. */
  embedder(onUsage?: (tokens: number) => void): OllamaEmbedder {
    const shared = { model: this.embedModel, ...(this.options.fetch ? { fetch: this.options.fetch } : {}), ...(onUsage ? { onUsage } : {}) };
    if (this.options.embedHost !== undefined) return new OllamaEmbedder({ ...shared, baseUrl: this.options.embedHost });
    const key = this.key;
    // Embeddings are asked of Ollama, whatever other services the team's models are on.
    if (key === undefined && this.options.host === undefined) throw new Error("Ollama has no key, so it cannot be asked for embeddings.");
    return new OllamaEmbedder({ ...shared, baseUrl: this.base, ...(key ? { apiKey: key } : {}) });
  }

  /** Choose the embedding model. An empty name turns search by meaning off. Whether the service embeds with it is found out by trying. */
  async setEmbedModel(given: unknown): Promise<void> {
    if (typeof given !== "string" || given.length > 100 || /[\u0000-\u0020\u007f]/.test(given.trim())) {
      throw new RunError(400, "Give the embedding model's name as the model service spells it, such as embeddinggemma. Leave it empty to find pages by their words alone.");
    }
    await this.options.store.update((saved) => {
      saved.embedModel = given.trim();
    });
  }

  /** Keep a key, after asking the model service whether it accepts it. */
  async setKey(given: string): Promise<void> {
    if (this.options.envKey) throw new RunError(409, "The key is set where this app was started (OLLAMA_API_KEY), so it cannot be changed here.");
    const key = given.trim();
    if (key === "") throw new RunError(400, "Paste the key first.");
    if (key.length > 500 || /\s/.test(key)) throw new RunError(400, "That does not look like a key: it has spaces in it, or it is far too long.");
    let status: number;
    try {
      // The balance costs nothing to ask for, and a wrong key is answered with a plain "no".
      const response = await this.fetchImpl(`${this.base}/api/balance`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(30_000) });
      status = response.status;
      void response.body?.cancel().catch(() => {});
    } catch {
      throw new RunError(502, "The model service could not be reached to check the key, so it was not saved. Try again in a moment.");
    }
    // Only a plain "no" turns a key down. A busy service, or one without this address, says nothing about the key.
    if (status === 401 || status === 403) throw new RunError(400, "The model service did not accept that key, so it was not saved. Check that all of it was copied.");
    await this.options.store.update((saved) => {
      saved.ollamaApiKey = key;
    });
  }

  async removeKey(): Promise<void> {
    if (this.options.envKey) throw new RunError(409, "The key is set where this app was started (OLLAMA_API_KEY), so it cannot be removed here.");
    await this.options.store.update((saved) => {
      delete saved.ollamaApiKey;
    });
  }

  /** Tokens every run together may use in a day. 0 is no limit. */
  get dailyTokens(): number {
    return this.options.store.dailyTokens ?? this.options.envDailyTokens ?? 0;
  }

  async setDailyTokens(given: unknown): Promise<void> {
    if (typeof given !== "number" || !Number.isInteger(given) || given < 0 || given > 1_000_000_000) {
      throw new RunError(400, "Give the limit as a whole number of tokens. 0 means no limit.");
    }
    await this.options.store.update((saved) => {
      saved.dailyTokens = given;
    });
  }

  /** Dollars the account may use in a day before runs are refused and stopped. 0 is no limit. */
  get dailyUsd(): number {
    return this.options.store.dailyUsd ?? this.options.envDailyUsd ?? 0;
  }

  async setDailyUsd(given: unknown): Promise<void> {
    if (typeof given !== "number" || !Number.isFinite(given) || given < 0 || given > 100_000) {
      throw new RunError(400, "Give the limit in dollars, such as 5 or 2.50. 0 means no limit.");
    }
    await this.options.store.update((saved) => {
      saved.dailyUsd = Math.round(given * 100) / 100;
    });
  }

  /** The heavier model an agent is moved to when it is boosted from the monitor. None until one is chosen. */
  get boostModel(): string | undefined {
    return this.options.store.boostModel;
  }

  /** Choose the model a boost moves an agent to. An empty name takes the choice away. */
  async setBoostModel(given: unknown): Promise<void> {
    if (typeof given !== "string" || given.length > 100 || /[\u0000-\u0020\u007f]/.test(given.trim())) {
      throw new RunError(400, "Give the model's name as the model service spells it, such as glm-5.3. Leave it empty to have no boost.");
    }
    const name = given.trim();
    if (name !== "") {
      // A name the account does not have would end a run the moment an agent was boosted, so it is turned down
      // here. Where the list cannot be read there is nothing to check the name against, and it is kept.
      const known = await this.listModels().catch(() => [] as string[]);
      if (known.length > 0 && !known.includes(name)) {
        throw new RunError(400, `The model service does not list a model called ${name}.`);
      }
    }
    await this.options.store.update((saved) => {
      if (name === "") delete saved.boostModel;
      else saved.boostModel = name;
    });
  }
}
