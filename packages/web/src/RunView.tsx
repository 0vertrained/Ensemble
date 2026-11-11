import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ApiError, decide, getChanges, isStatic, stopRun, type FileChange } from "./data.js";
import {
  kindWords,
  statusLine,
  type Draft,
  type Finding,
  type Ink,
  type RunDocument,
  type StageState,
  type TaskView,
  type TestRun,
} from "./model/document.js";
import { useRun, type LiveText } from "./useRun.js";

const WHO: Record<Ink, string> = {
  po: "Product owner",
  ar: "Architect",
  de: "Designer",
  tl: "Tech lead",
  d1: "Developer 1",
  d2: "Developer 2",
  rv: "Reviewer",
  qa: "QA",
  se: "Security",
  re: "Release",
};
const BADGE: Record<Ink, string> = { po: "PO", ar: "Ar", de: "De", tl: "TL", d1: "D1", d2: "D2", rv: "Rv", qa: "QA", se: "Se", re: "Re" };

const number = (n: number): string => n.toLocaleString("en-US");
const plural = (n: number, one: string, many = `${one}s`): string => `${number(n)} ${n === 1 ? one : many}`;
const clock = (iso: string | undefined): string =>
  iso === undefined ? "" : new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** A plan signed by a person says so. One let through by a flag or a script says that instead. */
const signedBy = (by: string | undefined): string => (by === undefined || by === "you" ? "Signed by you" : `Approved automatically (${by})`);
const sentence = (text: string): string => {
  const trimmed = text.trim();
  return `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}${/[.!?]$/.test(trimmed) ? "" : "."}`;
};

function Badge({ ink }: { ink: Ink }) {
  return (
    <span className={`badge bg-${ink}`} aria-hidden="true">
      {BADGE[ink]}
    </span>
  );
}

/** Text that arrives in its author's ink and dries to black. */
function Wet({ ink, children, block = false }: { ink: Ink; children: ReactNode; block?: boolean }) {
  const Tag = block ? "div" : "span";
  return <Tag className={`wet w-${ink}`}>{children}</Tag>;
}

function Fold({ id, name, by, children, open = false }: { id: string; name: string; by: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="fold" id={id} open={open}>
      <summary>
        <h2 className="name">{name}</h2>
        <span className="by">{by}</span>
      </summary>
      <div className="inside">{children}</div>
    </details>
  );
}

/** A model's reply while it is still being written: the last lines of it, unescaped enough to read. */
function tail(text: string): string {
  const readable = text.replace(/\\n/g, "\n").replace(/\\t/g, "  ").replace(/\\"/g, '"');
  return readable.split("\n").slice(-12).join("\n").slice(-900);
}

function Writing({ ink, live, what }: { ink: Ink; live: LiveText | undefined; what: string }) {
  return (
    <div className={`writing w-${ink}`}>
      <p className="writing-who">
        <Badge ink={ink} />
        {WHO[ink]} is writing {what}
      </p>
      {live && live.text !== "" ? (
        <pre className="code stream" aria-hidden="true">
          {tail(live.text)}
          <span className={`caret bg-${ink}`} />
        </pre>
      ) : (
        <p className="thinking" aria-hidden="true">
          <span className={`caret bg-${ink}`} />
        </p>
      )}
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
        <span key={i} className={line.sign === "+" ? "add" : line.sign === "-" ? "del" : line.sign === "@" ? "hunk" : undefined}>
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
        <span className="path">{path}</span> <span className="note">whole file, {plural(lines.length, "line")}</span>
      </figcaption>
      <pre className="code" tabIndex={0}>{shown.join("\n")}</pre>
      {lines.length > FILE_PREVIEW_LINES && (
        <button type="button" className="chip" onClick={() => setAll(!all)} aria-expanded={all}>
          {all ? "Show less" : `Show all ${lines.length} lines`}
        </button>
      )}
    </figure>
  );
}

function DraftBody({ draft }: { draft: Draft }) {
  return (
    <>
      {draft.edits.map((edit, i) => (
        <figure className="file" key={`e${i}`}>
          <figcaption>
            <span className="path">{edit.path}</span> <span className="note">edit</span>
          </figcaption>
          <DiffLines lines={editLines(edit.find, edit.replace)} />
        </figure>
      ))}
      {draft.files.map((file) => (
        <FileBody key={file.path} path={file.path} content={file.content} />
      ))}
    </>
  );
}

const TASK_STATE: Record<TaskView["state"], string> = {
  waiting: "Not started",
  writing: "Being written",
  in_review: "With the reviewer",
  reworking: "Being reworked",
  landed: "Reviewed and in place",
};

function Task({ task, liveText, writing }: { task: TaskView; liveText: Map<string, LiveText>; writing: RunDocument["writing"] }) {
  const latest = task.drafts.at(-1);
  const earlier = task.drafts.slice(0, -1);
  const busy = writing.find((w) => w.kind === "change_set" && w.subject === task.id);
  const reviewing = writing.find((w) => w.kind === "review" && w.subject === task.id);
  return (
    <article className="task" id={`task-${task.id}`} aria-labelledby={`task-${task.id}-title`}>
      <h3 id={`task-${task.id}-title`}>
        <span className="task-id">{task.id}</span> {task.title}
      </h3>
      <p className="task-meta">
        {task.agent ? (
          <>
            <Badge ink={task.ink} /> {WHO[task.ink]}
          </>
        ) : (
          "Not assigned yet"
        )}
        <span className="dot" aria-hidden="true">
          ·
        </span>
        <span className={`state state-${task.state}`}>{TASK_STATE[task.state]}</span>
      </p>
      <p className="task-files">{task.files.join(", ")}</p>

      {task.reopened.length > 0 && (
        <div className="reopened">
          <p className="reopened-head">
            {task.state === "landed" ? "A failed test run sent this back. The draft below is the fix." : "Sent back by a failed test run"}
          </p>
          <ul>
            {(task.reopened.at(-1) ?? []).map((reason, i) => (
              <li key={i}>{reason}</li>
            ))}
          </ul>
        </div>
      )}

      {latest && (
        <Wet ink={task.ink} block key={latest.seq}>
          <p className="draft-summary">
            {task.drafts.length > 1 ? `Draft ${latest.n}. ` : ""}
            {latest.summary}
          </p>
          <DraftBody draft={latest} />
        </Wet>
      )}
      {busy && <Writing ink={busy.ink} live={liveText.get(busy.agent)} what={latest ? "another draft" : "the first draft"} />}
      {reviewing && <Writing ink="rv" live={liveText.get(reviewing.agent)} what="a review of this draft" />}

      {latest?.verdict === "approved" && task.state === "landed" && (
        <p className="stamp-line">
          <span className="stamp">
            <Badge ink="rv" /> Approved by the reviewer
          </span>
          {latest.findings.length > 0 && <span className="note"> with {plural(latest.findings.length, "minor note")}</span>}
        </p>
      )}

      {earlier.length > 0 && (
        <details className="earlier">
          <summary>{plural(earlier.length, "earlier draft")}</summary>
          {earlier.map((draft) => (
            <div className="earlier-draft" key={draft.seq}>
              <p className="draft-summary struck">
                Draft {draft.n}. {draft.summary}
              </p>
              <DraftBody draft={draft} />
              <FindingList findings={draft.findings} />
            </div>
          ))}
        </details>
      )}
    </article>
  );
}

function FindingList({ findings }: { findings: Finding[] }) {
  if (findings.length === 0) return null;
  return (
    <ul className="findings">
      {findings.map((finding, i) => (
        <li key={i}>
          <span className={`severity sev-${finding.severity}`}>{finding.severity}</span>
          {finding.file ? <span className="path"> {finding.file}</span> : null} {finding.comment}
        </li>
      ))}
    </ul>
  );
}

/** A dashed stamp: something the harness checked itself, not an agent's word for it. */
function Seal({ run, n }: { run: TestRun; n: number }) {
  return (
    <div className="test-run">
      <div className={`seal ${run.passed ? "ok" : "bad"}`}>
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <circle cx="20" cy="20" r="17" fill="none" stroke="currentColor" strokeWidth="2.5" />
          {run.passed ? (
            <path d="M11 20.5 L17.5 27 L29 13.5" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
          ) : (
            <path d="M13 13 L27 27 M27 13 L13 27" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
          )}
        </svg>
        <span className="big">
          Test run {n}: {run.passed ? "passed" : run.timedOut ? "ran out of time" : "failed"}
        </span>
        <span className="small">
          {run.command} · {(run.durationMs / 1000).toFixed(1)} s · run by the harness
          {run.isolated === undefined ? "" : run.isolated ? ", shut in a sandbox with no network" : ", not isolated from this machine"}
        </span>
      </div>
      <details className="output">
        <summary>What the tests printed</summary>
        {/* Test runners colour their output with control codes, which are noise on a page. */}
        <pre className="code" tabIndex={0}>{run.output.replace(/\u001b\[[0-9;]*m/g, "").trim() || "(nothing)"}</pre>
      </details>
    </div>
  );
}

function Approval({ doc, runId, canAct }: { doc: RunDocument; runId: string; canAct: boolean }) {
  const [declining, setDeclining] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const noteId = useId();
  const noteRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (declining) noteRef.current?.focus();
  }, [declining]);

  if (doc.approval.state === "signed") {
    return (
      <p className="stamp-line">
        <span className="stamp">{signedBy(doc.approval.by)}</span>
        <span className="note"> at {clock(doc.approval.at)}</span>
      </p>
    );
  }
  if (doc.approval.state === "declined") {
    return (
      <div className="declined">
        <p className="stamp-line">
          <span className="stamp bad">Declined by {doc.approval.by ?? "you"}</span>
          <span className="note"> at {clock(doc.approval.at)}</span>
        </p>
        {doc.approval.note && <p className="quote">{doc.approval.note}</p>}
      </div>
    );
  }
  if (doc.approval.state !== "waiting") return null;
  if (!canAct) return <p className="pending">The plan was waiting for a signature at this point.</p>;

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
    <div className="sign" role="group" aria-label="Your decision on the plan">
      <p>
        <strong>Nothing is written until you sign.</strong> Signing lets the developers start on the tasks above. Declining ends this run
        and changes nothing.
      </p>
      {declining ? (
        <form
          className="field"
          onSubmit={(event) => {
            event.preventDefault();
            void send(false);
          }}
        >
          <label htmlFor={noteId}>What should change?</label>
          <p className="hint" id={`${noteId}-hint`}>
            The team sees this as the reason the plan was declined.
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
            <p className="error" id={`${noteId}-error`} role="alert">
              {error}
            </p>
          )}
          <div className="actions">
            <button type="submit" className="btn solid" disabled={busy}>
              Decline the plan
            </button>
            <button type="button" className="btn plain" onClick={() => setDeclining(false)} disabled={busy}>
              Go back
            </button>
          </div>
        </form>
      ) : (
        <div className="actions">
          <button type="button" className="btn solid" onClick={() => void send(true)} disabled={busy}>
            Sign the plan
          </button>
          <button type="button" className="btn plain" onClick={() => setDeclining(true)} disabled={busy}>
            Decline
          </button>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

const STAGE_WORDS: Record<StageState, string> = { pending: "Not started", running: "In progress", done: "Done", skipped: "Skipped" };

function Spine({ doc }: { doc: RunDocument }) {
  const tasksDone = doc.tasks.filter((t) => t.state === "landed").length;
  const rows: { href: string; name: string; state: StageState; says: string; sub?: boolean }[] = [
    { href: "#sec-request", name: "Request", state: "done", says: "From you" },
    { href: "#sec-requirements", name: "Requirements", state: doc.stages.requirements, says: STAGE_WORDS[doc.stages.requirements] },
    { href: "#sec-architecture", name: "Architecture", state: doc.stages.architecture, says: STAGE_WORDS[doc.stages.architecture] },
    { href: "#sec-design", name: "Design", state: doc.stages.design, says: STAGE_WORDS[doc.stages.design] },
    {
      href: "#sec-plan",
      name: "Plan",
      state: doc.approval.state === "waiting" ? "running" : doc.stages.planning,
      says:
        doc.approval.state === "waiting"
          ? "Waiting for you"
          : doc.approval.state === "signed"
            ? signedBy(doc.approval.by)
            : doc.approval.state === "declined"
              ? "Declined"
              : STAGE_WORDS[doc.stages.planning],
    },
    {
      href: "#sec-changes",
      name: "Changes",
      state: doc.stages.implementation,
      says: doc.tasks.length > 0 ? `${tasksDone} of ${doc.tasks.length} in place` : STAGE_WORDS[doc.stages.implementation],
    },
    ...doc.tasks.map((t) => ({
      href: `#task-${t.id}`,
      name: `${t.id}, ${t.title}`,
      state: (t.state === "landed" ? "done" : t.state === "waiting" ? "pending" : "running") as StageState,
      says: TASK_STATE[t.state],
      sub: true,
    })),
    {
      href: "#sec-tests",
      name: "Tests",
      state: doc.stages.verification,
      says: doc.testRuns.length > 0 ? (doc.testRuns.at(-1)?.passed ? "Passing" : "Failing") : STAGE_WORDS[doc.stages.verification],
    },
    { href: "#sec-security", name: "Security", state: doc.stages.security, says: STAGE_WORDS[doc.stages.security] },
    { href: "#sec-release", name: "Release", state: doc.stages.release, says: STAGE_WORDS[doc.stages.release] },
  ];
  return (
    <nav className="spine desk" aria-label="Sections of this case file">
      <ol className="rows">
        {rows.map((row) => (
          <li key={row.href} className={`row-item s-${row.state}${row.sub ? " sub" : ""}`}>
            <a className="row" href={row.href}>
              <span className="row-name">{row.name}</span>
              <span className="st">{row.says}</span>
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

export function Meter({ label, used, limit, show = number }: { label: string; used: number; limit: number | undefined; show?: (n: number) => string }) {
  const percent = limit ? Math.min(100, (used / limit) * 100) : 0;
  return (
    <div className="meter">
      <div className="label">
        <span>{label}</span>
        <span>{limit ? `${show(used)} of ${show(limit)}` : show(used)}</span>
      </div>
      {limit !== undefined && (
        <div className="track" aria-hidden="true">
          <div className="fill" style={{ width: `${percent}%` }} />
        </div>
      )}
    </div>
  );
}

function Slips({ doc, liveText }: { doc: RunDocument; liveText: Map<string, LiveText> }) {
  // Whoever is writing something that has no place on the sheet yet gets a slip in the margin.
  const elsewhere = doc.writing.filter((w) => w.kind !== "change_set" && w.kind !== "review");
  const reviews = doc.tasks.flatMap((task) =>
    task.drafts
      .filter((draft) => draft.verdict === "sent_back")
      .map((draft) => ({ task, draft, resolved: task.drafts.some((later) => later.n > draft.n && later.verdict === "approved") })),
  );
  return (
    <aside className="margin desk" aria-label="Notes in the margin">
      {elsewhere.map((w) => (
        <div className="slip" key={`w-${w.agent}`}>
          <Writing ink={w.ink} live={liveText.get(w.agent)} what={kindWords(w.kind, w.subject)} />
        </div>
      ))}
      {reviews.map(({ task, draft, resolved }) => (
        <div className={`slip${resolved ? " resolved" : ""}`} key={`r-${draft.seq}`}>
          <p className="slip-head">
            <Badge ink="rv" /> Reviewer on {task.id}, draft {draft.n}
          </p>
          <Wet ink="rv" block>
            <FindingList findings={draft.findings} />
          </Wet>
          {resolved && (
            <p className="resolved-note">
              <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
                <path d="M4 10.5 L8.5 15 L16 6" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              Resolved by a later draft
            </p>
          )}
        </div>
      ))}
      {doc.triage.map((round, i) => (
        <div className="slip" key={`t-${round.seq}`}>
          <p className="slip-head">
            <Badge ink="tl" /> Tech lead on failed test run {i + 1}
          </p>
          <Wet ink="tl" block>
            <ul className="findings">
              {round.defects.map((defect, j) => (
                <li key={j}>
                  <span className="severity">{defect.owner === "qa" ? "the test is wrong" : `${defect.owner} is wrong`}</span> {defect.description}
                </li>
              ))}
            </ul>
          </Wet>
        </div>
      ))}
      <div className="legend">
        <p>A dashed stamp marks something the harness checked itself, such as a test run. Everything else on the page is an agent's writing.</p>
        <p>Coloured text has just been written. It turns black as it settles.</p>
      </div>
    </aside>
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
    <details className="fold inner">
      <summary>
        <h3 className="name">Everything that changed</h3>
        <span className="by">{plural(changes.length, "file")}, compared with the copy the run started from</span>
      </summary>
      <div className="inside wide">
        {changes.map((change) => (
          <figure className="file" key={change.path}>
            <figcaption>
              <span className="path">{change.path}</span> <span className="note">{change.change}</span>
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

export function RunView({ id }: { id: string }) {
  const run = useRun(id);
  const { doc } = run;
  const status = statusLine(doc);
  const [stopError, setStopError] = useState("");
  const scrubId = useId();
  const atEnd = run.following || run.position >= run.events.length;
  // Opening a run that is over shows it settled. Ink is for what happens while you watch.
  const settled = !run.live && run.following && !run.playing;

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
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Wait a frame so the part exists before it is scrolled to.
    const frame = requestAnimationFrame(() => document.getElementById(run.anchor ?? "")?.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" }));
    return () => cancelAnimationFrame(frame);
  }, [moving, run.anchor]);

  if (run.missing) {
    return (
      <div className="app">
        <main className="sheet lone" id="main">
          <h1>That run is not here</h1>
          <p className="lead">It may have been recorded on another computer, or the link is out of date.</p>
          <a className="btn solid" href="#runs">
            See all runs
          </a>
        </main>
      </div>
    );
  }

  const prd = doc.prd;
  const arch = doc.architecture;
  return (
    <div className={`app${settled ? " settled" : ""}`}>
      <a className="skip" href="#main">
        Skip to the case file
      </a>
      <header className="bar desk">
        <div className="bar-title">
          <a className="back" href="#runs">
            All runs
          </a>
          <p className="bar-name">{doc.title || "Opening the run"}</p>
          <p className="bar-status">{run.following ? status : run.positionLabel}</p>
          <p className="sr" aria-live="polite">
            {run.playing ? "" : status}
          </p>
        </div>
        <div className="controls">
          {run.events.length > 1 && (
            <>
              <button type="button" className="btn" onClick={run.playing ? run.pause : run.play}>
                {run.playing ? "Pause" : atEnd ? "Replay from the start" : "Play"}
              </button>
              <div className="scrub">
                <label htmlFor={scrubId}>Replay position</label>
                <input
                  id={scrubId}
                  type="range"
                  min={1}
                  max={run.events.length}
                  step={1}
                  value={run.position}
                  aria-valuetext={run.positionLabel}
                  onChange={(event) => run.seek(Number(event.target.value))}
                />
              </div>
              {!run.following && (
                <button type="button" className="btn" onClick={run.follow}>
                  {run.live ? "Back to live" : "Jump to the end"}
                </button>
              )}
            </>
          )}
          {run.live && !isStatic && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setStopError("");
                void stopRun(id).catch((problem: unknown) => setStopError(problem instanceof ApiError ? problem.message : "The run could not be stopped."));
              }}
            >
              Stop the run
            </button>
          )}
          {stopError && (
            <p className="error on-desk" role="alert">
              {stopError}
            </p>
          )}
        </div>
      </header>

      <div className="frame">
        <Spine doc={doc} />

        <main className="sheet" id="main">
          <span className="crop tl" aria-hidden="true" />
          <span className="crop tr" aria-hidden="true" />
          <span className="crop bl" aria-hidden="true" />
          <span className="crop br" aria-hidden="true" />
          <h1>{doc.title || "Opening the run"}</h1>
          <p className="lead">A case file written by the team. Coloured text has just been written. Text in black has settled.</p>

          {doc.members.length > 0 && (
            <ul className="team" aria-label="Who is on this run">
              {doc.members.map((member) => (
                <li key={member.ink} className={`member${member.writing ? " live" : ""}`}>
                  <Badge ink={member.ink} />
                  {member.name}
                  {member.writing && <span className="sr">, writing {member.writing}</span>}
                </li>
              ))}
            </ul>
          )}

          {(doc.status === "failed" || doc.status === "escalated") && (
            <div className="stopped" role="status">
              <h2>{doc.status === "escalated" ? "The team stopped and asked for help" : "The run stopped"}</h2>
              <p>{sentence(doc.reason ?? "No reason was recorded.")}</p>
            </div>
          )}

          <Fold id="sec-request" name="Request" by="From you" open={!prd}>
            <p className="prose">{doc.body || "No details were given beyond the title."}</p>
          </Fold>

          {prd ? (
            <Fold id="sec-requirements" name="Requirements" by={`${plural(prd.acceptanceCriteria.length, "acceptance criterion", "acceptance criteria")}, written by the product owner`} open={!arch}>
              <Wet ink="po" block>
                <p className="prose">{prd.problem}</p>
                <ol className="criteria">
                  {prd.acceptanceCriteria.map((criterion) => (
                    <li key={criterion.id}>
                      <span className="crit-id">{criterion.id}</span> {criterion.statement}
                    </li>
                  ))}
                </ol>
                {(prd.constraints?.length ?? 0) > 0 && (
                  <p className="prose small">
                    <strong>Constraints.</strong> {prd.constraints?.join(" ")}
                  </p>
                )}
              </Wet>
            </Fold>
          ) : (
            <Pending id="sec-requirements" name="Requirements" state={doc.stages.requirements} />
          )}

          {arch ? (
            <Fold id="sec-architecture" name="Architecture" by={`${plural(arch.interfaces.length, "contract")}, written by the architect`} open={doc.tasks.length === 0}>
              <Wet ink="ar" block>
                <p className="prose">{arch.approach}</p>
                <dl className="contracts">
                  {arch.interfaces.map((contract) => (
                    <div key={contract.file}>
                      <dt className="path">{contract.file}</dt>
                      <dd>
                        <pre className="code compact">{contract.contract}</pre>
                      </dd>
                    </div>
                  ))}
                </dl>
                {arch.decisions.length > 0 && (
                  <ul className="decisions">
                    {arch.decisions.map((decision) => (
                      <li key={decision.title}>
                        <strong>{decision.title}.</strong> {decision.decision}
                      </li>
                    ))}
                  </ul>
                )}
              </Wet>
            </Fold>
          ) : (
            <Pending id="sec-architecture" name="Architecture" state={doc.stages.architecture} />
          )}

          {doc.design ? (
            <Fold id="sec-design" name="Design" by={`${plural(doc.design.screens.length, "screen")}, written by the designer`}>
              <Wet ink="de" block>
                <ul className="decisions">
                  {doc.design.screens.map((screen) => (
                    <li key={screen.name}>
                      <strong>{screen.name}.</strong> {screen.purpose}
                    </li>
                  ))}
                </ul>
                <p className="prose small">
                  <strong>Accessibility.</strong> {doc.design.accessibility.join(" ")}
                </p>
              </Wet>
            </Fold>
          ) : doc.stages.design === "skipped" ? (
            <p className="skipped" id="sec-design">
              <strong>Design</strong>Skipped. {doc.designSkipped ? `${doc.designSkipped.charAt(0).toUpperCase()}${doc.designSkipped.slice(1)}.` : ""}
            </p>
          ) : (
            <Pending id="sec-design" name="Design" state={doc.stages.design} />
          )}

          {doc.tasks.length > 0 ? (
            <section className="sec" id="sec-plan" aria-labelledby="h-plan">
              <div className="sec-head">
                <h2 id="h-plan">Plan</h2>
                <span className="by">{plural(doc.tasks.length, "task")}, written by the tech lead</span>
              </div>
              <Wet ink="tl" block>
                <ol className="plan">
                  {doc.tasks.map((task) => (
                    <li key={task.id}>
                      <strong>
                        {task.id}. {task.title}
                      </strong>
                      {task.dependsOn.length > 0 && <span className="note"> after {task.dependsOn.join(", ")}</span>}
                      <br />
                      <span className="plan-desc">{task.description}</span>
                      <br />
                      <span className="path">{task.files.join(", ")}</span>
                    </li>
                  ))}
                </ol>
              </Wet>
              <Approval doc={doc} runId={id} canAct={run.live && run.following && !isStatic} />
            </section>
          ) : (
            <Pending id="sec-plan" name="Plan" state={doc.stages.planning} />
          )}

          <section className="sec" id="sec-changes" aria-labelledby="h-changes">
            <div className="sec-head">
              <h2 id="h-changes">Changes</h2>
              <span className="by">
                {doc.stages.implementation === "pending"
                  ? "Starts when the plan is signed"
                  : `${doc.tasks.filter((t) => t.state === "landed").length} of ${doc.tasks.length} reviewed and in place`}
              </span>
            </div>
            {doc.stages.implementation !== "pending" && (
              <div className="tasks">
                {doc.tasks.map((task) => (
                  <Task key={task.id} task={task} liveText={run.liveText} writing={doc.writing} />
                ))}
              </div>
            )}
          </section>

          <section className="sec" id="sec-tests" aria-labelledby="h-tests">
            <div className="sec-head">
              <h2 id="h-tests">Tests</h2>
              <span className="by">
                {doc.suite ? `${plural(doc.suite.files.length, "test file")}, written by QA without seeing the code` : STAGE_WORDS[doc.stages.verification]}
              </span>
            </div>
            {doc.suite && (
              <Wet ink="qa" block key={doc.suite.version}>
                <ul className="tests">
                  {doc.suite.covers.map((cover, i) => (
                    <li key={i}>
                      <span className="crit-id">{cover.criterion}</span> {cover.test}
                    </li>
                  ))}
                </ul>
                <details className="earlier">
                  <summary>Read the tests</summary>
                  {doc.suite.files.map((file) => (
                    <FileBody key={file.path} path={file.path} content={file.content} />
                  ))}
                </details>
              </Wet>
            )}
            {doc.testRuns.map((testRun, i) => (
              <Seal key={testRun.seq} run={testRun} n={i + 1} />
            ))}
            {doc.stages.verification === "running" && doc.writing.length === 0 && doc.suite && (
              <p className="running">
                <span className="spinner" aria-hidden="true" />
                The harness is running the tests
              </p>
            )}
          </section>

          <section className="sec" id="sec-security" aria-labelledby="h-security">
            <div className="sec-head">
              <h2 id="h-security">Security</h2>
              <span className="by">{doc.security ? "Reviewed by security" : STAGE_WORDS[doc.stages.security]}</span>
            </div>
            {doc.security && (
              <Wet ink="se" block>
                <p className="stamp-line">
                  <span className={`stamp${doc.security.verdict === "pass" ? "" : " bad"}`}>
                    <Badge ink="se" /> {doc.security.verdict === "pass" ? "Nothing blocking found" : "Blocked"}
                  </span>
                </p>
                <FindingList findings={doc.security.findings} />
              </Wet>
            )}
          </section>

          <section className="sec" id="sec-release" aria-labelledby="h-release">
            <div className="sec-head">
              <h2 id="h-release">Release</h2>
              <span className="by">{doc.release ? "Draft pull request, written by release" : STAGE_WORDS[doc.stages.release]}</span>
            </div>
            {doc.release && (
              <Wet ink="re" block>
                <p className="pr-title">{doc.release.title}</p>
                <p className="prose">{doc.release.summary}</p>
                <ul className="decisions">
                  {doc.release.changes.map((change, i) => (
                    <li key={i}>{change}</li>
                  ))}
                </ul>
                {doc.release.risks.length > 0 && (
                  <p className="prose small">
                    <strong>Risks.</strong> {doc.release.risks.join(" ")}
                  </p>
                )}
              </Wet>
            )}
            {doc.status === "succeeded" && (
              <div className="seal ok final">
                <svg viewBox="0 0 40 40" aria-hidden="true">
                  <circle cx="20" cy="20" r="17" fill="none" stroke="currentColor" strokeWidth="2.5" />
                  <path d="M11 20.5 L17.5 27 L29 13.5" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span className="big">Finished</span>
                <span className="small">
                  {plural(doc.modelCalls, "model call")} · {number(doc.tokens)} tokens · every gate passed
                </span>
              </div>
            )}
            {!run.live && atEnd && <FinalChanges runId={id} when={doc.seq} />}
          </section>

          {(doc.sentBack.length > 0 || doc.lookups.length > 0) && (
            <details className="fold" id="sec-harness">
              <summary>
                <h2 className="name">What the harness did</h2>
                <span className="by">
                  {plural(doc.sentBack.length, "reply", "replies")} sent back, {plural(doc.lookups.length, "file lookup")}
                </span>
              </summary>
              <div className="inside wide">
                {doc.sentBack.length > 0 && (
                  <ul className="harness">
                    {doc.sentBack.map((item) => (
                      <li key={item.seq}>
                        <Badge ink={item.ink} /> <strong>{kindWords(item.kind, item.subject)}</strong> was sent back: {item.errors.join(" ")}
                      </li>
                    ))}
                  </ul>
                )}
                {doc.lookups.length > 0 && (
                  <ul className="harness">
                    {doc.lookups.map((lookup) => (
                      <li key={lookup.seq}>
                        <Badge ink={lookup.ink} /> {lookup.tool === "read_file" ? "read" : lookup.tool === "search" ? "searched for" : "listed"}{" "}
                        <span className="path">{lookup.target}</span>
                        {lookup.ok ? "" : " (refused)"}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </details>
          )}
        </main>

        <Slips doc={doc} liveText={run.liveText} />
      </div>

      <footer className="foot desk">
        <Meter label="Model calls" used={doc.modelCalls} limit={doc.limits?.maxModelCalls} />
        <Meter label="Tokens" used={doc.tokens} limit={doc.limits?.maxTokens} />
        <p className="foot-note">
          {doc.limits ? "The run stops by itself at either limit. " : ""}
          {doc.models ? `Model: ${doc.models.strong}${doc.models.fast !== doc.models.strong ? `, with ${doc.models.fast} for the lighter roles` : ""}.` : ""}
        </p>
      </footer>
    </div>
  );
}

function Pending({ id, name, state }: { id: string; name: string; state: StageState }) {
  return (
    <p className="skipped" id={id}>
      <strong>{name}</strong>
      {state === "running" ? "Being written now." : "Not started yet."}
    </p>
  );
}
