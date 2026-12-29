/**
 * The run log. Everything the engine does is an event appended here, in
 * order. The log is the source of truth: the UI, cost reports and replay are
 * all projections of it.
 */
import { appendFileSync, closeSync, existsSync, ftruncateSync, mkdirSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { dirname } from "node:path";
import type { ArtifactKind } from "./artifacts.js";
import type { RoleId } from "./roles.js";
import type { TestCount } from "./test-count.js";

export type StageName =
  /** One agent has the job to itself, before anything of a team's is asked for. */
  | "one_agent"
  | "requirements"
  | "architecture"
  | "design"
  | "planning"
  | "implementation"
  | "verification"
  | "security"
  | "release";

export type RunStatus = "succeeded" | "failed" | "escalated" | "rejected";

/**
 * Why a run ended short of success, in a form code can act on: continuing a run gives back the one thing that
 * ended it. The sentence for people is the event's `reason`.
 */
export type EndCause =
  /** A limit on spending was reached. */
  | { kind: "budget"; limit: "calls" | "cost" | "tokens" }
  /** An agent used up its attempts without an answer the harness could accept. */
  | { kind: "attempts"; agent: string }
  /**
   * A task was still not approved when its rework rounds ran out. `failing` is there when nothing its reviewer found
   * stood in the way any more, and the tests still failed for the change's own test files.
   */
  | { kind: "review"; taskId: string; failing?: true }
  /** The tests still failed when the fix rounds ran out. */
  | { kind: "tests" }
  /** The security review blocked the change. */
  | { kind: "security" }
  /** The person sent the plan back. */
  | { kind: "plan" }
  /** A call to the model service failed. */
  | { kind: "provider"; agent: string }
  /** A person stopped the run, or the app did on their behalf, as when the day's limit is reached. */
  | { kind: "stopped" }
  /** The harness itself could not go on. */
  | { kind: "internal" };

/** The limits a run goes on under after it has been continued. */
export interface ResumedLimits {
  maxModelCalls: number;
  maxTokens: number;
  maxCostUsd: number;
  reviewRounds: number;
  testRounds: number;
}

/** A file that has a project's tests started another way than before the run, and what was altered in it, in words that go on from its name. */
export interface AlteredStart {
  path: string;
  said: string;
  /** Set in a trial where it is not the change's doing: work that had landed before it altered this. */
  landed?: true;
}

/**
 * Whether the tests a project had are all run with the work, which its test runner tells by how many it ran. What
 * starts them may be altered in more ways than anybody can list, and none of them leaves this as it was.
 */
export interface StillRun {
  /** How many ran before the run had changed anything. */
  had: number;
  /** How many of those run with the work, started the way it has them started. */
  runs: number;
  /** Set where they could not be counted by themselves, and `runs` is all that ran, with whatever came with the work. */
  atMost?: true;
  /** Set where only those were counted that are in files the work has not touched, in `had` as well. */
  untouched?: true;
  /** Set where it is packages that were counted, and not tests. */
  packages?: true;
  /** Set where some files have a test for each entry of a table or a loop, and as many are run as the files name. Then it may only be that there are fewer entries, and nothing is lost. */
  tables?: true;
  /** Files of tests that the work changes, where not all of the tests are run that they hold by now: how many that should be, and how many it is. */
  short?: { files: string[]; had: number; runs: number };
  /** Set where the test command, which said how many it ran, says nothing of that any more. Nobody knows how many it is then, and `runs` is 0. */
  silent?: true;
  /** Set where the harness made one in this file fail on purpose, and the test command passed all the same. */
  unfelt?: string;
  /** How many files it made one fail in, where that one was not alone. */
  files?: number;
}

/**
 * Files of tests that the work brings and that prove nothing, however many of the others pass. The test command never runs
 * them, since it looks in other places or for files by other names. Or, with `passes`, they pass on the code as it was
 * before the work as well, and would not notice if that were taken out again.
 */
export interface Unrun {
  files: string[];
  passes?: true;
}

/** How the tests ended on the code as it was before a piece of work, with those that came with it, where some of these fail, as it should be. */
export interface OnOldCode {
  /** The files of tests that it brings something to. */
  files: string[];
  exitCode: number | null;
  /** Set where they did not come to an end there, and were stopped. */
  timedOut?: true;
  /** How many ran, where the test runner says so. */
  tests?: TestCount;
  outputTail: string;
}

/** How the tests a project had ended when they were started as before the run, with everything else of the work in place. */
export interface StartedBefore {
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  outputTail: string;
}

/** How a project's tests are started with the work, where that is another way than before it, or where not all of them count any more. */
export interface StartedNow {
  /** What was altered for that, as far as the harness can tell. */
  altered: AlteredStart[];
  /**
   * How the tests the project had end once they are started as they were, where that was tried and came to an answer.
   * They fail and "needed" says that this hides nothing: all of them are run as they are started now, and one that fails counts.
   */
  before?: "passed" | "failed" | "needed";
  /** How many of them are left, where that is not all, or where one that fails does not count. */
  still?: StillRun;
}

export type EventBody =
  | {
      type: "run.started";
      request: { title: string; body: string };
      developers: number;
      /** What the run may spend and which models it uses. Absent from logs written before these were recorded. */
      limits?: { maxModelCalls: number; maxTokens: number };
      models?: { strong: string; fast: string; roles: Partial<Record<RoleId, string>> };
      /** What started the run when no person's press did: the name of the standing order. Absent for a run a person started. */
      by?: string;
      /** Whether each change is tried at a desk before review. Absent from logs written before changes were tried. */
      trial?: boolean;
      /** One agent did the work alone, as the baseline the team is measured against. Absent from a team's run. */
      alone?: true;
      /** One agent has the job first, and the team takes over what is too much for one. Absent where the team has it from the start. */
      first?: true;
      /** A review holds a change up for what it shows: see review-rule.ts. Absent from runs begun when any finding above minor did. */
      shown?: true;
      /** The tests the project had are held to the way they were started before the run. Absent from runs begun when nothing was. */
      startHeld?: true;
      /** Roles left off the team, to measure what each is worth. Absent from a run with the whole team. */
      without?: RoleId[];
      /** Another harness did the work, with the team's model and budget, to measure the team against it. Absent from a run of the app's own. */
      harness?: "aider";
    }
  | { type: "stage.started"; stage: StageName }
  | { type: "stage.completed"; stage: StageName }
  | { type: "stage.skipped"; stage: StageName; reason: string }
  | { type: "agent.called"; role: RoleId; agent: string; kind: ArtifactKind; subject?: string; attempt: number }
  | {
      type: "model.responded";
      role: RoleId;
      agent: string;
      /** What the reply was for. Absent from logs written before this was recorded. */
      kind?: ArtifactKind;
      subject?: string;
      /** The model that answered. A backup, where the one the agent asked did not; behind a route of Switchyard's, the model it went to. */
      model: string;
      inputTokens: number;
      outputTokens: number;
      costUsd: number;
    }
  | {
      /** The model an agent asked did not answer, and its call went to the next model in line. */
      type: "model.switched";
      role: RoleId;
      agent: string;
      kind?: ArtifactKind;
      subject?: string;
      from: string;
      to: string;
      /** What the first model's service said was wrong. */
      why: string;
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
  /**
   * An agent used a tool: it looked at the repository, in the wiki or on the web, or ran a tool on a server the
   * owner connected. `target` is what the request pointed at: a path, a search, an address, or a server and its
   * tool. `found` is there for a web search that gave something back: the addresses of the pages, so the log says
   * what was found and not only what was asked. It is there too for tests the harness looked up for an agent that
   * did not ask: the files they are in.
   */
  | { type: "tool.used"; role: RoleId; agent: string; tool: string; target: string; ok: boolean; chars: number; found?: string[] }
  /**
   * An agent asked for a tool that changes something outside the project, and its work waits until the owner
   * says whether it may. `arguments` is exactly what would be sent to the tool.
   */
  | { type: "tool.asked"; ask: string; role: RoleId; agent: string; server: string; tool: string; arguments: string }
  /**
   * The owner's answer. `by` is who gave it; a call nobody could be asked about is answered by the harness.
   * `via` is where a person gave it when that was not the app itself, such as "discord".
   */
  | { type: "tool.answered"; ask: string; allowed: boolean; by: string; via?: string }
  | { type: "artifact.accepted"; role: RoleId; agent: string; kind: ArtifactKind; subject?: string; artifact: unknown }
  | { type: "task.assigned"; taskId: string; agent: string }
  | { type: "task.completed"; taskId: string; agent: string }
  | { type: "gate.evaluated"; gate: "review" | "tests" | "security" | "plan_approval"; subject?: string; passed: boolean; detail: string }
  /**
   * `trial` is the harness itself: it tried a change against the project's tests before any reviewer read it.
   * `taskId` is "tests" where what goes back is QA's change to tests the project already had.
   */
  | { type: "rework.requested"; taskId: string; source: "review" | "tests" | "trial"; round: number; reasons: string[] }
  /**
   * The harness goes on with an earlier draft of a change, one that passed its trial and went back only for what its tests
   * hold, since what came after it is no good. Its reviewer reads that one next. `draft` counts the drafts of the task in
   * this log, from one: what its author sent, and those that the harness went back to.
   */
  | { type: "draft.kept"; taskId: string; agent: string; draft: number; why: string }
  /** `removed` are the files a change took away. Absent from logs written before a change could remove one. */
  | { type: "files.written"; agent: string; paths: string[]; removed?: string[] }
  /**
   * The harness put a developer's change on a desk, a copy of the project, and ran the project's tests there,
   * before review. `before` is how the same tests ended at a desk without the change: a change is only held
   * responsible for tests that passed before it.
   */
  | {
      type: "trial.ran";
      taskId: string;
      agent: string;
      /** Which trial of this task it was, from 1. */
      round: number;
      command: string;
      exitCode: number | null;
      timedOut: boolean;
      durationMs: number;
      outputTail: string;
      /** How many tests ran, where the test runner said so. */
      tests?: TestCount;
      sandbox?: "bubblewrap" | "seatbelt" | "none";
      stoppedFor?: "disk";
      before: "passed" | "failed";
      /** How many tests ran before the run had changed anything, where the test runner said so. */
      stood?: TestCount;
      /**
       * Test files this run had brought up to date that were put back as they were for this trial, because nothing
       * had been done yet about what changed in them. Brought up to date, they fail until it has.
       */
      asBefore?: string[];
      /**
       * Test files that were left out of this trial, because they fail in either version: some task has done its
       * part of what changed in them, and another has not.
       */
      leftOut?: string[];
      /** The same, where there was no other test to run without them. What failed here is held against nobody. */
      unfinished?: string[];
      /**
       * The change's own test files, where the tests fail for nothing but them: with them left out, or as the project
       * has them, every test passes. The harness finds out by running the tests once more.
       */
      onlyOwn?: string[];
      /** Files that have the project's tests started another way than before the run, once the change is there. */
      start?: AlteredStart[];
      /** Where they are, and pass that way: how the tests the project had ended with the change once they were started as before. */
      oldStart?: StartedBefore;
      /** Whether all of those the project had are run with the change, where there was anything to look into and a count tells. */
      still?: StillRun;
      /** Set where they are not, or one that fails does not count, beyond what a reviewer had let through before. */
      lost?: true;
      /** Set where `oldStart` failed and hides nothing: all of them are run the new way, and one that fails counts. The work needs the new way then. */
      startNeeded?: true;
      /** Tests that the change brings and that prove nothing. */
      unrun?: Unrun;
      /** How the tests ended on the code as it was before it, where some of its own fail there. */
      oldCode?: OnOldCode;
    }
  /**
   * QA changed a test file the project already had, and the harness ran it on a copy of the project as it was
   * before the run. A test that holds what the requirements changed fails there, because nothing in that copy
   * has been changed. One that passes there says nothing about the change.
   */
  | {
      type: "update.tried";
      file: string;
      /** Changed files without a test in them, such as a helper, that were put there with it: the test may need them. */
      along?: string[];
      /** Which version of this file it was, from 1. */
      round: number;
      command: string;
      exitCode: number | null;
      timedOut: boolean;
      durationMs: number;
      outputTail: string;
      tests?: TestCount;
      sandbox?: "bubblewrap" | "seatbelt" | "none";
      stoppedFor?: "disk";
    }
  /** The harness recorded landed work as a commit on the run's own branch. `taskId` is left out for the tests. */
  | { type: "commit.made"; sha: string; message: string; branch: string; taskId?: string }
  /**
   * The owner had the finished run's work put on a branch in the folder its project was copied from. One new
   * branch in that folder's git repository is all that was written there. `base` is the commit the branch starts
   * at. It happens only on a person's press, and it comes after the run has finished.
   */
  | { type: "branch.added"; branch: string; base: string; commits: number; by: string }
  /**
   * The owner had the finished run's branch pushed to a repository and a pull request opened there. It is the
   * one way a run's commits ever leave the machine, it happens only on a person's press, and it is in the
   * log like every other time a person reached into a run. It comes after the run has finished.
   */
  | { type: "pull_request.opened"; repo: string; branch: string; number: number; url: string; draft: boolean; by: string }
  /**
   * What came back on the draft pull request a run's work is on, read from GitHub on the owner's press: how many
   * things people said on it, how many reviews asked for changes, and how its checks stood. What was said is kept
   * beside the log as it was read. It is other people's words, and only the owner's choice puts any of it in
   * front of a team.
   */
  | {
      type: "pull_request.read";
      repo: string;
      number: number;
      url: string;
      state: "open" | "closed" | "merged";
      draft: boolean;
      said: number;
      changes: number;
      failing: number;
      pending: number;
      by: string;
    }
  /**
   * A follow-up run's commits pushed on the owner's press to the branch of the draft it answers. Never forced:
   * a branch that had moved on GitHub would have refused it.
   */
  | { type: "pull_request.updated"; repo: string; branch: string; number: number; url: string; draft: boolean; commits: number; by: string }
  | {
      type: "command.ran";
      command: string;
      exitCode: number | null;
      timedOut: boolean;
      durationMs: number;
      outputTail: string;
      /** How many tests ran, where the test runner said so. Absent from logs written before they were counted. */
      tests?: TestCount;
      /** How the command was kept apart from the machine. Absent from logs written before this was recorded. */
      sandbox?: "bubblewrap" | "seatbelt" | "none";
      /** Set when the harness ended the command, or never started it, to keep the disk from filling. */
      stoppedFor?: "disk";
      /** Files with which the work as it landed has the project's tests started another way than before the run. */
      start?: AlteredStart[];
      /** Where it does, and they pass that way: how the tests the project had ended on the work once they were started as before. */
      oldStart?: StartedBefore;
      /** Whether all of those the project had are run on the work, where there was anything to look into and a count tells. */
      still?: StillRun;
      /** Set where they are not, or one that fails does not count, beyond what a reviewer had let through. */
      lost?: true;
      /** Set where `oldStart` failed and hides nothing, as in a trial. */
      startNeeded?: true;
      /** Tests that the work brings and that prove nothing. That is held against nothing by then, and told. */
      unrun?: Unrun;
      /** As in a trial, for the tests of a whole team, which come once all of its work has landed. */
      oldCode?: OnOldCode;
      /** Where a reviewer had let another way through: how they ended once they were started as before the run. It is held against nothing, and told. */
      sinceTheRun?: StartedBefore;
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
  /**
   * What was read of the project before the team began: what it is built with, the commands it is installed and
   * tested with, where its tests live, and whether it has instructions of its own for agents. `from` says where
   * each came from: typed by a person ("you"), named by the project's instructions ("rules"), the usual one for
   * its stack ("stack"), or the app's own when nothing was recognised ("default").
   */
  | {
      type: "project.read";
      stack?: string;
      setup?: { command: string; from: "you" | "rules" | "stack" | "default" };
      /** What builds the project once before the team begins, for a stack whose first build is the slow one. */
      build?: string;
      test: { command: string; from: "you" | "rules" | "stack" | "default" };
      /** Where tests live, and how one is written in this project when that is known. */
      tests: { dir: string; files: string[]; from: "you" | "rules" | "stack" | "default"; how?: string };
      /** Names left out of the project's source: what was installed or built. */
      ignore?: string[];
      /** What every command has in its environment. `{root}` stands for the folder the command runs in, `{home}` for its empty home folder. */
      env?: Record<string, string>;
      /** The project's own instructions for agents: the file, how long it is, whether the team saw all of it, and how many more there are deeper in. */
      rules?: { path: string; chars: number; cut: boolean; more: number };
      /** Commands those instructions name that were not taken, and why. */
      passedOver?: { kind: "setup" | "test"; command: string; why: string }[];
    }
  /**
   * The project was built once, before the team began, so that every copy of it a change is tried on starts from
   * what was built. How it ended is not held against the run: a project that does not build is one the team may
   * have been asked to mend.
   */
  | {
      type: "project.built";
      command: string;
      exitCode: number | null;
      timedOut: boolean;
      durationMs: number;
      outputTail: string;
      sandbox?: "bubblewrap" | "seatbelt" | "none";
      stoppedFor?: "disk";
    }
  /**
   * What the person running the team told each role for every job, as this run was given it at its start. A run
   * that is continued keeps these, whatever was changed since. Only roles that were told something are here.
   */
  | { type: "roles.instructed"; roles: Partial<Record<RoleId, string>> }
  /**
   * Who worked on this job, or works on it. "one" is one agent and a reviewer, with no requirements, design or
   * plan: said once, when its change has landed, with how much that came to then. The other two are decided once a design is
   * in. A small job goes to one developer, who writes the change and its tests, and a reviewer who reads both:
   * the tech lead, the designer and QA sit it out. Any other goes to the whole team. `by` is the harness when it
   * counted to decide, and "you" when whoever started the run chose. No model decides it.
   */
  | { type: "team.sized"; size: "one" | "small" | "whole"; by: "harness" | "you"; why: string }
  /**
   * The one agent that had the job first gave it to the team, or the harness did because its change came to more
   * than a small job or did not get through. Nothing of it had landed, so the team starts from the project as it was.
   */
  | { type: "handed.over"; by: "agent" | "harness"; why: string }
  /**
   * The plan of a small job, which no role wrote: one task, made by the harness from the design. A job this
   * small is not split, so there is nothing for a tech lead to decide.
   */
  | { type: "plan.made"; plan: { tasks: { id: string; title: string; description: string; files: string[]; dependsOn: string[]; criteria: string[] }[] } }
  /**
   * The map of the code the team looks things up in, as it stood when the team began: how many files it reads
   * and how many definitions it found in them. `partial` when the project is larger than the map holds, so a
   * name the map does not know may still be in the code. The team's search for an exact text reads every file.
   */
  | { type: "code.mapped"; files: number; symbols: number; partial: boolean }
  /**
   * The team was shown its wiki: every page as one line, and these pages themselves, picked by the harness for
   * answering the request. `by` is how each was found, `of` is how many pages the wiki held, and `meaning` is
   * whether the search could go by meaning as well as by words.
   */
  | { type: "wiki.consulted"; pages: { slug: string; title: string; by?: "words" | "meaning" | "both" }[]; of: number; meaning?: boolean }
  /**
   * The plan waits for the owner. `cannotDo` is how many things the request asks for that the team said it has no
   * way to do, and `outdated` how many of the project's own test files the design says it makes untrue, when there are any.
   */
  | { type: "approval.requested"; gate: "plan"; cannotDo?: number; outdated?: number }
  /** The owner's answer to the plan. `via` is where they gave it when that was not the app itself, such as "discord". */
  | { type: "approval.resolved"; gate: "plan"; approved: boolean; by: string; note?: string; via?: string }
  /**
   * A run that had stopped goes on from where its log ends. Everything before this event is kept: no answer the
   * log already holds is asked for again. `by` is who picked it up: a person, or the app when it started and
   * found the run cut off.
   */
  | {
      type: "run.resumed";
      by: "you" | "restart";
      /** What the person told the whole team as they continued. It goes into every prompt from then on. */
      note?: string;
      /** The limits in force from here on. They are wider than the run's first ones when it had ended on one. */
      limits: ResumedLimits;
      /** An answer the run ended on that is asked for again, such as a security review that blocked the change. */
      again?: { kind: ArtifactKind; subject?: string };
    }
  /** `cause` is absent from logs written before it was recorded; `endCause` works it out from the reason. */
  /**
   * `cannotDo` is there when the run finished its work and the team had said it could not do that many things the
   * request asked for. `testsChanged` is there when it finished and that many of the project's own test files are
   * not as they were: every check passed, and some of the checks were changed for it. `remarks` is there when it
   * finished and that many things a reviewer made more of than a minor point were left standing: it did not show
   * them, or they are about what the tests might hold besides. They are for the owner to judge. `start` is there when
   * it finished and the project's tests are started another way than before, unless a count of them says that all of
   * them are run all the same and that says all there is to say of it, or not all of them are run or count.
   */
  | { type: "run.finished"; status: RunStatus; reason?: string; cause?: EndCause; cannotDo?: number; testsChanged?: number; remarks?: number; start?: StartedNow; unrun?: Unrun };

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

/**
 * One JSON object per line. Synchronous appends keep the log ordered and crash-safe: a process that dies in the
 * middle of a line leaves that one line torn, and opening the log again cuts it off so the next line starts clean.
 */
export class JsonlEventStore implements EventStore {
  constructor(private readonly file: string) {
    mkdirSync(dirname(file), { recursive: true });
    mendJsonl(file);
  }
  append(event: RunEvent): void {
    appendFileSync(this.file, JSON.stringify(event) + "\n");
  }
  read(): RunEvent[] {
    return existsSync(this.file) ? readJsonl(this.file) : [];
  }
}

/** Cut a log back to its last whole line. A line is torn only when the process died while writing it. */
export function mendJsonl(file: string): void {
  if (!existsSync(file)) return;
  const size = statSync(file).size;
  if (size === 0) return;
  const fd = openSync(file, "r+");
  try {
    const last = Buffer.alloc(1);
    readSync(fd, last, 0, 1, size - 1);
    if (last[0] === 10) return;
    const whole = readFileSync(file);
    ftruncateSync(fd, whole.lastIndexOf(10) + 1);
  } finally {
    closeSync(fd);
  }
}

/** The events of a log. A torn last line, left by a process that died while writing it, is not an event. */
export function readJsonl(file: string): RunEvent[] {
  const lines = readFileSync(file, "utf8").split("\n");
  const torn = lines.at(-1) !== "";
  const events: RunEvent[] = [];
  for (const [index, line] of lines.entries()) {
    if (line.trim().length === 0) continue;
    try {
      events.push(JSON.parse(line) as RunEvent);
    } catch (error) {
      if (torn && index === lines.length - 1) break;
      throw error;
    }
  }
  return events;
}

/**
 * Stamps events with sequence, run id and time, stores them, and fans them out. `after` is the last sequence
 * number the log already holds, for a run that is being continued.
 */
export class Recorder {
  private seq: number;
  constructor(
    readonly runId: string,
    private readonly store: EventStore,
    private readonly now: () => Date,
    private readonly listener?: (event: RunEvent) => void,
    after = 0,
  ) {
    this.seq = after;
  }

  emit(body: EventBody): RunEvent {
    const event = { ...body, seq: ++this.seq, runId: this.runId, at: this.now().toISOString() } as RunEvent;
    this.store.append(event);
    this.listener?.(event);
    return event;
  }
}
