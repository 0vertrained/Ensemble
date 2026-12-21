/**
 * Pull requests on GitHub: whether a finished run can be opened there as a draft, with which token, and on
 * which repositories.
 *
 * This is the one way a run's commits ever leave the machine, so the panel says exactly what it does, what it
 * risks and what it never does before anything is asked for. The token goes one way: it is typed here, kept on
 * the server, and never shown again. Turning it on asks GitHub about each repository first, and what GitHub said
 * is shown.
 */
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, saveGithub, type RepoCheck, type ServerState } from "./data.js";
import { AskFirst, Key, Panel, Tag } from "./lcd/ui.js";

type Doing = "" | "on" | "save" | "off" | "forget";

export function PullRequests({ state, onState }: { state: ServerState; onState: (next: ServerState) => void }): ReactNode {
  const id = useId();
  const github = state.github ?? null;
  const [token, setToken] = useState("");
  const [repos, setRepos] = useState((github?.repos ?? []).join("\n"));
  const [busy, setBusy] = useState<Doing>("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [checked, setChecked] = useState<RepoCheck[]>([]);
  const [forgetting, setForgetting] = useState(false);
  const main = useRef<HTMLButtonElement>(null);
  const kept = (github?.repos ?? []).join("\n");
  // What is kept changed under the form: by a save here, or in another tab.
  useEffect(() => {
    setRepos(kept);
  }, [kept]);
  if (github === null) return null;

  const run = async (what: Exclude<Doing, "">, change: Parameters<typeof saveGithub>[0], done: string): Promise<void> => {
    setError("");
    setNote("");
    setChecked([]);
    setBusy(what);
    try {
      const { checked: said = [], ...next } = await saveGithub(change);
      onState(next);
      setChecked(said);
      setNote(done);
      setToken("");
      if (what === "forget") setForgetting(false);
      // The keys that only an "on" panel has go when it is turned off. Focus moves to the one key that is always there.
      if (what === "off" || what === "forget") main.current?.focus();
    } catch (problem) {
      // The key that was pressed keeps the focus, and what went wrong is said aloud from where it is written.
      setError(problem instanceof ApiError ? problem.message : "That did not go through. Try again.");
    }
    setBusy("");
  };
  const listed = (): string[] =>
    repos
      .split(/[\n,]/)
      .map((line) => line.trim())
      .filter((line) => line !== "");
  const save = (): Promise<void> =>
    run(github.on ? "save" : "on", { on: true, repos: listed(), ...(token.trim() === "" ? {} : { token: token.trim() }) }, github.on ? "Saved. GitHub was asked about each repository again." : "Pull requests are on.");
  const off = (): Promise<void> => run("off", { on: false }, "Pull requests are off. Nothing is sent to GitHub, from this moment.");
  const forget = (): Promise<void> => run("forget", { on: false, removeToken: true }, "The token is forgotten, and pull requests are off.");

  return (
    <Panel id="sec-github" title="Pull requests on GitHub" side={github.on ? <Tag>On</Tag> : <Tag dim>Off</Tag>}>
      <p className="prose">
        When a run that worked on a repository from GitHub finishes with every check passed, you can have its work opened there as a draft pull request. It happens only
        when you press for it on that run's page, one run at a time. No agent can ask for it, and nothing does it by itself.
      </p>
      <p className="prose">
        It writes only to the repositories you list here: a fork, where a mistake costs nothing, or a repository your account administers. A run&apos;s branch is pushed and one
        draft is opened, and a run that answers the draft adds its commits to that branch. Nothing is merged or forced, and nothing else on GitHub is changed.
      </p>
      <p className="prose">
        If a repository has workflows, GitHub may run them on the team&apos;s code as soon as its branch arrives, with the secrets they are given. A new fork has them off. A repository
        of your own may well have them on, so list one only where that is all right with you. A run that changed a workflow itself is never pushed.
      </p>
      <p className="prose">
        What comes back on a draft, its reviews, comments and checks, is read when you press for it on the run&apos;s page. Reading writes nothing to GitHub.
      </p>

      <form
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void save();
        }}
        noValidate
      >
        <div className="fld">
          <label htmlFor={`${id}-token`}>{github.token ? "Replace the GitHub token" : "A GitHub token"}</label>
          <p className="hint" id={`${id}-token-hint`}>
            On GitHub, open Settings, then Developer settings, then Personal access tokens, and make a fine-grained token. Give it access to the repositories you list below and
            no others, with Contents and Pull requests set to Read and write. Leave Workflows at No access. To read what the checks on a draft said, also set Checks, Commit
            statuses and Actions to Read-only.{github.token ? " One is saved now: leave this empty to keep it." : ""}
          </p>
          <input
            id={`${id}-token`}
            type="password"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            aria-describedby={`${id}-token-hint ${id}-token-care`}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
          />
          <p className="hint" id={`${id}-token-care`} style={{ marginTop: 9 }}>
            Whoever has the token can write to those repositories, so it is kept in a file on this machine that no run can read, sent to GitHub alone, and never shown again.
          </p>
          {github.token && (
            <>
              <div className="keys" style={{ marginTop: 9 }}>
                <AskFirst
                  asking={forgetting}
                  onAsking={setForgetting}
                  onYes={() => void forget()}
                  ask="Forget the saved token"
                  yes={busy === "forget" ? "Forgetting it" : "Yes, forget it"}
                  busy={busy !== ""}
                />
              </div>
              {forgetting && (
                <p className="hint">
                  {github.on ? "Pull requests are turned off as well. " : ""}The token itself still works on GitHub, for whoever has it, until you delete it there.
                </p>
              )}
            </>
          )}
        </div>

        <div className="fld">
          <label htmlFor={`${id}-repos`}>The repositories a pull request may be opened on</label>
          <p className="hint" id={`${id}-repos-hint`}>
            As owner/name, one to a line: a fork, or one your account administers. A run on any other repository is refused, whatever the token could reach.
          </p>
          <textarea id={`${id}-repos`} className="low" rows={3} value={repos} onChange={(event) => setRepos(event.target.value)} aria-describedby={`${id}-repos-hint`} autoComplete="off" autoCapitalize="off" spellCheck={false} />
        </div>

        {error && (
          <p className="err" role="alert">
            {error}
          </p>
        )}
        <div className="keys end">
          <Key type="submit" className="btn on" busy={busy !== ""} ref={main}>
            {github.on ? (busy === "save" ? "Asking GitHub" : "Save") : busy === "on" ? "Asking GitHub" : "Turn pull requests on"}
          </Key>
          {github.on && (
            <Key type="button" className="btn" onClick={() => void off()} busy={busy !== ""}>
              {busy === "off" ? "Turning them off" : "Turn pull requests off"}
            </Key>
          )}
        </div>
        <p className="hint">
          {github.on ? "Saving asks GitHub about each repository again." : "Turning them on asks GitHub about each repository first."} It is asked whether the repository is yours to
          write to and whether a push would be let in. Nothing is sent to it.
        </p>
      </form>
      <p className="saved" role="status">
        {note}
      </p>
      {checked.length > 0 && (
        <ul className="lines" aria-label="What GitHub said about each repository">
          {checked.map((one) => (
            <li key={one.repo} className="hang">
              <span className="path">{one.repo}</span>
              <span>{one.said}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
