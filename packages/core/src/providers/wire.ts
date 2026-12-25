/**
 * What every model service adapter shares. A service differs in where the request goes, how it is worded and how
 * the reply is spelled. The rest is the same for all of them, and lives here: one attempt is watched, so a model
 * that is still writing is told apart from a connection that has died; an attempt that failed is asked for again
 * where asking again can help; and what a service says is wrong is passed on in its own words.
 *
 * Every reply is read as a stream, whether or not anyone is watching it. A model that reasons before it answers
 * can spend many minutes on one reply, and a stream is the only way to tell that it is still at work. So there is
 * no limit on how long a reply may take while it keeps arriving, short of a ceiling that only a runaway reaches.
 */
import { estimateTokens, type ModelRequest, type ModelResponse } from "../provider.js";

export interface WireOptions {
  /** The longest one attempt may take, from the request to the end of the reply. */
  timeoutMs?: number;
  /** The longest an attempt may go with nothing arriving, before the reply starts or in the middle of it. */
  silenceMs?: number;
  /** Extra attempts after a rate limit, a server error, a lost connection or a reply that went quiet. */
  maxRetries?: number;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/** The statuses that say "not now", where the same request may well be answered a moment later. */
export const RETRYABLE: ReadonlySet<number> = new Set([408, 429, 500, 502, 503, 504]);

export const RUN_ENDED = "the run ended before the reply did";

/** What the service itself said is wrong. Asking again would get the same answer. */
export class Refused extends Error {}

/** What broke a reply off part-way, where the same request may well be answered in full the next time. */
export class Broken extends Error {}

const span = (ms: number): string =>
  ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : ms >= 1000 ? `${Math.round(ms / 1000)} s` : `${ms} ms`;

/**
 * Watches one attempt, and ends it when nothing has arrived for too long, when
 * the whole attempt has taken too long, or when the run it belongs to is over.
 */
export class Watch {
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

/** What was read of one reply. A count the service did not give is left out, and estimated by the caller. */
export interface Read {
  text: string;
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
}

/** One request to one service, and how its answers are to be understood. */
export interface Exchange {
  /** The service, as it starts a sentence about what went wrong: "Ollama", "Anthropic". */
  who: string;
  url: string;
  headers: Record<string, string>;
  body: string;
  /** The statuses after which the same request is worth sending again. */
  retryable?: ReadonlySet<number>;
  /**
   * What to tell the person when the service answers with this status and asking again would not help. Nothing
   * for a status that needs no words of its own.
   */
  refusal?(status: number, failure: string): string | undefined;
  /** The model that answered, where the reply's headers say it was another than the one asked for. */
  answered?(headers: Headers): string | undefined;
  /** Read the reply as it arrives, handing each piece of text on, and telling the watch that something came. */
  read(response: Response, watch: Watch, onText: (chunk: string) => void, onThinking?: (chars: number) => void): Promise<Read>;
}

/** A count as a service reports it, where it is one. */
export function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * What a service said was wrong, without the wrapping it sent it in. Most answer a refused request with a small
 * JSON object that holds one sentence, and the sentence is what a person can use.
 */
export function said(body: string): string {
  const text = body.trim();
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null) {
      const error = (parsed as { error?: unknown }).error;
      const message = typeof error === "string" ? error : typeof error === "object" && error !== null ? (error as { message?: unknown }).message : (parsed as { message?: unknown }).message;
      if (typeof message === "string" && message.trim() !== "") return message.trim().slice(0, 300);
    }
  } catch {
    // Not JSON: what came is passed on as it is.
  }
  return text.slice(0, 300);
}

/**
 * Hand over each line of a reply as it is completed. The bytes arrive in pieces that end anywhere, so a line is
 * held back until its end has come.
 */
export async function readLines(response: Response, watch: Watch, who: string, take: (line: string) => void): Promise<void> {
  if (response.body === null) throw new Error(`${who} sent an empty reply`);
  const decoder = new TextDecoder();
  let pending = "";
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
}

/**
 * Hand over the data of each server-sent event in a reply. An event is the `data:` lines up to the next empty
 * line; anything else a service puts between them (its name for the event, a comment that keeps the connection
 * open) is passed over.
 */
export async function readEvents(response: Response, watch: Watch, who: string, take: (data: string) => void): Promise<void> {
  let data: string[] = [];
  const flush = (): void => {
    if (data.length === 0) return;
    const whole = data.join("\n");
    data = [];
    take(whole);
  };
  await readLines(response, watch, who, (raw) => {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line === "") return flush();
    if (line.startsWith("data:")) data.push(line.slice(line.startsWith("data: ") ? 6 : 5));
  });
  flush();
}

/** Sends one request to a model service and brings back its reply, asking again where that can help. */
export class Wire {
  private readonly timeoutMs: number;
  private readonly silenceMs: number;
  private readonly maxRetries: number;
  private readonly sleep: (ms: number) => Promise<void>;
  readonly fetch: typeof fetch;

  constructor(options: WireOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 30 * 60_000;
    this.silenceMs = options.silenceMs ?? 10 * 60_000;
    this.maxRetries = options.maxRetries ?? 2;
    this.fetch = options.fetch ?? fetch;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async ask(request: ModelRequest, exchange: Exchange): Promise<ModelResponse> {
    let lastError = "no attempt made";
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (request.signal?.aborted === true) throw new Error(RUN_ENDED);
      if (attempt > 0) await this.sleep(1000 * 2 ** (attempt - 1));
      const outcome = await this.attempt(request, exchange);
      if ("reply" in outcome) return outcome.reply;
      lastError = outcome.again;
    }
    throw new Error(`${exchange.who} request failed after ${this.maxRetries + 1} attempts (${lastError})`);
  }

  /** One request and its reply. Gives the reply, or why it is worth asking again; throws when it is not. */
  private async attempt(request: ModelRequest, exchange: Exchange): Promise<{ reply: ModelResponse } | { again: string }> {
    const watch = new Watch(this.timeoutMs, this.silenceMs, request.signal);
    let shown = false;
    try {
      const response = await watch.until(this.fetch(exchange.url, { method: "POST", headers: exchange.headers, body: exchange.body, signal: watch.signal }));
      watch.heard();

      if (!response.ok) {
        const detail = (await watch.until(response.text()).catch(() => "")).slice(0, 2000);
        const told = said(detail);
        const failure = `HTTP ${response.status}${told ? `: ${told}` : ""}`;
        const refusal = exchange.refusal?.(response.status, failure);
        if (refusal !== undefined) throw new Refused(refusal);
        if ((exchange.retryable ?? RETRYABLE).has(response.status)) return { again: failure };
        throw new Refused(`${exchange.who} request failed (${failure})`);
      }

      const read = await exchange.read(
        response,
        watch,
        (piece) => {
          shown = true;
          request.onText?.(piece);
        },
        request.onThinking,
      );
      const by = exchange.answered?.(response.headers);
      return {
        reply: {
          ...(by === undefined ? {} : { model: by }),
          text: read.text,
          // Token counts are missing from some replies; fall back to an estimate so budgets still hold.
          inputTokens: read.inputTokens ?? estimateTokens(request.system + request.prompt),
          outputTokens: read.outputTokens ?? estimateTokens(read.text),
        },
      };
    } catch (error) {
      if (error instanceof Refused) throw error;
      // A run that is over wants no reply, so there is nothing to ask for again.
      if (request.signal?.aborted === true) throw new Error(RUN_ENDED);
      // The reply broke off and will be asked for again from the start, so what was shown of it is withdrawn.
      if (shown) request.onRestart?.();
      return { again: watch.gaveUp ?? (error instanceof Broken ? error.message : `request failed: ${error instanceof Error ? error.message : String(error)}`) };
    } finally {
      watch.close();
    }
  }
}
