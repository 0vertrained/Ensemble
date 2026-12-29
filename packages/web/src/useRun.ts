import type { RunEvent, StartedBefore } from "@ensemble/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isStatic, openStream } from "./data.js";
import { ONE_TASK, PROJECT_TESTS, buildDocument, inkOf, kindWords, testsPassed, workWords, type RunDocument } from "./model/document.js";
import { withChunk, without, type LiveText } from "./model/live.js";
import { Meter } from "./monitor/meter.js";
import { seatOf } from "./monitor/model.js";

export type { LiveText };

export interface RunState {
  doc: RunDocument;
  events: RunEvent[];
  /** The events the page is showing: all of them, or those up to the replay position. */
  visible: RunEvent[];
  /** How fast each agent's model is writing right now. */
  meter: Meter;
  /** How many events the page is showing. Less than events.length while replaying. */
  position: number;
  /** Showing the newest event as it arrives. */
  following: boolean;
  playing: boolean;
  /** The run can still produce events. */
  live: boolean;
  loaded: boolean;
  missing: boolean;
  /** What each agent is writing right now, as far as it has got. Only while following a live run. */
  liveText: Map<string, LiveText>;
  /** A sentence describing the event at the current position, for the scrubber. */
  positionLabel: string;
  /** The id of the part of the page the current step is about. */
  anchor: string | undefined;
  play: () => void;
  pause: () => void;
  seek: (position: number) => void;
  follow: () => void;
  /** Listen to the run again from the server: it has been continued, and has more to say. */
  reopen: () => void;
}

const reducedMotion = (): boolean => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** How long replay rests on an event: real gaps, squeezed, so a twenty minute run plays in about a minute. */
function restAfter(events: readonly RunEvent[], index: number): number {
  const here = events[index];
  const next = events[index + 1];
  if (!here || !next) return 0;
  const gap = Date.parse(next.at) - Date.parse(here.at);
  const thinking = here.type === "agent.called";
  return Math.min(thinking ? 1500 : 500, Math.max(thinking ? 500 : 70, gap / 25));
}

const NAMES: Record<string, string> = {
  po: "The product owner", ar: "The architect", de: "The designer", tl: "The tech lead", d1: "Dev A",
  d2: "Dev B", rv: "The reviewer", qa: "QA", se: "Security", re: "Release",
};
const who = (role: string, agent: string): string => NAMES[inkOf(role, agent)] ?? agent;
/** What came of the tests the project had once they were started as before the run, where the work starts them another way, or of those that are run at all. */
const oldWay = ({ oldStart, lost, startNeeded }: { oldStart?: StartedBefore; lost?: true; startNeeded?: true }): string =>
  startNeeded === true ? ", as they are started now" : oldStart !== undefined && !testsPassed(oldStart) ? " as they are started now, and fail as they were started before" : lost === true ? ", and not all of those you had count any more" : oldStart === undefined ? "" : ", started as before as well";
/** The same name as it reads in the middle of a sentence. */
const whom = (agent: string): string => {
  const name = who("", agent);
  return name.startsWith("The ") ? `the ${name.slice(4)}` : name;
};
const GATES: Record<string, string> = { review: "The review", tests: "The test run", security: "The security check", plan_approval: "The plan" };

/** What happened at one step of a run, as a sentence. */
/** The roles a run's standing instructions went to, as a person names them. */
const ROLE_NAMES: Record<string, string> = {
  product_owner: "the product owner",
  architect: "the architect",
  designer: "the designer",
  tech_lead: "the tech lead",
  developer: "the developers",
  reviewer: "the code reviewer",
  qa: "the QA engineer",
  security: "the security reviewer",
  release: "the release engineer",
};
export const roleList = (roles: Record<string, string | undefined>): string => {
  const names = Object.keys(roles).map((id) => ROLE_NAMES[id] ?? id);
  return names.length <= 1 ? (names[0] ?? "nobody") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
};

function describe(event: RunEvent | undefined): string {
  if (!event) return "The start";
  switch (event.type) {
    case "run.started":
      return "The request arrives";
    case "stage.started":
      return event.stage === "one_agent" ? "One agent has the job first" : `${event.stage.charAt(0).toUpperCase()}${event.stage.slice(1)} begins`;
    case "stage.completed":
      return event.stage === "one_agent" ? "The one agent's turn is over" : `${event.stage.charAt(0).toUpperCase()}${event.stage.slice(1)} is done`;
    case "stage.skipped":
      return `${event.stage.charAt(0).toUpperCase()}${event.stage.slice(1)} is skipped`;
    case "agent.called":
      return `${who(event.role, event.agent)} starts ${kindWords(event.kind, event.subject)}`;
    case "model.responded":
      return `${who(event.role, event.agent)} hands in a reply`;
    case "model.switched":
      return `${who(event.role, event.agent)}'s model does not answer, and a backup takes the call`;
    case "artifact.accepted":
      return `${who(event.role, event.agent)} finishes ${kindWords(event.kind, event.subject)}`;
    case "artifact.rejected":
      return `The harness sends back ${kindWords(event.kind, event.subject)}`;
    case "tool.used":
      return event.tool === "mcp"
        ? `${who(event.role, event.agent)} uses the tool ${event.target}`
        : event.tool === "web_search"
          ? `${who(event.role, event.agent)} searches the web for ${event.target}`
          : event.tool === "run"
            ? `${who(event.role, event.agent)} runs ${event.target} at its desk`
            : `${who(event.role, event.agent)} looks at ${event.target}`;
    case "tool.asked":
      return `${who(event.role, event.agent)} asks to use ${event.tool}, and waits for your answer`;
    case "tool.answered":
      return event.allowed ? "You let the tool be used" : event.by === "you" ? "You say no to the tool" : "Nobody is there to ask, so the tool is not used";
    case "task.assigned":
      return `${event.taskId === ONE_TASK ? "The job" : event.taskId} goes to ${who("developer", event.agent)}`;
    case "task.completed":
      return `${event.taskId === ONE_TASK ? "The change" : event.taskId} is in place`;
    case "rework.requested": {
      const work = workWords(event.taskId);
      return `${work.charAt(0).toUpperCase()}${work.slice(1)} is sent back by the ${event.source === "trial" ? "harness, which tried it" : event.source === "tests" ? "tests" : "reviewer"}`;
    }
    case "draft.kept":
      return `The harness goes back to draft ${event.draft} of ${workWords(event.taskId)}, which had passed`;
    case "trial.ran":
      return `The harness tries ${workWords(event.taskId)} at a desk: ${(event.onlyOwn ?? []).length > 0 ? "the tests fail, and only for its own test files" : `the tests ${event.exitCode === 0 && !event.timedOut ? "pass" : "fail"}${oldWay(event)}`}`;
    case "update.tried":
      return `The harness runs ${event.file} as QA changed it on the project as it was: ${event.timedOut || event.exitCode === null ? "it comes to no answer" : event.exitCode === 0 ? "it passes there, so it shows nothing new" : "it fails there, as it should"}`;
    case "commit.made":
      return `The harness records ${event.taskId === undefined ? "the tests" : workWords(event.taskId)} as a commit`;
    case "branch.added":
      return "You put this run's work on a branch in your folder";
    case "pull_request.opened":
      return `You open a ${event.draft ? "draft " : ""}pull request on ${event.repo}`;
    case "pull_request.read":
      return `You read what came back on pull request ${event.number}`;
    case "pull_request.updated":
      return `You push this run's work to pull request ${event.number}`;
    case "gate.evaluated":
      return `${GATES[event.gate] ?? event.gate}${event.subject ? ` of ${workWords(event.subject)}` : ""} ${event.passed ? "passes" : "does not pass"}`;
    case "command.ran":
      return `The harness runs the tests: they ${event.exitCode === 0 ? "pass" : "fail"}${oldWay(event)}`;
    case "project.read":
      return event.stack === undefined ? "The harness reads the project, and does not recognise what it is built with" : `The harness reads the project: ${event.stack}`;
    case "project.built":
      return `The harness builds the project once: it ${event.exitCode === 0 && !event.timedOut ? "builds" : event.timedOut ? "runs out of time" : "does not build"}`;
    case "roles.instructed":
      return `Your standing instructions go to ${roleList(event.roles)}`;
    case "team.sized":
      if (event.by === "you") return "The short path, as it was asked for: one developer and a reviewer";
      if (event.size === "one") return "The harness counts what the change came to: a job for one agent and a reviewer";
      return event.size === "small" ? "The harness sizes the job: small, for one developer and a reviewer" : "The harness sizes the job: one for the whole team";
    case "handed.over":
      return `${event.by === "agent" ? "The one agent" : "The harness"} gives the job to the team: ${event.why}`;
    case "plan.made":
      return `The harness makes the plan from the design: ${event.plan.tasks.length === 1 ? "one task" : `${event.plan.tasks.length} tasks`}`;
    case "code.mapped":
      return `The harness maps the code: ${event.symbols} definition${event.symbols === 1 ? "" : "s"} in ${event.files} file${event.files === 1 ? "" : "s"}`;
    case "wiki.consulted":
      return event.pages.length === 0 ? "The team is shown the wiki's index" : `The team is shown ${event.pages.length} page${event.pages.length === 1 ? "" : "s"} of its wiki`;
    case "approval.requested":
      return "The plan waits for your answer";
    case "approval.resolved":
      return event.approved ? "The plan is approved" : "The plan is sent back";
    case "files.written":
      return `${who("", event.agent)} puts ${event.paths.length} file${event.paths.length === 1 ? "" : "s"} in place${(event.removed ?? []).length > 0 ? ` and takes ${(event.removed ?? []).length} away` : ""}`;
    case "operator.paused":
      return `You pause ${whom(event.agent)}`;
    case "operator.resumed":
      return `You let ${whom(event.agent)} go on`;
    case "operator.boosted":
      return `You move ${whom(event.agent)} to ${event.model}`;
    case "operator.unboosted":
      return `You put ${whom(event.agent)} back on its own model`;
    case "operator.nudged":
      return `You ask how ${whom(event.agent)} is getting on`;
    case "operator.message":
      return `You send ${whom(event.agent)} a note`;
    case "run.finished":
      return "The run ends";
    case "run.resumed":
      return event.by === "restart" ? "The app starts again and picks the run up" : "You continue the run";
  }
}

/** The part of the page a step is about, so the page can keep it in view while a run plays. */
export function anchorOf(event: RunEvent | undefined): string | undefined {
  if (!event) return undefined;
  const byKind: Record<string, string> = {
    prd: "sec-requirements", architecture: "sec-architecture", design_spec: "sec-design", task_plan: "sec-plan",
    test_suite: "sec-tests", test_update: "sec-tests", defect_report: "sec-tests", security_review: "sec-security", release_note: "sec-release",
  };
  // The change to the project's own tests is QA's, and is shown with the tests. A task has a place of its own.
  const work = (id: string | undefined): string => (id === PROJECT_TESTS ? "sec-tests" : `task-${id}`);
  switch (event.type) {
    case "agent.called":
    case "artifact.accepted":
      return event.kind === "change_set" || event.kind === "review" ? work(event.subject) : byKind[event.kind];
    case "rework.requested":
    case "draft.kept":
    case "trial.ran":
      return work(event.taskId);
    case "update.tried":
    case "command.ran":
      return "sec-tests";
    case "handed.over":
      return "sec-one";
    case "approval.requested":
    case "approval.resolved":
      return "sec-plan";
    case "run.finished":
      return "sec-release";
    default:
      return undefined;
  }
}

export function useRun(id: string): RunState {
  // Counts the times this page has gone back to the server for the same run.
  const [life, setLife] = useState(0);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [position, setPosition] = useState(0);
  const [following, setFollowing] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [live, setLive] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [missing, setMissing] = useState(false);
  const [liveText, setLiveText] = useState<Map<string, LiveText>>(new Map());
  const caughtUp = useRef(false);
  const meter = useRef(new Meter()).current;

  const held = useRef<string | undefined>(undefined);
  useEffect(() => {
    // Another run starts from nothing. The same run, listened to again because it was picked up, keeps what
    // the page already shows and takes only what is new.
    if (held.current !== id) {
      setEvents([]);
      setLoaded(false);
    }
    held.current = id;
    setMissing(false);
    setLive(true);
    setFollowing(true);
    setPlaying(false);
    setLiveText(new Map());
    meter.clear();
    caughtUp.current = false;
    let ended = false;
    const close = openStream(id, {
      onEvents: (batch) => {
        setEvents((all) => {
          const last = all.at(-1)?.seq ?? 0;
          const more = batch.filter((event) => event.seq > last);
          return more.length === 0 ? all : [...all, ...more];
        });
        // A reply that has been answered or rejected is no longer being written.
        const done = batch.flatMap((e) => (e.type === "model.responded" || e.type === "agent.called" ? [e.agent] : []));
        if (done.length > 0) setLiveText((current) => without(current, done));
      },
      onText: (chunk) => {
        if (!caughtUp.current) return;
        meter.add(seatOf(chunk.agent), chunk.chunk.length + (chunk.thinking ?? 0));
        setLiveText((current) => withChunk(current, chunk));
      },
      onCaughtUp: () => {
        caughtUp.current = true;
        setLoaded(true);
      },
      onEnd: () => {
        ended = true;
        setLive(false);
        setLiveText(new Map());
        // A recorded run opened on a page with no server plays itself, unless motion is unwelcome.
        if (isStatic && !reducedMotion()) {
          setFollowing(false);
          setPosition(1);
          setPlaying(true);
        }
      },
      onError: () => {
        if (!ended) {
          setMissing(!caughtUp.current);
          setLive(false);
          setLoaded(true);
        }
      },
    });
    return close;
  }, [id, meter, life]);
  const reopen = useCallback(() => setLife((n) => n + 1), []);

  const shown = following ? events.length : Math.min(position, events.length);

  useEffect(() => {
    if (!playing || following) return;
    if (shown >= events.length) {
      setPlaying(false);
      setFollowing(true);
      return;
    }
    const timer = window.setTimeout(() => setPosition(shown + 1), restAfter(events, shown - 1));
    return () => window.clearTimeout(timer);
  }, [playing, following, shown, events]);

  const visible = useMemo(() => (following ? events : events.slice(0, shown)), [events, following, shown]);
  const doc = useMemo(() => buildDocument(visible), [visible]);

  const play = useCallback(() => {
    setFollowing(false);
    setPosition((current) => (following || current >= events.length ? 1 : current));
    setPlaying(true);
  }, [following, events.length]);
  const pause = useCallback(() => setPlaying(false), []);
  const seek = useCallback(
    (to: number) => {
      setPlaying(false);
      setFollowing(to >= events.length);
      setPosition(to);
    },
    [events.length],
  );
  const follow = useCallback(() => {
    setPlaying(false);
    setFollowing(true);
  }, []);

  return {
    doc,
    events,
    visible,
    meter,
    position: shown,
    following,
    playing,
    live,
    loaded,
    missing,
    liveText: following ? liveText : new Map(),
    positionLabel: `Step ${shown} of ${events.length}: ${describe(events[shown - 1])}`,
    anchor: anchorOf(events[shown - 1]),
    play,
    pause,
    seek,
    follow,
    reopen,
  };
}
