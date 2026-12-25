/**
 * Any model service that speaks the OpenAI chat API: OpenAI itself, OpenRouter, Google's Gemini through its
 * compatible address, and the servers people run themselves (LM Studio, vLLM, llama.cpp). One adapter serves
 * them all, because they agree on the request and on how a reply is streamed.
 *
 * As with Ollama, the reply is plain text and no provider-side JSON mode is asked for: getting a valid artifact
 * out of it is the agent runner's job. Nothing here depends on which model answers.
 */
import type { ModelProvider, ModelRequest, ModelResponse } from "../provider.js";
import { Broken, count, readEvents, Refused, said, Wire, type Read, type Watch, type WireOptions } from "./wire.js";

export interface OpenAiOptions extends WireOptions {
  /** Where the service is, up to and including its version: https://api.openai.com/v1, http://localhost:1234/v1. */
  baseUrl: string;
  /** Sent as a bearer token. A server on this machine may need none. */
  apiKey?: string;
  /** What to call the service in a sentence about what went wrong. */
  label?: string;
  /** Headers to send with one call, beside the key: what a service that keeps accounts is told about it. */
  headersFor?: (request: ModelRequest) => Record<string, string>;
  /**
   * What to tell the person when the service answers a call with this status, before the words every
   * OpenAI-style service gets. Nothing to leave it to those, and to asking again where that can help.
   */
  refuse?: (status: number, failure: string, request: ModelRequest) => string | undefined;
  /** Which model answered, where the service says so in a reply's headers: one that picks a model for each call. */
  answeredBy?: (headers: Headers) => string | undefined;
}

interface Chunk {
  choices?: { delta?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown }; message?: { content?: unknown } }[];
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } | null;
  error?: unknown;
}

const piece = (value: unknown): string => (typeof value === "string" ? value : "");

/** Take what one chunk of a reply carries. The counts come once, in a chunk of their own at the end. */
function take(chunk: Chunk, read: Read, who: string, onText: (text: string) => void, onThinking?: (chars: number) => void): void {
  if (chunk.error !== undefined && chunk.error !== null) {
    // A service that passes requests on to others reports their failures inside the stream. The next try may reach another.
    throw new Broken(`${who} broke the reply off: ${said(JSON.stringify({ error: chunk.error }))}`);
  }
  const choice = chunk.choices?.[0];
  const thought = piece(choice?.delta?.reasoning_content) || piece(choice?.delta?.reasoning);
  if (thought !== "") onThinking?.(thought.length);
  // A reply sent whole carries its text as a message and not as pieces of one.
  const text = piece(choice?.delta?.content) || piece(choice?.message?.content);
  if (text !== "") {
    read.text += text;
    onText(text);
  }
  if (chunk.usage) {
    read.inputTokens = count(chunk.usage.prompt_tokens) ?? read.inputTokens;
    read.outputTokens = count(chunk.usage.completion_tokens) ?? read.outputTokens;
  }
}

function reader(who: string): (response: Response, watch: Watch, onText: (chunk: string) => void, onThinking?: (chars: number) => void) => Promise<Read> {
  return async (response, watch, onText, onThinking) => {
    const read: Read = { text: "" };
    if ((response.headers.get("content-type") ?? "").includes("application/json")) {
      // Asked for a stream and answered in one piece: a few servers do, and the reply is no less a reply.
      take(JSON.parse(await watch.until(response.text())) as Chunk, read, who, onText, onThinking);
      return read;
    }
    await readEvents(response, watch, who, (data) => {
      if (data.trim() === "[DONE]") return;
      take(JSON.parse(data) as Chunk, read, who, onText, onThinking);
    });
    return read;
  };
}

export class OpenAiProvider implements ModelProvider {
  readonly name = "openai";
  private readonly base: string;
  private readonly apiKey: string | undefined;
  private readonly who: string;
  private readonly wire: Wire;
  private readonly headersFor: ((request: ModelRequest) => Record<string, string>) | undefined;
  private readonly refuse: ((status: number, failure: string, request: ModelRequest) => string | undefined) | undefined;
  private readonly answeredBy: ((headers: Headers) => string | undefined) | undefined;

  constructor(options: OpenAiOptions) {
    this.base = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.who = options.label ?? "The model service";
    this.wire = new Wire(options);
    this.headersFor = options.headersFor;
    this.refuse = options.refuse;
    this.answeredBy = options.answeredBy;
  }

  private headers(request?: ModelRequest): Record<string, string> {
    return {
      // The service's own headers first, so that nothing a call says can stand in for the key.
      ...(request === undefined ? {} : this.headersFor?.(request)),
      "Content-Type": "application/json",
      ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
    };
  }

  /** The model names this service offers to the account, sorted. */
  async listModels(): Promise<string[]> {
    const response = await this.wire.fetch(`${this.base}/models`, { headers: this.headers(), signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`${this.who} could not list models (HTTP ${response.status})`);
    const reply = (await response.json()) as { data?: { id?: unknown }[] };
    return [...new Set((reply.data ?? []).flatMap((model) => (typeof model.id === "string" ? [model.id] : [])))].sort();
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    try {
      return await this.ask(request, true);
    } catch (error) {
      // The counts are asked for with an option some older servers turn down. They are estimated then.
      if (error instanceof Refused && /stream_options/i.test(error.message)) return this.ask(request, false);
      throw error;
    }
  }

  private ask(request: ModelRequest, withCounts: boolean): Promise<ModelResponse> {
    return this.wire.ask(request, {
      who: this.who,
      url: `${this.base}/chat/completions`,
      headers: this.headers(request),
      body: JSON.stringify({
        model: request.model,
        stream: true,
        ...(withCounts ? { stream_options: { include_usage: true } } : {}),
        messages: [
          { role: "system", content: request.system },
          { role: "user", content: request.prompt },
        ],
      }),
      refusal: (status, failure) =>
        this.refuse?.(status, failure, request) ??
        (status === 401 || status === 403
          ? `${this.who} did not accept the key (${failure}).`
          : status === 404
            ? `${this.who} has no model called "${request.model}" (${failure}).`
            : undefined),
      answered: (headers) => {
        const by = this.answeredBy?.(headers);
        return by === request.model ? undefined : by;
      },
      read: reader(this.who),
    });
  }
}
