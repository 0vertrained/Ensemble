/**
 * Read models. A run's current state is never stored; it is computed by
 * folding the event log. The CLI uses this today and the web UI will use the
 * same function over a live event stream.
 */
import type { ReviewFinding } from "./artifacts.js";
import { PROJECT_TESTS } from "./calls.js";
import type { RunEvent, RunStatus, StageName, StartedBefore, StillRun } from "./events.js";
import { ONE_AGENT_TASK } from "./one-agent.js";
import type { RoleId } from "./roles.js";
import { isWorse } from "./test-count.js";

export interface RunView {
  runId: string;
  title: string;
  /** The standing order that started the run. Absent when a person did. */
  by?: string;
  status: RunStatus | "running" | "awaiting_approval";
  reason?: string;
  stages: { stage: StageName; status: "running" | "completed" | "skipped" }[];
  /** "handed_over" is the job of one agent that went to the team, whose tasks are beside it. */
  tasks: Record<string, { agent: string; status: "in_progress" | "done" | "handed_over"; reworkRounds: number }>;
  modelCalls: number;
  tokens: number;
  costUsd: number;
  costByRole: Partial<Record<RoleId, number>>;
  tokensByRole: Partial<Record<RoleId, number>>;
  rejectedArtifacts: number;
  /** Times an agent read, listed or searched the repository. */
  lookups: number;
  /**
   * `startedAsBefore` is how the tests the project had ended once they were started as before the run, where the work
   * starts them another way, and "needed" where they failed and that hides nothing. `still` is how many of them are run, where that is fewer, or where one that fails does not count.
   */
  testRuns: { passed: boolean; durationMs: number; startedAsBefore?: "passed" | "failed" | "needed"; still?: StillRun }[];
  filesWritten: string[];
  /** Files the run took away and did not write again. */
  filesRemoved: string[];
  /** Times the harness tried a change at a desk before review, and how many of those the change failed. */
  trials: { made: number; failed: number };
  /** The commits the harness made for the run, oldest first, and the branch they are on. */
  commits: { sha: string; message: string; taskId?: string }[];
  branch?: string;
  /** The branch the owner had the run's work put on in the folder its project was copied from, and the commit it starts at. */
  home?: { branch: string; base: string; commits: number };
  /** The pull request the run's work is on: one it opened, or, with `updated`, one it pushed a follow-up to. */
  pullRequest?: { repo: string; number: number; url: string; draft: boolean; updated?: true };
  /** Times the run was picked up again after it had stopped. */
  resumed: number;
  /** Tools an agent has asked for that wait on the owner's yes or no, oldest first. */
  asks: ToolAsk[];
  /** How many things the request asks for that the team said it has no way to do. They are in the requirements, with the reasons. */
  cannotDo: number;
}

/** A use of a tool that waits for the owner: who wants it, which tool, and exactly what would be sent. */
export interface ToolAsk {
  id: string;
  role: RoleId;
  agent: string;
  server: string;
  tool: string;
  arguments: string;
  at: string;
}

/** Whether a run of the project's tests passed: as the work has them started, as they were started too where that is another way and might hide something, and with none that is not run any more. */
const passed = ({ exitCode, timedOut, oldStart, lost, startNeeded }: { exitCode: number | null; timedOut: boolean; oldStart?: StartedBefore; lost?: true; startNeeded?: true }): boolean =>
  exitCode === 0 && !timedOut && lost !== true && (oldStart === undefined || startNeeded === true || passed(oldStart));

export function projectRun(events: readonly RunEvent[]): RunView {
  const view: RunView = {
    runId: events[0]?.runId ?? "",
    title: "",
    status: "running",
    stages: [],
    tasks: {},
    modelCalls: 0,
    tokens: 0,
    costUsd: 0,
    costByRole: {},
    tokensByRole: {},
    rejectedArtifacts: 0,
    lookups: 0,
    testRuns: [],
    filesWritten: [],
    filesRemoved: [],
    trials: { made: 0, failed: 0 },
    commits: [],
    resumed: 0,
    asks: [],
    cannotDo: 0,
  };
  const files = new Set<string>();
  const gone = new Set<string>();
  let waiting = false;

  for (const event of events) {
    switch (event.type) {
      case "run.started":
        view.title = event.request.title;
        if (typeof event.by === "string" && event.by !== "") view.by = event.by;
        break;
      case "stage.started":
        view.stages.push({ stage: event.stage, status: "running" });
        break;
      case "stage.completed": {
        const stage = view.stages.find((s) => s.stage === event.stage);
        if (stage) stage.status = "completed";
        break;
      }
      case "stage.skipped":
        view.stages.push({ stage: event.stage, status: "skipped" });
        break;
      case "model.responded":
        view.modelCalls += 1;
        view.tokens += event.inputTokens + event.outputTokens;
        view.tokensByRole[event.role] =
          (view.tokensByRole[event.role] ?? 0) + event.inputTokens + event.outputTokens;
        view.costUsd += event.costUsd;
        view.costByRole[event.role] = (view.costByRole[event.role] ?? 0) + event.costUsd;
        break;
      case "artifact.rejected":
        view.rejectedArtifacts += 1;
        break;
      case "tool.used":
        view.lookups += 1;
        break;
      case "tool.asked":
        view.asks.push({ id: event.ask, role: event.role, agent: event.agent, server: event.server, tool: event.tool, arguments: event.arguments, at: event.at });
        break;
      case "tool.answered":
        view.asks = view.asks.filter((ask) => ask.id !== event.ask);
        break;
      case "task.assigned":
        view.tasks[event.taskId] = { agent: event.agent, status: "in_progress", reworkRounds: 0 };
        break;
      case "task.completed": {
        const task = view.tasks[event.taskId];
        if (task) task.status = "done";
        break;
      }
      case "handed.over": {
        const task = view.tasks[ONE_AGENT_TASK];
        if (task) task.status = "handed_over";
        break;
      }
      case "rework.requested": {
        const task = view.tasks[event.taskId];
        if (task) task.reworkRounds += 1;
        break;
      }
      case "files.written":
        for (const p of event.paths) {
          files.add(p);
          gone.delete(p);
        }
        for (const p of event.removed ?? []) {
          gone.add(p);
          files.delete(p);
        }
        break;
      case "trial.ran":
        view.trials.made += 1;
        if (!passed(event)) view.trials.failed += 1;
        break;
      case "commit.made":
        view.commits.push({ sha: event.sha, message: event.message, ...(event.taskId === undefined ? {} : { taskId: event.taskId }) });
        view.branch = event.branch;
        break;
      case "branch.added":
        view.home = { branch: event.branch, base: event.base, commits: event.commits };
        break;
      case "pull_request.opened":
        view.pullRequest = { repo: event.repo, number: event.number, url: event.url, draft: event.draft };
        break;
      case "pull_request.updated":
        // A follow-up's work went onto a draft that was open already.
        view.pullRequest = { repo: event.repo, number: event.number, url: event.url, draft: event.draft, updated: true };
        break;
      case "command.ran":
        view.testRuns.push({ passed: passed(event), durationMs: event.durationMs, ...(event.oldStart === undefined ? {} : { startedAsBefore: passed(event.oldStart) ? "passed" : event.startNeeded === true ? "needed" : "failed" }), ...(event.still === undefined || !isWorse(event.still) ? {} : { still: event.still }) });
        break;
      case "artifact.accepted":
        // Read from the requirements themselves, so that it is known whether or not the run stops at a plan gate.
        if (event.kind === "prd") {
          const said = (event.artifact as { cannotDo?: unknown } | null)?.cannotDo;
          view.cannotDo = Array.isArray(said) ? said.length : 0;
        }
        break;
      case "approval.requested":
        waiting = true;
        view.status = "awaiting_approval";
        break;
      case "approval.resolved":
        waiting = false;
        view.status = "running";
        break;
      case "run.finished":
        view.status = event.status;
        if (event.reason !== undefined) view.reason = event.reason;
        // Whoever was waiting for an answer has gone. If the work is taken up again, it asks again.
        view.asks = [];
        break;
      case "run.resumed":
        view.asks = [];
        // Going again, and still waiting on the plan if that is where it had stopped.
        view.status = waiting ? "awaiting_approval" : "running";
        delete view.reason;
        view.resumed += 1;
        break;
      default:
        break;
    }
  }
  view.filesWritten = [...files].sort();
  view.filesRemoved = [...gone].sort();
  return view;
}

/**
 * What a reviewer made more of than a minor point in work that it let through: remarks, for the owner to judge. Only
 * the last review of a piece of work counts, and none of work that was sent back or went to the team. There are none
 * in a run that began when anything a reviewer made much of held the work up.
 */
export function remarksIn(events: readonly RunEvent[]): ReviewFinding[] {
  if (!events.some((event) => event.type === "run.started" && event.shown === true)) return [];
  const said = new Map<string | undefined, ReviewFinding[]>();
  const left = new Map<string | undefined, ReviewFinding[]>();
  for (const event of events) {
    if (event.type === "artifact.accepted" && event.kind === "review") {
      // A model wrote these, and a log can hold anything: only what has the shape is kept.
      const findings: unknown = (event.artifact as { findings?: unknown } | null)?.findings;
      said.set(event.subject, Array.isArray(findings) ? (findings as ReviewFinding[]).filter((one) => typeof one?.comment === "string" && one.severity !== "minor") : []);
    } else if (event.type === "gate.evaluated" && event.gate === "review") {
      // QA's change to the project's own tests is held to all of it, and leaves nothing.
      left.set(event.subject, event.passed && event.subject !== PROJECT_TESTS ? (said.get(event.subject) ?? []) : []);
    }
  }
  return [...left.values()].flat();
}
