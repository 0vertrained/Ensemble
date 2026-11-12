/**
 * Embeddings from Ollama: a local server with an embedding model pulled, or
 * a hosted one that offers them. Not every Ollama service does: the hosted
 * one may turn a key away from this endpoint while serving it chat. Whoever
 * uses this has to be ready for it to fail, and search is. What it throws is
 * written for the person, since it is shown as the reason search by meaning
 * is off.
 */
import type { Embedder } from "../retrieval.js";

export interface OllamaEmbedderOptions {
  model: string;
  baseUrl: string;
  apiKey?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
  /** Told how many tokens each request used, so that embedding counts toward whatever limits the caller keeps. */
  onUsage?: (tokens: number) => void;
}

/**
 * Some embedding models were trained with a few words in front of each text saying what it is, and find a
 * question's answer better when they get them. Ollama embeds a text as it is given, so they are added here, as
 * each model's own card gives them. A model that is not listed is given the text alone.
 */
const SAID_FIRST: readonly { family: string; question: string; passage: string }[] = [
  { family: "nomic-embed-text", question: "search_query: ", passage: "search_document: " },
  { family: "embeddinggemma", question: "task: search result | query: ", passage: "title: none | text: " },
  { family: "mxbai-embed-large", question: "Represent this sentence for searching relevant passages: ", passage: "" },
];

/** What a refusal said, for the end of a sentence: the service's own error text where it sent one, cut short. */
async function saidBy(response: Response): Promise<string> {
  const body = (await response.text().catch(() => "")).trim();
  let said = body;
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    if (typeof parsed.error === "string") said = parsed.error;
  } catch {
    // Not JSON: what it sent is said as it is.
  }
  said = said.replace(/\s+/g, " ").trim().slice(0, 120);
  return said === "" ? "" : `: ${said}`;
}

export class OllamaEmbedder implements Embedder {
  readonly model: string;

  constructor(private readonly options: OllamaEmbedderOptions) {
    this.model = options.model;
  }

  async embed(texts: string[], as: "question" | "passage", signal?: AbortSignal): Promise<number[][]> {
    if (texts.length === 0) return [];
    const first = SAID_FIRST.find((known) => this.model.toLowerCase().startsWith(known.family))?.[as] ?? "";
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.options.apiKey) headers["Authorization"] = `Bearer ${this.options.apiKey}`;
    const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 45_000);
    let response: Response;
    try {
      response = await (this.options.fetch ?? fetch)(`${this.options.baseUrl.replace(/\/+$/, "")}/api/embed`, {
        method: "POST",
        headers,
        body: JSON.stringify({ model: this.model, input: texts.map((text) => `${first}${text}`) }),
        signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new Error(timeout.aborted ? "The model service took too long to make an embedding." : "The model service could not be reached to make an embedding.");
    }
    if (!response.ok) {
      const heard = `It answered ${response.status}${await saidBy(response)}`;
      if (response.status === 401 || response.status === 403) {
        throw new Error(`${this.options.apiKey ? "The model service does not let this key make embeddings." : "The model service turned the request for an embedding away."} ${heard}`);
      }
      if (response.status === 404) throw new Error(`The model service has no embedding model called ${this.model}. ${heard}`);
      throw new Error(`The model service did not make an embedding with ${this.model}. ${heard}`);
    }
    const reply = (await response.json().catch(() => ({}))) as { embeddings?: unknown; prompt_eval_count?: unknown };
    const vectors = reply.embeddings;
    if (!Array.isArray(vectors) || vectors.length !== texts.length || !vectors.every((v) => Array.isArray(v) && v.length > 0 && v.every((n) => typeof n === "number" && Number.isFinite(n)))) {
      throw new Error(`The model service did not return an embedding for each text with ${this.model}.`);
    }
    // Where the service does not count, four characters to a token is close enough for a limit.
    const counted = typeof reply.prompt_eval_count === "number" && reply.prompt_eval_count > 0 ? reply.prompt_eval_count : Math.ceil(texts.reduce((sum, text) => sum + first.length + text.length, 0) / 4);
    this.options.onUsage?.(counted);
    return vectors as number[][];
  }
}
