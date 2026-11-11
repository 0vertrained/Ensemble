/**
 * Ollama, cloud or local. Both speak the same /api/chat protocol; the cloud
 * (https://ollama.com) needs an API key and a local server does not.
 *
 * The reply is plain text. Getting a valid artifact out of it is the agent
 * runner's job (parse, validate, retry with the errors), so this adapter does
 * not depend on any provider-side JSON mode.
 *
 * Every reply is read as a stream, whether or not anyone is watching it. A
 * model that reasons before it answers can spend many minutes on one reply,
 * and a stream is the only way to tell a model that is still writing from a
 * connection that has died. So there is no limit on how long a reply may take
 * while it keeps arriving, short of a ceiling that only a runaway reaches.
 */
import { estimateTokens, type ModelProvider, type ModelRequest, type ModelResponse } from "../provider.js";

export interface OllamaOptions {
  /** Required for https://ollama.com, unused for a local server. */
  apiKey?: string;
  baseUrl?: string;
  /** The longest one attempt may take, from the request to the end of the reply. */
  timeoutMs?: number;
  /** The longest an attempt may go with nothing arriving, before the reply starts or in the middle of it. */
  silenceMs?: number;
  /** Extra attempts after a rate limit, a server error, a lost connection or a reply that went quiet. */
  maxRetries?: number;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export const OLLAMA_CLOUD_URL = "https://ollama.com";

const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);

const RUN_ENDED = "the run ended before the reply did";

/** What the server itself said is wrong. Asking again would get the same answer. */
class Refused extends Error {}

const span = (ms: number): string =>
  ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : ms >= 1000 ? `${Math.round(ms / 1000)} s` : `${ms} ms`;

/**
 * Watches one attempt, and ends it when nothing has arrived for too long, when
 * the whole attempt has taken too long, or when the run it belongs to is over.
 */
class Watch {
  /** Why the watch ended the attempt, when it did so on its own account. */
  gaveUp: string | undefined;
  private readonly controller = new AbortController();
  private readonly ended: Promise<never>;
  private readonly ceiling: ReturnType<typeof setTimeout>;
  private quiet: ReturnType<typeof setTimeout> | undefined;

  constructor(
    timeoutMs: number,
    private readonly silenceMs: number,
    private readonly run: AbortSignal | undefined,
  ) {
    this.ended = new Promise<never>((_, reject) => {
      this.controller.signal.addEventListener("abort", () => reject(new Error(this.gaveUp ?? RUN_ENDED)), { once: true });
    });
    // Nothing may be waiting on it when the attempt is ended, and that is not an error left unhandled.
    this.ended.catch(() => {});
    this.ceiling = setTimeout(() => this.giveUp(`the reply was still not finished after ${span(timeoutMs)}`), timeoutMs);
    this.heard();
    run?.addEventListener("abort", this.runEnded, { once: true });
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** Something arrived, so the quiet period starts again. */
  heard(): void {
    clearTimeout(this.quiet);
    this.quiet = setTimeout(() => this.giveUp(`nothing arrived for ${span(this.silenceMs)}`), this.silenceMs);
  }

  /** What `work` gives, unless the attempt is ended first. It does not rely on `work` obeying the signal. */
  until<T>(work: Promise<T>): Promise<T> {
    return Promise.race([work, this.ended]);
  }

  close(): void {
    clearTimeout(this.quiet);
    clearTimeout(this.ceiling);
    this.run?.removeEventListener("abort", this.runEnded);
  }

  private giveUp(why: string): void {
    this.gaveUp ??= why;
    this.controller.abort();
  }

  private readonly runEnded = (): void => this.controller.abort();
}

interface ChatReply {
  message?: { content?: unknown; thinking?: unknown };
  prompt_eval_count?: unknown;
  eval_count?: unknown;
  error?: unknown;
}

/**
 * Read a streamed reply: one JSON object per line, each carrying the next
 * piece of text, the last one carrying the token counts. A reply sent whole,
 * as one object, reads the same way.
 */
async function readStream(
  response: Response,
  watch: Watch,
  onText: (chunk: string) => void,
  onThinking?: (chars: number) => void,
): Promise<ChatReply> {
  if (response.body === null) throw new Error("Ollama sent an empty reply");
  const decoder = new TextDecoder();
  let pending = "";
  let text = "";
  let last: ChatReply = {};
  const take = (line: string): void => {
    if (line.trim() === "") return;
    const part = JSON.parse(line) as ChatReply;
    if (part.error !== undefined) throw new Refused(`Ollama returned an error: ${String(part.error).slice(0, 300)}`);
    const thought = typeof part.message?.thinking === "string" ? part.message.thinking.length : 0;
    if (thought > 0) onThinking?.(thought);
    const piece = typeof part.message?.content === "string" ? part.message.content : "";
    if (piece !== "") {
      text += piece;
      onText(piece);
    }
    last = part;
  };
  const reader = response.body.getReader();
  try {
    for (let part = await watch.until(reader.read()); !part.done; part = await watch.until(reader.read())) {
      // Anything at all counts as a sign of life, including the reasoning a model sends before its answer.
      watch.heard();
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
  private readonly silenceMs: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: OllamaOptions = {}) {
    const base = (options.baseUrl ?? OLLAMA_CLOUD_URL).replace(/\/+$/, "");
    this.base = base;
    this.url = `${base}/api/chat`;
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs ?? 30 * 60_000;
    this.silenceMs = options.silenceMs ?? 10 * 60_000;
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
      stream: true,
      messages: [
        { role: "system", content: request.system },
        { role: "user", content: request.prompt },
      ],
    });
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.apiKey) headers["Authorization"] = `Bearer ${this.apiKey}`;

    let lastError = "no attempt made";
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (request.signal?.aborted === true) throw new Error(RUN_ENDED);
      if (attempt > 0) await this.sleep(1000 * 2 ** (attempt - 1));
      const outcome = await this.attempt(request, body, headers);
      if ("reply" in outcome) return outcome.reply;
      lastError = outcome.again;
    }
    throw new Error(`Ollama request failed after ${this.maxRetries + 1} attempts (${lastError})`);
  }

  /** One request and its reply. Gives the reply, or why it is worth asking again; throws when it is not. */
  private async attempt(
    request: ModelRequest,
    body: string,
    headers: Record<string, string>,
  ): Promise<{ reply: ModelResponse } | { again: string }> {
    const watch = new Watch(this.timeoutMs, this.silenceMs, request.signal);
    let shown = false;
    try {
      const response = await watch.until(this.fetchImpl(this.url, { method: "POST", headers, body, signal: watch.signal }));
      watch.heard();

      if (!response.ok) {
        const detail = (await watch.until(response.text()).catch(() => "")).slice(0, 300);
        const failure = `HTTP ${response.status}${detail ? `: ${detail}` : ""}`;
        if (response.status === 401 || response.status === 403) {
          throw new Refused(`Ollama rejected the API key (${failure}). Check OLLAMA_API_KEY.`);
        }
        if (response.status === 404) {
          throw new Refused(`Ollama does not know the model "${request.model}" (${failure}).`);
        }
        if (RETRYABLE.has(response.status)) return { again: failure };
        throw new Refused(`Ollama request failed (${failure})`);
      }

      const reply = await readStream(
        response,
        watch,
        (piece) => {
          shown = true;
          request.onText?.(piece);
        },
        request.onThinking,
      );
      const text = typeof reply.message?.content === "string" ? reply.message.content : "";
      return {
        reply: {
          text,
          // Token counts are missing from some replies; fall back to an estimate so budgets still hold.
          inputTokens: count(reply.prompt_eval_count) ?? estimateTokens(request.system + request.prompt),
          outputTokens: count(reply.eval_count) ?? estimateTokens(text),
        },
      };
    } catch (error) {
      if (error instanceof Refused) throw error;
      // A run that is over wants no reply, so there is nothing to ask for again.
      if (request.signal?.aborted === true) throw new Error(RUN_ENDED);
      // The reply broke off and will be asked for again from the start, so what was shown of it is withdrawn.
      if (shown) request.onRestart?.();
      return { again: watch.gaveUp ?? `request failed: ${error instanceof Error ? error.message : String(error)}` };
    } finally {
      watch.close();
    }
  }
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}
