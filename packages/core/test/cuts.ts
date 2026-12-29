/**
 * What it takes to cut a run off at any point and continue it: a log that stops taking events, a workspace that
 * stops taking writes, and a comparison of what came of it with the run that was never cut.
 */
import { expect } from "vitest";
import {
  ScriptedProvider,
  runTeam,
  snapshotWorkspace,
  type CommandResult,
  type EventStore,
  type RunEvent,
  type RunOptions,
  type RunResult,
  type ScriptedReply,
  type TeamConfigInput,
  type Workspace,
} from "../src/index.js";
import { approveAll } from "./helpers.js";

const ofType = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T) =>
  events.filter((e): e is Extract<RunEvent, { type: T }> => e.type === type);

/** A log that takes no more than `limit` events, and says when it has them: the moment the process dies. */
export class CutStore implements EventStore {
  constructor(
    private readonly log: RunEvent[],
    private readonly limit = Infinity,
    private readonly full: () => void = () => {},
  ) {}
  append(event: RunEvent): void {
    if (this.log.length >= this.limit) return;
    this.log.push(event);
    if (this.log.length === this.limit) this.full();
  }
  read(): RunEvent[] {
    return [...this.log];
  }
}

export type Tests = (workspace: Workspace) => Promise<Pick<CommandResult, "exitCode" | "outputTail" | "tests">>;

/**
 * A workspace that does nothing more once `dead` says so, the way a process that was killed writes nothing
 * more. With `tests`, the test command is answered from the files instead of being run, which keeps a test that
 * cuts a run at every event from starting a few hundred processes. A copy of it, which is what a desk works on,
 * dies with it and answers the same way.
 */
export function mortal(real: Workspace, dead: () => boolean, tests?: Tests): Workspace {
  return new Proxy(real, {
    get(target, property) {
      if (property === "write" || property === "remove") {
        return async (...args: unknown[]) => (dead() ? undefined : (target[property] as (...a: unknown[]) => Promise<void>)(...args));
      }
      if (property === "run" && tests !== undefined) {
        return async (): Promise<CommandResult> => ({ timedOut: false, durationMs: 1, sandbox: "none", ...(await tests(target)) });
      }
      if (property === "copyTo") {
        return async (...args: Parameters<Workspace["copyTo"]>) => mortal(await target.copyTo(...args), dead, tests);
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

export interface Scenario {
  request: { title: string; body: string };
  config: TeamConfigInput;
  script: () => Record<string, ScriptedReply[]>;
  workspace: () => Promise<Workspace>;
  /** Left out, they are run. */
  tests?: Tests;
}

export interface Life {
  result: RunResult;
  provider: ScriptedProvider;
}

/** Run a scenario until its log holds `killAt` events, then stop it dead. Without `killAt` it runs to its end. */
export async function live(
  scenario: Scenario,
  at: { workspace: Workspace; log: RunEvent[]; before: ReadonlyMap<string, string>; killAt?: number; resume?: boolean; script?: Record<string, ScriptedReply[]> },
  options: Partial<RunOptions> = {},
): Promise<Life> {
  let dead = false;
  const abort = new AbortController();
  const store = new CutStore(at.log, at.killAt ?? Infinity, () => {
    dead = true;
    abort.abort();
  });
  const provider = new ScriptedProvider({ ...scenario.script(), ...at.script });
  if (at.resume === true) provider.resumeAfter(at.log);
  const result = await runTeam({
    request: scenario.request,
    workspace: mortal(at.workspace, () => dead, scenario.tests),
    provider,
    config: scenario.config,
    approve: approveAll,
    store,
    signal: abort.signal,
    ...(at.resume === true ? { resume: { events: [...at.log], before: at.before, by: "you" as const } } : {}),
    ...options,
  });
  return { result, provider };
}

/** What is said of tests that are started another way than before the run, of how many of them are run, and of those that came with the work. */
const anew = ({ start, oldStart, still, lost, startNeeded, sinceTheRun, unrun, oldCode }: Pick<Extract<RunEvent, { type: "command.ran" }>, "start" | "oldStart" | "still" | "lost" | "startNeeded" | "sinceTheRun" | "unrun" | "oldCode">): string =>
  `${start === undefined ? "" : ` started anew: ${start.map((one) => `${one.path} ${one.said}`).join("; ")} -> ${oldStart?.exitCode ?? "not tried"}${startNeeded === true ? ", and needed" : ""}`}` +
  `${still === undefined ? "" : ` ${still.runs} of ${still.had} run, ${still.unfelt ?? "and felt"}${lost === true ? ", which is held against it" : ""}`}${sinceTheRun === undefined ? "" : ` and since the run ${sinceTheRun.exitCode}`}` +
  `${unrun === undefined ? "" : ` for nothing: ${unrun.files.join(",")}${unrun.passes === true ? ", which pass without it" : ""}`}${oldCode === undefined ? "" : ` and without it ${oldCode.exitCode}: ${oldCode.files.join(",")}`}`;

/** What the pipeline itself wrote, with developers made alike: which of two free developers takes a task is luck. */
export const steps = (events: readonly RunEvent[]): string[] =>
  events
    .flatMap((e) => {
      switch (e.type) {
        case "stage.started":
        case "stage.completed":
        case "stage.skipped":
          return [`${e.type} ${e.stage}`];
        case "task.assigned":
        case "task.completed":
          return [`${e.type} ${e.taskId}`];
        case "gate.evaluated":
          return [`${e.type} ${e.gate} ${e.subject ?? ""} ${e.passed}`];
        case "rework.requested":
          return [`${e.type} ${e.taskId} ${e.source} ${e.round}`];
        case "files.written":
          return [`${e.type} ${e.paths.join(",")}`];
        case "command.ran":
          return [`${e.type} ${e.exitCode}${anew(e)}`];
        case "approval.requested":
        case "approval.resolved":
          return [e.type];
        case "code.mapped":
          // Once a run, wherever it was cut: what the map held when the team began.
          return [`${e.type} ${e.files} ${e.symbols}`];
        case "team.sized":
          return [`${e.type} ${e.size} ${e.by}`];
        case "handed.over":
          return [`${e.type} ${e.by} ${e.why}`];
        case "draft.kept":
          return [`${e.type} ${e.taskId} ${e.draft} ${e.why}`];
        case "plan.made":
          return [`${e.type} ${e.plan.tasks.map((task) => task.id).join(",")}`];
        case "trial.ran":
          return [`${e.type} ${e.taskId} ${e.round} ${e.exitCode} ${e.before} ${(e.asBefore ?? []).join(",")} ${(e.leftOut ?? []).join(",")} ${(e.unfinished ?? []).join(",")} ${(e.onlyOwn ?? []).join(",")}${anew(e)}`];
        case "update.tried":
          return [`${e.type} ${e.file} ${e.round} ${e.exitCode}`];
        default:
          return [];
      }
    })
    .sort();

export const answers = (events: readonly RunEvent[]): string[] =>
  ofType(events, "artifact.accepted")
    .map((e) => `${e.kind} ${e.subject ?? ""} ${JSON.stringify(e.artifact)}`)
    .sort();

/** How a run ended, with all that its end says for the owner to read. */
const ending = (events: readonly RunEvent[]): object[] => ofType(events, "run.finished").map(({ status, reason, cause, cannotDo, testsChanged, remarks, start, unrun }) => ({ status, reason, cause, cannotDo, testsChanged, remarks, start, unrun }));

/** What is handed in with the work, but for which run it was and what that cost: a call that a cut lost was paid for. */
const handedIn = ({ pullRequest }: RunResult): object | undefined => pullRequest && { ...pullRequest, body: pullRequest.body.replace(/\n## Run\n[^#]*$/, "") };

/** Calls that were made for work the log does not show finished: they are the ones a cut loses. */
export function lostCalls(events: readonly RunEvent[]): number {
  const open = new Map<string, number>();
  for (const e of events) {
    if (e.type === "agent.called") open.set(`${e.kind} ${e.subject ?? ""}`, (open.get(`${e.kind} ${e.subject ?? ""}`) ?? 0) + 1);
    if (e.type === "artifact.accepted") open.set(`${e.kind} ${e.subject ?? ""}`, 0);
    // One agent's turn at a job is over when the job goes to the team, and it is not asked again.
    if (e.type === "handed.over") open.set("change_set T-0", 0);
    // So is its author's where the work goes on as an earlier draft had it.
    if (e.type === "draft.kept") open.set(`change_set ${e.taskId}`, 0);
  }
  return [...open.values()].reduce((sum, n) => sum + n, 0);
}

/**
 * Cut a scenario's run at every event it logs, continue each, and hold every one of them to the run that was
 * never cut: the same files in the end, and nothing done twice. Gives back the log of the run that was not cut.
 */
export async function endsAsItWouldHave(scenario: Scenario): Promise<RunEvent[]> {
  const whole = { workspace: await scenario.workspace(), log: [] as RunEvent[] };
  const before = await snapshotWorkspace(whole.workspace);
  const reference = await live(scenario, { ...whole, before });
  expect(reference.result.reason).toBeUndefined();
  expect(reference.result.status).toBe("succeeded");
  const files = await snapshotWorkspace(whole.workspace);
  const total = whole.log.length;

  for (let cut = 1; cut < total; cut++) {
    const workspace = await scenario.workspace();
    const log: RunEvent[] = [];
    await live(scenario, { workspace, log, before, killAt: cut });
    expect(log, `cut at ${cut}`).toHaveLength(cut);
    const lost = lostCalls(log);

    const { result } = await live(scenario, { workspace, log, before, resume: true });
    const where = `cut at ${cut}, after ${log[cut - 1]?.type}`;
    expect(result.reason, where).toBeUndefined();
    expect(result.status, where).toBe("succeeded");
    expect(await snapshotWorkspace(workspace), where).toEqual(files);
    // One log, in order, with one start, one mark where it was picked up, and one end.
    expect(log.map((e) => e.seq), where).toEqual(log.map((_, i) => i + 1));
    expect(ofType(log, "run.started"), where).toHaveLength(1);
    expect(ofType(log, "run.resumed"), where).toHaveLength(1);
    expect(ofType(log, "run.finished"), where).toHaveLength(1);
    expect(ending(log), where).toEqual(ending(whole.log));
    expect(log.at(-1)?.type, where).toBe("run.finished");
    expect(log[cut]?.type, where).toBe("run.resumed");
    // Nothing the pipeline did is in the log twice, and no finished answer was asked for again.
    expect(steps(log), where).toEqual(steps(whole.log));
    expect(answers(log), where).toEqual(answers(whole.log));
    expect(ofType(log, "agent.called").length, where).toBe(ofType(whole.log, "agent.called").length + lost);
    expect(result.modelCalls, where).toBe(ofType(log, "agent.called").length);
    expect(handedIn(result), where).toEqual(handedIn(reference.result));
  }
  return whole.log;
}
