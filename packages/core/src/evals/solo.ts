/**
 * One agent, alone: what the team is measured against.
 *
 * The team has to show that its roles are worth what they cost: that a product owner, an architect, a reviewer
 * and a tester who never sees the code make work come out right more often than one agent would, given the
 * same model, the same tools and the same budget. This is that one agent, built from the team's own parts.
 *
 * It is shown what the team is shown of the request and the project: the project's own instructions for agents,
 * its files, and the part of the map of the code nearest to the request. It has the developer's tools: it reads
 * and searches the code, asks the map, and runs commands at a desk, a copy of the project shut in the sandbox.
 * It may look as many times in a turn as the four roles whose work it does would together. It answers with a
 * change set, its tests included, which lands at once: nobody reviews it. The harness then runs the project's
 * tests, as it does for the team, and a failure goes back to the same agent with what the tests printed, for as
 * many rounds as the team may send work back, until they pass, the rounds run out, or the budget does.
 *
 * It runs as the developer role, so what it may do is what a developer may do, held in code; only what it is
 * told it is differs. Its log is written in the team's own events, so the benchmark scores it and counts what it
 * spent the way it does a team's.
 */
import { randomUUID } from "node:crypto";
import { AgentRunner, type ContextSection } from "../agent.js";
import { nothingIn, type ChangeSet } from "../artifacts.js";
import { BudgetTracker } from "../budget.js";
import { CodeMap } from "../codemap.js";
import { Desk } from "../desk.js";
import { resolveChange } from "../edits.js";
import { resolveConfig, type ProjectFacts, type RunResult, type TeamConfigInput } from "../engine.js";
import { RunStopped } from "../errors.js";
import { MemoryEventStore, Recorder, type EndCause, type EventStore, type RunEvent, type RunStatus } from "../events.js";
import type { ModelProvider } from "../provider.js";
import { projectEvent } from "../reading.js";
import type { Embedder } from "../retrieval.js";
import type { RoleInstructions } from "../roles.js";
import { CommandTools, RepoTools, Toolkit, type ToolBox } from "../tools.js";
import { isSensitivePath, type Workspace } from "../workspace.js";

export interface SoloOptions {
  request: { title: string; body: string };
  workspace: Workspace;
  provider: ModelProvider;
  /** Models, budget, limits and the project's test command, as a team's run is given them. */
  config?: TeamConfigInput;
  store?: EventStore;
  onEvent?: (event: RunEvent) => void;
  /** What was read of the project before the run, as the team is given it. */
  project?: ProjectFacts;
  /** What the person running the work tells the developer, and the tester for the tests it writes. */
  instructions?: RoleInstructions;
  embedder?: Embedder;
  signal?: AbortSignal;
  now?: () => Date;
  runId?: string;
}

/** The name the one agent goes by in its log. */
export const ALONE_AGENT = "engineer";

/** Who the one agent is told it is. */
export const ALONE_FRAMING =
  "You are a software engineer, working alone on a change to an existing project. Nobody else works on this job: " +
  "there is no product owner, architect, reviewer or tester, and nobody reads your change before it lands. You read " +
  "the request and the code, decide what to change, change it, and write the tests that prove it does what was " +
  "asked. When the tests fail, you find the cause and fix it, in the code or in a test that is wrong.";

/** How many roles' looking the one agent does: the product owner's, the architect's, the developer's and QA's. */
const LOOKING_ROLES = 4;
const LISTING_LIMIT = 300;
const TEST_OUTPUT_CHARS = 6_000;
/** The task id every change set of the one agent carries. It has one task: all of it. */
const ONE_TASK = "T-1";

const fence = (text: string): string => text.trimEnd();

export async function runSolo(options: SoloOptions): Promise<RunResult> {
  const config = resolveConfig(options.config);
  const store = options.store ?? new MemoryEventStore();
  const recorder = new Recorder(options.runId ?? randomUUID(), store, options.now ?? (() => new Date()), options.onEvent);
  const budget = new BudgetTracker(config.budget);
  const instructions = options.instructions ?? {};
  const agents = new AgentRunner({
    provider: options.provider,
    recorder,
    budget,
    models: config.models,
    roleModels: config.roleModels,
    pricing: config.pricing,
    schemaRetries: config.limits.schemaRetries,
    lookups: config.limits.lookups * LOOKING_ROLES,
    ...(instructions.developer === undefined ? {} : { instructions: { developer: instructions.developer } }),
    framing: { developer: ALONE_FRAMING },
  });
  const stop = (): void => {
    const why: unknown = options.signal?.reason;
    agents.halt(new RunStopped("failed", typeof why === "string" && why !== "" ? why : "stopped by you", { kind: "stopped" }));
  };
  if (options.signal?.aborted === true) stop();
  options.signal?.addEventListener("abort", stop, { once: true });

  const { workspace, project } = options;
  recorder.emit({
    type: "run.started",
    request: options.request,
    developers: 1,
    limits: { maxModelCalls: config.budget.maxModelCalls, maxTokens: config.budget.maxTokens },
    models: { ...config.models, roles: config.roleModels },
    alone: true,
  });

  let status: RunStatus = "succeeded";
  let reason: string | undefined;
  let cause: EndCause | undefined;
  let desk: Desk | undefined;
  try {
    // What the team is told before it begins, the one agent is told too.
    if (project !== undefined) recorder.emit(projectEvent(project));
    if (project?.build !== undefined) {
      const built = await workspace.run(project.build, 900_000);
      recorder.emit({ type: "project.built", command: project.build, ...built });
    }
    const files = (await workspace.list(20_000)).filter((path) => !isSensitivePath(path));
    let map: CodeMap | undefined;
    if (config.codeMap && files.length > 0) {
      map = new CodeMap(workspace, { embedder: options.embedder });
      await map.refresh().catch(() => undefined);
      const { files: mapped, symbols, partial } = map.status();
      if (mapped > 0) recorder.emit({ type: "code.mapped", files: mapped, symbols, partial });
    }
    const repo = new RepoTools(workspace, map === undefined ? {} : { map });
    const commands: ToolBox | undefined =
      config.commands && workspace.isolated
        ? new CommandTools({
            timeoutMs: config.commandTimeoutMs,
            desk: async () => (desk ??= await Desk.open(workspace)).workspace,
          })
        : undefined;
    const tools = commands === undefined ? repo : new Toolkit([repo, commands]);

    const request = `${options.request.title}\n\n${options.request.body}`;
    const fixed: ContextSection[] = [{ title: "The request", body: request, untrusted: true }];
    const rules = project?.rules;
    if (rules !== undefined) {
      const more = rules.more.length === 0 ? "" : `[Folders with instructions of their own, to read before working in them: ${rules.more.join(", ")}]`;
      const body = rules.path === "" ? more : `${rules.text}${rules.cut ? `\n\n[The file goes on. Read the rest of ${rules.path} with read_file.]` : ""}${more === "" ? "" : `\n\n${more}`}`;
      fixed.push({ title: `The project's own instructions for agents${rules.path === "" ? "" : ` (${rules.path})`}`, body, untrusted: true });
    }
    if (instructions.qa !== undefined) {
      fixed.push({
        title: "Standing instructions for tests, from the person running this work",
        body: `They are written for whoever writes the tests, which on this job is you. Follow them in the tests you write.\n${instructions.qa}`,
      });
    }

    const rounds = config.limits.reviewRounds + config.limits.trialRounds + config.limits.testRounds + 1;
    const written = new Set<string>();
    let failed: { outputTail: string; timedOut: boolean } | undefined;
    recorder.emit({ type: "stage.started", stage: "implementation" });
    for (let round = 1; ; round += 1) {
      const context: ContextSection[] = [...fixed];
      const listed = (await workspace.list(LISTING_LIMIT + 1)).filter((path) => !isSensitivePath(path));
      context.push({
        title: "Files in the repository",
        body:
          listed.length === 0
            ? "(the repository is empty)"
            : `${listed.slice(0, LISTING_LIMIT).join("\n")}${listed.length > LISTING_LIMIT ? "\n(and more files; list a directory to see the rest)" : ""}`,
        untrusted: true,
      });
      if (map !== undefined) {
        const near = await map.render(request).catch(() => "");
        if (near !== "") context.push({ title: "A map of the code nearest to this work: each file, then what it defines and on which line", body: near, untrusted: true });
      }
      if (written.size > 0) {
        context.push({ title: "What your change sets so far wrote or removed", body: [...written].sort().map((path) => `- ${path}`).join("\n") });
      }
      if (failed !== undefined) {
        context.push({
          title: "What happened when the harness ran the tests",
          body: `\`${config.testCommand}\` ${failed.timedOut ? "ran out of time" : "failed"} with your change. What it printed, from the end:\n${fence(failed.outputTail.slice(-TEST_OUTPUT_CHARS))}`,
          untrusted: true,
        });
      }

      // What every file holds now, for the edits of this round to be held against.
      const base = new Map<string, string>();
      for (const path of await workspace.list(20_000)) {
        const read = await workspace.readText(path);
        if ("text" in read) base.set(path, read.text);
      }
      const protectedPath = (path: string): boolean => isSensitivePath(path) || config.protectedPaths.some((prefix) => path.startsWith(prefix));
      const submitted = await agents.produce({
        role: "developer",
        agent: ALONE_AGENT,
        // No subject: the one agent's work is not a task of a plan, and a script tells it from a team's by that.
        kind: "change_set",
        instructions:
          (round === 1
            ? `Do what the request asks, in this project. First look at what you will change and what it depends on: ` +
              `read files, search, and ask the map where a name is defined and used` +
              (commands === undefined ? "." : `, and run commands at your desk, a copy of the project as it stands, shut in with no network.`) +
              ` Then send one change set with everything the request needs: the change, and tests in ${config.testDir} that prove each thing it asks for. `
            : `Round ${round} of at most ${rounds}. Your change sets so far have landed: the project holds them now. The tests failed, ` +
              `and what they printed is above. Find the cause, in your code or in a test that is wrong, and send a change set that fixes it. ` +
              `It is put on top of what is there now. `) +
          `Where the request gives an exact value, such as a message or a number, a test holds the result to that value, written out in the test. ` +
          `Everything that works today must keep working. To change a file that exists, use edits: each names the file, text that appears in it ` +
          `once as it is now, and what to put in its place. Use files, with complete contents, for a new file or one you rewrite from top to bottom, ` +
          `and deletes to remove one. Use ${ONE_TASK} as the taskId. ` +
          `When your change set lands, the harness runs \`${config.testCommand}\`. When the tests pass, your work is done.`,
        context,
        validate: (change: ChangeSet) => {
          const touched = [...change.files.map((file) => file.path), ...change.edits.map((edit) => edit.path), ...change.deletes];
          const problems = [...nothingIn(change), ...touched.filter(protectedPath).map((path) => `${path} is not yours to change.`)];
          if (change.taskId !== ONE_TASK) problems.push(`Use ${ONE_TASK} as the taskId.`);
          if (problems.length > 0) return problems;
          const resolved = resolveChange(change, base);
          return resolved.ok ? [] : resolved.problems;
        },
        tools,
      });
      const resolved = resolveChange(submitted, base);
      if (!resolved.ok) throw new Error(`a change passed validation but could not be applied: ${resolved.problems.join("; ")}`);
      const removed = resolved.change.deletes ?? [];
      await workspace.remove(removed);
      await workspace.write(resolved.change.files);
      for (const path of [...resolved.change.files.map((file) => file.path), ...removed]) written.add(path);
      recorder.emit({ type: "files.written", agent: ALONE_AGENT, paths: resolved.change.files.map((file) => file.path), ...(removed.length === 0 ? {} : { removed }) });
      // The desk held the project as it was. The next round's commands are run on it as it is now.
      await desk?.dispose().catch(() => undefined);
      desk = undefined;
      if (map !== undefined) await map.refresh().catch(() => undefined);

      const ran = await workspace.run(config.testCommand, config.testTimeoutMs);
      recorder.emit({ type: "command.ran", command: config.testCommand, ...ran });
      if (ran.exitCode === 0 && !ran.timedOut) break;
      if (round >= rounds) {
        throw new RunStopped("failed", `the project's tests still failed after ${rounds} rounds`, { kind: "tests" });
      }
      failed = ran;
    }
    recorder.emit({ type: "stage.completed", stage: "implementation" });
  } catch (error) {
    if (error instanceof RunStopped) {
      status = error.status;
      reason = error.reason;
      cause = error.why;
    } else {
      status = "failed";
      reason = `internal error: ${error instanceof Error ? error.message : String(error)}`;
      cause = { kind: "internal" };
    }
  } finally {
    await desk?.dispose().catch(() => undefined);
    options.signal?.removeEventListener("abort", stop);
  }
  recorder.emit({ type: "run.finished", status, ...(reason === undefined ? {} : { reason }), ...(cause === undefined ? {} : { cause }) });
  return {
    runId: recorder.runId,
    status,
    ...(reason === undefined ? {} : { reason }),
    costUsd: budget.spentUsd,
    modelCalls: budget.modelCalls,
    tokens: budget.tokensUsed,
    events: store.read(),
  };
}
