/**
 * Picking a run up from its log.
 *
 * A run that stopped short (the app closed, a call failed, a person stopped
 * it, a limit ran out) is continued by running the same pipeline again over
 * its own log. Every answer the log holds is handed back in place of a model
 * call, the plan's approval and each test result are taken from the log, and
 * no event the log already holds is written a second time. Where the log
 * runs out, the pipeline is simply live again. Nothing has to say where the
 * run was: the code finds its own place by doing what it did before.
 *
 * The files are rebuilt the same way. Each file the run had written is put
 * back to what it held before the run, and the changes land again in order
 * as the pipeline passes them, so the workspace is what the log says it is
 * even when the process died in the middle of writing.
 */
import type { ArtifactKind } from "./artifacts.js";
import type { RoleId } from "./roles.js";
import type { BudgetLimits, Spent } from "./budget.js";
import type { EndCause, EventBody, ResumedLimits, RunEvent, RunStatus } from "./events.js";
import type { TestCount } from "./test-count.js";
import type { CommandResult } from "./workspace.js";

export interface ResumeOptions {
  /** The run's log so far. */
  events: readonly RunEvent[];
  /**
   * What the workspace's text files held before the run began, by path. Files the run has written are put back
   * to this, or removed when they are not in it, before the changes land again.
   */
  before: ReadonlyMap<string, string>;
  /** Who is picking the run up: a person, or the app when it starts and finds the run cut off. */
  by: "you" | "restart";
  /** Something the person tells the whole team as they continue. */
  note?: string;
  /** The most tokens the run may use from here on, when something outside it sets a bound, such as a daily limit. */
  tokensLeft?: number;
}

type Started = Extract<RunEvent, { type: "run.started" }>;
type Finished = Extract<RunEvent, { type: "run.finished" }>;
type Resumed = Extract<RunEvent, { type: "run.resumed" }>;

/** Why a finished run ended. Logs written before the cause was recorded are read from their reason. */
export function endCause(finished: Pick<Finished, "status" | "reason" | "cause">): EndCause | undefined {
  if (finished.status === "succeeded") return undefined;
  if (finished.cause !== undefined) return finished.cause;
  const reason = finished.reason ?? "";
  if (finished.status === "rejected") return { kind: "plan" };
  if (reason.startsWith("budget: reached the limit of")) return { kind: "budget", limit: "calls" };
  if (reason.startsWith("budget: spent")) return { kind: "budget", limit: "cost" };
  if (reason.startsWith("budget: used")) return { kind: "budget", limit: "tokens" };
  const attempts = /^(\S+) did not produce a valid \S+ in \d+ attempts/.exec(reason);
  if (attempts?.[1] !== undefined) return { kind: "attempts", agent: attempts[1] };
  const review = /^(\S+) was still not approved after/.exec(reason);
  if (review?.[1] !== undefined) return { kind: "review", taskId: review[1] };
  if (reason.startsWith("tests were still failing after")) return { kind: "tests" };
  if (reason.startsWith("security review blocked the change")) return { kind: "security" };
  const provider = /^model provider error for (\S+):/.exec(reason);
  if (provider?.[1] !== undefined) return { kind: "provider", agent: provider[1] };
  if (reason.startsWith("internal error") || reason.startsWith("setup failed")) return { kind: "internal" };
  return { kind: "stopped" };
}

/** Where a run's log leaves it. */
export interface Standing {
  started: Started | undefined;
  /** How the run ended, or undefined when the log stops without an ending: the run was cut off. */
  ended: { status: RunStatus; reason?: string; cause?: EndCause } | undefined;
  spent: Spent;
  /** The limits the run was last continued under, when it has been continued before. */
  limits: ResumedLimits | undefined;
  /** True when the plan has been asked about and not answered. */
  waiting: boolean;
  /** Times the app picked the run up by itself. */
  restarts: number;
  /**
   * True when the last time the app picked the run up by itself, calls were started and none came back. A run
   * like that is likely to be what takes the app down, so it is left for a person.
   */
  stalled: boolean;
}

export function standing(events: readonly RunEvent[]): Standing {
  const at: Standing = {
    started: undefined,
    ended: undefined,
    spent: { calls: 0, costUsd: 0, tokens: 0 },
    limits: undefined,
    waiting: false,
    restarts: 0,
    stalled: false,
  };
  let sinceRestart: { called: number; answered: number } | undefined;
  for (const event of events) {
    switch (event.type) {
      case "run.started":
        at.started ??= event;
        break;
      case "agent.called":
        at.spent.calls += 1;
        if (sinceRestart) sinceRestart.called += 1;
        break;
      case "model.responded":
        at.spent.tokens += event.inputTokens + event.outputTokens;
        at.spent.costUsd += event.costUsd;
        if (sinceRestart) sinceRestart.answered += 1;
        break;
      case "approval.requested":
        at.waiting = true;
        break;
      case "approval.resolved":
        at.waiting = false;
        break;
      case "run.finished": {
        const cause = endCause(event);
        at.ended = { status: event.status, ...(event.reason === undefined ? {} : { reason: event.reason }), ...(cause === undefined ? {} : { cause }) };
        break;
      }
      case "run.resumed":
        at.ended = undefined;
        at.limits = event.limits;
        if (event.by === "restart") {
          at.restarts += 1;
          sinceRestart = { called: 0, answered: 0 };
        } else {
          sinceRestart = undefined;
        }
        break;
      default:
        break;
    }
  }
  at.stalled = at.ended === undefined && sinceRestart !== undefined && sinceRestart.called > 0 && sinceRestart.answered === 0;
  return at;
}

/** The limits a run starts under, in the shape a continued run carries them. */
export interface BaseLimits {
  budget: BudgetLimits;
  reviewRounds: number;
  testRounds: number;
}

export interface ResumeTerms {
  limits: ResumedLimits;
  /** An answer the run ended on that is asked for again. */
  again?: { kind: ArtifactKind; subject?: string };
  /** Why the run had ended, when it had. */
  cause?: EndCause;
}

/**
 * What a run goes on with. A run that was cut off, stopped, or let down by the model service keeps the limits it
 * had. A run that ended on a limit is given that one limit again, on top of what it has used: continuing it is a
 * person's decision to let the team keep trying, and the log records what they were given.
 */
export function resumeTerms(events: readonly RunEvent[], base: BaseLimits, tokensLeft?: number): ResumeTerms {
  const at = standing(events);
  const first: ResumedLimits = {
    maxModelCalls: at.started?.limits?.maxModelCalls ?? base.budget.maxModelCalls,
    maxTokens: at.started?.limits?.maxTokens ?? base.budget.maxTokens,
    maxCostUsd: base.budget.maxCostUsd,
    reviewRounds: base.reviewRounds,
    testRounds: base.testRounds,
  };
  const limits: ResumedLimits = { ...(at.limits ?? first) };
  const cause = at.ended?.cause;
  let again: ResumeTerms["again"];
  let tokensGranted = Math.max(0, limits.maxTokens - at.spent.tokens);
  switch (cause?.kind) {
    case "budget":
      if (cause.limit === "calls") limits.maxModelCalls = at.spent.calls + first.maxModelCalls;
      if (cause.limit === "cost") limits.maxCostUsd = at.spent.costUsd + first.maxCostUsd;
      if (cause.limit === "tokens") tokensGranted = first.maxTokens;
      break;
    case "review":
      limits.reviewRounds += Math.max(1, base.reviewRounds);
      break;
    case "tests":
      limits.testRounds += Math.max(1, base.testRounds);
      break;
    case "security":
      again = { kind: "security_review" };
      break;
    default:
      break;
  }
  limits.maxTokens = at.spent.tokens + Math.min(tokensGranted, tokensLeft ?? Infinity);
  return { limits, ...(again === undefined ? {} : { again }), ...(cause === undefined ? {} : { cause }) };
}

/** The plan's answer as the log recorded it. */
export interface RecordedDecision {
  approved: boolean;
  by: string;
  note?: string;
  via?: string;
}

/** A trial of a change as the log recorded it, and whether the change went back to its developer for it. */
export type RecordedTrial = CommandResult & Pick<Extract<EventBody, { type: "trial.ran" }>, "before" | "asBefore" | "leftOut" | "unfinished" | "onlyOwn" | "start" | "oldStart" | "still" | "lost" | "startNeeded" | "unrun" | "oldCode" | "stood"> & { sentBack?: true };

type RecordedStart = Pick<Extract<EventBody, { type: "command.ran" }>, "start" | "oldStart" | "still" | "lost" | "startNeeded" | "unrun" | "oldCode">;

/** A run of the project's tests on what had landed, as the log recorded it. */
export type RecordedTestRun = CommandResult & Pick<Extract<EventBody, { type: "command.ran" }>, "start" | "oldStart" | "still" | "lost" | "startNeeded" | "unrun" | "oldCode" | "sinceTheRun">;

/** A try of a changed test file on the project as it was, as the log recorded it. */
export type RecordedUpdateTrial = CommandResult & Pick<Extract<EventBody, { type: "update.tried" }>, "along">;

/** How a command ended, as an event that ran one recorded it. */
const resultOf = (event: Extract<EventBody, { type: "trial.ran" | "update.tried" | "command.ran" }>): CommandResult => ({
  exitCode: event.exitCode,
  timedOut: event.timedOut,
  durationMs: event.durationMs,
  outputTail: event.outputTail,
  ...(event.tests === undefined ? {} : { tests: event.tests }),
  sandbox: event.sandbox ?? "none",
  ...(event.stoppedFor === undefined ? {} : { stoppedFor: event.stoppedFor }),
});

/** What it says of tests that are started another way than before the run, and of those that came with the work. */
const startedOf = ({ start, oldStart, still, lost, startNeeded, unrun, oldCode }: RecordedStart): RecordedStart => ({
  ...(start === undefined ? {} : { start }),
  ...(oldStart === undefined ? {} : { oldStart }),
  ...(still === undefined ? {} : { still }),
  ...(lost === undefined ? {} : { lost }),
  ...(startNeeded === undefined ? {} : { startNeeded }),
  ...(unrun === undefined ? {} : { unrun }),
  ...(oldCode === undefined ? {} : { oldCode }),
});

const keyOf = (kind: string, subject: string | undefined): string => `${kind}\u0000${subject ?? ""}`;

/**
 * How an event the pipeline writes outside of an agent's turn is told apart from the others, or undefined for
 * an event that is never one the log could already hold. Only what decides the run is compared, never wording,
 * so a log written by an older version of the app still matches.
 */
function identity(body: EventBody): string | undefined {
  switch (body.type) {
    case "stage.started":
    case "stage.completed":
    case "stage.skipped":
      return `${body.type}|${body.stage}`;
    case "task.assigned":
    case "task.completed":
      return `${body.type}|${body.taskId}|${body.agent}`;
    case "gate.evaluated":
      return `${body.type}|${body.gate}|${body.subject ?? ""}|${body.passed}`;
    case "rework.requested":
      return `${body.type}|${body.taskId}|${body.source}|${body.round}`;
    case "draft.kept":
      return `${body.type}|${body.taskId}|${body.draft}`;
    case "files.written":
      return `${body.type}|${body.agent}|${body.paths.join("\n")}|${(body.removed ?? []).join("\n")}`;
    case "trial.ran":
      return `${body.type}|${body.taskId}|${body.round}`;
    case "update.tried":
      return `${body.type}|${body.file}|${body.round}`;
    case "command.ran":
      return `${body.type}|${body.command}`;
    case "approval.requested":
      return `${body.type}|${body.gate}`;
    case "project.read":
      // Once a run. A run that is continued works under what was read when it began.
      return body.type;
    case "project.built":
      // Once a run. What was built is still in the run's folder when it is continued.
      return body.type;
    case "roles.instructed":
      // Once a run, at its start. What the roles were told is what they are told for as long as the run goes on.
      return body.type;
    case "team.sized":
    case "plan.made":
      // Once a run. A run that is continued keeps the size it was given, and makes the same plan from the same design.
      return body.type;
    case "handed.over":
      // Once a run. A job that went to the team is the team's for as long as the run goes on.
      return body.type;
    case "code.mapped":
      // Once a run: what the map held when the team began. The map itself follows the files as they change.
      return body.type;
    case "wiki.consulted":
      // Once a run. A run that is continued looks again, since the wiki may have grown, and does not say so twice.
      return body.type;
    case "approval.resolved":
      return `${body.type}|${body.gate}|${body.approved}`;
    default:
      return undefined;
  }
}

/** A run's log, read for going over it again. */
export class Replay {
  readonly at: Standing;
  /** The number the log's last event carries. */
  readonly lastSeq: number;
  /** The developer each task went to, in the order the tasks were given out. */
  readonly assigned = new Map<string, string>();
  /** Agents a person had paused and not let go. */
  readonly paused = new Set<string>();
  /** Agents a person had moved to another model, and the model. */
  readonly boosts = new Map<string, string>();
  /** Notes a person sent, oldest first. One with no agent was for the whole team. */
  readonly notes: { agent?: string; text: string }[] = [];
  /** Every path the run has written, or was about to. */
  readonly touched = new Set<string>();
  /** The size the team was given for this job, when the log says. */
  sized: "one" | "small" | "whole" | undefined;
  /** Whether one agent had the job first when the run began. */
  first = false;
  /** Whether a review holds a change up only for what it shows, as this run began. */
  shown = false;
  /** Whether it held the tests the project had to the way they were started. */
  startHeld = false;
  /** Whether each review of a piece of work let it through, in the order they were taken. */
  private readonly reviews = new Map<string, boolean[]>();
  /** Whether that agent's turn ended with the job going to the team. */
  handedOver = false;
  /** Why the harness went back to an earlier draft of a task, each time it did, oldest first, and after how many of its author's answers. */
  private readonly kept = new Map<string, { why: string; after: number }[]>();
  /** What the person running the team told each role, as the run was given it when it began. */
  instructed: Partial<Record<RoleId, string>> = {};
  /** True when the design was finished: a job is sized before that, so one the log does not size went to the whole team. */
  designed = false;
  /** Whether the project's tests passed before the run had changed anything, where the log tells. */
  stood: boolean | undefined;
  /** How many of them ran then, where the log tells. */
  had: TestCount | undefined;

  private readonly artifacts = new Map<string, unknown[]>();
  /** How many of them have been handed out again. */
  private readonly handed = new Map<string, number>();
  /** What the author of each kind of artifact was told of its replies, in the turns that came to an end. */
  private readonly tellings = new Map<string, string[]>();
  private readonly decisions: RecordedDecision[] = [];
  private readonly commands: RecordedTestRun[] = [];
  /** The trials the log holds for each task, oldest first: how each ended, and how the tests stood before it. */
  private readonly trials = new Map<string, RecordedTrial[]>();
  /** The same for each of the project's own test files that was changed: how it ended on the project as it was. */
  private readonly updates = new Map<string, RecordedUpdateTrial[]>();
  private readonly unmatched = new Map<string, number>();

  constructor(events: readonly RunEvent[]) {
    this.at = standing(events);
    this.lastSeq = events.reduce((last, event) => Math.max(last, event.seq), 0);
    // A trial says how the tests stood before it. Until something has landed, that is how the project had them.
    let landed = false;
    // A turn that was cut off begins anew, and what was asked in it is asked again.
    const inTurn = new Map<string, string[]>();
    for (const event of events) {
      const id = identity(event);
      if (id !== undefined) this.unmatched.set(id, (this.unmatched.get(id) ?? 0) + 1);
      switch (event.type) {
        case "artifact.accepted": {
          const key = keyOf(event.kind, event.subject);
          this.artifacts.set(key, [...(this.artifacts.get(key) ?? []), event.artifact]);
          this.tellings.set(key, [...(this.tellings.get(key) ?? []), ...(inTurn.get(key) ?? [])]);
          inTurn.delete(key);
          if (event.kind === "change_set" || event.kind === "test_suite" || event.kind === "test_update") this.touch(event.artifact);
          break;
        }
        case "artifact.rejected":
          inTurn.set(keyOf(event.kind, event.subject), [...(inTurn.get(keyOf(event.kind, event.subject)) ?? []), ...event.errors]);
          break;
        case "files.written":
          for (const path of [...event.paths, ...(event.removed ?? [])]) this.touched.add(path);
          landed = true;
          break;
        case "trial.ran":
          if (!landed) this.stood ??= event.before === "passed";
          this.had ??= event.stood;
          this.trials.set(event.taskId, [
            ...(this.trials.get(event.taskId) ?? []),
            {
              ...resultOf(event),
              before: event.before,
              ...(event.asBefore === undefined ? {} : { asBefore: event.asBefore }),
              ...(event.leftOut === undefined ? {} : { leftOut: event.leftOut }),
              ...(event.unfinished === undefined ? {} : { unfinished: event.unfinished }),
              ...(event.onlyOwn === undefined ? {} : { onlyOwn: event.onlyOwn }),
              ...startedOf(event),
              ...(event.stood === undefined ? {} : { stood: event.stood }),
            },
          ]);
          break;
        case "gate.evaluated":
          if (event.gate === "review") this.reviews.set(event.subject ?? "", [...(this.reviews.get(event.subject ?? "") ?? []), event.passed]);
          break;
        case "rework.requested": {
          const trial = event.source === "trial" ? this.trials.get(event.taskId)?.at(-1) : undefined;
          if (trial !== undefined) trial.sentBack = true;
          break;
        }
        case "update.tried":
          // A changed test is tried only where the project's tests passed to begin with. How many there were the log does not say here, and a run that counts them has to know.
          if (!this.startHeld) this.stood ??= true;
          this.updates.set(event.file, [...(this.updates.get(event.file) ?? []), { ...resultOf(event), ...(event.along === undefined ? {} : { along: event.along }) }]);
          break;
        case "task.assigned":
          this.assigned.set(event.taskId, event.agent);
          break;
        case "run.started":
          this.first = event.first === true;
          this.shown = event.shown === true;
          this.startHeld = event.startHeld === true;
          break;
        case "team.sized":
          this.sized = event.size;
          break;
        case "handed.over":
          this.handedOver = true;
          break;
        case "draft.kept": {
          // Its author's turn is over with that, whatever had come of it.
          const key = keyOf("change_set", event.taskId);
          this.tellings.set(key, [...(this.tellings.get(key) ?? []), ...(inTurn.get(key) ?? [])]);
          inTurn.delete(key);
          this.kept.set(event.taskId, [...(this.kept.get(event.taskId) ?? []), { why: event.why, after: this.artifacts.get(key)?.length ?? 0 }]);
          break;
        }
        case "roles.instructed":
          this.instructed = event.roles;
          break;
        case "stage.completed":
          if (event.stage === "architecture") this.designed = true;
          break;
        case "approval.resolved":
          this.decisions.push({ approved: event.approved, by: event.by, ...(event.note === undefined ? {} : { note: event.note }), ...(event.via === undefined ? {} : { via: event.via }) });
          break;
        case "command.ran":
          this.commands.push({ ...resultOf(event), ...startedOf(event), ...(event.sinceTheRun === undefined ? {} : { sinceTheRun: event.sinceTheRun }) });
          break;
        case "operator.paused":
          this.paused.add(event.agent);
          break;
        case "operator.resumed":
          this.paused.delete(event.agent);
          break;
        case "operator.boosted":
          this.boosts.set(event.agent, event.model);
          break;
        case "operator.unboosted":
          this.boosts.delete(event.agent);
          break;
        case "operator.message":
          this.notes.push({ agent: event.agent, text: event.text });
          break;
        case "run.resumed":
          inTurn.clear();
          if (event.note !== undefined) this.notes.push({ text: event.note });
          if (event.again !== undefined) this.setAside(event.again.kind, event.again.subject);
          break;
        default:
          break;
      }
    }
  }

  /** What the author of an artifact was told of its replies, in all its turns that came to an end. */
  told(kind: string, subject: string): readonly string[] {
    return this.tellings.get(keyOf(kind, subject)) ?? [];
  }

  /** The paths an accepted change or test suite names, so that one cut off while landing is still put back. */
  private touch(artifact: unknown): void {
    if (typeof artifact !== "object" || artifact === null) return;
    const { files, edits, deletes } = artifact as { files?: unknown; edits?: unknown; deletes?: unknown };
    for (const list of [files, edits]) {
      if (!Array.isArray(list)) continue;
      for (const entry of list) {
        const path = (entry as { path?: unknown } | null)?.path;
        if (typeof path === "string") this.touched.add(path);
      }
    }
    // A file a change removed is put back too, and removed again when the change lands again.
    if (Array.isArray(deletes)) for (const path of deletes) if (typeof path === "string") this.touched.add(path);
  }

  /** Why the log goes on with an earlier draft of a task now, where it does: with nothing more from its author, whatever comes from it later. */
  wentBack(taskId: string): string | undefined {
    const next = this.kept.get(taskId)?.[0];
    return next?.after === (this.handed.get(keyOf("change_set", taskId)) ?? 0) ? next.why : undefined;
  }

  /** Drop the newest answer of a kind, so that it is asked for again. */
  setAside(kind: ArtifactKind, subject?: string): void {
    this.artifacts.get(keyOf(kind, subject))?.pop();
  }

  /** The next answer the log holds for this kind of work, or undefined when the log has run out of them. */
  artifact(kind: ArtifactKind, subject: string | undefined): unknown {
    const key = keyOf(kind, subject);
    if ((this.artifacts.get(key) ?? []).length > 0) this.handed.set(key, (this.handed.get(key) ?? 0) + 1);
    return this.artifacts.get(key)?.shift();
  }

  /** Whether the log holds another answer for this kind of work. It is left where it is. */
  answered(kind: ArtifactKind, subject?: string): boolean {
    return (this.artifacts.get(keyOf(kind, subject)) ?? []).length > 0;
  }

  /** The next answer the log holds to the plan. */
  decision(): RecordedDecision | undefined {
    return this.decisions.shift();
  }

  /** The next test run the log holds. */
  command(): RecordedTestRun | undefined {
    return this.commands.shift();
  }

  /** The next trial the log holds for a task: a trial that was made is not made again. */
  trial(taskId: string): RecordedTrial | undefined {
    return this.trials.get(taskId)?.shift();
  }

  /** Whether the log says that the next review of a piece of work let it through. */
  reviewed(subject: string): boolean | undefined {
    return this.reviews.get(subject)?.shift();
  }

  /** The next try the log holds of a changed test file on the project as it was. */
  updateTrial(file: string): RecordedUpdateTrial | undefined {
    return this.updates.get(file)?.shift();
  }

  /** Whether the log goes on to hold this event. It is not counted as matched by asking. */
  ahead(body: EventBody): boolean {
    const id = identity(body);
    return id !== undefined && (this.unmatched.get(id) ?? 0) > 0;
  }

  /** True when the log already holds this event. It is then counted as matched, and must not be written again. */
  holds(body: EventBody): boolean {
    const id = identity(body);
    if (id === undefined) return false;
    const left = this.unmatched.get(id) ?? 0;
    if (left === 0) return false;
    if (body.type === "draft.kept") this.kept.get(body.taskId)?.shift();
    this.unmatched.set(id, left - 1);
    return true;
  }
}

/**
 * How many replies a scripted model had given for finished work, by kind and subject. A turn that was cut off
 * starts over when the run is continued, so the replies it had used are not counted: the script starts that
 * turn over with it.
 */
export function repliesUsed(events: readonly RunEvent[]): Map<string, { kind: ArtifactKind; subject?: string; replies: number }> {
  const called = new Map<string, number>();
  const used = new Map<string, { kind: ArtifactKind; subject?: string; replies: number }>();
  for (const event of events) {
    if (event.type === "agent.called") {
      const key = keyOf(event.kind, event.subject);
      called.set(key, (called.get(key) ?? 0) + 1);
    } else if (event.type === "artifact.accepted") {
      const key = keyOf(event.kind, event.subject);
      used.set(key, { kind: event.kind, ...(event.subject === undefined ? {} : { subject: event.subject }), replies: called.get(key) ?? 0 });
    } else if (event.type === "draft.kept") {
      // Its author came to nothing more, and is not asked for that again.
      const key = keyOf("change_set", event.taskId);
      used.set(key, { kind: "change_set", subject: event.taskId, replies: called.get(key) ?? 0 });
    }
  }
  return used;
}
