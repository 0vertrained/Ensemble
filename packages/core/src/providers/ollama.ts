/**
 * Ollama, cloud or local. Both speak the same /api/chat protocol; the cloud
 * (https://ollama.com) needs an API key and a local server does not.
 *
 * The reply is plain text. Getting a valid artifact out of it is the agent
 * runner's job (parse, validate, retry with the errors), so this adapter does
 * not depend on any provider-side JSON mode.
 *
 * How a reply is watched, and when a failed request is asked for again, is the
 * same for every model service and is in wire.ts.
 */
import type { ModelProvider, ModelRequest, ModelResponse } from "../provider.js";
import { Broken, count, readLines, Wire, type Read, type Watch, type WireOptions } from "./wire.js";

export interface OllamaOptions extends WireOptions {
  /** Required for https://ollama.com, unused for a local server. */
  apiKey?: string;
  baseUrl?: string;
}

export const OLLAMA_CLOUD_URL = "https://ollama.com";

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
async function readStream(response: Response, watch: Watch, onText: (chunk: string) => void, onThinking?: (chars: number) => void): Promise<Read> {
  let text = "";
  let last: ChatReply = {};
  await readLines(response, watch, "Ollama", (line) => {
    if (line.trim() === "") return;
    const part = JSON.parse(line) as ChatReply;
    // A request Ollama will not take is answered with a status. What it says once a reply has begun is that the
    // reply failed on its side, and the same request may well be answered in full the next time.
    if (part.error !== undefined) throw new Broken(`Ollama returned an error: ${String(part.error).slice(0, 300)}`);
    const thought = typeof part.message?.thinking === "string" ? part.message.thinking.length : 0;
    if (thought > 0) onThinking?.(thought);
    const piece = typeof part.message?.content === "string" ? part.message.content : "";
    if (piece !== "") {
      text += piece;
      onText(piece);
    }
    last = part;
  });
  return { text, inputTokens: count((last as ChatReply).prompt_eval_count), outputTokens: count((last as ChatReply).eval_count) };
}

export class OllamaProvider implements ModelProvider {
  readonly name = "ollama";
  private readonly base: string;
  private readonly apiKey: string | undefined;
  private readonly wire: Wire;

  constructor(options: OllamaOptions = {}) {
    this.base = (options.baseUrl ?? OLLAMA_CLOUD_URL).replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.wire = new Wire(options);
    if (this.base === OLLAMA_CLOUD_URL && !this.apiKey) {
      throw new Error("Ollama Cloud needs an API key: set OLLAMA_API_KEY (create one at ollama.com/settings/keys)");
    }
  }

  /** The model names this server offers to the account, sorted. */
  async listModels(): Promise<string[]> {
    const headers: Record<string, string> = {};
    if (this.apiKey) headers["Authorization"] = `Bearer ${this.apiKey}`;
    const response = await this.wire.fetch(`${this.base}/api/tags`, { headers, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`Ollama could not list models (HTTP ${response.status})`);
    const reply = (await response.json()) as { models?: { name?: unknown; model?: unknown }[] };
    const names = (reply.models ?? []).flatMap((m) => {
      const name = typeof m.name === "string" ? m.name : m.model;
      return typeof name === "string" ? [name] : [];
    });
    return [...new Set(names)].sort();
  }

  complete(request: ModelRequest): Promise<ModelResponse> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.apiKey) headers["Authorization"] = `Bearer ${this.apiKey}`;
    return this.wire.ask(request, {
      who: "Ollama",
      url: `${this.base}/api/chat`,
      headers,
      body: JSON.stringify({
        model: request.model,
        stream: true,
        messages: [
          { role: "system", content: request.system },
          { role: "user", content: request.prompt },
        ],
      }),
      refusal: (status, failure) =>
        status === 401 || status === 403
          ? `Ollama rejected the API key (${failure}). Check OLLAMA_API_KEY.`
          : status === 404
            ? `Ollama does not know the model "${request.model}" (${failure}).`
            : undefined,
      read: readStream,
    });
  }
}
