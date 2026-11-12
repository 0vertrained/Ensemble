/**
 * What the owner sets in the app itself: the model key and the daily limit.
 *
 * The key is entered in the app, over the private network, and kept in one
 * file inside the data folder. That folder is hidden from every command a
 * run executes, and no agent can read it. The key is never sent back to a
 * page: a page learns only where the key comes from and its last characters.
 */
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { OLLAMA_CLOUD_URL, OllamaEmbedder, OllamaProvider } from "@ensemble/core";
import { OllamaAccount } from "./account.js";
import { RunError } from "./runs.js";

interface Saved {
  ollamaApiKey?: string;
  dailyTokens?: number;
  dailyUsd?: number;
  boostModel?: string;
  embedModel?: string;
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
  /** The clock, for the account's figures. Replaced in tests. */
  now?: () => Date;
  /** The least time between two reads of the account's figures. */
  accountRefreshMs?: number;
  fetch?: typeof fetch;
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

  /** The end of the key, so the owner can tell which one is in use. Never the key. */
  get keyHint(): string {
    const key = this.key;
    return key === undefined || key.length < 12 ? "" : key.slice(-4);
  }

  /** Whether a real run can start: a key is known, or the models are served by this machine. */
  get canRun(): boolean {
    return this.key !== undefined || this.options.host !== undefined;
  }

  provider(): OllamaProvider {
    const key = this.key;
    if (key === undefined && this.options.host === undefined) throw new Error("No model key is set. Add one in Settings.");
    return new OllamaProvider({ baseUrl: this.base, ...(key ? { apiKey: key } : {}), ...(this.options.fetch ? { fetch: this.options.fetch } : {}) });
  }

  listModels(): Promise<string[]> {
    return this.canRun ? this.provider().listModels() : Promise.resolve([]);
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
    if (key === undefined && this.options.host === undefined) throw new Error("No model key is set, so the model service cannot be asked for embeddings.");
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
