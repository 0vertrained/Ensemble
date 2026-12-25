/**
 * The model boundary. The engine knows nothing about any vendor: it sends a
 * request and gets text and token counts back. Real adapters (Anthropic,
 * OpenAI-compatible) implement this interface; ScriptedProvider implements
 * it with canned answers so the whole engine can be tested without a key.
 */
import type { ArtifactKind } from "./artifacts.js";
import type { RunEvent } from "./events.js";
import { repliesUsed } from "./resume.js";
import type { RoleId } from "./roles.js";

/**
 * What a call is for: one of the team's artifacts, a reply in a conversation, a skill being written down, the
 * start of a long conversation being summed up, or the shelf of skills being looked over.
 */
export type CallKind = ArtifactKind | "chat" | "skill" | "summary" | "tidy";

export interface ModelRequest {
  /** The team role making the call, or the aide a person talks with. */
  role: RoleId | "aide";
  agent: string;
  model: string;
  kind: CallKind;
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
   * Called when the model that was asked did not answer and the request is going to another. What had arrived
   * from the first is withdrawn through onRestart before this is called.
   */
  onSwitch?: (change: ModelSwitch) => void;
  /**
   * Aborted when the run has ended or been stopped. A provider that can cut a
   * call short does so at once and does not ask again.
   */
  signal?: AbortSignal;
  /**
   * The run or conversation the call belongs to, such as `run:20261218173012-a1b2c3`. A service that keeps an
   * account of its calls, such as Switchyard, is told it, so what a whole run cost can be read off in one place.
   */
  session?: string;
}

/** One model giving way to the next in line, and what the first one's service said was wrong. */
export interface ModelSwitch {
  from: string;
  to: string;
  why: string;
}

export interface ModelResponse {
  text: string;
  inputTokens: number;
  outputTokens: number;
  /**
   * The model that answered, where it is not the one that was asked: a backup took the call, or the name that was
   * asked for stands for other models, as a route of Switchyard's does.
   */
  model?: string;
}

export interface ModelProvider {
  readonly name: string;
  complete(request: ModelRequest): Promise<ModelResponse>;
}

/**
 * The same provider, with every call it is given said to belong to one session. A session already named on a
 * call is kept.
 */
export function inSession(provider: ModelProvider, session: string): ModelProvider {
  return {
    name: provider.name,
    complete: (request) => provider.complete({ session, ...request }),
  };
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

  /** The queue a request reads from: its own when the script has one for the subject, else its kind's. */
  private keyFor(kind: CallKind, subject: string | undefined): string {
    const specific = subject === undefined ? undefined : `${kind}:${subject}`;
    return specific !== undefined && this.script[specific] !== undefined ? specific : kind;
  }

  /**
   * Take up a script where a run's log leaves it, for continuing that run: the replies the finished work used
   * are passed over, and work that was cut off gets its replies from the start again.
   */
  resumeAfter(events: readonly RunEvent[]): this {
    for (const { kind, subject, replies } of repliesUsed(events).values()) {
      const key = this.keyFor(kind, subject);
      this.cursor.set(key, (this.cursor.get(key) ?? 0) + replies);
    }
    return this;
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    this.requests.push(request);
    const specific = request.subject === undefined ? undefined : `${request.kind}:${request.subject}`;
    const key = this.keyFor(request.kind, request.subject);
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
