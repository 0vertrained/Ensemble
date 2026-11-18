/**
 * Messages to the owner's phone: whether they are sent, what about, and where they go.
 *
 * They go to one of two places: a Discord channel of the owner's, or the ntfy app. The panel says plainly what a
 * message holds and who carries it, because the carrier is someone else's service either way. One thing has to
 * be carried between here and the owner's phone: the address of a Discord webhook, brought here, or the name of
 * a ntfy topic, taken there. So the one is asked for and the other shown in a field of its own.
 */
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, renameNotifyTopic, saveNotify, testNotify, type NotifyKind, type NotifyView, type ServerState } from "./data.js";
import { AskFirst, Key, Notice, Panel, Tag } from "./lcd/ui.js";

const KINDS: { kind: NotifyKind; name: string; says: string }[] = [
  { kind: "plan", name: "A plan is waiting for you", says: "The team writes no code until you approve it." },
  { kind: "tool", name: "An agent asks to use a tool", says: "Its work waits for your yes or no." },
  { kind: "ended", name: "A run ends", says: "Finished, or stopped short. Not when you stopped it yourself." },
  { kind: "orders", name: "A standing order did not start", says: "It could not, or it skipped a start." },
];

type Place = NotifyView["to"];
type Doing = "" | "on" | "off" | "save" | "test" | "rename" | "forget";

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

/** Where to look for a message that was just sent. */
const lookFor = (view: NotifyView): string =>
  view.to === "discord"
    ? "Look for it in your Discord channel."
    : `Follow the topic shown above on your phone to see it${view.ntfy === null || view.ntfy.server === view.standard ? "" : `, on ${hostOf(view.ntfy.server)}`}.`;

export function Notifications({ state, onState }: { state: ServerState; onState: (next: ServerState) => void }): ReactNode {
  const id = useId();
  const notify = state.notify;
  const [to, setTo] = useState<Place>(notify?.to ?? "ntfy");
  const [about, setAbout] = useState<Record<NotifyKind, boolean>>(notify?.about ?? { plan: true, tool: true, ended: true, orders: true });
  const [names, setNames] = useState(notify?.names ?? true);
  const [discord, setDiscord] = useState("");
  const [discordWrong, setDiscordWrong] = useState("");
  const [server, setServer] = useState("");
  const [topic, setTopic] = useState("");
  const [token, setToken] = useState("");
  const [dropToken, setDropToken] = useState(false);
  const [hook, setHook] = useState("");
  const [dropHook, setDropHook] = useState(false);
  const [busy, setBusy] = useState<Doing>("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  /** A press that waits to be confirmed: a new name for the topic, or forgetting the Discord address. */
  const [asking, setAsking] = useState<"" | "rename" | "forget">("");
  const main = useRef<HTMLButtonElement>(null);
  const discordField = useRef<HTMLInputElement>(null);
  const kept = JSON.stringify([notify?.about, notify?.names, notify?.to]);
  // What is kept changed under the form: by a save here, or in another tab.
  useEffect(() => {
    if (notify === null) return;
    setAbout(notify.about);
    setNames(notify.names);
    setTo(notify.to);
  }, [kept]); // eslint-disable-line react-hooks/exhaustive-deps
  if (notify === null) return null;

  const ntfy = notify.ntfy;
  const own = ntfy !== null && ntfy.server !== notify.standard;
  const goesToDiscord = notify.on && notify.to === "discord";
  const run = async (what: Exclude<Doing, "">, work: () => Promise<ServerState>, done: (next: ServerState) => string): Promise<void> => {
    setError("");
    setNote("");
    setDiscordWrong("");
    setBusy(what);
    try {
      const next = await work();
      onState(next);
      setNote(done(next));
      setDiscord("");
      setToken("");
      setHook("");
      setTopic("");
      setServer("");
      setDropToken(false);
      setDropHook(false);
      // A question that was answered yes is over, and so is one about messages that are now off. One that is
      // still open when something else is saved is left open: closing it would take the focus from the key
      // that was pressed.
      if (what === "rename" || what === "forget" || what === "off") setAsking("");
      // The keys that only an "on" panel has go when it is turned off, and the key that forgets an address goes
      // with the address. Focus moves to the one key that is always there.
      if (what === "off" || what === "forget") main.current?.focus();
    } catch (problem) {
      // The key that was pressed keeps the focus, and what went wrong is said aloud from where it is written.
      setError(problem instanceof ApiError ? problem.message : "That did not go through. Try again.");
    }
    setBusy("");
  };
  /** Choose where the messages go. A question that was open about the other place goes with that place's fields. */
  const choose = (place: Place): void => {
    setAsking("");
    setDiscordWrong("");
    setTo(place);
  };
  const typed = (): Parameters<typeof saveNotify>[0] => ({
    on: true,
    to,
    about,
    names,
    // Only what is on the screen is sent: the fields of the place that was not chosen are not.
    ...(to === "discord"
      ? discord.trim() === ""
        ? {}
        : { discord: discord.trim() }
      : {
          ...(server.trim() === "" ? {} : { server: server.trim() }),
          ...(topic.trim() === "" ? {} : { topic: topic.trim() }),
          ...(token.trim() === "" ? {} : { token: token.trim() }),
          ...(dropToken ? { removeToken: true } : {}),
        }),
    ...(hook.trim() === "" ? {} : { webhook: hook.trim() }),
    ...(dropHook ? { removeWebhook: true } : {}),
  });
  const save = (): Promise<void> => {
    if (to === "discord" && !notify.discord && discord.trim() === "") {
      setError("");
      setNote("");
      setDiscordWrong("Paste the webhook's address here first. Discord gives you one when you make a webhook for a channel.");
      discordField.current?.focus();
      return Promise.resolve();
    }
    const was = notify;
    // A message is sent first whenever the place they go to changes. The app says whether one was: it is not
    // guessed here from what was typed.
    let tried = false;
    return run(
      was.on ? "save" : "on",
      async () => {
        const { tried: sent = false, ...next } = await saveNotify(typed());
        tried = sent;
        return next;
      },
      (next) => {
        const now = next.notify;
        if (now === null || !tried) return was.on ? "Saved." : "Messages are on.";
        return `${was.on ? "Saved" : "Messages are on"}, and one ${was.on ? "message " : ""}was sent to try it. ${lookFor(now)}`;
      },
    );
  };
  const off = (): Promise<void> => run("off", () => saveNotify({ on: false }), () => "Messages are off. Nothing is sent, from this moment.");
  const test = (): Promise<void> =>
    run("test", testNotify, (next) => (next.notify?.to === "discord" ? "A test message was sent. It should be in your Discord channel within a few seconds." : "A test message was sent. It should be on your phone within a few seconds."));
  const rename = (): Promise<void> => run("rename", renameNotifyTopic, () => "The topic has a new name, and a message was sent to it. Follow the new name on your phone, and stop following the old one.");
  // Messages that go to the address stop with it. Otherwise nothing else is changed: not even what is ticked here and not yet saved.
  const forget = (): Promise<void> =>
    run("forget", () => saveNotify({ on: goesToDiscord ? false : notify.on, removeDiscord: true }), () => (goesToDiscord ? "The address is forgotten, and messages are off." : "The address is forgotten."));

  /** How things are now, in a line: where the messages go and what they link back to. */
  const now = [
    notify.to === "discord" ? "Messages go to your Discord channel." : "Messages go to the ntfy app.",
    notify.link !== "" ? `A message links back to ${notify.link}.` : "",
    notify.to === "ntfy" && ntfy?.hasToken === true ? "An access token is kept on this machine for the ntfy server." : "",
    notify.webhook !== null ? `Each message is also posted to ${notify.webhook}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const discordHints = [`${id}-discord-hint`, `${id}-discord-care`, discordWrong === "" ? "" : `${id}-discord-wrong`].filter(Boolean).join(" ");
  return (
    <Panel id="sec-notify" title="Messages to your phone" side={notify.on ? <Tag>On</Tag> : <Tag dim>Off</Tag>}>
      <p className="prose">
        Sends a short message to your phone when a run needs you: its plan is ready, or an agent asks to use a tool. With runs that start by themselves, this is how
        you hear that one is waiting.
      </p>
      <p className="prose">
        Each message is carried by a service that someone else runs, Discord or ntfy as you choose below, and goes on to your phone through Apple's or Google's own
        notifications. So a message says only which run it is about and why, with a link back here. It never holds code, a plan, or anything an agent wrote.
      </p>

      {notify.on && now !== "" && (
        <p className="hint" style={{ marginTop: 12 }}>
          {now}
        </p>
      )}
      {goesToDiscord && <p className="hint">If a message is in the channel and your phone stayed quiet, set that channel's notifications in Discord to all messages.</p>}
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
          <legend>Send them to</legend>
          <label className="choice">
            <input type="radio" name={`${id}-to`} checked={to === "ntfy"} onChange={() => choose("ntfy")} />
            <span>
              <strong>The ntfy app</strong>
              <span className="hint">An app made for messages like these. You follow a topic in it, and no account is needed.</span>
            </span>
          </label>
          <label className="choice">
            <input type="radio" name={`${id}-to`} checked={to === "discord"} onChange={() => choose("discord")} />
            <span>
              <strong>A Discord channel</strong>
              <span className="hint">They arrive in the Discord app you already have, in a channel you choose.</span>
            </span>
          </label>
        </fieldset>

        {to === "discord" ? (
          <div className="fld">
            <label htmlFor={`${id}-discord`}>{notify.discord ? "Replace the webhook's address" : "The webhook's address"}</label>
            <p className="hint" id={`${id}-discord-hint`}>
              In Discord, open the settings of the server the channel is in, go to Integrations, and make a new webhook. Choose the channel it posts to, copy the
              webhook's URL, and paste it here.{notify.discord ? " One is saved now: leave this empty to keep it." : ""}
            </p>
            <input
              ref={discordField}
              id={`${id}-discord`}
              type="password"
              value={discord}
              onChange={(event) => {
                setDiscord(event.target.value);
                setDiscordWrong("");
              }}
              aria-describedby={discordHints}
              aria-invalid={discordWrong === "" ? undefined : true}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
            />
            {discordWrong !== "" && (
              <p className="err" id={`${id}-discord-wrong`} role="alert">
                {discordWrong}
              </p>
            )}
            <p className="hint" id={`${id}-discord-care`} style={{ marginTop: 9 }}>
              Anyone who can read that channel reads these messages, so a server of your own is the place for it. Anyone who has the address can post there, so it is
              kept in a file on this machine that no run can read, sent to Discord alone, and never shown again.
            </p>
            {notify.discord && (
              <>
                <div className="keys" style={{ marginTop: 9 }}>
                  <AskFirst
                    asking={asking === "forget"}
                    onAsking={(open) => setAsking(open ? "forget" : "")}
                    onYes={() => void forget()}
                    ask="Forget the saved address"
                    yes={busy === "forget" ? "Forgetting it" : "Yes, forget it"}
                    busy={busy !== ""}
                  />
                </div>
                {asking === "forget" && (
                  <p className="hint">
                    {goesToDiscord ? "The messages go there now, so they are turned off as well. " : ""}The webhook itself stays in Discord, and whoever has its address can
                    still post to the channel, until you delete it there.
                  </p>
                )}
              </>
            )}
          </div>
        ) : ntfy !== null ? (
          <div className="fld">
            <label htmlFor={`${id}-shown`}>The topic to follow on your phone</label>
            <p className="hint" id={`${id}-shown-hint`}>
              Install the ntfy app, add a subscription, and enter this name{own ? `, with ${ntfy.server} as the server` : ""}. Anyone who has the name can read these
              messages, so keep it to yourself.
            </p>
            <input id={`${id}-shown`} type="text" readOnly value={ntfy.topic} aria-describedby={`${id}-shown-hint`} onFocus={(event) => event.target.select()} spellCheck={false} />
          </div>
        ) : (
          <p className="hint" style={{ marginTop: 12 }}>
            When you turn the messages on, the app makes a topic with a name nobody could guess, and shows it here for you to follow in the ntfy app.
          </p>
        )}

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

        {to === "ntfy" && (
          <details className="more">
            <summary>
              <span className="fold-mark" aria-hidden="true" />
              A ntfy server of your own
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
                  Left empty, the app {ntfy === null ? "makes a name nobody could guess" : "keeps the name it has"}. A name of your own has to be 16 characters or more, unless the server asks for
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
            </div>
          </details>
        )}
        <details className="more">
          <summary>
            <span className="fold-mark" aria-hidden="true" />
            A second address
            <span className="lbl">Optional</span>
          </summary>
          <div className="more-in">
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
              {notify.to === "ntfy" && to === "ntfy" && (
                <AskFirst
                  asking={asking === "rename"}
                  onAsking={(open) => setAsking(open ? "rename" : "")}
                  onYes={() => void rename()}
                  ask="New topic name"
                  yes={busy === "rename" ? "Changing it" : "Yes, change the name"}
                  busy={busy !== ""}
                />
              )}
              <Key type="button" className="btn" onClick={() => void off()} busy={busy !== ""}>
                {busy === "off" ? "Turning them off" : "Turn messages off"}
              </Key>
            </>
          )}
        </div>
        {!notify.on && <p className="hint">Turning them on sends one message first, to find out here whether it goes.</p>}
        {notify.on && to !== notify.to && (
          <p className="hint">Saving sends one message to {to === "discord" ? "the Discord channel" : "the ntfy app"} first. If it does not go, the messages stay where they are.</p>
        )}
        {asking === "rename" && <p className="hint">A new name cuts off anyone who has the old one. Your phone stops hearing too, until you follow the new name there.</p>}
      </form>
      <p className="saved" role="status">
        {note}
      </p>
    </Panel>
  );
}
