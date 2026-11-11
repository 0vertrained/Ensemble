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
import { OLLAMA_CLOUD_URL, OllamaProvider } from "@ensemble/core";
import { RunError } from "./runs.js";

interface Saved {
  ollamaApiKey?: string;
  dailyTokens?: number;
}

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
  /** The model asked for one word when a new key is checked. */
  model: string;
  fetch?: typeof fetch;
}

export type KeySource = "environment" | "saved" | "none";

/** Where the model key comes from, and how much may be spent in a day. */
export class ModelAccess {
  private readonly fetchImpl: typeof fetch;
  constructor(private readonly options: ModelAccessOptions) {
    this.fetchImpl = options.fetch ?? fetch;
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

  /** Keep a key, after asking the model service whether it accepts it. */
  async setKey(given: string): Promise<void> {
    if (this.options.envKey) throw new RunError(409, "The key is set where this app was started (OLLAMA_API_KEY), so it cannot be changed here.");
    const key = given.trim();
    if (key === "") throw new RunError(400, "Paste the key first.");
    if (key.length > 500 || /\s/.test(key)) throw new RunError(400, "That does not look like a key: it has spaces in it, or it is far too long.");
    let status: number;
    try {
      const response = await this.fetchImpl(`${this.base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model: this.options.model, stream: false, messages: [{ role: "user", content: "Say ok." }], options: { num_predict: 1 } }),
        signal: AbortSignal.timeout(30_000),
      });
      status = response.status;
      void response.body?.cancel().catch(() => {});
    } catch {
      throw new RunError(502, "The model service could not be reached to check the key, so it was not saved. Try again in a moment.");
    }
    // Only a plain "no" turns a key down. A missing model or a busy service says nothing about the key.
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
}
