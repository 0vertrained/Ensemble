/**
 * The bot on Discord: its token, whether its line is up, and the one account it answers.
 *
 * Talking to the team from Discord means the words pass through Discord, so the panel says that before it asks
 * for anything. The token goes one way. Whom the bot answers is settled by a code shown here and sent to the bot
 * there, once: the page keeps looking while the code is on show, so that it changes when the bot has been told.
 */
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, getState, saveDiscord, type ServerState } from "./data.js";
import { AskFirst, Key, Notice, Panel, Tag } from "./lcd/ui.js";

type Doing = "" | "on" | "save" | "off" | "forget" | "code" | "unpair";

const when = (iso: string): string => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const clock = (iso: string): string => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function DiscordBotPanel({ state, onState }: { state: ServerState; onState: (next: ServerState) => void }): ReactNode {
  const id = useId();
  const discord = state.discord ?? null;
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<Doing>("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [asking, setAsking] = useState<"" | "forget" | "unpair">("");
  const main = useRef<HTMLButtonElement>(null);
  // The bot learns whom it answers on Discord, not here. When it has, the page says so in place of what it said last.
  const owner = discord?.owner ?? null;
  const answered = useRef(owner);
  useEffect(() => {
    if (answered.current === null && owner !== null) setNote(`The bot answers ${owner} now. Say something to it on Discord.`);
    answered.current = owner;
  }, [owner]);
  // While a code is on show, or the line is being opened, the page looks again every few seconds: the answer
  // comes from Discord, not from a press here.
  const waiting = discord !== null && discord.on && (discord.code !== null || discord.line === "connecting");
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => void getState().then(onState, () => undefined), 3000);
    return () => window.clearInterval(timer);
  }, [waiting, onState]);
  if (discord === null) return null;

  const run = async (what: Exclude<Doing, "">, change: Parameters<typeof saveDiscord>[0], done: string): Promise<void> => {
    setError("");
    setNote("");
    setBusy(what);
    try {
      onState(await saveDiscord(change));
      setNote(done);
      setToken("");
      setAsking("");
      // The keys that only an "on" panel has go when it is turned off. Focus moves to the one key that is always there.
      if (what === "off" || what === "forget" || what === "unpair") main.current?.focus();
    } catch (problem) {
      // The key that was pressed keeps the focus, and what went wrong is said aloud from where it is written.
      setError(problem instanceof ApiError ? problem.message : "That did not go through. Try again.");
    }
    setBusy("");
  };
  const save = (): Promise<void> =>
    run(discord.on ? "save" : "on", { on: true, ...(token.trim() === "" ? {} : { token: token.trim() }) }, discord.on ? "Saved." : discord.owner === null ? "The bot is on. Send it the code shown here, in a direct message on Discord." : "The bot is on.");
  const bot = discord.bot ?? "the bot";
  const line =
    discord.line === "connected"
      ? `The line to Discord is up, as ${bot}.`
      : discord.line === "connecting"
        ? "Opening the line to Discord."
        : discord.line === "stopped"
          ? `The line to Discord is down: ${discord.why ?? "Discord closed it."} Save the token again to try once more.`
          : "";

  return (
    <Panel id="sec-discord" title="Talk to the team on Discord" side={discord.on ? <Tag>On</Tag> : <Tag dim>Off</Tag>}>
      <p className="prose">
        A bot of your own on Discord. What you say to it in a direct message is said to the aide, and the answer comes back there. A plan that waits for you, a tool
        that asks, and a run the aide put up each arrive with keys to press. The app calls out to Discord: nothing here listens for the internet.
      </p>
      <p className="prose">
        It answers one account, yours, and can do less than this page: it changes no setting and opens no pull request. What you say, what the aide answers, and the
        plans you are asked about pass through Discord. Leave it off for work that must not leave this server.
      </p>

      {discord.on && line !== "" && (
        <p className={discord.line === "stopped" ? "warn" : "hint"} style={{ marginTop: 12 }}>
          <span>{line}</span>
        </p>
      )}
      {discord.on && discord.owner !== null && <p className="hint">It answers {discord.owner}, and nobody else.</p>}
      {discord.on && discord.last !== null && !discord.last.ok && (
        <p className="warn">
          <span>
            The last message to you, at {when(discord.last.at)}, did not go: {discord.last.error}.
          </span>
        </p>
      )}

      {discord.on && discord.owner === null && discord.code !== null && (
        <div className="fld">
          <label htmlFor={`${id}-code`}>Send this code to {bot}, in a direct message</label>
          <p className="hint" id={`${id}-code-hint`}>
            The first account to send it is the one the bot answers from then on. The code works once, until {clock(discord.code.until)}. The bot has to be in a server
            you are in before Discord lets you message it.
          </p>
          <input id={`${id}-code`} type="text" readOnly value={discord.code.text} aria-describedby={`${id}-code-hint`} onFocus={(event) => event.target.select()} spellCheck={false} />
        </div>
      )}
      {discord.on && discord.owner === null && discord.code === null && (
        <Notice>The bot answers nobody yet, and the code has run out or was guessed at. Make a new one, and send it to the bot.</Notice>
      )}

      <form
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void save();
        }}
        noValidate
      >
        <div className="fld">
          <label htmlFor={`${id}-token`}>{discord.token ? "Replace the bot's token" : "The bot's token"}</label>
          <p className="hint" id={`${id}-token-hint`}>
            In Discord's developer pages, make an application, open Bot, and press Reset Token to see it. Add the bot to a server of your own from the same pages, so
            that you can message it.{discord.token ? " One is saved now: leave this empty to keep it." : ""}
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
            Whoever has the token is the bot, so it is kept in a file on this machine that no run can read, sent to Discord alone, and never shown again.
          </p>
        </div>

        {error && (
          <p className="err" role="alert">
            {error}
          </p>
        )}
        <div className="keys end">
          <Key type="submit" className="btn on" busy={busy !== ""} ref={main}>
            {discord.on ? (busy === "save" ? "Saving" : "Save") : busy === "on" ? "Asking Discord" : "Turn the bot on"}
          </Key>
          {discord.on && discord.owner === null && (
            <Key type="button" className="btn" onClick={() => void run("code", { pair: true }, "There is a new code. The old one opens nothing.")} busy={busy !== ""}>
              {busy === "code" ? "Making one" : "New code"}
            </Key>
          )}
          {discord.on && discord.owner !== null && (
            <AskFirst
              asking={asking === "unpair"}
              onAsking={(open) => setAsking(open ? "unpair" : "")}
              onYes={() => void run("unpair", { unpair: true }, "The bot answers nobody now. Send it the new code to be answered again.")}
              ask="Forget whom it answers"
              yes={busy === "unpair" ? "Forgetting" : "Yes, forget"}
              busy={busy !== ""}
            />
          )}
          {discord.on && (
            <Key type="button" className="btn" onClick={() => void run("off", { on: false }, "The bot is off. Its line to Discord is closed.")} busy={busy !== ""}>
              {busy === "off" ? "Turning it off" : "Turn the bot off"}
            </Key>
          )}
          {discord.token && (
            <AskFirst
              asking={asking === "forget"}
              onAsking={(open) => setAsking(open ? "forget" : "")}
              onYes={() => void run("forget", { removeToken: true }, "The token is forgotten, and the bot is off.")}
              ask="Forget the saved token"
              yes={busy === "forget" ? "Forgetting it" : "Yes, forget it"}
              busy={busy !== ""}
            />
          )}
        </div>
        {asking === "unpair" && <p className="hint">Until someone sends it a new code, the bot answers nobody, and nothing that needs you is sent there.</p>}
        {asking === "forget" && <p className="hint">The bot is turned off and forgets whom it answers. The token itself still works on Discord, for whoever has it, until you reset it there.</p>}
        {!discord.on && <p className="hint">Turning it on asks Discord whose token this is, and opens the line. Nothing is sent to anyone until the bot knows whom it answers.</p>}
      </form>
      <p className="saved" role="status">
        {note}
      </p>
    </Panel>
  );
}
