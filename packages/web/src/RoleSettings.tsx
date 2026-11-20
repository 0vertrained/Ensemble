/**
 * The roles of the team: what the harness tells each one, and what the owner adds for every run. What is added
 * is the owner's own instruction, so it is not fenced off as material, but it cannot change what a role may do,
 * and the panel says so before anything is written. A run keeps what it was given when it began.
 */
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, saveRole, type RoleView, type ServerState } from "./data.js";
import { Key, Panel, Tag } from "./lcd/ui.js";

/** The most a role is told. The server holds to the same number and says so if it is passed. */
const MOST = 4_000;

export function RoleInstructions({ state, onState }: { state: ServerState; onState: (next: ServerState) => void }): ReactNode {
  const roles = state.roles ?? null;
  if (roles === null) return null;
  const told = roles.list.filter((role) => role.text !== "").length;
  return (
    <Panel id="sec-roles" title="Roles" side={told === 0 ? <Tag dim>As built</Tag> : <Tag>{told} told</Tag>}>
      <p className="prose">
        What you tell each role on every run, on top of what the harness tells it. Use it for what your team does that another would not: the conventions you hold to, what
        a reviewer should always ask about, how your tests are written.
      </p>
      <p className="prose">
        It cannot change what a role may do. Who may write which files, run commands or reach outside the project is held in code, whatever a role is told. A run keeps what
        it was given when it began, and its page shows what that was.
      </p>
      {roles.list.map((role) => (
        <RoleForm key={role.id} role={role} onState={onState} />
      ))}
      <p className="hint" style={{ marginTop: 12 }}>
        They are kept on the server as files, one a role, in <span className="path">{roles.folder}</span>. A file changed there counts from the next run.
      </p>
    </Panel>
  );
}

function RoleForm({ role, onState }: { role: RoleView; onState: (next: ServerState) => void }): ReactNode {
  const id = useId();
  const [text, setText] = useState(role.text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  // What is kept changed under the form: by a save here, in another tab, or in the file itself.
  useEffect(() => {
    setText(role.text);
  }, [role.text]);
  // "Product owner" is the product owner in a sentence, and "QA engineer" stays the QA engineer.
  const name = /^[A-Z][a-z]/.test(role.title) ? `${role.title.charAt(0).toLowerCase()}${role.title.slice(1)}` : role.title;
  const left = MOST - text.trim().length;
  const chars = (n: number): string => `${n.toLocaleString("en-US")} ${n === 1 ? "character" : "characters"}`;

  const save = async (): Promise<void> => {
    setError("");
    setNote("");
    setBusy(true);
    try {
      onState(await saveRole(role.id, text));
      setNote(text.trim() === "" ? `Cleared. From the next run, the ${name} is told only what the harness tells it.` : `Saved. The ${name} is told this from the next run on.`);
    } catch (problem) {
      setError(problem instanceof ApiError ? problem.message : "That did not go through. Try again.");
    }
    setBusy(false);
  };

  return (
    <details className="more role" id={`role-${role.id}`}>
      <summary>
        <span className="fold-mark" aria-hidden="true" />
        {role.title}
        {role.text !== "" && <Tag>Yours</Tag>}
      </summary>
      <div className="more-in">
        <p className="hint">
          <strong>What the harness tells it.</strong> {role.charter}
        </p>
        <form
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            void save();
          }}
          noValidate
        >
          <div className="fld">
            <label htmlFor={`${id}-text`}>What you tell the {name}</label>
            <p className="hint" id={`${id}-hint`}>
              {left >= 0 ? `${chars(left)} left of ${MOST.toLocaleString("en-US")}.` : `${chars(-left)} past the most, ${MOST.toLocaleString("en-US")}.`}{" "}
              Empty tells it nothing more.
            </p>
            <textarea
              id={`${id}-text`}
              value={text}
              onChange={(event) => setText(event.target.value)}
              aria-describedby={`${id}-hint${role.cut ? ` ${id}-cut` : ""}${error ? ` ${id}-error` : ""}`}
              aria-invalid={error === "" ? undefined : true}
            />
            {role.cut && (
              <p className="warn" id={`${id}-cut`}>
                The file holds more than a run is given. Only the first {MOST.toLocaleString("en-US")} characters reach the {name}.
              </p>
            )}
            {error && (
              <p className="err" id={`${id}-error`} role="alert">
                {error}
              </p>
            )}
          </div>
          <div className="keys end">
            <Key type="submit" className="btn on" busy={busy}>
              {busy ? "Saving" : `Save for the ${name}`}
            </Key>
          </div>
        </form>
        <p className="saved" role="status">
          {note}
        </p>
      </div>
    </details>
  );
}
