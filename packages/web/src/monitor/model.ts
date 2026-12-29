/**
 * What the phone monitor shows, worked out from a run's log.
 *
 * The monitor is a second reading of the same events the run page reads. Nothing
 * here is stored: give it the events so far and it says who is working, who is
 * waiting, who needs a person, and what each of them last did.
 *
 * The screen is drawn like a segment display, so the room has a fixed set of
 * seats. A role this run has no use for keeps its seat, unlit.
 */
import type { RunEvent } from "@ensemble/core";
import { ONE_TASK, PROJECT_TESTS, testsPassed } from "../model/document.js";

export type AgentState = "work" | "wait" | "gate" | "done" | "paused";
export type StageLight = "ghost" | "lit" | "alarm";
/** How a line of an agent's log is coloured in Overclock: plain, alert, the operator's own, or dim. */
export type LogTone = "g" | "a" | "c" | "d";

export interface LogLine {
  t: string;
  tone: LogTone;
}

export interface Seat {
  /** The agent's name in the log, such as developer-1. Commands are sent to this name. */
  id: string;
  /** Row of the sprite sheets. */
  row: number;
  name: string;
  /** The short name under the robot. */
  tag: string;
  /** Column and row in the room. */
  col: number;
  top: boolean;
  /** PLAN, DESIGN, BUILD or TEST, as an index. */
  stage: number;
  /** False for a seat nobody sits in this run. */
  present: boolean;
  state: AgentState;
  /** The model it has been moved to, when a person has boosted it. */
  boosted: string | undefined;
  /** Whether a model is writing a reply for it at this moment. */
  calling: boolean;
  task: string;
  now: number;
  tot: number;
  next: string;
  /** Tokens in the prompt of its last call: how full its context was. */
  context: number;
  log: LogLine[];
}

export type MonitorStatus = "idle" | "running" | "awaiting_approval" | "succeeded" | "failed" | "escalated" | "rejected" | "interrupted";

export interface MonitorView {
  title: string;
  status: MonitorStatus;
  /** Why the run ended, when it gave a reason. */
  reason: string | undefined;
  seats: Seat[];
  /** PLAN, DESIGN, BUILD, TEST. */
  stages: StageLight[];
  count: Record<AgentState, number>;
  /** How much of what the run may spend is spent, 0 to 100. */
  budgetPercent: number;
  /** The seat whose plan is waiting on a person, if it is. */
  gate: string | undefined;
  /** The tools agents are waiting to use until a person says they may: whose seat, and which tool. */
  asks: { seat: string; ask: string; tool: string; server: string }[];
  /** Tokens written per second of model time over the run so far, for judging the rate right now. 0 until a reply is in. */
  usualRate: number;
}

/** The widest line the log panel holds. */
export const LOG_CHARS = 33;
const LOG_KEPT = 14;

interface SeatPlan {
  id: string;
  row: number;
  name: string;
  tag: string;
  stage: number;
  /** The last stage of the run this role has any part in. Once it is over, the agent is done. */
  until: string;
  waiting: string;
  done: string;
}

// Top row: the ones who decide what is built. Bottom row: the ones who build it, check it and ship it.
const SEATS: readonly SeatPlan[] = [
  { id: "product-owner", row: 0, name: "PRODUCT OWNER", tag: "PO", stage: 0, until: "requirements", waiting: "Waiting for the request.", done: "Wrote the requirements." },
  { id: "architect", row: 1, name: "ARCHITECT", tag: "ARCH", stage: 0, until: "architecture", waiting: "Waiting for the requirements.", done: "Wrote the architecture." },
  { id: "designer", row: 2, name: "DESIGNER", tag: "DESIGN", stage: 1, until: "design", waiting: "Waiting for the architecture.", done: "Wrote the design." },
  { id: "tech-lead", row: 6, name: "TECH LEAD", tag: "LEAD", stage: 0, until: "verification", waiting: "Waiting to plan the work.", done: "Planned the work." },
  { id: "reviewer", row: 7, name: "REVIEWER", tag: "REVIEW", stage: 2, until: "verification", waiting: "Waiting for the first change.", done: "Reviewed every change." },
  { id: "developer-1", row: 3, name: "DEV A", tag: "DEV A", stage: 2, until: "verification", waiting: "Waiting for a task from the plan.", done: "Finished its tasks." },
  { id: "developer-2", row: 4, name: "DEV B", tag: "DEV B", stage: 2, until: "verification", waiting: "Waiting for a task from the plan.", done: "Finished its tasks." },
  { id: "qa", row: 5, name: "QA", tag: "QA", stage: 3, until: "verification", waiting: "Waiting for the build to finish.", done: "Wrote and ran the tests." },
  { id: "security", row: 8, name: "SECURITY", tag: "SEC", stage: 3, until: "security", waiting: "Waiting for the tests to pass.", done: "Checked the change." },
  { id: "release", row: 9, name: "RELEASE", tag: "REL", stage: 3, until: "release", waiting: "Waiting to write the release note.", done: "Wrote the release note." },
];
export const SEAT_IDS: readonly string[] = SEATS.map((seat) => seat.id);
const PER_ROW = 5;

const STAGE_OF: Record<string, number> = {
  one_agent: 2, requirements: 0, architecture: 0, planning: 0, design: 1, implementation: 2, verification: 3, security: 3, release: 3,
};

const KIND: Record<string, { short: string; doing: string }> = {
  prd: { short: "prd", doing: "Writing the requirements." },
  architecture: { short: "arch", doing: "Working out how it will be built." },
  design_spec: { short: "design", doing: "Designing the screens." },
  task_plan: { short: "plan", doing: "Splitting the work into tasks." },
  change_set: { short: "change", doing: "Writing a change." },
  review: { short: "review", doing: "Reviewing a change." },
  test_suite: { short: "tests", doing: "Writing tests from the requirements." },
  test_update: { short: "update", doing: "Bringing tests you had up to date." },
  defect_report: { short: "verdict", doing: "Judging why the tests failed." },
  security_review: { short: "security", doing: "Checking the change for security problems." },
  release_note: { short: "release", doing: "Writing the release note." },
};

const TOOL: Record<string, string> = { read_file: "read", search: "grep", list_dir: "ls", list_files: "ls", outline: "map", find_symbol: "def?", find_code: "code?", find_tests: "shown", wiki_search: "wiki?", wiki_read: "wiki", web_search: "web?", web_read: "web", mcp: "tool", run: "ran" };

/** The seat an agent sits in. Developers beyond the second share the two developer seats in turn. */
export function seatOf(agent: string): string {
  const n = /^developer-(\d+)$/.exec(agent)?.[1];
  return n === undefined ? agent : `developer-${((Number(n) - 1) % 2) + 1}`;
}

/** The row of the sprite sheets a seat's robot is drawn on. */
export const seatRow = (agent: string): number => SEATS.find((seat) => seat.id === seatOf(agent))?.row ?? 0;

const k = (tokens: number): string => (tokens >= 10_000 ? `${Math.round(tokens / 1000)}k` : tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : String(tokens));

/** One line of the log panel: cut to the panel's width, and coloured by how it starts. */
export function logLine(text: string): LogLine {
  const t = text.length > LOG_CHARS ? `${text.slice(0, LOG_CHARS - 2)}..` : text;
  const starts = (...heads: string[]): boolean => heads.some((head) => text.startsWith(head));
  const tone: LogTone = starts("> you", "[sigstop]", "[sigcont]", "[gate]") ? "c" : starts("[hold]", "[fail]", "[boost]", "[again]") ? "a" : starts(">", "--", "  ") ? "d" : "g";
  return { t, tone };
}

/** Text too long for one line of the panel, over as many lines as it needs up to `most`. */
export function wrapLog(head: string, text: string, most = 3): string[] {
  const lines: string[] = [];
  let line = head;
  for (const word of text.split(" ")) {
    if (line.length + word.length + 1 > LOG_CHARS && line.trim() !== "") {
      lines.push(line);
      line = `  ${word}`;
    } else line = line === head || line === "  " ? `${line}${word}` : `${line} ${word}`;
  }
  lines.push(line);
  if (lines.length <= most) return lines;
  const kept = lines.slice(0, most);
  kept[most - 1] = `${(kept[most - 1] ?? "").slice(0, LOG_CHARS - 2)}..`;
  return kept;
}

interface Track {
  asked: boolean;
  inTurn: boolean;
  calling: boolean;
  kind: string | undefined;
  subject: string | undefined;
  attempt: number;
  accepted: number;
  context: number;
  paused: boolean;
  boosted: string | undefined;
  /** A note has been sent and no prompt has carried it yet. */
  noteWaiting: boolean;
  /** The tool this agent is waiting to use until a person says it may. */
  wants: { ask: string; tool: string; server: string } | undefined;
  assigned: Set<string>;
  landed: Set<string>;
  log: LogLine[];
}

const fresh = (): Track => ({
  asked: false, inTurn: false, calling: false, kind: undefined, subject: undefined, attempt: 0, accepted: 0, context: 0,
  paused: false, boosted: undefined, noteWaiting: false, wants: undefined, assigned: new Set(), landed: new Set(), log: [],
});

export function buildMonitor(events: readonly RunEvent[], options: { interrupted?: boolean } = {}): MonitorView {
  const tracks = new Map<string, Track>(SEATS.map((seat) => [seat.id, fresh()]));
  const at = (agent: string): Track => tracks.get(seatOf(agent)) ?? fresh();
  const say = (agent: string, ...lines: string[]): void => {
    const track = at(agent);
    for (const line of lines) track.log.push(logLine(line));
    if (track.log.length > LOG_KEPT) track.log.splice(0, track.log.length - LOG_KEPT);
  };

  const stages = new Map<string, "running" | "done" | "skipped">();
  const titles = new Map<string, string>();
  const owner = new Map<string, string>();
  const reviewed = new Set<string>();
  const started = new Map<string, number>();
  let title = "";
  let status: MonitorStatus = events.length === 0 ? "idle" : "running";
  let reason: string | undefined;
  let gateOpen = false;
  /** The plan has been asked about and not answered, whether or not the run is going. */
  let planWaits = false;
  let tokens = 0;
  let calls = 0;
  let written = 0;
  let modelSeconds = 0;
  let limits: { maxModelCalls: number; maxTokens: number } | undefined;
  let criteria = 0;
  /** Whether the job was sized as small, for one developer and a reviewer. */
  let small = false;
  /** Whether one agent has the job to itself, or has done it: nobody but it and the reviewer is on it then. */
  let one = false;
  /** What QA has handed in: tests of its own, and tests the project had, brought up to date. */
  let suite = false;
  let updated = false;

  for (const event of events) {
    switch (event.type) {
      case "run.started":
        title = event.request.title;
        limits = event.limits;
        if (event.first === true) {
          one = true;
          titles.set(ONE_TASK, title);
        }
        break;
      case "handed.over": {
        // The team starts from nothing: neither of the two has done anything of its work yet.
        one = false;
        titles.delete(ONE_TASK);
        reviewed.delete(ONE_TASK);
        for (const seat of ["developer-1", "reviewer"]) {
          const track = at(seat);
          Object.assign(track, { asked: false, inTurn: false, calling: false, kind: undefined, subject: undefined, accepted: 0 });
          track.assigned.clear();
          track.landed.clear();
        }
        say("developer-1", `[task] the job goes to the team`);
        break;
      }
      case "stage.started":
        stages.set(event.stage, "running");
        break;
      case "stage.completed":
        stages.set(event.stage, "done");
        break;
      case "stage.skipped":
        stages.set(event.stage, "skipped");
        break;
      case "agent.called": {
        const track = at(event.agent);
        track.asked = true;
        track.inTurn = true;
        track.calling = true;
        track.kind = event.kind;
        track.subject = event.subject;
        track.attempt = event.attempt;
        started.set(event.agent, Date.parse(event.at));
        say(event.agent, `$ write ${KIND[event.kind]?.short ?? event.kind}${event.subject === undefined || event.subject === ONE_TASK ? "" : ` ${event.subject}`} #${event.attempt}`);
        if (track.noteWaiting) {
          track.noteWaiting = false;
          say(event.agent, "[ack] your note is in its prompt");
        }
        break;
      }
      case "model.responded": {
        const track = at(event.agent);
        track.calling = false;
        track.context = event.inputTokens;
        tokens += event.inputTokens + event.outputTokens;
        calls += 1;
        const since = started.get(event.agent);
        if (since !== undefined) {
          written += event.outputTokens;
          modelSeconds += Math.max(0, (Date.parse(event.at) - since) / 1000);
          started.delete(event.agent);
        }
        say(event.agent, `[ok] ${k(event.inputTokens)} in / ${k(event.outputTokens)} out`);
        break;
      }
      case "tool.used":
        say(event.agent, `${event.ok ? ">" : "[fail]"} ${TOOL[event.tool] ?? event.tool} ${event.target}`);
        break;
      case "tool.asked":
        at(event.agent).wants = { ask: event.ask, tool: event.tool, server: event.server };
        say(event.agent, `[hold] wants ${event.server}.${event.tool}`);
        break;
      case "tool.answered":
        for (const [seat, track] of tracks) {
          if (track.wants?.ask !== event.ask) continue;
          // Kept short: the log panel holds thirty-three characters a line.
          say(seat, event.allowed ? `[gate] ${track.wants.tool} allowed` : event.by === "you" ? `[gate] ${track.wants.tool} refused` : `[gate] ${track.wants.tool}: nobody to ask`);
          track.wants = undefined;
        }
        break;
      case "artifact.rejected":
        say(event.agent, `[fail] ${event.errors[0] ?? "sent back by the harness"}`);
        break;
      case "artifact.accepted": {
        const track = at(event.agent);
        track.inTurn = false;
        track.calling = false;
        track.accepted += 1;
        say(event.agent, `[ok] ${KIND[event.kind]?.short ?? event.kind} accepted`);
        const artifact = event.artifact as { tasks?: { id?: unknown; title?: unknown }[]; acceptanceCriteria?: unknown[] } | null;
        if (event.kind === "task_plan") {
          for (const task of artifact?.tasks ?? []) {
            if (typeof task.id === "string" && typeof task.title === "string") titles.set(task.id, task.title);
          }
        }
        if (event.kind === "prd" && Array.isArray(artifact?.acceptanceCriteria)) criteria = artifact.acceptanceCriteria.length;
        if (event.kind === "test_suite") suite = true;
        if (event.kind === "test_update") updated = true;
        break;
      }
      case "team.sized":
        small = event.size === "small";
        break;
      case "plan.made":
        // A small job's plan, which no role wrote: its one task still has a name to show.
        for (const task of event.plan.tasks) titles.set(task.id, task.title);
        break;
      case "task.assigned":
        owner.set(event.taskId, event.agent);
        at(event.agent).assigned.add(event.taskId);
        say(event.agent, `[task] ${event.taskId === ONE_TASK ? "the job" : event.taskId} is yours`);
        break;
      case "task.completed":
        at(event.agent).landed.add(event.taskId);
        say(event.agent, `[ok] ${event.taskId === ONE_TASK ? "change" : event.taskId} landed`);
        break;
      case "rework.requested": {
        if (event.taskId === PROJECT_TESTS) {
          say("qa", `[fail] update back from ${event.source}`);
          break;
        }
        const dev = owner.get(event.taskId);
        // The task stays counted as landed: it is in the copy, and it is being put right there.
        if (dev !== undefined) say(dev, `[fail] ${event.taskId === ONE_TASK ? "change" : event.taskId} back from ${event.source}`);
        break;
      }
      case "draft.kept":
        say(event.agent, `[ok] back to draft ${event.draft}`);
        break;
      case "files.written":
        say(event.agent, `$ wrote ${event.paths.length} file${event.paths.length === 1 ? "" : "s"}`);
        break;
      case "gate.evaluated": {
        const where = { review: "reviewer", tests: "qa", security: "security", plan_approval: "tech-lead" }[event.gate];
        // The change to the project's own tests is no task, and the count beside the reviewer is of tasks.
        if (event.gate === "review" && event.passed && event.subject !== undefined && event.subject !== PROJECT_TESTS) reviewed.add(event.subject);
        if (event.gate !== "plan_approval") {
          say(where, `[gate] ${event.gate}${event.subject === undefined || event.subject === ONE_TASK ? "" : ` ${event.subject}`} ${event.passed ? "pass" : "fail"}`);
        }
        break;
      }
      case "update.tried":
        // Run where nothing else has been changed. A test that holds the change fails there.
        say("qa", `$ try ${event.file.slice(event.file.lastIndexOf("/") + 1)} on old code`, event.timedOut || event.exitCode === null ? "[fail] came to no answer" : event.exitCode === 0 ? "[fail] passes there as well" : "[ok] fails there, as it should");
        break;
      case "command.ran":
        say("qa", `$ ${event.command}`, `${event.exitCode === 0 && !event.timedOut ? "[ok]" : "[fail]"} exit ${event.timedOut ? "timeout" : (event.exitCode ?? "none")} in ${Math.round(event.durationMs / 1000)}s`);
        // The tests the project had, held to the way they were started before the work. Kept short, as every line here is.
        if (event.oldStart !== undefined) say("qa", event.startNeeded === true ? "[ok] needs the new way to start" : `${testsPassed(event.oldStart) ? "[ok]" : "[fail]"} and as started before`);
        if (event.lost === true) say("qa", "[fail] not all of yours count");
        break;
      case "approval.requested":
        gateOpen = true;
        planWaits = true;
        status = "awaiting_approval";
        say("tech-lead", "[hold] waiting on operator");
        break;
      case "approval.resolved":
        gateOpen = false;
        planWaits = false;
        status = "running";
        say("tech-lead", event.approved ? "[gate] opened by operator" : "[gate] bounced by operator");
        break;
      case "operator.paused":
        at(event.agent).paused = true;
        say(event.agent, "[sigstop] paused by operator");
        break;
      case "operator.resumed":
        at(event.agent).paused = false;
        say(event.agent, "[sigcont] resumed by operator");
        break;
      case "operator.boosted":
        at(event.agent).boosted = event.model;
        say(event.agent, `[boost] now on ${event.model}`);
        break;
      case "operator.unboosted":
        at(event.agent).boosted = undefined;
        say(event.agent, "[boost] back on its own model");
        break;
      case "operator.nudged":
        say(event.agent, "> you: status?", ...wrapLog("[ack] ", event.report));
        break;
      case "operator.message":
        at(event.agent).noteWaiting = true;
        say(event.agent, ...wrapLog("> you: ", event.text, 2));
        break;
      case "run.finished":
        status = event.status;
        reason = event.reason;
        gateOpen = false;
        // Whoever was waiting for an answer has gone.
        for (const track of tracks.values()) track.wants = undefined;
        break;
      case "run.resumed":
        // The run goes on from its log. Whoever was writing when it stopped lost that reply and is asked again.
        status = planWaits ? "awaiting_approval" : "running";
        gateOpen = planWaits;
        reason = undefined;
        limits = { maxModelCalls: event.limits.maxModelCalls, maxTokens: event.limits.maxTokens };
        for (const [seat, track] of tracks) {
          if (track.calling) track.log.push(logLine("[cut] reply lost when the run stopped"));
          track.calling = false;
          track.inTurn = false;
          track.wants = undefined;
          if (track.asked && event.note !== undefined) track.noteWaiting = true;
          if (seat === "tech-lead") track.log.push(logLine(event.by === "restart" ? "[resume] after a restart" : "[resume] continued by operator"));
        }
        break;
    }
  }
  if (options.interrupted === true && (status === "running" || status === "awaiting_approval")) {
    // The server stopped under the run. Nobody is waiting for anything any more.
    status = "interrupted";
    gateOpen = false;
    for (const track of tracks.values()) track.wants = undefined;
  }

  const over = status !== "running" && status !== "awaiting_approval";
  const designSkipped = stages.get("design") === "skipped";
  const count: Record<AgentState, number> = { work: 0, wait: 0, gate: 0, done: 0, paused: 0 };
  const lights: StageLight[] = ["ghost", "ghost", "ghost", "ghost"];
  for (const [stage, state] of stages) {
    const index = STAGE_OF[stage];
    if (state === "running" && index !== undefined && !over) lights[index] = "lit";
  }

  // The plan waits at the seat of whoever it came from: the tech lead, or on a small job the architect, whose design it is.
  const planner = small ? "architect" : "tech-lead";
  const seats = SEATS.map((plan, index): Seat => {
    const track = tracks.get(plan.id) ?? fresh();
    // A small job is one developer's and a reviewer's: the tech lead, the designer and QA are not on it. The
    // first and the last are called in after all when a test the project had fails and is not its developer's.
    // And while one agent has the job, nobody is on it but that agent and the reviewer.
    const offThisJob =
      (one && plan.id !== "developer-1" && plan.id !== "reviewer") || (small && !track.asked && (plan.id === "tech-lead" || plan.id === "designer" || plan.id === "qa"));
    const present = status !== "idle" && !(plan.id === "designer" && designSkipped) && !offThisJob;
    const finished = over || stages.get(plan.until) === "done" || stages.get(plan.until) === "skipped";
    const atGate = gateOpen && plan.id === planner;
    // An agent that waits for a yes or a no about a tool needs a person as much as the plan does.
    const wants = over ? undefined : track.wants;
    const working = track.inTurn && !over;
    const state: AgentState = !present ? "done" : atGate || wants !== undefined ? "gate" : finished && !working ? "done" : track.paused ? "paused" : working ? "work" : "wait";
    if (present) count[state] += 1;
    // A developer or reviewer back at work while the tests are being run is the build being reworked.
    if (present && state === "work" && lights[plan.stage] === "ghost") lights[plan.stage] = "lit";

    const subject = track.subject;
    const what = subject !== undefined && titles.has(subject) ? `${subject === ONE_TASK ? "" : `${subject}: `}${titles.get(subject)}` : subject;
    let task = plan.waiting;
    let next = "Starts when its turn comes";
    let now = track.accepted > 0 ? 1 : 0;
    let tot = 1;
    if (plan.id.startsWith("developer")) {
      tot = Math.max(1, track.assigned.size);
      now = track.landed.size;
    } else if (plan.id === "reviewer") {
      tot = Math.max(1, titles.size);
      now = Math.min(tot, reviewed.size);
    }

    if (state === "gate" && wants !== undefined && !atGate) {
      task = `Wants to use the tool ${wants.tool}. Waiting for your yes or no.`;
      next = "Goes on when you answer";
      if (lights[plan.stage] !== undefined) lights[plan.stage] = "alarm";
    } else if (state === "gate") {
      task = "The plan is ready. Waiting for you to approve it.";
      next = "Developers start on it";
    } else if (state === "paused") {
      task = track.calling ? "Paused by you. The reply it is writing will finish first." : "Paused by you before its next step.";
      next = "Goes on when you resume it";
    } else if (state === "work") {
      const doing = KIND[track.kind ?? ""]?.doing ?? "Working.";
      task =
        track.kind === "change_set" && what !== undefined
          ? `Writing ${what}.`
          : track.kind === "review" && subject === PROJECT_TESTS
            ? "Reviewing the change to tests you had."
            : track.kind === "review" && what !== undefined
              ? `Reviewing ${what}.`
              : doing;
      if (track.attempt > 1) task = `${task} Try ${track.attempt}.`;
      next = NEXT[track.kind ?? ""] ?? "Hands it on";
      if (track.kind === "architecture" && designSkipped) next = "Tech lead plans the work";
      if ((small || one) && track.kind === "change_set") next = "Harness tries it, then the reviewer reads it";
    } else if (state === "done") {
      task = plan.done;
      if (plan.id === "product-owner" && criteria > 0) task = `Wrote ${criteria} acceptance ${criteria === 1 ? "criterion" : "criteria"}.`;
      // On a small job the harness makes the plan, and a tech lead was called in for the tests alone.
      if (plan.id === "tech-lead" && titles.size > 0) task = small ? "Judged why the tests failed." : `Planned ${titles.size} task${titles.size === 1 ? "" : "s"}.`;
      if (plan.id === "qa" && updated && !suite) task = "Brought tests you had up to date.";
      if (plan.id.startsWith("developer")) task = track.landed.size === 0 ? "Had no task this run." : one ? "Did the job." : `Landed ${track.landed.size} task${track.landed.size === 1 ? "" : "s"}.`;
      if (plan.id === "reviewer" && reviewed.size > 0) task = `Passed ${reviewed.size} change${reviewed.size === 1 ? "" : "s"}.`;
      if (!track.asked && !plan.id.startsWith("developer")) task = "Was not needed this run.";
      next = "Nothing more to do";
    } else if (track.asked) {
      task = plan.id.startsWith("developer") ? "Between tasks." : plan.id === "reviewer" ? "Waiting for the next change." : plan.id === "tech-lead" ? "Standing by in case the tests fail." : "Waiting.";
      next = plan.id.startsWith("developer") ? "Takes the next task" : "Starts when its turn comes";
    }

    return {
      id: plan.id,
      row: plan.row,
      name: plan.name,
      tag: plan.tag,
      col: index % PER_ROW,
      top: index < PER_ROW,
      stage: plan.stage,
      present,
      state,
      boosted: present && state !== "done" ? track.boosted : undefined,
      calling: track.calling && !over,
      task: present ? task : "Not part of this run.",
      now,
      tot,
      next: present ? next : "",
      context: track.context,
      log: track.log,
    };
  });
  if (gateOpen) lights[0] = "alarm";

  const spent = limits === undefined ? 0 : Math.max(tokens / limits.maxTokens, calls / limits.maxModelCalls);
  return {
    title,
    status,
    reason,
    seats,
    stages: lights,
    count,
    budgetPercent: Math.max(0, Math.min(100, Math.round(spent * 100))),
    gate: gateOpen ? planner : undefined,
    asks: over ? [] : SEATS.flatMap((plan) => {
      const wants = tracks.get(plan.id)?.wants;
      return wants === undefined ? [] : [{ seat: plan.id, ...wants }];
    }),
    usualRate: modelSeconds > 0 ? written / modelSeconds : 0,
  };
}

const NEXT: Record<string, string> = {
  prd: "Architect reads them",
  architecture: "Designer draws the screens",
  design_spec: "Tech lead plans the work",
  task_plan: "You approve the plan",
  change_set: "Reviewer checks it",
  review: "Lands if it passes",
  test_suite: "The tests run for real",
  test_update: "Reviewer checks it",
  defect_report: "The fix goes to its owner",
  security_review: "The release note is written",
  release_note: "The run ends",
};

/** The seat the screen opens on: whoever needs a person, else whoever is working, else the first one there is. */
export function firstSeat(view: MonitorView): string {
  const by = (state: AgentState): string | undefined => view.seats.find((seat) => seat.present && seat.state === state)?.id;
  return view.gate ?? view.asks[0]?.seat ?? by("work") ?? by("paused") ?? by("wait") ?? view.seats.find((seat) => seat.present)?.id ?? "product-owner";
}

/** The large line at the top of the screen, and whether it is raising an alarm. */
export function headline(view: MonitorView): { text: string; alarm: boolean; steady: boolean } {
  const needing = (view.gate !== undefined ? 1 : 0) + view.asks.filter((ask) => ask.seat !== view.gate).length;
  if (needing > 0) return { text: needing === 1 ? "1 NEEDS YOU" : `${needing} NEED YOU`, alarm: true, steady: false };
  switch (view.status) {
    case "idle":
      return { text: "STANDING BY", alarm: false, steady: false };
    case "succeeded":
      return { text: "RUN DONE", alarm: false, steady: false };
    case "failed":
      // A run a person stopped did not fail: it waits to be continued or left.
      return { text: /^stopped\b/i.test(view.reason ?? "") ? "RUN STOPPED" : "RUN FAILED", alarm: true, steady: true };
    case "escalated":
      return { text: "ESCALATED", alarm: true, steady: true };
    case "rejected":
      return { text: "PLAN SENT BACK", alarm: false, steady: false };
    case "interrupted":
      return { text: "INTERRUPTED", alarm: true, steady: true };
    default:
      return { text: "ALL CLEAR", alarm: false, steady: false };
  }
}
