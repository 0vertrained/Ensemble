/**
 * Ollama, cloud or local. Both speak the same /api/chat protocol; the cloud
 * (https://ollama.com) needs an API key and a local server does not.
 *
 * The reply is plain text. Getting a valid artifact out of it is the agent
 * runner's job (parse, validate, retry with the errors), so this adapter does
 * not depend on any provider-side JSON mode.
 */
import { estimateTokens, type ModelProvider, type ModelRequest, type ModelResponse } from "../provider.js";

export interface OllamaOptions {
  /** Required for https://ollama.com, unused for a local server. */
  apiKey?: string;
  baseUrl?: string;
  /** Per-request ceiling. Large models can take minutes on a long prompt. */
  timeoutMs?: number;
  /** Extra attempts after a rate limit, a server error or a dropped connection. */
  maxRetries?: number;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export const OLLAMA_CLOUD_URL = "https://ollama.com";

const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);

interface ChatReply {
  message?: { content?: unknown };
  prompt_eval_count?: unknown;
  eval_count?: unknown;
  error?: unknown;
}

/**
 * Read a streamed reply: one JSON object per line, each carrying the next
 * piece of text, the last one carrying the token counts.
 */
async function readStream(response: Response, onText: (chunk: string) => void): Promise<ChatReply> {
  if (response.body === null) throw new Error("Ollama sent an empty reply");
  const decoder = new TextDecoder();
  let pending = "";
  let text = "";
  let last: ChatReply = {};
  const take = (line: string): void => {
    if (line.trim() === "") return;
    const part = JSON.parse(line) as ChatReply;
    if (part.error !== undefined) throw new Error(`Ollama returned an error: ${String(part.error).slice(0, 300)}`);
    const piece = typeof part.message?.content === "string" ? part.message.content : "";
    if (piece !== "") {
      text += piece;
      onText(piece);
    }
    last = part;
  };
  const reader = response.body.getReader();
  try {
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      pending += decoder.decode(part.value, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      lines.forEach(take);
    }
    take(pending + decoder.decode());
  } catch (error) {
    // Let go of the connection without waiting on it; the error is what matters now.
    void reader.cancel().catch(() => {});
    throw error;
  }
  return { ...last, message: { content: text } };
}

export class OllamaProvider implements ModelProvider {
  readonly name = "ollama";
  private readonly url: string;
  private readonly base: string;
  private readonly apiKey: string | undefined;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: OllamaOptions = {}) {
    const base = (options.baseUrl ?? OLLAMA_CLOUD_URL).replace(/\/+$/, "");
    this.base = base;
    this.url = `${base}/api/chat`;
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs ?? 300_000;
    this.maxRetries = options.maxRetries ?? 2;
    this.fetchImpl = options.fetch ?? fetch;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    if (base === OLLAMA_CLOUD_URL && !this.apiKey) {
      throw new Error("Ollama Cloud needs an API key: set OLLAMA_API_KEY (create one at ollama.com/settings/keys)");
    }
  }

  /** The model names this server offers to the account, sorted. */
  async listModels(): Promise<string[]> {
    const headers: Record<string, string> = {};
    if (this.apiKey) headers["Authorization"] = `Bearer ${this.apiKey}`;
    const response = await this.fetchImpl(`${this.base}/api/tags`, { headers, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`Ollama could not list models (HTTP ${response.status})`);
    const reply = (await response.json()) as { models?: { name?: unknown; model?: unknown }[] };
    const names = (reply.models ?? []).flatMap((m) => {
      const name = typeof m.name === "string" ? m.name : m.model;
      return typeof name === "string" ? [name] : [];
    });
    return [...new Set(names)].sort();
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    const body = JSON.stringify({
      model: request.model,
      stream: request.onText !== undefined,
      messages: [
        { role: "system", content: request.system },
        { role: "user", content: request.prompt },
      ],
    });
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.apiKey) headers["Authorization"] = `Bearer ${this.apiKey}`;

    let lastError = "no attempt made";
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (attempt > 0) await this.sleep(1000 * 2 ** (attempt - 1));
      let response: Response;
      try {
        response = await this.fetchImpl(this.url, {
          method: "POST",
          headers,
          body,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (error) {
        lastError = `request failed: ${error instanceof Error ? error.message : String(error)}`;
        continue;
      }

      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).slice(0, 300);
        lastError = `HTTP ${response.status}${detail ? `: ${detail}` : ""}`;
        if (response.status === 401 || response.status === 403) {
          throw new Error(`Ollama rejected the API key (${lastError}). Check OLLAMA_API_KEY.`);
        }
        if (response.status === 404) {
          throw new Error(`Ollama does not know the model "${request.model}" (${lastError}).`);
        }
        if (RETRYABLE.has(response.status)) continue;
        throw new Error(`Ollama request failed (${lastError})`);
      }

      // Once pieces of a streamed reply have been shown, a failure is not retried: the reader has seen them.
      const reply =
        request.onText === undefined ? ((await response.json()) as ChatReply) : await readStream(response, request.onText);
      if (reply.error !== undefined) throw new Error(`Ollama returned an error: ${String(reply.error).slice(0, 300)}`);
      const text = typeof reply.message?.content === "string" ? reply.message.content : "";
      return {
        text,
        // Token counts are missing from some replies; fall back to an estimate so budgets still hold.
        inputTokens: count(reply.prompt_eval_count) ?? estimateTokens(request.system + request.prompt),
        outputTokens: count(reply.eval_count) ?? estimateTokens(text),
      };
    }
    throw new Error(`Ollama request failed after ${this.maxRetries + 1} attempts (${lastError})`);
  }
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}
