/**
 * Turns a run's event log into the case file the page shows.
 *
 * This is a pure function of the events up to some point, which is what
 * makes replay work: the page at any moment of a run is this function
 * applied to the events before that moment.
 */
import type { AlteredStart, EndCause, OnOldCode, RoleId, RunEvent, StartedBefore, StartedNow, StillRun, Unrun } from "@ensemble/core";
import { isWorse, stillInShort, unrunSaid } from "@ensemble/core/test-count";

export type Ink = "po" | "ar" | "de" | "tl" | "d1" | "d2" | "rv" | "qa" | "se" | "re";
export type StageKey = "requirements" | "architecture" | "design" | "planning" | "implementation" | "verification" | "security" | "release";
export type StageState = "pending" | "running" | "done" | "skipped";

export interface Finding {
  severity: "blocker" | "major" | "minor";
  file?: string;
  comment: string;
  /** An input or an action that shows it, where a reviewer gave one. */
  shows?: string;
  /** What it goes against, where its reviewer was asked. "neither" is nothing that the work's owner asked for. */
  against?: string;
}

/** Tests that are started another way than before the run. */
export interface StartedAnew {
  /** What was altered for that, file by file. */
  altered: readonly AlteredStart[];
  /** How those the project had ended once they were started as before, where that was tried. They failed and `needed` says that this hides nothing: all of them are run the new way, and one that fails counts. */
  before?: { passed: boolean; needed?: true; timedOut: boolean; output: string };
  /** How many of them are run now, where that is not all, or where one that fails does not count. */
  still?: StillRun;
  /** Set where that is held against the work, since no reviewer had let it through. */
  lost?: true;
}

/** What the log has of how the project's tests were started, for a run of them. */
interface Started {
  start?: AlteredStart[];
  oldStart?: StartedBefore;
  still?: StillRun;
  lost?: true;
  startNeeded?: true;
}

/**
 * Whether a run of the project's tests passed: as the work has them started, and where that is another way than before,
 * as they were started too, unless that hides nothing. All that the project had have to be run, and to count, unless a
 * reviewer let less through.
 */
export const testsPassed = ({ exitCode, timedOut, oldStart, lost, startNeeded }: { exitCode: number | null; timedOut: boolean } & Pick<Started, "oldStart" | "lost" | "startNeeded">): boolean =>
  exitCode === 0 && !timedOut && lost !== true && (oldStart === undefined || startNeeded === true || testsPassed(oldStart));

const startedAnew = ({ start: altered = [], oldStart, still, lost, startNeeded }: Started): { start?: StartedAnew } =>
  altered.length === 0 && (still === undefined || !isWorse(still))
    ? {}
    : {
        start: {
          altered,
          ...(oldStart === undefined ? {} : { before: { passed: testsPassed(oldStart), ...(startNeeded === undefined ? {} : { needed: startNeeded }), timedOut: oldStart.timedOut, output: oldStart.outputTail } }),
          ...(still === undefined || !isWorse(still) ? {} : { still }),
          ...(lost === undefined ? {} : { lost }),
        },
      };

/** What the harness found when it tried a draft at a desk, before any reviewer read it. */
export interface DraftTrial {
  seq: number;
  command: string;
  passed: boolean;
  /** How the same tests ended before the change. A draft answers only for tests that passed before it. */
  before: "passed" | "failed";
  timedOut: boolean;
  durationMs: number;
  output: string;
  isolated?: boolean;
  /** Test files QA had brought up to date that this was tried with as they were before the run: what they expect was not all done yet. */
  asBefore?: string[];
  /** Test files that were not run with it, because they cannot pass before another task has done its part. */
  leftOut?: string[];
  /** The draft's own test files, where the tests fail for nothing but them: with them left out, or as the project has them, every test passes. */
  onlyOwn?: string[];
  /** The same, where no other test was there to run without them. A failure is then nobody's yet. */
  unfinished?: string[];
  /** Set where the draft has the project's tests started another way than before the run. */
  start?: StartedAnew;
  /** Tests that the draft brings and that prove nothing: they are never run, or pass without it as well. */
  unrun?: Unrun;
  /** Tests that it brings, where some of them fail without it, as it should be. */
  held?: Pick<OnOldCode, "files">;
}

export interface Draft {
  n: number;
  seq: number;
  summary: string;
  edits: { path: string; find: string; replace: string }[];
  files: { path: string; content: string }[];
  /** Files the draft removes. */
  deletes: string[];
  /** undefined while the reviewer has not answered. */
  verdict?: "approved" | "sent_back";
  /**
   * Who sent the draft back, when it was: the reviewer, or the harness after trying it. "tests" is the harness as
   * well, after a review that found nothing to hold the draft up: the tests fail for its own test files.
   */
  sentBackBy?: "reviewer" | "harness" | "tests";
  /** How many of its reviewer's findings are above minor in a draft that was let through: remarks, for the owner to judge. */
  remarks?: number;
  /** Set once the harness has tried the draft. */
  trial?: DraftTrial;
  findings: Finding[];
  /** Set on one that is an earlier draft once more, which had passed: which of them, and why the harness went back to it. */
  again?: { draft: number; why: string };
}

export interface TaskView {
  id: string;
  title: string;
  description: string;
  files: string[];
  dependsOn: string[];
  criteria: string[];
  agent?: string;
  ink: Ink;
  state: "waiting" | "writing" | "in_trial" | "in_review" | "reworking" | "landed";
  drafts: Draft[];
  /** What a failed test run said about this task, newest last. */
  reopened: string[][];
}

/** Tests that were in the project before the run, and that somebody on the team says the requirements make untrue. */
export interface OutdatedTests {
  file: string;
  tests: string[];
  criterion: string;
  why: string;
}

/** What the harness found when it ran a test file QA had changed on the project as it was before the run. */
export interface UpdateTrial {
  seq: number;
  file: string;
  command: string;
  /** "fails" is what a test that holds the change does there. "unclear" is a run that did not get to an answer. */
  found: "fails" | "passes" | "unclear";
  /** Changed files without a test in them, such as a helper, that were put there with it. */
  along?: string[];
  durationMs: number;
  output: string;
  isolated?: boolean;
}

/** One version of QA's change to tests that were in the project before the run. */
export interface UpdateDraft {
  n: number;
  seq: number;
  edits: { path: string; find: string; replace: string }[];
  /** Test files the version removes. */
  deletes: string[];
  changed: { file: string; test: string; criterion: string; change: string }[];
  /** Tests QA was given and left as they are, with its reason. */
  stands: { file: string; test: string; why: string }[];
  trials: UpdateTrial[];
  /** undefined while the reviewer has not answered. */
  verdict?: "approved" | "sent_back";
  sentBackBy?: "reviewer" | "harness";
  findings: Finding[];
}

/** Tests the project already had being brought up to date: who said they were out of date, and what came of it. */
export interface TestUpdate {
  seq: number;
  /** The architect, in the design, or the tech lead, once the tests had failed. */
  by: "architect" | "tech_lead";
  named: OutdatedTests[];
  /** "left" is QA finding that nothing in the requirements contradicts any of them. Nothing is changed then. */
  state: "writing" | "in_trial" | "in_review" | "reworking" | "landed" | "left";
  drafts: UpdateDraft[];
}

export interface TestRun {
  seq: number;
  command: string;
  passed: boolean;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  output: string;
  /** Whether the command was shut in a sandbox. Unknown for runs recorded before this was kept. */
  isolated?: boolean;
  /** Set where the work has the project's tests started another way than before the run. */
  start?: StartedAnew;
  /** Tests that the work brought and that prove nothing. */
  unrun?: Unrun;
  /** Tests that it brought, where some of them fail without it. */
  held?: Pick<OnOldCode, "files">;
}

export interface SentBack {
  seq: number;
  agent: string;
  ink: Ink;
  kind: string;
  subject?: string;
  errors: string[];
}

export interface Member {
  ink: Ink;
  badge: string;
  name: string;
  /** What they are writing right now, if anything. */
  writing?: string;
}

export interface Prd {
  title: string;
  problem: string;
  goals: string[];
  nonGoals: string[];
  constraints?: string[];
  acceptanceCriteria: { id: string; statement: string }[];
  /** What the request asks for that the team said it has no way to do, each with the reason. Absent from requirements written before there was a place for it. */
  cannotDo?: { asked: string; why: string }[];
}
export interface Architecture {
  approach: string;
  components: { name: string; responsibility: string; files: string[] }[];
  interfaces: { file: string; contract: string }[];
  decisions: { title: string; decision: string; rationale: string }[];
  risks: string[];
  /** Tests this change makes out of date. Absent from designs written before there was a place for it. */
  outdated?: OutdatedTests[];
}
export interface DesignSpec {
  screens: { name: string; purpose: string; states: string[] }[];
  components: string[];
  accessibility: string[];
}

/** A use of a tool that waits for the person: who wants it, which tool on which server, and what would be sent. */
export interface ToolAsk {
  id: string;
  seq: number;
  agent: string;
  ink: Ink;
  server: string;
  tool: string;
  arguments: string;
  at: string;
}

/** Where a command came from: typed by a person, named by the project's own instructions, the usual one for its stack, or the app's own. */
export type CommandFrom = "you" | "rules" | "stack" | "default";

export interface ProjectView {
  /** What the project is built with. Absent when nothing in it said. */
  stack?: string;
  setup?: { command: string; from: CommandFrom };
  test: { command: string; from: CommandFrom };
  /** Where tests live: a folder, names of files, or both. */
  tests: { dir: string; files: string[] };
  /** The project's own instructions for agents, when it has any: how much of the file the team was shown, and how many folders have more. */
  rules?: { path: string; chars: number; cut: boolean; more: number };
  /** Commands those instructions name that were not used, and why. */
  passedOver: { kind: "setup" | "test"; command: string; why: string }[];
  /** The build made once before the team began. `passed` is undefined until it has ended. */
  build?: { command: string; passed?: boolean; exitCode?: number | null; timedOut?: boolean; durationMs?: number; output?: string };
}

export interface RunDocument {
  title: string;
  body: string;
  startedAt?: string;
  /** The standing order that started the run. Absent when a person did. */
  by?: string;
  /** One agent did the work alone, as the baseline a benchmark measures the team against. */
  alone?: true;
  /** Roles left off the team, as a benchmark does to see what each is worth. */
  without?: RoleId[];
  /** Another harness did the run, as a benchmark's measure of the team against it. */
  harness?: "aider";
  status: "running" | "awaiting_approval" | "succeeded" | "failed" | "escalated" | "rejected";
  reason?: string;
  /** Why a run that stopped short ended, where the log says so in a form the page can explain. */
  cause?: EndCause;
  /**
   * What the team was shown of its wiki: these pages, out of `of` pages in all, with how each was found.
   * `meaning` says whether the search could go by meaning as well as by words; older logs do not say.
   */
  wiki?: { pages: { slug: string; title: string; by?: "words" | "meaning" | "both" }[]; of: number; meaning?: boolean };
  /** What was read of the project before the team began, and how its first build went when it had one. */
  project?: ProjectView;
  /** The map of the code the team looks things up in, as it stood when the team began. */
  codeMap?: { files: number; symbols: number; partial: boolean };
  /** What the person running the team told each role for every job, as this run was given it. */
  instructed?: Partial<Record<string, string>>;
  /**
   * One agent has this job, or had it first: its work, kept as a task's is. It is at it, or has done it, or the job
   * went to the team, because the agent said so or the harness did, and why.
   */
  one?: { state: "working" | "done" | "team"; by?: "agent" | "harness"; why?: string; task: TaskView };
  /** Who worked on this job, or works on it: one agent and a reviewer, one developer of a team and a reviewer, or the whole team. */
  team?: { size: "one" | "small" | "whole"; by: "harness" | "you"; why: string };
  /** Who made the plan: the tech lead, or on a small job the harness, from the design. */
  planBy?: "harness";
  /** Each time the run was picked up after it had stopped. */
  resumes: { seq: number; at: string; by: "you" | "restart"; note?: string }[];
  /** Each time a model did not answer and the call went to the next in line: whose call, which models, and what the first one's service said. */
  switches: { seq: number; agent: string; ink: Ink; from: string; to: string; why: string }[];
  limits?: { maxModelCalls: number; maxTokens: number };
  models?: { strong: string; fast: string; roles: Record<string, string | undefined> };
  modelCalls: number;
  tokens: number;
  stages: Record<StageKey, StageState>;
  designSkipped?: string;
  prd?: Prd;
  architecture?: Architecture;
  design?: DesignSpec;
  /** The plan's answer. `via` is where it was given when that was not the app itself, such as "discord". */
  approval: { state: "none" | "waiting" | "signed" | "declined"; by?: string; note?: string; at?: string; via?: string };
  tasks: TaskView[];
  suite?: { files: { path: string; content: string }[]; covers: { criterion: string; test: string }[]; version: number };
  testRuns: TestRun[];
  /** Whether the run tries each change at a desk before review. Unknown for logs written before it could. */
  trials?: boolean;
  /** The commits the harness made for the run's landed work, oldest first. */
  commits: { seq: number; sha: string; message: string; branch: string; taskId?: string }[];
  /** The branch the owner had the run's work put on in the folder its project was copied from, and the commit it starts at. */
  home?: { branch: string; base: string; commits: number };
  /** The pull request the run's work is on: one it opened, or, with `updated`, one it pushed a follow-up to. */
  pullRequest?: { repo: string; number: number; url: string; draft: boolean; updated?: true };
  /** The last time what came back on the draft was read, as the log says it. */
  draftRead?: { at: string; state: "open" | "closed" | "merged"; said: number; changes: number; failing: number; pending: number };
  triage: { seq: number; defects: { owner: string; description: string }[]; outdated: OutdatedTests[] }[];
  /** Each time tests the project already had were brought up to date, oldest first. */
  updates: TestUpdate[];
  /** How many of the project's own test files were not as they had been once the run had ended. Absent when all of them were. */
  testsChanged?: number;
  /** How many things the reviewer made more of than a minor point were left standing in work that finished, for the owner to judge. */
  remarks?: number;
  /** What finished work alters of how the project's tests are started, and how those it had end once they are started as before. */
  start?: StartedNow;
  /** Tests that finished work brings and that prove nothing. */
  unrun?: Unrun;
  security?: { verdict: "pass" | "block"; findings: Finding[] };
  release?: { title: string; summary: string; changes: string[]; risks: string[] };
  sentBack: SentBack[];
  /** `failed` is a command of an agent's own that ran and did not end well. One that was not run is not `ok` either. */
  lookups: { seq: number; agent: string; ink: Ink; tool: string; target: string; ok: boolean; failed?: true }[];
  /** Tools an agent is waiting to use until the person says it may, oldest first. `arguments` is exactly what would be sent. */
  asks: ToolAsk[];
  /** Every answer such a question was given: whose tool it was, and whether it was allowed. */
  answers: { seq: number; agent: string; ink: Ink; server: string; tool: string; allowed: boolean; by: string; via?: string }[];
  members: Member[];
  /** Calls a model has not answered yet. */
  writing: { agent: string; ink: Ink; kind: string; subject?: string }[];
  /** The newest event folded in, for telling new content from old. */
  seq: number;
}

const STAGES: StageKey[] = ["requirements", "architecture", "design", "planning", "implementation", "verification", "security", "release"];

const ROLE_INK: Record<string, Ink> = {
  product_owner: "po",
  architect: "ar",
  designer: "de",
  tech_lead: "tl",
  reviewer: "rv",
  qa: "qa",
  security: "se",
  release: "re",
};
const NAMES: Record<Ink, [badge: string, name: string]> = {
  po: ["PO", "Product owner"],
  ar: ["Ar", "Architect"],
  de: ["De", "Designer"],
  tl: ["TL", "Tech lead"],
  d1: ["D1", "Dev A"],
  d2: ["D2", "Dev B"],
  rv: ["Rv", "Reviewer"],
  qa: ["QA", "QA"],
  se: ["Se", "Security"],
  re: ["Re", "Release"],
};

/** The ink an agent writes in. Developers alternate between two; everyone else has their own. */
export function inkOf(role: string, agent: string): Ink {
  if (role === "developer" || agent.startsWith("developer")) {
    const n = Number(/(\d+)$/.exec(agent)?.[1] ?? "1");
    return n % 2 === 0 ? "d2" : "d1";
  }
  return ROLE_INK[role] ?? ROLE_INK[agent.replace("-", "_")] ?? "re";
}

const KIND_WORDS: Record<string, string> = {
  prd: "the requirements",
  architecture: "the architecture",
  design_spec: "the design",
  task_plan: "the plan",
  change_set: "a change",
  review: "a review",
  test_suite: "the tests",
  test_update: "the change to the project's own tests",
  defect_report: "a verdict on the failing tests",
  security_review: "the security review",
  release_note: "the release note",
};
/** What the log calls QA's change to the tests the project already had, where a task has its id. */
export const PROJECT_TESTS = "tests";
/** What the log calls the job of one agent that has it to itself, where a task has its id. The tasks of a plan are numbered from one. */
export const ONE_TASK = "T-0";
/** A piece of work by the name the log has for it, in words: a task keeps its id. */
export const workWords = (id: string): string => (id === PROJECT_TESTS ? "the change to the project's own tests" : id === ONE_TASK ? "the change" : id);
export const kindWords = (kind: string, subject?: string): string =>
  subject === ONE_TASK && kind === "change_set"
    ? workWords(subject)
    : subject === PROJECT_TESTS || subject === ONE_TASK
      ? `${KIND_WORDS[kind] ?? kind} of ${workWords(subject)}`
      : `${KIND_WORDS[kind] ?? kind}${subject === undefined ? "" : ` for ${subject}`}`;

export function buildDocument(events: readonly RunEvent[]): RunDocument {
  const doc: RunDocument = {
    title: "",
    body: "",
    status: "running",
    modelCalls: 0,
    tokens: 0,
    stages: Object.fromEntries(STAGES.map((s) => [s, "pending"])) as Record<StageKey, StageState>,
    approval: { state: "none" },
    tasks: [],
    testRuns: [],
    triage: [],
    updates: [],
    sentBack: [],
    commits: [],
    lookups: [],
    asks: [],
    answers: [],
    members: [],
    writing: [],
    resumes: [],
    switches: [],
    seq: 0,
  };
  const seen = new Set<Ink>();
  const inFlight = new Map<string, { agent: string; ink: Ink; kind: string; subject?: string }>();
  /** Whether a finding has to show something to hold a draft up, as it does in runs that began since then. */
  let shown = false;
  /** The pieces of work whose last review approved them. */
  const approved = new Set<string | undefined>();
  const task = (id: string | undefined): TaskView | undefined => (id === ONE_TASK ? doc.one?.task : doc.tasks.find((t) => t.id === id));
  /** The change to the project's own tests that is being worked on, or a new one where the last is over. */
  const update = (seq: number): TestUpdate => {
    const last = doc.updates.at(-1);
    if (last !== undefined && last.state !== "landed" && last.state !== "left") return last;
    // The design is read before any test has run, and a verdict only after one has failed: whichever is newest asked for this.
    const verdict = doc.triage.at(-1);
    const next: TestUpdate = { seq, by: verdict === undefined ? "architect" : "tech_lead", named: verdict?.outdated ?? outdatedIn(doc.architecture), state: "writing", drafts: [] };
    doc.updates.push(next);
    return next;
  };

  for (const event of events) {
    doc.seq = event.seq;
    switch (event.type) {
      case "run.started":
        doc.title = event.request.title;
        doc.body = event.request.body;
        doc.startedAt = event.at;
        if (typeof event.by === "string" && event.by !== "") doc.by = event.by;
        if (event.alone === true) doc.alone = true;
        if (event.shown === true) shown = true;
        if (event.first === true) {
          doc.one = {
            state: "working",
            task: { id: ONE_TASK, title: event.request.title, description: event.request.body, files: [], dependsOn: [], criteria: [], ink: "d1", state: "waiting", drafts: [], reopened: [] },
          };
        }
        if (event.without !== undefined && event.without.length > 0) doc.without = [...event.without];
        if (event.harness === "aider") doc.harness = "aider";
        if (event.limits) doc.limits = event.limits;
        if (event.models) doc.models = event.models;
        if (event.trial === true) doc.trials = true;
        break;
      // The turn of one agent is no stage of a team's, and is shown by its work.
      case "stage.started":
        if (event.stage !== "one_agent") doc.stages[event.stage] = "running";
        break;
      case "stage.completed":
        if (event.stage !== "one_agent") doc.stages[event.stage] = "done";
        break;
      case "stage.skipped":
        doc.stages[event.stage as StageKey] = "skipped";
        if (event.stage === "design") doc.designSkipped = event.reason;
        break;
      case "agent.called": {
        const ink = inkOf(event.role, event.agent);
        seen.add(ink);
        inFlight.set(event.agent, { agent: event.agent, ink, kind: event.kind, ...(event.subject === undefined ? {} : { subject: event.subject }) });
        const t = event.kind === "change_set" ? task(event.subject) : undefined;
        if (t && t.state !== "landed") t.state = t.drafts.length > 0 || t.reopened.length > 0 ? "reworking" : "writing";
        if (t && t.state === "landed" && t.reopened.length > 0) t.state = "reworking";
        if (event.kind === "test_update") {
          const one = update(event.seq);
          one.state = one.drafts.length > 0 ? "reworking" : "writing";
        }
        const read = event.kind === "review" && event.subject === PROJECT_TESTS ? doc.updates.at(-1) : undefined;
        if (read !== undefined) read.state = "in_review";
        break;
      }
      case "model.responded":
        doc.modelCalls += 1;
        doc.tokens += event.inputTokens + event.outputTokens;
        inFlight.delete(event.agent);
        break;
      case "model.switched":
        doc.switches.push({ seq: event.seq, agent: event.agent, ink: inkOf(event.role, event.agent), from: event.from, to: event.to, why: event.why });
        break;
      case "artifact.rejected":
        doc.sentBack.push({
          seq: event.seq,
          agent: event.agent,
          ink: inkOf(event.role, event.agent),
          kind: event.kind,
          ...(event.subject === undefined ? {} : { subject: event.subject }),
          errors: event.errors,
        });
        break;
      case "tool.used":
        doc.lookups.push({ seq: event.seq, agent: event.agent, ink: inkOf(event.role, event.agent), tool: event.tool, target: event.target, ok: event.ok, ...(event.tool === "run" && !event.ok && event.chars > 0 ? { failed: true } : {}) });
        break;
      case "tool.asked":
        doc.asks.push({ id: event.ask, seq: event.seq, agent: event.agent, ink: inkOf(event.role, event.agent), server: event.server, tool: event.tool, arguments: event.arguments, at: event.at });
        break;
      case "tool.answered": {
        const asked = doc.asks.find((ask) => ask.id === event.ask);
        doc.asks = doc.asks.filter((ask) => ask.id !== event.ask);
        if (asked !== undefined) doc.answers.push({ seq: event.seq, agent: asked.agent, ink: asked.ink, server: asked.server, tool: asked.tool, allowed: event.allowed, by: event.by, ...(event.via === undefined ? {} : { via: event.via }) });
        break;
      }
      case "artifact.accepted": {
        const a = event.artifact as Record<string, unknown>;
        if (event.kind === "prd") doc.prd = a as unknown as Prd;
        else if (event.kind === "architecture") doc.architecture = a as unknown as Architecture;
        else if (event.kind === "design_spec") doc.design = a as unknown as DesignSpec;
        else if (event.kind === "task_plan") {
          const tasks = (a["tasks"] ?? []) as Omit<TaskView, "ink" | "state" | "drafts" | "reopened">[];
          doc.tasks = tasks.map((t) => ({ ...t, ink: "d1", state: "waiting", drafts: [], reopened: [] }));
        } else if (event.kind === "change_set") {
          const t = task(event.subject);
          if (t) {
            t.drafts.push({
              n: t.drafts.length + 1,
              seq: event.seq,
              summary: String(a["summary"] ?? ""),
              edits: (a["edits"] ?? []) as Draft["edits"],
              files: (a["files"] ?? []) as Draft["files"],
              deletes: (a["deletes"] ?? []) as string[],
              findings: [],
            });
            // No plan says which files are one agent's to change: they are the ones it has changed.
            const latest = t.drafts.at(-1);
            if (t.id === ONE_TASK && latest !== undefined) t.files = [...new Set([...t.files, ...latest.files.map((file) => file.path), ...latest.edits.map((edit) => edit.path), ...latest.deletes])];
            // The harness tries a draft before a reviewer reads it, where the run tries drafts at all.
            t.state = doc.trials === true ? "in_trial" : "in_review";
          }
        } else if (event.kind === "test_update") {
          const one = update(event.seq);
          const draft: UpdateDraft = {
            n: one.drafts.length + 1,
            seq: event.seq,
            edits: (a["edits"] ?? []) as UpdateDraft["edits"],
            deletes: (a["deletes"] ?? []) as string[],
            changed: (a["changed"] ?? []) as UpdateDraft["changed"],
            stands: (a["stands"] ?? []) as UpdateDraft["stands"],
            trials: [],
            findings: [],
          };
          one.drafts.push(draft);
          one.state = draft.edits.length + draft.deletes.length === 0 ? "left" : doc.trials === true ? "in_trial" : "in_review";
        } else if (event.kind === "review") {
          const draft = event.subject === PROJECT_TESTS ? doc.updates.at(-1)?.drafts.at(-1) : task(event.subject)?.drafts.at(-1);
          if (draft) draft.findings = (a["findings"] ?? []) as Finding[];
          if (a["verdict"] === "approve") approved.add(event.subject);
          else approved.delete(event.subject);
        } else if (event.kind === "test_suite") {
          doc.suite = { files: (a["files"] ?? []) as { path: string; content: string }[], covers: (a["covers"] ?? []) as { criterion: string; test: string }[], version: (doc.suite?.version ?? 0) + 1 };
        } else if (event.kind === "defect_report") {
          doc.triage.push({ seq: event.seq, defects: (a["defects"] ?? []) as { owner: string; description: string }[], outdated: outdatedIn(a) });
        } else if (event.kind === "security_review") {
          doc.security = { verdict: a["verdict"] as "pass" | "block", findings: (a["findings"] ?? []) as Finding[] };
        } else if (event.kind === "release_note") {
          doc.release = a as unknown as NonNullable<RunDocument["release"]>;
        }
        break;
      }
      case "task.assigned": {
        const t = task(event.taskId);
        if (t) {
          t.agent = event.agent;
          t.ink = inkOf("developer", event.agent);
          seen.add(t.ink);
        }
        break;
      }
      case "gate.evaluated": {
        if (event.gate !== "review") break;
        if (event.subject === PROJECT_TESTS) {
          const draft = doc.updates.at(-1)?.drafts.at(-1);
          if (draft === undefined) break;
          draft.verdict = event.passed ? "approved" : "sent_back";
          if (!event.passed) draft.sentBackBy = "reviewer";
          break;
        }
        const draft = task(event.subject)?.drafts.at(-1);
        if (draft) {
          draft.verdict = event.passed ? "approved" : "sent_back";
          const serious = draft.findings.filter((finding) => finding.severity !== "minor").length;
          if (event.passed && shown && serious > 0) draft.remarks = serious;
          // One that its reviewer had nothing against is held up by the tests, which fail for its own test files.
          if (!event.passed) draft.sentBackBy = approved.has(event.subject) && serious === 0 ? "tests" : "reviewer";
        }
        break;
      }
      case "trial.ran": {
        const t = task(event.taskId);
        const draft = t?.drafts.at(-1);
        if (!t || !draft) break;
        draft.trial = {
          seq: event.seq,
          command: event.command,
          passed: testsPassed(event),
          before: event.before,
          timedOut: event.timedOut,
          durationMs: event.durationMs,
          output: event.outputTail,
          ...(event.sandbox === undefined ? {} : { isolated: event.sandbox !== "none" }),
          ...(event.asBefore === undefined || event.asBefore.length === 0 ? {} : { asBefore: event.asBefore }),
          ...(event.leftOut === undefined || event.leftOut.length === 0 ? {} : { leftOut: event.leftOut }),
          ...(event.unfinished === undefined || event.unfinished.length === 0 ? {} : { unfinished: event.unfinished }),
          ...(event.onlyOwn === undefined || event.onlyOwn.length === 0 ? {} : { onlyOwn: event.onlyOwn }),
          ...startedAnew(event),
          ...(event.unrun === undefined ? {} : { unrun: event.unrun }),
          ...(event.oldCode === undefined ? {} : { held: { files: event.oldCode.files } }),
        };
        if (t.state === "in_trial") t.state = "in_review";
        break;
      }
      case "update.tried":
        doc.updates.at(-1)?.drafts.at(-1)?.trials.push({
          seq: event.seq,
          file: event.file,
          command: event.command,
          found: event.timedOut || event.exitCode === null || event.stoppedFor !== undefined ? "unclear" : event.exitCode === 0 ? "passes" : "fails",
          ...(event.along === undefined || event.along.length === 0 ? {} : { along: event.along }),
          durationMs: event.durationMs,
          output: event.outputTail,
          ...(event.sandbox === undefined ? {} : { isolated: event.sandbox !== "none" }),
        });
        break;
      case "rework.requested": {
        if (event.taskId === PROJECT_TESTS) {
          const one = doc.updates.at(-1);
          const draft = one?.drafts.at(-1);
          if (one === undefined || draft === undefined) break;
          one.state = "reworking";
          draft.verdict = "sent_back";
          draft.sentBackBy = event.source === "trial" ? "harness" : "reviewer";
          break;
        }
        const t = task(event.taskId);
        if (!t) break;
        if (event.source === "tests") t.reopened.push(event.reasons);
        if (event.source === "trial") {
          const draft = t.drafts.at(-1);
          if (draft) {
            draft.sentBackBy = draft.verdict === undefined ? "harness" : "tests";
            draft.verdict = "sent_back";
          }
        }
        t.state = "reworking";
        break;
      }
      case "draft.kept": {
        const t = task(event.taskId);
        const from = t?.drafts[event.draft - 1];
        if (t === undefined || from === undefined) break;
        const { summary, edits, files, deletes, trial } = from;
        const last = t.drafts.at(-1);
        if (last !== undefined && last.verdict === undefined) Object.assign(last, { verdict: "sent_back", sentBackBy: "harness" });
        t.drafts.push({ n: t.drafts.length + 1, seq: event.seq, summary, edits, files, deletes, findings: [], ...(trial === undefined ? {} : { trial }), again: { draft: from.n, why: event.why } });
        t.state = "in_review";
        break;
      }
      case "files.written": {
        const touched = [...event.paths, ...(event.removed ?? [])];
        for (const t of [...doc.tasks, ...(doc.one?.state === "working" || doc.one?.state === "done" ? [doc.one.task] : [])]) {
          if (t.agent === event.agent && (t.state === "in_review" || t.state === "in_trial") && touched.some((p) => t.files.includes(p))) t.state = "landed";
        }
        const one = doc.updates.at(-1);
        const draft = one?.drafts.at(-1);
        if (one !== undefined && draft !== undefined && event.agent === "qa" && (one.state === "in_review" || one.state === "in_trial")) {
          if ([...draft.edits.map((edit) => edit.path), ...draft.deletes].some((path) => touched.includes(path))) one.state = "landed";
        }
        break;
      }
      case "commit.made":
        doc.commits.push({ seq: event.seq, sha: event.sha, message: event.message, branch: event.branch, ...(event.taskId === undefined ? {} : { taskId: event.taskId }) });
        break;
      case "branch.added":
        doc.home = { branch: event.branch, base: event.base, commits: event.commits };
        break;
      case "pull_request.opened":
        doc.pullRequest = { repo: event.repo, number: event.number, url: event.url, draft: event.draft };
        break;
      case "pull_request.updated":
        doc.pullRequest = { repo: event.repo, number: event.number, url: event.url, draft: event.draft, updated: true };
        break;
      case "pull_request.read":
        doc.draftRead = { at: event.at, state: event.state, said: event.said, changes: event.changes, failing: event.failing, pending: event.pending };
        break;
      case "command.ran":
        doc.testRuns.push({
          seq: event.seq,
          command: event.command,
          passed: testsPassed(event),
          exitCode: event.exitCode,
          timedOut: event.timedOut,
          durationMs: event.durationMs,
          output: event.outputTail,
          ...(event.sandbox === undefined ? {} : { isolated: event.sandbox !== "none" }),
          ...startedAnew(event),
          ...(event.unrun === undefined ? {} : { unrun: event.unrun }),
          ...(event.oldCode === undefined ? {} : { held: { files: event.oldCode.files } }),
        });
        break;
      case "wiki.consulted":
        doc.wiki = { pages: event.pages, of: event.of, ...(event.meaning === undefined ? {} : { meaning: event.meaning }) };
        break;
      case "project.read":
        doc.project = {
          ...(event.stack === undefined ? {} : { stack: event.stack }),
          ...(event.setup === undefined ? {} : { setup: event.setup }),
          test: event.test,
          tests: { dir: event.tests.dir, files: event.tests.files },
          ...(event.rules === undefined ? {} : { rules: event.rules }),
          passedOver: event.passedOver ?? [],
          ...(event.build === undefined ? {} : { build: { command: event.build } }),
        };
        break;
      case "project.built":
        if (doc.project !== undefined) {
          doc.project.build = { command: event.command, passed: event.exitCode === 0 && !event.timedOut, exitCode: event.exitCode, timedOut: event.timedOut, durationMs: event.durationMs, output: event.outputTail };
        }
        break;
      case "code.mapped":
        doc.codeMap = { files: event.files, symbols: event.symbols, partial: event.partial };
        break;
      case "team.sized":
        doc.team = { size: event.size, by: event.by, why: event.why };
        if (event.size === "one" && doc.one !== undefined) doc.one.state = "done";
        break;
      case "handed.over":
        if (doc.one !== undefined) doc.one = { ...doc.one, state: "team", by: event.by, why: event.why };
        break;
      case "roles.instructed":
        doc.instructed = { ...event.roles };
        break;
      case "plan.made":
        // The plan of a small job: the same tasks a tech lead's plan holds, and no role's work.
        doc.tasks = event.plan.tasks.map((t) => ({ ...t, ink: "d1", state: "waiting", drafts: [], reopened: [] }));
        doc.planBy = "harness";
        break;
      case "approval.requested":
        doc.approval = { state: "waiting" };
        doc.status = "awaiting_approval";
        break;
      case "approval.resolved":
        doc.approval = {
          state: event.approved ? "signed" : "declined",
          by: event.by,
          at: event.at,
          ...(event.note === undefined ? {} : { note: event.note }),
          ...(event.via === undefined ? {} : { via: event.via }),
        };
        doc.status = "running";
        break;
      case "run.finished":
        doc.status = event.status;
        if (event.reason !== undefined) doc.reason = event.reason;
        if (event.cause !== undefined) doc.cause = event.cause;
        if (event.testsChanged !== undefined && event.testsChanged > 0) doc.testsChanged = event.testsChanged;
        if (event.remarks !== undefined && event.remarks > 0) doc.remarks = event.remarks;
        if (event.start !== undefined) doc.start = event.start;
        if (event.unrun !== undefined) doc.unrun = event.unrun;
        inFlight.clear();
        // Whoever was waiting for an answer has gone. If the work is taken up again, it asks again.
        doc.asks = [];
        break;
      case "run.resumed":
        // Going again from where the log ends. Replies that were being written when it stopped are gone, and
        // the plan still waits if that is where it stopped.
        doc.status = doc.approval.state === "waiting" ? "awaiting_approval" : "running";
        delete doc.reason;
        delete doc.cause;
        inFlight.clear();
        doc.asks = [];
        doc.limits = { maxModelCalls: event.limits.maxModelCalls, maxTokens: event.limits.maxTokens };
        if (event.again?.kind === "security_review") delete doc.security;
        doc.resumes.push({ seq: event.seq, at: event.at, by: event.by, ...(event.note === undefined ? {} : { note: event.note }) });
        break;
      default:
        break;
    }
  }

  doc.writing = [...inFlight.values()];
  const order: Ink[] = ["po", "ar", "de", "tl", "d1", "d2", "rv", "qa", "se", "re"];
  doc.members = order
    .filter((ink) => seen.has(ink))
    .map((ink) => {
      const busy = doc.writing.find((w) => w.ink === ink);
      return { ink, badge: NAMES[ink][0], name: NAMES[ink][1], ...(busy ? { writing: kindWords(busy.kind, busy.subject) } : {}) };
    });
  return doc;
}

/**
 * What the request asks for that the team said it has no way to do. A model wrote the requirements and a log can
 * hold anything, so only what has the shape is kept.
 */
export function cannotDo(doc: RunDocument): { asked: string; why: string }[] {
  const said: unknown = doc.prd?.cannotDo;
  if (!Array.isArray(said)) return [];
  return said.flatMap((one: unknown) => {
    if (typeof one !== "object" || one === null) return [];
    const { asked, why } = one as { asked?: unknown; why?: unknown };
    return typeof asked === "string" && asked.trim() !== "" ? [{ asked, why: typeof why === "string" ? why : "" }] : [];
  });
}

/**
 * Tests that a design or a verdict says the requirements make untrue. A model wrote it and a log can hold
 * anything, so only what has the shape is kept.
 */
function outdatedIn(said: unknown): OutdatedTests[] {
  const list = typeof said === "object" && said !== null ? (said as { outdated?: unknown }).outdated : undefined;
  if (!Array.isArray(list)) return [];
  return list.flatMap((one: unknown) => {
    if (typeof one !== "object" || one === null) return [];
    const { file, tests, criterion, why } = one as Record<string, unknown>;
    if (typeof file !== "string" || !Array.isArray(tests)) return [];
    return [{ file, tests: tests.filter((test): test is string => typeof test === "string"), criterion: typeof criterion === "string" ? criterion : "", why: typeof why === "string" ? why : "" }];
  });
}

/**
 * The tests a yes to the plan opens for change: those the design says the requirements make untrue, on a team
 * that has somebody to change them. That is QA, or on a small job its developer.
 */
export function testsThePlanChanges(doc: RunDocument): OutdatedTests[] {
  return doc.team?.size !== "small" && doc.without?.includes("qa") === true ? [] : outdatedIn(doc.architecture);
}

/** Whether a draft changes anything of the one before it. One whose author stands by it may be a word alone. */
export const changesNothing = ({ edits, files = [], deletes }: Pick<Draft, "edits" | "deletes"> & { files?: Draft["files"] }): boolean => edits.length + files.length + deletes.length === 0;

/**
 * What became of a draft that was sent back, once a later one was approved: that put it right, or it was let through with
 * something left to say of it. Which of its findings a remark on the later one repeats is for whoever reads both.
 */
export function outcomeOf(draft: Pick<Draft, "n" | "sentBackBy" | "trial">, drafts: readonly (Draft | UpdateDraft)[]): string | undefined {
  const taken = drafts.find((one): one is Draft => one.n > draft.n && "again" in one && one.again !== undefined && one.again.draft < draft.n);
  if (taken?.again !== undefined) return `Dropped for draft ${taken.again.draft}, which had passed`;
  const later = drafts.filter((one) => one.n > draft.n);
  const at = later.findIndex((one) => one.verdict === "approved");
  const landed = later[at];
  if (landed === undefined) return undefined;
  if (later.slice(0, at + 1).every(changesNothing)) return "Let through as it was";
  const { remarks = 0, trial } = "summary" in landed ? landed : {};
  if (draft.sentBackBy === "reviewer" && remarks > 0) return `Let through later, with ${remarks === 1 ? "a remark" : `${remarks} remarks`}`;
  const [had, has] = [draft.trial?.unrun, trial?.unrun];
  return draft.sentBackBy === "harness" && had !== undefined && has !== undefined && had.passes === has.passes ? "Let through later all the same" : "Put right by a later draft";
}

/** One line on where the run stands, for the header and for screen readers. */
export function statusLine(doc: RunDocument): string {
  const short = cannotDo(doc).length > 0;
  // Work that passed every check is not all that was asked when the team said it could not do part of it. And
  // passing says less where a check was changed for the work, so that is said with it.
  if (doc.status === "succeeded") {
    const changed = doc.testsChanged === undefined ? "" : ` ${doc.testsChanged === 1 ? "One test file" : `${doc.testsChanged} test files`} you already had ${doc.testsChanged === 1 ? "was" : "were"} changed for it.`;
    const left = doc.remarks === undefined ? "" : ` The reviewer left ${doc.remarks === 1 ? "one remark" : `${doc.remarks} remarks`} for you to judge.`;
    const start = doc.start === undefined ? "" : ` ${doc.start.altered.length === 0 ? "Not all of your tests count with it" : `It has your tests started another way than before${doc.start.before === "failed" ? ", and started as before some of them fail" : ""}`}.${doc.start.still === undefined ? "" : ` ${stillInShort(doc.start.still, "you had")}`}`;
    return `Finished. Every check passed${short ? ", and part of what you asked was not done" : ""}.${changed}${start}${doc.unrun === undefined ? "" : ` ${unrunSaid(doc.unrun, false)}`}${left}`;
  }
  if (doc.status === "rejected") return "Stopped. The plan was sent back.";
  // A reason that already says who stopped the run does not need to be told it stopped.
  if (doc.status === "failed" && /^stopped\b/i.test(doc.reason ?? "")) return sentence(doc.reason ?? "");
  if (doc.status === "failed" || doc.status === "escalated") return `Stopped. ${sentence(doc.reason ?? "The run did not finish.")}`;
  if (doc.status === "awaiting_approval") return short ? "Waiting for you to approve the plan. The team says it cannot do part of what you asked." : "Waiting for you to approve the plan.";
  // Someone waiting on the person comes before whoever is still at work: it is the one thing here that needs them.
  const ask = doc.asks[0];
  if (ask) return `Waiting for you: ${NAMES[ask.ink][1].replace(/^The /, "the ")} wants to use the tool ${ask.tool}${doc.asks.length > 1 ? `, and ${doc.asks.length - 1} more ${doc.asks.length === 2 ? "tool waits" : "tools wait"}` : ""}.`;
  const busy = doc.writing[0];
  if (busy) {
    const who = NAMES[busy.ink][1];
    const others = doc.writing.length - 1;
    return `${who} is writing ${kindWords(busy.kind, busy.subject)}${others > 0 ? `, and ${others} more ${others === 1 ? "is" : "are"} at work` : ""}.`;
  }
  if (doc.updates.at(-1)?.state === "in_trial") return "The harness is trying the changed tests on the project as it was.";
  if (doc.one?.state === "working" && doc.one.task.state === "in_trial") return "The harness is trying the change on a copy of the project.";
  if (doc.stages.verification === "running") return "The harness is running the tests.";
  return "Working.";
}

const sentence = (text: string): string => {
  const trimmed = text.trim();
  const capital = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  return /[.!?]$/.test(capital) ? capital : `${capital}.`;
};
