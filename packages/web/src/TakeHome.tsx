/**
 * Taking a finished run's work out of the app: onto a branch in the folder its project was copied from, and as a
 * patch. The branch is the one thing the app ever writes in a folder of the owner's, so it asks first, and what it
 * asks is what it does: the server has worked the branch out in full before the page offers it.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError, getTaking, patchAddress, takeHome, type RunSummary, type Taking } from "./data.js";
import { AskFirst, Labelled, plural } from "./lcd/ui.js";
import type { RunDocument } from "./model/document.js";

/**
 * What can be done with the run's work as things stand, asked once the run is over and again whenever `when`
 * changes. Null until the server has said. While the page listens to the run again, what was said last stands.
 */
function useTaking(runId: string, shown: boolean, live: boolean, when: unknown): [Taking | null, (taking: Taking) => void] {
  const [taking, setTaking] = useState<Taking | null>(null);
  const asks = shown && !live;
  useEffect(() => {
    if (!asks) return;
    let current = true;
    void getTaking(runId).then(
      (found) => current && setTaking(found),
      () => current && setTaking(null),
    );
    return () => {
      current = false;
    };
  }, [runId, asks, when]);
  return [shown ? taking : null, setTaking];
}

interface TakeHomeProps {
  runId: string;
  doc: RunDocument;
  /** The run as the server lists it. Absent on a page with no server. */
  summary: RunSummary | undefined;
  /** The page shows the run's end, and there is a server to ask. */
  atEnd: boolean;
  /** The page is listening to the run. */
  live: boolean;
  /** The work was put on a branch, and the run's log has one more line. */
  onTaken: () => void;
}

export function TakeHome({ runId, doc, summary, atEnd, live, onTaken }: TakeHomeProps): ReactNode {
  const logged = doc.home?.branch;
  const [taking, setTaking] = useTaking(runId, atEnd, live, logged);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [added, setAdded] = useState(false);
  const what = useRef<HTMLUListElement>(null);
  // The key that was pressed is gone once the branch is there. Focus goes to what took its place.
  useEffect(() => {
    if (added) what.current?.focus({ preventScroll: true });
  }, [added]);

  const home = taking?.home;
  // The folder is asked where there is one to ask: a branch can be gone from it since the log was written.
  const branch = home === undefined ? logged : home.can || !home.there ? undefined : home.branch;
  const folder = home?.folder ?? summary?.folder;
  const add = async (): Promise<void> => {
    if (home?.can !== true) return;
    setError("");
    setBusy(true);
    try {
      await takeHome(runId);
      setTaking({ ...taking, home: { folder: home.folder, can: false, there: true, branch: home.branch } });
      setAsking(false);
      setAdded(true);
      onTaken();
    } catch (problem) {
      setError(problem instanceof ApiError ? problem.message : "That did not go through. Try again.");
    }
    setBusy(false);
  };

  const save = taking?.patch !== undefined && (
    <a className="btn" href={patchAddress(runId)} download={taking.patch.name}>
      Save as a patch
    </a>
  );
  const patchSays = taking?.patch !== undefined && (
    <p className="hint">
      A patch is one file that makes the same changes. In {home === undefined ? "a copy of the project" : "the folder"}, give it to git: <span className="path">{taking.patch.command}</span>
    </p>
  );
  if (branch !== undefined) {
    return (
      <>
        <div className="seal arrive">
          <span className="ic ink" aria-hidden="true" style={{ backgroundPosition: "-144px 0" }} />
          <span className="seal-big">On a branch in your folder</span>
          <span className="seal-small">
            <span className="path">{branch}</span>
            {folder === undefined ? "" : " in "}
            {folder !== undefined && <span className="path">{folder}</span>}, added when you pressed for it. Your files there are as they were.
          </span>
          <ul className="lines" ref={what} tabIndex={-1} aria-label="What to do with the branch, in that folder">
            <li>
              <Labelled name="Try it">
                <span className="path">git switch {branch}</span>
              </Labelled>
            </li>
            <li>
              <Labelled name="Take it">
                <span className="path">git merge {branch}</span>
              </Labelled>
            </li>
            <li>
              <Labelled name="Drop it">
                <span className="path">git branch -D {branch}</span>
              </Labelled>
            </li>
          </ul>
        </div>
        {save !== false && <div className="keys end">{save}</div>}
      </>
    );
  }
  if (home?.can === true) {
    return (
      <div className="pull">
        <h3 className="sub">Into your folder</h3>
        <p className="prose">
          This run&apos;s {plural(home.commits, "commit")} can be put on a new branch in <span className="path">{home.folder}</span>, the folder it worked on a copy of.
          {logged === undefined ? "" : " They were put there before, and that branch is not there now."}
        </p>
        <div className="keys">
          <AskFirst
            asking={asking}
            onAsking={(open) => {
              setError("");
              setAsking(open);
            }}
            onYes={() => void add()}
            ask="Put it on a branch"
            yes={busy ? "Adding the branch" : "Yes, add the branch"}
            keep="Not now"
            busy={busy}
          />
          {!asking && save}
        </div>
        {asking ? (
          <p className="hint">
            This adds the branch <span className="path">{home.branch}</span> to the git repository there. {home.says} Your files, and the branch you have checked out, stay as they are.
          </p>
        ) : (
          patchSays
        )}
        {error && (
          <p className="err" role="alert">
            {error}
          </p>
        )}
      </div>
    );
  }
  if (home === undefined && save === false) return null;
  return (
    <div className="pull">
      <h3 className="sub">{home === undefined ? "To take with you" : "Into your folder"}</h3>
      {home !== undefined && !home.can && !home.there && <p className="prose">{home.why}</p>}
      {save !== false && <div className="keys">{save}</div>}
      {patchSays}
    </div>
  );
}

/** What had landed before a run ended short. It is not put in anyone's folder, and is not lost either. */
export function KeepLanded({ runId, summary }: { runId: string; summary: RunSummary }): ReactNode {
  const commits = summary.commits ?? 0;
  const [taking] = useTaking(runId, commits > 0, summary.live, summary.status);
  if (taking?.patch === undefined) return null;
  return (
    <p className="hint stop-in">
      What had landed by then, {plural(commits, "commit")}, can be{" "}
      <a href={patchAddress(runId)} download={taking.patch.name}>
        saved as a patch
      </a>
      . In the project&apos;s folder, give it to git: <span className="path">{taking.patch.command}</span>
    </p>
  );
}
