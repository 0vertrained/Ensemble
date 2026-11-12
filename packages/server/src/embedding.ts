/**
 * Where the wiki's embeddings come from, as the wiki sees it: one thing that
 * turns texts into vectors. Behind it the key and the embedding model are
 * read at the moment of each request, so a change in Settings takes hold at
 * once, and what the model service counts for each request is counted
 * toward the day, the same day the runs and the aide spend from. When the
 * day has nothing left, no embedding is asked for, and search goes by words.
 */
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Embedder } from "@ensemble/core";
import type { ModelAccess } from "./settings.js";

export interface WikiEmbeddingOptions {
  access: ModelAccess;
  dataDir: string;
  now?: () => Date;
}

/** How long an answer about the day's limits is taken to hold, so that embedding a wiki does not ask once a batch. */
const LIMIT_HOLDS_MS = 60_000;
/** How long the count of what was embedded is kept: the day's count needs today, and a little more for a late clock. */
const KEPT_MS = 2 * 86_400_000;

export class WikiEmbedding implements Embedder {
  private mayEmbed: (() => Promise<void>) | undefined;
  private askedAt = 0;
  private refusal: Error | undefined;
  private spent: { at: number; tokens: number }[] | undefined;
  private readonly file: string;

  constructor(private readonly options: WikiEmbeddingOptions) {
    this.file = path.join(options.dataDir, "embedded.jsonl");
  }

  private now(): number {
    return (this.options.now ?? (() => new Date()))().getTime();
  }

  get model(): string {
    return this.options.access.embedModel;
  }

  /** Have every embedding ask first whether the day has anything left. Whatever this throws is the reason given. */
  limitBy(mayEmbed: () => Promise<void>): void {
    this.mayEmbed = mayEmbed;
  }

  async embed(texts: string[], as: "question" | "passage", signal?: AbortSignal): Promise<number[][]> {
    // A server of its own for embeddings is not billed to the model account, so it is neither limited nor counted.
    const counted = !this.options.access.embedsElsewhere;
    if (counted) await this.allowed();
    let tokens = 0;
    const made = await this.options.access.embedder((used) => (tokens += used)).embed(texts, as, signal);
    if (counted && tokens > 0) await this.note(tokens);
    return made;
  }

  private async allowed(): Promise<void> {
    const now = this.now();
    if (now - this.askedAt >= LIMIT_HOLDS_MS) {
      this.askedAt = now;
      this.refusal = undefined;
      try {
        await this.mayEmbed?.();
      } catch (error) {
        this.refusal = error instanceof Error ? error : new Error(String(error));
      }
    }
    if (this.refusal !== undefined) throw this.refusal;
  }

  private async load(): Promise<{ at: number; tokens: number }[]> {
    if (this.spent !== undefined) return this.spent;
    const lines = (await readFile(this.file, "utf8").catch(() => "")).split("\n").filter((line) => line.trim() !== "");
    const all: { at: number; tokens: number }[] = [];
    for (const line of lines) {
      try {
        const entry = JSON.parse(line) as { at?: unknown; tokens?: unknown };
        const at = typeof entry.at === "string" ? Date.parse(entry.at) : NaN;
        if (Number.isFinite(at) && typeof entry.tokens === "number" && entry.tokens > 0) all.push({ at, tokens: entry.tokens });
      } catch {
        // A torn line counts for nothing.
      }
    }
    const kept = all.filter((entry) => entry.at >= this.now() - KEPT_MS);
    // What is too old to count is dropped here, when the app starts, so the file stays small.
    if (kept.length < lines.length) {
      await writeFile(this.file, kept.map((entry) => `${JSON.stringify({ at: new Date(entry.at).toISOString(), tokens: entry.tokens })}\n`).join(""), "utf8").catch(() => undefined);
    }
    this.spent ??= kept;
    return this.spent;
  }

  private async note(tokens: number): Promise<void> {
    const at = this.now();
    const spent = await this.load();
    spent.push({ at, tokens });
    // An app that runs for months forgets what is too old to count, as a restart would.
    if (spent.length > 4_000) spent.splice(0, spent.findIndex((entry) => entry.at >= at - KEPT_MS));
    await mkdir(path.dirname(this.file), { recursive: true }).catch(() => undefined);
    await appendFile(this.file, `${JSON.stringify({ at: new Date(at).toISOString(), tokens })}\n`, "utf8").catch(() => undefined);
  }

  /** Tokens the wiki's embeddings have used since a moment, for the day's count. */
  async tokensSince(since: number): Promise<number> {
    return (await this.load()).reduce((sum, entry) => (entry.at >= since ? sum + entry.tokens : sum), 0);
  }
}
