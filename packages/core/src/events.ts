/**
 * The run log. Everything the engine does is an event appended here, in
 * order. The log is the source of truth: the UI, cost reports and replay are
 * all projections of it.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ArtifactKind } from "./artifacts.js";
import type { RoleId } from "./roles.js";

export type StageName =
  | "requirements"
  | "architecture"
  | "design"
  | "planning"
  | "implementation"
  | "verification"
  | "security"
  | "release";

export type RunStatus = "succeeded" | "failed" | "escalated" | "rejected";

export type EventBody =
  | {
      type: "run.started";
      request: { title: string; body: string };
      developers: number;
      /** What the run may spend and which models it uses. Absent from logs written before these were recorded. */
      limits?: { maxModelCalls: number; maxTokens: number };
      models?: { strong: string; fast: string; roles: Partial<Record<RoleId, string>> };
    }
  | { type: "stage.started"; stage: StageName }
  | { type: "stage.completed"; stage: StageName }
  | { type: "stage.skipped"; stage: StageName; reason: string }
  | { type: "agent.called"; role: RoleId; agent: string; kind: ArtifactKind; subject?: string; attempt: number }
  | {
      type: "model.responded";
      role: RoleId;
      agent: string;
      model: string;
      inputTokens: number;
      outputTokens: number;
      costUsd: number;
    }
  | {
      type: "artifact.rejected";
      role: RoleId;
      agent: string;
      kind: ArtifactKind;
      subject?: string;
      errors: string[];
      /** The start of the reply that was turned down, kept for debugging. */
      reply: string;
    }
  /** An agent looked at the repository. `target` is the path, directory or search text. */
  | { type: "tool.used"; role: RoleId; agent: string; tool: string; target: string; ok: boolean; chars: number }
  | { type: "artifact.accepted"; role: RoleId; agent: string; kind: ArtifactKind; subject?: string; artifact: unknown }
  | { type: "task.assigned"; taskId: string; agent: string }
  | { type: "task.completed"; taskId: string; agent: string }
  | { type: "gate.evaluated"; gate: "review" | "tests" | "security" | "plan_approval"; subject?: string; passed: boolean; detail: string }
  | { type: "rework.requested"; taskId: string; source: "review" | "tests"; round: number; reasons: string[] }
  | { type: "files.written"; agent: string; paths: string[] }
  | {
      type: "command.ran";
      command: string;
      exitCode: number | null;
      timedOut: boolean;
      durationMs: number;
      outputTail: string;
      /** How the command was kept apart from the machine. Absent from logs written before this was recorded. */
      sandbox?: "bubblewrap" | "seatbelt" | "none";
      /** Set when the harness ended the command, or never started it, to keep the disk from filling. */
      stoppedFor?: "disk";
    }
  /**
   * What the person running the team did to one agent while it worked. Each of these is in the log so that a run
   * shows every time a person reached into it, when, and to whom.
   */
  | { type: "operator.paused"; agent: string }
  | { type: "operator.resumed"; agent: string }
  | { type: "operator.boosted"; agent: string; model: string }
  | { type: "operator.unboosted"; agent: string }
  /** The person asked how the agent was getting on. `report` is what the harness knew of it at that moment. */
  | { type: "operator.nudged"; agent: string; report: string }
  /** A note the person sent the agent. It goes into every prompt that agent is given from then on. */
  | { type: "operator.message"; agent: string; text: string }
  | { type: "approval.requested"; gate: "plan" }
  | { type: "approval.resolved"; gate: "plan"; approved: boolean; by: string; note?: string }
  | { type: "run.finished"; status: RunStatus; reason?: string };

export type RunEvent = EventBody & { seq: number; runId: string; at: string };

export interface EventStore {
  append(event: RunEvent): void;
  read(): RunEvent[];
}

export class MemoryEventStore implements EventStore {
  private readonly events: RunEvent[] = [];
  append(event: RunEvent): void {
    this.events.push(event);
  }
  read(): RunEvent[] {
    return [...this.events];
  }
}

/** One JSON object per line. Synchronous appends keep the log ordered and crash-safe. */
export class JsonlEventStore implements EventStore {
  constructor(private readonly file: string) {
    mkdirSync(dirname(file), { recursive: true });
  }
  append(event: RunEvent): void {
    appendFileSync(this.file, JSON.stringify(event) + "\n");
  }
  read(): RunEvent[] {
    return existsSync(this.file) ? readJsonl(this.file) : [];
  }
}

export function readJsonl(file: string): RunEvent[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as RunEvent);
}

/** Stamps events with sequence, run id and time, stores them, and fans them out. */
export class Recorder {
  private seq = 0;
  constructor(
    readonly runId: string,
    private readonly store: EventStore,
    private readonly now: () => Date,
    private readonly listener?: (event: RunEvent) => void,
  ) {}

  emit(body: EventBody): RunEvent {
    const event = { ...body, seq: ++this.seq, runId: this.runId, at: this.now().toISOString() } as RunEvent;
    this.store.append(event);
    this.listener?.(event);
    return event;
  }
}
