#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  JsonlEventStore,
  OLLAMA_CLOUD_URL,
  ROLES,
  ScriptedProvider,
  Skills,
  TEAM_CHOICES,
  TOOL_ENV,
  Wiki,
  Workspace,
  cannotRunHere,
  commandFrom,
  defaultSandbox,
  demoConfig,
  demoRequest,
  demoScript,
  describeSandbox,
  languagesHere,
  CREW_WORDS,
  checkKey,
  crewsFrom,
  fetchSource,
  inSession,
  isTeamChoice,
  loadBenchmark,
  machineOf,
  projectRun,
  projectSandbox,
  readJsonl,
  readWorkspace,
  resolveConfig,
  runBenchmark,
  runReviewerCheck,
  runTeam,
  pickTasks,
  shareOf,
  summarizeBenchmark,
  keysReport,
  summarizeKeys,
  summarizeReviewerReport,
  type ApprovalHandler,
  type PlanApprovalRequest,
  type RoleId,
  type RunEvent,
  type RunResult,
  type Crew,
  type KeyCheck,
  type LoadedTask,
  type OutsideHarness,
  type Sandbox,
  type TeamConfigInput,
} from "@ensemble/core";
import { ChatManager, DiscordBot, Notifier, Offering, OutsideAccess, Owner, RunManager, StandingInstructions, StandingOrders, WikiEmbedding, readCommit, readInstructions, startUiServer } from "@ensemble/server";
import { describe, summarize } from "./format.js";
import { buildResults, resultsPage } from "./results.js";
import { commandServices } from "./services.js";
import { DEFAULT_MODEL, DEFAULT_SERVER, accessFor, defaultDataDir, doctor, keyboard, setup } from "./setup.js";
import { runTerminal, serverAddress } from "./term.js";

const USAGE = `ensemble <command>

  run --dir <path> --title <text> [options]
        Run the team on a directory with a real model.
          --body <text> | --body-file <path>   Details of the request
          --setup <command>                    Install command (default: found in the project)
          --test <command>                     Test command (default: found in the project)
          --test-dir <path>                    Where tests live (default: found in the project)
          --no-install                         Do not install the project first
          --test-timeout <seconds>             Time limit for one test run (default: 120)
          --developers <n>                     Parallel developers (default: 2)
          --team <planned|sized|whole|short>   Who works on it. planned: the team, with a plan you read
                                               first. sized: one agent and a reviewer, who write to the
                                               folder without asking, and the team where that is too much
                                               for one. whole: all of the team, always. short: one
                                               developer and a reviewer, always, after a plan
                                               (default: planned, and with --yes sized)
          --data <path>                        The app's folder, for what you tell each role (default: the app's)
          --max-calls <n>, --max-tokens <n>    Budget for the run
          --yes                                Do not ask before writing to the folder: a small job is
                                               one agent's, and a plan is approved as it is
          --verbose                            Print each rejected reply
        Models (each flag also has an environment variable):
          --model <name>           Every role                ENSEMBLE_MODEL (default: ${DEFAULT_MODEL})
          --strong-model <name>    Architect, designer, tech lead, developers,
                                   reviewer, QA, security    ENSEMBLE_MODEL_STRONG
          --fast-model <name>      Product owner, release    ENSEMBLE_MODEL_FAST
          --role-model <role=name> One role; repeat or separate with commas
                                                             ENSEMBLE_ROLE_MODELS
        Environment, for the service each model belongs to:
          OLLAMA_API_KEY         Ollama Cloud, for a name with nothing in front
          OLLAMA_HOST            Ollama elsewhere (default: ${OLLAMA_CLOUD_URL})
          SWITCHYARD_URL, SWITCHYARD_API_KEY
                                 Switchyard, an LLM gateway, for
                                 switchyard/NAME: one of its routes, or a model
                                 as it names it. Each run tells it which run,
                                 role and artifact a call is for
          ANTHROPIC_API_KEY, OPENAI_API_KEY, OPENROUTER_API_KEY
                                 For anthropic/NAME, openai/NAME and
                                 openrouter/NAME

  check-reviewer --dir <path> [--repeats <n>]
        Measure the reviewer with a real model: five changes with a planted
        defect and three correct ones. Reports defects caught and false alarms.
        Takes the same model flags as run.

  bench --out <path> [--tasks <dir>] [--only <id,id>] [--parallel <n>] [--max-calls <n>] [--no-desks] [--team <who>] [--roles <dir>] [--who <crews>] [--repeats <n>]
        Run the team on every benchmark task and score each result with checks
        the team never sees. --who alone gives each task to one agent working
        alone instead, with the same model, tools and budget, and --who both
        gives it to each, on copies of their own, to compare. --who roles
        gives it to the team and then to the team without each role in turn
        (without-tech_lead, without-reviewer, without-qa, without-security,
        without-release, which can also be named one by one), to see what
        each role is worth: no job goes to one agent first then, and it is
        clearest with --team whole. --who aider
        gives each task to Aider, the open-source pair programmer, with the
        model that writes the team's code and the same budget: Aider must
        be installed, or named by ENSEMBLE_AIDER, and its test command runs
        in the sandbox. --repeats 3 has each do each task three times, each
        time on a fresh copy, and says how often each was solved. --only
        takes task names, where * stands for any run of characters. Takes
        the same model flags as run.

  fetch-tasks [--tasks <dir>] [--only <id,id>]
        Fetch the projects that benchmark tasks take from public repositories:
        each at the commit just before its real change, with the tests that
        came with the change set aside to score it by. Uses git and nothing
        else: none of the project runs. They go under external/tasks/.

  check-tasks --out <path> [--tasks <dir>] [--only <id,id>] [--share <i/n>] [--parallel <n>]
        Check each benchmark task's answer key, with no model: the project's
        own tests pass as it starts, every other check fails there, and the
        known answer (for a task from a public repository, the real change)
        passes them all. A task from another project's repository is only
        checked where its commands are isolated. --share 2/4 checks the
        second of four parts, for spreading the work over machines. Leaves
        with 1 when a key does not hold, a project cannot be installed, or
        a task from a public repository could not be checked.

  results --runs <dir> --out <path> [--font <woff2>]
        Build the page of benchmark results from every benchmark run kept
        in <dir>, the runs folder of the live-runs branch: newest first,
        what each crew solved, spent and took, and each model over every
        run of the same tasks. Writes index.html, results.json and the
        typeface's licence to --out. The page is one static file, drawn on
        the app's display, with the typeface written into it.

  models
        List the models of every service the environment sets up, by the
        names a run would use for them.

  sandbox
        Say how the commands of a run (installing a project, running its
        tests) are kept apart from this machine. On Linux with bubblewrap
        installed, and on macOS, they run isolated: no network, nothing
        outside the run's copy can be changed, and secrets are out of
        sight. The sandbox is tested on this machine before it is trusted.
        ENSEMBLE_SANDBOX chooses: required (run nothing that cannot be
        isolated, the default for everything but the demo), auto (isolate
        when possible) or off.

  ui [--port <n>] [--data <path>] [--listen <address>] [--allow-host <name>]
        Open the web app on this computer: start runs, watch the team write,
        sign or decline the plan, and replay past runs. Runs work on a copy
        of the folder you choose. The model key comes from OLLAMA_API_KEY or
        is entered in the app's Settings; without one only the demo runs.
        ENSEMBLE_DAILY_TOKENS limits what all runs may use in a day, and
        ENSEMBLE_DAILY_USD what the Ollama account may spend in a day by
        Ollama's own count, until limits are set in Settings.
        It listens on localhost unless --listen (or ENSEMBLE_LISTEN) gives
        this machine's Tailscale address; it refuses any other address,
        because it does not encrypt its own traffic and counts on a private
        network to do so. --allow-host (or ENSEMBLE_ALLOW_HOSTS) adds a name
        it may be addressed by, such as the name Tailscale gives this
        machine. The app asks for the owner's password: the first person to
        open it chooses one. ENSEMBLE_SIGN_IN=off asks for none, where only
        this computer can reach the app. Any program here can use it then,
        what a project runs to install itself among them.

  setup [--data <path>] [--if-needed]
        Set the app up on this computer, by answering a few questions: which
        model service and its key, which model, and a day's limit. The key is
        not shown as it is typed, is put to its service before it is kept,
        and is kept where only this account can read it. Everything asked
        can be changed later in the app's Settings. Run it while the app is
        stopped: a running app is changed in its own Settings. --if-needed
        asks nothing where a model service is already set up.

  doctor [--data <path>] [--server <address>] [--offline] [--json]
        Check that this computer has what the app needs, and say what to do
        about anything it lacks: Node, git, the sandbox, the app's own files,
        where it keeps what it knows, the model service, and whether the app
        is running (at http://localhost:4317 unless --server or
        ENSEMBLE_SERVER says where). It changes nothing and spends nothing.
        --offline leaves the model service unasked, and --json says it all
        as data. It leaves with 1 when something has to be fixed.

  term [--server <address>] [command]
        Use the app from a terminal: talk to the aide, start a run it put up,
        read a plan and approve it, answer a tool that waits, watch a run.
        It talks to an app that is already running (see ui), at
        http://localhost:4317 unless --server or ENSEMBLE_SERVER says where,
        and signs in with the owner's password where the app asks for one.
        With a command it does that one thing and leaves: runs, watch, plan,
        approve, start, orders, status, ask "<text>" and the rest of what
        /help lists. The app also hands this out as one file that needs only
        Node: curl -o ensemble.mjs <the app's address>/ensemble.mjs

  reset-password [--data <path>]
        Forget the owner's password and sign every browser out, for an owner
        who is locked out. Stop the app first; the next person to open it
        chooses a new password.

  demo [dir]
        Run the scripted team end to end. No model or key needed: replies are
        canned, but validation, file writes and the test run are real.

  replay <events.jsonl>
        Print the timeline and summary of a recorded run.
`;

/** The folder the app's own files are in. */
const ROOT = path.resolve(import.meta.dirname, "../../..");

/** Where the app answers: what was typed, or what the environment names, or the usual place. */
function whereTheAppIs(typed: string | undefined): string {
  const given = typed ?? process.env["ENSEMBLE_SERVER"] ?? "";
  if (given.trim() === "") return DEFAULT_SERVER;
  const address = serverAddress(given);
  if (address === undefined) throw new Error(`${given} is not an address the app could answer at. Give it like http://localhost:4317`);
  return address;
}

let verbose = false;

const printEvent = (event: RunEvent): void => {
  const line = describe(event);
  if (line !== null) console.log(line);
  if (verbose && event.type === "artifact.rejected") {
    console.log(`    --- rejected reply (first 1500 characters) ---\n${indent(event.reply.slice(0, 1500))}\n    --- end ---`);
  }
};

const indent = (text: string): string =>
  text
    .split("\n")
    .map((l) => `    ${l}`)
    .join("\n");

async function report(result: RunResult, workspace: Workspace, log: string): Promise<number> {
  console.log(`\n${summarize(projectRun(result.events))}`);
  if (result.pullRequest) {
    const file = path.join(workspace.root, ".ensemble", "pull-request.md");
    const text = `# ${result.pullRequest.title}\n\n${result.pullRequest.body}\n`;
    await writeFile(file, text, "utf8");
    console.log(`\n--- Draft pull request ---\n${text}`);
  }
  console.log(`Workspace  ${workspace.root}\nEvent log  ${log}`);
  return result.status === "succeeded" ? 0 : 1;
}

function describePlan(request: PlanApprovalRequest): string {
  const lines = [`\nPLAN FOR APPROVAL: ${request.prd.title}`, "", "Acceptance criteria"];
  for (const c of request.prd.acceptanceCriteria) lines.push(`  ${c.id}  ${c.statement}`);
  lines.push("", `Approach: ${request.architecture.approach}`, "", "Tasks");
  for (const t of request.plan.tasks) {
    const after = t.dependsOn.length > 0 ? ` (after ${t.dependsOn.join(", ")})` : "";
    lines.push(`  ${t.id}  ${t.title}${after}`, `        ${t.files.join(", ")}`);
  }
  // A test that is changed holds the work to something else than it did, so which ones is read before a yes.
  // A design from a log written before there was a place for them has no such list.
  const outdated = request.architecture.outdated ?? [];
  if (outdated.length > 0) lines.push("", "Tests the project has that this changes");
  for (const one of outdated) lines.push(`  ${one.criterion}  ${one.tests.map((test) => `"${test}"`).join(", ")} in ${one.file}`, `        ${one.why}`);
  return lines.join("\n");
}

function approver(autoApprove: boolean): ApprovalHandler {
  return async (request) => {
    console.log(describePlan(request));
    if (autoApprove) return { approved: true, by: "--yes flag" };
    if (!process.stdin.isTTY) {
      return { approved: false, by: "cli", note: "no terminal to ask for approval; pass --yes to approve automatically" };
    }
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await prompt.question("\nApprove this plan? [y/N] ")).trim().toLowerCase();
    prompt.close();
    return answer === "y" || answer === "yes"
      ? { approved: true, by: "you" }
      : { approved: false, by: "you", note: "declined at the terminal" };
  };
}

const MODEL_FLAGS = {
  model: { type: "string" },
  "strong-model": { type: "string" },
  "fast-model": { type: "string" },
  "role-model": { type: "string", multiple: true },
} as const;

interface ModelFlags {
  model?: string | undefined;
  "strong-model"?: string | undefined;
  "fast-model"?: string | undefined;
  "role-model"?: string[] | undefined;
}

type ModelSettings = Required<Pick<TeamConfigInput, "roleModels">> & { models: { strong: string; fast: string } };

/** Which model each role uses. A flag wins over its environment variable; a role's own model wins over its tier's. */
function modelSettings(values: ModelFlags): ModelSettings {
  const env = process.env;
  const non = (value: string | undefined): string | undefined => (value === undefined || value.trim() === "" ? undefined : value.trim());
  const everyRole = non(values.model) ?? non(env["ENSEMBLE_MODEL"]) ?? DEFAULT_MODEL;
  const roleModels: Partial<Record<RoleId, string>> = {};
  const pairs = [...(env["ENSEMBLE_ROLE_MODELS"] ?? "").split(","), ...(values["role-model"] ?? []).flatMap((v) => v.split(","))];
  for (const pair of pairs.map((p) => p.trim()).filter((p) => p !== "")) {
    const at = pair.indexOf("=");
    const role = pair.slice(0, at).trim();
    const model = pair.slice(at + 1).trim();
    if (at < 1 || model === "" || !Object.hasOwn(ROLES, role)) {
      throw new Error(`"${pair}" is not role=model. Roles: ${Object.keys(ROLES).join(", ")}`);
    }
    roleModels[role as RoleId] = model;
  }
  return {
    models: {
      strong: non(values["strong-model"]) ?? non(env["ENSEMBLE_MODEL_STRONG"]) ?? everyRole,
      fast: non(values["fast-model"]) ?? non(env["ENSEMBLE_MODEL_FAST"]) ?? everyRole,
    },
    roleModels,
  };
}

function describeModels(settings: ModelSettings): string {
  const roles = Object.entries(settings.roleModels).map(([role, model]) => ` ${role}=${model}`);
  return `strong=${settings.models.strong} fast=${settings.models.fast}${roles.join("")}`;
}

/** Every model a run with these settings may ask. */
const modelsIn = (settings: ModelSettings): string[] => [settings.models.strong, settings.models.fast, ...Object.values(settings.roleModels)];

/** One line saying how commands will run. Stops the command when they must be isolated and cannot be. */
async function isolation(found: Promise<Sandbox> = projectSandbox()): Promise<string> {
  const { status } = await found;
  if (status.kind === "none" && status.refuses) throw new Error(describeSandbox(status));
  return describeSandbox(status);
}

async function sandboxCommand(): Promise<number> {
  const { status } = await projectSandbox();
  console.log(describeSandbox(status));
  return status.kind === "none" ? 1 : 0;
}

/** Who works on a job, as it is written on the command line. */
function teamFlag(value: string | undefined): TeamConfigInput["team"] {
  if (value === undefined) return undefined;
  if (!isTeamChoice(value)) throw new Error(`--team is ${TEAM_CHOICES.map((one) => `"${one}"`).join(" or ")}`);
  return value;
}

function positiveInt(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${flag} must be a whole number of at least 1`);
  return n;
}

async function run(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      dir: { type: "string" },
      title: { type: "string" },
      body: { type: "string" },
      "body-file": { type: "string" },
      setup: { type: "string" },
      test: { type: "string" },
      "test-dir": { type: "string" },
      "test-timeout": { type: "string" },
      "no-install": { type: "boolean", default: false },
      team: { type: "string" },
      // The app's own folder, for what the owner tells each role on every run.
      data: { type: "string" },
      developers: { type: "string" },
      "max-calls": { type: "string" },
      "max-tokens": { type: "string" },
      yes: { type: "boolean", default: false },
      verbose: { type: "boolean", default: false },
      ...MODEL_FLAGS,
    },
  });
  if (!values.dir || !values.title) throw new Error("run needs --dir and --title");
  verbose = values.verbose;

  const settings = modelSettings(values);
  const services = commandServices(process.env, modelsIn(settings));
  const config: TeamConfigInput = { ...settings, budget: {} };
  const testTimeout = positiveInt(values["test-timeout"], "--test-timeout");
  if (testTimeout !== undefined) config.testTimeoutMs = testTimeout * 1000;
  const developers = positiveInt(values.developers, "--developers");
  if (developers !== undefined) config.developers = developers;
  const maxCalls = positiveInt(values["max-calls"], "--max-calls");
  if (maxCalls !== undefined) config.budget = { ...config.budget, maxModelCalls: maxCalls };
  const maxTokens = positiveInt(values["max-tokens"], "--max-tokens");
  if (maxTokens !== undefined) config.budget = { ...config.budget, maxTokens };
  // This command works in the folder itself, and not on a copy. Whoever does not say --yes is asked before anything
  // is written there, and one agent that has a job first has no plan to ask about. So it goes first here only on a
  // word of whoever types the command, --yes or --team sized, and not because the machine is set to it.
  const team = teamFlag(values.team) ?? (!values.yes && resolveConfig().team === "sized" ? "planned" : undefined);
  if (team !== undefined) config.team = team;

  const body = values["body-file"] ? await readFile(path.resolve(values["body-file"]), "utf8") : (values.body ?? "");
  const workspace = await Workspace.open(path.resolve(values.dir));
  const log = path.join(workspace.root, ".ensemble", "events.jsonl");
  // What the project is built with, and the commands that go with it. What was typed here wins over what is found.
  const reading = await readWorkspace(workspace, { setup: values.setup, testCommand: values.test, testDir: values["test-dir"] }, await machineOf(workspace));
  workspace.configure(reading.setting);
  const cannot = await cannotRunHere(workspace, reading);
  if (cannot !== undefined) throw new Error(cannot);
  Object.assign(config, reading.config);
  const { facts } = reading;
  const install = values["no-install"] ? undefined : facts.setup?.command;
  console.log(
    [
      `Provider   ${services.at(modelsIn(settings))}`,
      `Models     ${describeModels(settings)}`,
      `Isolation  ${await isolation()}`,
      `Project    ${facts.stack ?? "nothing in it says what it is built with"}`,
      ...(facts.setup === undefined ? [] : [`Install    ${facts.setup.command}${install === undefined ? " (not run: --no-install)" : ""}`]),
      `Tests      ${facts.test.command}, ${commandFrom(facts.test.from, facts)}`,
      ...(facts.rules === undefined ? [] : [`Rules      ${facts.rules.path === "" ? `in ${facts.rules.more.length} of its folders, which the team is told of` : `${facts.rules.path}, shown to the team`}`]),
      "",
    ].join("\n"),
  );
  if (install !== undefined) {
    // Installing is the one command that gets the network. It runs in the folder itself, shut in like the rest.
    const installed = await workspace.run(install, 900_000, { network: true });
    if (installed.exitCode !== 0) throw new Error(`Installing the project failed: \`${install}\`\n${installed.outputTail.slice(-1200)}\nPass --no-install to skip it, when the folder is installed already.`);
  }

  // What the owner tells each role in the app is told here too: it is the same team.
  const instructions = await readInstructions(path.join(path.resolve(values.data ?? defaultDataDir()), "roles"));
  const runId = randomUUID();
  const result = await runTeam({
    request: { title: values.title, body },
    workspace,
    runId,
    // A service that keeps an account of its calls, as Switchyard does, adds the run up under the id in its log.
    provider: inSession(services.provider, `run:${runId}`),
    config,
    project: facts,
    instructions,
    store: new JsonlEventStore(log),
    approve: approver(values.yes),
    onEvent: printEvent,
  });
  return report(result, workspace, log);
}

async function checkReviewer(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: { dir: { type: "string" }, repeats: { type: "string" }, ...MODEL_FLAGS },
  });
  if (!values.dir) throw new Error("check-reviewer needs --dir");
  const repeats = positiveInt(values.repeats, "--repeats") ?? 1;

  const settings = modelSettings(values);
  const model = settings.roleModels.reviewer ?? settings.models.strong;
  const services = commandServices(process.env, [model]);
  console.log(`REVIEWER CHECK  model ${model}, ${services.at([model])}, ${repeats} run(s) per case\n`);

  const report = await runReviewerCheck({
    provider: inSession(services.provider, `reviewer-check:${randomUUID()}`),
    model,
    repeats,
    onTrial: (testCase, trial) => {
      const kind = testCase.expected === "request_changes" ? "DEFECT" : "CLEAN ";
      let verdict: string;
      if (trial.outcome === "invalid") verdict = "INVALID REVIEW";
      else if (testCase.expected === "request_changes") {
        verdict = trial.outcome === "approve" ? "MISSED (approved)" : trial.pinpointed ? "caught, named the problem" : "caught, other reason";
      } else verdict = trial.outcome === "approve" ? "approved" : "FALSE ALARM";
      console.log(`  ${kind}  ${testCase.id.padEnd(20)} ${verdict}`);
      if (trial.outcome !== "approve") for (const f of trial.findings) console.log(`            - ${f.slice(0, 300)}`);
    },
  });

  const workspace = await Workspace.open(path.resolve(values.dir));
  const file = path.join(workspace.root, ".ensemble", "reviewer-check.json");
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log(`\n${summarizeReviewerReport(report)}\n${report.modelCalls} model calls, ${report.tokens} tokens\nReport  ${file}`);
  return 0;
}

async function bench(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      tasks: { type: "string" },
      out: { type: "string" },
      only: { type: "string" },
      parallel: { type: "string" },
      "max-calls": { type: "string" },
      // Without desks no change is tried before review and developers run no commands: the benchmark as it was
      // before there were desks, for seeing what they are worth on the same tasks and the same model.
      "no-desks": { type: "boolean", default: false },
      // Who works on each task: sized to it, the whole team, or the short path. The same tasks run each way say
      // what the whole team is worth on a small job, and what it costs.
      team: { type: "string" },
      // A folder of standing instructions, one file a role, as the app keeps them. The same tasks run with and
      // without them say what they are worth.
      roles: { type: "string" },
      // Who does each task: the team, one agent alone with the same model, tools and budget, or both, each on a
      // copy of its own. Both is the comparison that says whether the team is worth what it costs. "roles" is
      // the team and then the team without each role in turn, which says what each role is worth.
      who: { type: "string" },
      // How many times each crew does each task. A model does not do the same work the same way twice.
      repeats: { type: "string" },
      ...MODEL_FLAGS,
    },
  });
  if (!values.out) throw new Error("bench needs --out");
  const root = process.cwd();
  const out = path.resolve(values.out);
  const tasks = pickTasks(await loadBenchmark(path.resolve(values.tasks ?? "benchmarks"), root), (values.only ?? "").split(","));

  const settings = modelSettings(values);
  const services = commandServices(process.env, modelsIn(settings));
  const maxCalls = positiveInt(values["max-calls"], "--max-calls");
  const benchTeam = teamFlag(values.team);
  const crews = crewsFrom(values.who);
  const repeats = positiveInt(values.repeats, "--repeats") ?? 1;
  console.log(
    `BENCHMARK  ${tasks.length} task(s), models ${describeModels(settings)}, ${services.at(modelsIn(settings))}\n` +
      `Who        ${crews.map((crew) => CREW_WORDS[crew]).join(", then ")}${crews.length > 1 ? ", each task on a copy of its own" : ""}\n` +
      (repeats > 1 ? `Repeats    each task ${repeats} times${crews.length > 1 ? " by each" : ""}, each time on a fresh copy\n` : "") +
      `Isolation  ${await isolation()}\n`,
  );

  // The team's first go at a task is kept where it always was. Anyone else's is kept beside it, and so is every
  // later go, numbered.
  const named = (id: string, crew: Crew, round: number): string => `${crew === "team" ? id : `${id}-${crew}`}${round > 1 ? `-${round}` : ""}`;
  const folder = async (id: string, crew: Crew, round: number): Promise<string> => {
    const dir = path.join(out, named(id, crew, round));
    await mkdir(dir, { recursive: true });
    return dir;
  };
  for (let round = 1; round <= repeats; round++) for (const { task } of tasks) for (const crew of crews) await folder(task.id, crew, round);

  // Aider works with the model that writes the team's code, through the same service, held to the same budget.
  const aider: OutsideHarness | undefined = crews.includes("aider")
    ? {
        name: "aider",
        program: process.env["ENSEMBLE_AIDER"]?.trim() || "aider",
        ...services.upstream(settings.roleModels.developer ?? settings.models.strong),
        timeoutMs: AIDER_MINUTES * 60_000,
        ...(process.env["ENSEMBLE_AIDER_EDIT_FORMAT"]?.trim() ? { editFormat: process.env["ENSEMBLE_AIDER_EDIT_FORMAT"].trim() } : {}),
      }
    : undefined;

  const report = await runBenchmark({
    tasks,
    provider: services.provider,
    config: { ...settings, ...(maxCalls === undefined ? {} : { budget: { maxModelCalls: maxCalls } }), ...(values["no-desks"] ? { trial: false, commands: false } : {}), ...(benchTeam === undefined ? {} : { team: benchTeam }) },
    crews,
    repeats,
    ...(aider === undefined ? {} : { outside: aider }),
    onKept: async (task, crew, round, name, text) => {
      await writeFile(path.join(await folder(task.id, crew, round), name), text, "utf8");
    },
    parallel: positiveInt(values.parallel, "--parallel") ?? 1,
    ...(values.roles === undefined ? {} : { instructions: await readInstructions(path.resolve(values.roles)) }),
    storeFor: (task, crew, round) => new JsonlEventStore(path.join(out, named(task.id, crew, round), "events.jsonl")),
    onEvent: (task, event, crew, round) => {
      // Tasks run side by side, so every line says which one it belongs to. Plans are long and are in the log.
      const line = event.type === "approval.requested" ? null : describe(event);
      if (line !== null) console.log(`[${named(task.id, crew, round)}] ${line}`);
    },
    // Saved as each task finishes, so a benchmark that is cut short still leaves what it had.
    onResult: async (result, diff) => {
      const round = result.round ?? 1;
      const dir = await folder(result.id, result.crew, round);
      await writeFile(path.join(dir, "result.json"), JSON.stringify(result, null, 2) + "\n", "utf8");
      await writeFile(path.join(dir, "changes.diff"), diff === "" ? "" : `${diff}\n`, "utf8");
      const passed = result.checks.filter((c) => c.passed).length;
      const scored = result.checks.length > 0 ? `SCORED ${passed}/${result.checks.length} hidden checks passed; the run itself ${result.status}` : `NOT SCORED: ${result.status} (${result.reason ?? "no reason given"})`;
      console.log(`[${named(result.id, result.crew, round)}] ${scored}`);
    },
  });

  const file = path.join(out, "benchmark.json");
  await writeFile(file, JSON.stringify(report, null, 2) + "\n", "utf8");
  // What it came to, in words, beside the report: for a person reading the folder, and for a job's summary.
  const said = summarizeBenchmark(report);
  await writeFile(path.join(out, "summary.txt"), `${said}\n`, "utf8");
  console.log(`\n${said}\n\nReport  ${file}`);
  // A benchmark the model service stopped before its last run is not one that was done.
  return report.tasks.at(-1)?.status === "cut_off" ? 1 : 0;
}

/** How long Aider may work on one benchmark task. */
const AIDER_MINUTES = 30;

/** The benchmark's tasks a command was asked for: all of them, or the ones --only names, and of those the --share it was given. */
async function chosenTasks(values: { tasks?: string | undefined; only?: string | undefined; share?: string | undefined }): Promise<LoadedTask[]> {
  const picked = pickTasks(await loadBenchmark(path.resolve(values.tasks ?? "benchmarks"), process.cwd()), (values.only ?? "").split(","));
  return values.share === undefined || values.share.trim() === "" ? picked : shareOf(picked, values.share);
}

async function fetchTasks(argv: string[]): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { tasks: { type: "string" }, only: { type: "string" }, share: { type: "string" } } });
  const tasks = (await chosenTasks(values)).filter((one) => one.task.source !== undefined);
  let failed = 0;
  for (const loaded of tasks) {
    const source = loaded.task.source;
    if (source === undefined) continue;
    try {
      const { fetched, already } = await fetchSource(loaded);
      const what = `${fetched.tests.length} test file(s) to score by, ${fetched.changed.length + fetched.removed.length} other file(s) in the real change`;
      console.log(`${already ? "HERE   " : "FETCHED"}  ${loaded.task.id} from ${source.repo}: ${what}`);
    } catch (error) {
      failed += 1;
      console.log(`FAILED   ${loaded.task.id} from ${source.repo}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  console.log(`\n${tasks.length - failed} of ${tasks.length} task(s) from public repositories are here, under ${path.join("external", "tasks")}`);
  return failed === 0 ? 0 : 1;
}

async function checkTasks(argv: string[]): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { tasks: { type: "string" }, only: { type: "string" }, share: { type: "string" }, out: { type: "string" }, parallel: { type: "string" } } });
  if (!values.out) throw new Error("check-tasks needs --out");
  const out = path.resolve(values.out);
  await mkdir(out, { recursive: true });
  const tasks = await chosenTasks(values);
  const startedAt = new Date().toISOString();
  console.log(`ANSWER KEYS  ${tasks.length} task(s), no model\nIsolation    ${await isolation()}\n`);

  const keys = new Map<string, KeyCheck>();
  const queue = [...tasks];
  const worker = async (): Promise<void> => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const key = await checkKey(next);
      keys.set(key.id, key);
      const said = key.status === "checked" ? (key.holds ? "holds" : `does not hold: ${key.problems.join("; ")}`) : key.status === "setup_failed" ? "could not be installed" : `was not checked: ${key.reason ?? ""}`;
      console.log(`[${key.id}] ${said} (${key.durationSec} s)`);
    }
  };
  await Promise.all(Array.from({ length: positiveInt(values.parallel, "--parallel") ?? 1 }, worker));

  const report = keysReport(startedAt, tasks.flatMap((one) => keys.get(one.task.id) ?? []));
  await writeFile(path.join(out, "keys.json"), JSON.stringify(report, null, 2) + "\n", "utf8");
  const said = summarizeKeys(report);
  await writeFile(path.join(out, "keys.txt"), `${said}\n`, "utf8");
  console.log(`\n${said}\n\nReport  ${path.join(out, "keys.json")}`);
  return report.failed.length === 0 ? 0 : 1;
}

/** VT323, the display's typeface, as the web app keeps it, with its licence beside it. */
const DISPLAY_FONT = fileURLToPath(new URL("../../web/src/monitor/assets/fonts/vt323-latin-400-normal.woff2", import.meta.url));

async function results(argv: string[]): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { runs: { type: "string" }, out: { type: "string" }, font: { type: "string" } } });
  if (!values.runs || !values.out) throw new Error("results needs --runs and --out");
  const out = path.resolve(values.out);
  await mkdir(out, { recursive: true });
  const built = await buildResults(path.resolve(values.runs));
  // The typeface goes into the page only with its licence beside it.
  const fontFile = path.resolve(values.font ?? DISPLAY_FONT);
  const font = await readFile(fontFile).catch(() => undefined);
  const licence = await readFile(path.join(path.dirname(fontFile), "VT323-LICENSE.txt"), "utf8").catch(() => undefined);
  const withFont = font !== undefined && licence !== undefined;
  await writeFile(path.join(out, "index.html"), resultsPage(built, withFont ? { font } : {}), "utf8");
  await writeFile(path.join(out, "results.json"), `${JSON.stringify(built, null, 2)}\n`, "utf8");
  if (withFont) await writeFile(path.join(out, "OFL.txt"), licence, "utf8");
  const finished = built.runs.filter((run) => run.finished).length;
  console.log(
    `RESULTS  ${built.runs.length} run(s) of the benchmark, ${finished} of them finished, in ${built.groups.length} set(s) of tasks\n` +
      `${withFont ? "" : `Typeface ${fontFile} or its licence was not found, so the page uses the reader's own monospace type\n`}` +
      `Page     ${path.join(out, "index.html")}`,
  );
  return 0;
}

async function models(): Promise<number> {
  const services = await commandServices(process.env).list();
  for (const { name, address, models: names, failed } of services) {
    if (names !== undefined) console.log([`${names.length} model(s) of ${name} at ${address}`, ...names, ""].join("\n"));
    else console.error(`${name} at ${address}: ${failed}`);
  }
  return services.some((service) => service.failed !== undefined) ? 1 : 0;
}

async function ui(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: { port: { type: "string" }, data: { type: "string" }, listen: { type: "string" }, "allow-host": { type: "string", multiple: true } },
  });
  const allowHosts = [...(process.env["ENSEMBLE_ALLOW_HOSTS"] ?? "").split(","), ...(values["allow-host"] ?? [])]
    .map((host) => host.trim())
    .filter((host) => host !== "");
  const root = ROOT;
  const env = process.env;
  const defaultModel = env["ENSEMBLE_MODEL"] ?? DEFAULT_MODEL;
  const dataDir = path.resolve(values.data ?? defaultDataDir());
  // The key and the limits come from what is kept and from the environment, the same way for the app, the
  // check-up and the setup.
  const { store, access } = await accessFor(dataDir, env);
  // What the app knows beyond its runs: the wiki, the skills, and the conversations that write to both. The wiki
  // is searched by meaning where the model service makes embeddings, and by words either way.
  const embedding = new WikiEmbedding({ access, dataDir });
  const wiki = await Wiki.open(path.join(dataDir, "wiki"), { embedder: embedding });
  const skills = await Skills.open(path.join(dataDir, "skills"));
  // What the owner lets in from outside: the web, and tool servers. A server's program is shut in the way a run's
  // commands are, so it is the run manager's sandbox that it is started in.
  const outside: OutsideAccess = new OutsideAccess({ store, dataDir, webKey: () => access.ollamaKey, sandbox: () => manager.sandbox() });
  // What the owner tells each role for every run, one file a role, read again at the start of each run.
  const roles = await StandingInstructions.open(dataDir);
  const manager: RunManager = new RunManager({
    dataDir,
    wiki,
    outside: (request) => outside.forRun(request),
    instructions: () => roles.forRun(),
    // The same embeddings the wiki is searched with, counted toward the same day.
    embedder: embedding,
    samples: { tasklist: path.join(root, "examples", "tasklist") },
    provider: () => access.provider(),
    defaultModel,
    chosen: () => access.models,
    dailyTokens: () => access.dailyTokens,
    dailyUsd: () => access.dailyUsd,
    boostModel: () => access.boostModel,
    account: access.account,
  });
  const chats = new ChatManager({ dataDir, wiki, skills, runs: manager, outside, provider: () => access.provider(), model: () => access.models.aide ?? access.models.fast ?? access.models.strong ?? defaultModel });
  // What tells the owner that a run needs them: it hears every run, and says nothing until they turn it on.
  const notify = new Notifier({ store });
  manager.watchAll((heard) => notify.heard(heard));
  // What offers a finished run back as a draft pull request on GitHub. It does nothing until the owner turns
  // it on in Settings, and then only on their press, one run at a time.
  const github = new Offering({ store, runs: manager });
  // The bot on Discord the owner talks to, when they have set one up. It hears every run, as the messages do,
  // and answers one account only.
  const discord = new DiscordBot({ store, runs: manager, chats });
  manager.watchAll((heard) => discord.heard(heard));
  // The requests that start by themselves. Each starts a run the way a press on Start does, under the same limits.
  const orders = await StandingOrders.open({
    dataDir,
    manager,
    tell: (message) => {
      notify.tell(message);
      discord.tell(message);
    },
  });
  // A conversation spends from the same day as the runs, and so does embedding the wiki.
  manager.countAlso(async (since) => (await chats.tokensSince(since)) + (await embedding.tokensSince(since)));
  embedding.limitBy(() => manager.mayEmbed());
  // Found before the first page is served, so the page can say how runs are isolated.
  const sandbox = await manager.sandbox();
  const signIn = (env["ENSEMBLE_SIGN_IN"] ?? "").trim().toLowerCase() || "on";
  if (signIn !== "on" && signIn !== "off") throw new Error('ENSEMBLE_SIGN_IN can be "on", as it is where nothing is said, or "off".');
  const owner = await Owner.open(dataDir);
  const commit = await readCommit(root);
  const server = await startUiServer({
    manager,
    chats,
    wiki,
    skills,
    webRoot: path.join(root, "packages", "web", "dist"),
    // The terminal app as one file, for a computer that has Node and nothing else of this.
    terminalFile: path.join(root, "packages", "cli", "dist", "term.js"),
    port: positiveInt(values.port, "--port") ?? 4317,
    access,
    outside,
    orders,
    notify,
    github,
    discord,
    roles,
    owner,
    requireSignIn: signIn === "on",
    defaultModel,
    allowHosts,
    ...(commit === undefined ? {} : { commit }),
    ...(values.listen ?? process.env["ENSEMBLE_LISTEN"] ? { listen: (values.listen ?? process.env["ENSEMBLE_LISTEN"]) as string } : {}),
  });
  console.log(`Ensemble is open at ${server.url}`);
  if (allowHosts.length > 0) console.log(`It also answers to ${allowHosts.join(", ")}, for a private network that forwards to it.`);
  const ready = access.services.filter((service) => service.ready);
  console.log(ready.length > 0 ? `Models come from ${ready.map((service) => `${service.name} (${service.address})`).join(" and ")}.` : "No model key is set yet, so only the demo can run. Add one in the app, under Settings.");
  console.log(describeSandbox(sandbox.status));
  if (access.dailyTokens > 0) console.log(`All runs together may use ${access.dailyTokens.toLocaleString("en-US")} tokens a day.`);
  if (access.dailyUsd > 0) console.log(`Runs stop once the model account has used $${access.dailyUsd.toFixed(2)} in a day.`);
  const listensBeyond = !["127.0.0.1", "::1", "localhost"].includes((values.listen ?? env["ENSEMBLE_LISTEN"] ?? "127.0.0.1").trim());
  if (signIn === "off") console.log("It asks for no password (ENSEMBLE_SIGN_IN=off), so any program on this computer can use it, what a project runs to install itself among them.");
  else console.log(`It asks for the owner's password.${owner.configured ? "" : " The first person to open it chooses one, and nothing starts by itself until then."}`);
  console.log(listensBeyond ? "It answers the devices on its private network. Press Ctrl+C to close it." : "It answers this computer only. Press Ctrl+C to close it.");
  const wake = async (): Promise<void> => {
    // A run that was going when the app last stopped goes on from its log: a restart costs it only the replies
    // that were being written.
    const picked = await manager.recover();
    if (picked.length > 0) console.log(`Picked up ${picked.length === 1 ? "the run" : `${picked.length} runs`} that ${picked.length === 1 ? "was" : "were"} going when the app last stopped.`);
    // Only now does anything start by itself: an order waits for the run it started, and that run is going again.
    orders.start();
    // The line to Discord is opened if the owner had it on. Nothing listens here: the app calls out.
    discord.start();
  };
  // Until there is a password, whoever asks first chooses it. So no command of a run is started before that: a
  // project being installed could ask first.
  if (signIn === "off" || owner.configured) await wake();
  else void owner.whenChosen().then(wake).catch((error: unknown) => console.error(`What was going when the app last stopped was not picked up: ${error instanceof Error ? error.message : String(error)}`));
  // Whether the model service makes embeddings is found out by asking it for one. The app does not wait for the answer.
  void wiki.prepareSearch().then(
    (search) => console.log(search.meaning ? `The wiki is searched by meaning as well as by words, with ${search.model}.` : `The wiki is searched by its words. ${search.reason ?? ""}`.trim()),
    () => undefined,
  );
  // Ctrl+C, or the service manager stopping the app, as it does to bring in an update.
  await new Promise<void>((resolve) => {
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
  });
  orders.close();
  discord.close();
  // The programs of tool servers are this app's to end: none is left running behind it.
  await outside.close();
  await server.close();
  // A run that is still going would keep the process alive until its model answered. It is left where its log
  // ends instead, and picked up from there when the app next starts.
  process.exit(0);
}

async function demo(dirArg: string | undefined): Promise<number> {
  const dir = dirArg ? path.resolve(dirArg) : await mkdtemp(path.join(tmpdir(), "ensemble-demo-"));
  // What the demo runs is this app's own code, so it runs wherever it can.
  console.log(`Isolation  ${await isolation(defaultSandbox())}\n`);
  const workspace = await Workspace.open(dir);
  const log = path.join(workspace.root, ".ensemble", "events.jsonl");
  const result = await runTeam({
    request: demoRequest,
    workspace,
    provider: new ScriptedProvider(demoScript(workspace.isolated && resolveConfig(demoConfig).commands)),
    config: demoConfig,
    store: new JsonlEventStore(log),
    approve: async () => ({ approved: true, by: "demo (auto-approve)" }),
    onEvent: printEvent,
  });
  return report(result, workspace, log);
}

function replay(file: string | undefined): number {
  if (!file) throw new Error("replay needs the path to an events.jsonl file");
  const events = readJsonl(path.resolve(file));
  events.forEach(printEvent);
  console.log(`\n${summarize(projectRun(events))}`);
  return 0;
}

const [command, ...rest] = process.argv.slice(2);
try {
  switch (command) {
    case "run":
      process.exitCode = await run(rest);
      break;
    case "check-reviewer":
      process.exitCode = await checkReviewer(rest);
      break;
    case "bench":
      process.exitCode = await bench(rest);
      break;
    case "fetch-tasks":
      process.exitCode = await fetchTasks(rest);
      break;
    case "check-tasks":
      process.exitCode = await checkTasks(rest);
      break;
    case "results":
      process.exitCode = await results(rest);
      break;
    case "models":
      process.exitCode = await models();
      break;
    case "sandbox":
      process.exitCode = await sandboxCommand();
      break;
    case "reset-password": {
      const { values } = parseArgs({ args: rest, options: { data: { type: "string" } } });
      const had = await Owner.reset(path.resolve(values.data ?? defaultDataDir()));
      console.log(had ? "The password is forgotten and every browser is signed out. Start the app; the next person to open it chooses a new password." : "No password was set there.");
      break;
    }
    case "ui":
      process.exitCode = await ui(rest);
      break;
    case "doctor": {
      const { values } = parseArgs({ args: rest, options: { data: { type: "string" }, server: { type: "string" }, offline: { type: "boolean" }, json: { type: "boolean" } } });
      process.exitCode = await doctor(
        {
          dataDir: path.resolve(values.data ?? defaultDataDir()),
          env: process.env,
          root: ROOT,
          server: whereTheAppIs(values.server),
          online: values.offline !== true,
          json: values.json === true,
          // Asked in a folder made for it, shut in the way a run's commands are.
          languages: async () => {
            const scratch = await Workspace.open(await mkdtemp(path.join(tmpdir(), "ensemble-doctor-")));
            // Told what a run's commands are told, so that each tool is asked the way a run would start it.
            scratch.configure({ env: { ...TOOL_ENV } });
            try {
              return await languagesHere(scratch);
            } finally {
              await scratch.dispose();
              await rm(scratch.root, { recursive: true, force: true });
            }
          },
          // Folded to the screen for a person, and left whole for a program that reads it.
          ...(process.stdout.isTTY && typeof process.stdout.columns === "number" && process.stdout.columns > 0 ? { width: process.stdout.columns } : {}),
        },
        (text) => void process.stdout.write(text),
      );
      break;
    }
    case "setup": {
      const { values } = parseArgs({ args: rest, options: { data: { type: "string" }, server: { type: "string" }, "if-needed": { type: "boolean" } } });
      const desk = keyboard(() => {
        process.stdout.write("\nLeft before the end. What was answered up to here is kept.\n");
        process.exit(130);
      });
      const code = await setup(
        { dataDir: path.resolve(values.data ?? defaultDataDir()), env: process.env, root: ROOT, server: whereTheAppIs(values.server), ifNeeded: values["if-needed"] === true },
        desk,
      );
      desk.close();
      // It leaves by its own code: a keyboard that is still listened to would keep the process here.
      process.exit(code);
      break;
    }
    case "term":
      // Leaves by its own code: a line editor that is still listening would keep the process here.
      process.exit(await runTerminal(rest));
      break;
    case "demo":
      process.exitCode = await demo(rest[0]);
      break;
    case "replay":
      process.exitCode = replay(rest[0]);
      break;
    default:
      console.log(USAGE);
      process.exitCode = command === undefined || command === "help" ? 0 : 2;
  }
} catch (error) {
  console.error(`ensemble: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
