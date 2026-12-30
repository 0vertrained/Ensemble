/**
 * Runs the team in the background for the web UI and keeps what a viewer
 * needs: the event log, the reply being written right now, and the plan
 * waiting for an answer.
 *
 * A run never touches the folder it was pointed at. The folder is copied to
 * a scratch workspace under the data directory and the team works there. What
 * it did goes back only once the run is over and the owner presses for it, as
 * a new branch in the folder's git repository and nothing else (see `home` in
 * core), or as a patch the owner takes away.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, realpath, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AccountReading } from "./account.js";
import { followUpRequest, type DraftReading } from "./draft.js";
import {
  DEFAULT_CONFIG,
  GitLedger,
  JsonlEventStore,
  Recorder,
  ScriptedProvider,
  TEAM_CHOICES,
  inSession,
  Workspace,
  bringHome,
  cannotRunHere,
  commitOf,
  copyProject,
  demoConfig,
  demoRequest,
  demoScript,
  detectSandbox,
  homeStanding,
  isIgnoredBy,
  isTeamChoice,
  machineOf,
  projectSandbox,
  patchCommand,
  projectEvent,
  projectRun,
  readJsonl,
  readWorkspace,
  readingFromLog,
  ControlError,
  resolveConfig,
  resumeTerms,
  runTeam,
  snapshotWorkspace,
  standing,
  unifiedDiff,
  type ApprovalDecision,
  type ArtifactKind,
  type Embedder,
  type EndCause,
  type EventBody,
  type HomeStanding,
  type Machine,
  type ModelProvider,
  type PermitDecision,
  type Reading,
  type RoleId,
  type RoleInstructions,
  type RunControls,
  type RunEvent,
  type RunOptions,
  type RunStatus,
  type Sandbox,
  type Standing,
  type TeamChoice,
  type TeamConfigInput,
  type ToolBox,
  type Wiki,
} from "@ensemble/core";

export interface StartRequest {
  /**
   * demo: scripted replies, no key needed. sample: a bundled project. folder: a copy of a folder on this
   * machine. github: a copy of a public repository, fetched without credentials, so it can only be read.
   */
  source: "demo" | "sample" | "folder" | "github";
  sample?: string;
  folder?: string;
  /** owner/name of a public GitHub repository. */
  repo?: string;
  title?: string;
  body?: string;
  setup?: string;
  testCommand?: string;
  testDir?: string;
  models?: { strong?: string; fast?: string; roles?: Partial<Record<RoleId, string>> };
  maxModelCalls?: number;
  /**
   * Who works on the job: "sized" gives it to one agent first, and to the team what is too much for one.
   * "planned" gives it to the team, which plans first: a small job goes to one developer and a reviewer, any
   * other to everybody. "whole" and "short" are one of those two whatever the job. Left out, the machine's own
   * setting holds.
   */
  team?: TeamChoice;
  /**
   * The draft pull request this run answers, when it is a follow-up. Set by the app from what was read on the
   * draft and picked by the owner: the run starts from the draft's branch as it was read, and its commits go on
   * top of it.
   */
  followUp?: FollowUp;
}

/** What a run that answers a draft pull request follows up. */
export interface FollowUp {
  /** The run whose draft this answers: the one that opened it, or the last one that pushed to it. */
  of: string;
  number: number;
  url: string;
  /** The draft's branch on GitHub. */
  branch: string;
  /** The commit the branch stood at when what came back was read. The run starts from it. */
  head: string;
  /** What was answered, by the ids a reading gives it. */
  answers: string[];
  /** What the first run on the draft was asked, which every run that follows it up is about. */
  asked: { title: string; body: string };
}

/** What came back on a run's draft, and whether it can be answered from this run. */
export interface DraftView {
  /** What came back when it was last read. Null before the first reading. */
  reading: DraftReading | null;
  /** Why it cannot be read now. Absent when a press would read it. */
  noRead?: string;
  /** Why it cannot be answered from this run, with the run it is answered from instead where there is one. Absent when it can be. */
  noAnswer?: { why: string; run?: string };
  /** The runs that took up what was said, by the id a reading gives each thing. */
  answered: Record<string, string>;
  /**
   * What is picked to begin with: the checks that failed, and what was said by those who can write to the
   * repository, apart from approvals, bots, and whatever a run took up already. The owner changes it as they like.
   */
  picks: { said: string[]; failing: string[] };
}

export interface RunSummary {
  id: string;
  title: string;
  source: string;
  startedAt: string;
  /** "interrupted" is a run that was still going when the server last stopped. */
  status: RunStatus | "running" | "awaiting_approval" | "interrupted";
  reason?: string;
  modelCalls: number;
  tokens: number;
  /** Still running in this server, so its stream can deliver more. */
  live: boolean;
  /** The run stopped short and can be picked up where it stopped. */
  canContinue: boolean;
  /** The run can be started over, as a new run with the same request. */
  canRestart: boolean;
  /** Why a run that stopped short cannot be picked up where it stopped, for telling the person. Absent when it can be. */
  whyNotContinue?: string;
  /** Why a run that stopped short cannot be started over as it was. Absent when it can be. */
  whyNotRestart?: string;
  /** Why a run that stopped short ended, for saying what continuing it will do. Absent when it was cut off. */
  cause?: EndCause;
  /** How many tools the run's agents are waiting to use until the person says they may. */
  asks: number;
  /** The standing order that started the run. Absent when a person did. */
  by?: string;
  /** How many things the request asks for that the team said it has no way to do. They are in the run's requirements. */
  cannotDo: number;
  /** The repository on GitHub the run's project was fetched from. Absent when it came from anywhere else. */
  repo?: string;
  /** The folder on this machine the run's project was copied from. Absent when it came from anywhere else. */
  folder?: string;
  /** How many commits the harness recorded for the run, and the branch they are on. */
  commits: number;
  branch?: string;
  /** The branch the owner had the run's work put on in that folder, and the commit it starts at. */
  home?: { branch: string; base: string; commits: number };
  /** The pull request the run's work is on: one the owner had opened from its branch, or, with `updated`, one its work was pushed to. */
  pullRequest?: { repo: string; number: number; url: string; draft: boolean; updated?: true };
  /** The draft pull request the run answers, and the run whose draft it is. */
  followUp?: { of: string; number: number; url: string };
}

/** How a finished run's work can be taken out of the app, as things stand. Finding out changes nothing. */
export interface Taking {
  /** The folder the run's project was copied from, and whether the work can be put on a branch in it. Absent when the project came from anywhere else. */
  home?: { folder: string } & HomeStanding;
  /** The work as a patch: the name of the file, and what git is told in the project's folder to make its changes there. Absent when there is none. */
  patch?: { name: string; command: string };
}

/** A run's event as it happens, for whoever listens to every run at once. */
export interface Heard {
  id: string;
  title: string;
  event: RunEvent;
}

export type RunMessage =
  | { type: "event"; event: RunEvent }
  /**
   * A piece of the reply an agent is writing. With `restart`, what was sent of that reply so far is withdrawn.
   * With `thinking`, no text: that many characters of reasoning arrived, which are counted and not shown.
   */
  | { type: "text"; agent: string; role: RoleId; kind: ArtifactKind; subject?: string; chunk: string; restart?: true; thinking?: number }
  | { type: "end" };

export interface FileChange {
  path: string;
  change: "added" | "modified" | "removed";
  diff: string;
}

export interface RunManagerOptions {
  dataDir: string;
  /** Bundled starting projects, by name. */
  samples?: Record<string, string>;
  /** The provider for real runs. Called once per run, so a missing key is reported when a run is started. */
  provider?: () => ModelProvider;
  defaultModel?: string;
  /** Which model does what, where the owner chose in the app. A run that is started with its own models keeps those. */
  chosen?: () => { strong?: string; fast?: string; roles?: Partial<Record<RoleId, string>> };
  /** How fast demo replies are written. */
  demoPace?: { chunkChars: number; delayMs: number };
  /** Where a repository is fetched from. Replaced in tests. */
  cloneUrl?: (repo: string) => string;
  /**
   * How the commands of a run are isolated. Left out, the manager finds out for itself (ENSEMBLE_SANDBOX) and
   * hides its own data folder, where the settings and every other run are kept.
   */
  sandbox?: Sandbox;
  /** Tokens every real run together may use in a day. 0 is no limit. Asked each time a run starts. */
  dailyTokens?: () => number;
  /**
   * Dollars the model account may use in a day, and where to read what it has used. The figures are the model
   * service's own, so they count spending from anywhere, not only from this app.
   */
  dailyUsd?: () => number;
  /** The model a boosted agent is moved to, when one has been chosen. */
  boostModel?: () => string | undefined;
  /** The team's wiki. Every run is shown the pages that bear on its request; no run writes to it. */
  wiki?: Wiki;
  /**
   * What the owner lets a run's roles use from outside the project: the web, and the tools on servers they
   * connected. Asked once for each real run, with what the run was asked to do. The demo is handed nothing.
   */
  outside?: (request: { title: string; body: string }) => (role: RoleId) => readonly ToolBox[];
  /**
   * What the owner tells each role for every job, read at the start of each real run. A run that is picked up
   * keeps what it was told when it began, which its log holds. The demo is told nothing.
   */
  instructions?: () => Promise<RoleInstructions>;
  /**
   * What makes embeddings, where the model service does. With it, the passages of code a role searches for are
   * put in order by what they mean as well as by their words. The demo is handed none.
   */
  embedder?: Embedder;
  account?: { read(options?: { fresh?: boolean }): Promise<AccountReading | null> };
  /** How often the account is read while runs are going. */
  watchMs?: number;
  /** The clock. Replaced in tests. */
  now?: () => Date;
}

export interface Usage {
  /** Tokens real runs have used since midnight. */
  tokens: number;
  /** The most they may use in a day. 0 is no limit. */
  limit: number;
  /** When the count starts again. */
  resetsAt: string;
}

interface Meta {
  id: string;
  title: string;
  source: string;
  startedAt: string;
  /** Whether the run called a real model. Absent from runs kept before this was recorded. */
  spends?: boolean;
  /** What the run was started with, for continuing it or starting it again. Absent from runs kept before this was recorded. */
  request?: StartRequest;
  /** The commit the folder stood at in git when it was copied. Absent where git had none to give, and from runs kept before this was recorded. */
  stood?: string;
}

/** The folder a run worked on a copy of, as the app itself wrote it down. A label or a log can come from elsewhere, and is not asked. */
const folderOf = (meta: Meta): string | undefined => (meta.request?.source === "folder" && typeof meta.request.folder === "string" && meta.request.folder !== "" ? meta.request.folder : undefined);

/** What a run's work needs to reach its log and the people watching it. */
type Wiring = Pick<RunOptions, "store" | "runId" | "onEvent" | "onText" | "onRestart" | "onThinking" | "onControls" | "signal" | "approve" | "permit">;

/** What a run was started with, and how much of it is known. */
interface Known {
  request: StartRequest;
  /** Everything it was started with is known, so it can be started again as it was. */
  whole: boolean;
  /** The command that runs its tests is known, so it can go on to run them. */
  tests: boolean;
}

/**
 * What a run was started with. Runs kept before that was recorded are read from their label and their log: the
 * demo and the bundled samples are always started the same way, and for any other run the test command is the
 * one the log saw run and the test folder is where its suite was written. What installs such a project is not
 * in the log at all, so it cannot be started again as it was.
 */
/** Why a run cannot be started over as it was, or undefined when it can. */
function cannotRestart(from: Known | undefined): string | undefined {
  if (from === undefined) return "Nothing here says what this run was started with, so it cannot be started over from here.";
  if (!from.whole) return "To start this run over, use New run: it was started before the app kept what a run is started with.";
  return undefined;
}

function known(meta: Meta, events: readonly RunEvent[]): Known | undefined {
  if (meta.request !== undefined) return { request: meta.request, whole: true, tests: true };
  const started = events.find((e) => e.type === "run.started");
  const sample = /^sample: (.+)$/.exec(meta.source)?.[1];
  const repo = /^copy of github\.com\/(.+)$/.exec(meta.source)?.[1];
  const folder = /^copy of (.+)$/.exec(meta.source)?.[1];
  const where: Pick<StartRequest, "source" | "sample" | "repo" | "folder"> | undefined =
    meta.source === "demo" ? { source: "demo" } : sample !== undefined ? { source: "sample", sample } : repo !== undefined ? { source: "github", repo } : folder !== undefined ? { source: "folder", folder } : undefined;
  if (where === undefined) return undefined;
  const bundled = where.source === "demo" || where.source === "sample";
  const ran = events.find((e) => e.type === "command.ran");
  const testCommand = ran?.type === "command.ran" ? ran.command : where.source === "sample" ? "node --test" : undefined;
  const suite = events.find((e) => e.type === "artifact.accepted" && e.kind === "test_suite");
  const firstTest = suite?.type === "artifact.accepted" ? (suite.artifact as { files?: { path?: string }[] }).files?.[0]?.path : undefined;
  const testDir = bundled || firstTest === undefined || !firstTest.includes("/") ? undefined : firstTest.slice(0, firstTest.indexOf("/") + 1);
  const models = started?.type === "run.started" ? started.models : undefined;
  const calls = started?.type === "run.started" ? started.limits?.maxModelCalls : undefined;
  return {
    request: {
      ...where,
      title: started?.type === "run.started" ? started.request.title : meta.title,
      body: started?.type === "run.started" ? started.request.body : "",
      ...(testCommand === undefined ? {} : { testCommand }),
      ...(testDir === undefined ? {} : { testDir }),
      ...(models === undefined ? {} : { models: { strong: models.strong, fast: models.fast, roles: models.roles } }),
      ...(calls === undefined || calls === DEFAULT_CONFIG.budget.maxModelCalls ? {} : { maxModelCalls: calls }),
    },
    whole: bundled,
    tests: bundled || ran !== undefined,
  };
}

interface ActiveRun {
  events: RunEvent[];
  listeners: Set<(message: RunMessage) => void>;
  abort: AbortController;
  decide?: (decision: ApprovalDecision) => void;
  /**
   * An answer to the plan that came after the run was picked up and before it was back at its plan. A run that
   * goes on shows the plan it stopped on at once, and takes a moment to come back to it.
   */
  early?: ApprovalDecision;
  /** True once the run has asked for an answer to its plan since it began or was picked up. */
  asked?: boolean;
  /** The tools an agent has asked for that wait on the person's yes or no, each with how to give it. */
  asks: Map<string, (decision: PermitDecision) => void>;
  /** What a person can do to the run's agents, once the run has started. */
  controls?: RunControls;
  /** The most tokens this run may still use, counted against the day. 0 for the demo. */
  allowance: number;
  /** For a run that was told to go on: how long its log was then. Until the log grows, it still ends with the stop. */
  continuedAt?: number;
}

const tokensOf = (events: readonly RunEvent[], since = 0): number =>
  events.reduce((sum, e) => (e.type === "model.responded" && Date.parse(e.at) >= since ? sum + e.inputTokens + e.outputTokens : sum), 0);

const exists = (target: string): Promise<boolean> =>
  stat(target).then(
    () => true,
    () => false,
  );

/** How long a copy of a repository fetched for reading is used before it is fetched again, and how many are kept. */
const READING_FRESH_MS = 10 * 60_000;
const READING_KEPT = 6;

/** Why the work of a run that ended short is not put in a folder of the owner's. What had landed can still be saved as a patch. */
const NOT_FINISHED = "Work is put in your folder from a run that finished with every check passed, and this one did not.";

export class RunError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class RunManager {
  private readonly active = new Map<string, ActiveRun>();
  /** What was last found of this machine's installers, and when. */
  private machineSeen: { at: number; machine: Machine } | undefined;
  /** Real runs that hold part of the day's tokens: from the moment they are let in until they end. */
  private readonly holding = new Set<ActiveRun>();
  /** Starts are let in one at a time, so two cannot both be given the same tokens. */
  private admitting: Promise<void> = Promise.resolve();
  private watching: ReturnType<typeof setInterval> | undefined;
  private found: Promise<Sandbox> | undefined;
  /** Tokens something other than a run has used since a moment, such as the conversations with the aide. */
  private also: ((since: number) => Promise<number>) | undefined;
  /** Repositories being fetched to be read, so that two readers of one share the fetch. */
  private readonly fetching = new Map<string, Promise<string>>();
  /** Whoever listens to every run at once: what tells the owner that a run needs them. */
  private readonly watchers = new Set<(heard: Heard) => void>();
  /** The runs whose drafts a run is being started to answer right now, so that two presses start one. */
  private readonly answering = new Set<string>();
  /** The runs whose work is being put on a branch in a folder right now, so that two presses add one. */
  private readonly homing = new Set<string>();

  constructor(private readonly options: RunManagerOptions) {}

  /** How this manager's runs execute commands. */
  sandbox(): Promise<Sandbox> {
    this.found ??= this.options.sandbox !== undefined ? Promise.resolve(this.options.sandbox) : projectSandbox([this.options.dataDir]);
    return this.found;
  }

  /** The same for one run, or a refusal where its commands may not run. What the demo runs is this app's own, so it needs a sandbox only where one was asked for. */
  private async sandboxFor(demo: boolean): Promise<Sandbox> {
    const sandbox = await this.sandbox();
    const { status } = sandbox;
    if (status.kind !== "none" || !status.refuses) return sandbox;
    if (demo && status.unasked === true) return detectSandbox({ mode: "off" });
    const instead = status.unasked === true ? " To run them as your own account instead, start the app with ENSEMBLE_SANDBOX=auto." : "";
    throw new RunError(503, `Runs are switched off on this machine: the commands of a run must be isolated here, and ${status.reason}.${instead}`);
  }

  /** Count something else's tokens toward the day, as well as the runs'. */
  countAlso(tokensSince: (since: number) => Promise<number>): void {
    this.also = tokensSince;
  }

  /**
   * Whether the day has anything left for a conversation. Refuses in the same words a run would be refused in,
   * so that a person meets one limit and not two.
   */
  async mayTalk(): Promise<void> {
    const over = await this.overSpent();
    if (over !== undefined) {
      throw new RunError(over.status, over.status === 429 ? "Today's spending limit is reached, so the aide cannot answer until midnight. The limit can be raised in Settings." : "Today's spending cannot be checked right now, so the aide cannot answer. Try again in a minute.");
    }
    const available = await this.available();
    if (available !== undefined && available <= 0) {
      throw new RunError(429, "Today's token limit is used up, so the aide cannot answer until midnight. The limit can be raised in Settings.");
    }
  }

  /**
   * Whether the day has anything left for the wiki's embeddings, which spend from the same day as the runs. What
   * this throws is shown as the reason pages are being found by their words alone.
   */
  async mayEmbed(): Promise<void> {
    const over = await this.overSpent();
    if (over !== undefined) throw new RunError(over.status, over.status === 429 ? "Today's spending limit is reached, so no embeddings are made until midnight." : "Today's spending cannot be checked right now, so no embeddings are made.");
    const available = await this.available();
    if (available !== undefined && available <= 0) throw new RunError(429, "Today's token limit is used up, so no embeddings are made until midnight.");
  }

  /** What real runs have used today, and what they may. */
  async usage(): Promise<Usage> {
    const now = (this.options.now ?? (() => new Date()))();
    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    const next = new Date(midnight);
    next.setDate(next.getDate() + 1);
    const root = path.join(this.options.dataDir, "runs");
    const ids = (await exists(root)) ? (await readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name) : [];
    let tokens = 0;
    for (const id of ids) {
      const meta = await this.meta(id).catch(() => null);
      // A run from more than a week ago cannot still be spending.
      if (meta === null || Date.parse(meta.startedAt) < midnight.getTime() - 7 * 86_400_000) continue;
      // Runs kept before this was recorded: a real run is one that is not the demo and has a workspace.
      const spends = meta.spends ?? (meta.source !== "demo" && (await exists(path.join(this.dir(id), "workspace"))));
      if (spends) tokens += tokensOf(await this.events(id), midnight.getTime());
    }
    tokens += (await this.also?.(midnight.getTime())) ?? 0;
    return { tokens, limit: Math.max(0, this.options.dailyTokens?.() ?? 0), resetsAt: next.toISOString() };
  }

  /**
   * Tokens a new run may be given today. Runs still going hold on to the rest of what they were given, so the
   * limit holds even when several run side by side.
   */
  private async available(): Promise<number | undefined> {
    const usage = await this.usage();
    if (usage.limit === 0) return undefined;
    let held = 0;
    for (const run of this.holding) held += Math.max(0, run.allowance - tokensOf(run.events));
    return usage.limit - usage.tokens - held;
  }

  /**
   * Whether the day's dollars are used up, by the model service's own count. Returns the words to refuse or
   * stop a run with, or nothing when runs may go on.
   */
  private async overSpent(): Promise<{ status: number; message: string } | undefined> {
    const limit = this.options.dailyUsd?.() ?? 0;
    if (limit <= 0 || this.options.account === undefined) return undefined;
    const reading = await this.options.account.read({ fresh: true });
    // No key, or a model service with no account to ask: there are no dollars to count.
    if (reading === null) return undefined;
    if (reading.view === undefined) {
      // A limit that cannot be checked holds nothing, so nothing starts until it can be.
      return { status: 503, message: `Today's spending cannot be checked, so no run can start. ${reading.problem ?? ""} Try again in a minute, or take the dollar limit off in Settings.`.replace("  ", " ") };
    }
    // An older plan is not billed in dollars; its own session and weekly limits are the ceiling.
    if (reading.view.legacy !== undefined) return undefined;
    if (reading.view.todayUsd >= limit) {
      const dollars = (n: number): string => `$${n.toFixed(2)}`;
      return { status: 429, message: `Today's spending limit is reached: Ollama reports ${dollars(reading.view.todayUsd)} used today, and the limit is ${dollars(limit)}. Runs can start again after midnight, or raise the limit in Settings.` };
    }
    return undefined;
  }

  /** While real runs are going, the account is read every minute, and the runs are stopped once the day's dollars are used up. */
  private watch(): void {
    if (this.watching !== undefined || (this.options.dailyUsd?.() ?? 0) <= 0 || this.options.account === undefined) return;
    this.watching = setInterval(() => {
      if (this.holding.size === 0) {
        clearInterval(this.watching);
        this.watching = undefined;
        return;
      }
      void this.overSpent().then((over) => {
        // Not being able to read the figures for a moment does not stop work that was let in; reaching the limit does.
        if (over === undefined || over.status !== 429) return;
        for (const run of this.holding) this.end(run, "stopped: today's spending limit was reached");
      });
    }, this.options.watchMs ?? 60_000);
    this.watching.unref();
  }

  /** Give a real run its share of the day, or refuse it. One start at a time passes through here. */
  private admit(run: ActiveRun): Promise<void> {
    const turn = this.admitting.then(async () => {
      const over = await this.overSpent();
      if (over !== undefined) throw new RunError(over.status, over.message);
      const available = await this.available();
      if (available !== undefined && available <= 0) {
        throw new RunError(
          429,
          "Today's token limit is used up, counting what the runs still going may use. Runs can start again after midnight, or raise the limit in Settings.",
        );
      }
      run.allowance = Math.min(DEFAULT_CONFIG.budget.maxTokens, available ?? Infinity);
      this.holding.add(run);
      this.watch();
    });
    this.admitting = turn.catch(() => undefined);
    return turn;
  }

  get samples(): string[] {
    return Object.keys(this.options.samples ?? {});
  }

  /** Where a bundled sample project is kept, for reading it. */
  sampleDir(name: string): string | undefined {
    return this.options.samples?.[name];
  }

  /** A run's own copy of its project, as the team left it, for reading. Undefined for a run that has none here. */
  async copyOf(id: string): Promise<string | undefined> {
    const dir = path.join(this.dir(id), "workspace");
    return (await exists(dir)) ? dir : undefined;
  }

  /**
   * A copy of a public repository to read, fetched without credentials when it is first asked for and again once
   * the copy is old. Only a few are kept. Nothing is ever run in one, and nothing in one can push anywhere.
   */
  reading(repo: string): Promise<string> {
    const going = this.fetching.get(repo);
    if (going !== undefined) return going;
    const fetched = this.fetchToRead(repo).finally(() => this.fetching.delete(repo));
    this.fetching.set(repo, fetched);
    return fetched;
  }

  private async fetchToRead(repo: string): Promise<string> {
    if (!/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/.test(repo)) throw new RunError(400, `"${repo.slice(0, 80)}" is not the name of a repository. Give it as owner/name.`);
    const root = path.join(this.options.dataDir, "reading");
    const home = path.join(root, repo.replace("/", "--").toLowerCase());
    const copy = path.join(home, "copy");
    const marker = path.join(home, "fetched");
    const age = await stat(marker).then((s) => Date.now() - s.mtimeMs, () => Infinity);
    if (age < READING_FRESH_MS && (await exists(copy))) return copy;
    await rm(home, { recursive: true, force: true });
    await mkdir(home, { recursive: true });
    try {
      await this.clone(repo, copy);
    } catch (error) {
      await rm(home, { recursive: true, force: true });
      throw error;
    }
    await writeFile(marker, "", "utf8");
    // The oldest copies make room for this one.
    const kept = await Promise.all((await readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory()).map(async (e) => ({ dir: path.join(root, e.name), at: await stat(path.join(root, e.name, "fetched")).then((s) => s.mtimeMs, () => 0) })));
    for (const old of kept.sort((a, b) => b.at - a.at).slice(READING_KEPT)) await rm(old.dir, { recursive: true, force: true });
    return copy;
  }

  private dir(id: string): string {
    if (!/^[a-z0-9-]+$/.test(id)) throw new RunError(404, "no such run");
    return path.join(this.options.dataDir, "runs", id);
  }

  private async meta(id: string): Promise<Meta> {
    try {
      return JSON.parse(await readFile(path.join(this.dir(id), "meta.json"), "utf8")) as Meta;
    } catch {
      throw new RunError(404, "no such run");
    }
  }

  /** Every event of a run so far. */
  async events(id: string): Promise<RunEvent[]> {
    const live = this.active.get(id);
    if (live !== undefined) return [...live.events];
    await this.meta(id);
    const file = path.join(this.dir(id), "events.jsonl");
    return (await exists(file)) ? readJsonl(file) : [];
  }

  async summary(id: string): Promise<RunSummary> {
    const meta = await this.meta(id);
    const run = this.active.get(id);
    const live = run !== undefined;
    const events = await this.events(id);
    const view = projectRun(events);
    const unfinished = view.status === "running" || view.status === "awaiting_approval";
    const at = standing(events);
    const stopped = !live && view.status !== "succeeded";
    const from = known(meta, events);
    const noContinue = stopped ? await this.cannotContinue(id, at, from) : undefined;
    const noRestart = stopped ? cannotRestart(from) : undefined;
    // A run that was just told to go on has not written that into its log yet. Its log still ends with the stop,
    // and it is going all the same.
    const pickingUp = run?.continuedAt !== undefined && run.events.length === run.continuedAt;
    return {
      id,
      title: meta.title,
      source: meta.source,
      startedAt: meta.startedAt,
      status: pickingUp ? "running" : unfinished && !live ? "interrupted" : view.status,
      ...(view.reason === undefined || pickingUp ? {} : { reason: view.reason }),
      modelCalls: view.modelCalls,
      tokens: view.tokens,
      live,
      canContinue: stopped && noContinue === undefined,
      canRestart: stopped && noRestart === undefined,
      ...(noContinue === undefined ? {} : { whyNotContinue: noContinue }),
      ...(noRestart === undefined ? {} : { whyNotRestart: noRestart }),
      ...(stopped && at.ended?.cause !== undefined ? { cause: at.ended.cause } : {}),
      // Only a run that is going can be answered. What a log says was asked before the app last stopped waits for nobody.
      asks: run === undefined ? 0 : view.asks.filter((ask) => run.asks.has(ask.id)).length,
      cannotDo: view.cannotDo,
      ...(view.by === undefined ? {} : { by: view.by }),
      ...(meta.request?.source === "github" && typeof meta.request.repo === "string" ? { repo: meta.request.repo } : {}),
      ...(folderOf(meta) === undefined ? {} : { folder: folderOf(meta) as string }),
      commits: view.commits.length,
      ...(view.branch === undefined ? {} : { branch: view.branch }),
      ...(view.home === undefined ? {} : { home: view.home }),
      ...(view.pullRequest === undefined ? {} : { pullRequest: view.pullRequest }),
      ...(meta.request?.followUp === undefined ? {} : { followUp: { of: meta.request.followUp.of, number: meta.request.followUp.number, url: meta.request.followUp.url } }),
    };
  }

  /**
   * What a finished run brings to be offered as a pull request, or the reason it has nothing to offer. The
   * words of the pull request are the engine's own, kept when the run ended: its release note, with what the
   * harness verified and what it looked up, from the run's log.
   */
  async offer(id: string): Promise<{
    id: string;
    repo: string;
    ledger: string;
    workspace: string;
    branch: string;
    title: string;
    body: string;
    commits: number;
    followUp?: { number: number; url: string; head: string };
  }> {
    const run = await this.summary(id);
    const follow = (await this.meta(id)).request?.followUp;
    if (run.live) throw new RunError(409, follow === undefined ? "This run is still going. A pull request is opened from a run that has finished." : "This run is still going. Its work is pushed to the draft once it has finished.");
    if (run.status !== "succeeded") {
      throw new RunError(409, follow === undefined ? "A pull request is opened from a run that finished with every check passed, and this one did not." : "Work is pushed to the draft from a run that finished with every check passed, and this one did not.");
    }
    if (run.pullRequest?.updated === true) throw new RunError(409, `This run's work is on pull request ${run.pullRequest.number} already: ${run.pullRequest.url}`);
    if (run.pullRequest !== undefined) throw new RunError(409, `A pull request is open for this run already: ${run.pullRequest.url}`);
    if (run.repo === undefined) throw new RunError(409, "This run was not started on a repository from GitHub, so there is nowhere to open a pull request.");
    if (run.branch === undefined || run.commits === 0) {
      throw new RunError(409, follow === undefined ? "This run recorded no commits, so there is nothing to open a pull request from." : "This run recorded no commits, so there is nothing to push to the draft.");
    }
    const kept = await readFile(path.join(this.dir(id), "pull-request.json"), "utf8").then(
      (text) => JSON.parse(text) as { title?: unknown; body?: unknown },
      () => ({}) as { title?: unknown; body?: unknown },
    );
    return {
      id,
      repo: run.repo,
      ledger: this.ledgerDir(id),
      workspace: path.join(this.dir(id), "workspace"),
      branch: run.branch,
      title: typeof kept.title === "string" && kept.title !== "" ? kept.title : run.title,
      body: typeof kept.body === "string" ? kept.body : "",
      commits: run.commits,
      ...(follow === undefined ? {} : { followUp: { number: follow.number, url: follow.url, head: follow.head } }),
    };
  }

  /** The record of a finished run's commits, to be read. Refused with the reason where there is none. */
  private async recorded(id: string): Promise<{ run: RunSummary; meta: Meta; ledger: GitLedger }> {
    const run = await this.summary(id);
    const meta = await this.meta(id);
    if (run.live) throw new RunError(409, "This run is still going. Its work can be taken once it has finished.");
    if (run.branch === undefined || run.commits === 0) throw new RunError(409, "This run recorded no commits, so there is no work of it to take.");
    const ledger = await GitLedger.existing(this.ledgerDir(id), path.join(this.dir(id), "workspace"), run.branch);
    if (ledger === undefined) throw new RunError(409, "This run's record of its commits is not on this server, so there is no work of it to take.");
    return { run, meta, ledger };
  }

  /**
   * How a finished run's work can be taken out of the app as things stand: on a branch in the folder its project
   * was copied from, and as a patch. The branch is worked out in full to say so, and nothing is changed anywhere.
   */
  async taking(id: string): Promise<Taking> {
    const folder = folderOf(await this.meta(id));
    try {
      const { run, meta, ledger } = await this.recorded(id);
      const name = `ensemble-${id}.patch`;
      return {
        ...(folder === undefined ? {} : { home: { folder, ...(run.status === "succeeded" ? await homeStanding(ledger, folder, meta.stood) : { can: false, there: false, why: NOT_FINISHED }) } }),
        patch: { name, command: await patchCommand(name, folder) },
      };
    } catch (error) {
      if (!(error instanceof RunError) || error.status !== 409) throw error;
      return folder === undefined ? {} : { home: { folder, can: false, there: false, why: error.message } };
    }
  }

  /**
   * Put a finished run's work on a branch in the folder its project was copied from, and write into the run's
   * log that it was done. The one new branch is all that is written there. Two presses at once add one.
   */
  async takeHome(id: string): Promise<RunSummary> {
    if (this.homing.has(id)) throw new RunError(409, "This run's work is being put on a branch already.");
    this.homing.add(id);
    try {
      const { run, meta, ledger } = await this.recorded(id);
      const folder = folderOf(meta);
      if (folder === undefined) throw new RunError(409, "This run did not work on a copy of a folder on this machine, so there is no folder to put its work in.");
      if (run.status !== "succeeded") throw new RunError(409, NOT_FINISHED);
      const done = await bringHome(ledger, folder, meta.stood);
      if (done.can) await this.noted(id, { type: "branch.added", branch: done.branch, base: done.base.sha, commits: done.commits, by: "you" });
      else if (!done.there) throw new RunError(409, done.why);
      return await this.summary(id);
    } finally {
      this.homing.delete(id);
    }
  }

  /** What a finished run's commits changed, as a patch, with the name it is saved under. */
  async patch(id: string): Promise<{ name: string; bytes: Buffer }> {
    const { ledger } = await this.recorded(id);
    return { name: `ensemble-${id}.patch`, bytes: await ledger.patch() };
  }

  /** Where what came back on a run's draft is kept, beside its log. */
  private readingFile(id: string): string {
    return path.join(this.dir(id), "draft.json");
  }

  /** What came back on a run's draft when it was last read, or undefined before the first reading. */
  async drafted(id: string): Promise<DraftReading | undefined> {
    await this.meta(id);
    return readFile(this.readingFile(id), "utf8").then(
      (text) => JSON.parse(text) as DraftReading,
      () => undefined,
    );
  }

  /** Keep what was just read on a run's draft, in place of what was read before. */
  async keepReading(id: string, reading: DraftReading): Promise<void> {
    await this.meta(id);
    const file = this.readingFile(id);
    const next = `${file}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(next, JSON.stringify(reading, null, 2) + "\n", "utf8");
    await rename(next, file);
  }

  /** The runs that follow up a run's draft, oldest first: every run started to answer what came back on it. */
  private async followUpsOf(id: string): Promise<{ id: string; follow: FollowUp }[]> {
    const root = path.join(this.options.dataDir, "runs");
    if (!(await exists(root))) return [];
    const found: { id: string; startedAt: string; follow: FollowUp }[] = [];
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === id) continue;
      const meta = await this.meta(entry.name).catch(() => undefined);
      const follow = meta?.request?.followUp;
      if (meta !== undefined && follow !== undefined && follow.of === id) found.push({ id: entry.name, startedAt: meta.startedAt, follow });
    }
    return found.sort((a, b) => a.startedAt.localeCompare(b.startedAt)).map(({ id: one, follow }) => ({ id: one, follow }));
  }

  /**
   * Why what came back on a run's draft cannot be answered from it, or undefined when it can. The draft's
   * branch carries the work of one run at a time: the last one that pushed to it is the one it is answered from.
   */
  private async cannotAnswer(id: string): Promise<{ why: string; run?: string } | undefined> {
    const run = await this.summary(id);
    if (run.live) return { why: "This run is still going." };
    if (run.pullRequest === undefined) return { why: "This run's work is on no pull request, so nothing came back to answer." };
    for (const later of await this.followUpsOf(id)) {
      if (this.active.has(later.id)) return { why: "A run that answers this draft is going.", run: later.id };
      if ((await this.summary(later.id)).pullRequest?.updated === true) return { why: "A later run pushed its work to this draft, so what came back is answered from there.", run: later.id };
    }
    return undefined;
  }

  /**
   * What came back on a run's draft as it was last read, whether it can be answered from this run, and which
   * runs took up what was said: this one and those it follows up, and those started from it. Nothing is asked
   * of GitHub to say so.
   */
  async draftView(id: string): Promise<DraftView> {
    const reading = await this.drafted(id);
    const noAnswer = await this.cannotAnswer(id);
    const answered: Record<string, string> = {};
    // Up the line of runs on the draft: each answered what it was started with.
    let at: string | undefined = id;
    for (let depth = 0; at !== undefined && depth < 100; depth += 1) {
      const follow: FollowUp | undefined = (await this.meta(at).catch(() => undefined))?.request?.followUp;
      for (const answer of follow?.answers ?? []) answered[answer] ??= at;
      at = follow?.of;
    }
    for (const later of await this.followUpsOf(id)) for (const answer of later.follow.answers) answered[answer] ??= later.id;
    const open = (one: { id: string }): boolean => answered[one.id] === undefined;
    const picks = {
      said: (reading?.said ?? []).filter((one) => open(one) && one.writes && !one.bot && one.state !== "approved").map((one) => one.id),
      failing: (reading?.failing ?? []).filter(open).map((one) => one.id),
    };
    return { reading: reading ?? null, ...(noAnswer === undefined ? {} : { noAnswer }), answered, picks };
  }

  /**
   * Start a run that answers what came back on a run's draft: the things the owner picked, and what they add
   * in their own words. It starts from the draft's branch as it was read, inherits how the first run was
   * installed, tested and given its models, and waits for the owner's approval of its plan like any other run.
   */
  async answerDraft(id: string, given: unknown): Promise<RunSummary> {
    const want = (typeof given === "object" && given !== null ? given : {}) as { said?: unknown; failing?: unknown; note?: unknown };
    const ids = (value: unknown): string[] => (Array.isArray(value) ? [...new Set(value.filter((one): one is string => typeof one === "string"))] : []);
    const note = typeof want.note === "string" ? want.note.trim() : "";
    if (note.length > 2_000) throw new RunError(400, `Keep what you add to 2,000 characters. This is ${note.length.toLocaleString("en-US")}.`);
    const reading = await this.drafted(id);
    if (reading === undefined) throw new RunError(409, "Read what came back on the draft first. Nothing here says what came back.");
    const said = ids(want.said);
    const failing = ids(want.failing);
    const unknown = [...said.filter((one) => !reading.said.some((kept) => kept.id === one)), ...failing.filter((one) => !reading.failing.some((kept) => kept.id === one))];
    if (unknown.length > 0) throw new RunError(400, "Something picked is not in what came back when the draft was last read. Read it again, and pick from that.");
    if (said.length === 0 && failing.length === 0 && note === "") throw new RunError(400, "Pick at least one thing to answer, or say in your own words what should change.");
    if (reading.state !== "open") throw new RunError(409, `The draft was ${reading.state} on GitHub when it was last read, so there is nothing to answer on it.`);
    const run = await this.summary(id);
    const meta = await this.meta(id);
    const from = meta.request;
    if (run.branch === undefined) throw new RunError(409, "Nothing here says which branch the draft is on.");
    const asked = from?.followUp?.asked ?? { title: from?.title ?? meta.title, body: from?.body ?? "" };
    const words = followUpRequest(
      reading,
      { said: reading.said.filter((one) => said.includes(one.id)), failing: reading.failing.filter((one) => failing.includes(one.id)), note },
      asked,
    );
    return this.start({
      source: "github",
      repo: reading.repo,
      title: words.title,
      body: words.body,
      ...(from?.setup ? { setup: from.setup } : {}),
      ...(from?.testCommand ? { testCommand: from.testCommand } : {}),
      ...(from?.testDir ? { testDir: from.testDir } : {}),
      ...(from?.models ? { models: from.models } : {}),
      ...(from?.maxModelCalls ? { maxModelCalls: from.maxModelCalls } : {}),
      ...(from?.team === undefined ? {} : { team: from.team }),
      followUp: { of: id, number: reading.number, url: reading.url, branch: run.branch, head: reading.head, answers: [...said, ...failing], asked },
    });
  }

  /** Check that a run may follow up the draft it says it answers, as things stand now. */
  private async mayFollow(follow: FollowUp, repo: string): Promise<void> {
    const shaped =
      typeof follow === "object" &&
      follow !== null &&
      typeof follow.of === "string" &&
      /^[a-z0-9-]+$/.test(follow.of) &&
      Number.isInteger(follow.number) &&
      typeof follow.url === "string" &&
      typeof follow.branch === "string" &&
      /^ensemble\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(follow.branch) &&
      !follow.branch.includes("..") &&
      typeof follow.head === "string" &&
      /^[0-9a-f]{40}$/.test(follow.head) &&
      Array.isArray(follow.answers) &&
      typeof follow.asked?.title === "string" &&
      typeof follow.asked.body === "string";
    if (!shaped) throw new RunError(400, "That does not say which draft the run answers.");
    const run = await this.summary(follow.of).catch(() => undefined);
    if (run === undefined) throw new RunError(409, "The run whose draft this answers is not on this server any more.");
    const refusal = await this.cannotAnswer(follow.of);
    if (refusal !== undefined) throw new RunError(409, refusal.why);
    if (run.pullRequest === undefined || run.pullRequest.number !== follow.number || run.pullRequest.repo.toLowerCase() !== repo.toLowerCase() || run.branch !== follow.branch) {
      throw new RunError(409, `The run whose draft this answers is not on pull request ${follow.number} of ${repo}.`);
    }
  }

  /** Write into a finished run's log something a person did to it afterwards, and tell whoever is watching. */
  async noted(id: string, body: EventBody): Promise<void> {
    await this.meta(id);
    if (this.active.has(id)) throw new RunError(409, "This run is still going.");
    const events = await this.events(id);
    const last = events.reduce((seq, event) => Math.max(seq, event.seq), 0);
    const title = events[0]?.type === "run.started" ? events[0].request.title : id;
    const heard = (event: RunEvent): void => {
      for (const watcher of this.watchers) {
        try {
          watcher({ id, title, event });
        } catch {
          // Nothing a listener does can reach the run.
        }
      }
    };
    new Recorder(id, new JsonlEventStore(path.join(this.dir(id), "events.jsonl")), () => new Date(), heard, last).emit(body);
  }

  /** Why a run that is not going cannot be picked up where it stopped, or undefined when it can. */
  private async cannotContinue(id: string, at: Standing, from: Known | undefined): Promise<string | undefined> {
    if (at.ended?.status === "succeeded") return "This run finished. There is nothing left of it to continue.";
    if (at.ended?.status === "rejected") return "This run ended when its plan was sent back. Start it again for a new plan.";
    if (at.started === undefined || at.started.developers < 1) return "This run stopped before its team had started, so there is nothing to pick up. Start it again instead.";
    if (!(await exists(path.join(this.dir(id), "workspace")))) return "This run was recorded somewhere else. It can be read here, and not continued.";
    // The copy of the project is here and the record of how it stood at the start is not: this app made the run,
    // before it kept that record.
    if (!(await exists(path.join(this.dir(id), "before.json")))) {
      return "This run was kept before the app could pick a run up where it stopped. It can be read here, and not continued.";
    }
    if (from === undefined) return "This run was recorded somewhere else. It can be read here, and not continued.";
    if (!from.tests) {
      return "This run was started before the app kept the command that runs a project's tests, and it stopped before it had run them. Start it again from New run.";
    }
    return undefined;
  }

  /** Every run, newest first. */
  async list(): Promise<RunSummary[]> {
    const root = path.join(this.options.dataDir, "runs");
    if (!(await exists(root))) return [];
    const ids = (await readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
    const all = await Promise.all(ids.map((id) => this.summary(id).catch(() => null)));
    return all.filter((s): s is RunSummary => s !== null).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  /**
   * Listen to every run at once: each event as it is written, with the run it belongs to. Nothing of the past is
   * heard, and nothing a listener does can reach the run: what it throws is dropped.
   */
  watchAll(listener: (heard: Heard) => void): () => void {
    this.watchers.add(listener);
    return () => this.watchers.delete(listener);
  }

  /** Listen to a run. The listener hears nothing about the past; read `events` first. */
  subscribe(id: string, listener: (message: RunMessage) => void): () => void {
    const run = this.active.get(id);
    if (run === undefined) {
      // A run that is over says so at once, but never before whoever asked holds the way to stop listening:
      // a listener that stops itself on the last message would otherwise be reaching for what it was not yet given.
      let stopped = false;
      queueMicrotask(() => {
        if (!stopped) listener({ type: "end" });
      });
      return () => {
        stopped = true;
      };
    }
    run.listeners.add(listener);
    return () => run.listeners.delete(listener);
  }

  /**
   * The folders and repositories that runs started on this machine worked on a copy of, newest first. Taken from
   * what each run was started with, as the app itself wrote it down, and not from a label or a log, which can
   * come from elsewhere.
   */
  async workedOn(): Promise<{ folders: string[]; repos: string[] }> {
    const root = path.join(this.options.dataDir, "runs");
    const folders = new Set<string>();
    const repos = new Set<string>();
    if (!(await exists(root))) return { folders: [], repos: [] };
    const ids = (await readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
    for (const id of ids.sort().reverse()) {
      const request = (await this.meta(id).catch(() => undefined))?.request;
      if (request?.source === "folder" && typeof request.folder === "string" && request.folder.trim() !== "") folders.add(request.folder.trim());
      if (request?.source === "github" && typeof request.repo === "string" && request.repo.trim() !== "") repos.add(request.repo.trim());
    }
    return { folders: [...folders], repos: [...repos] };
  }

  private async create(title: string, source: string, spends: boolean, request?: StartRequest, stood?: string): Promise<Meta> {
    const startedAt = (this.options.now ?? (() => new Date()))().toISOString();
    const id = `${startedAt.slice(0, 19).replace(/[-:T]/g, "")}-${randomBytes(3).toString("hex")}`;
    const meta: Meta = { id, title, source, startedAt, spends, ...(request === undefined ? {} : { request }), ...(stood === undefined ? {} : { stood }) };
    await mkdir(this.dir(id), { recursive: true });
    await writeFile(path.join(this.dir(id), "meta.json"), JSON.stringify(meta, null, 2), "utf8");
    return meta;
  }

  /**
   * Start a run. `by` is the standing order that asks, when no person's press does: it is written into the run's
   * log, and it is never taken from a request a page sends.
   */
  async start(request: StartRequest, options: { by?: string } = {}): Promise<RunSummary> {
    const demo = request.source === "demo";
    const title = (demo ? demoRequest.title : request.title)?.trim() ?? "";
    if (title === "") throw new RunError(400, "A run needs a title: what should the team do?");
    if (request.team !== undefined && !isTeamChoice(request.team)) {
      throw new RunError(400, `Say who works on the job as ${TEAM_CHOICES.map((one) => `"${one}"`).join(", ")}, or leave it out.`);
    }

    let from: string | undefined;
    if (request.source === "sample") {
      from = this.options.samples?.[request.sample ?? ""];
      if (from === undefined) throw new RunError(400, `There is no sample project named "${request.sample ?? ""}".`);
    } else if (request.source === "folder") {
      const folder = request.folder?.trim() ?? "";
      if (!path.isAbsolute(folder)) throw new RunError(400, "Give the folder as a full path, starting from the root of the disk.");
      if (!(await stat(folder).then((s) => s.isDirectory(), () => false))) throw new RunError(400, `${folder} is not a folder on this machine.`);
      // The app's own folder holds the saved key, the password and every run. It is never handed to a team.
      const [given, own] = await Promise.all([realpath(folder), realpath(this.options.dataDir).catch(() => path.resolve(this.options.dataDir))]);
      const inside = (child: string, parent: string): boolean => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
      if (inside(given, own) || inside(own, given)) {
        throw new RunError(400, "That folder is, or holds, this app's own data. Choose the folder of a project instead.");
      }
      from = folder;
    }
    const repo = request.repo?.trim().replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/$/, "") ?? "";
    if (request.source === "github" && !/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/.test(repo)) {
      throw new RunError(400, "Give the repository as owner/name, for example octocat/hello-world.");
    }
    // Absent and null are the same: no draft is answered.
    const follow = request.followUp ?? undefined;
    if (follow !== undefined) {
      if (request.source !== "github") throw new RunError(400, "Only a run on a repository from GitHub can answer a draft pull request.");
      if (this.answering.has(String(follow.of))) throw new RunError(409, "A run that answers this draft is starting.");
      await this.mayFollow(follow, repo);
    }
    // Every run executes a test command. Where that must be isolated and cannot be, nothing starts.
    const sandbox = await this.sandboxFor(demo);
    if (follow !== undefined) {
      if (this.answering.has(follow.of)) throw new RunError(409, "A run that answers this draft is starting.");
      this.answering.add(follow.of);
    }
    const run: ActiveRun = { events: [], listeners: new Set(), abort: new AbortController(), asks: new Map(), allowance: 0 };
    try {
      if (!demo) await this.admit(run);
      return await this.begin(request, run, { demo, title, from, repo, sandbox, ...(options.by === undefined ? {} : { by: options.by }) });
    } catch (error) {
      // A run that never got going gives back what it was holding.
      this.holding.delete(run);
      throw error;
    } finally {
      if (follow !== undefined) this.answering.delete(follow.of);
    }
  }

  /** Who works on a job of a run that does not say. */
  get team(): TeamChoice {
    return resolveConfig().team;
  }

  /** The settings a run's team works under, from what the run was started with. */
  private configFor(request: StartRequest, maxTokens: number): TeamConfigInput {
    if (request.source === "demo") return demoConfig;
    const model = this.options.defaultModel ?? "strong";
    // What the run was started with comes first, then what the owner chose in Settings, then the app's own model.
    const chosen = this.options.chosen?.() ?? {};
    const asked = request.models?.strong || request.models?.fast ? request.models : chosen;
    return {
      models: { strong: asked?.strong || asked?.fast || model, fast: asked?.fast || asked?.strong || model },
      roleModels: { ...chosen.roles, ...request.models?.roles },
      ...(request.testCommand ? { testCommand: request.testCommand } : {}),
      ...(request.testDir ? { testDir: request.testDir.endsWith("/") ? request.testDir : `${request.testDir}/` } : {}),
      testTimeoutMs: 900_000,
      budget: { ...(request.maxModelCalls ? { maxModelCalls: request.maxModelCalls } : {}), maxTokens },
      ...(request.team === undefined ? {} : { team: request.team }),
    };
  }

  /** The model a run talks to: the scripted one for the demo, the real one otherwise. */
  private providerFor(demo: boolean, sandbox: Sandbox, past: readonly RunEvent[] = []): ModelProvider {
    if (demo) return new ScriptedProvider(demoScript(sandbox.status.kind !== "none" && resolveConfig(demoConfig).commands), this.options.demoPace ?? { chunkChars: 14, delayMs: 30 }).resumeAfter(past);
    if (this.options.provider === undefined) throw new RunError(400, "This server has no model provider. Only the demo can run.");
    try {
      return this.options.provider();
    } catch (error) {
      throw new RunError(400, error instanceof Error ? error.message : String(error));
    }
  }

  /** What a run's roles are handed from outside the project. Nothing for the demo, which calls no model and reaches nowhere. */
  private outsideFor(demo: boolean, request: { title: string; body: string }): Pick<RunOptions, "outside"> {
    return demo || this.options.outside === undefined ? {} : { outside: this.options.outside(request) };
  }

  /** What the owner tells each role, read now, for a run starting now. Nothing for the demo, which is the same every time. */
  private async instructionsFor(demo: boolean): Promise<Pick<RunOptions, "instructions">> {
    if (demo || this.options.instructions === undefined) return {};
    // A folder that cannot be read is no reason to refuse a run: it is told what the harness tells it, and no more.
    return { instructions: await this.options.instructions().catch(() => ({})) };
  }

  /** What a run's search of the code goes by besides words. Nothing for the demo, which spends nothing. */
  private meaningFor(demo: boolean): Pick<RunOptions, "embedder"> {
    return demo || this.options.embedder === undefined ? {} : { embedder: this.options.embedder };
  }

  /** Connect a run to its log on disk and to whoever is watching it. */
  private wire(id: string, run: ActiveRun, title: string): { wiring: Wiring; store: JsonlEventStore; onEvent: (event: RunEvent) => void } {
    // Someone watching must never be able to break the run they watch.
    const say = (message: RunMessage): void => {
      for (const listener of run.listeners) {
        try {
          listener(message);
        } catch {
          run.listeners.delete(listener);
        }
      }
    };
    const onEvent = (event: RunEvent): void => {
      run.events.push(event);
      say({ type: "event", event });
      for (const watcher of this.watchers) {
        try {
          watcher({ id, title, event });
        } catch {
          // A listener's trouble is its own.
        }
      }
    };
    const store = new JsonlEventStore(path.join(this.dir(id), "events.jsonl"));
    const wiring: Wiring = {
      store,
      runId: id,
      onEvent,
      onText: (call, chunk) => say({ type: "text", ...call, chunk }),
      onRestart: (call) => say({ type: "text", ...call, chunk: "", restart: true }),
      // Reasoning is not shown, only counted: how much of it arrived tells a watcher the model is at work.
      onThinking: (call, chars) => say({ type: "text", ...call, chunk: "", thinking: chars }),
      onControls: (controls) => {
        run.controls = controls;
      },
      signal: run.abort.signal,
      approve: () =>
        new Promise<ApprovalDecision>((resolve) => {
          // An answer that was given while the run was on its way back here is the answer. Once the run has
          // asked, an answer is only ever to a question that is open.
          const kept = run.early;
          delete run.early;
          run.asked = true;
          if (kept !== undefined) resolve(kept);
          else run.decide = resolve;
        }),
      // A tool that changes something outside the project waits here until the person answers on their page.
      permit: (request) =>
        new Promise<PermitDecision>((resolve) => {
          run.asks.set(request.ask, resolve);
        }),
    };
    return { wiring, store, onEvent };
  }

  /** The file that says a run was going. It outlives the app only when the app stopped under the run. */
  private marker(id: string): string {
    return path.join(this.dir(id), "going");
  }

  /** Set a run's work going in the background, and clear up after it however it ends. */
  private go(id: string, run: ActiveRun, wired: { store: JsonlEventStore; onEvent: (event: RunEvent) => void }, work: () => Promise<unknown>): void {
    this.active.set(id, run);
    void writeFile(this.marker(id), "", "utf8")
      .then(work)
      .catch((error: unknown) => {
        const last = run.events.reduce((seq, event) => Math.max(seq, event.seq), 0);
        const recorder = new Recorder(id, wired.store, () => new Date(), wired.onEvent, last);
        recorder.emit({ type: "run.finished", status: "failed", reason: `internal error: ${error instanceof Error ? error.message : String(error)}`, cause: { kind: "internal" } });
      })
      .finally(async () => {
        this.holding.delete(run);
        this.active.delete(id);
        run.asks.clear();
        await unlink(this.marker(id)).catch(() => undefined);
        for (const listener of run.listeners) listener({ type: "end" });
      });
  }

  private async begin(
    request: StartRequest,
    run: ActiveRun,
    { demo, title, from, repo, sandbox, by }: { demo: boolean; title: string; from: string | undefined; repo: string; sandbox: Sandbox; by?: string },
  ): Promise<RunSummary> {
    // Asked for before anything is created, so a missing key is an error message and not a broken run.
    const provider = this.providerFor(demo, sandbox);

    const sourceLabel = demo
      ? "demo"
      : request.source === "sample"
        ? `sample: ${request.sample}`
        : request.source === "github"
          ? `copy of github.com/${repo}`
          : `copy of ${from}`;
    // Kept with the run, so that it can be continued, or started again, with what it was given.
    const kept: StartRequest = {
      source: request.source,
      ...(request.sample ? { sample: request.sample } : {}),
      ...(from !== undefined && request.source === "folder" ? { folder: from } : {}),
      ...(request.source === "github" ? { repo } : {}),
      title,
      body: demo ? demoRequest.body : (request.body ?? ""),
      ...(request.setup ? { setup: request.setup } : {}),
      ...(request.testCommand ? { testCommand: request.testCommand } : {}),
      ...(request.testDir ? { testDir: request.testDir } : {}),
      ...(request.models ? { models: request.models } : {}),
      ...(request.maxModelCalls ? { maxModelCalls: request.maxModelCalls } : {}),
      ...(request.team === undefined || demo ? {} : { team: request.team }),
      ...((request.followUp ?? undefined) === undefined || request.source !== "github" ? {} : { followUp: request.followUp as FollowUp }),
    };
    // Where the folder stands now is where a branch of the run's work will start, whatever is done in it meanwhile.
    const stood = kept.folder === undefined ? undefined : await commitOf(kept.folder);
    const meta = await this.create(title, sourceLabel, !demo, kept, stood);
    const workspace = await Workspace.open(path.join(this.dir(meta.id), "workspace"), { sandbox });
    // What a real project is built with, how it is installed and tested, and what it asks of agents. The
    // bundled samples and the demo are started the way they always are.
    let reading: Reading | undefined;
    try {
      if (request.source === "github") {
        // A run that answers a draft starts where the draft's branch stood when what came back was read, and not
        // anywhere it has moved to since: what was picked was said about that.
        const at = await this.clone(repo, workspace.root, this.ledgerDir(meta.id), kept.followUp?.branch);
        if (kept.followUp !== undefined && at !== kept.followUp.head) {
          throw new RunError(409, `The branch of pull request ${kept.followUp.number} moved on GitHub after what came back on it was read. Read it again, and answer what it says now.`);
        }
      }
      if (request.source === "github" || request.source === "folder") {
        // A folder is read where it lies, so that what was installed in it is left behind when it is copied.
        const at = from === undefined ? workspace : await Workspace.open(from, { sandbox });
        reading = await readWorkspace(at, kept, await this.machine(workspace));
        // Told first, so that a tool is asked whether it runs the way the run will start it.
        workspace.configure(reading.setting);
        // A project this machine cannot build is turned away now, with the reason, and not as tests that fail.
        const cannot = await cannotRunHere(workspace, reading);
        if (cannot !== undefined) throw new RunError(400, cannot);
      }
      const leftOut = reading?.setting.ignore ?? [];
      if (from !== undefined) await copyProject(from, workspace.root, (relative) => isIgnoredBy(leftOut, relative));
    } catch (error) {
      await rm(this.dir(meta.id), { recursive: true, force: true });
      throw error;
    }
    // Before anything is installed, so that what installing fetches is never taken for the project.
    const ledger = await this.ledger(meta.id, workspace, kept.followUp?.branch);

    const wired = this.wire(meta.id, run, title);
    const config = { ...this.configFor(kept, run.allowance), ...reading?.config };
    const startedBy = by === undefined ? {} : { by };
    const install = demo ? undefined : (reading?.facts.setup?.command ?? request.setup);
    this.go(meta.id, run, wired, async () => {
      const body = kept.body ?? "";
      if (install !== undefined && install !== "") {
        // Installing a project is the one command that gets the network. It is still shut in everywhere else.
        const setup = await workspace.run(install, 900_000, { network: true });
        if (setup.exitCode !== 0) {
          // Recorded as a run that failed at once, so the viewer has one shape to deal with.
          const recorder = new Recorder(meta.id, wired.store, () => new Date(), wired.onEvent);
          recorder.emit({ type: "run.started", request: { title, body }, developers: 0, ...startedBy });
          if (reading !== undefined) recorder.emit(projectEvent(reading.facts));
          recorder.emit({ type: "run.finished", status: "failed", reason: `setup failed: \`${install}\`: ${setup.outputTail.slice(-600)}`, cause: { kind: "internal" } });
          return;
        }
      }
      const before = await snapshotWorkspace(workspace);
      await writeFile(path.join(this.dir(meta.id), "before.json"), JSON.stringify([...before]), "utf8");
      await this.keep(
        meta.id,
        await runTeam({
          request: { title, body },
          workspace,
          ...(ledger === undefined ? {} : { ledger }),
          // Each call says which run it is for, so a service that keeps accounts can add up a whole run.
          provider: demo ? provider : inSession(provider, `run:${meta.id}`),
          config,
          ...(reading === undefined ? {} : { project: reading.facts }),
          ...wired.wiring,
          ...(by === undefined ? {} : { startedBy: by }),
          ...(this.options.wiki === undefined ? {} : { wiki: this.options.wiki }),
          ...this.outsideFor(demo, { title, body }),
          ...this.meaningFor(demo),
          ...(await this.instructionsFor(demo)),
        }),
      );
    });
    return this.summary(meta.id);
  }

  /**
   * Pick a run up where it stopped. Everything its log holds is kept: the team goes on from there, in the same
   * copy of the project, and what happens next is added to the same log. `by` is "restart" when the app does
   * this itself, for a run that was going when it last stopped.
   */
  async continue(id: string, options: { note?: unknown; by?: "you" | "restart" } = {}): Promise<RunSummary> {
    this.dir(id);
    if (this.active.has(id)) throw new RunError(409, "This run is going. There is nothing to continue.");
    const meta = await this.meta(id);
    const events = await this.events(id);
    const from = known(meta, events);
    const refusal = await this.cannotContinue(id, standing(events), from);
    if (refusal !== undefined || from === undefined) throw new RunError(409, refusal ?? "This run cannot be continued.");
    const started = events[0];
    if (started?.type !== "run.started") throw new RunError(409, "This run's log does not begin with its start, so it cannot be continued.");
    const request = from.request;
    const note = typeof options.note === "string" ? options.note : "";

    const demo = request.source === "demo";
    const sandbox = await this.sandboxFor(demo);
    const run: ActiveRun = { events: [...events], listeners: new Set(), abort: new AbortController(), asks: new Map(), allowance: 0, continuedAt: events.length };
    // The day's limits hold for a run that goes on as they do for one that starts.
    if (!demo) await this.admit(run);
    try {
      const provider = this.providerFor(demo, sandbox, events);
      const tokensLeft = demo ? undefined : run.allowance;
      const before = new Map(JSON.parse(await readFile(path.join(this.dir(id), "before.json"), "utf8")) as [string, string][]);
      // The run goes on under what was read of its project when it began, and not under a second look at a
      // folder the run has since changed.
      const reading = readingFromLog(events, before);
      const config = { ...this.configFor(request, DEFAULT_CONFIG.budget.maxTokens), ...reading?.config };
      const given = resolveConfig(config);
      // What the run may have used in all once it goes on, so that the day's count sees what it still holds.
      run.allowance = demo ? 0 : resumeTerms(events, { budget: given.budget, reviewRounds: given.limits.reviewRounds, testRounds: given.limits.testRounds }, tokensLeft).limits.maxTokens;
      const workspace = await Workspace.open(path.join(this.dir(id), "workspace"), { sandbox });
      if (reading !== undefined) workspace.configure(reading.setting);
      const ledger = await this.ledger(id, workspace, request.followUp?.branch);
      const wired = this.wire(id, run, started.request.title);
      this.go(id, run, wired, async () =>
        this.keep(
          id,
          await runTeam({
            request: started.request,
            workspace,
            ...(ledger === undefined ? {} : { ledger }),
            // A run that goes on is the same run, so its calls are counted with the ones before.
            provider: demo ? provider : inSession(provider, `run:${id}`),
            config,
            ...(reading === undefined ? {} : { project: reading.facts }),
            ...wired.wiring,
            ...(this.options.wiki === undefined ? {} : { wiki: this.options.wiki }),
            ...this.outsideFor(demo, started.request),
            ...this.meaningFor(demo),
            resume: { events, before, by: options.by ?? "you", ...(note.trim() === "" ? {} : { note }), ...(tokensLeft === undefined ? {} : { tokensLeft }) },
          }),
        ),
      );
    } catch (error) {
      this.holding.delete(run);
      throw error;
    }
    return this.summary(id);
  }

  /** Start a run over: a new run, in a fresh copy of the project, with what this one was started with. */
  async again(id: string): Promise<RunSummary> {
    this.dir(id);
    const meta = await this.meta(id);
    const from = known(meta, await this.events(id));
    const refusal = cannotRestart(from);
    if (refusal !== undefined || from === undefined) throw new RunError(409, refusal ?? "This run cannot be started over.");
    return this.start(from.request);
  }

  /**
   * Called once when the app starts. A run that was going when the app last stopped is picked up where its log
   * ends, so that a restart, such as the one an update makes, costs a run no more than the replies that were
   * being written. A run is left for a person when the last time this was done for it, it started calls and none
   * came back: that run may be what takes the app down. Returns the runs that were picked up.
   */
  async recover(): Promise<string[]> {
    const root = path.join(this.options.dataDir, "runs");
    if (!(await exists(root))) return [];
    const picked: string[] = [];
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-z0-9-]+$/.test(entry.name) || this.active.has(entry.name) || !(await exists(this.marker(entry.name)))) continue;
      const id = entry.name;
      try {
        const at = standing(await this.events(id));
        if (at.ended !== undefined || at.stalled) throw new Error("left as it is");
        await this.continue(id, { by: "restart" });
        picked.push(id);
      } catch {
        // Whatever stood in the way, the run stays as it was, for a person to continue or start again.
        await unlink(this.marker(id)).catch(() => undefined);
      }
    }
    return picked;
  }

  /**
   * Fetch a public repository into `dest`, with no credentials and no prompt. What lands in the workspace is a
   * plain copy: there is nothing in it that could push anywhere. Its history is dropped, or, for a run, moved
   * out to `keep`, beside the workspace, where it becomes the run's ledger: the commit the project stood at is
   * then the one the run's own commits build on, so its branch can be offered back to where the project came from.
   */
  private async clone(repo: string, dest: string, keep?: string, branch?: string): Promise<string> {
    const url = (this.options.cloneUrl ?? ((r: string) => `https://github.com/${r}.git`))(repo);
    const env = { PATH: process.env["PATH"] ?? "/usr/bin:/bin", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", HOME: dest };
    await new Promise<void>((resolve, reject) => {
      execFile(
        "git",
        ["clone", "--depth", "1", "--quiet", ...(branch === undefined ? [] : ["--branch", branch, "--single-branch"]), "--", url, dest],
        { timeout: 180_000, env },
        (error) =>
          error
            ? reject(
                new RunError(
                  400,
                  branch === undefined
                    ? `github.com/${repo} could not be fetched. Check the name, and that the repository is public.`
                    : `The branch ${branch} could not be fetched from github.com/${repo}. Check that it is still there, and that the repository is public.`,
                ),
              )
            : resolve(),
      );
    });
    // The commit the project stands at, for whoever needs to know it was the one they asked for.
    const head = await new Promise<string>((resolve) => {
      execFile("git", [`--git-dir=${path.join(dest, ".git")}`, "rev-parse", "HEAD"], { timeout: 30_000, env }, (error, stdout) => resolve(error ? "" : String(stdout).trim()));
    });
    if (keep === undefined) {
      await rm(path.join(dest, ".git"), { recursive: true, force: true });
      return head;
    }
    await rm(keep, { recursive: true, force: true });
    // If it cannot be moved it is dropped, and the ledger starts from the project as it is.
    await rename(path.join(dest, ".git"), keep).catch(() => rm(path.join(dest, ".git"), { recursive: true, force: true }));
    return head;
  }

  /**
   * Keep the words a finished run would open a pull request with: the engine's own, built from the release note
   * and from what the run's log holds. They are kept so that they are the same words whenever the owner asks.
   */
  private async keep(id: string, result: { pullRequest?: { title: string; body: string } }): Promise<void> {
    if (result.pullRequest === undefined) return;
    await writeFile(path.join(this.dir(id), "pull-request.json"), JSON.stringify(result.pullRequest, null, 2) + "\n", "utf8").catch(() => undefined);
  }

  /**
   * Which installers this machine has for the stacks that can be installed more than one way. Asked where a
   * run's commands run, and kept for ten minutes: it takes a moment, and what is installed seldom changes.
   */
  private async machine(workspace: Workspace): Promise<Machine> {
    const now = Date.now();
    if (this.machineSeen === undefined || now - this.machineSeen.at > 600_000) this.machineSeen = { at: now, machine: await machineOf(workspace) };
    return this.machineSeen.machine;
  }

  /** Where a run's ledger is kept: beside its workspace, never in it. */
  private ledgerDir(id: string): string {
    return path.join(this.dir(id), "ledger.git");
  }

  /**
   * The run's ledger, made if it is not there. Undefined where git will not work, and the run goes on without
   * commits. A run's commits go on a branch of its own, or, for a run that answers a draft, on the draft's.
   */
  private ledger(id: string, workspace: Workspace, branch?: string): Promise<GitLedger | undefined> {
    return GitLedger.open(this.ledgerDir(id), workspace.root, { branch: branch ?? `ensemble/${id}` });
  }

  /** Sign or decline the plan a run is waiting on. */
  approve(id: string, decision: { approved: boolean; note?: string }, via?: string): void {
    this.dir(id);
    const run = this.active.get(id);
    // A run that was picked up again while its plan waited shows that plan from the first moment, and is back
    // at it a moment later. An answer given in between is to the same plan, so it is kept for the run.
    const onItsWay = run !== undefined && run.decide === undefined && run.early === undefined && run.asked !== true && run.continuedAt !== undefined && standing(run.events).waiting;
    if (run === undefined || (run.decide === undefined && !onItsWay)) throw new RunError(409, "This run is not waiting for an answer to its plan.");
    const note = decision.note?.trim() ?? "";
    if (!decision.approved && note === "") throw new RunError(400, "Say what should change, so the team knows why the plan was declined.");
    // It is the owner's answer wherever they gave it. Where that was not the app itself, the log says where.
    const answer: ApprovalDecision = { approved: decision.approved, by: "you", ...(note === "" ? {} : { note }), ...(via === undefined ? {} : { via }) };
    const decide = run.decide;
    if (decide === undefined) {
      run.early = answer;
      return;
    }
    delete run.decide;
    decide(answer);
  }

  /**
   * Say yes or no to a tool an agent of a run is waiting to use. The run writes the answer to its own log, and
   * on a yes it sends the tool what the person was shown.
   */
  answer(id: string, ask: string, allowed: unknown, via?: string): void {
    this.dir(id);
    if (typeof allowed !== "boolean") throw new RunError(400, "Say whether the tool may be used.");
    const run = this.active.get(id);
    const settle = run?.asks.get(ask);
    if (run === undefined || settle === undefined) throw new RunError(409, "Nothing is waiting for that answer any more.");
    run.asks.delete(ask);
    settle({ allowed, by: "you", ...(via === undefined ? {} : { via }) });
  }

  /**
   * One thing a person does to one agent of a run that is going. The run writes it to its own log. What comes
   * back is what the person is owed an answer to: the report a nudge asked for, the note as it was kept, the
   * model a boost moved the agent to.
   */
  operate(id: string, agent: string, action: string, body: { text?: unknown }): { ok: true; report?: string; note?: string; model?: string } {
    this.dir(id);
    const controls = this.active.get(id)?.controls;
    if (controls === undefined) throw new RunError(409, "This run has already finished.");
    try {
      switch (action) {
        case "pause":
          controls.pause(agent);
          return { ok: true };
        case "resume":
          controls.resume(agent);
          return { ok: true };
        case "boost": {
          const model = this.options.boostModel?.();
          if (model === undefined) throw new RunError(409, "No heavier model has been chosen. Choose one in Settings, under Boost.");
          controls.boost(agent, model);
          return { ok: true, model };
        }
        case "unboost":
          controls.unboost(agent);
          return { ok: true };
        case "nudge":
          return { ok: true, report: controls.nudge(agent) };
        case "message":
          return { ok: true, note: controls.tell(agent, typeof body.text === "string" ? body.text : "") };
        default:
          throw new RunError(404, "There is nothing at that address.");
      }
    } catch (error) {
      if (error instanceof ControlError) throw new RunError(error.message === "This run has ended." ? 409 : 400, error.message);
      throw error;
    }
  }

  stop(id: string): void {
    this.dir(id);
    const run = this.active.get(id);
    if (run === undefined) throw new RunError(409, "This run has already finished.");
    this.end(run);
  }

  /** Stop a run that is going. Without a reason it was the person who stopped it. */
  private end(run: ActiveRun, reason?: string): void {
    // Stopping is not an answer to the plan. A run stopped while its plan waits can be continued, and asks again.
    delete run.decide;
    delete run.early;
    run.abort.abort(reason);
  }

  /** Keep a run recorded somewhere else, such as a GitHub runner, so it can be read here. */
  async import(text: string, label = "imported log"): Promise<RunSummary> {
    const events: RunEvent[] = [];
    for (const line of text.split("\n")) {
      if (line.trim() === "") continue;
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch {
        throw new RunError(400, "That is not a run log: every line has to be one JSON event.");
      }
      if (typeof event !== "object" || event === null || typeof (event as { type?: unknown }).type !== "string") {
        throw new RunError(400, "That is not a run log: an event has no type.");
      }
      events.push(event as RunEvent);
    }
    const first = events[0];
    if (first?.type !== "run.started") throw new RunError(400, "That is not a run log: it does not begin with the start of a run.");
    const meta = await this.create(first.request.title, label, false);
    await writeFile(path.join(this.dir(meta.id), "meta.json"), JSON.stringify({ ...meta, startedAt: first.at }, null, 2), "utf8");
    await writeFile(path.join(this.dir(meta.id), "events.jsonl"), events.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8");
    return this.summary(meta.id);
  }

  /** What the run has changed in its workspace, compared with how the workspace started. */
  async changes(id: string): Promise<FileChange[]> {
    await this.meta(id);
    const beforeFile = path.join(this.dir(id), "before.json");
    const root = path.join(this.dir(id), "workspace");
    if (!(await exists(beforeFile)) || !(await exists(root))) return [];
    const before = new Map(JSON.parse(await readFile(beforeFile, "utf8")) as [string, string][]);
    const now = await Workspace.open(root, { sandbox: await this.sandbox() });
    // What was installed or built is no change the team made.
    const reading = readingFromLog(await this.events(id), before);
    if (reading !== undefined) now.configure(reading.setting);
    const after = await snapshotWorkspace(now);
    const changes: FileChange[] = [];
    for (const file of [...new Set([...before.keys(), ...after.keys()])].sort()) {
      const was = before.get(file);
      const is = after.get(file);
      if (was === is) continue;
      changes.push({
        path: file,
        change: was === undefined ? "added" : is === undefined ? "removed" : "modified",
        diff: unifiedDiff(was ?? "", is ?? "", 3),
      });
    }
    return changes;
  }
}
