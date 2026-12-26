/**
 * The screens beyond the runs: the conversation with the aide, the wiki it
 * keeps with a graph of how its pages link, and the skills it has written
 * down. All three are drawn on the same display as everything else.
 *
 * Whatever a model or a person wrote is shown as text. The small Markdown
 * reader below builds elements itself and never hands a string to the
 * browser as markup, so nothing written in a page or an answer can run.
 */
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  answerAideTool,
  answerTidy,
  ApiError,
  getSkill,
  getWiki,
  getWikiGraph,
  getWikiPage,
  listChats,
  listSkills,
  newChat,
  openChatStream,
  removeSkill,
  removeWikiPage,
  sayToAide,
  searchWiki,
  startProposal,
  stopAide,
  writeWikiPage,
  type ChatEvent,
  type ChatSummary,
  type ProposalView,
  type SearchStatus,
  type SkillEntry,
  type TidyView,
  type WikiGraph,
  type WikiHit,
  type WikiOverview,
  type WikiPage,
} from "./data.js";
import { around, layout, neighbours, shortTitle } from "./know/graph.js";
import { STARTERS, asksOf, linkTarget, proposalsOf, refusedUses, tidiesOf, whereWords, type AskState } from "./know/talk.js";
import { AskFirst, Key, Panel, Tag, plural } from "./lcd/ui.js";
import { Shell } from "./Shell.js";
import { useApp } from "./store.js";

const slugOf = (title: string): string =>
  title.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/g, "");
const day = (iso: string): string => (iso === "" ? "" : new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }));
const words = (problem: unknown, otherwise: string): string => (problem instanceof ApiError ? problem.message : otherwise);

// ---- Markdown, read as text ----------------------------------------------------------------------------------

/**
 * One line's worth of text: `code`, **bold**, *stress*, [[wiki links]] and [links](target), where the target is
 * a web address or a run or wiki page of this app. Everything else is itself.
 */
function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[\[([^\]|\n]{1,120})(?:\|([^\]\n]{0,120}))?\]\]|\[([^\]\n]{1,200})\]\(([^\s)]{1,500})\)|\*([^*\s][^*\n]*)\*/g;
  let from = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > from) out.push(text.slice(from, match.index));
    const id = `${key}-${match.index}`;
    if (match[1] !== undefined) out.push(<code key={id}>{match[1]}</code>);
    else if (match[2] !== undefined) out.push(<strong key={id}>{match[2]}</strong>);
    else if (match[3] !== undefined) {
      const slug = slugOf(match[3]);
      out.push(slug === "" ? match[0] : <a key={id} href={`#wiki-${slug}`}>{match[4] || match[3]}</a>);
    } else if (match[5] !== undefined && match[6] !== undefined) {
      const target = linkTarget(match[6]);
      // A target that is neither the web nor a place in this app is left as the text it was written as.
      if (target === undefined) out.push(match[0]);
      else
        out.push(
          <a key={id} href={target.href} {...(target.outside ? { target: "_blank", rel: "noreferrer noopener" } : {})}>
            {match[5]}
          </a>,
        );
    } else if (match[7] !== undefined) out.push(<em key={id}>{match[7]}</em>);
    from = match.index + match[0].length;
  }
  if (from < text.length) out.push(text.slice(from));
  return out;
}

/**
 * Markdown as far as pages and answers use it: headings, lists, code and paragraphs. `level` is the heading the
 * text's own top heading becomes, so that whatever a writer started with, the page's outline has no gaps.
 */
export function Markdown({ text, level = 3 }: { text: string; level?: 2 | 3 }): ReactNode {
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const top = Math.min(4, ...lines.flatMap((line) => (/^#{1,4}\s/.test(line) ? [line.indexOf(" ")] : [])));
  let at = 0;
  const key = (): string => `b${blocks.length}`;
  while (at < lines.length) {
    const line = lines[at] ?? "";
    if (line.trim() === "") {
      at += 1;
    } else if (line.trimStart().startsWith("```")) {
      const code: string[] = [];
      at += 1;
      while (at < lines.length && !(lines[at] ?? "").trimStart().startsWith("```")) code.push(lines[at++] ?? "");
      at += 1;
      blocks.push(
        <pre key={key()} className="code plain" tabIndex={0}>
          {code.join("\n")}
        </pre>,
      );
    } else if (/^#{1,4}\s/.test(line)) {
      const depth = Math.min(6, level + line.indexOf(" ") - top);
      const Heading = `h${depth}` as "h2" | "h3" | "h4" | "h5" | "h6";
      blocks.push(<Heading key={key()}>{inline(line.replace(/^#+\s+/, ""), key())}</Heading>);
      at += 1;
    } else if (/^\s*([-*]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items: ReactNode[] = [];
      while (at < lines.length && /^\s*([-*]|\d+[.)])\s+/.test(lines[at] ?? "")) {
        items.push(<li key={items.length}>{inline((lines[at] ?? "").replace(/^\s*([-*]|\d+[.)])\s+/, ""), `${key()}-${items.length}`)}</li>);
        at += 1;
      }
      blocks.push(ordered ? <ol key={key()}>{items}</ol> : <ul key={key()}>{items}</ul>);
    } else {
      const para: string[] = [];
      while (at < lines.length && (lines[at] ?? "").trim() !== "" && !/^(#{1,4}\s|\s*([-*]|\d+[.)])\s+|\s*```)/.test(lines[at] ?? "")) para.push(lines[at++] ?? "");
      blocks.push(<p key={key()}>{inline(para.join(" "), key())}</p>);
    }
  }
  return <div className="md">{blocks}</div>;
}

// ---- the conversation ------------------------------------------------------------------------------------------

/** One conversation, followed as it happens. */
function useChat(id: string | undefined): { events: ChatEvent[]; draft: string; busy: boolean; loaded: boolean } {
  const [events, setEvents] = useState<ChatEvent[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [again, setAgain] = useState(0);
  const held = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (held.current !== id) {
      setEvents([]);
      setLoaded(false);
    }
    held.current = id;
    setDraft("");
    if (id === undefined) return;
    let timer = 0;
    const close = openChatStream(id, {
      onEvents: (batch) => {
        setEvents((all) => {
          const last = all.at(-1)?.seq ?? 0;
          const more = batch.filter((event) => event.seq > last);
          return more.length === 0 ? all : [...all, ...more];
        });
        if (batch.some((event) => event.type === "chat.said")) setBusy(true);
        // What was being written has arrived whole, or will not arrive.
        if (batch.some((event) => event.type === "chat.answered" || event.type === "chat.failed")) setDraft("");
      },
      onText: (piece) => setDraft((current) => (piece.restart === true ? "" : current + piece.chunk)),
      onCaughtUp: (isBusy) => {
        setBusy(isBusy);
        setLoaded(true);
      },
      onIdle: () => {
        setBusy(false);
        setDraft("");
      },
      // The server may be restarting. The conversation is on its disk; come back for it.
      onError: () => {
        timer = window.setTimeout(() => setAgain((n) => n + 1), 3000);
      },
    });
    return () => {
      window.clearTimeout(timer);
      close();
    };
  }, [id, again]);
  return { events, draft, busy, loaded };
}

const TOOL_WORDS: Record<string, string> = {
  wiki_search: "searched the wiki for", wiki_read: "read the page", wiki_write: "wrote the page", skill_read: "opened the skill",
  skill_write: "wrote the skill", runs_list: "looked at the runs", run_read: "read the run", run_propose: "tried to put up the run",
  project_files: "listed the files of", project_read: "read", project_search: "searched for", web_search: "searched the web for",
  web_read: "read the web page", mcp: "used the tool",
};

const ASK_STATE: Record<AskState, string> = { waiting: "Waits for you", allowed: "You allowed it", refused: "You said no", dropped: "Not used" };

/**
 * A tool the aide wants to use that changes something outside the app. What would be sent is shown whole, and the
 * person allows it or does not. The aide cannot answer for them, and waits for as long as they take.
 */
function AideAsk({ chat, ask, state }: { chat: string; ask: Extract<ChatEvent, { type: "tool.asked" }>; state: AskState }): ReactNode {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const id = useId();
  const answer = async (allowed: boolean): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      await answerAideTool(chat, ask.ask, allowed);
    } catch (problem) {
      setError(words(problem, "That did not go through. Try again."));
    }
    setBusy(false);
  };
  const waiting = state === "waiting";
  return (
    <section className={`offer${waiting ? " ask" : " past"}`} aria-labelledby={`${id}-title`}>
      <p className="offer-state">
        <Tag dim={!waiting} alarm={waiting}>
          {ASK_STATE[state]}
        </Tag>
        <span className="lbl">{state === "dropped" ? "the aide stopped before you answered" : "a tool you asked to be asked about"}</span>
      </p>
      <h2 className="offer-title" id={`${id}-title`}>
        The aide wants to use {ask.tool}
      </h2>
      <p className="ask-what">
        On the server <span className="path">{ask.server}</span>. This is what {waiting ? "would be" : state === "allowed" ? "was" : "would have been"} sent to it:
      </p>
      <pre className="code ask-sent" tabIndex={0} aria-label={`What would be sent to ${ask.tool}`}>
        {ask.arguments}
      </pre>
      {waiting && (
        <>
          <div className="keys">
            <Key type="button" className="btn on" onClick={() => void answer(true)} busy={busy}>
              Allow this once
            </Key>
            <Key type="button" className="btn" onClick={() => void answer(false)} busy={busy}>
              Do not allow
            </Key>
          </div>
          <p className="hint">Nothing is sent until you allow it. If you say no, the aide is told so and answers without the tool.</p>
        </>
      )}
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

const TIDY_STATE: Record<TidyView["state"], string> = { open: "For you to decide", replaced: "Replaced", answered: "Answered" };
/** How often a skill had been opened, in words. */
const timesWords = (times: number): string => (times === 1 ? "once" : `${times} times`);
const openedWords = (times: number): string => (times === 0 ? "never opened" : `opened ${timesWords(times)}`);

/**
 * Skills the aide thinks could come off its shelf. It cannot take one away: this is where the person does, and
 * only the ones they tick. Nothing is ticked for them, and taking skills away asks first, since a skill that is
 * removed is gone.
 */
function Tidy({ chat, tidy }: { chat: string; tidy: TidyView }): ReactNode {
  const id = useId();
  const [ticked, setTicked] = useState<string[]>([]);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const open = tidy.state === "open";
  const answer = async (remove: string[]): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      await answerTidy(chat, tidy.id, remove);
      setAsking(false);
    } catch (problem) {
      setError(words(problem, "That did not go through. Try again."));
    }
    setBusy(false);
  };
  const removed = tidy.removed ?? [];
  return (
    <section className={`offer${open ? "" : " past"}`} aria-labelledby={`${id}-title`}>
      <p className="offer-state">
        <Tag dim={!open}>{TIDY_STATE[tidy.state]}</Tag>
        <span className="lbl">{tidy.state === "replaced" ? "the aide put up another list after this one" : "the aide cannot remove a skill"}</span>
      </p>
      <h2 className="offer-title" id={`${id}-title`}>
        The aide thinks {tidy.remove.length === 1 ? "a skill" : `${tidy.remove.length} skills`} could come off its shelf
      </h2>
      <ul className="tidy" aria-label="The skills it put up">
        {tidy.remove.map((one) => (
          <li key={one.name}>
            {open ? (
              <label className="check">
                <input
                  type="checkbox"
                  checked={ticked.includes(one.name)}
                  disabled={busy}
                  onChange={(event) => {
                    setError("");
                    setTicked((now) => (event.target.checked ? [...now, one.name] : now.filter((name) => name !== one.name)));
                  }}
                />
                <span className="path">{one.name}</span>
              </label>
            ) : (
              <span className="path">{one.name}</span>
            )}
            <span className="lbl">
              {tidy.state === "answered" ? (removed.includes(one.name) ? "you took it away" : "you kept it") : openedWords(one.opened)}
            </span>
            <p>{one.why}</p>
          </li>
        ))}
      </ul>
      {open && (
        <>
          <div className="keys">
            <AskFirst
              asking={asking}
              onAsking={(wants) => {
                if (wants && ticked.length === 0) return setError("Tick the skills to take away first. Or keep them all.");
                setError("");
                setAsking(wants);
              }}
              onYes={() => void answer(ticked)}
              ask="Take the ticked ones away"
              yes={busy ? "Taking them away" : `Yes, remove ${plural(ticked.length, "skill")} for good`}
              keep="Not yet"
              busy={busy}
            />
            {!asking && (
              <Key type="button" className="btn" onClick={() => void answer([])} busy={busy}>
                Keep them all
              </Key>
            )}
          </div>
          <p className="hint">
            Read a skill on the <a href="#skills">Skills</a> screen before you decide. One that is taken away is gone. The ones you do not tick stay.
          </p>
        </>
      )}
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

const OFFER_STATE: Record<ProposalView["state"], string> = { open: "Run put up", replaced: "Replaced", started: "Started" };

/**
 * A run the aide has put up. The whole request is shown, since it is what the team will be given, and the
 * person starts it from here or opens it in the start form to change it first. The aide cannot start it.
 */
function Offer({ chat, proposal }: { chat: string; proposal: ProposalView }): ReactNode {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const id = useId();
  const start = async (): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      const run = await startProposal(chat, proposal.id);
      window.location.hash = `#run-${run.id}`;
    } catch (problem) {
      setError(words(problem, "The run could not be started."));
      setBusy(false);
    }
  };
  const open = proposal.state === "open";
  return (
    <section className={`offer${open ? "" : " past"}`} aria-labelledby={`${id}-title`}>
      <p className="offer-state">
        <Tag dim={!open}>{OFFER_STATE[proposal.state]}</Tag>
        <span className="lbl">by the aide, for you to start</span>
      </p>
      <h2 className="offer-title" id={`${id}-title`}>
        {proposal.title}
      </h2>
      <dl className="offer-facts">
        <dt>Works on</dt>
        <dd>{whereWords(proposal)}</dd>
        {proposal.setup !== undefined && (
          <>
            <dt>Installs with</dt>
            <dd>
              <code>{proposal.setup}</code>
            </dd>
          </>
        )}
        {proposal.testCommand !== undefined && (
          <>
            <dt>Tests with</dt>
            <dd>
              <code>{proposal.testCommand}</code>
            </dd>
          </>
        )}
        {proposal.testDir !== undefined && (
          <>
            <dt>Tests live in</dt>
            <dd>
              <code>{proposal.testDir}</code>
            </dd>
          </>
        )}
      </dl>
      <p className="offer-request">{proposal.request}</p>
      {open && (
        <>
          <div className="keys">
            <Key type="button" className="btn on" busy={busy} aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`} onClick={() => void start()}>
              Start this run
            </Key>
            <a className="btn" href={`#new?chat=${chat}&proposal=${proposal.id}`}>
              Change it first
            </a>
          </div>
          <p className="hint" id={`${id}-hint`}>
            It works on a copy, and counts toward today's limits like any other. If it makes a plan, you approve that before it builds. A small job may need none, and comes back finished.
          </p>
        </>
      )}
      {proposal.state === "started" && proposal.run !== undefined && (
        <p className="offer-after">
          You started it. <a href={`#run-${proposal.run}`}>Open the run</a>
        </p>
      )}
      {proposal.state === "replaced" && <p className="offer-after">The aide put up another run after this one.</p>}
      {error && (
        <p className="err" id={`${id}-error`} role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

export function Chat({ id }: { id: string | undefined }): ReactNode {
  const { state } = useApp();
  const [chats, setChats] = useState<ChatSummary[] | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const inputId = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  // With no conversation named, the newest one is the one in front.
  const current = id ?? chats?.[0]?.id;
  const chat = useChat(current);

  const look = useCallback(() => void listChats().then(setChats, (problem: unknown) => setError(words(problem, "The conversations could not be loaded."))), []);
  useEffect(look, [look, current, chat.busy]);
  useEffect(() => {
    document.title = "The aide · Ensemble";
  }, []);
  // Keep the newest line in view while the aide writes, without easing.
  const lines = chat.events.length + (chat.draft === "" ? 0 : 1);
  useEffect(() => {
    if (chat.loaded) endRef.current?.scrollIntoView({ block: "nearest" });
  }, [lines, chat.draft.length > 0, chat.loaded]);

  const send = async (): Promise<void> => {
    const message = text.trim();
    if (message === "" || sending) return;
    setSending(true);
    setError("");
    try {
      const target = current ?? (await newChat()).id;
      await sayToAide(target, message);
      setText("");
      if (current === undefined) window.location.hash = `#chat-${target}`;
    } catch (problem) {
      setError(words(problem, "That did not go through. Try again."));
    }
    setSending(false);
    inputRef.current?.focus();
  };

  const shown = chat.events.filter((event) => event.type !== "chat.started" && event.type !== "model.responded");
  const offers = useMemo(() => proposalsOf(chat.events), [chat.events]);
  const asks = useMemo(() => asksOf(chat.events, chat.busy), [chat.events, chat.busy]);
  const tidies = useMemo(() => tidiesOf(chat.events), [chat.events]);
  const unasked = useMemo(() => refusedUses(chat.events), [chat.events]);
  const waitsForYou = [...asks.values()].includes("waiting");
  const nothingSaid = (current === undefined && chats !== null) || (current !== undefined && chat.loaded && shown.length === 0 && !chat.busy);
  /** Put a beginning in the box, for the person to finish. */
  const begin = (opening: string): void => {
    setText(opening);
    window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(opening.length, opening.length);
    });
  };
  const tokens = chat.events.reduce((sum, event) => (event.type === "model.responded" ? sum + event.inputTokens + event.outputTokens : sum), 0);
  // A reply that begins as JSON is the aide asking for a tool, not something to read.
  const working = chat.busy && (chat.draft === "" || /^\s*(\{|```)/.test(chat.draft));
  const canTalk = state?.canRunModels !== false;

  /** One thing in the conversation, as it is drawn. */
  const lineOf = (event: ChatEvent): ReactNode => {
    switch (event.type) {
    case "chat.said":
      return (
        <div className="talk-you" key={event.seq}>
          <span className="talk-who">{event.via === "discord" ? "You, on Discord" : "You"}</span>
          <p>{event.text}</p>
        </div>
      );
    case "proposal.made": {
      const proposal = offers.get(event.id);
      return proposal === undefined || current === undefined ? null : <Offer key={event.seq} chat={current} proposal={proposal} />;
    }
    case "proposal.started":
      return (
        <p className="talk-tool" key={event.seq}>
          <span aria-hidden="true">+ </span>you started the run <a href={`#run-${event.run}`}>{event.title}</a>
          {event.changed === true ? ", after changing it" : ""}
          {event.via === "discord" ? ", from Discord" : ""}
        </p>
      );
    case "tool.asked":
      return current === undefined ? null : <AideAsk key={event.seq} chat={current} ask={event} state={asks.get(event.ask) ?? "dropped"} />;
    case "chat.tool":
      // A run that was put up is shown as itself. Only one that could not be put up is a line here.
      if ((event.tool === "run_propose" || event.tool === "skills_tidy") && event.ok) return null;
      // A tool the person did not allow was not used, and did not fail. Its card says so.
      if (unasked.has(event.seq)) return null;
      return (
        <p className="talk-tool" key={event.seq}>
          <span aria-hidden="true">{event.ok ? "> " : "x "}</span>
          {TOOL_WORDS[event.tool] ?? `used ${event.tool}`}{" "}
          {event.wrote?.kind === "wiki" ? <a href={`#wiki-${event.wrote.name}`}>{event.target}</a> : event.wrote?.kind === "skill" ? <a href="#skills">{event.target}</a> : event.target}
          {event.ok ? "" : " (that did not work)"}
        </p>
      );
    case "chat.answered":
      return (
        <div className="talk-aide" key={event.seq}>
          <span className="talk-who">Aide</span>
          <Markdown text={event.text} level={2} />
        </div>
      );
    case "skill.written":
      return (
        <p className="talk-tool" key={event.seq}>
          <span aria-hidden="true">+ </span>wrote down how it did that, as the skill <a href="#skills">{event.name}</a>: {event.description}
        </p>
      );
    case "tidy.proposed": {
      const tidy = tidies.get(event.id);
      return current === undefined || tidy === undefined ? null : <Tidy key={event.seq} chat={current} tidy={tidy} />;
    }
    case "chat.failed":
      return (
        <p className="err" key={event.seq}>
          {event.reason === "stopped by you" ? "Stopped by you." : `The aide could not answer: ${event.reason}`}
        </p>
      );
      default:
        return null;
    }
  };
  // What the aide is shown in place of the start of a long conversation, for the person to read too. A later
  // summary takes in the earlier one, so only the last is shown.
  const summed = chat.events.findLast((event): event is Extract<ChatEvent, { type: "chat.summed" }> => event.type === "chat.summed");

  return (
    <Shell skip="Skip to the conversation" deviceOnPhone="none">
      <Panel level={1} title="The aide" by="One agent you talk to. It thinks an idea through with you, puts up runs for you to start, and keeps the wiki." side={tokens > 0 ? <Tag dim>{tokens.toLocaleString("en-US")} tokens</Tag> : undefined}>
        <div className="keys">
          <button
            type="button"
            className="btn"
            onClick={() => void newChat().then((made) => (window.location.hash = `#chat-${made.id}`), (problem: unknown) => setError(words(problem, "A new conversation could not be started.")))}
          >
            New conversation
          </button>
          <a className="btn" href="#wiki">
            Wiki
          </a>
          <a className="btn" href="#skills">
            Skills
          </a>
        </div>
        {!canTalk && (
          <p className="notice">
            The aide needs a model to answer. <a href="#settings">Add a model key in Settings.</a>
          </p>
        )}

        <div className="talk" role="log" aria-label="The conversation" aria-live="polite">
          {nothingSaid && <p className="prose sm">Nothing has been said yet. Bring an idea to think through, ask about a run, or tell it something to keep.</p>}
          {shown.map((event) => {
            const line = lineOf(event);
            // The fold stands where the summary ends: after the last thing said that it covers.
            return summed !== undefined && event.seq === summed.upTo ? (
              <Fragment key={event.seq}>
                {line}
                <details className="summed">
                  <summary>The conversation up to here was summed up, so the aide keeps the thread</summary>
                  <p>This is what the aide is shown in place of everything above this line. It is all still here for you.</p>
                  <p className="summed-text">{summed.text}</p>
                </details>
              </Fragment>
            ) : (
              line
            );
          })}
          {chat.busy && (
            <div className="talk-aide" aria-hidden={working}>
              <span className="talk-who">Aide</span>
              {working ? (
                <p>
                  {waitsForYou ? "waiting for your answer, above" : "working"}
                  <span className="dots" />
                </p>
              ) : (
                <pre className="stream">
                  {chat.draft}
                  <span className="cur" />
                </pre>
              )}
            </div>
          )}
          <div ref={endRef} />
        </div>

        {nothingSaid && canTalk && (
          <div className="keys starters" role="group" aria-label="Ways to begin">
            {STARTERS.map((starter) => (
              <button type="button" className="btn sm" key={starter.key} onClick={() => begin(starter.text)}>
                {starter.key}
              </button>
            ))}
          </div>
        )}

        <form
          className="fld talk-form"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <label htmlFor={inputId}>Say something to the aide</label>
          <textarea
            id={inputId}
            ref={inputRef}
            value={text}
            rows={2}
            maxLength={8000}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              // Enter sends; Shift and Enter makes a new line.
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void send();
              }
            }}
            aria-describedby={`${inputId}-hint${error ? ` ${inputId}-error` : ""}`}
          />
          <p className="hint" id={`${inputId}-hint`}>
            Enter sends. Shift and Enter starts a new line.
          </p>
          {error && (
            <p className="err" id={`${inputId}-error`} role="alert">
              {error}
            </p>
          )}
          <div className="keys end">
            <button type="submit" className="btn on" disabled={sending || chat.busy || text.trim() === ""}>
              Send
            </button>
            {chat.busy && current !== undefined && (
              <button type="button" className="btn" onClick={() => void stopAide(current).catch((problem: unknown) => setError(words(problem, "The aide could not be stopped.")))}>
                Stop
              </button>
            )}
          </div>
        </form>
      </Panel>

      {chats !== null && chats.length > 1 && (
        <Panel title="Earlier conversations" by={plural(chats.length, "conversation")} fold open={false} flush>
          <ul className="runs">
            {chats.map((earlier) => (
              <li key={earlier.id}>
                <a className="run-row" href={`#chat-${earlier.id}`} aria-current={earlier.id === current ? "page" : undefined}>
                  <span>
                    <Tag dim={earlier.id !== current}>{earlier.id === current ? "Open" : plural(earlier.messages, "line")}</Tag>
                  </span>
                  <span className="run-title">{earlier.title}</span>
                  <span className="run-when">{day(earlier.updatedAt)}</span>
                </a>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </Shell>
  );
}

// ---- the wiki's graph -------------------------------------------------------------------------------------------

const GRAPH_W = 960;
const GRAPH_H = 540;

/**
 * The wiki as a picture: a square for each page, larger the more links it has, and a line for each link. The
 * page that is chosen is lit, the pages one step from it stay lit, and the rest dim. Every square is a link to
 * its page, so the picture can be walked with the keyboard, and the list of pages beside it says the same thing
 * in words.
 */
export function Graph({ graph, chosen, onChoose, small = false }: { graph: WikiGraph; chosen?: string | undefined; onChoose?: (id: string) => void; small?: boolean }): ReactNode {
  const width = small ? 480 : GRAPH_W;
  const height = small ? 270 : GRAPH_H;
  const placed = useMemo(() => layout(graph, width, height), [graph, width, height]);
  const [over, setOver] = useState<string | undefined>(undefined);
  const lit = over ?? chosen;
  const near = useMemo(() => (lit === undefined ? undefined : neighbours(graph, lit)), [graph, lit]);
  const at = useMemo(() => new Map(placed.map((node) => [node.id, node])), [placed]);
  const pages = graph.nodes.filter((node) => !node.missing).length;
  // Names are drawn for every page while there is room, and for the busiest ones when there is not.
  const named = (degree: number): boolean => placed.length <= 28 || degree >= 3;

  return (
    <svg
      className="graph"
      viewBox={`0 0 ${width} ${height}`}
      role="group"
      aria-label={`The wiki as a graph: ${plural(pages, "page")} and ${plural(graph.edges.length, "link")}. Each square opens its page.`}
      onMouseLeave={() => setOver(undefined)}
    >
      {graph.edges.map((edge, i) => {
        const from = at.get(edge.from);
        const to = at.get(edge.to);
        if (from === undefined || to === undefined) return null;
        const on = lit !== undefined && (edge.from === lit || edge.to === lit);
        return <line key={i} className={on ? "g-edge on" : lit === undefined ? "g-edge" : "g-edge off"} x1={from.x} y1={from.y} x2={to.x} y2={to.y} />;
      })}
      {placed.map((node) => {
        const size = 9 + 3 * Math.min(node.degree, 6);
        const isLit = lit === undefined || node.id === lit || near?.has(node.id) === true;
        const label = node.id === lit || (isLit && (lit !== undefined || named(node.degree)));
        return (
          <a
            key={node.id}
            href={`#wiki-${node.id}`}
            className={`g-node${node.missing ? " missing" : ""}${node.id === chosen ? " chosen" : ""}${isLit ? "" : " off"}`}
            aria-label={`${node.title}${node.missing ? ", not written yet" : ""}, ${plural(node.degree, "link")}`}
            onMouseEnter={() => setOver(node.id)}
            onFocus={() => setOver(node.id)}
            onBlur={() => setOver(undefined)}
            onClick={(event) => {
              if (onChoose === undefined || event.metaKey || event.ctrlKey) return;
              // The first press chooses a page and shows what it touches; pressing the chosen page opens it.
              if (node.id !== chosen) {
                event.preventDefault();
                onChoose(node.id);
              }
            }}
          >
            <rect x={node.x - size / 2} y={node.y - size / 2} width={size} height={size} />
            {label && (
              <text x={node.x} y={node.y + size / 2 + 18} textAnchor="middle">
                {shortTitle(node.title)}
              </text>
            )}
          </a>
        );
      })}
    </svg>
  );
}

// ---- the wiki ----------------------------------------------------------------------------------------------------

/** How the wiki's pages are being found, in a sentence. */
export function searchWords(search: SearchStatus): string {
  if (!search.meaning) return `Pages are found by their words. ${search.reason ?? ""}`.trim();
  const embedded = search.passages === 0 ? "" : `: ${search.embedded} of ${plural(search.passages, "passage")} embedded with ${search.model ?? "the embedding model"}`;
  return `Pages are found by what they mean as well as by their words${embedded}.`;
}

const FOUND: Record<WikiHit["by"], string> = { words: "By words", meaning: "By meaning", both: "By both" };

/**
 * A question put to the wiki, answered with the passages that the team's roles and the aide would be given for
 * it. It is here so that a person can check what a request will find before a run depends on it.
 */
function WikiFind({ search }: { search: SearchStatus }): ReactNode {
  const id = useId();
  const [question, setQuestion] = useState("");
  const [found, setFound] = useState<{ asked: string; hits: WikiHit[] } | null>(null);
  const [status, setStatus] = useState(search);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const field = useRef<HTMLInputElement>(null);
  // The screen reads the status again every few seconds; a search brings a newer one with it.
  useEffect(() => setStatus(search), [search]);

  const find = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const asked = question.trim();
    if (asked === "") {
      setError("Say what to look for.");
      field.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    try {
      const answer = await searchWiki(asked);
      setFound({ asked, hits: answer.hits });
      setStatus(answer.search);
    } catch (problem) {
      setError(words(problem, "The wiki could not be searched."));
      field.current?.focus();
    }
    setBusy(false);
  };

  return (
    <Panel id="sec-find" title="Find" by="The search the team and the aide use, for you to try">
      <form onSubmit={(event) => void find(event)} role="search" noValidate>
        <div className="fld" style={{ marginTop: 0 }}>
          <label htmlFor={`${id}-q`}>What do you want to know?</label>
          <p className="hint" id={`${id}-hint`}>
            {searchWords(status)}
            {!status.meaning && (
              <>
                {" "}
                Search by meaning is set under <a href="#settings">Settings</a>.
              </>
            )}
          </p>
          <input
            ref={field}
            id={`${id}-q`}
            type="text"
            inputMode="search"
            enterKeyHint="search"
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            maxLength={300}
            aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`}
            aria-invalid={Boolean(error)}
            autoComplete="off"
          />
          {error && (
            <p className="err" id={`${id}-error`} role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="keys end">
          <Key type="submit" className="btn on" busy={busy}>
            Find
          </Key>
        </div>
      </form>
      <p className="found-says" role="status">
        {found === null ? "" : found.hits.length === 0 ? `Nothing in the wiki answers "${found.asked}".` : `${plural(found.hits.length, "passage")} found for "${found.asked}", best first.`}
      </p>
      {found !== null && found.hits.length > 0 && (
        <ul className="runs found">
          {found.hits.map((hit, i) => (
            <li key={`${hit.slug}-${i}`}>
              <a className="run-row" href={`#wiki-${hit.slug}`}>
                <span>
                  <Tag dim={hit.by === "words"}>{FOUND[hit.by]}</Tag>
                </span>
                <span className="run-title">{hit.title}</span>
                <span className="run-meta">{hit.text === "" ? hit.summary : hit.text.replace(/\s+/g, " ")}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export function WikiHome(): ReactNode {
  const [wiki, setWiki] = useState<WikiOverview | null>(null);
  const [graph, setGraph] = useState<WikiGraph | null>(null);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const [error, setError] = useState("");
  useEffect(() => {
    document.title = "Wiki · Ensemble";
    let gone = false;
    const look = (): void => {
      void Promise.all([getWiki(), getWikiGraph()]).then(
        ([found, drawn]) => {
          if (gone) return;
          setWiki((heldNow) => (heldNow !== null && JSON.stringify(heldNow) === JSON.stringify(found) ? heldNow : found));
          setGraph((heldNow) => (heldNow !== null && JSON.stringify(heldNow) === JSON.stringify(drawn) ? heldNow : drawn));
          setError("");
        },
        (problem: unknown) => !gone && setError(words(problem, "The wiki could not be loaded.")),
      );
    };
    look();
    // The aide may be writing pages while this is open.
    const often = window.setInterval(look, 5000);
    return () => {
      gone = true;
      window.clearInterval(often);
    };
  }, []);
  const picked = wiki?.pages.find((page) => page.slug === chosen);
  const missing = graph?.nodes.find((node) => node.id === chosen && node.missing);

  return (
    <Shell skip="Skip to the wiki" deviceOnPhone="none">
      <Panel
        level={1}
        title="Wiki"
        by="What the team knows, in small pages that link to each other. The aide writes it, and so can you."
        side={wiki === null ? undefined : <Tag dim>{plural(wiki.pages.length, "page")}</Tag>}
      >
        <div className="keys">
          <a className="btn on" href="#write">
            Write a page
          </a>
          <a className="btn" href="#chat">
            Ask the aide
          </a>
          <a className="btn" href="#skills">
            Skills
          </a>
        </div>
        {error && (
          <p className="err" role="alert">
            {error}
          </p>
        )}
        {wiki !== null && wiki.pages.length === 0 && (
          <p className="prose" style={{ marginTop: 15 }}>
            The wiki is empty. Tell the aide something worth keeping, ask it to file what a run showed, or write the first page yourself.
          </p>
        )}
      </Panel>

      {wiki !== null && wiki.pages.length > 0 && <WikiFind search={wiki.search} />}

      {graph !== null && graph.nodes.length > 0 && (
        <Panel id="sec-graph" title="Graph" by={`${plural(graph.nodes.filter((node) => !node.missing).length, "page")} and ${plural(graph.edges.length, "link")}${graph.nodes.some((node) => node.missing) ? `, and ${plural(graph.nodes.filter((node) => node.missing).length, "name")} linked to that nobody has written` : ""}. Press a square to see what it touches; press it again to open it.`} flush>
          <div className="graph-box">
            <Graph graph={graph} chosen={chosen} onChoose={setChosen} />
          </div>
          {chosen !== undefined && (picked !== undefined || missing !== undefined) && (
            <p className="graph-says" role="status">
              <a href={`#wiki-${chosen}`}>{picked?.title ?? chosen}</a>
              {picked !== undefined ? (picked.summary === "" ? "" : `: ${picked.summary}`) : " is linked to, and nobody has written it yet."}
            </p>
          )}
        </Panel>
      )}

      {wiki !== null && wiki.pages.length > 0 && (
        <Panel title="Pages" by={`${wiki.pages.filter((page) => page.by === "agent").length} written by an agent, ${wiki.pages.filter((page) => page.by === "you").length} by you`} flush>
          <ul className="runs">
            {wiki.pages.map((page) => (
              <li key={page.slug}>
                <a className="run-row" href={`#wiki-${page.slug}`}>
                  <span>
                    <Tag dim={page.by === "you"}>{page.by === "you" ? "By you" : "By an agent"}</Tag>
                  </span>
                  <span className="run-title">{page.title}</span>
                  <span className="run-when">{day(page.updated)}</span>
                  <span className="run-meta">{page.summary === "" ? "No summary line." : page.summary}</span>
                </a>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      {wiki !== null && wiki.health.missing.length + wiki.health.alone.length + wiki.health.unsummarised.length > 0 && (
        <Panel title="What needs looking at" by="Checked by the app, not by a model" fold open={false}>
          <ul className="lines">
            {wiki.health.missing.map((gap) => (
              <li key={`${gap.from}>${gap.to}`}>
                <a href={`#wiki-${gap.from}`}>{gap.from}</a> links to <a href={`#write?title=${encodeURIComponent(gap.to)}`}>{gap.to}</a>, which nobody has written.
              </li>
            ))}
            {wiki.health.alone.map((slug) => (
              <li key={`alone-${slug}`}>
                <a href={`#wiki-${slug}`}>{slug}</a> links to nothing, and nothing links to it.
              </li>
            ))}
            {wiki.health.unsummarised.map((slug) => (
              <li key={`sum-${slug}`}>
                <a href={`#wiki-${slug}`}>{slug}</a> has no summary line, so the index says nothing about it.
              </li>
            ))}
          </ul>
        </Panel>
      )}

      {wiki !== null && wiki.log.length > 0 && (
        <Panel title="Log" by="Every change, newest last" fold open={false}>
          <ul className="lines">
            {wiki.log.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </Panel>
      )}
    </Shell>
  );
}

export function WikiPageView({ slug }: { slug: string }): ReactNode {
  const [page, setPage] = useState<WikiPage | null | undefined>(undefined);
  const [graph, setGraph] = useState<WikiGraph | null>(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    setPage(undefined);
    setAsking(false);
    setError("");
    let gone = false;
    void getWikiPage(slug).then((found) => !gone && setPage(found), () => !gone && setPage(null));
    void getWikiGraph().then((drawn) => !gone && setGraph(drawn), () => {});
    return () => {
      gone = true;
    };
  }, [slug]);
  useEffect(() => {
    document.title = `${page?.title ?? slug} · Wiki · Ensemble`;
  }, [page, slug]);
  const local = useMemo(() => (graph === null ? null : around(graph, slug)), [graph, slug]);

  if (page === null) {
    return (
      <Shell skip="Skip to the message" deviceOnPhone="none">
        <Panel level={1} title="Not written yet" by={slug}>
          <p className="prose">No page has this name. Pages that link to it are waiting for it.</p>
          <div className="keys">
            <a className="btn on" href={`#write?title=${encodeURIComponent(slug)}`}>
              Write it
            </a>
            <a className="btn" href="#wiki">
              Back to the wiki
            </a>
          </div>
        </Panel>
      </Shell>
    );
  }
  return (
    <Shell skip="Skip to the page" deviceOnPhone="none">
      <Panel
        level={1}
        title={page?.title ?? slug}
        by={page === undefined ? "Loading the page." : `${page.by === "you" ? "Written by you" : "Written by an agent"}, last changed ${day(page.updated)}`}
        side={<Tag dim>Wiki</Tag>}
      >
        {page !== undefined && (
          <>
            {page.summary !== "" && <p className="lead">{page.summary}</p>}
            <Markdown text={page.body} level={2} />
            <div className="keys" style={{ marginTop: 18 }}>
              <a className="btn" href="#wiki">
                All pages
              </a>
              <a className="btn" href={`#write-${page.slug}`}>
                Change this page
              </a>
              {/* A new page is a new question: the one that was open about the last page does not hand the focus on. */}
              <AskFirst
                key={page.slug}
                asking={asking}
                onAsking={setAsking}
                onYes={() => void removeWikiPage(page.slug).then(() => (window.location.hash = "#wiki"), (problem: unknown) => setError(words(problem, "The page could not be removed.")))}
                ask="Remove"
                yes="Remove the page for good"
              />
            </div>
            {error && (
              <p className="err" role="alert">
                {error}
              </p>
            )}
          </>
        )}
      </Panel>
      {page !== undefined && (page.backlinks.length > 0 || page.links.length > 0) && (
        <Panel title="Around this page" by={`${plural(page.links.length, "link")} out, ${plural(page.backlinks.length, "link")} in`}>
          {local !== null && local.nodes.length > 1 && (
            <div className="graph-box small">
              <Graph graph={local} chosen={slug} small />
            </div>
          )}
          {page.backlinks.length > 0 && (
            <p className="prose">
              <span className="lbl">Linked from</span>
              {page.backlinks.map((from, i) => (
                <span key={from}>
                  {i > 0 && ", "}
                  <a href={`#wiki-${from}`}>{from}</a>
                </span>
              ))}
            </p>
          )}
        </Panel>
      )}
    </Shell>
  );
}

/** Write a page, or change one. `slug` names the page being changed; `title` is a name a new page starts with. */
export function WikiEdit({ slug, title: given }: { slug?: string; title?: string }): ReactNode {
  const [title, setTitle] = useState(given ?? "");
  const [summary, setSummary] = useState("");
  const [body, setBody] = useState("");
  const [ready, setReady] = useState(slug === undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ids = useId();
  useEffect(() => {
    document.title = `${slug === undefined ? "Write a page" : "Change a page"} · Wiki · Ensemble`;
    if (slug === undefined) return;
    void getWikiPage(slug).then(
      (page) => {
        setTitle(page.title);
        setSummary(page.summary);
        setBody(page.body);
        setReady(true);
      },
      (problem: unknown) => setError(words(problem, "The page could not be loaded.")),
    );
  }, [slug]);
  const save = async (): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      const saved = await writeWikiPage({ title, summary, body });
      window.location.hash = `#wiki-${saved.slug}`;
    } catch (problem) {
      setError(words(problem, "The page could not be saved."));
      setBusy(false);
    }
  };
  return (
    <Shell skip="Skip to the form" form deviceOnPhone="none">
      <Panel level={1} title={slug === undefined ? "Write a page" : "Change a page"} by="One page holds one thing. Link the pages it mentions with [[double brackets]].">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="fld">
            <label htmlFor={`${ids}-title`}>Title</label>
            <p className="hint" id={`${ids}-title-hint`}>
              {slug === undefined ? "The page is named after it. A page with the same title is replaced." : "The page keeps its name. Changing the title makes a new page beside it."}
            </p>
            <input id={`${ids}-title`} type="text" value={title} maxLength={80} required disabled={!ready} onChange={(event) => setTitle(event.target.value)} aria-describedby={`${ids}-title-hint`} />
          </div>
          <div className="fld">
            <label htmlFor={`${ids}-summary`}>Summary</label>
            <p className="hint" id={`${ids}-summary-hint`}>
              One line saying what the page holds. The index is made of these lines, and it is how the aide finds a page.
            </p>
            <input id={`${ids}-summary`} type="text" value={summary} maxLength={200} disabled={!ready} onChange={(event) => setSummary(event.target.value)} aria-describedby={`${ids}-summary-hint`} />
          </div>
          <div className="fld">
            <label htmlFor={`${ids}-body`}>Text</label>
            <p className="hint" id={`${ids}-body-hint`}>
              Markdown. Headings start with #, list lines with a hyphen.
            </p>
            <textarea id={`${ids}-body`} className="tall" value={body} rows={12} required disabled={!ready} onChange={(event) => setBody(event.target.value)} aria-describedby={`${ids}-body-hint`} />
          </div>
          {error && (
            <p className="err" role="alert">
              {error}
            </p>
          )}
          <div className="keys end">
            <Key type="submit" className="btn on" busy={busy} disabled={!ready}>
              Save the page
            </Key>
            <a className="btn" href={slug === undefined ? "#wiki" : `#wiki-${slug}`}>
              Leave it
            </a>
          </div>
        </form>
      </Panel>
    </Shell>
  );
}

// ---- skills ------------------------------------------------------------------------------------------------------

function SkillBody({ name }: { name: string }): ReactNode {
  const [body, setBody] = useState<string | null>(null);
  useEffect(() => {
    void getSkill(name).then((skill) => setBody(skill.body), () => setBody("This skill could not be loaded."));
  }, [name]);
  return body === null ? <p className="prose sm">Loading.</p> : <Markdown text={body} />;
}

export function SkillsView(): ReactNode {
  const [skills, setSkills] = useState<SkillEntry[] | null>(null);
  const [asking, setAsking] = useState<string | undefined>(undefined);
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const look = useCallback(() => void listSkills().then(setSkills, (problem: unknown) => setError(words(problem, "The skills could not be loaded."))), []);
  useEffect(() => {
    document.title = "Skills · Ensemble";
    look();
  }, [look]);
  return (
    <Shell skip="Skip to the skills" deviceOnPhone="none">
      <Panel
        level={1}
        title="Skills"
        titleRef={heading}
        by="How the aide does a kind of work, written down by the aide after doing it. It sees this list every time, and opens a skill when a job calls for it."
        side={skills === null ? undefined : <Tag dim>{plural(skills.length, "skill")}</Tag>}
      >
        <div className="keys">
          <a className="btn" href="#chat">
            Ask the aide
          </a>
          <a className="btn" href="#wiki">
            Wiki
          </a>
        </div>
        {error && (
          <p className="err" role="alert">
            {error}
          </p>
        )}
        {skills !== null && skills.length === 0 && (
          <p className="prose" style={{ marginTop: 15 }}>
            No skills yet. The aide writes one after work that took it five or more steps, when the same steps would serve again. You can also ask it to remember how something is done.
          </p>
        )}
      </Panel>
      {(skills ?? []).map((skill) => (
        <Panel key={skill.name} title={skill.name} by={skill.description} side={<Tag dim={skill.by === "you"}>{skill.by === "you" ? "By you" : "By the aide"}</Tag>} fold open={false}>
          {skill.opened !== undefined && (
            <p className="hint">
              {skill.opened === 0
                ? `The aide has not opened it since it was written on ${day(skill.updated)}.`
                : `The aide has opened it ${timesWords(skill.opened)}${skill.lastOpened === undefined ? "" : `, last on ${day(skill.lastOpened)}`}.`}
            </p>
          )}
          <SkillBody name={skill.name} />
          <div className="keys" style={{ marginTop: 15 }}>
            <AskFirst
              asking={asking === skill.name}
              onAsking={(open) => setAsking(open ? skill.name : undefined)}
              onYes={() =>
                void removeSkill(skill.name)
                  .then(() => {
                    // The skill's panel is about to go, and the focus with it. So the focus goes to the head of the
                    // screen first, and the question is closed only once the panel is gone: closed sooner, it would
                    // hand the focus back to a key that is on its way out.
                    heading.current?.focus();
                    return listSkills();
                  })
                  .then(
                    (left) => {
                      setSkills(left);
                      setAsking(undefined);
                    },
                    (problem: unknown) => setError(words(problem, "The skill could not be removed.")),
                  )
              }
              ask="Remove"
              yes="Remove the skill for good"
            />
          </div>
        </Panel>
      ))}
    </Shell>
  );
}
