/**
 * The phone monitor: the team as a segment display, for a phone left on a stand.
 *
 * Standard mode shows who is working and raises an alarm when the plan waits for
 * a signature. Three taps on the chip open Overclock, the same screen with the
 * lights out, each agent's log, and the commands that reach into a run.
 *
 * The layout is the design's reference page, position for position, with the
 * room widened from six seats to the ten a team has.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import type { RunEvent } from "@ensemble/core";
import { ApiError, decide, listRuns, openStream, operate, type OperatorAction, type RunSummary } from "../data.js";
import { SEAT_W, pickRun, seatLeft, wiresOf, wrap } from "./layout.js";
import { Meter } from "./meter.js";
import { buildMonitor, firstSeat, headline, seatOf, type AgentState, type LogLine, type MonitorView, type Seat } from "./model.js";
import "./monitor.css";

const W = 390;
const H = 844;
/** How long a second tap has to confirm a key that cannot be taken back, and how close together the chip's taps must be. */
const CONFIRM_MS = 3000;
const CHIP_MS = 2000;
const BOOT_MS = 3200;
/** A display left on all day is moved a little every few minutes. */
const SHIFT_MS = 4 * 60_000;
const SHIFTS: readonly [number, number][] = [[0, 0], [2, 1], [1, 3], [-1, 2], [-2, 0], [-1, -2], [1, -1]];
const NOTE_FROM_PHONE = "Sent back from the phone monitor.";
const DELAYS = ["0s", "-0.2s", "-0.1s", "-0.35s", "-0.9s", "-0.15s", "-0.5s", "-0.05s", "-0.7s", "-0.3s"];

const STATE: Record<AgentState, { label: string; word: string; cls: string; op: number; mark: string; markCls: string }> = {
  work: { label: "WORKING", word: "working", cls: "s-work", op: 1, mark: "", markCls: "lt" },
  wait: { label: "WAITING", word: "waiting", cls: "s-wait", op: 1, mark: "..", markCls: "lt blink" },
  gate: { label: "NEEDS YOU", word: "needs you", cls: "s-gate", op: 1, mark: "!", markCls: "alarm" },
  done: { label: "DONE", word: "done", cls: "s-done", op: 0.35, mark: "z", markCls: "lt" },
  paused: { label: "PAUSED", word: "paused", cls: "s-done", op: 0.75, mark: "||", markCls: "lt mkp" },
};
const TONE: Record<LogLine["tone"], string> = { g: "lg", a: "la", c: "lc", d: "ld" };

const box = (left: number, top: number, width?: number, height?: number): CSSProperties => ({
  position: "absolute",
  left,
  top,
  ...(width === undefined ? {} : { width }),
  ...(height === undefined ? {} : { height }),
});

function useShownRun(): { run: RunSummary | undefined; linked: boolean } {
  const [run, setRun] = useState<RunSummary>();
  const [linked, setLinked] = useState(true);
  useEffect(() => {
    let gone = false;
    const look = (): void =>
      void listRuns().then(
        (runs) => {
          if (gone) return;
          setLinked(true);
          setRun(pickRun(runs));
        },
        () => {
          if (!gone) setLinked(false);
        },
      );
    look();
    const timer = window.setInterval(look, 4000);
    return () => {
      gone = true;
      window.clearInterval(timer);
    };
  }, []);
  return { run, linked };
}

function useFeed(id: string | undefined, meter: Meter): RunEvent[] {
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [again, setAgain] = useState(0);
  useEffect(() => {
    setEvents([]);
    meter.clear();
    if (id === undefined) return;
    let timer = 0;
    const close = openStream(id, {
      // A stream that drops and comes back sends the run again from the start, so only what is new is kept.
      onEvents: (batch) =>
        setEvents((all) => {
          const last = all.at(-1)?.seq ?? 0;
          const more = batch.filter((event) => event.seq > last);
          return more.length === 0 ? all : [...all, ...more];
        }),
      onText: (chunk) => meter.add(seatOf(chunk.agent), chunk.chunk.length + (chunk.thinking ?? 0)),
      onCaughtUp: () => {},
      onEnd: () => {},
      // The server may be restarting to take an update. A display nobody is watching has to find its own way back.
      onError: () => {
        timer = window.setTimeout(() => setAgain((n) => n + 1), 3000);
      },
    });
    return () => {
      window.clearTimeout(timer);
      close();
    };
  }, [id, again, meter]);
  return events;
}

/** The canvas fitted to the screen: whole on a phone, and as large as fits anywhere bigger. */
function useFit(page: { current: HTMLDivElement | null }): { scale: number; top: number } {
  const [fit, setFit] = useState({ scale: 1, top: 0 });
  useEffect(() => {
    const measure = (): void => {
      const style = page.current === null ? undefined : window.getComputedStyle(page.current);
      const top = style === undefined ? 0 : Number.parseFloat(style.paddingTop) || 0;
      const bottom = style === undefined ? 0 : Number.parseFloat(style.paddingBottom) || 0;
      // The design keeps 22 px clear under its keys, which may sit behind the home bar.
      const room = window.innerHeight - top - Math.max(0, bottom - 22);
      const s = Math.min(window.innerWidth / W, room / H);
      // A phone a little larger than the design shows it at its own size, so every art pixel stays square.
      setFit({ scale: s >= 1 && s < 1.25 ? 1 : s, top });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [page]);
  return fit;
}

const stored = (where: Storage | undefined, key: string): string | null => {
  try {
    return where?.getItem(key) ?? null;
  } catch {
    return null;
  }
};
const store = (where: Storage | undefined, key: string, value: string | null): void => {
  try {
    if (value === null) where?.removeItem(key);
    else where?.setItem(key, value);
  } catch {
    // A browser that keeps nothing still shows the screen; it just forgets the choice.
  }
};

const k = (tokens: number): string => (tokens >= 1000 ? `${Math.round(tokens / 1000)}K` : String(tokens));

export function Monitor(): ReactNode {
  const page = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const meter = useRef(new Meter()).current;
  const { run, linked } = useShownRun();
  const events = useFeed(run?.id, meter);
  const fit = useFit(page);

  const [picked, setPicked] = useState<string>();
  const [tick, setTick] = useState(0);
  const [chip, setChip] = useState(0);
  const chipAt = useRef(0);
  const [oc, setOc] = useState(() => stored(window.sessionStorage, "ensemble:overclock") === "1");
  const [booting, setBooting] = useState(false);
  const [cooling, setCooling] = useState(false);
  const [day, setDay] = useState(() => (new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("theme") ?? stored(window.localStorage, "ensemble:monitor-theme")) === "day");
  const [armed, setArmed] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [shift, setShift] = useState(0);
  const [, setBeat] = useState(0);

  // The clock, the rates and the timers that let go of a half-given command all run off one beat a second.
  useEffect(() => {
    const beat = window.setInterval(() => setBeat((n) => n + 1), 1000);
    const move = window.setInterval(() => setShift((n) => (n + 1) % SHIFTS.length), SHIFT_MS);
    return () => {
      window.clearInterval(beat);
      window.clearInterval(move);
    };
  }, []);
  useEffect(() => {
    if (armed === undefined) return;
    const timer = window.setTimeout(() => setArmed(undefined), CONFIRM_MS);
    return () => window.clearTimeout(timer);
  }, [armed]);
  useEffect(() => {
    if (notice === undefined) return;
    const timer = window.setTimeout(() => setNotice(undefined), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    if (!booting) return;
    const timer = window.setTimeout(() => setBooting(false), BOOT_MS);
    return () => window.clearTimeout(timer);
  }, [booting]);
  useEffect(() => {
    if (!cooling) return;
    const timer = window.setTimeout(() => setCooling(false), 900);
    return () => window.clearTimeout(timer);
  }, [cooling]);

  const view: MonitorView = useMemo(() => buildMonitor(events, { interrupted: run?.status === "interrupted" }), [events, run?.status]);
  const going = run !== undefined && run.live && (view.status === "running" || view.status === "awaiting_approval");

  // When someone starts to need a person, the screen turns to them, so the keys that answer are already there.
  const gate = view.gate;
  useEffect(() => {
    if (gate !== undefined) setPicked(gate);
  }, [gate]);

  const present = view.seats.filter((seat) => seat.present);
  const selId = picked !== undefined && present.some((seat) => seat.id === picked) ? picked : firstSeat(view);
  const sel = view.seats.find((seat) => seat.id === selId) ?? (view.seats[0] as Seat);
  const selState = STATE[sel.state];

  const now = Date.now();
  const rateOf = (seat: Seat): number => (seat.present && seat.calling ? meter.rate(seat.id, now) : 0);
  const total = view.seats.reduce((sum, seat) => sum + rateOf(seat), 0);
  const hot = view.seats.filter((seat) => seat.boosted !== undefined && seat.state === "work");
  // The rate right now against the rate of one model writing at this run's usual pace.
  const burn = Math.min(9.9, view.usualRate > 0 ? total / view.usualRate : total > 0 ? 1 : 0).toFixed(1);

  // The line under the headline holds about forty characters, so a longer answer is cut to its first sentence.
  const say = useCallback((text: string) => setNotice((text.split(/(?<=\.)\s/)[0] ?? text).toUpperCase().slice(0, 44)), []);
  /** Whatever else was tapped, the chip's count starts again and a half-given command is dropped. */
  const touch = (keep?: string): void => {
    setChip(0);
    if (armed !== undefined && armed !== keep) setArmed(undefined);
  };
  const send = (work: Promise<unknown>): void =>
    void work.catch((error: unknown) => say(error instanceof ApiError ? error.message : "That did not reach the server"));
  const command = (seat: Seat, action: OperatorAction, text?: string): void => {
    if (run !== undefined) send(operate(run.id, seat.id, action, text));
  };
  /** True the second time a key is tapped within the time a confirmation lasts. */
  const confirmed = (key: string): boolean => {
    if (armed === key) {
      setArmed(undefined);
      return true;
    }
    setArmed(key);
    return false;
  };

  const pick = (id: string): void => {
    touch();
    setPicked(id);
    setTick((n) => n + 1);
  };
  const step = (by: number): void => {
    if (present.length === 0) return;
    const at = Math.max(0, present.findIndex((seat) => seat.id === selId));
    pick((present[(at + by + present.length) % present.length] as Seat).id);
  };
  const approve = (): void => {
    touch();
    if (run !== undefined) send(decide(run.id, true));
  };
  const sendBack = (): void => {
    touch("back");
    if (run === undefined || !confirmed("back")) return;
    const typed = (input.current?.value ?? "").replace(/\s+/g, " ").trim();
    if (input.current !== null) input.current.value = "";
    send(decide(run.id, false, typed === "" ? NOTE_FROM_PHONE : typed));
  };
  const force = (): void => {
    touch("force");
    if (run !== undefined && confirmed("force")) send(decide(run.id, true));
  };

  const tapChip = (): void => {
    if (armed !== undefined) setArmed(undefined);
    if (oc) {
      // Leaving puts everything back as a person who never found the door would expect to find it.
      for (const seat of view.seats) {
        if (!going || !seat.present) continue;
        if (seat.state === "paused") command(seat, "resume");
        if (seat.boosted !== undefined) command(seat, "unboost");
      }
      setOc(false);
      store(window.sessionStorage, "ensemble:overclock", null);
      setCooling(true);
      setChip(0);
      setTick((n) => n + 1);
      return;
    }
    const at = Date.now();
    const count = at - chipAt.current <= CHIP_MS ? chip + 1 : 1;
    chipAt.current = at;
    if (count >= 3) {
      setOc(true);
      store(window.sessionStorage, "ensemble:overclock", "1");
      setBooting(true);
      setChip(0);
      setTick((n) => n + 1);
    } else setChip(count);
  };
  const tapClock = (): void => {
    touch();
    if (oc) return;
    setDay((was) => {
      store(window.localStorage, "ensemble:monitor-theme", was ? "night" : "day");
      return !was;
    });
  };
  const sendMessage = (): void => {
    touch();
    const text = (input.current?.value ?? "").replace(/\s+/g, " ").trim();
    if (text === "" || !canCommand) return;
    if (input.current !== null) input.current.value = "";
    command(sel, "message", text);
  };

  // ---------------------------------------------------------------- what the screen says
  const clock = new Date(now);
  const hours = clock.getHours();
  const minutes = clock.getMinutes();
  const h12 = hours % 12 === 0 ? 12 : hours % 12;
  const digit = (value: number): number => (value < 0 ? -330 : -value * 30);
  const ampm = hours >= 12 ? "PM" : "AM";
  const top = headline(view);
  const needs = view.gate !== undefined;
  const lit = oc ? 3 : chip;
  const pipOn = oc ? "#ff5a3c" : "var(--ink)";
  const budgetLit = view.budgetPercent <= 0 ? 0 : Math.min(5, Math.ceil(view.budgetPercent / 20));
  const title = (view.title === "" ? "NO RUN" : view.title).toUpperCase();
  const canCommand = going && sel.present && sel.state !== "done";
  const atGate = needs && sel.id === view.gate;
  const wires = oc ? wiresOf(view.seats) : [];

  const taskLines = wrap(view.status === "idle" ? "No run on the server yet. Start one from the app and it shows up here." : sel.task, 30).slice(0, 4);
  const segments = Math.min(6, sel.tot);
  const segmentsLit = sel.tot <= 6 ? sel.now : Math.round((sel.now / sel.tot) * 6);
  const live: LogLine[] = sel.calling && going ? [{ t: `[live] writing, ${rateOf(sel)} t/s`, tone: "g" }] : [];
  const logLines = [...sel.log, ...live].slice(-6);

  const plain = { bg: "transparent", fg: "var(--ink)", edge: "var(--ink)" };
  const off = { bg: "transparent", fg: "var(--mid)", edge: "var(--ghost)" };
  const amber = { bg: "#ffd166", fg: "#000000", edge: "#ffd166" };
  const cyan = { bg: "#39d9ff", fg: "#000000", edge: "#39d9ff" };
  interface Key {
    t: string;
    look: { bg: string; fg: string; edge: string };
    on?: boolean | undefined;
    dis?: boolean;
    pick: () => void;
  }
  const nudgeKey: Key = {
    t: "NUDGE",
    look: going && sel.present ? plain : off,
    dis: !(going && sel.present),
    pick: () => {
      touch();
      if (going && sel.present) command(sel, "nudge");
    },
  };
  const paused = sel.state === "paused";
  const boosted = sel.boosted !== undefined;
  const keys: Key[] = atGate
    ? [
        { t: armed === "force" ? "SURE?" : "FORCE", look: amber, pick: force },
        { t: armed === "back" ? "SURE?" : "BOUNCE", look: armed === "back" ? cyan : plain, pick: sendBack },
        nudgeKey,
      ]
    : [
        {
          t: paused ? "RESUME" : "PAUSE",
          look: !canCommand ? off : paused ? cyan : plain,
          on: canCommand ? paused : undefined,
          dis: !canCommand,
          pick: () => {
            touch();
            if (canCommand) command(sel, paused ? "resume" : "pause");
          },
        },
        {
          t: boosted ? "UNBOOST" : armed === "boost" ? "SURE?" : "BOOST",
          look: !canCommand ? off : boosted || armed === "boost" ? amber : plain,
          on: canCommand ? boosted : undefined,
          dis: !canCommand,
          pick: () => {
            touch("boost");
            if (!canCommand) return;
            if (boosted) command(sel, "unboost");
            else if (confirmed("boost")) command(sel, "boost");
          },
        },
        nudgeKey,
      ];

  const softKey: CSSProperties = { flex: "1 1 0", height: 72, fontSize: 30, border: "3px solid var(--ink)", cursor: "pointer" };
  const hollow: CSSProperties = { ...softKey, background: "transparent", color: "var(--ink)" };
  const [dx, dy] = SHIFTS[shift] ?? [0, 0];

  return (
    <div ref={page} className={`mon-page ${oc ? "th-den" : day ? "th-day" : "th-night"}`}>
      <div className="mon-fit" style={{ top: fit.top, transform: `translateX(-50%) scale(${fit.scale})` }}>
        <main className={`mon ${oc ? "th-den" : day ? "th-day" : "th-night"}`} aria-label="Team monitor" style={{ transform: `translate(${dx}px, ${dy}px)` }}>
          {/* ---- clock: tap it to change between the night and daylight displays */}
          <button
            aria-label={`Clock ${h12}:${minutes < 10 ? "0" : ""}${minutes} ${ampm}. ${oc ? "" : day ? "Switch to the night display" : "Switch to the daylight display"}`}
            onClick={tapClock}
            style={{ ...box(16, 14), display: "flex", alignItems: "center", gap: 3, padding: 0, margin: 0, border: 0, background: "transparent", color: "inherit", cursor: oc ? "default" : "pointer" }}
          >
            {[h12 >= 10 ? 1 : -1, h12 % 10].map((value, i) => (
              <span key={`h${i}`} aria-hidden="true" style={{ position: "relative", width: 30, height: 48, display: "block" }}>
                <span className="dg ink ghost" style={{ backgroundPosition: "-240px 0" }} />
                <span className="dg ink" style={{ ...box(0, 0), backgroundPosition: `${digit(value)}px 0` }} />
              </span>
            ))}
            <span className="blink" aria-hidden="true" style={{ position: "relative", width: 12, height: 48, display: "block" }}>
              <span style={{ ...box(3, 15, 6, 6), display: "block", background: "var(--ink)" }} />
              <span style={{ ...box(3, 30, 6, 6), display: "block", background: "var(--ink)" }} />
            </span>
            {[Math.floor(minutes / 10), minutes % 10].map((value, i) => (
              <span key={`m${i}`} aria-hidden="true" style={{ position: "relative", width: 30, height: 48, display: "block" }}>
                <span className="dg ink ghost" style={{ backgroundPosition: "-240px 0" }} />
                <span className="dg ink" style={{ ...box(0, 0), backgroundPosition: `${digit(value)}px 0` }} />
              </span>
            ))}
            <span className="lt" aria-hidden="true" style={{ alignSelf: "flex-end", fontSize: 18, lineHeight: "16px", marginLeft: 3 }}>
              {ampm}
            </span>
          </button>

          {/* ---- status icons */}
          <div style={{ position: "absolute", right: 22, top: 20, display: "flex", alignItems: "center", gap: 6 }}>
            <div className={linked ? "ic ink" : "ic ink blink"} role="img" aria-label={linked ? "Connected to the server" : "The server is not answering"} style={{ backgroundPosition: "0 0" }} />
            <button aria-label="Model status" onClick={tapChip} style={{ position: "relative", width: 44, height: 44, margin: -4, padding: 4, border: 0, background: "transparent", cursor: "pointer" }}>
              <span className={oc ? "ic ink hot blink" : chip > 0 ? "ic ink blink" : "ic ink"} aria-hidden="true" style={{ backgroundPosition: "-36px 0" }} />
              {[7, 19, 31].map((left, i) => (
                <span key={left} aria-hidden="true" style={{ ...box(left, 44, 6, 6), display: "block", background: lit > i ? pipOn : "var(--ghost)" }} />
              ))}
            </button>
            <div className={needs ? "ic ink blink" : "ic ink ghost"} role="img" aria-label={needs ? "Alert: approval needed" : "No alerts"} style={{ backgroundPosition: "-72px 0" }} />
            <div
              role="img"
              aria-label={oc ? `Budget ${view.budgetPercent} percent used, burning at ${burn} times the usual rate` : `Budget ${view.budgetPercent} percent used`}
              style={{ position: "relative", width: 54, height: 24, boxSizing: "border-box", border: "3px solid var(--ink)", padding: 3, display: "flex", gap: 3 }}
            >
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} style={{ flex: "1 1 0", background: i < budgetLit ? (oc ? "#ffd166" : "var(--ink)") : oc && i < budgetLit + hot.length ? "#ff5a3c" : "var(--ghost)" }} />
              ))}
              <div style={{ position: "absolute", right: -9, top: 3, width: 3, height: 12, background: "var(--ink)" }} />
              <div className="lt" aria-hidden="true" style={{ ...box(-3, 23, 54), textAlign: "center", fontSize: 16, lineHeight: "16px", whiteSpace: "nowrap", color: oc ? (hot.length > 0 ? "#ff5a3c" : "#ffd166") : "var(--mid)" }}>
                {oc ? `x${burn}` : `${view.budgetPercent}%`}
              </div>
            </div>
          </div>

          {/* ---- the large line, and the line under it */}
          <div
            className={top.alarm ? `alarm panel${top.steady ? " steady" : ""}` : oc && going ? "lt glitch panel" : "lt panel"}
            role="status"
            style={{ ...box(15, 74, 360, 78), boxSizing: "border-box", border: `3px solid ${top.alarm ? "var(--al)" : "var(--ink)"}`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 60, lineHeight: "60px", whiteSpace: "nowrap" }}
          >
            {!top.alarm && oc && going ? "OVERCLOCK" : top.text}
          </div>
          <div className="lt" role={notice === undefined ? undefined : "alert"} style={{ ...box(15, 157, 360), textAlign: "center", fontSize: 20, lineHeight: "22px", whiteSpace: "nowrap", overflow: "hidden", color: notice === undefined ? "var(--mid)" : "var(--al)" }}>
            {notice ?? (oc ? `ROOT // ${total} T/S // BURN x${burn}` : `${view.count.work} WORKING / ${view.count.wait + view.count.paused + view.count.gate} WAITING / ${view.count.done} DONE`)}
          </div>

          {/* ---- the team room */}
          <div className="room panel" role="group" aria-label="Team room" style={{ ...box(15, 186, 360, 288), boxSizing: "border-box", border: "3px solid var(--ink)" }}>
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
            ) : (
              <div className="lt" title={view.title} style={{ ...box(87, 144, 180, 30), boxSizing: "border-box", border: "3px solid var(--ink)", background: "var(--bg)", padding: "0 6px", textAlign: "center", fontSize: 18, lineHeight: "24px", whiteSpace: "nowrap", overflow: "hidden" }}>
                {title.length > 22 ? `${title.slice(0, 20)}..` : title}
              </div>
            )}

            {wires.map((wire, i) => (
              <div key={i} className={wire.cls} aria-hidden="true" style={{ left: wire.left, top: wire.top, width: wire.w, height: wire.h }} />
            ))}

            {view.seats.map((seat, i) => {
              const state = STATE[seat.state];
              const on = seat.id === selId && seat.present;
              const isHot = seat.boosted !== undefined && seat.state === "work";
              const mark = !seat.present ? "" : isHot ? "UP" : state.mark;
              const robot = !seat.present ? `${oc ? "mbc" : "mb ink"} s-off` : `${oc ? "mbc" : "mb ink"} ${state.cls}${isHot ? " fast" : ""}`;
              return (
                <button
                  key={seat.id}
                  aria-label={seat.present ? `${seat.name}, ${state.word}${seat.boosted !== undefined ? ", boosted" : ""}. Show details` : `${seat.name}, not part of this run`}
                  aria-pressed={seat.present ? on : undefined}
                  aria-disabled={seat.present ? undefined : true}
                  onClick={() => (seat.present ? pick(seat.id) : touch())}
                  style={{ ...box(seatLeft(seat.col), seat.top ? 39 : oc ? 180 : 177, SEAT_W, 99), padding: 0, margin: 0, border: 0, background: "transparent", cursor: seat.present ? "pointer" : "default", color: "var(--ink)" }}
                >
                  <span aria-hidden="true" style={{ ...box(2, 0, 66, 72), display: "block", background: "var(--bg)" }} />
                  <span className={robot} aria-hidden="true" style={{ ...box(5, 0), backgroundPositionY: -seat.row * 72, opacity: seat.present ? state.op : 0.13, animationDelay: DELAYS[i] }} />
                  {mark !== "" && (
                    <span className={isHot ? "lt mkb" : state.markCls} aria-hidden="true" style={{ ...box(seat.col === 4 ? 46 : 52, 0), minWidth: 18, height: 24, padding: "0 1px", display: "block", textAlign: "center", fontSize: 24, lineHeight: "24px", background: seat.state === "gate" ? undefined : "var(--bg)" }}>
                      {mark}
                    </span>
                  )}
                  <span className="lt" style={{ ...box(2, 75, 66, 21), display: "block", textAlign: "center", fontSize: 20, lineHeight: "21px", boxSizing: "border-box", background: "var(--bg)", borderBottom: `3px solid ${on ? "var(--ink)" : "transparent"}`, opacity: seat.present ? 1 : 0.3 }}>
                    {seat.tag}
                  </span>
                </button>
              );
            })}
          </div>

          {/* ---- the selected agent: its card, or in Overclock its log and a line to write to it */}
          {oc ? (
            <div className="panel" style={{ ...box(15, 486, 360, 252), boxSizing: "border-box", border: "3px solid var(--ink)", background: "#000000" }}>
              <div style={{ ...box(0, 0, 354, 27), boxSizing: "border-box", padding: "0 9px", background: "var(--ink)", color: "#000000", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 9, fontSize: 20, lineHeight: "27px", whiteSpace: "nowrap" }}>
                <div>WIRETAP://{sel.id.toUpperCase()}</div>
                <div>
                  {rateOf(sel)} T/S CTX {k(sel.context)}
                </div>
              </div>
              <div key={`${sel.id}-${tick}`} role="log" aria-label={`Live log for ${sel.name}`} style={{ ...box(9, 33, 336, 132), overflow: "hidden", fontSize: 20, lineHeight: "22px" }}>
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
                  ref={input}
                  className="cmd"
                  type="text"
                  maxLength={140}
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  disabled={!canCommand && !atGate}
                  onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
                    if (event.key === "Enter") sendMessage();
                  }}
                  placeholder={atGate ? "why it goes back..." : `tell ${sel.id}...`}
                  aria-label={atGate ? "Why the plan goes back" : `Message to ${sel.name}`}
                  style={{ flex: "1 1 0", minWidth: 0, height: 45, boxSizing: "border-box", padding: "0 6px", fontFamily: "inherit", fontSize: 22, color: "#39d9ff", background: "transparent", border: 0, borderBottom: "3px solid var(--mid)", borderRadius: 0 }}
                />
                <button className="key" onClick={sendMessage} aria-disabled={canCommand ? undefined : true} style={{ width: 78, height: 45, padding: 0, fontSize: 24, background: "transparent", color: canCommand ? "var(--ink)" : "var(--mid)", border: `3px solid ${canCommand ? "var(--ink)" : "var(--ghost)"}`, cursor: "pointer" }}>
                  SEND
                </button>
              </div>
            </div>
          ) : (
            <div style={{ ...box(15, 486, 360, 252), boxSizing: "border-box", border: "3px solid var(--ink)" }}>
              <div className={`mb2 ink${sel.present ? "" : " ghost"}`} role="img" aria-label={`Portrait of ${sel.name}`} style={{ ...box(9, 9), backgroundPosition: `0 ${-sel.row * 144}px` }} />
              <div aria-hidden="true" style={{ ...box(9, 105, 120, 3), background: "var(--ink)" }} />
              <div className="lt" style={{ ...box(141, 9, 204), fontSize: 30, lineHeight: "27px", whiteSpace: "nowrap" }}>
                {view.status === "idle" ? "NO RUN" : sel.name}
              </div>
              {view.status !== "idle" && (
                <>
                  <div style={{ ...box(141, 42), display: "flex" }}>
                    <div className={sel.state === "gate" ? "alarm" : "lt"} style={{ fontSize: 22, lineHeight: "24px", padding: "0 6px", border: "3px solid var(--ink)", whiteSpace: "nowrap" }}>
                      {sel.present ? selState.label : "NOT IN THIS RUN"}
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
              <div key={`${sel.id}-${tick}`} className="lt" style={{ ...box(12, 120, 333), fontSize: 22, lineHeight: "23px" }}>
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
          )}

          {/* ---- the keys */}
          {oc ? (
            <div role="group" aria-label="Operator commands" style={{ ...box(15, 750, 360), display: "flex", gap: 9 }}>
              {keys.map((key) => (
                <button key={key.t} className="key" aria-pressed={key.on} aria-disabled={key.dis === true ? true : undefined} onClick={key.pick} style={{ flex: "1 1 0", minWidth: 0, height: 72, padding: 0, fontSize: 26, background: key.look.bg, color: key.look.fg, border: `3px solid ${key.look.edge}`, cursor: "pointer" }}>
                  {key.t}
                </button>
              ))}
            </div>
          ) : atGate ? (
            <div style={{ ...box(15, 750, 360), display: "flex", gap: 12 }}>
              <button className="key" onClick={approve} style={{ ...softKey, background: "var(--ink)", color: "var(--bg)" }}>
                APPROVE
              </button>
              <button className="key" onClick={sendBack} aria-label={armed === "back" ? "Tap again to send the plan back. That ends the run." : "Send back"} style={armed === "back" ? { ...softKey, background: "var(--ink)", color: "var(--bg)" } : hollow}>
                {armed === "back" ? "ENDS RUN?" : "SEND BACK"}
              </button>
            </div>
          ) : (
            <div style={{ ...box(15, 750, 360), display: "flex", gap: 12 }}>
              <button className="key" onClick={() => step(-1)} style={hollow}>
                &lt; PREV
              </button>
              <button className="key" onClick={() => step(1)} style={hollow}>
                NEXT &gt;
              </button>
            </div>
          )}

          <div className="grid" aria-hidden="true" />

          {oc && booting && (
            <div className="boot" aria-hidden="true" style={{ ...box(0, 0, W, H), boxSizing: "border-box", padding: "0 30px", background: "#000000", pointerEvents: "none", display: "flex", flexDirection: "column", justifyContent: "center", gap: 9, fontSize: 30, lineHeight: "30px", color: "#39ff9c", textShadow: "0 0 6px rgba(57,255,156,0.6)" }}>
              <div className="bl1" style={{ whiteSpace: "nowrap" }}>&gt; THERMAL LIMITS OFF</div>
              <div className="bl2" style={{ whiteSpace: "nowrap" }}>&gt; LIGHTS OUT</div>
              <div className="bl3" style={{ whiteSpace: "nowrap" }}>&gt; ROOT@ENSEMBLE GRANTED</div>
              <div className="bl4" style={{ whiteSpace: "nowrap", fontSize: 20, lineHeight: "24px", color: "#1fae6b", textShadow: "none" }}>
                TAP THE HOT CHIP TO COOL DOWN
              </div>
            </div>
          )}
          {!oc && cooling && (
            <div className="cool" aria-hidden="true" style={{ ...box(0, 0, W, H), background: "var(--bg)", pointerEvents: "none", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 30, lineHeight: "30px" }}>
              COOLING DOWN
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
