/**
 * The pieces of the team's display: the clock, the status icons, the large
 * line, the room, the agent's card, the log and the keys.
 *
 * Each piece is drawn at the size the design gives it, three screen pixels to
 * one pixel of the art, and placed by whoever uses it: the phone monitor puts
 * them on its fixed canvas, the app stacks them in a column.
 */
import { useEffect, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { SEAT_W, seatLeft, wiresOf, wrap } from "./layout.js";
import { headline, type AgentState, type LogLine, type Seat } from "./model.js";
import type { Console } from "./useConsole.js";

const DELAYS = ["0s", "-0.2s", "-0.1s", "-0.35s", "-0.9s", "-0.15s", "-0.5s", "-0.05s", "-0.7s", "-0.3s"];

export const STATE: Record<AgentState, { label: string; word: string; cls: string; op: number; mark: string; markCls: string }> = {
  work: { label: "WORKING", word: "working", cls: "s-work", op: 1, mark: "", markCls: "lt" },
  wait: { label: "WAITING", word: "waiting", cls: "s-wait", op: 1, mark: "..", markCls: "lt blink" },
  gate: { label: "NEEDS YOU", word: "needs you", cls: "s-gate", op: 1, mark: "!", markCls: "alarm" },
  done: { label: "DONE", word: "done", cls: "s-done", op: 0.35, mark: "z", markCls: "lt" },
  paused: { label: "PAUSED", word: "paused", cls: "s-done", op: 0.75, mark: "||", markCls: "lt mkp" },
};
const TONE: Record<LogLine["tone"], string> = { g: "lg", a: "la", c: "lc", d: "ld" };

export const box = (left: number, top: number, width?: number, height?: number): CSSProperties => ({
  position: "absolute",
  left,
  top,
  ...(width === undefined ? {} : { width }),
  ...(height === undefined ? {} : { height }),
});

const k = (tokens: number): string => (tokens >= 1000 ? `${Math.round(tokens / 1000)}K` : String(tokens));

/** The time, looked at again every second while `on`. */
export function useBeat(on = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const beat = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(beat);
  }, [on]);
  return now;
}

/** How fast the models are writing at this moment, for the pieces that show it. */
function rates(c: Console, now: number): { of: (seat: Seat) => number; total: number; hot: Seat[]; burn: string } {
  const of = (seat: Seat): number => (seat.present && seat.calling ? c.meter.rate(seat.id, now) : 0);
  const total = c.view.seats.reduce((sum, seat) => sum + of(seat), 0);
  const hot = c.view.seats.filter((seat) => seat.boosted !== undefined && seat.state === "work");
  // The rate right now against the rate of one model writing at this run's usual pace.
  const burn = Math.min(9.9, c.view.usualRate > 0 ? total / c.view.usualRate : total > 0 ? 1 : 0).toFixed(1);
  return { of, total, hot, burn };
}

/** The clock in seven-segment digits. Tapping it changes between the night and daylight displays. */
export function ClockFace({ c, test = false }: { c: Console; test?: boolean }): ReactNode {
  const clock = new Date(useBeat());
  const hours = clock.getHours();
  const minutes = clock.getMinutes();
  const h12 = hours % 12 === 0 ? 12 : hours % 12;
  const ampm = hours >= 12 ? "PM" : "AM";
  const digit = (value: number): number => (value < 0 ? -330 : -value * 30);
  // When the display is switched on every segment lights for a moment, as on any segment display.
  const shown = test ? [8, 8, 8, 8] : [h12 >= 10 ? 1 : -1, h12 % 10, Math.floor(minutes / 10), minutes % 10];
  const cell = (value: number, key: string): ReactNode => (
    <span key={key} aria-hidden="true" style={{ position: "relative", width: 30, height: 48, display: "block" }}>
      <span className="dg ink ghost" style={{ backgroundPosition: "-240px 0" }} />
      <span className="dg ink" style={{ ...box(0, 0), backgroundPosition: `${digit(value)}px 0` }} />
    </span>
  );
  const swap = c.oc ? undefined : c.day ? "Switch to the night display" : "Switch to the daylight display";
  return (
    <button
      type="button"
      aria-label={`Clock ${h12}:${minutes < 10 ? "0" : ""}${minutes} ${ampm}. ${swap ?? ""}`}
      title={swap}
      onClick={c.tapClock}
      style={{ display: "flex", alignItems: "center", gap: 3, padding: 0, margin: 0, border: 0, background: "transparent", color: "inherit", cursor: c.oc ? "default" : "pointer" }}
    >
      {cell(shown[0] ?? -1, "h0")}
      {cell(shown[1] ?? 0, "h1")}
      <span className={test ? undefined : "blink"} aria-hidden="true" style={{ position: "relative", width: 12, height: 48, display: "block" }}>
        <span style={{ ...box(3, 15, 6, 6), display: "block", background: "var(--ink)" }} />
        <span style={{ ...box(3, 30, 6, 6), display: "block", background: "var(--ink)" }} />
      </span>
      {cell(shown[2] ?? 0, "m0")}
      {cell(shown[3] ?? 0, "m1")}
      <span className="lt" aria-hidden="true" style={{ alignSelf: "flex-end", fontSize: 18, lineHeight: "16px", marginLeft: 3 }}>
        {ampm}
      </span>
    </button>
  );
}

export interface StatusProps {
  c: Console;
  linked: boolean;
  /** How much of what may be spent is spent, 0 to 100, and what that is a share of. Null where there is nothing to measure against. */
  percent: number | null;
  percentOf: string;
  /** Someone is waiting on a person, and where to go to answer. */
  needs?: boolean;
  bellHref?: string | undefined;
  /** What following the bell does, where it leads to a part of the screen that is already open. */
  onBell?: ((event: MouseEvent<HTMLAnchorElement>) => void) | undefined;
  gaugeHref?: string | undefined;
  /** Every icon lit, for the moment the display is switched on. */
  test?: boolean;
}

/** The status icons: the link to the server, the model chip, the alert bell and the budget gauge. */
export function StatusIcons({ c, linked, percent, percentOf, needs = c.needs, bellHref, onBell, gaugeHref, test = false }: StatusProps): ReactNode {
  const now = useBeat(c.oc);
  const { hot, burn } = rates(c, now);
  const oc = c.oc;
  const lit = oc || test ? 3 : c.chip;
  const pipOn = oc ? "#ff5a3c" : "var(--ink)";
  const used = percent ?? 0;
  const budgetLit = test ? 5 : used <= 0 ? 0 : Math.min(5, Math.ceil(used / 20));
  const alert = needs || test;
  const bell = <span className={needs ? "ic ink blink" : alert ? "ic ink" : "ic ink ghost"} aria-hidden="true" style={{ backgroundPosition: "-72px 0" }} />;
  const gaugeLabel = percent === null ? percentOf : oc ? `${percentOf}: ${used} percent used, burning at ${burn} times the usual rate` : `${percentOf}: ${used} percent used`;
  const gauge = (
    <>
      {[0, 1, 2, 3, 4].map((i) => (
        <span key={i} style={{ flex: "1 1 0", display: "block", background: i < budgetLit ? (oc ? "#ffd166" : "var(--ink)") : oc && i < budgetLit + hot.length ? "#ff5a3c" : "var(--ghost)" }} />
      ))}
      <span style={{ position: "absolute", right: -9, top: 3, width: 3, height: 12, display: "block", background: "var(--ink)" }} />
      <span className="lt" aria-hidden="true" style={{ ...box(-3, 23, 54), display: "block", textAlign: "center", fontSize: 16, lineHeight: "16px", whiteSpace: "nowrap", color: oc ? (hot.length > 0 ? "#ff5a3c" : "#ffd166") : "var(--mid)" }}>
        {oc ? `x${burn}` : percent === null ? "--" : `${used}%`}
      </span>
    </>
  );
  const gaugeStyle: CSSProperties = { position: "relative", width: 54, height: 24, boxSizing: "border-box", border: "3px solid var(--ink)", padding: 3, display: "flex", gap: 3 };
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
      <div className={linked ? "ic ink" : "ic ink blink"} role="img" aria-label={linked ? "Connected to the server" : "The server is not answering"} style={{ backgroundPosition: "0 0" }} />
      <button type="button" aria-label="Model status" onClick={c.tapChip} style={{ position: "relative", width: 44, height: 44, margin: -4, padding: 4, border: 0, background: "transparent", cursor: "pointer" }}>
        <span className={oc ? "ic ink hot blink" : c.chip > 0 ? "ic ink blink" : "ic ink"} aria-hidden="true" style={{ backgroundPosition: "-36px 0" }} />
        {[7, 19, 31].map((left, i) => (
          <span key={left} aria-hidden="true" style={{ ...box(left, 44, 6, 6), display: "block", background: lit > i ? pipOn : "var(--ghost)" }} />
        ))}
      </button>
      {needs && bellHref !== undefined ? (
        <a
          href={bellHref}
          aria-label="Alert: something is waiting for your answer. Go to it"
          onClick={(event) => {
            c.touch();
            onBell?.(event);
          }}
          style={{ display: "block" }}
        >
          {bell}
        </a>
      ) : (
        <div role="img" aria-label={needs ? "Alert: something is waiting for your answer" : "No alerts"}>
          {bell}
        </div>
      )}
      {gaugeHref !== undefined ? (
        <a href={gaugeHref} aria-label={`${gaugeLabel}. Open the limits in Settings`} onClick={() => c.touch()} style={gaugeStyle}>
          {gauge}
        </a>
      ) : (
        <div role="img" aria-label={gaugeLabel} style={gaugeStyle}>
          {gauge}
        </div>
      )}
    </div>
  );
}

export interface HeadlineProps {
  c: Console;
  /** The screen is showing an earlier moment, so an alarm is lit and does not blink. */
  still?: boolean;
  /** Where to go to answer, on a screen that has no keys under the room for it. */
  href?: string | undefined;
  /** What is there, as the link is named: "the plan", or "the tool that waits". */
  to?: string | undefined;
  onFollow?: ((event: MouseEvent<HTMLAnchorElement>) => void) | undefined;
}

/** The large line: who needs a person, or that nobody does. */
export function Headline({ c, still = false, href, to = "the plan", onFollow }: HeadlineProps): ReactNode {
  const top = headline(c.view);
  const quiet = top.steady || still;
  const line = (
    <div
      className={top.alarm ? `alarm panel${quiet ? " steady" : ""}` : c.oc && c.going ? "lt glitch panel" : "lt panel"}
      role="status"
      style={{ position: "relative", width: 360, height: 78, boxSizing: "border-box", border: `3px solid ${top.alarm ? "var(--al)" : "var(--ink)"}`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 60, lineHeight: "60px", whiteSpace: "nowrap" }}
    >
      {!top.alarm && c.oc && c.going ? "OVERCLOCK" : top.text}
    </div>
  );
  if (href === undefined) return line;
  return (
    <a
      href={href}
      aria-label={`${top.text}. Go to ${to}`}
      onClick={(event) => {
        c.touch();
        onFollow?.(event);
      }}
      style={{ display: "block", width: 360, color: "inherit", textDecoration: "none" }}
    >
      {line}
    </a>
  );
}

/** The line under the large one: how many are working, or what the server just answered. */
export function SummaryLine({ c }: { c: Console }): ReactNode {
  const now = useBeat(c.oc);
  const { total, burn } = rates(c, now);
  const { count } = c.view;
  return (
    <div className="lt" role={c.notice === undefined ? undefined : "alert"} style={{ width: 360, textAlign: "center", fontSize: 20, lineHeight: "22px", whiteSpace: "nowrap", overflow: "hidden", color: c.notice === undefined ? "var(--mid)" : "var(--al)" }}>
      {c.notice ?? (c.oc ? `ROOT // ${total} T/S // BURN x${burn}` : `${count.work} WORKING / ${count.wait + count.paused + count.gate} WAITING / ${count.done} DONE`)}
    </div>
  );
}

/** The team room: the four stages, the work in the middle, and a robot at every seat. */
export function Room({ c, workHref }: { c: Console; workHref?: string | undefined }): ReactNode {
  const { view, oc } = c;
  const now = useBeat(oc);
  const { total } = rates(c, now);
  const wires = oc ? wiresOf(view.seats) : [];
  const title = (view.title === "" ? "NO RUN" : view.title).toUpperCase();
  const work: CSSProperties = { ...box(87, 144, 180, 30), boxSizing: "border-box", border: "3px solid var(--ink)", background: "var(--bg)", padding: "0 6px", textAlign: "center", fontSize: 18, lineHeight: "24px", whiteSpace: "nowrap", overflow: "hidden", color: "var(--ink)", textDecoration: "none", display: "block" };
  const shownTitle = title.length > 22 ? `${title.slice(0, 20)}..` : title;
  return (
    <div className="room panel" role="group" aria-label="Team room" style={{ position: "relative", width: 360, height: 288, boxSizing: "border-box", border: "3px solid var(--ink)" }}>
      {oc &&
        [[15, 1.8, 0], [51, 2.6, -0.8], [105, 1.4, -0.3], [126, 2.2, -1.4], [228, 1.6, -0.6], [246, 2.9, -2], [300, 2, -1.1], [339, 1.5, -0.2]].map(([left, length, delay]) => (
          <div key={left} className="rain" aria-hidden="true" style={{ left, animationDuration: `${length}s`, animationDelay: `${delay}s` }} />
        ))}

      <div style={{ ...box(6, 3, 342), boxSizing: "border-box", padding: 3, background: "var(--bg)", display: "flex", gap: 8 }}>
        {["PLAN", "DESIGN", "BUILD", "TEST"].map((name, i) => {
          const state = view.stages[i] ?? "ghost";
          return (
            <div
              key={name}
              className={state === "alarm" ? "alarm" : "lt"}
              role="img"
              aria-label={`${name}: ${state === "alarm" ? "waiting on you" : state === "lit" ? "under way" : "quiet"}`}
              style={{ flex: "1 1 0", height: 27, boxSizing: "border-box", border: `3px solid ${state === "ghost" ? "var(--ghost)" : state === "alarm" ? "var(--al)" : "var(--ink)"}`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18, lineHeight: "18px" }}
            >
              {name}
            </div>
          );
        })}
      </div>

      {oc ? (
        <div className="core lt" role="img" aria-label={`Model core, ${total} tokens per second`} style={{ ...box(129, 144, 96, 27), boxSizing: "border-box", border: "3px solid var(--ink)", background: "#000000", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18, lineHeight: "18px", whiteSpace: "nowrap" }}>
          {total} T/S
        </div>
      ) : workHref !== undefined ? (
        <a className="lt" href={workHref} aria-label={view.title === "" ? "No run. Open the app" : `${view.title}. Open this run`} onClick={() => c.touch()} style={work}>
          {shownTitle}
        </a>
      ) : (
        <div className="lt" title={view.title} style={work}>
          {shownTitle}
        </div>
      )}

      {wires.map((wire, i) => (
        <div key={i} className={wire.cls} aria-hidden="true" style={{ left: wire.left, top: wire.top, width: wire.w, height: wire.h }} />
      ))}

      {view.seats.map((seat, i) => {
        const state = STATE[seat.state];
        const on = seat.id === c.selId && seat.present;
        const isHot = seat.boosted !== undefined && seat.state === "work";
        const mark = !seat.present ? "" : isHot ? "UP" : state.mark;
        const robot = !seat.present ? `${oc ? "mbc" : "mb ink"} s-off` : `${oc ? "mbc" : "mb ink"} ${state.cls}${isHot ? " fast" : ""}`;
        return (
          <button
            key={seat.id}
            type="button"
            // The name a person can say starts with the label they can see on the seat.
            aria-label={seat.present ? `${seat.tag}: ${seat.name}, ${state.word}${seat.boosted !== undefined ? ", boosted" : ""}. Show details` : `${seat.tag}: ${seat.name}, not part of this run`}
            aria-pressed={seat.present ? on : undefined}
            aria-disabled={seat.present ? undefined : true}
            onClick={() => (seat.present ? c.pick(seat.id) : c.touch())}
            style={{ ...box(seatLeft(seat.col), seat.top ? 39 : oc ? 180 : 177, SEAT_W, 99), padding: 0, margin: 0, border: 0, background: "transparent", cursor: seat.present ? "pointer" : "default", color: "var(--ink)" }}
          >
            <span aria-hidden="true" style={{ ...box(2, 0, 66, 72), display: "block", background: "var(--bg)" }} />
            <span className={robot} aria-hidden="true" style={{ ...box(5, 0), backgroundPositionY: -seat.row * 72, opacity: seat.present ? state.op : 0.13, animationDelay: DELAYS[i] }} />
            {/* The mark is drawn by the stylesheet from its attribute: it pictures a state, and is no part of the seat's name. */}
            {mark !== "" && (
              <span className={isHot ? "lt mkb" : state.markCls} aria-hidden="true" data-mark={mark} style={{ ...box(seat.col === 4 ? 46 : 52, 0), boxSizing: "border-box", minWidth: 18, height: 24, padding: "0 1px", display: "block", textAlign: "center", fontSize: 24, lineHeight: "24px", background: seat.state === "gate" ? undefined : "var(--bg)" }} />
            )}
            <span className="lt" style={{ ...box(2, 75, 66, 21), display: "block", textAlign: "center", fontSize: 20, lineHeight: "21px", boxSizing: "border-box", background: "var(--bg)", borderBottom: `3px solid ${on ? "var(--ink)" : "transparent"}`, opacity: seat.present ? 1 : 0.3 }}>
              {seat.tag}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** The chosen agent: its portrait, how it is, how far it has come, what it is on and what follows. */
export function AgentCard({ c }: { c: Console }): ReactNode {
  const { view, sel } = c;
  const state = STATE[sel.state];
  const taskLines = wrap(view.status === "idle" ? "No run on the server yet. Start one from the app and it shows up here." : sel.task, 30).slice(0, 4);
  const segments = Math.min(6, sel.tot);
  const segmentsLit = sel.tot <= 6 ? sel.now : Math.round((sel.now / sel.tot) * 6);
  return (
    <div style={{ position: "relative", width: 360, height: 252, boxSizing: "border-box", border: "3px solid var(--ink)" }}>
      <div className={`mb2 ink${sel.present ? "" : " ghost"}`} role="img" aria-label={`Portrait of ${sel.name}`} style={{ ...box(9, 9), backgroundPosition: `0 ${-sel.row * 144}px` }} />
      <div aria-hidden="true" style={{ ...box(9, 105, 120, 3), background: "var(--ink)" }} />
      <div className="lt" style={{ ...box(141, 9, 204), fontSize: 30, lineHeight: "27px", whiteSpace: "nowrap" }}>
        {view.status === "idle" ? "NO RUN" : sel.name}
      </div>
      {view.status !== "idle" && (
        <>
          <div style={{ ...box(141, 42), display: "flex" }}>
            <div className={sel.state === "gate" ? "alarm" : "lt"} style={{ fontSize: 22, lineHeight: "24px", padding: "0 6px", border: "3px solid var(--ink)", whiteSpace: "nowrap" }}>
              {sel.present ? state.label : "NOT IN THIS RUN"}
            </div>
          </div>
          <div role="img" aria-label={`Step ${sel.now} of ${sel.tot}`} style={{ ...box(141, 84), display: "flex", alignItems: "center", gap: 3 }}>
            {Array.from({ length: segments }, (_, i) => (
              <div key={i} style={{ width: 24, height: 15, background: i < segmentsLit ? "var(--ink)" : "var(--ghost)" }} />
            ))}
            <div className="lt" style={{ fontSize: 20, lineHeight: "15px", marginLeft: 6 }}>
              {sel.now}/{sel.tot}
            </div>
          </div>
        </>
      )}
      <div key={`${sel.id}-${c.tick}`} className="lt" style={{ ...box(12, 120, 333), fontSize: 22, lineHeight: "23px" }}>
        {taskLines.map((line, i) => (
          <div key={`${i}-${line}`} className="tw" style={{ whiteSpace: "nowrap", animationDelay: `${(i * 0.4).toFixed(2)}s` }}>
            {line}
          </div>
        ))}
      </div>
      {view.status !== "idle" && sel.next !== "" && (
        <div className="lt" style={{ ...box(12, 213, 333), fontSize: 20, lineHeight: "21px", whiteSpace: "nowrap", overflow: "hidden" }}>
          <span style={{ color: "var(--mid)" }}>NEXT </span>
          {sel.next}
        </div>
      )}
    </div>
  );
}

/** Overclock's card: the chosen agent's own log as it arrives, and a line to write to it. */
export function Wiretap({ c }: { c: Console }): ReactNode {
  const { sel, canCommand, atGate } = c;
  const now = useBeat();
  const rate = rates(c, now).of(sel);
  const live: LogLine[] = sel.calling && c.going ? [{ t: `[live] writing, ${rate} t/s`, tone: "g" }] : [];
  const logLines = [...sel.log, ...live].slice(-6);
  return (
    <div className="panel" style={{ position: "relative", width: 360, height: 252, boxSizing: "border-box", border: "3px solid var(--ink)", background: "#000000" }}>
      <div style={{ ...box(0, 0, 354, 27), boxSizing: "border-box", padding: "0 9px", background: "var(--ink)", color: "#000000", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 9, fontSize: 20, lineHeight: "27px", whiteSpace: "nowrap" }}>
        <div>WIRETAP://{sel.id.toUpperCase()}</div>
        <div>
          {rate} T/S CTX {k(sel.context)}
        </div>
      </div>
      <div key={`${sel.id}-${c.tick}`} role="log" aria-label={`Live log for ${sel.name}`} style={{ ...box(9, 33, 336, 132), overflow: "hidden", fontSize: 20, lineHeight: "22px" }}>
        {logLines.length === 0 ? (
          <div className="ld" style={{ whiteSpace: "pre" }}>-- nothing yet --</div>
        ) : (
          logLines.map((line, i) => (
            <div key={`${i}-${line.t}`} className={`tw ${TONE[line.tone]}`} style={{ whiteSpace: "pre", animationDelay: `${(i * 0.08).toFixed(2)}s` }}>
              {line.t}
            </div>
          ))
        )}
      </div>
      <div aria-hidden="true" style={{ ...box(9, 171, 336, 3), background: "var(--ghost)" }} />
      <div style={{ ...box(9, 186, 336, 48), display: "flex", alignItems: "center", gap: 9 }}>
        <label htmlFor="mon-cmd" className="lt" style={{ fontSize: 26, lineHeight: "26px" }}>
          &gt;
        </label>
        <input
          id="mon-cmd"
          ref={c.input}
          className="cmd"
          type="text"
          maxLength={140}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          disabled={!canCommand && !atGate}
          onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
            if (event.key === "Enter") c.sendMessage();
          }}
          placeholder={atGate ? "why it goes back..." : `tell ${sel.id}...`}
          aria-label={atGate ? "Why the plan goes back" : `Message to ${sel.name}`}
          style={{ flex: "1 1 0", minWidth: 0, height: 45, boxSizing: "border-box", padding: "0 6px", fontFamily: "inherit", fontSize: 22, color: "#39d9ff", background: "transparent", border: 0, borderBottom: "3px solid var(--mid)", borderRadius: 0 }}
        />
        <button type="button" className="key" onClick={c.sendMessage} aria-disabled={canCommand ? undefined : true} style={{ width: 78, height: 45, padding: 0, fontSize: 24, background: "transparent", color: canCommand ? "var(--ink)" : "var(--mid)", border: `3px solid ${canCommand ? "var(--ink)" : "var(--ghost)"}`, cursor: "pointer" }}>
          SEND
        </button>
      </div>
    </div>
  );
}

const softKey: CSSProperties = { flex: "1 1 0", height: 72, fontSize: 30, border: "3px solid var(--ink)", cursor: "pointer" };
const hollow: CSSProperties = { ...softKey, background: "transparent", color: "var(--ink)" };
const filled: CSSProperties = { ...softKey, background: "var(--ink)", color: "var(--bg)" };

/** The two keys that answer the plan. */
export function GateKeys({ c }: { c: Console }): ReactNode {
  return (
    <div role="group" aria-label="Your answer to the plan" style={{ width: 360, display: "flex", gap: 12 }}>
      <button type="button" className="key" onClick={c.approve} style={filled}>
        APPROVE
      </button>
      <button type="button" className="key" onClick={c.sendBack} aria-label={c.armed === "back" ? "Tap again to send the plan back. That ends the run." : "Send back"} style={c.armed === "back" ? filled : hollow}>
        {c.armed === "back" ? "ENDS RUN?" : "SEND BACK"}
      </button>
    </div>
  );
}

/**
 * The key for an agent that waits to use a tool. It is not answered from here: a yes sends something out of the
 * app, and the person is owed a look at exactly what. So the one key leads to where that is shown, with the two
 * answers under it.
 */
export function AskKeys({ c, href, onFollow }: { c: Console; href: string; onFollow?: ((event: MouseEvent<HTMLAnchorElement>) => void) | undefined }): ReactNode {
  if (c.ask === undefined) return null;
  return (
    <div style={{ width: 360, display: "flex", gap: 12 }}>
      <a
        className="key"
        href={href}
        aria-label={`See it and answer: what ${c.sel.name.toLowerCase()} would send to the tool ${c.ask.tool}`}
        onClick={(event) => {
          c.touch();
          onFollow?.(event);
        }}
        style={{ ...filled, display: "flex", alignItems: "center", justifyContent: "center", textDecoration: "none", boxSizing: "border-box" }}
      >
        SEE IT AND ANSWER
      </a>
    </div>
  );
}

/**
 * The keys for a run that stopped short: pick it up where it stopped, or start it over. Each wants a second tap,
 * and says on the key what that tap will do.
 */
export function StopKeys({ c }: { c: Console }): ReactNode {
  const stop = c.stop;
  if (stop === undefined) return null;
  return (
    <div role="group" aria-label="What to do about the run that stopped" style={{ width: 360, display: "flex", gap: 12 }}>
      {stop.canContinue && (
        <button type="button" className="key" onClick={c.goOn} aria-label={c.armed === "go" ? "Go on? Tap again to continue the run. Everything that was finished is kept." : "Continue"} style={filled}>
          {c.armed === "go" ? "GO ON?" : "CONTINUE"}
        </button>
      )}
      {stop.canRestart && (
        <button
          type="button"
          className="key"
          onClick={c.again}
          aria-label={c.armed === "again" ? "New run? Tap again to start a new run from the same request." : "Start again"}
          style={c.armed === "again" || !stop.canContinue ? filled : hollow}
        >
          {c.armed === "again" ? "NEW RUN?" : "START AGAIN"}
        </button>
      )}
    </div>
  );
}

/** The two keys that move from one agent to the next. */
export function NavKeys({ c }: { c: Console }): ReactNode {
  return (
    <div style={{ width: 360, display: "flex", gap: 12 }}>
      {/* The arrows are drawn by the stylesheet, so each key's name starts with the word it shows. */}
      <button type="button" className="key" onClick={() => c.step(-1)} aria-label="Prev: the agent before this one" style={hollow}>
        <span aria-hidden="true" data-mark="< " />
        PREV
      </button>
      <button type="button" className="key" onClick={() => c.step(1)} aria-label="Next: the agent after this one" style={hollow}>
        NEXT
        <span aria-hidden="true" data-mark=" >" />
      </button>
    </div>
  );
}

interface Look {
  bg: string;
  fg: string;
  edge: string;
}
const plain: Look = { bg: "transparent", fg: "var(--ink)", edge: "var(--ink)" };
const off: Look = { bg: "transparent", fg: "var(--mid)", edge: "var(--ghost)" };
const amber: Look = { bg: "#ffd166", fg: "#000000", edge: "#ffd166" };
const cyan: Look = { bg: "#39d9ff", fg: "#000000", edge: "#39d9ff" };

/** Overclock's keys: pause, boost and nudge the chosen agent, or force and bounce the plan. */
export function OperatorKeys({ c }: { c: Console }): ReactNode {
  const { sel, armed, canCommand, going } = c;
  interface Key {
    t: string;
    look: Look;
    on?: boolean | undefined;
    dis?: boolean;
    pick: () => void;
  }
  const canNudge = going && sel.present;
  const nudgeKey: Key = { t: "NUDGE", look: canNudge ? plain : off, dis: !canNudge, pick: c.nudge };
  const paused = sel.state === "paused";
  const boosted = sel.boosted !== undefined;
  const keys: Key[] = c.atGate
    ? [
        { t: armed === "force" ? "SURE?" : "FORCE", look: amber, pick: c.force },
        { t: armed === "back" ? "SURE?" : "BOUNCE", look: armed === "back" ? cyan : plain, pick: c.sendBack },
        nudgeKey,
      ]
    : [
        { t: paused ? "RESUME" : "PAUSE", look: !canCommand ? off : paused ? cyan : plain, on: canCommand ? paused : undefined, dis: !canCommand, pick: c.togglePause },
        {
          t: boosted ? "UNBOOST" : armed === "boost" ? "SURE?" : "BOOST",
          look: !canCommand ? off : boosted || armed === "boost" ? amber : plain,
          on: canCommand ? boosted : undefined,
          dis: !canCommand,
          pick: c.toggleBoost,
        },
        nudgeKey,
      ];
  return (
    <div role="group" aria-label="Operator commands" style={{ width: 360, display: "flex", gap: 9 }}>
      {keys.map((key) => (
        <button key={key.t} type="button" className="key" aria-pressed={key.on} aria-disabled={key.dis === true ? true : undefined} onClick={key.pick} style={{ flex: "1 1 0", minWidth: 0, height: 72, padding: 0, fontSize: 26, background: key.look.bg, color: key.look.fg, border: `3px solid ${key.look.edge}`, cursor: "pointer" }}>
          {key.t}
        </button>
      ))}
    </div>
  );
}

/** What plays while Overclock starts, over whatever it is given to cover. */
export function BootScreen({ style }: { style: CSSProperties }): ReactNode {
  return (
    <div className="boot" aria-hidden="true" style={{ boxSizing: "border-box", padding: "0 30px", background: "#000000", pointerEvents: "none", display: "flex", flexDirection: "column", justifyContent: "center", gap: 9, fontSize: 30, lineHeight: "30px", color: "#39ff9c", textShadow: "0 0 6px rgba(57,255,156,0.6)", ...style }}>
      <div className="bl1" style={{ whiteSpace: "nowrap" }}>&gt; THERMAL LIMITS OFF</div>
      <div className="bl2" style={{ whiteSpace: "nowrap" }}>&gt; LIGHTS OUT</div>
      <div className="bl3" style={{ whiteSpace: "nowrap" }}>&gt; ROOT@ENSEMBLE GRANTED</div>
      <div className="bl4" style={{ whiteSpace: "nowrap", fontSize: 20, lineHeight: "24px", color: "#1fae6b", textShadow: "none" }}>
        TAP THE HOT CHIP TO COOL DOWN
      </div>
    </div>
  );
}

/** The flash on the way out of Overclock. */
export function CoolScreen({ style }: { style: CSSProperties }): ReactNode {
  return (
    <div className="cool" aria-hidden="true" style={{ background: "var(--bg)", pointerEvents: "none", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 30, lineHeight: "30px", ...style }}>
      COOLING DOWN
    </div>
  );
}
