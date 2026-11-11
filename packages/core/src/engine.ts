/**
 * The orchestrator. The process is a fixed pipeline written in code:
 *
 *   requirements -> architecture -> design? -> planning -> [you approve]
 *     -> implementation (parallel, each change reviewed)
 *     -> verification (real tests, defects routed back to their owners)
 *     -> security -> release
 *
 * Agents fill in the stages; they never decide what happens next. Every
 * loop is bounded, and a loop that runs out of rounds escalates to a human
 * instead of spinning.
 */
import { randomUUID } from "node:crypto";
import { AgentRunner, cleanNote, type ContextSection } from "./agent.js";
import type {
  Architecture,
  ArtifactKind,
  Change,
  ChangeSet,
  DesignSpec,
  FileWrite,
  Prd,
  ReleaseNote,
  Task,
  TaskPlan,
  TestReport,
  TestSuite,
} from "./artifacts.js";
import { BudgetTracker, type BudgetLimits, type ModelPrice } from "./budget.js";
import { json, renderFiles, reviewCall, specSections, type Spec } from "./calls.js";
import { renderChange } from "./diff.js";
import { resolveChange } from "./edits.js";
import { RunStopped } from "./errors.js";
import { MemoryEventStore, Recorder, type EventStore, type RunEvent, type RunStatus, type StageName } from "./events.js";
import { computeWaves, planProblems } from "./plan.js";
import type { ModelProvider } from "./provider.js";
import { can, teamOf, type Capability, type ModelTier, type RoleId, type TeamMember } from "./roles.js";
import { RepoTools, type ToolBox } from "./tools.js";
import { isSensitivePath, type Workspace } from "./workspace.js";

export interface TeamConfig {
  /** How many developer agents work in parallel. */
  developers: number;
  /** Comes from repository configuration. A model never chooses what gets executed. */
  testCommand: string;
  testTimeoutMs: number;
  /** Directory QA owns. Developers may not write here; QA may not write anywhere else. */
  testDir: string;
  /** Path prefixes no agent may write, e.g. CI workflows. */
  protectedPaths: string[];
  models: Record<ModelTier, string>;
  /** A model for one role, overriding the model of its tier. Lets a stronger model do only the work that needs it. */
  roleModels: Partial<Record<RoleId, string>>;
  pricing: Record<string, ModelPrice>;
  budget: BudgetLimits;
  limits: {
    /** Extra attempts an agent gets when its artifact is rejected. */
    schemaRetries: number;
    /** Rework rounds per task after a review requests changes. */
    reviewRounds: number;
    /** Fix rounds after a failing test run. */
    testRounds: number;
    /** Times one agent turn may look at the repository before it has to answer. */
    lookups: number;
  };
  requirePlanApproval: boolean;
}

export const DEFAULT_CONFIG: TeamConfig = {
  developers: 2,
  testCommand: "npm test",
  testTimeoutMs: 120_000,
  testDir: "test/",
  protectedPaths: [".github/", ".git/"],
  models: { fast: "fast", strong: "strong" },
  roleModels: {},
  pricing: {},
  budget: { maxCostUsd: 5, maxModelCalls: 80, maxTokens: 2_000_000 },
  limits: { schemaRetries: 2, reviewRounds: 2, testRounds: 2, lookups: 4 },
  requirePlanApproval: true,
};

export type TeamConfigInput = Partial<Omit<TeamConfig, "budget" | "limits" | "models">> & {
  budget?: Partial<TeamConfig["budget"]>;
  limits?: Partial<TeamConfig["limits"]>;
  models?: Partial<TeamConfig["models"]>;
};

export function resolveConfig(input: TeamConfigInput = {}): TeamConfig {
  const config: TeamConfig = {
    ...DEFAULT_CONFIG,
    ...input,
    budget: { ...DEFAULT_CONFIG.budget, ...input.budget },
    limits: { ...DEFAULT_CONFIG.limits, ...input.limits },
    models: { ...DEFAULT_CONFIG.models, ...input.models },
  };
  if (!Number.isInteger(config.developers) || config.developers < 1) {
    throw new Error("config.developers must be a whole number of at least 1");
  }
  if (!config.testDir.endsWith("/")) throw new Error('config.testDir must end with "/"');
  return config;
}

export interface PlanApprovalRequest {
  runId: string;
  prd: Prd;
  architecture: Architecture;
  design: DesignSpec | undefined;
  plan: TaskPlan;
}

export interface ApprovalDecision {
  approved: boolean;
  by: string;
  note?: string;
}

export type ApprovalHandler = (request: PlanApprovalRequest) => Promise<ApprovalDecision>;

/** A command the run would not carry out, with the reason in words for the person who gave it. */
export class ControlError extends Error {}

/**
 * What a person can do to a run's agents while it is going. Each of these that changes anything is written to
 * the run's log, with the agent it was done to.
 */
export interface RunControls {
  /** The team, by the names the log uses. */
  readonly team: readonly TeamMember[];
  /** Holds an agent before its next model call. False when it was paused already. */
  pause(agent: string): boolean;
  resume(agent: string): boolean;
  /** Gives an agent's next calls to another model. False when it is on that model already. */
  boost(agent: string, model: string): boolean;
  unboost(agent: string): boolean;
  /** Asks how an agent is getting on, and gives back what the harness knows. */
  nudge(agent: string): string;
  /** Sends an agent a note for the rest of the run. Gives back the note as it was kept. */
  tell(agent: string, text: string): string;
}

export interface RunOptions {
  request: { title: string; body: string };
  workspace: Workspace;
  provider: ModelProvider;
  /** Decides the plan gate. Required unless config.requirePlanApproval is false. */
  approve?: ApprovalHandler;
  config?: TeamConfigInput;
  store?: EventStore;
  onEvent?: (event: RunEvent) => void;
  /** Receives each model reply as it is written, for a live view. */
  onText?: (call: { role: RoleId; agent: string; kind: ArtifactKind; subject?: string }, chunk: string) => void;
  /** Told when a reply that had started is being asked for again: what onText delivered of it is to be dropped. */
  onRestart?: (call: { role: RoleId; agent: string; kind: ArtifactKind; subject?: string }) => void;
  /** Told how many characters of reasoning arrived for a reply, each time some does. */
  onThinking?: (call: { role: RoleId; agent: string; kind: ArtifactKind; subject?: string }, chars: number) => void;
  /** Stops the run when aborted. The agents start nothing more, and the model calls they are in are cut short. */
  signal?: AbortSignal;
  /** Given the run's controls once it has started, for whoever lets a person reach into the run. */
  onControls?: (controls: RunControls) => void;
  now?: () => Date;
  runId?: string;
}

export interface RunResult {
  runId: string;
  status: RunStatus;
  reason?: string;
  prd?: Prd;
  architecture?: Architecture;
  design?: DesignSpec;
  plan?: TaskPlan;
  testReport?: TestReport;
  releaseNote?: ReleaseNote;
  /** What the release engineer would open as a draft pull request. */
  pullRequest?: { title: string; body: string };
  costUsd: number;
  modelCalls: number;
  tokens: number;
  events: RunEvent[];
}

/** Most paths shown in the repository listing every role receives. Larger repositories are explored with tools. */
const REPO_LISTING_LIMIT = 300;

export function runTeam(options: RunOptions): Promise<RunResult> {
  return new TeamRun(options).execute();
}

/** Run `work` over `items` with at most `width` in flight. Each worker keeps a stable slot number. */
async function pool<T>(items: readonly T[], width: number, work: (item: T, slot: number) => Promise<void>): Promise<void> {
  const queue = [...items];
  let failure: unknown;
  const worker = async (slot: number): Promise<void> => {
    for (let item = queue.shift(); item !== undefined && failure === undefined; item = queue.shift()) {
      try {
        await work(item, slot);
      } catch (error) {
        failure ??= error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, (_, slot) => worker(slot)));
  if (failure !== undefined) throw failure;
}

class TeamRun {
  private readonly config: TeamConfig;
  private readonly store: EventStore;
  private readonly recorder: Recorder;
  private readonly budget: BudgetTracker;
  private readonly agents: AgentRunner;
  /** Set once the run has ended, after which its controls refuse every command. */
  private over = false;
  private readonly workspace: Workspace;

  private prd: Prd | undefined;
  private architecture: Architecture | undefined;
  private design: DesignSpec | undefined;
  private plan: TaskPlan | undefined;
  private suite: TestSuite | undefined;
  private testReport: TestReport | undefined;
  private releaseNote: ReleaseNote | undefined;
  /** Set when the run starts in a repository that already has files. An empty one has nothing to look at. */
  private tools: ToolBox | undefined;
  private qaTools: ToolBox | undefined;
  /** The files that were in the repository when the run started. */
  private startFiles: readonly string[] = [];
  /** The latest change for each task that passed review. Only these are in the workspace. */
  private readonly approved = new Map<string, Change>();
  private readonly developerOf = new Map<string, string>();
  /** What each task's files held when the task first started, for showing its change as a diff. */
  private readonly beforeTask = new Map<string, Map<string, string>>();
  /** What each file held before the run touched it; null for a file the run created. */
  private readonly beforeRun = new Map<string, string | null>();

  constructor(private readonly options: RunOptions) {
    this.config = resolveConfig(options.config);
    if (this.config.requirePlanApproval && options.approve === undefined) {
      throw new Error("an approve handler is required when requirePlanApproval is on");
    }
    this.workspace = options.workspace;
    this.store = options.store ?? new MemoryEventStore();
    this.recorder = new Recorder(
      options.runId ?? randomUUID(),
      this.store,
      options.now ?? (() => new Date()),
      options.onEvent,
    );
    this.budget = new BudgetTracker(this.config.budget);
    this.agents = new AgentRunner({
      provider: options.provider,
      recorder: this.recorder,
      budget: this.budget,
      models: this.config.models,
      roleModels: this.config.roleModels,
      ...(options.onText === undefined ? {} : { onText: options.onText }),
      ...(options.onRestart === undefined ? {} : { onRestart: options.onRestart }),
      ...(options.onThinking === undefined ? {} : { onThinking: options.onThinking }),
      pricing: this.config.pricing,
      schemaRetries: this.config.limits.schemaRetries,
      lookups: this.config.limits.lookups,
    });
  }

  async execute(): Promise<RunResult> {
    this.recorder.emit({
      type: "run.started",
      request: this.options.request,
      developers: this.config.developers,
      limits: { maxModelCalls: this.config.budget.maxModelCalls, maxTokens: this.config.budget.maxTokens },
      models: { ...this.config.models, roles: this.config.roleModels },
    });
    this.options.onControls?.(this.controls());
    // Whoever stops the run may say why; a stop with no reason is the person pressing Stop.
    const stop = (): void => {
      const why: unknown = this.options.signal?.reason;
      this.agents.halt(new RunStopped("failed", typeof why === "string" && why !== "" ? why : "stopped by you"));
    };
    if (this.options.signal?.aborted === true) stop();
    this.options.signal?.addEventListener("abort", stop, { once: true });
    let status: RunStatus = "succeeded";
    let reason: string | undefined;
    try {
      await this.pipeline();
    } catch (error) {
      if (error instanceof RunStopped) {
        status = error.status;
        reason = error.reason;
      } else {
        status = "failed";
        reason = `internal error: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    this.over = true;
    this.recorder.emit({ type: "run.finished", status, ...(reason === undefined ? {} : { reason }) });

    const result: RunResult = {
      runId: this.recorder.runId,
      status,
      costUsd: this.budget.spentUsd,
      modelCalls: this.budget.modelCalls,
      tokens: this.budget.tokensUsed,
      events: this.store.read(),
    };
    if (reason !== undefined) result.reason = reason;
    if (this.prd) result.prd = this.prd;
    if (this.architecture) result.architecture = this.architecture;
    if (this.design) result.design = this.design;
    if (this.plan) result.plan = this.plan;
    if (this.testReport) result.testReport = this.testReport;
    if (this.releaseNote) {
      result.releaseNote = this.releaseNote;
      if (status === "succeeded") result.pullRequest = this.pullRequest(this.releaseNote);
    }
    return result;
  }

  /** The handles a person reaches into this run with. They stop answering when the run is over. */
  private controls(): RunControls {
    const team = teamOf(this.config.developers);
    const known = (agent: string): string => {
      if (this.over) throw new ControlError("This run has ended.");
      if (!team.some((member) => member.agent === agent)) throw new ControlError(`This run has no agent called ${agent}.`);
      return agent;
    };
    return {
      team,
      pause: (agent) => {
        const done = this.agents.pause(known(agent));
        if (done) this.recorder.emit({ type: "operator.paused", agent });
        return done;
      },
      resume: (agent) => {
        const done = this.agents.resume(known(agent));
        if (done) this.recorder.emit({ type: "operator.resumed", agent });
        return done;
      },
      boost: (agent, model) => {
        if (model.trim() === "") throw new ControlError("Name the model to move the agent to.");
        const done = this.agents.boost(known(agent), model.trim());
        if (done) this.recorder.emit({ type: "operator.boosted", agent, model: model.trim() });
        return done;
      },
      unboost: (agent) => {
        const done = this.agents.unboost(known(agent));
        if (done) this.recorder.emit({ type: "operator.unboosted", agent });
        return done;
      },
      nudge: (agent) => {
        const report = this.agents.report(known(agent));
        this.recorder.emit({ type: "operator.nudged", agent, report });
        return report;
      },
      tell: (agent, text) => {
        known(agent);
        const note = cleanNote(text);
        if (note === "") throw new ControlError("Write the note to send.");
        this.agents.tell(agent, note);
        this.recorder.emit({ type: "operator.message", agent, text: note });
        return note;
      },
    };
  }

  private async pipeline(): Promise<void> {
    this.startFiles = (await this.workspace.list(20_000)).filter((p) => !isSensitivePath(p));
    if (this.startFiles.length > 0) {
      this.tools = new RepoTools(this.workspace);
      // QA tests what was required, not what was built, so the files this run changes stay closed to it.
      this.qaTools = new RepoTools(this.workspace, {
        hidden: (path) =>
          this.plan?.tasks.some((t) => t.files.includes(path)) === true
            ? `${path} is part of the change you are testing. Write tests from the requirements and contracts, not from the code.`
            : undefined,
      });
    }
    await this.stage("requirements", () => this.requirements());
    await this.stage("architecture", () => this.architect());
    if (this.must(this.prd).hasUserInterface) {
      await this.stage("design", () => this.designUi());
    } else {
      this.recorder.emit({ type: "stage.skipped", stage: "design", reason: "the work has no user interface" });
    }
    await this.stage("planning", () => this.planning());
    await this.stage("implementation", () => this.implementation());
    await this.stage("verification", () => this.verification());
    await this.stage("security", () => this.securityReview());
    await this.stage("release", () => this.release());
  }

  private async stage(stage: StageName, work: () => Promise<void>): Promise<void> {
    this.recorder.emit({ type: "stage.started", stage });
    await work();
    this.recorder.emit({ type: "stage.completed", stage });
  }

  private must<T>(value: T | undefined): T {
    if (value === undefined) throw new Error("pipeline ran a stage before its inputs existed");
    return value;
  }

  // ---- context shared by several roles -------------------------------------------------

  private requestSection(): ContextSection {
    const { title, body } = this.options.request;
    return { title: "The request", body: `${title}\n\n${body}`, untrusted: true };
  }

  private async repoSection(): Promise<ContextSection> {
    const files = await this.workspace.list();
    const shown = files.slice(0, REPO_LISTING_LIMIT);
    if (files.length > shown.length) shown.push(`(and more files; list a directory to see the rest)`);
    return {
      title: "Files in the repository",
      body: files.length > 0 ? shown.join("\n") : "(the repository is empty)",
      untrusted: true,
    };
  }

  /** Spread into an agent call to give it repository tools when the run has a repository to look at. */
  private withTools(tools: ToolBox | undefined = this.tools): { tools?: ToolBox } {
    return tools === undefined ? {} : { tools };
  }

  private spec(): Spec {
    return { prd: this.must(this.prd), architecture: this.must(this.architecture), design: this.design };
  }

  private specSections(): ContextSection[] {
    return specSections(this.spec());
  }

  // ---- write access --------------------------------------------------------------------

  private pathProblems(paths: readonly string[], area: "source" | "tests"): string[] {
    const problems: string[] = [];
    for (const p of paths) {
      if (this.config.protectedPaths.some((prefix) => p.startsWith(prefix))) {
        problems.push(`${p} is a protected path that no agent may write. Remove it.`);
      }
      if (isSensitivePath(p)) {
        problems.push(`${p} is a kind of file that holds secrets, and no agent may read or write those. Remove it.`);
      }
      const inTests = p.startsWith(this.config.testDir);
      if (area === "source" && inTests) {
        problems.push(
          `${p} is under ${this.config.testDir}, which belongs to QA: QA writes every test after implementation. ` +
            `Remove this path, and remove anything that exists only to hold tests.`,
        );
      }
      if (area === "tests" && !inTests) {
        problems.push(`${p} is outside ${this.config.testDir}. QA may only write test files under ${this.config.testDir}.`);
      }
    }
    return problems;
  }

  /** The single place files reach the workspace. Capability is checked here, in code. */
  private async land(role: RoleId, agent: string, capability: Capability, files: readonly FileWrite[]): Promise<void> {
    if (!can(role, capability)) throw new Error(`${role} lacks the ${capability} capability`);
    await this.workspace.write(files);
    this.recorder.emit({ type: "files.written", agent, paths: files.map((f) => f.path) });
  }

  // ---- stages --------------------------------------------------------------------------

  private async requirements(): Promise<void> {
    this.prd = await this.agents.produce({
      role: "product_owner",
      agent: "product-owner",
      kind: "prd",
      instructions:
        "Write the PRD for the request. Number the acceptance criteria AC-1, AC-2, and so on. Each criterion " +
        "states behavior someone could observe by using the result: for a given input or action, what happens. " +
        "Give every capability in the request at least one criterion, including its edge cases. Do not write " +
        "criteria about file names or locations, tooling, dependencies, or about tests existing or passing: put " +
        "technical limits from the request in constraints, and leave testing to the team's process. " +
        "Set hasUserInterface to true only when the work adds or changes something a person looks at on a " +
        "screen, such as a web page or an app view. A command line tool, a library or an API has no user interface.",
      context: [this.requestSection(), await this.repoSection()],
    });
  }

  private async architect(): Promise<void> {
    this.architecture = await this.agents.produce({
      role: "architect",
      agent: "architect",
      kind: "architecture",
      instructions:
        `Design the change. List every file to create or modify, and the contract of each public file. ` +
        `Tests live under ${this.config.testDir} and belong to QA, so do not list test files.` +
        (this.tools === undefined
          ? ""
          : ` The repository already has code, and so far you have seen only its file names. Start by reading ` +
            `the files you expect to change. A contract for a file that exists must describe that file as it ` +
            `really is, with the names and signatures it already has, plus what this change adds to it. Reuse ` +
            `what is there and follow its structure; do not invent functions the code does not have.`),
      context: [{ title: "Requirements (PRD)", body: json(this.must(this.prd)) }, await this.repoSection()],
      ...this.withTools(),
      // A contract for a file the architect never opened is a guess, and QA writes its tests from contracts.
      ground: (a) => {
        const named = new Set([...a.components.flatMap((c) => c.files), ...a.interfaces.map((i) => i.file)]);
        return this.startFiles.filter((p) => named.has(p));
      },
      validate: (a) =>
        this.pathProblems([...new Set([...a.components.flatMap((c) => c.files), ...a.interfaces.map((i) => i.file)])], "source"),
    });
  }

  private async designUi(): Promise<void> {
    this.design = await this.agents.produce({
      role: "designer",
      agent: "designer",
      kind: "design_spec",
      instructions: "Specify the user interface this change needs.",
      context: [
        { title: "Requirements (PRD)", body: json(this.must(this.prd)) },
        { title: "Architecture", body: json(this.must(this.architecture)) },
      ],
    });
  }

  private async planning(): Promise<void> {
    const prd = this.must(this.prd);
    this.plan = await this.agents.produce({
      role: "tech_lead",
      agent: "tech-lead",
      kind: "task_plan",
      instructions:
        `Split the work into tasks numbered T-1, T-2, and so on. ${this.config.developers} developers work in ` +
        `parallel, so keep tasks independent where the design allows it. Do not create tasks for writing tests ` +
        `and do not list any file under ${this.config.testDir}: QA writes every test after implementation.`,
      context: this.specSections(),
      validate: (plan) => [
        ...planProblems(plan, prd),
        ...this.pathProblems(plan.tasks.flatMap((t) => t.files), "source"),
      ],
    });

    if (!this.config.requirePlanApproval) return;
    this.recorder.emit({ type: "approval.requested", gate: "plan" });
    const decision = await this.must(this.options.approve)({
      runId: this.recorder.runId,
      prd,
      architecture: this.must(this.architecture),
      design: this.design,
      plan: this.plan,
    });
    this.recorder.emit({
      type: "approval.resolved",
      gate: "plan",
      approved: decision.approved,
      by: decision.by,
      ...(decision.note === undefined ? {} : { note: decision.note }),
    });
    this.recorder.emit({
      type: "gate.evaluated",
      gate: "plan_approval",
      passed: decision.approved,
      detail: decision.approved ? `approved by ${decision.by}` : `declined by ${decision.by}`,
    });
    if (!decision.approved) throw new RunStopped("rejected", decision.note ?? "the plan was not approved");
  }

  private async implementation(): Promise<void> {
    const waves = this.must(computeWaves(this.must(this.plan)) ?? undefined);
    for (const wave of waves) {
      await this.inParallel(wave, async (task, slot) => {
        const agent = `developer-${slot + 1}`;
        this.developerOf.set(task.id, agent);
        this.recorder.emit({ type: "task.assigned", taskId: task.id, agent });
        await this.implementTask(task, []);
        this.recorder.emit({ type: "task.completed", taskId: task.id, agent });
      });
    }
  }

  /** Run tasks side by side; if one ends the run, stop the others where they are. */
  private async inParallel(tasks: readonly Task[], work: (task: Task, slot: number) => Promise<void>): Promise<void> {
    await pool(tasks, this.config.developers, async (task, slot) => {
      try {
        await work(task, slot);
      } catch (error) {
        this.agents.halt(error instanceof RunStopped ? error : new RunStopped("failed", String(error)));
        throw error;
      }
    });
  }

  /**
   * Developer writes, reviewer judges, and nothing reaches the workspace until
   * the review gate passes. `feedback` carries the reason for a redo, either
   * review findings or a defect found by the tests.
   */
  private async implementTask(task: Task, feedback: readonly string[]): Promise<void> {
    const agent = this.must(this.developerOf.get(task.id));
    const plan = this.must(this.plan);
    const dependencies = plan.tasks.filter((t) => task.dependsOn.includes(t.id));
    // What the developer's files hold right now. Edits apply to this text, and a rejected version replaces it
    // for the next round so the developer keeps working on what it last wrote.
    const base = new Map((await this.existingFiles(task.files)).map((f) => [f.path, f.content]));
    let before = this.beforeTask.get(task.id);
    if (before === undefined) {
      before = new Map(base);
      this.beforeTask.set(task.id, before);
      for (const path of task.files) if (!this.beforeRun.has(path)) this.beforeRun.set(path, base.get(path) ?? null);
    }
    // Everything this task has changed so far. A later round may touch one file only; the others still count.
    // On a reopened task the contents come from the workspace, not from what this task last wrote: another
    // task may own the same file and have changed it since.
    const pending = new Map<string, string>();
    for (const file of this.approved.get(task.id)?.files ?? []) {
      const current = base.get(file.path);
      if (current !== undefined) pending.set(file.path, current);
    }
    let reworking = pending.size > 0;
    // Why the task was reopened. This stays in front of the developer and the reviewer for every round: in one
    // run a developer made the fix, the reviewer raised something else, and the next version quietly dropped it.
    const reopenedFor = [...feedback];
    let fromReview: string[] = [];
    const earlierFindings: string[][] = [];

    for (let round = 0; ; round++) {
      const context: ContextSection[] = [...this.specSections(), { title: "Your task", body: json(task) }];
      const upstream = await this.existingFiles(
        [...new Set(dependencies.flatMap((d) => (this.approved.get(d.id)?.files ?? []).map((f) => f.path)))].filter(
          (p) => !task.files.includes(p),
        ),
      );
      if (upstream.length > 0) context.push({ title: "Code your task depends on", body: renderFiles(upstream) });
      if (base.size > 0) {
        context.push({
          title: reworking ? "Your previous version" : "Current contents of your files",
          body: renderFiles([...base].map(([path, content]) => ({ path, content }))),
          untrusted: true,
        });
      }
      if (reopenedFor.length > 0) {
        context.push({
          title: "Why this task was reopened",
          body:
            `${reopenedFor.map((r) => `- ${r}`).join("\n")}\n` +
            `Your change has to fix this, and must keep fixing it whatever else you are asked to change.`,
          untrusted: true,
        });
      }
      if (fromReview.length > 0) {
        context.push({ title: "What the reviewer asked for", body: fromReview.map((r) => `- ${r}`).join("\n"), untrusted: true });
      }

      const missing = task.files.filter((f) => !base.has(f));
      const submitted = await this.agents.produce({
        role: "developer",
        agent,
        kind: "change_set",
        subject: task.id,
        instructions:
          `Implement task ${task.id}. You own these files and may change no others: ${task.files.join(", ")}. ` +
          (base.size === 0
            ? `Put the complete contents of each one in files. `
            : `To change a file that already exists, use edits: each edit names the file, the exact text to find ` +
              `(it must appear in the file once) and the text to put in its place. Keep each edit small and leave ` +
              `the rest of the file as it is. Use files, with complete contents, only for ` +
              (missing.length > 0 ? `files that do not exist yet (${missing.join(", ")})` : `a file you are rewriting from top to bottom`) +
              `. `) +
          `Implement only what this task describes; other tasks cover the rest. Do not write tests; QA does that.`,
        context,
        validate: (c) => {
          const problems = this.changeProblems(c, task);
          if (problems.length > 0) return problems;
          const resolved = resolveChange(c, base);
          return resolved.ok ? [] : resolved.problems;
        },
        ...this.withTools(),
      });
      const resolved = resolveChange(submitted, base);
      if (!resolved.ok) throw new Error(`a change passed validation but could not be applied: ${resolved.problems.join("; ")}`);
      for (const file of resolved.change.files) {
        base.set(file.path, file.content);
        pending.set(file.path, file.content);
      }
      const change: Change = {
        ...resolved.change,
        files: [...pending].map(([path, content]) => ({ path, content })),
      };

      const review = await this.agents.produce({
        ...reviewCall(this.spec(), task, change, plan.tasks.filter((t) => t.id !== task.id), {
          inRepository: this.tools !== undefined,
          before,
          reopenedFor,
          earlierFindings,
        }),
        ...this.withTools(),
      });
      // Only a defect stops a change. A reviewer that asks for changes but lists nothing above minor has
      // stated a preference, and a preference does not send work back.
      const blocking = review.findings.filter((f) => f.severity !== "minor");
      const passed = review.verdict === "approve" || blocking.length === 0;
      this.recorder.emit({
        type: "gate.evaluated",
        gate: "review",
        subject: task.id,
        passed,
        detail:
          review.verdict === "approve"
            ? "approved"
            : passed
              ? `approved: ${review.findings.length} minor finding(s) noted, none blocking`
              : `${blocking.length} finding(s)`,
      });

      if (passed) {
        await this.land("developer", agent, "workspace.write", change.files);
        this.approved.set(task.id, change);
        return;
      }
      if (round >= this.config.limits.reviewRounds) {
        throw new RunStopped(
          "escalated",
          `${task.id} was still not approved after ${this.config.limits.reviewRounds} rework round(s)`,
        );
      }
      fromReview = blocking.map((f) => `[${f.severity}]${f.file ? ` ${f.file}:` : ""} ${f.comment}`);
      earlierFindings.push(fromReview);
      reworking = true;
      this.recorder.emit({
        type: "rework.requested",
        taskId: task.id,
        source: "review",
        round: round + 1,
        reasons: fromReview,
      });
    }
  }

  /**
   * The code this run has landed, read from the workspace. A file that several tasks changed appears once, as
   * it is now; each task's own record of it can be out of date.
   */
  private landedCode(): Promise<FileWrite[]> {
    return this.existingFiles([...new Set([...this.approved.values()].flatMap((c) => c.files.map((f) => f.path)))]);
  }

  private async existingFiles(paths: readonly string[]): Promise<FileWrite[]> {
    const files: FileWrite[] = [];
    for (const path of paths) {
      const content = await this.workspace.read(path);
      if (content !== null) files.push({ path, content });
    }
    return files;
  }

  private changeProblems(change: ChangeSet, task: Task): string[] {
    const problems: string[] = [];
    if (change.taskId !== task.id) problems.push(`taskId must be ${task.id}`);
    const seen = new Set<string>();
    for (const file of change.files) {
      if (seen.has(file.path)) problems.push(`${file.path} appears twice in files`);
      seen.add(file.path);
    }
    const touched = [...new Set([...change.files, ...change.edits].map((f) => f.path))];
    for (const path of touched) {
      if (!task.files.includes(path)) {
        problems.push(`${path} is not owned by ${task.id}. Change only these files: ${task.files.join(", ")}.`);
      }
    }
    return [...problems, ...this.pathProblems(touched, "source")];
  }

  private async verification(): Promise<void> {
    const plan = this.must(this.plan);
    await this.writeSuite([]);

    for (let round = 0; ; round++) {
      const report = await this.runTests();
      this.recorder.emit({
        type: "gate.evaluated",
        gate: "tests",
        passed: report.passed,
        detail: report.timedOut ? "timed out" : `exit code ${report.exitCode}`,
      });
      if (report.passed) return;
      if (round >= this.config.limits.testRounds) {
        throw new RunStopped("escalated", `tests were still failing after ${this.config.limits.testRounds} fix round(s)`);
      }

      // QA wrote the tests and has never seen the code, so it is not the one to say which of the two is wrong.
      const code = await this.landedCode();
      const triage = await this.agents.produce({
        role: "tech_lead",
        agent: "tech-lead",
        kind: "defect_report",
        instructions:
          'The test run failed. For each failure decide who owns the fix: the task whose code is wrong, or "qa" ' +
          "when the test is wrong. A test is wrong when it contradicts the requirements, or when it uses the code " +
          "in a way the contracts do not describe, such as importing a name that was never specified. Describe " +
          "the expected and the actual behavior. For a wrong test, say exactly what it should do instead, because " +
          "QA cannot see the code.",
        context: [
          ...this.specSections(),
          { title: "Task plan", body: json(plan) },
          { title: "The code", body: renderFiles(code), untrusted: true },
          { title: "The test suite", body: renderFiles(this.must(this.suite).files), untrusted: true },
          { title: "Test output", body: report.outputTail, untrusted: true },
        ],
        validate: (d) =>
          d.defects
            .filter((x) => x.owner !== "qa" && !plan.tasks.some((t) => t.id === x.owner))
            .map((x) => `unknown task ${x.owner}`),
      });

      const byTask = new Map<string, string[]>();
      const forQa: string[] = [];
      for (const defect of triage.defects) {
        if (defect.owner === "qa") forQa.push(defect.description);
        else byTask.set(defect.owner, [...(byTask.get(defect.owner) ?? []), defect.description]);
      }
      await this.inParallel(
        plan.tasks.filter((t) => byTask.has(t.id)),
        async (task) => {
          const reasons = byTask.get(task.id) ?? [];
          this.recorder.emit({ type: "rework.requested", taskId: task.id, source: "tests", round: round + 1, reasons });
          await this.implementTask(task, reasons);
        },
      );
      if (forQa.length > 0) await this.writeSuite(forQa);
    }
  }

  /** QA writes tests from the requirements and contracts. The implementation is deliberately not in its context. */
  private async writeSuite(corrections: readonly string[]): Promise<void> {
    const prd = this.must(this.prd);
    const owned = new Set(this.must(this.plan).tasks.flatMap((t) => t.files));
    const previous = this.suite;
    // Tests that were here before the run and are named after the files being changed, or failing that, any one.
    const stems = [...owned].map((p) => p.slice(p.lastIndexOf("/") + 1).replace(/\.[^.]+$/, ""));
    const existing =
      previous === undefined && this.qaTools !== undefined
        ? this.startFiles.filter((p) => p.startsWith(this.config.testDir))
        : [];
    const related = existing.filter((p) => stems.some((stem) => p.includes(stem)));
    const examples = related.length > 0 ? related.slice(0, 2) : existing.slice(0, 1);
    const context: ContextSection[] = [...this.specSections(), await this.repoSection()];
    if (previous) context.push({ title: "Your previous suite", body: renderFiles(previous.files) });
    if (corrections.length > 0) {
      context.push({ title: "What must change", body: corrections.map((c) => `- ${c}`).join("\n") });
    }

    const suite = await this.agents.produce({
      role: "qa",
      agent: "qa",
      kind: "test_suite",
      instructions:
        `Write tests under ${this.config.testDir} that prove each acceptance criterion. They will be run with ` +
        `\`${this.config.testCommand}\`. Give every criterion at least one named test that would fail if the ` +
        `criterion were violated. In covers, give the exact name of that test as it is written in the file; ` +
        `naming a file is not coverage.` +
        (examples.length === 0
          ? ""
          : ` The repository already has tests. Start by reading one, and write yours the same way: the same ` +
            `test framework, and the same way of importing and setting up the code. Put your tests in new ` +
            `files; you may not replace a test file that is already there.`),
      context,
      ...this.withTools(this.qaTools),
      // QA never sees the implementation, so an existing test is its only example of how the code is called.
      ground: (_, read) => ([...read].some((p) => p.startsWith(this.config.testDir)) ? [] : examples),
      validate: (s) => {
        const problems = this.pathProblems(s.files.map((f) => f.path), "tests");
        for (const f of s.files) if (owned.has(f.path)) problems.push(`${f.path} belongs to a development task`);
        for (const f of s.files) {
          if (this.startFiles.includes(f.path)) {
            problems.push(
              `${f.path} was already in the repository, and replacing it would delete the tests it holds. ` +
                `Leave it as it is and put your tests in a new file under ${this.config.testDir}.`,
            );
          }
        }
        const covered = new Set(s.covers.map((c) => c.criterion));
        for (const c of prd.acceptanceCriteria) if (!covered.has(c.id)) problems.push(`no test covers ${c.id}`);
        // Traceability that can be checked: the named test has to exist in the files.
        for (const c of s.covers) {
          if (!s.files.some((f) => f.content.includes(c.test))) {
            problems.push(
              `covers says "${c.test}" proves ${c.criterion}, but no test file contains that text. ` +
                `Use the exact name of a test that appears in your files.`,
            );
          }
        }
        return problems;
      },
    });

    const kept = new Set(suite.files.map((f) => f.path));
    const stale = (previous?.files ?? []).map((f) => f.path).filter((p) => !kept.has(p));
    if (stale.length > 0) await this.workspace.remove(stale);
    await this.land("qa", "qa", "tests.write", suite.files);
    this.suite = suite;
  }

  private async runTests(): Promise<TestReport> {
    const result = await this.workspace.run(this.config.testCommand, this.config.testTimeoutMs);
    this.recorder.emit({ type: "command.ran", command: this.config.testCommand, ...result });
    this.testReport = { passed: result.exitCode === 0 && !result.timedOut, ...result };
    return this.testReport;
  }

  private async securityReview(): Promise<void> {
    const files = [...(await this.landedCode()), ...this.must(this.suite).files];
    const existing = new Map([...this.beforeRun].flatMap(([path, content]) => (content === null ? [] : [[path, content] as const])));
    const review = await this.agents.produce({
      role: "security",
      agent: "security",
      kind: "security_review",
      instructions:
        "Review the combined change for security problems." +
        (existing.size > 0
          ? " Files that already existed are shown as a diff: lines starting with - were removed and lines starting with + were added."
          : ""),
      context: [
        { title: "Requirements (PRD)", body: json(this.must(this.prd)) },
        { title: "The combined change", body: renderChange(files, existing), untrusted: true },
      ],
    });
    const passed = review.verdict === "pass";
    this.recorder.emit({
      type: "gate.evaluated",
      gate: "security",
      passed,
      detail: passed ? "no blocking findings" : `${review.findings.length} blocking finding(s)`,
    });
    if (!passed) {
      throw new RunStopped("escalated", `security review blocked the change: ${review.findings.map((f) => f.comment).join("; ")}`);
    }
  }

  private async release(): Promise<void> {
    const changes = [...this.approved.values()].map((c) => ({ taskId: c.taskId, summary: c.summary, files: c.files.map((f) => f.path) }));
    this.releaseNote = await this.agents.produce({
      role: "release",
      agent: "release",
      kind: "release_note",
      instructions: "Write the pull request title and description for this change.",
      context: [
        { title: "Requirements (PRD)", body: json(this.must(this.prd)) },
        { title: "Approved changes", body: json(changes) },
        { title: "Test coverage", body: json(this.must(this.suite).covers) },
      ],
    });
  }

  /** The PR body mixes the release engineer's words with facts the engine observed itself. */
  private pullRequest(note: ReleaseNote): { title: string; body: string } {
    const report = this.must(this.testReport);
    const lines = [
      note.summary,
      "",
      "## Changes",
      ...note.changes.map((c) => `- ${c}`),
      "",
      "## Verification",
      `- \`${this.config.testCommand}\` passed in ${report.durationMs} ms (run by the harness, not reported by an agent)`,
      ...this.must(this.suite).covers.map((c) => `- ${c.criterion}: ${c.test}`),
    ];
    if (note.risks.length > 0) lines.push("", "## Risks", ...note.risks.map((r) => `- ${r}`));
    lines.push(
      "",
      "## Run",
      `- ${this.budget.modelCalls} model calls, ${this.budget.tokensUsed} tokens` +
        (this.budget.spentUsd > 0 ? `, $${this.budget.spentUsd.toFixed(4)}` : ""),
      `- Run id \`${this.recorder.runId}\``,
    );
    return { title: note.title, body: lines.join("\n") };
  }
}
