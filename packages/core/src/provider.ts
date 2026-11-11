/**
 * The model boundary. The engine knows nothing about any vendor: it sends a
 * request and gets text and token counts back. Real adapters (Anthropic,
 * OpenAI-compatible) implement this interface; ScriptedProvider implements
 * it with canned answers so the whole engine can be tested without a key.
 */
import type { ArtifactKind } from "./artifacts.js";
import type { RoleId } from "./roles.js";

export interface ModelRequest {
  role: RoleId;
  agent: string;
  model: string;
  kind: ArtifactKind;
  /** What the artifact is about, e.g. a task id. */
  subject?: string;
  system: string;
  prompt: string;
  /**
   * Called with each piece of the reply as it is written, for providers that
   * can stream. What the pieces add up to is still returned as `text`.
   */
  onText?: (chunk: string) => void;
  /**
   * Called when a reply that had started to arrive is being asked for again,
   * because the connection was lost or the model went quiet. The pieces handed
   * to onText so far belong to a reply that will never be finished.
   */
  onRestart?: () => void;
  /**
   * Told how many characters of reasoning arrived, each time some does. A model that reasons before it answers
   * is at work long before onText has anything to deliver, and this is how a watcher can tell.
   */
  onThinking?: (chars: number) => void;
  /**
   * Aborted when the run has ended or been stopped. A provider that can cut a
   * call short does so at once and does not ask again.
   */
  signal?: AbortSignal;
}

export interface ModelResponse {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

export interface ModelProvider {
  readonly name: string;
  complete(request: ModelRequest): Promise<ModelResponse>;
}

export type ScriptedReply = string | object;

/**
 * Replays canned replies. Keys are "<kind>" or "<kind>:<subject>"; each key
 * holds a queue, and the last reply repeats once the queue is used up.
 */
export class ScriptedProvider implements ModelProvider {
  readonly name = "scripted";
  readonly requests: ModelRequest[] = [];
  private readonly cursor = new Map<string, number>();

  /**
   * `pace` makes replies arrive in pieces with a pause between them, the way
   * a real model's do, so a demo run can be watched.
   */
  constructor(
    private readonly script: Record<string, ScriptedReply[]>,
    private readonly pace: { chunkChars: number; delayMs: number } | undefined = undefined,
  ) {}

  async complete(request: ModelRequest): Promise<ModelResponse> {
    this.requests.push(request);
    const specific = request.subject === undefined ? undefined : `${request.kind}:${request.subject}`;
    const key = specific !== undefined && this.script[specific] !== undefined ? specific : request.kind;
    const queue = this.script[key];
    if (queue === undefined || queue.length === 0) {
      throw new Error(`scripted provider has no reply for "${specific ?? request.kind}"`);
    }
    const index = this.cursor.get(key) ?? 0;
    this.cursor.set(key, index + 1);
    const reply = queue[Math.min(index, queue.length - 1)] as ScriptedReply;
    const text = typeof reply === "string" ? reply : JSON.stringify(reply, null, 2);
    if (this.pace !== undefined && request.onText !== undefined) {
      for (let at = 0; at < text.length; at += this.pace.chunkChars) {
        if (request.signal?.aborted === true) throw new Error("the run ended before the reply did");
        request.onText(text.slice(at, at + this.pace.chunkChars));
        await new Promise<void>((resolve) => setTimeout(resolve, this.pace?.delayMs));
      }
    }
    // Yield so parallel agents really interleave, as they do with a network call.
    await new Promise<void>((resolve) => setImmediate(resolve));
    return { text, inputTokens: estimateTokens(request.system + request.prompt), outputTokens: estimateTokens(text) };
  }
}

/** Rough token count for providers that do not report usage. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
