/**
 * Anthropic's Messages API. The request names a ceiling for the reply, which this API requires, and the reply
 * comes as a stream of events: the counts at the start and the end, the text in pieces between.
 *
 * As with the other services, the reply is plain text. Getting a valid artifact out of it is the agent runner's
 * job, so nothing here asks the model for tools or for a format.
 */
import type { ModelProvider, ModelRequest, ModelResponse } from "../provider.js";
import { Broken, count, readEvents, Refused, RETRYABLE, Wire, type Read, type Watch, type WireOptions } from "./wire.js";

export const ANTHROPIC_URL = "https://api.anthropic.com";

export interface AnthropicOptions extends WireOptions {
  apiKey: string;
  baseUrl?: string;
  /**
   * The most tokens a reply may run to. The API will not take a request without one. Where a model allows fewer
   * than this, the service says how many and the request is sent again with that.
   */
  maxTokens?: number;
}

/** The API as of this date. A later one is asked for only when this code is changed to read it. */
const VERSION = "2023-06-01";

/** Overloaded, in this service's own numbering, beside the usual ones. */
const NOT_NOW: ReadonlySet<number> = new Set([...RETRYABLE, 529]);

/** The kinds of error that say the request itself is at fault, so sending it again would change nothing. */
const FINAL = new Set(["invalid_request_error", "authentication_error", "permission_error", "not_found_error", "request_too_large", "billing_error"]);

interface Event {
  type?: unknown;
  message?: { usage?: Usage };
  delta?: { type?: unknown; text?: unknown; thinking?: unknown };
  usage?: Usage;
  error?: { type?: unknown; message?: unknown };
}

interface Usage {
  input_tokens?: unknown;
  output_tokens?: unknown;
  cache_creation_input_tokens?: unknown;
  cache_read_input_tokens?: unknown;
}

/** Every token of the request, whether it was read fresh or from the service's cache: the budget counts them all. */
function sent(usage: Usage | undefined): number | undefined {
  const fresh = count(usage?.input_tokens);
  if (fresh === undefined) return undefined;
  return fresh + (count(usage?.cache_creation_input_tokens) ?? 0) + (count(usage?.cache_read_input_tokens) ?? 0);
}

async function readStream(response: Response, watch: Watch, onText: (chunk: string) => void, onThinking?: (chars: number) => void): Promise<Read> {
  const read: Read = { text: "" };
  await readEvents(response, watch, "Anthropic", (data) => {
    const event = JSON.parse(data) as Event;
    switch (event.type) {
      case "message_start":
        read.inputTokens = sent(event.message?.usage) ?? read.inputTokens;
        read.outputTokens = count(event.message?.usage?.output_tokens) ?? read.outputTokens;
        return;
      case "content_block_delta": {
        if (event.delta?.type === "text_delta" && typeof event.delta.text === "string" && event.delta.text !== "") {
          read.text += event.delta.text;
          onText(event.delta.text);
        }
        if (event.delta?.type === "thinking_delta" && typeof event.delta.thinking === "string") onThinking?.(event.delta.thinking.length);
        return;
      }
      case "message_delta":
        // The count of the reply so far, and sometimes of the request again once the service has it in full.
        read.outputTokens = count(event.usage?.output_tokens) ?? read.outputTokens;
        read.inputTokens = sent(event.usage) ?? read.inputTokens;
        return;
      case "error": {
        const kind = typeof event.error?.type === "string" ? event.error.type : "error";
        const message = `Anthropic returned an error: ${typeof event.error?.message === "string" ? event.error.message.slice(0, 300) : kind}`;
        throw FINAL.has(kind) ? new Refused(message) : new Broken(message);
      }
      default:
        // A sign that the connection is open, the start or end of a block, or a kind of event added since this was written.
        return;
    }
  });
  return read;
}

export class AnthropicProvider implements ModelProvider {
  readonly name = "anthropic";
  private readonly base: string;
  private readonly apiKey: string;
  private readonly maxTokens: number;
  private readonly wire: Wire;

  constructor(options: AnthropicOptions) {
    this.base = (options.baseUrl ?? ANTHROPIC_URL).replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.maxTokens = options.maxTokens ?? 32_000;
    this.wire = new Wire(options);
  }

  private headers(): Record<string, string> {
    return { "Content-Type": "application/json", "x-api-key": this.apiKey, "anthropic-version": VERSION };
  }

  /** The model names this account may use, sorted. */
  async listModels(): Promise<string[]> {
    const response = await this.wire.fetch(`${this.base}/v1/models?limit=1000`, { headers: this.headers(), signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`Anthropic could not list models (HTTP ${response.status})`);
    const reply = (await response.json()) as { data?: { id?: unknown }[] };
    return [...new Set((reply.data ?? []).flatMap((model) => (typeof model.id === "string" ? [model.id] : [])))].sort();
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    try {
      return await this.ask(request, this.maxTokens);
    } catch (error) {
      // "max_tokens: 32000 > 8192, which is the maximum allowed…": the model allows a shorter reply than was asked for.
      const allowed = error instanceof Refused ? /max_tokens\D{0,40}?\d+\s*>\s*(\d+)/.exec(error.message)?.[1] : undefined;
      if (allowed === undefined || Number(allowed) >= this.maxTokens || Number(allowed) < 1) throw error;
      return this.ask(request, Number(allowed));
    }
  }

  private ask(request: ModelRequest, maxTokens: number): Promise<ModelResponse> {
    return this.wire.ask(request, {
      who: "Anthropic",
      url: `${this.base}/v1/messages`,
      headers: this.headers(),
      retryable: NOT_NOW,
      body: JSON.stringify({
        model: request.model,
        max_tokens: maxTokens,
        stream: true,
        system: request.system,
        messages: [{ role: "user", content: request.prompt }],
      }),
      refusal: (status, failure) =>
        status === 401 || status === 403
          ? `Anthropic did not accept the key (${failure}).`
          : status === 404
            ? `Anthropic has no model called "${request.model}" (${failure}).`
            : undefined,
      read: readStream,
    });
  }
}
