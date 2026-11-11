/**
 * Runs the team in the background for the web UI and keeps what a viewer
 * needs: the event log, the reply being written right now, and the plan
 * waiting for an answer.
 *
 * A run never touches the folder it was pointed at. The folder is copied to
 * a scratch workspace under the data directory and the team works there.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AccountReading } from "./account.js";
import {
  DEFAULT_CONFIG,
  JsonlEventStore,
  Recorder,
  ScriptedProvider,
  Workspace,
  copyProject,
  demoConfig,
  demoRequest,
  demoScript,
  detectSandbox,
  parseSandboxMode,
  projectRun,
  readJsonl,
  ControlError,
  runTeam,
  snapshotWorkspace,
  unifiedDiff,
  type ApprovalDecision,
  type ArtifactKind,
  type ModelProvider,
  type RoleId,
  type RunControls,
  type RunEvent,
  type RunStatus,
  type Sandbox,
  type TeamConfigInput,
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
}

interface ActiveRun {
  events: RunEvent[];
  listeners: Set<(message: RunMessage) => void>;
  abort: AbortController;
  decide?: (decision: ApprovalDecision) => void;
  /** What a person can do to the run's agents, once the run has started. */
  controls?: RunControls;
  /** The most tokens this run may still use, counted against the day. 0 for the demo. */
  allowance: number;
}

const tokensOf = (events: readonly RunEvent[], since = 0): number =>
  events.reduce((sum, e) => (e.type === "model.responded" && Date.parse(e.at) >= since ? sum + e.inputTokens + e.outputTokens : sum), 0);

const exists = (target: string): Promise<boolean> =>
  stat(target).then(
    () => true,
    () => false,
  );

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
  /** Real runs that hold part of the day's tokens: from the moment they are let in until they end. */
  private readonly holding = new Set<ActiveRun>();
  /** Starts are let in one at a time, so two cannot both be given the same tokens. */
  private admitting: Promise<void> = Promise.resolve();
  private watching: ReturnType<typeof setInterval> | undefined;
  private found: Promise<Sandbox> | undefined;

  constructor(private readonly options: RunManagerOptions) {}

  /** How this manager's runs execute commands. */
  sandbox(): Promise<Sandbox> {
    this.found ??=
      this.options.sandbox !== undefined
        ? Promise.resolve(this.options.sandbox)
        : detectSandbox({ mode: parseSandboxMode(process.env["ENSEMBLE_SANDBOX"]), hide: [this.options.dataDir] });
    return this.found;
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
    const view = projectRun(await this.events(id));
    const live = this.active.has(id);
    const unfinished = view.status === "running" || view.status === "awaiting_approval";
    return {
      id,
      title: meta.title,
      source: meta.source,
      startedAt: meta.startedAt,
      status: unfinished && !live ? "interrupted" : view.status,
      ...(view.reason === undefined ? {} : { reason: view.reason }),
      modelCalls: view.modelCalls,
      tokens: view.tokens,
      live,
    };
  }

  /** Every run, newest first. */
  async list(): Promise<RunSummary[]> {
    const root = path.join(this.options.dataDir, "runs");
    if (!(await exists(root))) return [];
    const ids = (await readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
    const all = await Promise.all(ids.map((id) => this.summary(id).catch(() => null)));
    return all.filter((s): s is RunSummary => s !== null).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  /** Listen to a run. The listener hears nothing about the past; read `events` first. */
  subscribe(id: string, listener: (message: RunMessage) => void): () => void {
    const run = this.active.get(id);
    if (run === undefined) {
      listener({ type: "end" });
      return () => {};
    }
    run.listeners.add(listener);
    return () => run.listeners.delete(listener);
  }

  private async create(title: string, source: string, spends: boolean): Promise<Meta> {
    const startedAt = (this.options.now ?? (() => new Date()))().toISOString();
    const id = `${startedAt.slice(0, 19).replace(/[-:T]/g, "")}-${randomBytes(3).toString("hex")}`;
    const meta: Meta = { id, title, source, startedAt, spends };
    await mkdir(this.dir(id), { recursive: true });
    await writeFile(path.join(this.dir(id), "meta.json"), JSON.stringify(meta, null, 2), "utf8");
    return meta;
  }

  async start(request: StartRequest): Promise<RunSummary> {
    const demo = request.source === "demo";
    const title = (demo ? demoRequest.title : request.title)?.trim() ?? "";
    if (title === "") throw new RunError(400, "A run needs a title: what should the team do?");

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
    // Every run executes a test command. Where that must be isolated and cannot be, nothing starts.
    const sandbox = await this.sandbox();
    if (sandbox.status.kind === "none" && sandbox.status.refuses) {
      throw new RunError(503, `Runs are switched off on this machine: the commands of a run must be isolated here, and ${sandbox.status.reason}.`);
    }
    const run: ActiveRun = { events: [], listeners: new Set(), abort: new AbortController(), allowance: 0 };
    if (!demo) await this.admit(run);
    try {
      return await this.begin(request, run, { demo, title, from, repo, sandbox });
    } catch (error) {
      // A run that never got going gives back what it was holding.
      this.holding.delete(run);
      throw error;
    }
  }

  private async begin(
    request: StartRequest,
    run: ActiveRun,
    { demo, title, from, repo, sandbox }: { demo: boolean; title: string; from: string | undefined; repo: string; sandbox: Sandbox },
  ): Promise<RunSummary> {
    const allowance = run.allowance;
    // Asked for before anything is created, so a missing key is an error message and not a broken run.
    let provider: ModelProvider;
    if (demo) provider = new ScriptedProvider(demoScript(), this.options.demoPace ?? { chunkChars: 14, delayMs: 30 });
    else {
      if (this.options.provider === undefined) throw new RunError(400, "This server has no model provider. Only the demo can run.");
      try {
        provider = this.options.provider();
      } catch (error) {
        throw new RunError(400, error instanceof Error ? error.message : String(error));
      }
    }

    const sourceLabel = demo
      ? "demo"
      : request.source === "sample"
        ? `sample: ${request.sample}`
        : request.source === "github"
          ? `copy of github.com/${repo}`
          : `copy of ${from}`;
    const meta = await this.create(title, sourceLabel, !demo);
    const workspace = await Workspace.open(path.join(this.dir(meta.id), "workspace"), { sandbox });
    if (from !== undefined) await copyProject(from, workspace.root);
    if (request.source === "github") {
      try {
        await this.clone(repo, workspace.root);
      } catch (error) {
        await rm(this.dir(meta.id), { recursive: true, force: true });
        throw error;
      }
    }

    this.active.set(meta.id, run);
    const say = (message: RunMessage): void => {
      for (const listener of run.listeners) listener(message);
    };
    const onEvent = (event: RunEvent): void => {
      run.events.push(event);
      say({ type: "event", event });
    };
    const store = new JsonlEventStore(path.join(this.dir(meta.id), "events.jsonl"));

    const model = this.options.defaultModel ?? "strong";
    const config: TeamConfigInput = demo
      ? demoConfig
      : {
          models: { strong: request.models?.strong || request.models?.fast || model, fast: request.models?.fast || request.models?.strong || model },
          roleModels: request.models?.roles ?? {},
          ...(request.testCommand ? { testCommand: request.testCommand } : {}),
          ...(request.testDir ? { testDir: request.testDir.endsWith("/") ? request.testDir : `${request.testDir}/` } : {}),
          testTimeoutMs: 900_000,
          budget: { ...(request.maxModelCalls ? { maxModelCalls: request.maxModelCalls } : {}), maxTokens: allowance },
        };

    const work = async (): Promise<void> => {
      const body = demo ? demoRequest.body : (request.body ?? "");
      if (request.setup && !demo) {
        // Installing a project is the one command that gets the network. It is still shut in everywhere else.
        const setup = await workspace.run(request.setup, 900_000, { network: true });
        if (setup.exitCode !== 0) {
          // Recorded as a run that failed at once, so the viewer has one shape to deal with.
          const recorder = new Recorder(meta.id, store, () => new Date(), onEvent);
          recorder.emit({ type: "run.started", request: { title, body }, developers: 0 });
          recorder.emit({ type: "run.finished", status: "failed", reason: `setup failed: \`${request.setup}\`: ${setup.outputTail.slice(-600)}` });
          return;
        }
      }
      const before = await snapshotWorkspace(workspace);
      await writeFile(path.join(this.dir(meta.id), "before.json"), JSON.stringify([...before]), "utf8");
      await runTeam({
        request: { title, body },
        workspace,
        provider,
        config,
        store,
        runId: meta.id,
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
            run.decide = resolve;
          }),
      });
    };
    void work()
      .catch((error: unknown) => {
        const recorder = new Recorder(meta.id, store, () => new Date(), onEvent);
        recorder.emit({ type: "run.finished", status: "failed", reason: `internal error: ${error instanceof Error ? error.message : String(error)}` });
      })
      .finally(() => {
        this.holding.delete(run);
        this.active.delete(meta.id);
        say({ type: "end" });
      });
    return this.summary(meta.id);
  }

  /**
   * Fetch a public repository into `dest`, with no credentials and no prompt, and drop its history. What lands
   * in the workspace is a plain copy: there is nothing in it that could push anywhere.
   */
  private async clone(repo: string, dest: string): Promise<void> {
    const url = (this.options.cloneUrl ?? ((r: string) => `https://github.com/${r}.git`))(repo);
    await new Promise<void>((resolve, reject) => {
      execFile(
        "git",
        ["clone", "--depth", "1", "--quiet", "--", url, dest],
        { timeout: 180_000, env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", HOME: dest } },
        (error) => (error ? reject(new RunError(400, `github.com/${repo} could not be fetched. Check the name, and that the repository is public.`)) : resolve()),
      );
    });
    await rm(path.join(dest, ".git"), { recursive: true, force: true });
  }

  /** Sign or decline the plan a run is waiting on. */
  approve(id: string, decision: { approved: boolean; note?: string }): void {
    this.dir(id);
    const run = this.active.get(id);
    if (run?.decide === undefined) throw new RunError(409, "This run is not waiting for an answer to its plan.");
    const note = decision.note?.trim() ?? "";
    if (!decision.approved && note === "") throw new RunError(400, "Say what should change, so the team knows why the plan was declined.");
    const decide = run.decide;
    delete run.decide;
    decide({ approved: decision.approved, by: "you", ...(note === "" ? {} : { note }) });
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
    run.abort.abort(reason);
    // A run waiting for an answer to its plan would wait forever; stopping it sends the plan back.
    if (run.decide !== undefined) {
      const decide = run.decide;
      delete run.decide;
      decide({ approved: false, by: "you", note: reason ?? "stopped before the plan was approved" });
    }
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
    const after = await snapshotWorkspace(await Workspace.open(root, { sandbox: await this.sandbox() }));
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
