/**
 * Messages to the owner's phone: whether they are sent, what about, and where they go.
 *
 * The panel says plainly what a message holds and who carries it, because the carrier is someone else's
 * service. The one thing the owner has to take from here to their phone is the topic's name, so it is shown in a
 * field they can select and copy.
 */
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, renameNotifyTopic, saveNotify, testNotify, type NotifyKind, type ServerState } from "./data.js";
import { Key, Notice, Panel, Tag } from "./lcd/ui.js";

const KINDS: { kind: NotifyKind; name: string; says: string }[] = [
  { kind: "plan", name: "A plan is waiting for you", says: "The team writes no code until you approve it." },
  { kind: "tool", name: "An agent asks to use a tool", says: "Its work waits for your yes or no." },
  { kind: "ended", name: "A run ends", says: "Finished, or stopped short. Not when you stopped it yourself." },
  { kind: "orders", name: "A standing order did not start", says: "It could not, or it skipped a start." },
];

const when = (iso: string): string => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const hostOf = (address: string): string => {
  try {
    return new URL(address).host;
  } catch {
    return address;
  }
};
/** An address only this computer can open. A message that links to it leads nowhere from a phone. */
const onlyHere = (address: string): boolean => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(address);

export function Notifications({ state, onState }: { state: ServerState; onState: (next: ServerState) => void }): ReactNode {
  const id = useId();
  const notify = state.notify;
  const [about, setAbout] = useState<Record<NotifyKind, boolean>>(notify?.about ?? { plan: true, tool: true, ended: true, orders: true });
  const [names, setNames] = useState(notify?.names ?? true);
  const [server, setServer] = useState("");
  const [topic, setTopic] = useState("");
  const [token, setToken] = useState("");
  const [dropToken, setDropToken] = useState(false);
  const [hook, setHook] = useState("");
  const [dropHook, setDropHook] = useState(false);
  const [busy, setBusy] = useState<"" | "on" | "off" | "save" | "test" | "rename">("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [renaming, setRenaming] = useState(false);
  const main = useRef<HTMLButtonElement>(null);
  const kept = JSON.stringify([notify?.about, notify?.names]);
  // What is kept changed under the form: by a save here, or in another tab.
  useEffect(() => {
    if (notify === null) return;
    setAbout(notify.about);
    setNames(notify.names);
  }, [kept]); // eslint-disable-line react-hooks/exhaustive-deps
  if (notify === null) return null;

  const ntfy = notify.ntfy;
  const own = ntfy !== null && ntfy.server !== notify.standard;
  const run = async (what: "on" | "off" | "save" | "test" | "rename", work: () => Promise<ServerState>, done: (next: ServerState) => string): Promise<void> => {
    setError("");
    setNote("");
    setBusy(what);
    try {
      const next = await work();
      onState(next);
      setNote(done(next));
      setToken("");
      setHook("");
      setTopic("");
      setServer("");
      setDropToken(false);
      setDropHook(false);
      setRenaming(false);
      // The keys that only an "on" panel has go when it is turned off. Focus moves to the one key that is left.
      if (what === "off") main.current?.focus();
    } catch (problem) {
      // The key that was pressed keeps the focus, and what went wrong is said aloud from where it is written.
      setError(problem instanceof ApiError ? problem.message : "That did not go through. Try again.");
    }
    setBusy("");
  };
  const typed = (): Parameters<typeof saveNotify>[0] => ({
    on: true,
    about,
    names,
    ...(server.trim() === "" ? {} : { server: server.trim() }),
    ...(topic.trim() === "" ? {} : { topic: topic.trim() }),
    ...(token.trim() === "" ? {} : { token: token.trim() }),
    ...(dropToken ? { removeToken: true } : {}),
    ...(hook.trim() === "" ? {} : { webhook: hook.trim() }),
    ...(dropHook ? { removeWebhook: true } : {}),
  });
  const save = (): Promise<void> =>
    run(notify.on ? "save" : "on", () => saveNotify(typed()), (next) =>
      notify.on
        ? "Saved."
        : `Messages are on, and one was sent to try it. Follow the topic below on your phone to see it${next.notify?.ntfy?.server === notify.standard ? "" : `, on ${hostOf(next.notify?.ntfy?.server ?? "")}`}.`,
    );
  const off = (): Promise<void> => run("off", () => saveNotify({ on: false }), () => "Messages are off. Nothing is sent, from this moment.");
  const test = (): Promise<void> => run("test", testNotify, () => "A test message was sent. It should be on your phone within a few seconds.");
  const rename = (): Promise<void> => run("rename", renameNotifyTopic, () => "The topic has a new name, and a message was sent to it. Follow the new name on your phone, and stop following the old one.");

  return (
    <Panel id="sec-notify" title="Messages to your phone" side={notify.on ? <Tag>On</Tag> : <Tag dim>Off</Tag>}>
      <p className="prose">
        Sends a short message to your phone when a run needs you: its plan is ready, or an agent asks to use a tool. With runs that start by themselves, this is how
        you hear that one is waiting.
      </p>
      <p className="prose">
        Messages go through ntfy, a service run by someone else, and on to your phone through Apple's or Google's own notifications. So a message says only which run
        it is about and why, with a link back here. It never holds code, a plan, or anything an agent wrote.
      </p>

      {ntfy !== null && (
        <div className="fld">
          <label htmlFor={`${id}-shown`}>The topic to follow on your phone</label>
          <p className="hint" id={`${id}-shown-hint`}>
            Install the ntfy app, add a subscription, and enter this name{own ? `, with ${ntfy.server} as the server` : ""}. Anyone who has the name can read these
            messages, so keep it to yourself.
          </p>
          <input id={`${id}-shown`} type="text" readOnly value={ntfy.topic} aria-describedby={`${id}-shown-hint`} onFocus={(event) => event.target.select()} spellCheck={false} />
        </div>
      )}
      {notify.on && notify.link !== "" && (
        <p className="hint" style={{ marginTop: 12 }}>
          A message links back to {notify.link}.{ntfy?.hasToken === true ? " An access token is kept on this machine for the ntfy server." : ""}
          {notify.webhook !== null ? ` Each message is also posted to ${notify.webhook}.` : ""}
        </p>
      )}
      {notify.on && onlyHere(notify.link) && (
        <Notice>
          That address opens on this computer only, so the link in a message leads nowhere from your phone. Open the app at the address your phone uses for it, and
          save here again.
        </Notice>
      )}
      {notify.on && notify.last !== null && !notify.last.ok && (
        <p className="warn">
          <span>
            The last message, at {when(notify.last.at)}, did not go: {notify.last.error}.
          </span>
        </p>
      )}

      <form
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void save();
        }}
        noValidate
      >
        <fieldset className="fld">
          <legend>Send a message when</legend>
          <div className="who">
            {KINDS.map((one) => (
              <label className="choice" key={one.kind}>
                <input type="checkbox" checked={about[one.kind]} onChange={(event) => setAbout({ ...about, [one.kind]: event.target.checked })} />
                <span>
                  <strong>{one.name}</strong>
                  <span className="hint">{one.says}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="fld">
          <legend>What a message says</legend>
          <label className="choice">
            <input type="checkbox" checked={names} onChange={(event) => setNames(event.target.checked)} />
            <span>
              <strong>Name the run</strong>
              <span className="hint">The title you gave it, or the issue's. Left unticked, a message says only that a run needs you.</span>
            </span>
          </label>
        </fieldset>

        <details className="more">
          <summary>
            <span className="fold-mark" aria-hidden="true" />
            Where they go
            <span className="lbl">Optional</span>
          </summary>
          <div className="more-in">
            <div className="fld">
              <label htmlFor={`${id}-server`}>ntfy server</label>
              <p className="hint" id={`${id}-server-hint`}>
                {ntfy === null ? `Left empty, ${notify.standard} is used.` : `Now ${ntfy.server}. Leave this empty to keep it.`} A server of your own keeps the messages off someone else's, though a
                phone still gets them through Apple or Google.
              </p>
              <input id={`${id}-server`} type="text" value={server} onChange={(event) => setServer(event.target.value)} aria-describedby={`${id}-server-hint`} autoComplete="off" autoCapitalize="off" spellCheck={false} />
            </div>
            <div className="fld">
              <label htmlFor={`${id}-topic`}>A topic name of your own</label>
              <p className="hint" id={`${id}-topic-hint`}>
                Left empty, the app {ntfy === null ? "makes a name nobody could guess" : "keeps the name above"}. A name of your own has to be 16 characters or more, unless the server asks for
                an access token.
              </p>
              <input id={`${id}-topic`} type="text" value={topic} onChange={(event) => setTopic(event.target.value)} aria-describedby={`${id}-topic-hint`} autoComplete="off" autoCapitalize="off" spellCheck={false} />
            </div>
            <div className="fld">
              <label htmlFor={`${id}-token`}>{ntfy?.hasToken === true ? "Replace the access token" : "Access token"}</label>
              <p className="hint" id={`${id}-token-hint`}>
                Only where the server asks for one. It is kept in a file on this machine that no run can read, sent to that server alone, and never shown again.
              </p>
              <input id={`${id}-token`} type="password" value={token} onChange={(event) => setToken(event.target.value)} aria-describedby={`${id}-token-hint`} autoComplete="off" autoCapitalize="off" spellCheck={false} />
              {ntfy?.hasToken === true && (
                <label className="choice">
                  <input type="checkbox" checked={dropToken} onChange={(event) => setDropToken(event.target.checked)} />
                  <span>
                    <strong>Forget the saved token</strong>
                  </span>
                </label>
              )}
            </div>
            <div className="fld">
              <label htmlFor={`${id}-hook`}>{notify.webhook !== null ? "Replace the second address" : "A second address"}</label>
              <p className="hint" id={`${id}-hook-hint`}>
                For an automation of your own. Each message is also posted there as JSON, with its title, its text and its link. The address can hold a secret, so only
                its host is shown again{notify.webhook !== null ? `: ${notify.webhook}` : ""}.
              </p>
              <input id={`${id}-hook`} type="password" value={hook} onChange={(event) => setHook(event.target.value)} aria-describedby={`${id}-hook-hint`} autoComplete="off" autoCapitalize="off" spellCheck={false} />
              {notify.webhook !== null && (
                <label className="choice">
                  <input type="checkbox" checked={dropHook} onChange={(event) => setDropHook(event.target.checked)} />
                  <span>
                    <strong>Stop posting to {notify.webhook}</strong>
                  </span>
                </label>
              )}
            </div>
          </div>
        </details>

        {error && (
          <p className="err" role="alert">
            {error}
          </p>
        )}
        <div className="keys end">
          <Key type="submit" className="btn on" busy={busy !== ""} ref={main}>
            {notify.on ? (busy === "save" ? "Saving" : "Save") : busy === "on" ? "Sending one to try it" : "Turn messages on"}
          </Key>
          {notify.on && (
            <>
              <Key type="button" className="btn" onClick={() => void test()} busy={busy !== ""}>
                {busy === "test" ? "Sending" : "Send a test"}
              </Key>
              {renaming ? (
                <>
                  <Key type="button" className="btn" onClick={() => void rename()} busy={busy !== ""}>
                    {busy === "rename" ? "Changing it" : "Yes, change the name"}
                  </Key>
                  <Key type="button" className="btn" onClick={() => setRenaming(false)} busy={busy !== ""}>
                    Keep it
                  </Key>
                </>
              ) : (
                <Key type="button" className="btn" onClick={() => setRenaming(true)} busy={busy !== ""}>
                  New topic name
                </Key>
              )}
              <Key type="button" className="btn" onClick={() => void off()} busy={busy !== ""}>
                {busy === "off" ? "Turning them off" : "Turn messages off"}
              </Key>
            </>
          )}
        </div>
        {!notify.on && <p className="hint">Turning them on sends one message first, to find out here whether it goes.</p>}
        {renaming && <p className="hint">A new name cuts off anyone who has the old one. Your phone stops hearing too, until you follow the new name there.</p>}
      </form>
      <p className="saved" role="status">
        {note}
      </p>
    </Panel>
  );
}
