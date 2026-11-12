/**
 * Conversations with the aide, kept the way runs are: one append-only log a
 * conversation, from which everything a page shows is worked out.
 *
 * The aide's tools are made here, because they reach what the server holds:
 * the wiki, the skills and the runs. It can read all three and write to the
 * first two. It cannot start a run, change a setting, remove anything, or
 * touch a file outside the wiki and the skills.
 */
import { randomBytes } from "node:crypto";
import { appendFile, mkdir, readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import {
  SKILL_AFTER_USES,
  chatTurn,
  projectRun,
  reflectOnTurn,
  skillTools,
  wikiTools,
  type ChatMessage,
  type ChatTool,
  type ModelProvider,
  type RunEvent,
  type Skills,
  type Wiki,
} from "@ensemble/core";
import { RunError, type RunManager } from "./runs.js";

export type ChatEventBody =
  | { type: "chat.started" }
  /** What the person said. */
  | { type: "chat.said"; text: string }
  | { type: "chat.tool"; tool: string; target: string; ok: boolean; wrote?: { kind: "wiki" | "skill"; name: string } }
  /** Shaped like a run's, so that what a conversation used is counted the same way. */
  | { type: "model.responded"; model: string; inputTokens: number; outputTokens: number }
  | { type: "chat.answered"; text: string }
  | { type: "chat.failed"; reason: string }
  /** The aide looked back at what it had just done and wrote down how. */
  | { type: "skill.written"; name: string; description: string };

export type ChatEvent = ChatEventBody & { seq: number; at: string };

export interface ChatSummary {
  id: string;
  title: string;
  startedAt: string;
  updatedAt: string;
  /** Things said, by either side. */
  messages: number;
  /** The aide is working on an answer. */
  busy: boolean;
}

export type ChatSignal =
  | { type: "event"; event: ChatEvent }
  /** A piece of the answer being written. With `restart`, what was sent of it so far is withdrawn. */
  | { type: "text"; chunk: string; restart?: true; thinking?: number }
  /** The aide has stopped working: it answered, failed, or was stopped. */
  | { type: "idle" };

export interface ChatManagerOptions {
  dataDir: string;
  wiki: Wiki;
  skills: Skills;
  /** For the tools that read runs, and for the day's limits, which a conversation spends from like a run does. */
  runs: RunManager;
  /** The provider for a turn. Called once a turn, so a missing key is reported when something is said. */
  provider?: () => ModelProvider;
  model: () => string;
  now?: () => Date;
}

interface Live {
  events: ChatEvent[];
  listeners: Set<(signal: ChatSignal) => void>;
  abort?: AbortController;
  /** The last line being written to the log, so that lines reach the file in the order they were made. */
  written: Promise<unknown>;
}

const MESSAGE_CHARS = 8_000;

const exists = (target: string): Promise<boolean> =>
  stat(target).then(
    () => true,
    () => false,
  );

function readLog(text: string): ChatEvent[] {
  const events: ChatEvent[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      events.push(JSON.parse(line) as ChatEvent);
    } catch {
      // A line torn by a dying process is the last one, and is not an event.
      break;
    }
  }
  return events;
}

/** A run as the aide is shown it: what was asked, how it ended, and what the team decided and wrote. */
export function runDigest(events: readonly RunEvent[]): string {
  const view = projectRun(events);
  const lines = [`# ${view.title}`, `Status: ${view.status}${view.reason === undefined ? "" : ` (${view.reason})`}`, `Model calls: ${view.modelCalls}, tokens: ${view.tokens}`];
  const started = events.find((e) => e.type === "run.started");
  if (started?.type === "run.started" && started.request.body !== "") lines.push(`\n## The request\n${started.request.body}`);
  const latest = new Map<string, unknown>();
  for (const event of events) if (event.type === "artifact.accepted") latest.set(event.subject === undefined ? event.kind : `${event.kind} ${event.subject}`, event.artifact);
  const prd = latest.get("prd") as { problem?: string; acceptanceCriteria?: { id: string; statement: string }[] } | undefined;
  if (prd !== undefined) lines.push(`\n## Requirements\n${prd.problem ?? ""}\n${(prd.acceptanceCriteria ?? []).map((c) => `- ${c.id}: ${c.statement}`).join("\n")}`);
  const architecture = latest.get("architecture") as { approach?: string; decisions?: { title: string; decision: string; rationale: string }[] } | undefined;
  if (architecture !== undefined) {
    lines.push(`\n## Architecture\n${architecture.approach ?? ""}\n${(architecture.decisions ?? []).map((d) => `- ${d.title}: ${d.decision} (${d.rationale})`).join("\n")}`);
  }
  const plan = latest.get("task_plan") as { tasks?: { id: string; title: string; files: string[] }[] } | undefined;
  if (plan !== undefined) lines.push(`\n## Plan\n${(plan.tasks ?? []).map((t) => `- ${t.id} ${t.title} (${t.files.join(", ")})`).join("\n")}`);
  const rework = events.filter((e) => e.type === "rework.requested");
  if (rework.length > 0) lines.push(`\n## What was sent back\n${rework.map((e) => (e.type === "rework.requested" ? `- ${e.taskId}, by the ${e.source === "tests" ? "tests" : "reviewer"}: ${e.reasons.join(" ")}` : "")).join("\n")}`);
  if (view.testRuns.length > 0) lines.push(`\n## Test runs\n${view.testRuns.map((t, i) => `- run ${i + 1}: ${t.passed ? "passed" : "failed"}`).join("\n")}`);
  if (view.filesWritten.length > 0) lines.push(`\n## Files written\n${view.filesWritten.map((f) => `- ${f}`).join("\n")}`);
  const release = latest.get("release_note") as { summary?: string; risks?: string[] } | undefined;
  if (release !== undefined) lines.push(`\n## Release note\n${release.summary ?? ""}${(release.risks ?? []).length > 0 ? `\nRisks: ${(release.risks ?? []).join("; ")}` : ""}`);
  return lines.join("\n").slice(0, 9_000);
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** What the aide can see of the runs. It reads them; it cannot start, stop or change one. */
function runTools(runs: RunManager): ChatTool[] {
  return [
    {
      name: "runs_list",
      usage: `{"tool": "runs_list"} lists the team's runs, newest first, with how each ended.`,
      target: () => "",
      run: async () => {
        const all = await runs.list();
        if (all.length === 0) return { ok: true, output: "There are no runs yet." };
        return { ok: true, output: all.slice(0, 25).map((r) => `- ${r.id} | ${r.status} | ${r.startedAt.slice(0, 10)} | ${r.title}${r.reason === undefined ? "" : ` | ${r.reason.slice(0, 120)}`}`).join("\n") };
      },
    },
    {
      name: "run_read",
      usage: `{"tool": "run_read", "id": "run id"} returns what one run was asked, what the team decided, what was sent back and how it ended.`,
      target: (args) => text(args["id"]),
      run: async (args) => {
        try {
          return { ok: true, output: runDigest(await runs.events(text(args["id"]))) };
        } catch {
          return { ok: false, output: `There is no run with the id "${text(args["id"])}". Use runs_list to see the ids.` };
        }
      },
    },
  ];
}

export class ChatManager {
  private readonly live = new Map<string, Live>();

  constructor(private readonly options: ChatManagerOptions) {}

  private now(): Date {
    return (this.options.now ?? (() => new Date()))();
  }

  private dir(id: string): string {
    if (!/^[a-z0-9-]+$/.test(id)) throw new RunError(404, "no such conversation");
    return path.join(this.options.dataDir, "chats", id);
  }

  private async open(id: string): Promise<Live> {
    const held = this.live.get(id);
    if (held !== undefined) return held;
    const file = path.join(this.dir(id), "events.jsonl");
    if (!(await exists(file))) throw new RunError(404, "no such conversation");
    const live: Live = { events: readLog(await readFile(file, "utf8")), listeners: new Set(), written: Promise.resolve() };
    // Two readers may get here together; the first one kept is the one both use.
    const first = this.live.get(id) ?? live;
    this.live.set(id, first);
    return first;
  }

  private async record(id: string, live: Live, body: ChatEventBody): Promise<ChatEvent> {
    const event = { ...body, seq: (live.events.at(-1)?.seq ?? 0) + 1, at: this.now().toISOString() } as ChatEvent;
    live.events.push(event);
    this.tell(live, { type: "event", event });
    const file = path.join(this.dir(id), "events.jsonl");
    live.written = live.written.then(() => appendFile(file, `${JSON.stringify(event)}\n`, "utf8")).catch(() => undefined);
    await live.written;
    return event;
  }

  private tell(live: Live, signal: ChatSignal): void {
    for (const listener of live.listeners) {
      try {
        listener(signal);
      } catch {
        live.listeners.delete(listener);
      }
    }
  }

  private summarise(id: string, live: Live): ChatSummary {
    const first = live.events.find((e) => e.type === "chat.said");
    return {
      id,
      title: first?.type === "chat.said" ? first.text.replace(/\s+/g, " ").slice(0, 60) : "New conversation",
      startedAt: live.events[0]?.at ?? "",
      updatedAt: live.events.at(-1)?.at ?? "",
      messages: live.events.filter((e) => e.type === "chat.said" || e.type === "chat.answered").length,
      busy: live.abort !== undefined,
    };
  }

  async list(): Promise<ChatSummary[]> {
    const root = path.join(this.options.dataDir, "chats");
    if (!(await exists(root))) return [];
    const ids = (await readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory() && /^[a-z0-9-]+$/.test(e.name)).map((e) => e.name);
    const all = await Promise.all(ids.map((id) => this.open(id).then((live) => this.summarise(id, live), () => null)));
    return all.filter((s): s is ChatSummary => s !== null).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async create(): Promise<ChatSummary> {
    const at = this.now().toISOString();
    const id = `${at.slice(0, 19).replace(/[-:T]/g, "")}-${randomBytes(3).toString("hex")}`;
    await mkdir(this.dir(id), { recursive: true });
    const live: Live = { events: [], listeners: new Set(), written: Promise.resolve() };
    this.live.set(id, live);
    await this.record(id, live, { type: "chat.started" });
    return this.summarise(id, live);
  }

  async summary(id: string): Promise<ChatSummary> {
    return this.summarise(id, await this.open(id));
  }

  async events(id: string): Promise<ChatEvent[]> {
    return [...(await this.open(id)).events];
  }

  /** Listen to a conversation. The listener hears nothing about the past; read `events` first. */
  async subscribe(id: string, listener: (signal: ChatSignal) => void): Promise<() => void> {
    const live = await this.open(id);
    live.listeners.add(listener);
    return () => live.listeners.delete(listener);
  }

  /** Tokens every conversation has used since a moment, for the day's count. */
  async tokensSince(since: number): Promise<number> {
    let tokens = 0;
    for (const chat of await this.list()) {
      if (Date.parse(chat.updatedAt) < since) continue;
      for (const event of (await this.open(chat.id)).events) {
        if (event.type === "model.responded" && Date.parse(event.at) >= since) tokens += event.inputTokens + event.outputTokens;
      }
    }
    return tokens;
  }

  /** The person says something. The aide starts on its answer in the background; follow the stream to read it. */
  async say(id: string, said: unknown): Promise<ChatSummary> {
    const live = await this.open(id);
    const message = typeof said === "string" ? said.trim() : "";
    if (message === "") throw new RunError(400, "Write something to send.");
    if (message.length > MESSAGE_CHARS) throw new RunError(400, `That is too long to send at once. Keep it under ${MESSAGE_CHARS} characters.`);
    if (live.abort !== undefined) throw new RunError(409, "The aide is still answering. Wait for it, or stop it.");
    if (this.options.provider === undefined) throw new RunError(400, "The aide needs a model. Add a model key under Settings.");
    let provider: ModelProvider;
    try {
      provider = this.options.provider();
    } catch (error) {
      throw new RunError(400, error instanceof Error ? error.message : String(error));
    }
    // A conversation spends from the same day as the runs do.
    await this.options.runs.mayTalk();
    const abort = new AbortController();
    live.abort = abort;
    await this.record(id, live, { type: "chat.said", text: message });
    void this.answer(id, live, provider, abort).finally(() => {
      delete live.abort;
      this.tell(live, { type: "idle" });
    });
    return this.summarise(id, live);
  }

  private async answer(id: string, live: Live, provider: ModelProvider, abort: AbortController): Promise<void> {
    const { wiki, skills, runs } = this.options;
    const model = this.options.model();
    const history: ChatMessage[] = live.events.flatMap((e): ChatMessage[] =>
      e.type === "chat.said" ? [{ from: "you", text: e.text }] : e.type === "chat.answered" ? [{ from: "aide", text: e.text }] : [],
    );
    const used = (inputTokens: number, outputTokens: number): Promise<ChatEvent> => this.record(id, live, { type: "model.responded", model, inputTokens, outputTokens });
    try {
      const result = await chatTurn({
        provider,
        model,
        history,
        tools: [...wikiTools(wiki), ...skillTools(skills), ...runTools(runs)],
        context: [
          { title: "How the wiki is kept", body: await wiki.schema(), untrusted: true },
          { title: "The wiki's index", body: await wiki.index(), untrusted: true },
          { title: "Skills on your shelf", body: await skills.index(), untrusted: true },
        ],
        signal: abort.signal,
        onText: (chunk) => this.tell(live, { type: "text", chunk }),
        onRestart: () => this.tell(live, { type: "text", chunk: "", restart: true }),
        onThinking: (chars) => this.tell(live, { type: "text", chunk: "", thinking: chars }),
        onTool: (use) => void this.record(id, live, { type: "chat.tool", tool: use.tool, target: use.target, ok: use.ok, ...(use.wrote === undefined ? {} : { wrote: use.wrote }) }),
        onCall: (usage) => void used(usage.inputTokens, usage.outputTokens),
      });
      await this.record(id, live, { type: "chat.answered", text: result.text === "" ? "(The model sent an empty reply.)" : result.text });

      // Work that took several steps is looked at once more: was there a way of doing it worth keeping?
      const wroteOne = result.uses.some((use) => use.wrote?.kind === "skill");
      if (result.uses.length >= SKILL_AFTER_USES && !wroteOne && !abort.signal.aborted) {
        const look = await reflectOnTurn({ provider, model, history: [...history, { from: "aide", text: result.text }], uses: result.uses, shelf: await skills.index(), signal: abort.signal });
        await used(look.inputTokens, look.outputTokens);
        if (look.draft !== undefined) {
          const skill = await skills.write(look.draft, "agent").catch(() => undefined);
          if (skill !== undefined) await this.record(id, live, { type: "skill.written", name: skill.name, description: skill.description });
        }
      }
    } catch (error) {
      const reason = abort.signal.aborted ? "stopped by you" : error instanceof Error ? error.message : String(error);
      await this.record(id, live, { type: "chat.failed", reason }).catch(() => undefined);
    }
  }

  /** Stop the aide in the middle of an answer. */
  async stop(id: string): Promise<void> {
    const live = await this.open(id);
    if (live.abort === undefined) throw new RunError(409, "The aide is not answering anything.");
    live.abort.abort();
  }
}
