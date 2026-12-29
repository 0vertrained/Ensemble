/**
 * Conversations with the aide, kept the way runs are: one append-only log a
 * conversation, from which everything a page shows is worked out.
 *
 * The aide's tools are made here, because they reach what the server holds:
 * the wiki, the skills, the runs and the projects. It can read all four and
 * write to the first two. It can put a run up for the person to start, and
 * that is all it can do about one: starting it is a request only the
 * person's own page can make. So what a run spends is always spent on a
 * person's say, however the aide came to propose it and whatever it had
 * read. It cannot approve a plan, stop a run, change a setting, remove
 * anything, or change a file outside the wiki and the skills.
 *
 * Where the owner has given it the web or a tool server, it can use those
 * too. A tool the owner wants to be asked about is put to the person in the
 * conversation, with what would be sent, and runs only on their press.
 */
import { randomBytes } from "node:crypto";
import { appendFile, mkdir, readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import {
  ONE_AGENT_TASK,
  PROJECT_TESTS,
  RepoTools,
  SKILL_AFTER_USES,
  Workspace,
  TIDY_AFTER_SKILLS,
  TIDY_MOST,
  chatTurn,
  foldUpTo,
  inSession,
  lookOverShelf,
  sumUpEarlier,
  projectRun,
  reflectOnTurn,
  notAskedFor,
  remarksIn,
  skillTools,
  oldWaySaid,
  startedSaid,
  stillSaid,
  unrunTold,
  wikiTools,
  type ChatMessage,
  type ChatTool,
  type ModelProvider,
  type RunEvent,
  type Skills,
  type ToolAnswer,
  type Wiki,
} from "@ensemble/core";
import type { AskPerson, OutsideAccess } from "./outside.js";
import { RunError, type RunManager, type RunSummary, type StartRequest } from "./runs.js";

/** A run the aide has put up for the person to start: what the team would be asked, and what it would work on a copy of. */
export interface Proposal {
  /** Its name within the conversation: p1, p2 and so on. */
  id: string;
  title: string;
  request: string;
  source: "sample" | "github" | "folder";
  sample?: string;
  repo?: string;
  folder?: string;
  setup?: string;
  testCommand?: string;
  testDir?: string;
}

/** A proposal as it stands: open to be started, replaced by a later one, or started. */
export interface ProposalView extends Proposal {
  state: "open" | "replaced" | "started";
  /** The run it became. */
  run?: string;
}

export type ChatEventBody =
  | { type: "chat.started" }
  /** What the person said. `via` is where they said it when that was not the app itself, such as "discord". */
  | { type: "chat.said"; text: string; via?: string }
  | { type: "chat.tool"; tool: string; target: string; ok: boolean; wrote?: { kind: "wiki" | "skill"; name: string } }
  /**
   * The aide asked for a tool that changes something outside the app, and waits for the person to say whether it
   * may. `arguments` is exactly what would be sent to the tool.
   */
  | { type: "tool.asked"; ask: string; server: string; tool: string; arguments: string }
  /** The person's answer. "nobody" when the aide was stopped before they gave one. */
  | { type: "tool.answered"; ask: string; allowed: boolean; by: "you" | "nobody"; via?: string }
  /** Shaped like a run's, so that what a conversation used is counted the same way. */
  | { type: "model.responded"; model: string; inputTokens: number; outputTokens: number }
  | { type: "chat.answered"; text: string }
  | { type: "chat.failed"; reason: string }
  /** The aide looked back at what it had just done and wrote down how. */
  | { type: "skill.written"; name: string; description: string }
  /** The aide put up a run. It replaces the one it put up before, if that was not started. */
  | ({ type: "proposal.made" } & Proposal)
  /** The person started it. `changed` when they did so from the start form, where it can be changed first. */
  | { type: "proposal.started"; proposal: string; run: string; title: string; changed?: true; via?: string }
  /**
   * The start of the conversation was summed up, because it no longer fits in what the aide is shown. `upTo` is
   * the last thing said that the summary covers. From then on the aide is shown the summary and what came after.
   */
  | { type: "chat.summed"; upTo: number; text: string }
  /** Skills the aide thinks could be taken off its shelf, put up for the person to look at. It removes none itself. */
  | { type: "tidy.proposed"; id: string; remove: { name: string; why: string; opened: number }[] }
  /** What the person did with them: the ones they took away, and the ones that stayed. */
  | { type: "tidy.applied"; tidy: string; removed: string[]; kept: string[] };

/** Skills put up for removal in a conversation, as the list stands now. */
export interface TidyView {
  id: string;
  /** Each skill put up, with why, and how many times it had been opened when it was put up. */
  remove: { name: string; why: string; opened: number }[];
  /** Open until the person answers it, or the aide puts up another in its place. */
  state: "open" | "answered" | "replaced";
  removed?: string[];
}

/** Every list of skills put up for removal in a conversation, oldest first. One is open at a time. */
export function tidiesIn(events: readonly ChatEvent[]): TidyView[] {
  const all: TidyView[] = [];
  for (const event of events) {
    if (event.type === "tidy.proposed") {
      for (const earlier of all) if (earlier.state === "open") earlier.state = "replaced";
      all.push({ id: event.id, remove: event.remove, state: "open" });
    } else if (event.type === "tidy.applied") {
      const found = all.find((one) => one.id === event.tidy);
      if (found !== undefined) Object.assign(found, { state: "answered", removed: event.removed });
    }
  }
  return all;
}

export type ChatEvent = ChatEventBody & { seq: number; at: string };

export interface ChatSummary {
  id: string;
  title: string;
  startedAt: string;
  updatedAt: string;
  /** Things said, by either side. */
  messages: number;
  /** The aide is working on an answer. */
  busy: boolean;
}

export type ChatSignal =
  | { type: "event"; event: ChatEvent }
  /** A piece of the answer being written. With `restart`, what was sent of it so far is withdrawn. */
  | { type: "text"; chunk: string; restart?: true; thinking?: number }
  /** The aide has stopped working: it answered, failed, or was stopped. */
  | { type: "idle" };

export interface ChatManagerOptions {
  dataDir: string;
  wiki: Wiki;
  skills: Skills;
  /** For the tools that read runs, and for the day's limits, which a conversation spends from like a run does. */
  runs: RunManager;
  /** The provider for a turn. Called once a turn, so a missing key is reported when something is said. */
  provider?: () => ModelProvider;
  model: () => string;
  /** What the owner lets the aide use from outside: the web, and the tools on servers they connected. */
  outside?: Pick<OutsideAccess, "forAide">;
  now?: () => Date;
}

interface Live {
  events: ChatEvent[];
  listeners: Set<(signal: ChatSignal) => void>;
  abort?: AbortController;
  /** The tools the aide is waiting to use until the person says they may, each with how to give the answer. */
  asks: Map<string, (allowed: boolean, via?: string) => void>;
  /** The last line being written to the log, so that lines reach the file in the order they were made. */
  written: Promise<unknown>;
}

const MESSAGE_CHARS = 8_000;
/** How long a proposed run's title, request and commands may be. A person reads all of it before starting it. */
export const PROPOSAL_LIMITS = { title: 120, request: 4_000, command: 200 } as const;

/** Every run put up in a conversation, oldest first, as each stands now. One is open at a time. */
export function proposalsIn(events: readonly ChatEvent[]): ProposalView[] {
  const all: ProposalView[] = [];
  for (const event of events) {
    if (event.type === "proposal.made") {
      for (const earlier of all) if (earlier.state === "open") earlier.state = "replaced";
      const { type: _type, seq: _seq, at: _at, ...proposal } = event;
      all.push({ ...proposal, state: "open" });
    } else if (event.type === "proposal.started") {
      const found = all.find((p) => p.id === event.proposal);
      if (found !== undefined) Object.assign(found, { state: "started", run: event.run });
    }
  }
  return all;
}

/** What a proposed run would work on, in words. */
export function whereOf(proposal: Pick<Proposal, "source" | "sample" | "repo" | "folder">): string {
  if (proposal.source === "github") return `a copy of github.com/${proposal.repo ?? ""}`;
  if (proposal.source === "folder") return `a copy of the folder ${proposal.folder ?? ""}`;
  return "the sample project";
}

/** What starting a proposed run asks of the run manager: the same request the start form makes. */
function requestOf(proposal: Proposal): StartRequest {
  return {
    source: proposal.source,
    ...(proposal.source === "sample" ? { sample: proposal.sample ?? "" } : proposal.source === "github" ? { repo: proposal.repo ?? "" } : { folder: proposal.folder ?? "" }),
    title: proposal.title,
    body: proposal.request,
    ...(proposal.setup ? { setup: proposal.setup } : {}),
    // The bundled sample has its tests run by Node itself, as the start form has it.
    ...(proposal.testCommand ? { testCommand: proposal.testCommand } : proposal.source === "sample" ? { testCommand: "node --test" } : {}),
    ...(proposal.testDir ? { testDir: proposal.testDir } : {}),
  };
}

const exists = (target: string): Promise<boolean> =>
  stat(target).then(
    () => true,
    () => false,
  );

function readLog(text: string): ChatEvent[] {
  const events: ChatEvent[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      events.push(JSON.parse(line) as ChatEvent);
    } catch {
      // A line torn by a dying process is the last one, and is not an event.
      break;
    }
  }
  return events;
}

interface ChangedTest {
  file: string;
  test: string;
  change: string;
}

/** The tests of the project a design or a tech lead's verdict calls out of date. A log from before there was a place for them has none. */
const outdatedIn = (said: unknown): { file: string; tests: string[]; criterion: string; why: string }[] => (said as { outdated?: { file: string; tests: string[]; criterion: string; why: string }[] } | undefined)?.outdated ?? [];

/** A run as the aide is shown it: what was asked, how it ended, and what the team decided and wrote. */
/** Most files named to the aide that have a project's tests started another way. The digest has the rest of a run to tell as well. */
const ALTERED_TOLD = 6;

export function runDigest(events: readonly RunEvent[]): string {
  const view = projectRun(events);
  const lines = [`# ${view.title}`, `Status: ${view.status}${view.reason === undefined ? "" : ` (${view.reason})`}`, `Model calls: ${view.modelCalls}, tokens: ${view.tokens}`];
  const started = events.find((e) => e.type === "run.started");
  if (started?.type === "run.started" && started.request.body !== "") lines.push(`\n## The request\n${started.request.body}`);
  const latest = new Map<string, unknown>();
  // Every draft of each task, and the tasks whose work went on as an earlier one had it.
  const drafts = new Map<string, unknown[]>();
  const backTo = new Map<string, Extract<RunEvent, { type: "draft.kept" }>>();
  const oneMore = (taskId: string, draft: unknown): void => void drafts.set(taskId, [...(drafts.get(taskId) ?? []), draft]);
  for (const event of events) {
    if (event.type === "artifact.accepted") {
      latest.set(event.subject === undefined ? event.kind : `${event.kind} ${event.subject}`, event.artifact);
      if (event.kind !== "change_set" || event.subject === undefined) continue;
      oneMore(event.subject, event.artifact);
      backTo.delete(event.subject);
    } else if (event.type === "draft.kept") {
      const draft = drafts.get(event.taskId)?.[event.draft - 1];
      latest.set(`change_set ${event.taskId}`, draft);
      oneMore(event.taskId, draft);
      backTo.set(event.taskId, event);
    }
  }
  const prd = latest.get("prd") as { problem?: string; acceptanceCriteria?: { id: string; statement: string }[]; cannotDo?: { asked: string; why: string }[] } | undefined;
  if (prd !== undefined) lines.push(`\n## Requirements\n${prd.problem ?? ""}\n${(prd.acceptanceCriteria ?? []).map((c) => `- ${c.id}: ${c.statement}`).join("\n")}`);
  // What the team said it could not do comes straight after what it took on, so the aide never tells the owner that all of it was done.
  if ((prd?.cannotDo ?? []).length > 0) lines.push(`\n## Asked for, and the team said it has no way to do it\n${(prd?.cannotDo ?? []).map((one) => `- ${one.asked} (${one.why})`).join("\n")}`);
  const architecture = latest.get("architecture") as { approach?: string; decisions?: { title: string; decision: string; rationale: string }[] } | undefined;
  if (architecture !== undefined) {
    lines.push(`\n## Architecture\n${architecture.approach ?? ""}\n${(architecture.decisions ?? []).map((d) => `- ${d.title}: ${d.decision} (${d.rationale})`).join("\n")}`);
  }
  // Every check of a finished run passed, and some of the checks may have been changed for it. The aide has both to tell.
  const update = latest.get("test_update") as { changed?: ChangedTest[]; stands?: { file: string; test: string; why: string }[] } | undefined;
  const contradicted = [...outdatedIn(latest.get("architecture")), ...outdatedIn(latest.get("defect_report"))];
  if (contradicted.length > 0) lines.push(`\n## Tests the project had that the request makes untrue\n${contradicted.map((one) => `- ${one.tests.map((test) => `"${test}"`).join(", ")} in ${one.file}, by ${one.criterion} (${one.why})`).join("\n")}`);
  if ((update?.changed ?? []).length > 0) lines.push(`\n## What QA changed in them\n${(update?.changed ?? []).map((one) => `- "${one.test}" in ${one.file}: ${one.change}`).join("\n")}`);
  if ((update?.stands ?? []).length > 0) lines.push(`\n## What QA left as it is\n${(update?.stands ?? []).map((one) => `- "${one.test}" in ${one.file}: ${one.why}`).join("\n")}`);
  const instructed = events.find((event) => event.type === "roles.instructed");
  if (instructed?.type === "roles.instructed") {
    // Which roles, not what they were told: that is the owner's to read on the run's page.
    lines.push(`\n## Standing instructions\nThe owner's standing instructions went to: ${Object.keys(instructed.roles).join(", ")}.`);
  }
  const handed = events.findLast((event) => event.type === "handed.over");
  if (handed?.type === "handed.over") lines.push(`\n## Before the team\nOne agent had the job first, and ${handed.by === "agent" ? "gave it to the team" : "the harness gave it to the team"}: ${handed.why}. Nothing it wrote was kept.`);
  const sized = events.findLast((event) => event.type === "team.sized");
  if (sized?.type === "team.sized" && sized.size === "one") {
    lines.push(`\n## Who did it\nOne agent did the job, and a reviewer read its change. There were no requirements, no plan, and no tester who had not seen the code. The harness counted: ${sized.why}.`);
  } else if (sized?.type === "team.sized") {
    // The tech lead and QA are called in after all where a test the project had fails and is not the developer's to change.
    const calledIn = events.some((event) => event.type === "agent.called" && (event.role === "tech_lead" || event.role === "qa"));
    const small = `A small job: one developer wrote the change and its tests, and a reviewer read both. ${calledIn ? "The tech lead, and QA if it was needed, were called in once tests the project already had failed." : "No tech lead, designer or QA was asked."}`;
    lines.push(`\n## Team\n${sized.size === "small" ? small : "The whole team."} ${sized.by === "you" ? "The short path was asked for." : `The harness counted the design: ${sized.why}.`}`);
  }
  // The plan a tech lead wrote, or on a small job the one the harness made from the design.
  const made = events.findLast((event) => event.type === "plan.made");
  const plan = (made?.type === "plan.made" ? made.plan : latest.get("task_plan")) as { tasks?: { id: string; title: string; files: string[] }[] } | undefined;
  if (plan !== undefined) lines.push(`\n## Plan\n${(plan.tasks ?? []).map((t) => `- ${t.id} ${t.title} (${t.files.join(", ")})`).join("\n")}`);
  const rework = events.filter((e) => e.type === "rework.requested");
  if (rework.length > 0) lines.push(`\n## What was sent back\n${rework.map((e) => (e.type === "rework.requested" ? `- ${e.taskId === PROJECT_TESTS ? "The change to the project's own tests" : e.taskId === ONE_AGENT_TASK ? "The one agent's change" : e.taskId}, by the ${e.source === "tests" ? "tests" : e.source === "trial" ? "harness, which tried it" : "reviewer"}: ${e.reasons.join(" ")}` : "")).join("\n")}`);
  if (backTo.size > 0) lines.push(`\n## What went on as an earlier draft had it\nThe harness went back to a draft that had passed.\n${[...backTo.values()].map((one) => `- ${one.taskId === ONE_AGENT_TASK ? "The one agent's change" : one.taskId}, draft ${one.draft}: ${one.why}`).join("\n")}`);
  // Work that finished passed every test. What its reviewer still had against it is for the owner to judge, so the aide has it to tell.
  const remarks = view.status === "succeeded" ? remarksIn(events) : [];
  if (remarks.length > 0) {
    lines.push(
      `\n## What the reviewer would still change\nNone of it held the work up. It is what the reviewer suspects and did not show, would like the tests to hold as well, or asks for beyond the request. The owner is to judge it.\n` +
        remarks.map((one) => `- ${one.file === undefined ? "" : `${one.file}: `}${one.comment}${one.shows === undefined ? "" : ` (${one.shows})`} ${notAskedFor(one)}`.trimEnd()).join("\n"),
    );
  }
  const ended = events.findLast((event) => event.type === "run.finished");
  if (ended?.type === "run.finished" && ended.start !== undefined) {
    const { altered, still } = ended.start;
    lines.push(
      `\n## How the project's tests are started now\n${startedSaid(ended.start, "the project's")} The owner is to check that none is left out that they count on.\n${altered.slice(0, ALTERED_TOLD).map((one) => `- ${one.path} ${one.said}\n`).join("")}${altered.length > ALTERED_TOLD ? `- ${altered.length - ALTERED_TOLD} more files\n` : ""}` +
        (still === undefined ? "" : `${stillSaid(still, "the project had")} `) +
        oldWaySaid(ended.start),
    );
  }
  if (ended?.type === "run.finished" && ended.unrun !== undefined) lines.push(`\n## ${ended.unrun.passes === true ? "Tests that hold nothing new" : "Tests that are never run"}\n${unrunTold(ended.unrun)}`);
  if (view.testRuns.length > 0) lines.push(`\n## Test runs\n${view.testRuns.map((t, i) => `- run ${i + 1}: ${t.startedAsBefore === "failed" ? "passed as the work has the tests started, and failed as they were started before" : t.passed ? "passed" : t.still === undefined ? "failed" : `passed, and did not count. ${stillSaid(t.still, "the project had")}`}`).join("\n")}`);
  if (view.filesWritten.length > 0) lines.push(`\n## Files written\n${view.filesWritten.map((f) => `- ${f}`).join("\n")}`);
  // Nobody writes a release note for the job of one agent, so its own account of the change is what there is to tell.
  const own = sized?.type === "team.sized" && sized.size === "one" ? (latest.get(`change_set ${ONE_AGENT_TASK}`) as { summary?: string } | undefined) : undefined;
  if (own?.summary !== undefined) lines.push(`\n## What its author said of it\n${own.summary}`);
  const release = latest.get("release_note") as { summary?: string; risks?: string[] } | undefined;
  if (release !== undefined) lines.push(`\n## Release note\n${release.summary ?? ""}${(release.risks ?? []).length > 0 ? `\nRisks: ${(release.risks ?? []).join("; ")}` : ""}`);
  return lines.join("\n").slice(0, 9_000);
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** What a run can work on a copy of, as far as the aide may name it. */
interface Projects {
  samples: string[];
  /** Folders and repositories that runs started on this machine have worked on. */
  folders: string[];
  repos: string[];
}

const REPO = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/;
const oneLine = (value: unknown): string => text(value).replace(/\s+/g, " ").trim();

/** How the choices of project are put to the aide, in the tool's own description and when it names one that will not do. */
function choicesOf(projects: Projects): string {
  const choices: string[] = [];
  if (projects.samples.length === 1) choices.push(`"sample" for the sample project`);
  else if (projects.samples.length > 1) choices.push(`a sample project (${projects.samples.map((name) => `"${name}"`).join(", ")})`);
  choices.push(`a public GitHub repository as "owner/name"`);
  if (projects.folders.length > 0) choices.push(`a folder an earlier run worked on (${projects.folders.slice(0, 8).map((folder) => `"${folder}"`).join(", ")})`);
  return choices.join(", or ");
}

/**
 * Read what the aide asked to put up. It may name the sample, any public repository, or a folder that a run
 * started here has already worked on. A folder is read from this machine's disk and sent to the model service,
 * so a new one is for the person to name, in the start form, and not for a model that may have been told to.
 */
function draft(args: Record<string, unknown>, projects: Projects): { proposal: Omit<Proposal, "id"> } | { problem: string } {
  const title = oneLine(args["title"]);
  const request = text(args["request"]).trim();
  if (title === "") return { problem: `A run needs a title: what should the team do, in one line?` };
  if (title.length > PROPOSAL_LIMITS.title) return { problem: `Keep the title under ${PROPOSAL_LIMITS.title} characters. The details go in "request".` };
  if (request === "") return { problem: `A run needs a request: what should change and why, and what a user sees when it works.` };
  if (request.length > PROPOSAL_LIMITS.request) return { problem: `Keep the request under ${PROPOSAL_LIMITS.request} characters. The person reads all of it before starting the run.` };

  const project = oneLine(args["project"]);
  const repo = project.replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/$/, "");
  let where: Pick<Proposal, "source" | "sample" | "repo" | "folder">;
  if (projects.samples.includes(project)) where = { source: "sample", sample: project };
  else if ((project === "sample" || project === "") && projects.samples.length === 1) where = { source: "sample", sample: projects.samples[0] as string };
  else if (path.isAbsolute(project)) {
    if (!projects.folders.includes(project)) {
      return { problem: `No run has worked on the folder ${project} yet, so you cannot put one up for it. The person can start a run on a new folder themselves, from Start a run. You can put one up on ${choicesOf(projects)}.` };
    }
    where = { source: "folder", folder: project };
  } else if (REPO.test(repo)) where = { source: "github", repo };
  else return { problem: `${project === "" ? `Say which project with "project"` : `"${project}" is not a project a run can be put up for`}. It can be ${choicesOf(projects)}.` };

  const commands: Partial<Pick<Proposal, "setup" | "testCommand" | "testDir">> = {};
  for (const [given, key] of [["setup", "setup"], ["test", "testCommand"], ["test_dir", "testDir"]] as const) {
    const value = oneLine(args[given]);
    if (value === "") continue;
    if (value.length > PROPOSAL_LIMITS.command) return { problem: `Keep "${given}" under ${PROPOSAL_LIMITS.command} characters.` };
    // The sample is always installed and tested the same way.
    if (where.source !== "sample") commands[key] = value;
  }
  return { proposal: { title, request, ...where, ...commands } };
}

/** What the aide is told about putting up runs, beside the tool's own description. */
const RUN_GUIDANCE =
  "When an idea is ready to build and the person wants it built, put it up as a run with run_propose. You cannot start a run: what you put up becomes a card in the conversation, and the person starts it there, or changes it first. " +
  "Write the request the way a good issue is written: what should change and why, what a user sees when it works, and what is left out. Say that it is up and what they can do with it. " +
  "Once a run has been started, read it with run_read when the person asks how it is going, and link to it as [its title](#run-ID) with its id in place of ID. " +
  "When a run is over the person takes its work out themselves, at the end of its page or in the terminal: onto a branch in the folder it worked on a copy of (/branch), as a patch (/patch), or as a draft pull request (/pr). You cannot do that for them.";

/** What the aide can do about runs: see them, and put one up for the person to start. Starting one is not among its tools. */
function runTools(runs: RunManager, projects: Projects, propose: (made: Omit<Proposal, "id">) => Promise<{ proposal: Proposal; replaced: boolean }>): ChatTool[] {
  return [
    {
      name: "runs_list",
      usage: `{"tool": "runs_list"} lists the team's runs, newest first, with how each ended and what it worked on.`,
      target: () => "",
      run: async () => {
        const all = await runs.list();
        if (all.length === 0) return { ok: true, output: "There are no runs yet." };
        return {
          ok: true,
          output: all.slice(0, 25).map((r) => `- ${r.id} | ${r.status} | ${r.startedAt.slice(0, 10)} | ${r.title} | on ${r.source}${r.reason === undefined ? "" : ` | ${r.reason.slice(0, 120)}`}`).join("\n"),
        };
      },
    },
    {
      name: "run_propose",
      usage:
        `{"tool": "run_propose", "title": "What the team should do, in one line", "request": "What should change and why, what a user sees when it works, what is left out", "project": "sample"} ` +
        `puts a run up for the person to start. "project" is what the team works on a copy of: ${choicesOf(projects)}. ` +
        `For a repository or a folder the app reads the project and finds the commands that install and test it, so leave them out. Add "setup", the command that installs it, or "test", the command that runs its tests, ` +
        `only when the person names one, or the wiki or an earlier run says the usual one does not work for this project. ` +
        `You cannot start the run yourself. Putting one up again replaces the last one you put up.`,
      target: (args) => oneLine(args["title"]).slice(0, 160),
      run: async (args) => {
        const read = draft(args, projects);
        if ("problem" in read) return { ok: false, output: read.problem };
        const { proposal, replaced } = await propose(read.proposal);
        return {
          ok: true,
          output: `Put up for the person to start: "${proposal.title}", on ${whereOf(proposal)}.${replaced ? " It replaces the run you put up before." : ""} Tell them it is there. Only they can start it.`,
        };
      },
    },
    {
      name: "run_read",
      usage: `{"tool": "run_read", "id": "run id"} returns what one run was asked, what the team decided, what was sent back and how it ended.`,
      target: (args) => text(args["id"]),
      run: async (args) => {
        try {
          return { ok: true, output: runDigest(await runs.events(text(args["id"]))) };
        } catch {
          return { ok: false, output: `There is no run with the id "${text(args["id"])}". Use runs_list to see the ids.` };
        }
      },
    },
  ];
}

/** What the aide is told about reading projects, beside the tools' own descriptions. */
const MEMORY_GUIDANCE =
  "Earlier conversations with the person are kept. When they refer to something said before that you do not see here, look for it with chats_search before you say you do not know. " +
  "Your skills are counted each time you open one. When the person asks you to tidy them, or you see two that say the same thing, put the ones that could go up with skills_tidy. You cannot remove a skill: the person decides.";

/** The words of a question worth looking for: each once, without the short ones that are in everything. */
function termsOf(query: string): string[] {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  return [...new Set(words)].slice(0, 8);
}

const PROJECT_GUIDANCE =
  "You can read a project's files with project_files, project_search and project_read. Look before you say what a project does or how a change to it should be made, and name the files you rely on. " +
  "You cannot change a project: only a run does that, in its own copy.";

/** Whether the person named a repository themselves, in what they said. */
function namedIn(said: readonly string[], repo: string): boolean {
  const escaped = repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^A-Za-z0-9._-])${escaped}(?![A-Za-z0-9_-])`, "i").test(said.join("\n"));
}

/**
 * What the aide can do to look at a project: list its files, read one, and search them. All three only read,
 * through the same code a run's roles read a repository with, so a path cannot leave the project and a file that
 * may hold secrets is not shown.
 *
 * It can read the sample, a folder a run has worked on, a run's own copy, and a public repository. A repository
 * is fetched to be read only when the person named it or a run has worked on it: one the aide was merely told
 * about by something it read is not fetched.
 */
function projectTools(runs: RunManager, projects: Projects, said: readonly string[]): ChatTool[] {
  const opened = new Map<string, Promise<{ tools: RepoTools } | { problem: string }>>();
  const which =
    `"project" is ${projects.samples.length === 1 ? `"sample" for the sample project` : `a sample project (${projects.samples.map((name) => `"${name}"`).join(", ")})`}, ` +
    `a public GitHub repository as "owner/name", ${projects.folders.length > 0 ? `a folder an earlier run worked on (${projects.folders.slice(0, 8).map((folder) => `"${folder}"`).join(", ")}), ` : ""}` +
    `or "run:ID" for a run's own copy of its project, as the team left it.`;

  const find = async (project: string): Promise<{ tools: RepoTools } | { problem: string }> => {
    const at = async (dir: string): Promise<{ tools: RepoTools }> => ({ tools: new RepoTools(await Workspace.open(dir, { sandbox: await runs.sandbox() })) });
    if (project.startsWith("run:")) {
      const id = project.slice(4).trim();
      const dir = await runs.copyOf(id).catch(() => undefined);
      return dir === undefined ? { problem: `There is no copy of a project for a run with the id "${id}". Use runs_list to see the ids.` } : at(dir);
    }
    const sample = projects.samples.includes(project) ? project : (project === "sample" || project === "") && projects.samples.length === 1 ? projects.samples[0] : undefined;
    const sampleDir = sample === undefined ? undefined : runs.sampleDir(sample);
    if (sampleDir !== undefined) return at(sampleDir);
    if (path.isAbsolute(project)) {
      if (!projects.folders.includes(project)) return { problem: `No run has worked on the folder ${project}, so you cannot read it. The person can start a run on a new folder themselves, from Start a run.` };
      return (await exists(project)) ? at(project) : { problem: `The folder ${project} is not there any more.` };
    }
    const repo = project.replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/$/, "");
    if (!REPO.test(repo)) return { problem: `${project === "" ? `Say which project with "project"` : `"${project}" is not a project you can read`}. ${which}` };
    if (!projects.repos.some((known) => known.toLowerCase() === repo.toLowerCase()) && !namedIn(said, repo)) {
      return { problem: `The person has not named the repository ${repo} in this conversation and no run has worked on it, so it was not fetched. Ask them whether you should read it.` };
    }
    try {
      return await at(await runs.reading(repo));
    } catch (error) {
      return { problem: error instanceof Error ? error.message : String(error) };
    }
  };
  const open = (raw: unknown): Promise<{ tools: RepoTools } | { problem: string }> => {
    const project = oneLine(raw);
    const kept = opened.get(project) ?? find(project);
    opened.set(project, kept);
    return kept;
  };
  const line = (value: unknown): number | undefined => {
    const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
    return Number.isInteger(n) && n >= 1 ? n : undefined;
  };
  /** What a request points at, as the conversation's log says it: the file or the words first, then the project. */
  const where = (args: Record<string, unknown>, more: unknown, join: string): string => {
    const project = oneLine(args["project"]) || "the sample";
    const what = oneLine(more);
    return (what === "" ? project : `${what} ${join} ${project}`).slice(0, 200);
  };
  const dirOf = (args: Record<string, unknown>): { dir?: string } => (oneLine(args["dir"]) === "" ? {} : { dir: oneLine(args["dir"]) });

  return [
    {
      name: "project_files",
      usage: `{"tool": "project_files", "project": "owner/name", "dir": "src"} lists a project's files. Leave dir out for all of them. ${which}`,
      target: (args) => where(args, args["dir"], "in"),
      run: async (args): Promise<ToolAnswer> => {
        const project = await open(args["project"]);
        return "problem" in project ? { ok: false, output: project.problem } : project.tools.run({ tool: "list_files", ...dirOf(args) });
      },
    },
    {
      name: "project_read",
      usage: `{"tool": "project_read", "project": "owner/name", "path": "src/app.js", "startLine": 1} returns a file of a project with line numbers. Leave startLine out to start from the top; at most 400 lines come back at a time.`,
      target: (args) => where(args, args["path"], "in"),
      run: async (args): Promise<ToolAnswer> => {
        const project = await open(args["project"]);
        if ("problem" in project) return { ok: false, output: project.problem };
        const file = text(args["path"]).trim();
        if (file === "") return { ok: false, output: `Say which file with "path". Use project_files to see what there is.` };
        const startLine = line(args["startLine"]);
        const endLine = line(args["endLine"]);
        return project.tools.run({ tool: "read_file", path: file, ...(startLine === undefined ? {} : { startLine }), ...(endLine === undefined ? {} : { endLine }) });
      },
    },
    {
      name: "project_search",
      usage: `{"tool": "project_search", "project": "owner/name", "query": "exact text", "dir": "src"} finds the lines of a project that contain the text. It is not a pattern; dir is optional.`,
      target: (args) => where(args, args["query"], "in"),
      run: async (args): Promise<ToolAnswer> => {
        const project = await open(args["project"]);
        if ("problem" in project) return { ok: false, output: project.problem };
        const query = text(args["query"]).slice(0, 200);
        if (query.trim().length < 2) return { ok: false, output: `Say what to look for with "query": at least two characters.` };
        return project.tools.run({ tool: "search", query, ...dirOf(args) });
      },
    },
  ];
}

export class ChatManager {
  private readonly live = new Map<string, Live>();
  /** Proposals being started right now, so that two presses of the key start one run. */
  private readonly starting = new Set<string>();

  constructor(private readonly options: ChatManagerOptions) {}

  private now(): Date {
    return (this.options.now ?? (() => new Date()))();
  }

  private dir(id: string): string {
    if (!/^[a-z0-9-]+$/.test(id)) throw new RunError(404, "no such conversation");
    return path.join(this.options.dataDir, "chats", id);
  }

  private async open(id: string): Promise<Live> {
    const held = this.live.get(id);
    if (held !== undefined) return held;
    const file = path.join(this.dir(id), "events.jsonl");
    if (!(await exists(file))) throw new RunError(404, "no such conversation");
    const live: Live = { events: readLog(await readFile(file, "utf8")), listeners: new Set(), asks: new Map(), written: Promise.resolve() };
    // Two readers may get here together; the first one kept is the one both use.
    const first = this.live.get(id) ?? live;
    this.live.set(id, first);
    return first;
  }

  private async record(id: string, live: Live, body: ChatEventBody): Promise<ChatEvent> {
    const event = { ...body, seq: (live.events.at(-1)?.seq ?? 0) + 1, at: this.now().toISOString() } as ChatEvent;
    live.events.push(event);
    this.tell(live, { type: "event", event });
    const file = path.join(this.dir(id), "events.jsonl");
    live.written = live.written.then(() => appendFile(file, `${JSON.stringify(event)}\n`, "utf8")).catch(() => undefined);
    await live.written;
    return event;
  }

  private tell(live: Live, signal: ChatSignal): void {
    for (const listener of live.listeners) {
      try {
        listener(signal);
      } catch {
        live.listeners.delete(listener);
      }
    }
  }

  private summarise(id: string, live: Live): ChatSummary {
    const first = live.events.find((e) => e.type === "chat.said");
    return {
      id,
      title: first?.type === "chat.said" ? first.text.replace(/\s+/g, " ").slice(0, 60) : "New conversation",
      startedAt: live.events[0]?.at ?? "",
      updatedAt: live.events.at(-1)?.at ?? "",
      messages: live.events.filter((e) => e.type === "chat.said" || e.type === "chat.answered").length,
      busy: live.abort !== undefined,
    };
  }

  async list(): Promise<ChatSummary[]> {
    const root = path.join(this.options.dataDir, "chats");
    if (!(await exists(root))) return [];
    const ids = (await readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory() && /^[a-z0-9-]+$/.test(e.name)).map((e) => e.name);
    const all = await Promise.all(ids.map((id) => this.open(id).then((live) => this.summarise(id, live), () => null)));
    return all.filter((s): s is ChatSummary => s !== null).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async create(): Promise<ChatSummary> {
    const at = this.now().toISOString();
    const id = `${at.slice(0, 19).replace(/[-:T]/g, "")}-${randomBytes(3).toString("hex")}`;
    await mkdir(this.dir(id), { recursive: true });
    const live: Live = { events: [], listeners: new Set(), asks: new Map(), written: Promise.resolve() };
    this.live.set(id, live);
    await this.record(id, live, { type: "chat.started" });
    return this.summarise(id, live);
  }

  async summary(id: string): Promise<ChatSummary> {
    return this.summarise(id, await this.open(id));
  }

  async events(id: string): Promise<ChatEvent[]> {
    return [...(await this.open(id)).events];
  }

  /** Listen to a conversation. The listener hears nothing about the past; read `events` first. */
  async subscribe(id: string, listener: (signal: ChatSignal) => void): Promise<() => void> {
    const live = await this.open(id);
    live.listeners.add(listener);
    return () => live.listeners.delete(listener);
  }

  /** Tokens every conversation has used since a moment, for the day's count. */
  async tokensSince(since: number): Promise<number> {
    let tokens = 0;
    for (const chat of await this.list()) {
      if (Date.parse(chat.updatedAt) < since) continue;
      for (const event of (await this.open(chat.id)).events) {
        if (event.type === "model.responded" && Date.parse(event.at) >= since) tokens += event.inputTokens + event.outputTokens;
      }
    }
    return tokens;
  }

  /** The person says something. The aide starts on its answer in the background; follow the stream to read it. */
  async say(id: string, said: unknown, via?: string): Promise<ChatSummary> {
    const live = await this.open(id);
    const message = typeof said === "string" ? said.trim() : "";
    if (message === "") throw new RunError(400, "Write something to send.");
    if (message.length > MESSAGE_CHARS) throw new RunError(400, `That is too long to send at once. Keep it under ${MESSAGE_CHARS} characters.`);
    if (live.abort !== undefined) throw new RunError(409, "The aide is still answering. Wait for it, or stop it.");
    if (this.options.provider === undefined) throw new RunError(400, "The aide needs a model. Add a model key under Settings.");
    let provider: ModelProvider;
    try {
      provider = this.options.provider();
    } catch (error) {
      throw new RunError(400, error instanceof Error ? error.message : String(error));
    }
    // A conversation spends from the same day as the runs do.
    await this.options.runs.mayTalk();
    const abort = new AbortController();
    live.abort = abort;
    await this.record(id, live, { type: "chat.said", text: message, ...(via === undefined ? {} : { via }) });
    void this.answer(id, live, inSession(provider, `chat:${id}`), abort).finally(() => {
      delete live.abort;
      this.tell(live, { type: "idle" });
    });
    return this.summarise(id, live);
  }

  private async answer(id: string, live: Live, provider: ModelProvider, abort: AbortController): Promise<void> {
    const { wiki, skills, runs } = this.options;
    const model = this.options.model();
    // What was said, and with it what happened between the lines: a run put up, and a run started.
    const said = (e: ChatEvent): (ChatMessage & { seq: number })[] => {
      switch (e.type) {
        case "chat.said":
          return [{ seq: e.seq, from: "you", text: e.text }];
        case "chat.answered":
          return [{ seq: e.seq, from: "aide", text: e.text }];
        case "proposal.made":
          return [{ seq: e.seq, from: "aide", text: `(I put up a run for the person to start: "${e.title}", on ${whereOf(e)}.)` }];
        case "proposal.started":
          return [{ seq: e.seq, from: "you", text: `(I started that run${e.changed === true ? ", after changing it" : ""}. Its id is ${e.run}.)` }];
        case "tidy.proposed":
          return [{ seq: e.seq, from: "aide", text: `(I put up ${e.remove.length === 1 ? "a skill" : `${e.remove.length} skills`} for the person to take off my shelf: ${e.remove.map((one) => one.name).join(", ")}.)` }];
        case "tidy.applied":
          return [{ seq: e.seq, from: "you", text: e.removed.length === 0 ? "(I kept all of those skills.)" : `(I took these skills away: ${e.removed.join(", ")}.${e.kept.length === 0 ? "" : ` I kept: ${e.kept.join(", ")}.`})` }];
        default:
          return [];
      }
    };
    // The start of a long conversation is not shown word for word: it is kept as a summary, and what came after
    // the summary is shown as it was said.
    const summed = live.events.findLast((e): e is Extract<ChatEvent, { type: "chat.summed" }> => e.type === "chat.summed");
    let earlier = summed?.text;
    let history: (ChatMessage & { seq: number })[] = live.events.flatMap(said).filter((message) => summed === undefined || message.seq > summed.upTo);
    const projects: Projects = { samples: runs.samples, ...(await runs.workedOn().catch(() => ({ folders: [], repos: [] }))) };
    const used = (inputTokens: number, outputTokens: number, answered: string = model): Promise<ChatEvent> => this.record(id, live, { type: "model.responded", model: answered, inputTokens, outputTokens });
    // What the person wrote themselves. An address or a repository they named may be read; one the aide only read about may not.
    const theirs = live.events.flatMap((e) => (e.type === "chat.said" ? [e.text] : []));
    try {
      // When what is left to show has outgrown what fits, its oldest part is folded into the summary first. If
      // that cannot be done just now, the turn goes on with as much as fits, and it is tried again next time.
      const fold = foldUpTo(history);
      if (fold > 0) {
        try {
          const made = await sumUpEarlier({ provider, model, earlier: history.slice(0, fold), ...(earlier === undefined ? {} : { before: earlier }), signal: abort.signal });
          await used(made.inputTokens, made.outputTokens);
          if (made.text !== "") {
            await this.record(id, live, { type: "chat.summed", upTo: (history[fold - 1] as { seq: number }).seq, text: made.text });
            earlier = made.text;
            history = history.slice(fold);
          }
        } catch (error) {
          if (abort.signal.aborted) throw error;
        }
      }
      const outside = this.options.outside?.forAide({ said: theirs, ask: (question, signal) => this.ask(id, live, question, signal) }) ?? { tools: [], guidance: [] };
      const result = await chatTurn({
        provider,
        model,
        history,
        ...(earlier === undefined ? {} : { earlier }),
        tools: [
          ...wikiTools(wiki),
          ...skillTools(skills),
          ...this.memoryTools(id, live),
          ...runTools(runs, projects, (made) => this.propose(id, live, made)),
          ...projectTools(runs, projects, theirs),
          ...outside.tools,
        ],
        guidance: [RUN_GUIDANCE, PROJECT_GUIDANCE, MEMORY_GUIDANCE, ...outside.guidance],
        context: [
          { title: "How the wiki is kept", body: await wiki.schema(), untrusted: true },
          { title: "The wiki's index", body: await wiki.index(), untrusted: true },
          { title: "Skills on your shelf", body: await skills.index(), untrusted: true },
        ],
        signal: abort.signal,
        onText: (chunk) => this.tell(live, { type: "text", chunk }),
        onRestart: () => this.tell(live, { type: "text", chunk: "", restart: true }),
        onThinking: (chars) => this.tell(live, { type: "text", chunk: "", thinking: chars }),
        onTool: (use) => void this.record(id, live, { type: "chat.tool", tool: use.tool, target: use.target, ok: use.ok, ...(use.wrote === undefined ? {} : { wrote: use.wrote }) }),
        onCall: (usage) => void used(usage.inputTokens, usage.outputTokens, usage.model),
      });
      await this.record(id, live, { type: "chat.answered", text: result.text === "" ? "(The model sent an empty reply.)" : result.text });

      // Work that took several steps is looked at once more: was there a way of doing it worth keeping?
      const wroteOne = result.uses.some((use) => use.wrote?.kind === "skill");
      let grew = wroteOne;
      if (result.uses.length >= SKILL_AFTER_USES && !wroteOne && !abort.signal.aborted) {
        // The look back is a nicety. If it cannot be made just then, the answer the person already has stands.
        const look = await reflectOnTurn({ provider, model, history: [...history, { from: "aide", text: result.text }], uses: result.uses, shelf: await skills.index(), signal: abort.signal }).catch(() => undefined);
        if (look !== undefined) await used(look.inputTokens, look.outputTokens);
        if (look?.draft !== undefined) {
          const skill = await skills.write(look.draft, "agent").catch(() => undefined);
          if (skill !== undefined) {
            await this.record(id, live, { type: "skill.written", name: skill.name, description: skill.description });
            grew = true;
          }
        }
      }

      // A shelf that has just grown, and has grown long, is looked over once in a conversation for skills that
      // could go. What is found is put in front of the person. Nothing is removed here.
      if (grew && !abort.signal.aborted && !live.events.some((e) => e.type === "tidy.proposed")) {
        const shelf = (await skills.list()).filter((skill) => skill.by === "agent");
        if (shelf.length >= TIDY_AFTER_SKILLS) {
          const over = await lookOverShelf({ provider, model, shelf, now: this.now(), signal: abort.signal }).catch(() => undefined);
          if (over !== undefined) {
            await used(over.inputTokens, over.outputTokens);
            await this.putUpTidy(id, live, over.remove);
          }
        }
      }
    } catch (error) {
      const reason = abort.signal.aborted ? "stopped by you" : error instanceof Error ? error.message : String(error);
      await this.record(id, live, { type: "chat.failed", reason }).catch(() => undefined);
    }
  }

  /**
   * What the aide can do with what it remembers: look into earlier conversations, and put skills up for the
   * person to take off its shelf. It reads; it removes nothing.
   */
  private memoryTools(current: string, live: Live): ChatTool[] {
    interface Line {
      from: "Person" | "Aide";
      text: string;
    }
    const spoken = (events: readonly ChatEvent[]): Line[] => events.flatMap((e): Line[] => (e.type === "chat.said" ? [{ from: "Person", text: e.text }] : e.type === "chat.answered" ? [{ from: "Aide", text: e.text }] : []));
    return [
      {
        name: "chats_search",
        usage: `{"tool": "chats_search", "query": "words to look for"} finds where something was said in earlier conversations with the person, and gives the lines around it with each conversation's id.`,
        target: (args) => text(args["query"]).slice(0, 120),
        run: async (args) => {
          const terms = termsOf(text(args["query"]));
          if (terms.length === 0) return { ok: false, output: "Give a few words to look for, each of three letters or more." };
          const need = terms.length <= 2 ? terms.length : Math.ceil(terms.length * 0.6);
          const hits: { chat: ChatSummary; index: number; from: string; text: string; score: number; at: number }[] = [];
          for (const chat of await this.list()) {
            if (chat.id === current) continue;
            const lines = spoken((await this.open(chat.id)).events);
            for (const [index, line] of lines.entries()) {
              const low = line.text.toLowerCase();
              const found = terms.filter((term) => low.includes(term));
              if (found.length >= need) hits.push({ chat, index, from: line.from, text: line.text, score: found.length, at: low.indexOf(found[0] ?? "") });
            }
          }
          if (hits.length === 0) return { ok: true, output: "Nothing in earlier conversations has those words." };
          hits.sort((a, b) => b.score - a.score || b.chat.updatedAt.localeCompare(a.chat.updatedAt) || b.index - a.index);
          const taken = new Map<string, number>();
          const shown = hits.filter((hit) => {
            const count = taken.get(hit.chat.id) ?? 0;
            taken.set(hit.chat.id, count + 1);
            return count < 2;
          });
          return {
            ok: true,
            output: shown
              .slice(0, 6)
              .map((hit) => {
                const from = Math.max(0, hit.at - 160);
                const piece = `${from > 0 ? "…" : ""}${hit.text.slice(from, hit.at + 240).replace(/\s+/g, " ").trim()}${hit.at + 240 < hit.text.length ? "…" : ""}`;
                return `### "${hit.chat.title}" (${hit.chat.updatedAt.slice(0, 10)}, conversation ${hit.chat.id}, message ${hit.index + 1})\n${hit.from}: ${piece}`;
              })
              .join("\n\n"),
          };
        },
      },
      {
        name: "chat_read",
        usage: `{"tool": "chat_read", "chat": "the id chats_search gave", "from": 1} returns an earlier conversation as it was said, from that message on.`,
        target: (args) => text(args["chat"]).slice(0, 60),
        run: async (args) => {
          const id = text(args["chat"]).trim();
          const found = (await this.list()).find((chat) => chat.id === id);
          if (found === undefined) return { ok: false, output: `There is no conversation with the id "${id.slice(0, 60)}". chats_search gives the ids.` };
          const lines = spoken((await this.open(id)).events);
          const from = Math.min(Math.max(1, Math.floor(Number(args["from"]) || 1)), Math.max(1, lines.length));
          const out: string[] = [`# "${found.title}" (${found.updatedAt.slice(0, 10)}), ${lines.length} messages`];
          let chars = 0;
          let at = from - 1;
          for (; at < lines.length; at++) {
            const line = `${at + 1}. ${lines[at]?.from}: ${lines[at]?.text}`;
            if (chars > 0 && chars + line.length > 6000) break;
            out.push(line.slice(0, 6000));
            chars += line.length;
          }
          if (at < lines.length) out.push(`(There is more. Ask again with "from": ${at + 1}.)`);
          return { ok: true, output: out.join("\n\n") };
        },
      },
      {
        name: "skills_tidy",
        usage: `{"tool": "skills_tidy", "remove": [{"name": "skill-name", "why": "one plain sentence"}]} puts skills you wrote up for the person to take off your shelf: one that says what another says, or one that is never opened. You cannot remove a skill yourself, and one the person wrote cannot be put up.`,
        target: (args) => (Array.isArray(args["remove"]) ? args["remove"].map((one) => text((one as { name?: unknown } | null)?.name)).join(", ") : "").slice(0, 200),
        run: async (args) => {
          const asked = (Array.isArray(args["remove"]) ? args["remove"] : []).flatMap((one) => {
            const name = text((one as { name?: unknown } | null)?.name).trim();
            const why = text((one as { why?: unknown } | null)?.why).replace(/\s+/g, " ").trim().slice(0, 200);
            return name === "" ? [] : [{ name, why }];
          });
          if (asked.length === 0) return { ok: false, output: "Name the skills that could go, each with why." };
          if (asked.some((one) => one.why === "")) return { ok: false, output: "Say why for each skill, in a sentence. The person reads it before they decide." };
          const { put, left } = await this.putUpTidy(current, live, asked);
          if (put.length === 0) return { ok: false, output: `Nothing was put up. ${left.join(" ")}` };
          return { ok: true, output: `Put up for the person to look at: ${put.join(", ")}. They decide, and nothing is removed until they do.${left.length === 0 ? "" : ` ${left.join(" ")}`}` };
        },
      },
    ];
  }

  /**
   * Put skills up for the person to take away. Only skills that are there and that an agent wrote can be put
   * up: what the person wrote is theirs. Says which were put up, and why each of the others was not.
   */
  private async putUpTidy(id: string, live: Live, asked: readonly { name: string; why: string }[]): Promise<{ put: string[]; left: string[] }> {
    const shelf = new Map((await this.options.skills.list()).map((skill) => [skill.name, skill]));
    const remove: { name: string; why: string; opened: number }[] = [];
    const left: string[] = [];
    for (const one of asked.slice(0, TIDY_MOST)) {
      const skill = shelf.get(one.name);
      if (skill === undefined) left.push(`There is no skill called "${one.name.slice(0, 60)}".`);
      else if (skill.by !== "agent") left.push(`${skill.name} was written by the person, and is theirs to remove.`);
      else if (!remove.some((kept) => kept.name === skill.name)) remove.push({ name: skill.name, why: one.why, opened: skill.opened });
    }
    if (asked.length > TIDY_MOST) left.push(`Only the first ${TIDY_MOST} were looked at.`);
    if (remove.length > 0) await this.record(id, live, { type: "tidy.proposed", id: `t${tidiesIn(live.events).length + 1}`, remove });
    return { put: remove.map((one) => one.name), left };
  }

  /**
   * The person's answer to skills put up for removal: the ones they chose are taken away, and the rest stay.
   * Removing a skill is theirs alone to do, and this is where they do it from a conversation.
   */
  async tidy(id: string, tidyId: string, chosen: unknown): Promise<{ removed: string[]; kept: string[] }> {
    const live = await this.open(id);
    const found = tidiesIn(live.events).find((one) => one.id === tidyId);
    if (found === undefined) throw new RunError(404, "There is no such list in this conversation.");
    if (found.state === "answered") throw new RunError(409, "You have answered this already.");
    if (found.state === "replaced") throw new RunError(409, "The aide put up another list after this one. Answer that one.");
    if (!Array.isArray(chosen) || chosen.some((name) => typeof name !== "string")) throw new RunError(400, "Say which of the skills to take away.");
    const removed: string[] = [];
    for (const { name } of found.remove) {
      if (!chosen.includes(name)) continue;
      // Looked at again at the moment of removing: a skill the person has since made their own stays.
      const skill = await this.options.skills.read(name);
      if (skill !== undefined && skill.by === "agent" && (await this.options.skills.remove(name))) removed.push(name);
    }
    const kept = found.remove.map((one) => one.name).filter((name) => !removed.includes(name));
    await this.record(id, live, { type: "tidy.applied", tidy: tidyId, removed, kept });
    return { removed, kept };
  }

  /**
   * Put a tool the aide wants to use to the person, and wait for their press. Both the question and the answer are
   * in the conversation's log. Stopping the aide is an answer too: the tool is not run.
   */
  private ask(id: string, live: Live, question: Parameters<AskPerson>[0], signal?: AbortSignal): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const ask = randomBytes(4).toString("hex");
      const settle = (allowed: boolean, by: "you" | "nobody", via?: string): void => {
        if (!live.asks.delete(ask)) return;
        signal?.removeEventListener("abort", gone);
        void this.record(id, live, { type: "tool.answered", ask, allowed, by, ...(via === undefined ? {} : { via }) }).then(() => resolve(allowed));
      };
      const gone = (): void => settle(false, "nobody");
      live.asks.set(ask, (allowed, via) => settle(allowed, "you", via));
      void this.record(id, live, { type: "tool.asked", ask, server: question.server, tool: question.tool, arguments: question.arguments }).then(() => {
        if (signal?.aborted === true) gone();
        else signal?.addEventListener("abort", gone, { once: true });
      });
    });
  }

  /** Say yes or no to a tool the aide is waiting to use. This is the person's to say, from their own page. */
  async answerAsk(id: string, ask: string, allowed: unknown, via?: string): Promise<void> {
    const live = await this.open(id);
    if (typeof allowed !== "boolean") throw new RunError(400, "Say whether the tool may be used.");
    const settle = live.asks.get(ask);
    if (settle === undefined) throw new RunError(409, "Nothing is waiting for that answer any more.");
    settle(allowed, via);
  }

  /** Put a run up in a conversation. It takes the place of the one put up before, unless that was started. */
  private async propose(id: string, live: Live, made: Omit<Proposal, "id">): Promise<{ proposal: Proposal; replaced: boolean }> {
    const before = proposalsIn(live.events);
    const proposal: Proposal = { id: `p${before.length + 1}`, ...made };
    await this.record(id, live, { type: "proposal.made", ...proposal });
    return { proposal, replaced: before.some((earlier) => earlier.state === "open") };
  }

  /** One run that was put up in a conversation, as it stands. */
  async proposal(id: string, proposalId: string): Promise<ProposalView> {
    const found = proposalsIn((await this.open(id)).events).find((p) => p.id === proposalId);
    if (found === undefined) throw new RunError(404, "There is no such proposed run in this conversation.");
    return found;
  }

  /**
   * Start a run that was put up. This is the person's to ask, from their own page: the aide has no tool that
   * reaches it. The run is started the way the start form starts one, so the day's limits and everything else
   * that can refuse a run can refuse this one.
   */
  async start(id: string, proposalId: string, via?: string): Promise<RunSummary> {
    const live = await this.open(id);
    const found = await this.proposal(id, proposalId);
    if (found.state === "started") throw new RunError(409, "This run has already been started.");
    if (found.state === "replaced") throw new RunError(409, "The aide has put up another run since this one. Start that one, or ask for this one again.");
    const key = `${id}/${proposalId}`;
    if (this.starting.has(key)) throw new RunError(409, "This run is being started.");
    this.starting.add(key);
    try {
      const { state: _state, run: _run, ...proposal } = found;
      const run = await this.options.runs.start(requestOf(proposal));
      await this.record(id, live, { type: "proposal.started", proposal: proposalId, run: run.id, title: run.title, ...(via === undefined ? {} : { via }) });
      return run;
    } finally {
      this.starting.delete(key);
    }
  }

  /**
   * Note that the person started a proposed run themselves, from the start form, where they could change it
   * first. Nothing is noted for a proposal that is no longer open: the run is theirs either way.
   */
  async started(id: string, proposalId: string, run: RunSummary): Promise<void> {
    const live = await this.open(id).catch(() => undefined);
    if (live === undefined) return;
    if (proposalsIn(live.events).find((p) => p.id === proposalId)?.state !== "open") return;
    await this.record(id, live, { type: "proposal.started", proposal: proposalId, run: run.id, title: run.title, changed: true });
  }

  /** Stop the aide in the middle of an answer. */
  async stop(id: string): Promise<void> {
    const live = await this.open(id);
    if (live.abort === undefined) throw new RunError(409, "The aide is not answering anything.");
    live.abort.abort();
  }
}
