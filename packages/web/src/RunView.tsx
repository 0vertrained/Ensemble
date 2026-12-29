/**
 * One run: the team's display beside everything the team wrote, part by part,
 * with a deck under it that plays the run back.
 */
import { Fragment, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  ApiError,
  answerDraft,
  answerTool,
  continueRun,
  decide,
  getChanges,
  getDraft,
  getOffer,
  isStatic,
  newChat,
  openPullRequest,
  readDraft,
  sayToAide,
  startAgain,
  stopRun,
  type DraftView,
  type EndCause,
  type FailedCheck,
  type FileChange,
  type GithubView,
  type OfferStanding,
  type RunSummary,
  type SaidOnDraft,
} from "./data.js";
import { heldSaid, oldWaySaid, startedSaid, stillSaid, unrunSaid, unrunTold } from "@ensemble/core/test-count";
import { stopChoices } from "./model/stopped.js";
import { AskFirst, Key, Labelled, Meter, Panel, Robot, Tag, jumpTo, number, plural, type Stance } from "./lcd/ui.js";
import {
  ONE_TASK,
  PROJECT_TESTS,
  cannotDo,
  changesNothing,
  kindWords,
  outcomeOf,
  statusLine,
  testsThePlanChanges,
  workWords,
  type CommandFrom,
  type Draft,
  type DraftTrial,
  type StartedAnew,
  type Finding,
  type Ink,
  type OutdatedTests,
  type ProjectView,
  type RunDocument,
  type StageState,
  type TaskView,
  type TestRun,
  type TestUpdate,
  type ToolAsk,
  type UpdateDraft,
  type UpdateTrial,
} from "./model/document.js";
import { Shell, type DeviceSource } from "./Shell.js";
import { KeepLanded, TakeHome } from "./TakeHome.js";
import { useApp } from "./store.js";
import { roleList, useRun, type LiveText } from "./useRun.js";

const WHO: Record<Ink, string> = {
  po: "Product owner",
  ar: "Architect",
  de: "Designer",
  tl: "Tech lead",
  d1: "Dev A",
  d2: "Dev B",
  rv: "Reviewer",
  qa: "QA",
  se: "Security",
  re: "Release",
};
/** The seat in the team's room each of them has, which is also which robot is theirs. */
/** What an agent did when it looked something up, and how a wiki page handed to the team was found. */
const LOOKED: Record<string, string> = {
  read_file: "read",
  search: "searched for",
  list_files: "listed",
  outline: "read the outline of",
  find_symbol: "looked up",
  find_code: "searched the code for",
  find_tests: "was shown",
  wiki_search: "searched the wiki for",
  wiki_read: "read the wiki page",
  web_search: "searched the web for",
  web_read: "read the web page",
  mcp: "used the tool",
  run: "ran",
};
const FOUND_BY = { words: "its words", meaning: "its meaning", both: "its words and its meaning" } as const;

/** Where a project keeps its tests, in the words the team is told it in. */
function whereTests(tests: { dir: string; files: string[] }): string {
  const names = tests.files.filter((one) => !one.endsWith("/"));
  const folders = tests.files.filter((one) => one.endsWith("/")).map((one) => one.slice(0, -1));
  const named = [...(names.length === 0 ? [] : [`in files named ${names.join(" or ")}`]), ...(folders.length === 0 ? [] : [`in a folder named ${folders.join(" or ")}`])].join(", or ");
  if (tests.dir === "") return `${named}, beside the code they test`;
  return named === "" ? `under ${tests.dir}` : `under ${tests.dir}, or ${named} beside the code they test`;
}

/** The roles in the order the work reaches them, with the names a person calls them by. */
const ROLE_TITLES: [string, string][] = [
  ["product_owner", "Product owner"],
  ["architect", "Architect"],
  ["designer", "Designer"],
  ["tech_lead", "Tech lead"],
  ["developer", "Developers"],
  ["reviewer", "Code reviewer"],
  ["qa", "QA engineer"],
  ["security", "Security reviewer"],
  ["release", "Release engineer"],
];

/** Which roles this run gave your standing instructions to, with what each was told folded away below. */
function InstructedNote({ instructed }: { instructed: Partial<Record<string, string>> }): ReactNode {
  return (
    <>
      <p className="facts-note">
        <Labelled name="Yours">
          Your standing instructions went to {roleList(instructed)}, on top of what the harness tells each role. This run keeps what it was given when it began,
          whatever is changed in Settings since.
        </Labelled>
      </p>
      <details className="more facts-more">
        <summary>
          <span className="fold-mark" aria-hidden="true" />
          What they were told
        </summary>
        {ROLE_TITLES.filter(([id]) => instructed[id] !== undefined).map(([id, title]) => (
          <div key={id}>
            <p className="told">{title}</p>
            <pre className="code plain wrap" tabIndex={0}>
              {instructed[id]}
            </pre>
          </div>
        ))}
      </details>
    </>
  );
}

/**
 * What was read of the project before the team began: what it is built with, the commands it is installed and
 * tested with and where each came from, and whether the project has instructions of its own for agents. The
 * commands are the project's text or a person's, so they are written out as text and nothing else.
 */
function ProjectNote({ project }: { project: ProjectView }): ReactNode {
  const { stack, setup, test, rules, build } = project;
  const from = (where: CommandFrom): string =>
    where === "you"
      ? ", which you typed"
      : where === "rules"
        ? `, which the project's ${rules?.path ?? "own instructions"} names`
        : where === "stack"
          ? `, the usual command for ${stack ?? "this kind of project"}`
          : ", the app's own command";
  return (
    <>
      <p className="facts-note">
        <Labelled name="Project">
          {stack === undefined ? "Nothing in it says what it is built with. " : `${stack}. `}
          {setup !== undefined && (
            <>
              Installed with <code>{setup.command}</code>
              {from(setup.from)}.{" "}
            </>
          )}
          Tested with <code>{test.command}</code>
          {from(test.from)}. Tests are kept {whereTests(project.tests)}.
          {build !== undefined &&
            (build.passed === undefined ? (
              <>
                {" "}
                Being built once with <code>{build.command}</code>, so that each change is tried on a copy that is already built
                <span className="dots" aria-hidden="true" />
              </>
            ) : build.passed ? (
              <>
                {" "}
                Built once before the team began, in {((build.durationMs ?? 0) / 1000).toFixed(1)} s, so each change is tried on a copy that is already built.
              </>
            ) : (
              <>
                {" "}
                The build made before the team began, <code>{build.command}</code>, {build.timedOut ? "ran out of time" : `did not pass (exit ${build.exitCode ?? "?"})`}. The run went on: a project that does not
                build may be what the team was asked to mend.
              </>
            ))}
          {rules !== undefined && rules.path === "" && (
            <>
              {" "}
              The project keeps instructions for agents in {plural(rules.more, "folder")} of it. The team was told where, to read them before working there.
            </>
          )}
          {rules !== undefined && rules.path !== "" && (
            <>
              {" "}
              The team was shown {rules.cut ? `the first part of ${rules.path}, the project's own instructions for agents, and told to read the rest` : `${rules.path}, the project's own instructions for agents`}
              {rules.more > 0 ? `. ${plural(rules.more, "folder")} deeper in ${rules.more === 1 ? "has" : "have"} instructions of ${rules.more === 1 ? "its" : "their"} own, to be read before working there` : ""}.
            </>
          )}
          {project.passedOver.map((one, i) => (
            <span key={i}>
              {" "}
              {rules?.path ?? "The project"} also names <code>{one.command}</code> for {one.kind === "setup" ? "installing" : "the tests"}. It was not used: {one.why}.
            </span>
          ))}
        </Labelled>
      </p>
      {build?.passed === false && (
        <details className="more facts-more">
          <summary>
            <span className="fold-mark" aria-hidden="true" />
            What the build printed
          </summary>
          <pre className="code plain wrap" tabIndex={0}>{(build.output ?? "").replace(/\u001b\[[0-9;]*m/g, "").trim() || "(nothing)"}</pre>
        </details>
      )}
    </>
  );
}

const SEAT: Record<Ink, string> = {
  po: "product-owner",
  ar: "architect",
  de: "designer",
  tl: "tech-lead",
  d1: "developer-1",
  d2: "developer-2",
  rv: "reviewer",
  qa: "qa",
  se: "security",
  re: "release",
};

const clock = (iso: string | undefined): string =>
  iso === undefined ? "" : new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** A plan approved by a person says so. One let through by a flag or a script says that instead. */
/** Where an answer was given, when that was not the app itself. */
const fromWhere = (via: string | undefined): string => (via === "discord" ? ", from Discord" : via === undefined ? "" : `, from ${via}`);
const approvedBy = (by: string | undefined, via?: string): string => (by === undefined || by === "you" ? `Approved by you${fromWhere(via)}` : `Approved automatically (${by})`);
const ended = (text: string): string => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);
const sentence = (text: string): string => {
  const whole = ended(text);
  return `${whole.charAt(0).toUpperCase()}${whole.slice(1)}`;
};

/** A model's reply while it is still being written: the last lines of it, unescaped enough to read. */
function tail(text: string): string {
  const readable = text.replace(/\\n/g, "\n").replace(/\\t/g, "  ").replace(/\\"/g, '"');
  return readable.split("\n").slice(-12).join("\n").slice(-900);
}

function Writing({ ink, live, what }: { ink: Ink; live: LiveText | undefined; what: string }) {
  return (
    <div className="writing">
      <p className="writing-who">
        {WHO[ink]} is writing {what}
        <span className="dots" aria-hidden="true" />
      </p>
      <pre className="stream" aria-hidden="true">
        {live && live.text !== "" ? tail(live.text) : ""}
        <span className="cur" />
      </pre>
    </div>
  );
}

/** An edit as the lines it removes and adds, with the lines it leaves alone around them. */
function editLines(find: string, replace: string): { sign: " " | "-" | "+"; text: string }[] {
  const a = find.split("\n");
  const b = replace.split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let end = 0;
  while (end < a.length - head && end < b.length - head && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  return [
    ...a.slice(0, head).map((text) => ({ sign: " " as const, text })),
    ...a.slice(head, a.length - end).map((text) => ({ sign: "-" as const, text })),
    ...b.slice(head, b.length - end).map((text) => ({ sign: "+" as const, text })),
    ...a.slice(a.length - end).map((text) => ({ sign: " " as const, text })),
  ];
}

function DiffLines({ lines }: { lines: { sign: string; text: string }[] }) {
  return (
    <pre className="code diff" tabIndex={0}>
      {lines.map((line, i) => (
        <span key={i} className={line.sign === "+" ? "add" : line.sign === "-" ? "del" : line.sign === "@" ? "hunk" : "ctx"}>
          {line.sign === "@" ? line.text : `${line.sign} ${line.text}`}
          {"\n"}
        </span>
      ))}
    </pre>
  );
}

const FILE_PREVIEW_LINES = 40;

function FileBody({ path, content }: { path: string; content: string }) {
  const lines = content.replace(/\n$/, "").split("\n");
  const [all, setAll] = useState(false);
  const shown = all ? lines : lines.slice(0, FILE_PREVIEW_LINES);
  return (
    <figure className="file">
      <figcaption>
        <Labelled name="Whole file">
          <span className="path">{path}</span>
        </Labelled>{" "}
        <span className="lbl">{plural(lines.length, "line")}</span>
      </figcaption>
      <pre className="code plain" tabIndex={0}>{shown.join("\n")}</pre>
      {lines.length > FILE_PREVIEW_LINES && (
        <p className="keys end">
          <button type="button" className="btn sm" onClick={() => setAll(!all)} aria-expanded={all}>
            {all ? "Show less" : `Show all ${lines.length} lines`}
          </button>
        </p>
      )}
    </figure>
  );
}

function DraftBody({ draft }: { draft: Pick<Draft, "edits" | "files" | "deletes" | "again"> }) {
  return (
    <>
      {draft.again !== undefined && (
        <p className="pnl-by">
          The harness went back to draft {draft.again.draft}, which had passed: {draft.again.why}.
        </p>
      )}
      {draft.edits.map((edit, i) => (
        <figure className="file" key={`e${i}`}>
          <figcaption>
            <Labelled name="Edit">
              <span className="path">{edit.path}</span>
            </Labelled>
          </figcaption>
          <DiffLines lines={editLines(edit.find, edit.replace)} />
        </figure>
      ))}
      {draft.files.map((file) => (
        <FileBody key={file.path} path={file.path} content={file.content} />
      ))}
      {draft.deletes.map((path) => (
        <p className="pnl-by" key={`d${path}`}>
          <Labelled name="Removes">
            <span className="path">{path}</span>
          </Labelled>
        </p>
      ))}
      {changesNothing(draft) && <p className="pnl-by">It leaves the draft before it as it is.</p>}
    </>
  );
}

/** Most files named that have the tests started another way. A project of many packages may have one in every package. */
const ALTERED_SHOWN = 6;

/** What was altered of how the project's tests are started, file by file, in the harness's words. It puts what the files say between backticks. */
function Altered({ altered }: { altered: StartedAnew["altered"] }) {
  const more = altered.length - ALTERED_SHOWN;
  return (
    <>
      {altered.slice(0, ALTERED_SHOWN).map((one, i) => (
        <Fragment key={one.path}>
          {i > 0 && "; "}
          <span className="path">{one.path}</span> {one.said.split("`").map((part, n) => (n % 2 === 1 ? <span key={n} className="path">&quot;{part}&quot;</span> : part))}
        </Fragment>
      ))}
      {more > 0 && `; and ${more} more`}
    </>
  );
}

/** That the project's tests are started another way, how many of those it had are run, and what they did once they were started as before. */
function Anew({ start }: { start: StartedAnew }) {
  const then =
    start.before === undefined
      ? ""
      : start.before.passed || start.before.needed === true
        ? ` ${oldWaySaid({ altered: [], before: start.before.passed ? "passed" : "needed" })}`
        : ` Started as they were before, they ${start.before.timedOut ? "run out of time" : "fail"}.`;
  // What an earlier piece of work altered is not this one's doing.
  const earlier = start.altered.every((one) => one.landed === true);
  return (
    <>
      {start.altered.length > 0 && (
        <>
          . Your tests are started another way {earlier ? "since earlier work in this run" : "with it"}: <Altered altered={start.altered} />
        </>
      )}
      .{start.still !== undefined && ` ${stillSaid(start.still, "you had")}`}
      {then}
    </>
  );
}

/** Whether it is held against a run of the tests that they failed as they were started before. */
const isHeld = (start: StartedAnew | undefined): boolean => start?.before?.passed === false && start.before.needed !== true;
/** What else is held against one that passed. */
const missing = (start: StartedAnew | undefined): string | undefined =>
  start?.lost !== true ? undefined : start.still?.unfelt === undefined ? "not all of those you had are run" : "one that fails does not count any more";

/** What the harness found when it tried a draft at a desk. The double border says nobody's word was taken for it. */
function Trial({ trial, n }: { trial: DraftTrial; n: number }) {
  // Tests that pass only as the draft has them started are what a draft is sent back for, like tests that fail.
  const held = isHeld(trial.start);
  const short = missing(trial.start);
  const found = held
    ? "the tests pass as it has them started, and fail as they were started before"
    : short !== undefined
    ? `the tests pass, and ${short}`
    : trial.passed
    ? trial.before === "passed"
      ? "the tests still pass"
      : "the tests pass now, and were failing before it"
    : trial.timedOut
      ? "the tests ran out of time"
      : trial.onlyOwn !== undefined
        ? "the tests fail only for its own test files"
        : trial.before === "passed"
          ? "the tests passed before it, and fail with it"
          : "the tests were failing before it, and still fail";
  return (
    <div className="seal arrive">
      <span className="ic ink" aria-hidden="true" style={{ backgroundPosition: trial.passed ? "-144px 0" : "-180px 0" }} />
      <span className="seal-big">
        Draft {n} tried at a desk: {found}
      </span>
      <span className="seal-small">
        {trial.command} / {(trial.durationMs / 1000).toFixed(1)} s / run by the harness on a copy of the project, before review
        {trial.isolated === undefined ? "" : trial.isolated ? ", shut in a sandbox with no network" : ", not isolated from this machine"}
        {/* Said plainly, or a reader would take the tests that ran for the ones the project has now. */}
        {trial.asBefore !== undefined && `. ${trial.asBefore.join(", ")} ran as ${trial.asBefore.length === 1 ? "it was" : "they were"} before the run, because what ${trial.asBefore.length === 1 ? "it expects" : "they expect"} now is not all done yet`}
        {trial.leftOut !== undefined && `. ${trial.leftOut.join(", ")} ${trial.leftOut.length === 1 ? "was" : "were"} left out, because ${trial.leftOut.length === 1 ? "it" : "they"} cannot pass before another task has done its part`}
        {trial.onlyOwn !== undefined && `. Run once more without ${trial.onlyOwn.join(", ")} as the draft has ${trial.onlyOwn.length === 1 ? "it" : "them"}, nothing fails`}
        {trial.unfinished !== undefined && `. Part of what ${trial.unfinished.join(", ")} ${trial.unfinished.length === 1 ? "expects" : "expect"} now is for another task to do, so this is held against nobody yet`}
        {trial.start !== undefined && <Anew start={trial.start} />}
        {trial.unrun !== undefined && `${trial.start === undefined ? "." : ""} ${unrunSaid(trial.unrun)}`}
        {trial.held !== undefined && `${trial.start === undefined ? "." : ""} ${heldSaid(trial.held)}`}
      </span>
      {!trial.passed && (
        <details className="more">
          <summary>
            <span className="fold-mark" aria-hidden="true" />
            {held ? "What the tests printed, started as before" : "What the tests printed"}
          </summary>
          <pre className="code plain wrap" tabIndex={0}>{(held ? (trial.start?.before?.output ?? "") : trial.output).replace(/\u001b\[[0-9;]*m/g, "").trim() || "(nothing)"}</pre>
        </details>
      )}
    </div>
  );
}

function FindingList({ findings }: { findings: Finding[] }) {
  if (findings.length === 0) return null;
  return (
    <ul className="lines">
      {findings.map((finding, i) => (
        <li key={i} className="hang">
          <span>
            <Tag alarm={finding.severity === "blocker"} still dim={finding.severity === "minor"}>
              {finding.severity}
            </Tag>
          </span>
          <span>
            {finding.file ? <span className="lbl">{finding.file}</span> : null}
            {finding.comment}
            {finding.shows === undefined ? null : (
              <span className="shows">
                <span className="lbl">What shows it</span>
                {finding.shows}
              </span>
            )}
            {finding.against === "neither" && <span className="shows">The reviewer says that your request does not ask for this.</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** What the reviewer said about a draft that landed. What it made more of than a minor point is for the owner to judge, and is said to be. */
function LetThrough({ findings, remarks: left = 0 }: { findings: Finding[]; remarks?: number | undefined }) {
  return (
    <div className="review">
      <p className="review-head">
        {left > 0 ? (
          <>
            <Tag>Let through by the reviewer</Tag> with {plural(left, "remark")} for you to judge
          </>
        ) : (
          <>
            <Tag>Approved by the reviewer</Tag> {findings.length > 0 ? `with ${plural(findings.length, "note")}` : ""}
          </>
        )}
      </p>
      {left > 0 && (
        <p className="prose sm">
          {left === 1 ? "It did" : "They did"} not hold the work up. {left === 1 ? "It is" : "They are"} what the reviewer suspects and did not show, would like the tests to hold as well, or asks for beyond your request.
        </p>
      )}
      <FindingList findings={findings} />
    </div>
  );
}

/** What the reviewer said about a draft it sent back, and whether a later draft put it right. */
function Review({ draft, outcome, author = "its developer" }: { draft: Pick<Draft, "n" | "sentBackBy" | "findings">; outcome?: string | undefined; author?: string }) {
  return (
    <div className="review">
      <p className="review-head">
        {draft.sentBackBy === "harness"
          ? `The harness sent draft ${draft.n} back to ${author} before any review`
          : draft.sentBackBy === "tests"
            ? `The reviewer had nothing that holds draft ${draft.n} up, and the harness sent it back: the tests fail for its own test files`
            : `The reviewer sent draft ${draft.n} back`}{" "}
        {outcome !== undefined && <Tag dim>{outcome}</Tag>}
      </p>
      <FindingList findings={draft.findings} />
    </div>
  );
}

const TASK_STATE: Record<TaskView["state"], string> = {
  waiting: "Not started",
  writing: "Being written",
  in_trial: "Being tried at a desk",
  in_review: "With the reviewer",
  reworking: "Being reworked",
  landed: "Reviewed and in place",
};

function Task({ task, liveText, writing, over }: { task: TaskView; liveText: Map<string, LiveText>; writing: RunDocument["writing"]; over: boolean }) {
  const latest = task.drafts.at(-1);
  const earlier = task.drafts.slice(0, -1);
  const busy = writing.find((w) => w.kind === "change_set" && w.subject === task.id);
  const reviewing = writing.find((w) => w.kind === "review" && w.subject === task.id);
  const stance: Stance = task.state === "landed" || over ? "done" : task.state === "writing" || task.state === "reworking" ? "work" : "wait";
  return (
    <article className="task" id={`task-${task.id}`} aria-labelledby={`task-${task.id}-title`}>
      <div className="task-head">
        <Robot seat={SEAT[task.ink]} stance={stance} />
        <div className="pnl-names">
          <h3 className="task-title" id={`task-${task.id}-title`}>
            {task.id !== ONE_TASK && <span className="tag id">{task.id}</span>}
            {task.title}
          </h3>
          <p className="pnl-by">
            <span className="lbl">{task.agent ? WHO[task.ink] : "Not assigned yet"}</span>
            {TASK_STATE[task.state]}
          </p>
          {task.files.length > 0 && (
            <p className="pnl-by">
              <Labelled name="Files">
                <span className="path">{task.files.join(", ")}</span>
              </Labelled>
            </p>
          )}
        </div>
      </div>

      {task.reopened.length > 0 && (
        <div className="review">
          <p className="review-head">{task.state === "landed" ? "A failed test run sent this back. The draft below is the fix." : "Sent back by a failed test run"}</p>
          <ul className="lines">
            {(task.reopened.at(-1) ?? []).map((reason, i) => (
              <li key={i}>{reason}</li>
            ))}
          </ul>
        </div>
      )}

      {latest && (
        <div className="arrive" key={latest.seq}>
          <p className="prose" style={{ marginTop: 12 }}>
            {task.drafts.length > 1 ? <span className="lbl">Draft {latest.n}</span> : null}
            {latest.summary}
          </p>
          <DraftBody draft={latest} />
          {latest.trial && <Trial trial={latest.trial} n={latest.n} />}
        </div>
      )}
      {busy && <Writing ink={busy.ink} live={liveText.get(busy.agent)} what={latest ? "another draft" : "the first draft"} />}
      {reviewing && <Writing ink="rv" live={liveText.get(reviewing.agent)} what="a review of this draft" />}

      {latest?.verdict === "sent_back" && <Review draft={latest} />}
      {latest?.verdict === "approved" && task.state === "landed" && <LetThrough findings={latest.findings} remarks={latest.remarks} />}

      {earlier.length > 0 && (
        <details className="more">
          <summary>
            <span className="fold-mark" aria-hidden="true" />
            {plural(earlier.length, "earlier draft")}
          </summary>
          <div className="more-in">
            {earlier.map((draft) => (
              <div key={draft.seq}>
                <p className="prose" style={{ marginTop: 12 }}>
                  <span className="lbl">Draft {draft.n}</span>
                  {draft.summary}
                </p>
                <DraftBody draft={draft} />
                {draft.trial && <Trial trial={draft.trial} n={draft.n} />}
                {draft.verdict === "sent_back" && <Review draft={draft} outcome={outcomeOf(draft, task.drafts)} />}
              </div>
            ))}
          </div>
        </details>
      )}
    </article>
  );
}

/** How many tests a list of them names. */
const testCount = (tests: readonly OutdatedTests[]): number => tests.reduce((sum, one) => sum + one.tests.length, 0);

/** Tests the project already had that somebody on the team says the requirements make untrue: the criterion, the tests, and why. */
function OutdatedList({ tests, label }: { tests: readonly OutdatedTests[]; label: string }) {
  return (
    <ul className="lines" aria-label={label}>
      {tests.map((one, i) => (
        <li key={i} className="hang">
          <span>
            <span className="tag id">{one.criterion}</span>
          </span>
          <span>
            {one.tests.map((test) => `"${test}"`).join(", ")}
            <br />
            <span className="prose sm">{one.why}</span>
            <br />
            <Labelled name="File">
              <span className="path">{one.file}</span>
            </Labelled>
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The tests the project has now that this work would change, listed with the plan. A test that is changed holds
 * the work to something else than it did, so the owner reads which ones, and why, before saying yes.
 */
function PlanChangesTests({ doc }: { doc: RunDocument }): ReactNode {
  const tests = testsThePlanChanges(doc);
  if (tests.length === 0) return null;
  const count = testCount(tests);
  const it = count === 1 ? "it" : "them";
  return (
    <div className="arrive">
      <h3 className="sub">Tests you have that this changes</h3>
      <p className="prose">
        What you asked for contradicts {plural(count, "test")} the project has now.{" "}
        {doc.team?.size === "small" ? `The developer changes ${it} with the code` : `QA brings ${it} up to date before the code is written, without seeing any of it`}
        {doc.without?.includes("reviewer") === true ? "." : ", and the reviewer holds the change to the criterion."}
      </p>
      <OutdatedList tests={tests} label="Tests this changes" />
    </div>
  );
}

/** What the harness found when it ran a changed test file where nothing else has been changed. A test that holds the change fails there. */
function UpdateSeal({ trial }: { trial: UpdateTrial }) {
  const found =
    trial.found === "fails" ? "fails on the project as it was, as it should" : trial.found === "passes" ? "passes on the project as it was, so it shows nothing new" : "came to no answer on the project as it was";
  return (
    <div className="seal arrive">
      <span className="ic ink" aria-hidden="true" style={{ backgroundPosition: trial.found === "fails" ? "-144px 0" : "-180px 0" }} />
      <span className="seal-big">
        {trial.file.slice(trial.file.lastIndexOf("/") + 1)} {found}
      </span>
      <span className="seal-small">
        {trial.command} / {(trial.durationMs / 1000).toFixed(1)} s / run by the harness on a copy of the project from before the run, with only {trial.along === undefined ? "this file" : `this file and ${trial.along.join(", ")}`} changed
        {trial.isolated === undefined ? "" : trial.isolated ? ", shut in a sandbox with no network" : ", not isolated from this machine"}
      </span>
      <details className="more">
        <summary>
          <span className="fold-mark" aria-hidden="true" />
          What the tests printed
        </summary>
        <pre className="code plain wrap" tabIndex={0}>{trial.output.replace(/\u001b\[[0-9;]*m/g, "").trim() || "(nothing)"}</pre>
      </details>
    </div>
  );
}

/** One version of QA's change to the project's own tests: what each test expects now, the change itself, and what was left alone. */
function UpdateBody({ draft }: { draft: UpdateDraft }) {
  return (
    <>
      {draft.changed.length > 0 && (
        <ul className="lines" aria-label="Tests changed">
          {draft.changed.map((one, i) => (
            <li key={i} className="hang">
              <span>
                <span className="tag id">{one.criterion}</span>
              </span>
              <span>
                &quot;{one.test}&quot;
                <br />
                <span className="prose sm">{one.change}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      <DraftBody draft={{ edits: draft.edits, files: [], deletes: draft.deletes }} />
      {draft.stands.length > 0 && (
        <>
          <p className="prose sm" style={{ marginTop: 12 }}>
            QA left {draft.stands.length === 1 ? "this one as it is" : "these as they are"}, because nothing in the requirements contradicts {draft.stands.length === 1 ? "it" : "them"}:
          </p>
          <ul className="lines" aria-label="Tests left as they are">
            {draft.stands.map((one, i) => (
              <li key={i} className="hang">
                <span aria-hidden="true">-</span>
                <span>
                  &quot;{one.test}&quot;
                  <br />
                  <span className="prose sm">{one.why}</span>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {draft.trials.map((trial) => (
        <UpdateSeal key={trial.seq} trial={trial} />
      ))}
    </>
  );
}

const UPDATE_STATE: Record<TestUpdate["state"], string> = {
  writing: "Being brought up to date",
  in_trial: "Being tried on the project as it was",
  in_review: "With the reviewer",
  reworking: "Being reworked",
  landed: "Reviewed and in place",
  left: "Left as they are",
};

/** Tests the project already had and the requirements make untrue: who found that, what QA changed, what the harness saw, and what the reviewer said. */
function OwnTests({ update, doc, liveText, writing }: { update: TestUpdate; doc: RunDocument; liveText: Map<string, LiveText>; writing: RunDocument["writing"] }) {
  const headId = useId();
  const latest = update.drafts.at(-1);
  const earlier = update.drafts.slice(0, -1);
  const busy = writing.find((w) => w.kind === "test_update");
  const reviewing = writing.find((w) => w.kind === "review" && w.subject === PROJECT_TESTS);
  const read = doc.without?.includes("reviewer") !== true;
  return (
    <article className="task arrive" aria-labelledby={headId}>
      <h3 className="task-title" id={headId}>
        Tests you already had
      </h3>
      <p className="pnl-by">
        <span className="lbl">QA</span>
        {update.state === "landed" && !read ? "In place" : UPDATE_STATE[update.state]}
      </p>
      <p className="prose" style={{ marginTop: 12 }}>
        {update.by === "architect"
          ? "Before any code was written, the architect found that what you asked for contradicts tests the project has."
          : "Once the tests had failed, the tech lead found that what you asked for contradicts tests the project has, and not that the code was wrong."}
      </p>
      {/* Which ones, for as long as QA has not said what it did with each. The tech lead's are in the verdict above. */}
      {latest === undefined && update.by === "architect" && <OutdatedList tests={update.named} label="Tests said to be out of date" />}
      {latest && (
        <div className="arrive" key={latest.seq}>
          {update.drafts.length > 1 && (
            <p className="prose" style={{ marginTop: 12 }}>
              <span className="lbl">Draft {latest.n}</span>
            </p>
          )}
          <UpdateBody draft={latest} />
        </div>
      )}
      {busy && <Writing ink="qa" live={liveText.get(busy.agent)} what={latest ? "another draft" : "what they should expect now"} />}
      {reviewing && <Writing ink="rv" live={liveText.get(reviewing.agent)} what="a review of this change" />}
      {latest?.verdict === "sent_back" && <Review draft={latest} author="QA" />}
      {latest?.verdict === "approved" && update.state === "landed" && <LetThrough findings={latest.findings} />}
      {earlier.length > 0 && (
        <details className="more">
          <summary>
            <span className="fold-mark" aria-hidden="true" />
            {plural(earlier.length, "earlier draft")}
          </summary>
          <div className="more-in">
            {earlier.map((draft) => (
              <div key={draft.seq}>
                <p className="prose" style={{ marginTop: 12 }}>
                  <span className="lbl">Draft {draft.n}</span>
                </p>
                <UpdateBody draft={draft} />
                {draft.verdict === "sent_back" && <Review draft={draft} outcome={outcomeOf(draft, update.drafts)} author="QA" />}
              </div>
            ))}
          </div>
        </details>
      )}
    </article>
  );
}

/** One run of the tests by the harness. The double border says nobody's word was taken for it. */
function Seal({ run, n }: { run: TestRun; n: number }) {
  const held = isHeld(run.start);
  const short = missing(run.start);
  return (
    <div className="seal arrive">
      <span className="ic ink" aria-hidden="true" style={{ backgroundPosition: run.passed ? "-144px 0" : "-180px 0" }} />
      <span className="seal-big">
        Test run {n}: {held ? "passed as the work has the tests started, and failed as they were started before" : short !== undefined ? `passed, and ${short}` : run.passed ? "passed" : run.timedOut ? "ran out of time" : "failed"}
      </span>
      <span className="seal-small">
        {run.command} / {(run.durationMs / 1000).toFixed(1)} s / run by the harness
        {run.isolated === undefined ? "" : run.isolated ? ", shut in a sandbox with no network" : ", not isolated from this machine"}
        {run.start !== undefined && <Anew start={run.start} />}
        {run.unrun !== undefined && `${run.start === undefined ? "." : ""} ${unrunSaid(run.unrun)}`}
        {run.held !== undefined && `${run.start === undefined ? "." : ""} ${heldSaid(run.held)}`}
      </span>
      {held && (
        <details className="more">
          <summary>
            <span className="fold-mark" aria-hidden="true" />
            What the tests printed, started as before
          </summary>
          <pre className="code plain wrap" tabIndex={0}>{(run.start?.before?.output ?? "").replace(/\u001b\[[0-9;]*m/g, "").trim() || "(nothing)"}</pre>
        </details>
      )}
      <details className="more">
        <summary>
          <span className="fold-mark" aria-hidden="true" />
          What the tests printed
        </summary>
        {/* Test runners colour their output with control codes, which are noise on a page. */}
        <pre className="code plain wrap" tabIndex={0}>{run.output.replace(/\u001b\[[0-9;]*m/g, "").trim() || "(nothing)"}</pre>
      </details>
    </div>
  );
}

/**
 * The commits the harness made for the run's work, one for each task that landed and one for the tests. They
 * are the harness's own record, on a branch kept beside the project, so they wear the double border.
 */
function Commits({ doc }: { doc: RunDocument }): ReactNode {
  if (doc.commits.length === 0) return null;
  const branch = doc.commits.at(-1)?.branch ?? "";
  return (
    <div className="seal arrive">
      <span className="ic ink" aria-hidden="true" style={{ backgroundPosition: "-144px 0" }} />
      <span className="seal-big">{plural(doc.commits.length, "commit")} recorded</span>
      <span className="seal-small">
        by the harness as each piece of work landed, on the branch <span className="path">{branch}</span>, kept beside the project
      </span>
      <ul className="lines" aria-label="The commits, oldest first">
        {doc.commits.map((commit) => (
          <li key={commit.seq} className="hang">
            <span className="path">{commit.sha.slice(0, 7)}</span>
            <span>{commit.message}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

interface OfferProps {
  runId: string;
  doc: RunDocument;
  /** The run as the server lists it. Absent on a page with no server. */
  summary: RunSummary | undefined;
  /** Whether pull requests are on, and where. Null where the app opens none. */
  github: GithubView | null;
  /** The run is over and the page shows its end, so its work can be offered. */
  canAct: boolean;
  /** The page shows the run's end and not an earlier moment of it. */
  atEnd: boolean;
  onOpened: () => void;
}

/**
 * A finished run's work, offered back to where its project came from. One key pushes the run's branch to the
 * repository and opens a draft pull request, and it asks first: this is the one way a run's commits ever leave
 * the machine, and it cannot be taken back from here. Until then the page says whether it can be done, and why
 * not when it cannot, in the server's words.
 */
function Offer({ runId, doc, summary, github, canAct, atEnd, onOpened }: OfferProps): ReactNode {
  const [standing, setStanding] = useState<OfferStanding | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** What the press just had opened, shown before the run's log has been read again. */
  const [result, setResult] = useState<RunSummary["pullRequest"]>(undefined);
  const link = useRef<HTMLAnchorElement>(null);
  const said = useRef<HTMLParagraphElement>(null);
  const opened = atEnd ? (doc.pullRequest ?? result ?? summary?.pullRequest) : doc.pullRequest;
  const repo = summary?.repo;
  const asks = canAct && opened === undefined && repo !== undefined && github !== null;
  const settings = github === null ? "" : `${github.on}|${github.repos.join(",")}`;
  useEffect(() => {
    if (!asks) return;
    let current = true;
    void getOffer(runId).then(
      (found) => current && setStanding(found),
      () => current && setStanding(null),
    );
    return () => {
      current = false;
    };
  }, [runId, asks, settings]);
  // The key that was pressed is gone once the draft is open. Focus goes to what took its place.
  useEffect(() => {
    if (result !== undefined) (link.current ?? said.current)?.focus({ preventScroll: true });
  }, [result]);

  if (opened !== undefined) {
    // Only an address on GitHub is made a link. The log is read as it is, whoever wrote in it.
    const safe = /^https:\/\/github\.com\/[^\s]+$/.test(opened.url);
    return (
      <div className="seal arrive">
        <span className="ic ink" aria-hidden="true" style={{ backgroundPosition: "-144px 0" }} />
        <span className="seal-big">{opened.updated === true ? "Pushed to the draft" : opened.draft ? "Draft pull request opened" : "Pull request opened"}</span>
        <span className="seal-small">
          {opened.updated === true ? "pull request" : "number"} {opened.number} on <span className="path">{opened.repo}</span>, when you pressed for it. Nothing is merged.
        </span>
        <p className="lines" ref={said} tabIndex={-1}>
          {safe ? (
            <a href={opened.url} rel="noreferrer" ref={link}>
              Open it on GitHub
            </a>
          ) : (
            <span className="path">{opened.url}</span>
          )}
        </p>
      </div>
    );
  }
  if (!asks || standing === null) return null;
  if (!standing.can) {
    return (
      <p className="hint" style={{ marginTop: 12 }}>
        <Labelled name="Pull request">
          {standing.why} {github !== null && (!github.on || !github.repos.some((kept) => kept.toLowerCase() === repo.toLowerCase())) && <a href="#settings">Open Settings</a>}
        </Labelled>
      </p>
    );
  }
  const open = async (): Promise<void> => {
    setError("");
    setBusy(true);
    try {
      const after = await openPullRequest(runId);
      setAsking(false);
      setResult(after.pullRequest);
      onOpened();
    } catch (problem) {
      // The key that was pressed keeps the focus, and what went wrong is said aloud from where it is written.
      setError(problem instanceof ApiError ? problem.message : "That did not go through. Try again.");
    }
    setBusy(false);
  };
  const pushTo = standing.pushTo;
  return (
    <div className="pull">
      <h3 className="sub">{pushTo === undefined ? "A draft pull request" : "Back to the draft"}</h3>
      <p className="prose">
        {pushTo === undefined ? (
          <>
            This run's {plural(standing.commits, "commit")} can be opened as a draft pull request on <span className="path">{standing.repo}</span>, the repository it worked on.
          </>
        ) : (
          <>
            This run's {plural(standing.commits, "commit")} can be pushed to pull request {pushTo.number} on <span className="path">{standing.repo}</span>, the draft it answers.
          </>
        )}
      </p>
      <div className="keys">
        <AskFirst
          asking={asking}
          onAsking={(open) => {
            setError("");
            setAsking(open);
          }}
          onYes={() => void open()}
          ask={pushTo === undefined ? "Open a draft pull request" : "Push to the draft"}
          yes={pushTo === undefined ? (busy ? "Pushing and opening it" : "Yes, push and open it") : busy ? "Pushing" : `Yes, push ${standing.commits === 1 ? "it" : "them"}`}
          keep="Not now"
          busy={busy}
        />
      </div>
      {asking && pushTo === undefined && (
        <p className="hint">
          This pushes the branch <span className="path">{standing.branch}</span> to github.com/{standing.repo}, where everyone who can see that repository can read it,
          and opens a draft pull request there. {standing.says === undefined ? "" : `${standing.says} `}Nothing is merged. It cannot be taken back from here: closing the draft and
          deleting the branch are done on GitHub.
        </p>
      )}
      {asking && pushTo !== undefined && (
        <p className="hint">
          This pushes {standing.commits === 1 ? "the commit" : `the ${standing.commits} commits`} to the branch <span className="path">{standing.branch}</span> on github.com/{standing.repo}, on
          top of the draft&apos;s work, where everyone who can see that repository can read {standing.commits === 1 ? "it" : "them"}. {standing.says === undefined ? "" : `${standing.says} `}Nothing is
          forced: if the branch moved on GitHub after this run started from it, nothing is pushed. Nothing is merged, and it cannot be taken back from here.
        </p>
      )}
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

const when = (iso: string): string => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** Who said something on a draft, in words: the reader weighs a passer-by as one. */
function whoSaid(one: SaidOnDraft): string {
  const who = one.bot ? "a bot" : one.writes ? "can write to the repository" : "cannot write to the repository";
  if (one.kind === "review") return `review${one.state === "changes_requested" ? " asking for changes" : one.state === "approved" ? " approving" : ""}, ${who}`;
  if (one.kind === "line") return `on a line, ${who}`;
  return `comment, ${who}`;
}

interface CameBackProps {
  runId: string;
  /** The pull request the run's work is on. */
  pull: { repo: string; number: number; url: string };
  /** Whether pull requests are on. Null where the app reads none. */
  github: GithubView | null;
  onAnswered: (id: string) => void;
}

/**
 * What came back on a run's draft: what people said on it and how its checks stand, read from GitHub on a
 * press. Everything here is someone else's words, shown as text. The owner picks what a new run should answer,
 * and that run starts from the draft's branch with its plan waiting for them.
 */
function CameBack({ runId, pull, github, onAnswered }: CameBackProps): ReactNode {
  const [view, setView] = useState<DraftView | null>(null);
  const [picked, setPicked] = useState<{ said: string[]; failing: string[] }>({ said: [], failing: [] });
  const [note, setNote] = useState("");
  const [reading, setReading] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const noteId = useId();
  const settings = github === null ? "" : `${github.on}|${github.repos.join(",")}`;
  useEffect(() => {
    let current = true;
    void getDraft(runId).then(
      (found) => {
        if (!current) return;
        setView(found);
        setPicked(found.picks);
      },
      () => current && setView(null),
    );
    return () => {
      current = false;
    };
  }, [runId, settings]);
  if (view === null) return null;
  const came = view.reading;

  const read = async (): Promise<void> => {
    setError("");
    setReading(true);
    try {
      const found = await readDraft(runId);
      setView(found);
      setPicked(found.picks);
      setAsking(false);
    } catch (problem) {
      setError(problem instanceof ApiError ? problem.message : "That did not go through. Try again.");
    }
    setReading(false);
  };
  const answer = async (): Promise<void> => {
    setError("");
    setBusy(true);
    try {
      const started = await answerDraft(runId, { ...picked, note });
      onAnswered(started.id);
    } catch (problem) {
      setError(problem instanceof ApiError ? problem.message : "That did not go through. Try again.");
      setBusy(false);
    }
  };
  const pick = (kind: "said" | "failing", id: string, on: boolean): void => {
    setError("");
    setPicked((now) => ({ ...now, [kind]: on ? [...now[kind], id] : now[kind].filter((one) => one !== id) }));
  };
  const canAnswer = came !== null && came.state === "open" && view.noAnswer === undefined && (came.said.length > 0 || came.failing.length > 0);
  // Where nothing can be answered from this run, there is nothing to pick: the names are only names.
  const picker = (kind: "said" | "failing", id: string, name: string): ReactNode =>
    canAnswer ? (
      <label className="check">
        <input type="checkbox" checked={picked[kind].includes(id)} disabled={busy} onChange={(event) => pick(kind, id, event.target.checked)} />
        <span className="path">{name}</span>
      </label>
    ) : (
      <span className="path">{name}</span>
    );
  const taken = (id: string): ReactNode =>
    view.answered[id] === undefined ? null : (
      <p className="hint came-taken">
        {view.answered[id] === runId ? "This run took it up." : <>Taken up by <a href={`#run-${view.answered[id]}`}>a run that answered it</a>.</>}
      </p>
    );
  const count = picked.said.length + picked.failing.length;
  const checksLine = (found: NonNullable<DraftView["reading"]>): string => {
    const parts = [
      found.failing.length > 0 ? `${plural(found.failing.length, "check")} did not pass` : "",
      found.pending.length > 0 ? `${plural(found.pending.length, "check")} ${found.pending.length === 1 ? "was" : "were"} still going` : "",
      found.passing > 0 ? `${number(found.passing)} passed` : "",
    ].filter((part) => part !== "");
    return parts.length === 0 ? "No checks had reported on its latest commit." : `On its latest commit, ${parts.join(", ")}.`;
  };

  return (
    <div className="pull came">
      <h3 className="sub">What came back</h3>
      {came === null ? (
        <p className="prose">
          The reviews, comments and checks on pull request {pull.number} are read from GitHub when you press for it. Reading writes nothing there.
        </p>
      ) : (
        <p className="prose">
          Read {when(came.at)}. Pull request {came.number} was {came.state === "open" ? (came.draft ? "open, as a draft" : "open") : came.state}. {checksLine(came)}
        </p>
      )}
      {view.noRead !== undefined ? (
        <p className="hint">
          <Labelled name="Reading">
            {view.noRead} {github !== null && !github.on && <a href="#settings">Open Settings</a>}
          </Labelled>
        </p>
      ) : (
        <div className="keys">
          <Key type="button" className="btn" busy={reading} onClick={() => void read()}>
            {reading ? "Reading" : came === null ? "Read what came back" : "Read it again"}
          </Key>
        </div>
      )}
      {came !== null && (
        <>
          {came.unread.map((line) => (
            <p className="warn" key={line}>
              {line}
            </p>
          ))}
          {came.failing.length > 0 && (
            <>
              <h4 className="told">Checks that did not pass</h4>
              <ul className="tidy came-list">
                {came.failing.map((check: FailedCheck) => (
                  <li key={check.id}>
                    {picker("failing", check.id, check.name)}
                    <span className="lbl">{check.conclusion.replaceAll("_", " ")}</span>
                    {check.summary !== "" && <pre className="code plain wrap">{check.summary}</pre>}
                    {check.notes.length > 0 && (
                      <ul className="came-notes">
                        {check.notes.map((one, i) => (
                          <li key={i}>
                            <span className="path">
                              {one.path}
                              {one.line > 0 ? `, line ${one.line}` : ""}
                            </span>
                            : {one.message}
                          </li>
                        ))}
                      </ul>
                    )}
                    {check.log !== undefined && (
                      <details className="more">
                        <summary>
                          <span className="fold-mark" aria-hidden="true" />
                          The end of what it printed
                        </summary>
                        <pre className="code plain wrap" tabIndex={0}>
                          {check.log}
                        </pre>
                      </details>
                    )}
                    {taken(check.id)}
                  </li>
                ))}
              </ul>
            </>
          )}
          {came.said.length > 0 && (
            <>
              <h4 className="told">What was said</h4>
              <ul className="tidy came-list">
                {came.said.map((one: SaidOnDraft) => (
                  <li key={one.id}>
                    {picker("said", one.id, one.author)}
                    <span className="lbl">{whoSaid(one)}</span>
                    {one.kind === "line" && (
                      <p className="came-where">
                        <span className="path">
                          {one.path ?? "a file"}
                          {one.line === undefined ? "" : `, line ${one.line}`}
                        </span>
                        {one.outdated === true ? ", as the file was before" : ""}
                      </p>
                    )}
                    <pre className="code plain wrap">{one.body}</pre>
                    {taken(one.id)}
                  </li>
                ))}
              </ul>
            </>
          )}
          {came.said.length === 0 && came.failing.length === 0 && <p className="prose">Nobody had said anything on it, and no check had failed.</p>}
          {canAnswer && (
            <>
              <div className="fld">
                <label htmlFor={noteId}>What you add, in your own words</label>
                <p className="hint" id={`${noteId}-hint`}>
                  Optional. The team reads what you picked as other people&apos;s words, and this as yours.
                </p>
                <textarea id={noteId} aria-describedby={`${noteId}-hint`} rows={3} maxLength={2000} value={note} disabled={busy} onChange={(event) => setNote(event.target.value)} />
              </div>
              <div className="keys">
                <AskFirst
                  asking={asking}
                  onAsking={(open) => {
                    setError("");
                    setAsking(open);
                  }}
                  onYes={() => void answer()}
                  ask={count === 0 ? "Answer in a new run" : `Answer ${count === 1 ? "it" : `these ${count}`} in a new run`}
                  yes={busy ? "Starting it" : "Yes, start it"}
                  keep="Not now"
                  busy={busy}
                />
              </div>
              {asking && (
                <p className="hint">
                  This starts a run on github.com/{came.repo} from the draft&apos;s branch as it was read, with what you picked as its request. If it is too much for one agent, its plan waits for
                  your approval. Nothing goes to GitHub until you press to push its work.
                </p>
              )}
            </>
          )}
          {view.noAnswer !== undefined && came.state === "open" && (
            <p className="hint">
              <Labelled name="Answering">
                {view.noAnswer.why} {view.noAnswer.run !== undefined && <a href={`#run-${view.noAnswer.run}`}>Open that run</a>}
              </Labelled>
            </p>
          )}
        </>
      )}
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

interface ApprovalProps {
  doc: RunDocument;
  runId: string;
  canAct: boolean;
  /** Whether the reason for sending the plan back is being asked for. The team's display can open it too. */
  asking: boolean;
  setAsking: (asking: boolean) => void;
}

/**
 * What the request asks for that the team said it has no way to do, in the team's own words. It is shown where
 * the owner decides, which is at the plan, and where they read what came of the run, so that work that passed
 * every check is never taken for all that was asked.
 */
function CannotDo({ doc, at }: { doc: RunDocument; at: "requirements" | "plan" | "end" }): ReactNode {
  const items = cannotDo(doc);
  if (items.length === 0) return null;
  const one = items.length === 1;
  const says =
    at === "plan"
      ? `The team says it cannot do ${one ? "one thing" : `${items.length} things`} you asked for. Approving goes ahead without ${one ? "it" : "them"}.`
      : at === "end"
        ? `${one ? "One thing" : `${items.length} things`} you asked for ${one ? "was" : "were"} not done. The team said so before the plan was approved.`
        : `The team says it has no way to do ${one ? "one thing" : `${items.length} things`} you asked for.`;
  return (
    <div className="cannot">
      <p className="notice">{says}</p>
      <ul className="lines" aria-label="What the team says it cannot do">
        {items.map((item, i) => (
          <li key={i} className="hang">
            <span aria-hidden="true">-</span>
            <span>
              {item.asked}
              {item.why.trim() !== "" && (
                <>
                  <br />
                  <span className="prose sm">{item.why}</span>
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Approval({ doc, runId, canAct, asking, setAsking }: ApprovalProps) {
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const noteId = useId();
  const noteRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (asking) noteRef.current?.focus();
  }, [asking]);

  if (doc.approval.state === "signed") {
    return (
      <p className="prose" style={{ marginTop: 15 }}>
        <Tag>{approvedBy(doc.approval.by, doc.approval.via)}</Tag> <span className="lbl">at {clock(doc.approval.at)}</span>
      </p>
    );
  }
  if (doc.approval.state === "declined") {
    return (
      <div style={{ marginTop: 15 }}>
        <p className="prose">
          <Tag>
            Sent back by {doc.approval.by ?? "you"}
            {fromWhere(doc.approval.via)}
          </Tag>{" "}
          <span className="lbl">at {clock(doc.approval.at)}</span>
        </p>
        {doc.approval.note && <p className="quote">{doc.approval.note}</p>}
      </div>
    );
  }
  if (doc.approval.state !== "waiting") return null;
  if (!canAct) {
    return (
      <p className="prose sm" style={{ marginTop: 15 }}>
        The plan was waiting for an answer at this point.
      </p>
    );
  }

  const opens = testCount(testsThePlanChanges(doc));
  const send = async (approved: boolean): Promise<void> => {
    if (!approved && note.trim() === "") {
      setError("Say what should change, so the team knows why.");
      noteRef.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    try {
      await decide(runId, approved, approved ? undefined : note.trim());
    } catch (problem) {
      setError(problem instanceof ApiError ? problem.message : "That did not go through. Try again.");
      setBusy(false);
    }
  };

  return (
    <div className="sign arrive" role="group" aria-label="Your answer to the plan">
      <p className="sign-call alarm">The plan needs you</p>
      <div className="sign-in">
        <CannotDo doc={doc} at="plan" />
        {doc.team?.size === "small" ? (
          // What a yes agrees to on a small job, said where the yes is given.
          <p className="prose">
            Nothing is written until you approve. This is a small job, so approving gives it to one developer, who writes the change and its tests, and
            a reviewer who reads both. No tester who has not seen the code writes tests for it.{opens > 0 && ` It also lets the developer change the ${plural(opens, "test")} listed above.`} To have
            the whole team on it, send the plan back and start the run again with the whole team chosen.
          </p>
        ) : (
          <p className="prose">
            Nothing is written until you approve. Approving lets the developers start on the tasks above{opens > 0 && `, and lets QA change the ${plural(opens, "test")} listed above`}. Sending the plan back
            ends this run and changes nothing.
          </p>
        )}
        {asking ? (
          <form
            className="fld"
            onSubmit={(event) => {
              event.preventDefault();
              void send(false);
            }}
          >
            <label htmlFor={noteId}>What should change?</label>
            <p className="hint" id={`${noteId}-hint`}>
              The run keeps this as the reason the plan was sent back.
            </p>
            <textarea
              id={noteId}
              ref={noteRef}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              aria-describedby={`${noteId}-hint${error ? ` ${noteId}-error` : ""}`}
              aria-invalid={error !== ""}
            />
            {error && (
              <p className="err" id={`${noteId}-error`} role="alert">
                {error}
              </p>
            )}
            <div className="keys end">
              <Key type="submit" className="btn on" busy={busy}>
                Send the plan back
              </Key>
              <Key type="button" className="btn" onClick={() => setAsking(false)} busy={busy}>
                Keep reading
              </Key>
            </div>
          </form>
        ) : (
          <>
            <div className="keys">
              <Key type="button" className="btn on" onClick={() => void send(true)} busy={busy}>
                Approve
              </Key>
              <Key type="button" className="btn" onClick={() => setAsking(true)} busy={busy}>
                Send back
              </Key>
            </div>
            {error && (
              <p className="err" role="alert">
                {error}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}

const STAGE_WORDS: Record<StageState, string> = { pending: "Not started", running: "In progress", done: "Done", skipped: "Skipped" };

/** What stands at the right of a part's head: nothing before it starts, lit while it is written, half lit once it is done. */
function stageTag(state: StageState, running = "Writing"): ReactNode {
  if (state === "running") {
    return (
      <Tag>
        {running}
        <span className="dots" aria-hidden="true" />
      </Tag>
    );
  }
  if (state === "done") return <Tag dim>Done</Tag>;
  if (state === "skipped") return <Tag dim>Skipped</Tag>;
  return undefined;
}

interface Chip {
  href: string;
  name: string;
  state: StageState | "gate";
  says: string;
}

/** The parts of the run in order, each lit as far as it has come. They are links to the parts. */
function Track({ chips }: { chips: Chip[] }) {
  return (
    <nav className="track" aria-label="Parts of this run">
      {chips.map((chip) => (
        <a key={chip.href} href={chip.href} onClick={jumpTo} className={chip.state === "gate" ? "s-running alarm" : `s-${chip.state}`} aria-label={`${chip.name}: ${chip.says}`}>
          {chip.name}
          {chip.state === "running" && <span className="dots" aria-hidden="true" />}
        </a>
      ))}
    </nav>
  );
}

function FinalChanges({ runId, when }: { runId: string; when: number }) {
  const [changes, setChanges] = useState<FileChange[] | null>(null);
  useEffect(() => {
    let current = true;
    void getChanges(runId).then(
      (found) => current && setChanges(found),
      () => current && setChanges([]),
    );
    return () => {
      current = false;
    };
  }, [runId, when]);
  if (!changes || changes.length === 0) return null;
  return (
    <details className="more">
      <summary>
        <span className="fold-mark" aria-hidden="true" />
        Everything that changed
        <span className="lbl">{plural(changes.length, "file")}, compared with the copy the run started from</span>
      </summary>
      <div>
        {changes.map((change) => (
          <figure className="file" key={change.path}>
            <figcaption>
              <Labelled name={change.change}>
                <span className="path">{change.path}</span>
              </Labelled>
            </figcaption>
            <DiffLines
              lines={change.diff.split("\n").map((line) => (line.startsWith("@@") ? { sign: "@", text: line } : { sign: line.charAt(0) || " ", text: line.slice(1) }))}
            />
          </figure>
        ))}
      </div>
    </details>
  );
}

/** What picking the run up will do, said before the person decides: it depends on what ended the run. */
function continueSays(cause: EndCause | undefined): string {
  const kept = "Everything that was finished is kept.";
  switch (cause?.kind) {
    case "budget":
      return cause.limit === "calls"
        ? `The run used all of its model calls. Continuing gives it as many again as it started with. ${kept}`
        : cause.limit === "tokens"
          ? `The run used all of its tokens. Continuing gives it another allowance, within what is left of today. ${kept}`
          : `The run reached its spending limit. Continuing gives it the same amount again. ${kept}`;
    case "attempts":
      return `Continuing gives the agent a fresh set of tries at the answer it could not get right. ${kept}`;
    case "review":
      return `Continuing gives ${workWords(cause.taskId)} more rounds between ${cause.taskId === PROJECT_TESTS ? "QA" : "its developer"} and the reviewer. ${kept}`;
    case "tests":
      return `Continuing gives the team more rounds to fix what the tests found. ${kept}`;
    case "security":
      return `Continuing asks for the security review again. The code is not changed first, so say in the note why it should pass, or start again. ${kept}`;
    case "provider":
      return `Continuing makes the call that failed again, and goes on from there. ${kept}`;
    default:
      return `Continuing picks the run up where its log ends. ${kept} A reply that was being written when it stopped is asked for again.`;
  }
}

interface StoppedProps {
  id: string;
  doc: RunDocument;
  /** The log ends without an ending: the app stopped under the run. */
  cut: boolean;
  /** What the server says can be done to the run. Absent while it has not said, and on a page with no server. */
  summary: RunSummary | undefined;
  onContinued: () => void;
}

/**
 * A run that stopped short: why, the two things a person can do about it, and, when one of them cannot be done,
 * the reason. It is the first thing on the run's page, above the team's display.
 */
/**
 * The tools the run's agents are waiting to use. Each is shown with exactly what would be sent to it, and takes
 * one of two answers. Nothing here is decided for the person: no answer is the default, and neither key is the
 * louder one for any reason but that allowing is what the agent asked for.
 */
function ToolAsks({ runId, asks, onAnswered }: { runId: string; asks: readonly ToolAsk[]; onAnswered: () => void }): ReactNode {
  const id = useId();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState<{ ask: string; text: string } | undefined>();
  const answer = async (ask: ToolAsk, allowed: boolean): Promise<void> => {
    setBusy(ask.id);
    setError(undefined);
    try {
      await answerTool(runId, ask.id, allowed);
      // The box goes once the run has written the answer down. Focus goes where the caller says, not to the top of the page.
      onAnswered();
    } catch (problem) {
      setError({ ask: ask.id, text: problem instanceof ApiError ? problem.message : "That did not go through. Try again." });
    }
    setBusy("");
  };
  return (
    <>
      {asks.map((ask) => (
        <section className="sign arrive" key={ask.id} aria-labelledby={`${id}-${ask.id}`}>
          <h2 className="sign-call alarm" id={`${id}-${ask.id}`}>
            {WHO[ask.ink]} wants to use a tool
          </h2>
          <div className="sign-in">
            <p className="ask-what">
              The tool <span className="path">{ask.tool}</span>, on the server <span className="path">{ask.server}</span>. You asked to be asked about it first. This is what would be sent to it:
            </p>
            <pre className="code ask-sent" tabIndex={0} aria-label={`What would be sent to ${ask.tool}`}>
              {ask.arguments}
            </pre>
            <p className="prose">Nothing is sent until you allow it. If you say no, the agent is told so and goes on without the tool.</p>
            {error?.ask === ask.id && (
              <p className="err" role="alert">
                {error.text}
              </p>
            )}
            <div className="keys">
              <Key type="button" className="btn on" onClick={() => void answer(ask, true)} busy={busy !== ""}>
                {busy === ask.id ? "Sending" : "Allow this once"}
              </Key>
              <Key type="button" className="btn" onClick={() => void answer(ask, false)} busy={busy !== ""}>
                Do not allow
              </Key>
            </div>
          </div>
        </section>
      ))}
    </>
  );
}

function Stopped({ id, doc, cut, summary, onContinued }: StoppedProps) {
  const [mode, setMode] = useState<"idle" | "continue" | "again">("idle");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The run was told to go on and its log has not said so yet. Nothing here should be pressed a second time.
  const [goingOn, setGoingOn] = useState(false);
  const headId = useId();
  const noteId = useId();
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const againRef = useRef<HTMLButtonElement>(null);
  const continueKey = useRef<HTMLButtonElement>(null);
  const restartKey = useRef<HTMLButtonElement>(null);
  const goKey = useRef<HTMLButtonElement>(null);
  const openedBy = useRef<"continue" | "again" | undefined>(undefined);
  useEffect(() => {
    // The note is not needed, so on a touch screen it does not get the focus: that would raise the keyboard over
    // the key the person came for.
    if (mode === "continue") (window.matchMedia("(pointer: coarse)").matches ? goKey : noteRef).current?.focus();
    if (mode === "again") againRef.current?.focus();
    // Put away with Not now, the form gives the keyboard back to the key that opened it.
    if (mode === "idle" && openedBy.current !== undefined) (openedBy.current === "continue" ? continueKey : restartKey).current?.focus();
    openedBy.current = mode === "idle" ? undefined : mode;
  }, [mode]);

  const title = cut ? "The run was interrupted" : doc.status === "escalated" ? "The team stopped and asked for help" : doc.status === "rejected" ? "The plan was sent back" : "The run stopped";
  const why = cut ? "The app stopped while this run was going." : doc.status === "rejected" ? "Sending the plan back ended this run. Nothing was written." : sentence(doc.reason ?? "No reason was recorded.");
  const choices = goingOn ? undefined : stopChoices(summary);
  const canContinue = choices?.canContinue === true;
  const canRestart = choices?.canRestart === true;
  const act = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (problem) {
      setError(problem instanceof ApiError ? problem.message : "That did not go through. Try again.");
    }
    setBusy(false);
  };

  return (
    <section className="stop" aria-labelledby={headId}>
      <h2 id={headId}>{title}</h2>
      <p role="status">{goingOn ? "Picking the run up where it stopped." : why}</p>
      {mode === "continue" && (
        <form
          className="stop-in fld"
          onSubmit={(event) => {
            event.preventDefault();
            void act(async () => {
              await continueRun(id, note.trim() === "" ? undefined : note.trim());
              setGoingOn(true);
              setMode("idle");
              setNote("");
              onContinued();
            });
          }}
        >
          <p className="prose">{continueSays(summary?.cause ?? doc.cause)}</p>
          <label htmlFor={noteId}>Tell the team something first</label>
          <p className="hint" id={`${noteId}-hint`}>
            Not needed. One line, up to 140 characters, that every agent reads from here on.
          </p>
          <textarea id={noteId} ref={noteRef} value={note} maxLength={140} rows={2} style={{ minHeight: 78 }} onChange={(event) => setNote(event.target.value)} aria-describedby={`${noteId}-hint`} />
          <div className="keys end">
            <Key type="submit" className="btn on" ref={goKey} busy={busy}>
              Continue the run
            </Key>
            <Key type="button" className="btn" onClick={() => setMode("idle")} busy={busy}>
              Not now
            </Key>
          </div>
        </form>
      )}
      {mode === "again" && (
        <div className="stop-in">
          <p className="prose">A new run starts from the same request, in a fresh copy of the project. This run stays as it is, for reading.</p>
          <div className="keys end">
            <Key
              type="button"
              className="btn on"
              ref={againRef}
              busy={busy}
              onClick={() =>
                void act(async () => {
                  const started = await startAgain(id);
                  location.hash = `#run-${started.id}`;
                })
              }
            >
              Start the new run
            </Key>
            <Key type="button" className="btn" onClick={() => setMode("idle")} busy={busy}>
              Not now
            </Key>
          </div>
        </div>
      )}
      {mode === "idle" && choices !== undefined && (canContinue || canRestart || choices.newRun) && (
        <div className="stop-in keys">
          {canContinue && (
            <button type="button" className="btn on" ref={continueKey} onClick={() => setMode("continue")}>
              Continue
            </button>
          )}
          {canRestart && (
            <button type="button" className={canContinue ? "btn" : "btn on"} ref={restartKey} onClick={() => setMode("again")}>
              Start again
            </button>
          )}
          {choices.newRun && (
            <a className={canContinue ? "btn" : "btn on"} href="#new">
              New run
            </a>
          )}
        </div>
      )}
      {/* A key that is not there is explained, so that nobody has to wonder where it went. */}
      {mode === "idle" &&
        choices?.says.map((line) => (
          <p className="hint stop-in" key={line}>
            {line}
          </p>
        ))}
      {mode === "idle" && !goingOn && summary !== undefined && <KeepLanded runId={id} summary={summary} />}
      {error && (
        <p className="err stop-in" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/**
 * A run that is over can be filed: the aide is asked, in a conversation of its own, to write what the run showed
 * into the wiki, so that the next run starts knowing it. The person sees the conversation and every page written.
 */
function FileIt({ id, title, canAsk }: { id: string; title: string; canAsk: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ask = async (): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      const chat = await newChat();
      await sayToAide(
        chat.id,
        `File what run ${id} ("${title}") showed into the wiki. Read the run first. Keep what the next run on this project should know: ` +
          `what was asked and what the team decided and why, what was sent back and what fixed it, and anything about the project itself, ` +
          `such as how its tests are run. Change pages that already cover a thing instead of writing a second one, and link the pages to each other.`,
      );
      window.location.hash = `#chat-${chat.id}`;
    } catch (problem) {
      setError(problem instanceof ApiError ? problem.message : "That did not go through. Try again.");
      setBusy(false);
    }
  };
  return (
    <Panel id="sec-keep" title="Keep what this run showed" by="The team is shown its wiki at the start of every run. What is filed there, the next run knows.">
      <p className="prose">
        The aide reads this run and writes what is worth keeping into the wiki: the decisions, what was sent back and why, how the project is tested. You watch it do it, and
        can change any page it writes.
      </p>
      <div className="keys">
        <Key type="button" className="btn" onClick={() => void ask()} busy={busy} disabled={!canAsk}>
          File it in the wiki
        </Key>
        <a className="btn" href="#wiki">
          Open the wiki
        </a>
      </div>
      {!canAsk && <p className="hint">The aide needs a model to do this. Add a model key in Settings.</p>}
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
    </Panel>
  );
}

export function RunView({ id }: { id: string }) {
  const run = useRun(id);
  const { doc } = run;
  const { runs, state, refresh } = useApp();
  const summary = useMemo(() => runs?.find((found) => found.id === id), [runs, id]);
  const nameRef = useRef<HTMLHeadingElement>(null);
  const [stopError, setStopError] = useState("");
  const [asking, setAsking] = useState(false);
  const scrubId = useId();
  const atEnd = run.following || run.position >= run.events.length;
  // Opening a run that is over shows it settled. Things arrive only while you watch.
  const settled = !run.live && run.following && !run.playing;
  // A run whose log stops without an ending was cut off: the app closed, or restarted, while it was going.
  const cut = run.loaded && !run.live && atEnd && (doc.status === "running" || doc.status === "awaiting_approval");
  const over = cut || (doc.status !== "running" && doc.status !== "awaiting_approval");
  const status = cut ? "Interrupted. The app stopped while this run was going. It can be picked up where it stopped." : statusLine(doc);
  const canAct = run.live && run.following && !isStatic;

  // The run may be picked up from somewhere else: another screen, or the app itself when it starts again. When
  // the server's list says it is going and this page has stopped listening, the page goes back to listen. It
  // looks once each time the list changes, so a list that is a moment out of date cannot make it ask in a loop.
  const listening = useRef(run.live);
  listening.current = run.live || !run.loaded;
  const { reopen } = run;
  useEffect(() => {
    if (summary?.live === true && !listening.current) reopen();
  }, [summary, reopen]);

  useEffect(() => {
    document.title = doc.title ? `${doc.title} · Ensemble` : "Ensemble";
  }, [doc.title]);

  // While a run plays, keep the part being written in view. It moves only when the action moves to another
  // part of the page, so it does not fight someone who is reading.
  const moving = run.playing || (run.live && run.following);
  const lastAnchor = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!moving) {
      lastAnchor.current = undefined;
      return;
    }
    if (run.anchor === undefined || run.anchor === lastAnchor.current) return;
    lastAnchor.current = run.anchor;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Wait a frame so the part exists before it is scrolled to.
    const frame = requestAnimationFrame(() => document.getElementById(run.anchor ?? "")?.scrollIntoView({ block: "start", behavior: still ? "auto" : "smooth" }));
    return () => cancelAnimationFrame(frame);
  }, [moving, run.anchor]);

  const device = useMemo<DeviceSource>(
    () => ({
      run: { id },
      events: run.visible,
      live: canAct,
      interrupted: cut,
      meter: run.meter,
      past: !canAct,
      onSendBack: () => {
        setAsking(true);
        requestAnimationFrame(() => document.getElementById("sec-plan")?.scrollIntoView({ block: "start" }));
      },
    }),
    [id, run.visible, canAct, cut, run.meter],
  );

  if (run.missing) {
    return (
      <Shell skip="Skip to the message">
        <Panel level={1} title="That run is not here">
          <p className="prose">It may have been recorded on another computer, or the link is out of date.</p>
          <p className="keys">
            <a className="btn on" href="#runs">
              See all runs
            </a>
          </p>
        </Panel>
      </Shell>
    );
  }

  const prd = doc.prd;
  const arch = doc.architecture;
  const writingOf = (...kinds: string[]): RunDocument["writing"][number] | undefined => (over ? undefined : doc.writing.find((w) => kinds.includes(w.kind)));
  /** How the robot at the head of a part stands: at work while its author writes it, powered down once it is done. */
  const stanceOf = (state: StageState, ...kinds: string[]): Stance => (state === "skipped" ? "off" : writingOf(...kinds) ? "work" : state === "done" || over ? "done" : "wait");
  const wPrd = writingOf("prd");
  const wArch = writingOf("architecture");
  const wDesign = writingOf("design_spec");
  const wPlan = writingOf("task_plan");
  const wSuite = writingOf("test_suite");
  const wUpdate = writingOf("test_update");
  const wTriage = writingOf("defect_report");
  const wSecurity = writingOf("security_review");
  const wRelease = writingOf("release_note");

  const landed = doc.tasks.filter((t) => t.state === "landed").length;
  const waiting = doc.approval.state === "waiting" && !over;
  const lastRun = doc.testRuns.at(-1);
  // While one agent has the job, and where it did it, there are no requirements, design, plan or tasks to show.
  const one = doc.one?.state === "team" ? undefined : doc.one;
  // On a small job the tests came with the change, so the harness runs them with no suite of QA's to wait for.
  const ownTests = doc.team?.size === "small" || one !== undefined;
  const testing = doc.stages.verification === "running" && doc.writing.length === 0 && (doc.suite !== undefined || ownTests) && !over;
  const taskState = (t: TaskView): StageState => (t.state === "landed" ? "done" : t.state === "waiting" ? "pending" : "running");
  const asked: Chip = { href: "#sec-request", name: "Request", state: "done", says: "From you" };
  const tested: Chip = { href: "#sec-tests", name: "Tests", state: doc.stages.verification, says: lastRun ? (lastRun.passed ? "Passing" : "Failing") : STAGE_WORDS[doc.stages.verification] };
  const ofOne: Chip[] = one === undefined ? [] : [
    asked,
    { href: "#sec-one", name: "Change", state: taskState(one.task), says: TASK_STATE[one.task.state] },
    tested,
    { href: "#sec-release", name: "Result", state: doc.status === "succeeded" ? "done" : "pending", says: doc.status === "succeeded" ? "Ready for you" : STAGE_WORDS.pending },
  ];
  const chips: Chip[] = one !== undefined ? ofOne : [
    asked,
    { href: "#sec-requirements", name: "Requirements", state: doc.stages.requirements, says: STAGE_WORDS[doc.stages.requirements] },
    { href: "#sec-architecture", name: "Architecture", state: doc.stages.architecture, says: STAGE_WORDS[doc.stages.architecture] },
    { href: "#sec-design", name: "Design", state: doc.stages.design, says: STAGE_WORDS[doc.stages.design] },
    {
      href: "#sec-plan",
      name: "Plan",
      state: waiting ? "gate" : doc.stages.planning,
      says: waiting ? "Waiting for you" : doc.approval.state === "signed" ? approvedBy(doc.approval.by, doc.approval.via) : doc.approval.state === "declined" ? "Sent back" : STAGE_WORDS[doc.stages.planning],
    },
    {
      href: "#sec-changes",
      name: doc.tasks.length > 0 ? `Changes ${landed}/${doc.tasks.length}` : "Changes",
      state: doc.stages.implementation,
      says: doc.tasks.length > 0 ? `${landed} of ${doc.tasks.length} in place` : STAGE_WORDS[doc.stages.implementation],
    },
    tested,
    { href: "#sec-security", name: "Security", state: doc.stages.security, says: STAGE_WORDS[doc.stages.security] },
    { href: "#sec-release", name: "Release", state: doc.stages.release, says: STAGE_WORDS[doc.stages.release] },
  ];
  // A run that ended early leaves a stage "running" in its log. Nothing is running any more.
  if (over) for (const chip of chips) if (chip.state === "running" || chip.state === "gate") chip.state = "pending";

  // Tests the project had that were brought up to date before the tests were first run on the work: the design named them.
  const foreseen = doc.updates.filter((one) => one.seq < (doc.testRuns[0]?.seq ?? Infinity));
  const ownTestsOf = (updates: readonly TestUpdate[]): ReactNode => updates.map((one) => <OwnTests key={one.seq} update={one} doc={doc} liveText={run.liveText} writing={over || one !== doc.updates.at(-1) ? [] : doc.writing} />);
  const share = run.events.length > 1 ? ((run.position - 1) / (run.events.length - 1)) * 100 : 100;

  // A run that stopped short says so before anything else on its page, with what can be done about it. The box
  // is made anew for each stop, so one that was just continued and stops again starts from its two keys.
  const stopped = doc.status === "failed" || doc.status === "escalated" || cut || (doc.status === "rejected" && atEnd && summary?.canRestart === true);
  const stoppedBox = stopped ? (
    <Stopped
      key={run.events.at(-1)?.seq ?? 0}
      id={id}
      doc={doc}
      cut={cut}
      summary={atEnd && !isStatic ? summary : undefined}
      onContinued={() => {
        run.reopen();
        refresh();
        // The box goes when the run is going again. Focus goes to the run's name, and the screen stays where it is.
        nameRef.current?.focus({ preventScroll: true });
      }}
    />
  ) : undefined;

  // A tool that waits for a yes or a no is the one thing on the page that needs the person, so it comes first.
  const asksBox = canAct && doc.asks.length > 0 ? <ToolAsks runId={id} asks={doc.asks} onAnswered={() => nameRef.current?.focus({ preventScroll: true })} /> : undefined;

  return (
    <Shell
      skip="Skip to the run"
      device={device}
      deviceOnPhone="whole"
      settled={settled}
      lead={asksBox ?? stoppedBox}
      leadSkip={asksBox !== undefined ? "Skip to the tool that waits for your answer" : "Skip to what you can do about this run"}
    >
      <h1 className="run-name" ref={nameRef} tabIndex={-1}>
        {doc.title || "Opening the run"}
      </h1>
      {/* Where the run stands types itself out each time it changes, as the chosen agent's card does. */}
      <p className="run-say tw" key={run.following ? status : run.positionLabel}>
        {run.following ? status : run.positionLabel}
      </p>
      <p className="sr" aria-live="polite">
        {run.playing ? "" : status}
      </p>
      <div className="facts">
        <Meter label="Model calls" used={doc.modelCalls} limit={doc.limits?.maxModelCalls} />
        <Meter label="Tokens" used={doc.tokens} limit={doc.limits?.maxTokens} />
        {(doc.models || doc.limits) && (
          <p className="facts-note">
            {doc.models ? (
              <Labelled name="Model">
                {doc.models.strong}
                {doc.models.fast !== doc.models.strong ? `, with ${doc.models.fast} for the lighter roles` : ""}.{" "}
              </Labelled>
            ) : null}
            {doc.limits ? "The run stops by itself at either limit." : ""}
          </p>
        )}
        {summary?.followUp !== undefined && !isStatic && (
          <p className="facts-note">
            <Labelled name="Answers">
              pull request {summary.followUp.number}
              {summary.repo === undefined ? "" : <> on <span className="path">{summary.repo}</span></>}, from what came back on the draft of{" "}
              <a href={`#run-${summary.followUp.of}`}>an earlier run</a>. It started from the draft&apos;s branch as it was read, and its work goes to that draft when you press for it.
            </Labelled>
          </p>
        )}
        {doc.alone === true && (
          <p className="facts-note">
            <Labelled name="Alone">
              One agent did this run by itself, with the team&apos;s model, tools and budget, as the benchmark&apos;s measure of the team. Nobody reviewed its work and nobody else wrote its tests.
            </Labelled>
          </p>
        )}
        {doc.harness === "aider" && (
          <p className="facts-note">
            <Labelled name="Aider">
              Aider, the open-source pair programmer, did this run as the benchmark&apos;s measure of the team against another harness, with the model that writes the team&apos;s code and the team&apos;s budget. Its calls to the model, its test runs and the files it changed are in this log. What it said to the model is kept beside the log, in aider.chat.md.
            </Labelled>
          </p>
        )}
        {doc.without !== undefined && (
          <p className="facts-note">
            <Labelled name="Without">
              This run&apos;s team went without {roleList(Object.fromEntries(doc.without.map((role) => [role, role])))}, as the benchmark&apos;s measure of what {doc.without.length === 1 ? "that role is" : "those roles are"} worth. The rest of the team did the work as it always does.
            </Labelled>
          </p>
        )}
        {doc.by !== undefined && (
          <p className="facts-note">
            <Labelled name="Started by">
              {isStatic ? `the standing order "${doc.by}"` : <>the <a href="#orders">standing order</a> "{doc.by}"</>}, and not by a press. {one === undefined ? "Its plan waits for you like any other." : "What it does stays in its own copy until you take it, like any other."}
            </Labelled>
          </p>
        )}
        {doc.project && <ProjectNote project={doc.project} />}
        {doc.codeMap && (
          <p className="facts-note">
            <Labelled name="Code">
              {doc.alone === true ? "It had" : one !== undefined ? "The agent has" : "The team has"} a map of the code: what each of {plural(doc.codeMap.files, "file")} defines and on which line, {plural(doc.codeMap.symbols, "definition")} in all.{" "}
              {doc.alone === true
                ? "It was shown the part nearest to the request, and could ask it where a name is defined and used."
                : one !== undefined
                  ? "It is shown the part nearest to the request, and can ask it where a name is defined and used."
                  : "The roles that design, build and test are shown the part nearest to their work, and can ask it where a name is defined and used."}
              {doc.codeMap.partial && " The project is larger than the map holds, so a name it does not know may still be in the code. A search for an exact text reads every file."}
            </Labelled>
          </p>
        )}
        {doc.one && (
          <p className="facts-note">
            <Labelled name="One agent">
              {doc.one.state === "working"
                ? over
                  ? "One agent had this job when the run stopped, before its change was done. There was no plan to approve."
                  : "One agent has this job first: it writes the change with its tests, and a reviewer reads it. There is no plan to approve. If it is too much for one, it goes to the team, which makes a plan for you to read before any code is written."
                : doc.one.state === "done"
                  ? `One agent did this job, and a reviewer read its change. Nobody wrote requirements or a plan, and nobody who had not seen the code wrote tests for it. The harness counted: ${doc.team?.why ?? "a small change"}.`
                  : `One agent had this job first, and ${doc.one.by === "agent" ? "gave it to the team" : "the harness gave it to the team"}: ${ended(doc.one.why ?? "it was too much for one")} Nothing of its work was kept, and the team started from the project as it was.`}
            </Labelled>
          </p>
        )}
        {doc.team && doc.team.size !== "one" && (
          <p className="facts-note">
            <Labelled name="Team">
              {doc.team.size === "small"
                ? "A small job: one developer writes the change and its tests, and a reviewer reads both. The tech lead, the designer and QA sit this one out, so nobody who has not seen the code writes tests for it. "
                : "The whole team. "}
              {doc.team.by === "you" ? "The short path was asked for when the run was started." : `The harness counted the design to decide: ${doc.team.why}.`}
            </Labelled>
          </p>
        )}
        {doc.instructed && Object.keys(doc.instructed).length > 0 && <InstructedNote instructed={doc.instructed} />}
        {doc.wiki && (
          <p className="facts-note">
            <Labelled name="Wiki">
              {doc.wiki.pages.length === 0
                ? `The team was shown the index of its ${plural(doc.wiki.of, "page")}, and could search them. None answered this request closely enough to be handed over.`
                : `The team was handed ${doc.wiki.pages.length === 1 ? "this page" : `these ${doc.wiki.pages.length} pages`} of its wiki, out of ${doc.wiki.of}: `}
              {doc.wiki.pages.map((page, i) => (
                <span key={page.slug}>
                  {i > 0 && ", "}
                  {isStatic ? page.title : <a href={`#wiki-${page.slug}`}>{page.title}</a>}
                  {page.by !== undefined && ` (found by ${FOUND_BY[page.by]})`}
                </span>
              ))}
              {doc.wiki.pages.length > 0 && "."}
              {doc.wiki.meaning === false && " The search went by words alone."}
            </Labelled>
          </p>
        )}
      </div>

      <Track chips={chips} />

      <Panel id="sec-request" title="Request" by="From you" fold open={!prd}>
        <p className="prose">{doc.body || "No details were given beyond the title."}</p>
      </Panel>

      {doc.one && (one !== undefined || doc.one.task.drafts.length > 0) && (
        <Panel
          // Made anew when the job goes to the team: what was read while it was written is shut then, and can be opened.
          key={one === undefined ? "went" : "has"}
          id="sec-one"
          title={one === undefined ? "One agent first" : "Change"}
          by={
            one === undefined
              ? "What one agent wrote before the job went to the team. None of it is in the project"
              : "One agent writes it, and a reviewer reads it"
          }
          side={one === undefined ? <Tag dim>Not kept</Tag> : stageTag(over && one.task.state !== "landed" ? "pending" : taskState(one.task), one.task.state === "in_trial" ? "Being tried" : one.task.state === "in_review" ? "In review" : "Writing")}
          fold={one === undefined}
          open={one !== undefined}
        >
          <Task task={doc.one.task} liveText={run.liveText} writing={over || one === undefined ? [] : doc.writing} over={over || one === undefined} />
        </Panel>
      )}

      <Panel
        id="sec-requirements"
        gone={one !== undefined}
        title="Requirements"
        seat={SEAT.po}
        stance={stanceOf(doc.stages.requirements, "prd")}
        by={prd ? `${plural(prd.acceptanceCriteria.length, "acceptance criterion", "acceptance criteria")}, written by the product owner` : undefined}
        side={stageTag(wPrd ? "running" : doc.stages.requirements)}
        unlit={!prd && !wPrd}
        fold={prd !== undefined}
        open={!arch}
      >
        {prd || wPrd ? (
          <>
            {prd && (
              <div className="arrive">
                <p className="prose">{prd.problem}</p>
                <ol className="lines">
                  {prd.acceptanceCriteria.map((criterion) => (
                    <li key={criterion.id} className="hang">
                      <span>
                        <span className="tag id">{criterion.id}</span>
                      </span>
                      <span>{criterion.statement}</span>
                    </li>
                  ))}
                </ol>
                {(prd.constraints?.length ?? 0) > 0 && (
                  <p className="prose sm">
                    <span className="lbl">Constraints</span>
                    {prd.constraints?.join(" ")}
                  </p>
                )}
                <CannotDo doc={doc} at="requirements" />
              </div>
            )}
            {wPrd && <Writing ink="po" live={run.liveText.get(wPrd.agent)} what="the requirements" />}
          </>
        ) : undefined}
      </Panel>

      <Panel
        id="sec-architecture"
        gone={one !== undefined}
        title="Architecture"
        seat={SEAT.ar}
        stance={stanceOf(doc.stages.architecture, "architecture")}
        by={arch ? `${plural(arch.interfaces.length, "contract")}, written by the architect` : undefined}
        side={stageTag(wArch ? "running" : doc.stages.architecture)}
        unlit={!arch && !wArch}
        fold={arch !== undefined}
        open={doc.tasks.length === 0}
      >
        {arch || wArch ? (
          <>
            {arch && (
              <div className="arrive">
                <p className="prose">{arch.approach}</p>
                {arch.interfaces.map((contract) => (
                  <figure className="file" key={contract.file}>
                    <figcaption>
                      <Labelled name="Contract">
                        <span className="path">{contract.file}</span>
                      </Labelled>
                    </figcaption>
                    <pre className="code plain wrap">{contract.contract}</pre>
                  </figure>
                ))}
                {arch.decisions.length > 0 && (
                  <>
                    <h3 className="sub">Decisions</h3>
                    <ul className="lines">
                      {arch.decisions.map((decision) => (
                        <li key={decision.title}>
                          <span className="lbl">{decision.title}</span>
                          {decision.decision}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            )}
            {wArch && <Writing ink="ar" live={run.liveText.get(wArch.agent)} what="the architecture" />}
          </>
        ) : undefined}
      </Panel>

      {doc.stages.design === "skipped" ? (
        <Panel
          id="sec-design"
          gone={one !== undefined}
          title="Design"
          seat={SEAT.de}
          stance="off"
          by={doc.designSkipped ? `Skipped: ${doc.designSkipped}.` : "Skipped."}
          side={<Tag dim>Skipped</Tag>}
          unlit
        />
      ) : (
        <Panel
          id="sec-design"
          gone={one !== undefined}
          title="Design"
          seat={SEAT.de}
          stance={stanceOf(doc.stages.design, "design_spec")}
          by={doc.design ? `${plural(doc.design.screens.length, "screen")}, written by the designer` : undefined}
          side={stageTag(wDesign ? "running" : doc.stages.design)}
          unlit={!doc.design && !wDesign}
          fold={doc.design !== undefined}
          open={doc.tasks.length === 0}
        >
          {doc.design || wDesign ? (
            <>
              {doc.design && (
                <div className="arrive">
                  <ul className="lines">
                    {doc.design.screens.map((screen) => (
                      <li key={screen.name}>
                        <span className="lbl">{screen.name}</span>
                        {screen.purpose}
                      </li>
                    ))}
                  </ul>
                  <p className="prose sm">
                    <span className="lbl">Accessibility</span>
                    {doc.design.accessibility.join(" ")}
                  </p>
                </div>
              )}
              {wDesign && <Writing ink="de" live={run.liveText.get(wDesign.agent)} what="the design" />}
            </>
          ) : undefined}
        </Panel>
      )}

      <Panel
        id="sec-plan"
        gone={one !== undefined}
        title="Plan"
        // A small job's plan is no role's work, so no robot stands at its head.
        {...(doc.planBy === "harness" ? {} : { seat: SEAT.tl })}
        stance={waiting ? "gate" : stanceOf(doc.stages.planning, "task_plan")}
        by={doc.tasks.length === 0 ? undefined : doc.planBy === "harness" ? `${plural(doc.tasks.length, "task")}, made by the harness from the design. A job this small is not split` : `${plural(doc.tasks.length, "task")}, written by the tech lead`}
        side={
          waiting ? (
            <Tag alarm still={!canAct}>
              Needs you
            </Tag>
          ) : doc.approval.state === "signed" ? (
            <Tag dim>Approved</Tag>
          ) : doc.approval.state === "declined" ? (
            <Tag>Sent back</Tag>
          ) : (
            stageTag(wPlan ? "running" : doc.stages.planning)
          )
        }
        unlit={doc.tasks.length === 0 && !wPlan}
      >
        {doc.tasks.length > 0 || wPlan ? (
          <>
            {doc.tasks.length > 0 && (
              <ol className="lines arrive">
                {doc.tasks.map((task) => (
                  <li key={task.id} className="hang">
                    <span>
                      <span className="tag id">{task.id}</span>
                    </span>
                    <span>
                      {task.title}
                      {task.dependsOn.length > 0 && <span className="lbl"> after {task.dependsOn.join(", ")}</span>}
                      <br />
                      <span className="prose sm">{task.description}</span>
                      <br />
                      <Labelled name="Files">
                        <span className="path">{task.files.join(", ")}</span>
                      </Labelled>
                    </span>
                  </li>
                ))}
              </ol>
            )}
            {wPlan && <Writing ink="tl" live={run.liveText.get(wPlan.agent)} what="the plan" />}
            {doc.tasks.length > 0 && <PlanChangesTests doc={doc} />}
            {doc.tasks.length > 0 && !cut && <Approval doc={doc} runId={id} canAct={canAct} asking={asking} setAsking={setAsking} />}
          </>
        ) : undefined}
      </Panel>

      <Panel
        id="sec-changes"
        gone={one !== undefined}
        title="Changes"
        by={doc.stages.implementation === "pending" ? "Starts when the plan is approved" : `${landed} of ${doc.tasks.length} reviewed and in place`}
        side={stageTag(over && doc.stages.implementation === "running" ? "pending" : doc.stages.implementation, "Building")}
        unlit={doc.stages.implementation === "pending"}
      >
        {doc.stages.implementation !== "pending" ? (
          <>
            <nav className="keys" aria-label="Tasks">
              {doc.tasks.map((task) => (
                <a key={task.id} className="btn sm" href={`#task-${task.id}`} onClick={jumpTo} aria-label={`${task.id}, ${task.title}: ${TASK_STATE[task.state]}`}>
                  {task.id}
                  {!over && taskState(task) === "running" && <span className="dots" aria-hidden="true" />}
                  {/* Drawn by the stylesheet, so the name a person can say for the key is the task's own. */}
                  {task.state === "landed" && <span className="lbl" style={{ margin: 0 }} data-mark="ok" aria-hidden="true" />}
                </a>
              ))}
            </nav>
            {!over && foreseen.some((one) => one.state !== "landed" && one.state !== "left") && (
              <p className="prose" style={{ marginTop: 15 }}>
                No task has started yet. First QA brings tests the project has up to date, which is{" "}
                <a href="#sec-tests" onClick={jumpTo}>
                  under Tests
                </a>
                .
              </p>
            )}
            {doc.tasks.map((task) => (
              <Task key={task.id} task={task} liveText={run.liveText} writing={over ? [] : doc.writing} over={over} />
            ))}
          </>
        ) : undefined}
      </Panel>

      <Panel
        id="sec-tests"
        title="Tests"
        {...(ownTests && doc.updates.length === 0 ? {} : { seat: SEAT.qa })}
        stance={stanceOf(doc.stages.verification, "test_suite", "test_update")}
        by={
          doc.suite
            ? `${plural(doc.suite.files.length, "test file")}, written by QA without seeing the code`
            : ownTests
              ? one === undefined
                ? "Written with the change, by its developer. They are in the task above"
                : "The project's tests, with any that came with the change above"
              : doc.updates.length > 0
                ? "QA writes tests for this work once the code is in place"
                : undefined
        }
        side={
          testing ? (
            stageTag("running", "Running")
          ) : lastRun && !wSuite ? (
            <Tag dim={lastRun.passed}>{lastRun.passed ? "Passing" : "Failing"}</Tag>
          ) : (
            stageTag(wSuite || wUpdate ? "running" : over && doc.stages.verification === "running" ? "pending" : doc.stages.verification)
          )
        }
        unlit={!doc.suite && !wSuite && doc.updates.length === 0 && !(ownTests && doc.testRuns.length > 0)}
      >
        {doc.suite || wSuite || doc.updates.length > 0 || (ownTests && doc.testRuns.length > 0) ? (
          <>
            {ownTestsOf(foreseen)}
            {doc.suite && (
              <div className="arrive" key={doc.suite.version}>
                {/* Named only where another kind of test stands above them. */}
                {foreseen.length > 0 && <h3 className="sub">Tests QA wrote for this work</h3>}
                <ul className="lines">
                  {doc.suite.covers.map((cover, i) => (
                    <li key={i} className="hang">
                      <span>
                        <span className="tag id">{cover.criterion}</span>
                      </span>
                      <span>{cover.test}</span>
                    </li>
                  ))}
                </ul>
                <details className="more">
                  <summary>
                    <span className="fold-mark" aria-hidden="true" />
                    Read the tests
                  </summary>
                  <div className="more-in">
                    {doc.suite.files.map((file) => (
                      <FileBody key={file.path} path={file.path} content={file.content} />
                    ))}
                  </div>
                </details>
              </div>
            )}
            {wSuite && <Writing ink="qa" live={run.liveText.get(wSuite.agent)} what="the tests" />}
            {doc.testRuns.map((testRun, i) => {
              // What was made of a test run is what the log holds between it and the next one.
              const until = doc.testRuns[i + 1]?.seq ?? Infinity;
              const madeOfIt = (one: { seq: number }): boolean => one.seq > testRun.seq && one.seq < until;
              const round = doc.triage.find(madeOfIt);
              return (
                <div key={testRun.seq}>
                  <Seal run={testRun} n={i + 1} />
                  {round && (
                    <div className="review arrive">
                      <p className="review-head">The tech lead on failed test run {i + 1}</p>
                      <ul className="lines">
                        {round.defects.map((defect, j) => (
                          <li key={j} className="hang">
                            <span>
                              <Tag>{defect.owner === "qa" ? "the test is wrong" : `${defect.owner} is wrong`}</Tag>
                            </span>
                            <span>{defect.description}</span>
                          </li>
                        ))}
                        {round.outdated.map((one, j) => (
                          <li key={`o${j}`} className="hang">
                            <span>
                              <span className="tag id">{one.criterion}</span>
                            </span>
                            <span>
                              {one.tests.map((test) => `"${test}"`).join(", ")} in <span className="path">{one.file}</span> {one.tests.length === 1 ? "is" : "are"} out of date. {one.why}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {ownTestsOf(doc.updates.filter(madeOfIt))}
                </div>
              );
            })}
            {wTriage && <Writing ink="tl" live={run.liveText.get(wTriage.agent)} what="a verdict on the failing tests" />}
            {testing && (
              <p className="prose" style={{ marginTop: 15 }}>
                The harness is running the tests
                <span className="dots" aria-hidden="true" />
              </p>
            )}
          </>
        ) : undefined}
      </Panel>

      <Panel
        id="sec-security"
        gone={one !== undefined}
        title="Security"
        seat={SEAT.se}
        stance={stanceOf(doc.stages.security, "security_review")}
        by={doc.security ? "Reviewed by security" : undefined}
        side={doc.security ? <Tag dim={doc.security.verdict === "pass"}>{doc.security.verdict === "pass" ? "Nothing blocking" : "Blocked"}</Tag> : stageTag(wSecurity ? "running" : over && doc.stages.security === "running" ? "pending" : doc.stages.security)}
        unlit={!doc.security && !wSecurity}
      >
        {doc.security || wSecurity ? (
          <>
            {doc.security && (
              <div className="arrive">
                <p className="prose">{doc.security.verdict === "pass" ? "Nothing that blocks the change was found." : "The change is blocked until these are put right."}</p>
                <FindingList findings={doc.security.findings} />
              </div>
            )}
            {wSecurity && <Writing ink="se" live={run.liveText.get(wSecurity.agent)} what="the security review" />}
          </>
        ) : undefined}
      </Panel>

      <Panel
        id="sec-release"
        title={one === undefined ? "Release" : "Result"}
        {...(one === undefined ? { seat: SEAT.re } : {})}
        stance={stanceOf(doc.stages.release, "release_note")}
        by={doc.release ? "Draft pull request, written by release" : undefined}
        side={stageTag(wRelease ? "running" : over && doc.stages.release === "running" ? "pending" : doc.stages.release)}
        unlit={!doc.release && !wRelease && doc.status !== "succeeded"}
      >
        {doc.release || wRelease || doc.status === "succeeded" ? (
          <>
            {doc.release && (
              <div className="arrive">
                <h3 className="sub" style={{ marginTop: 0 }}>
                  {doc.release.title}
                </h3>
                <p className="prose">{doc.release.summary}</p>
                <ul className="lines">
                  {doc.release.changes.map((change, i) => (
                    <li key={i} className="hang">
                      <span aria-hidden="true">-</span>
                      <span>{change}</span>
                    </li>
                  ))}
                </ul>
                {doc.release.risks.length > 0 && (
                  <p className="prose sm">
                    <span className="lbl">Risks</span>
                    {doc.release.risks.join(" ")}
                  </p>
                )}
              </div>
            )}
            {wRelease && <Writing ink="re" live={run.liveText.get(wRelease.agent)} what="the release note" />}
            {doc.status === "succeeded" && (
              <div className="seal arrive">
                <span className="ic ink" aria-hidden="true" style={{ backgroundPosition: "-144px 0" }} />
                <span className="seal-big">Finished</span>
                <span className="seal-small">
                  {plural(doc.modelCalls, "model call")} / {number(doc.tokens)} tokens / every gate passed
                </span>
              </div>
            )}
            {doc.status === "succeeded" && <CannotDo doc={doc} at="end" />}
            {doc.status === "succeeded" && doc.testsChanged !== undefined && (
              // Every check passed, and some of the checks were changed for the work. A reader has to have both.
              <p className="notice">
                <span>
                  This work changed {plural(doc.testsChanged, "test file")} you already had. What was changed in {doc.testsChanged === 1 ? "it" : "them"}, and why, is{" "}
                  <a href={doc.updates.some((one) => one.state === "landed") ? "#sec-tests" : one !== undefined ? "#sec-one" : "#sec-changes"} onClick={jumpTo}>
                    {doc.updates.some((one) => one.state === "landed") ? "under Tests" : "in the change above"}
                  </a>
                  .
                </span>
              </p>
            )}
            {doc.status === "succeeded" && doc.start !== undefined && (
              // What runs the checks is not what it was, and a check that is no longer run fails nothing.
              <p className="notice">
                <span>
                  {startedSaid(doc.start, "your").slice(0, -1)}
                  {doc.start.altered.length > 0 && (
                    <>
                      : <Altered altered={doc.start.altered} />
                    </>
                  )}
                  . {doc.start.still !== undefined && `${stillSaid(doc.start.still, "you had")} `}
                  {oldWaySaid(doc.start)} Check that no test you count on is left out.
                </span>
              </p>
            )}
            {doc.status === "succeeded" && doc.unrun !== undefined && (
              // Every test that ran passed, and these say nothing of the work.
              <p className="notice">
                <span>{unrunTold(doc.unrun)}</span>
              </p>
            )}
            {doc.status === "succeeded" && doc.remarks !== undefined && (
              // Nor is it all to know that every gate passed where a reviewer still had something against the work.
              <p className="notice">
                <span>
                  The reviewer left {plural(doc.remarks, "remark")} for you to judge. {doc.remarks === 1 ? "It is" : "They are"}{" "}
                  <a href={one !== undefined ? "#sec-one" : "#sec-changes"} onClick={jumpTo}>
                    with the change above
                  </a>
                  .
                </span>
              </p>
            )}
            <Commits doc={doc} />
            {doc.status === "succeeded" && (
              <Offer
                runId={id}
                doc={doc}
                summary={isStatic ? undefined : summary}
                github={state?.github ?? null}
                canAct={!run.live && atEnd && !isStatic}
                atEnd={atEnd}
                onOpened={() => {
                  // The run's log has one more line now, and so has the list of runs.
                  run.reopen();
                  refresh();
                }}
              />
            )}
            {doc.status === "succeeded" && atEnd && !isStatic && !run.live && (doc.pullRequest ?? summary?.pullRequest) !== undefined && (
              <CameBack
                runId={id}
                pull={(doc.pullRequest ?? summary?.pullRequest) as { repo: string; number: number; url: string }}
                github={state?.github ?? null}
                onAnswered={(started) => {
                  refresh();
                  location.hash = `#run-${started}`;
                }}
              />
            )}
            {doc.status === "succeeded" && (
              <TakeHome
                runId={id}
                doc={doc}
                summary={isStatic ? undefined : summary}
                atEnd={atEnd && !isStatic}
                live={run.live}
                onTaken={() => {
                  run.reopen();
                  refresh();
                }}
              />
            )}
            {!run.live && atEnd && <FinalChanges runId={id} when={doc.seq} />}
          </>
        ) : undefined}
      </Panel>

      {(doc.sentBack.length > 0 || doc.lookups.length > 0 || doc.resumes.length > 0 || doc.switches.length > 0 || doc.answers.length > 0) && (
        <Panel
          id="sec-harness"
          title="What the harness did"
          by={`${plural(doc.sentBack.length, "reply", "replies")} sent back, ${plural(doc.lookups.filter((lookup) => lookup.tool !== "mcp").length, "lookup")}${doc.lookups.some((lookup) => lookup.tool === "mcp") ? `, ${plural(doc.lookups.filter((lookup) => lookup.tool === "mcp").length, "use")} of a connected tool` : ""}${doc.switches.length > 0 ? `, ${plural(doc.switches.length, "call")} moved to a backup model` : ""}${doc.resumes.length > 0 ? `, picked up ${doc.resumes.length === 1 ? "once" : `${doc.resumes.length} times`}` : ""}`}
          fold
          open={false}
        >
          {doc.resumes.length > 0 && (
            <ul className="lines">
              {doc.resumes.map((resume) => (
                <li key={resume.seq}>
                  <span className="lbl">{clock(resume.at)}</span>
                  {resume.by === "restart" ? "The app started again and picked the run up where its log ended." : "You continued the run from where it had stopped."}
                  {resume.note !== undefined && <> You told the team: <q>{resume.note}</q></>}
                </li>
              ))}
            </ul>
          )}
          {doc.switches.length > 0 && (
            <ul className="lines">
              {doc.switches.map((change) => (
                <li key={change.seq}>
                  <span className="lbl">{WHO[change.ink]}</span>
                  <span className="path">{change.from}</span> did not answer, so the call went to <span className="path">{change.to}</span>. Its service said: {change.why}
                </li>
              ))}
            </ul>
          )}
          {doc.sentBack.length > 0 && (
            <ul className="lines">
              {doc.sentBack.map((item) => (
                <li key={item.seq}>
                  <span className="lbl">{WHO[item.ink]}</span>
                  The harness sent back {kindWords(item.kind, item.subject)}: {item.errors.join(" ")}
                </li>
              ))}
            </ul>
          )}
          {doc.answers.length > 0 && (
            <ul className="lines">
              {doc.answers.map((answer) => (
                <li key={answer.seq}>
                  <span className="lbl">{WHO[answer.ink]}</span>
                  asked to use <span className="path">{answer.tool}</span> on <span className="path">{answer.server}</span>.{" "}
                  {answer.allowed ? `You allowed it${fromWhere(answer.via)}.` : answer.by === "you" ? `You said no${fromWhere(answer.via)}, and it was not used.` : "Nobody was there to ask, so it was not used."}
                </li>
              ))}
            </ul>
          )}
          {doc.lookups.length > 0 && (
            <ul className="lines">
              {doc.lookups.map((lookup) => (
                <li key={lookup.seq}>
                  <span className="lbl">{WHO[lookup.ink]}</span>
                  {LOOKED[lookup.tool] ?? "asked for"} <span className="path">{lookup.target}</span>
                  {lookup.ok ? "" : lookup.failed === true ? " (it failed)" : " (refused)"}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      )}

      {over && atEnd && !isStatic && <FileIt id={id} title={doc.title} canAsk={state?.canRunModels !== false} />}

      <p className="legend">A double border marks what the harness checked itself, such as a test run. Everything else on this screen is an agent's writing.</p>

      {(run.events.length > 1 || (run.live && !isStatic)) && (
        <div className="deck" role="group" aria-label="Play this run back">
          {run.events.length > 1 && (
            <>
              <button type="button" className="btn sm" onClick={run.playing ? run.pause : run.play}>
                {run.playing ? "|| Pause" : atEnd ? "> Replay" : "> Play"}
              </button>
              <div className="deck-scrub">
                <label className="sr" htmlFor={scrubId}>
                  Replay position
                </label>
                <input
                  id={scrubId}
                  className="scrub"
                  type="range"
                  min={1}
                  max={run.events.length}
                  step={1}
                  value={run.position}
                  aria-valuetext={run.positionLabel}
                  onChange={(event) => run.seek(Number(event.target.value))}
                  style={{ "--at": `${share}%` } as CSSProperties}
                />
              </div>
              {!run.following && (
                <button type="button" className="btn sm" onClick={run.follow}>
                  {run.live ? "Back to live" : "To the end"}
                </button>
              )}
            </>
          )}
          {run.live && !isStatic && (
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                setStopError("");
                void stopRun(id).catch((problem: unknown) => setStopError(problem instanceof ApiError ? problem.message : "The run could not be stopped."));
              }}
            >
              Stop the run
            </button>
          )}
          {stopError && (
            <p className="err" role="alert">
              {stopError}
            </p>
          )}
          {run.events.length > 1 && <p className="deck-say">{run.positionLabel}</p>}
        </div>
      )}
    </Shell>
  );
}
