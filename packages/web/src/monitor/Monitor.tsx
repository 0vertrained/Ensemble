/**
 * The phone monitor: the team as a segment display, for a phone left on a stand.
 *
 * Standard mode shows who is working and raises an alarm when the plan waits for
 * an answer. Three taps on the chip open Overclock, the same screen with the
 * lights out, each agent's log, and the commands that reach into a run.
 *
 * The layout is the design's reference page, position for position, with the
 * room widened from six seats to the ten a team has.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useApp } from "../store.js";
import { buildMonitor, type MonitorView } from "./model.js";
import { stopChoices } from "../model/stopped.js";
import { AgentCard, AskKeys, BootScreen, ClockFace, CoolScreen, GateKeys, Headline, NavKeys, OperatorKeys, Room, StatusIcons, StopKeys, SummaryLine, Wiretap, box } from "./parts.js";
import { useConsole } from "./useConsole.js";
import "../lcd/lcd.css";
import "./monitor.css";

const W = 390;
const H = 844;
/** A display left on all day is moved a little every few minutes. */
const SHIFT_MS = 4 * 60_000;
const SHIFTS: readonly [number, number][] = [[0, 0], [2, 1], [1, 3], [-1, 2], [-2, 0], [-1, -2], [1, -1]];

/** The canvas fitted to the screen: whole on a phone, and as large as fits anywhere bigger. */
function useFit(page: { current: HTMLDivElement | null }): { scale: number; top: number; left?: number } {
  const [fit, setFit] = useState<{ scale: number; top: number; left?: number }>({ scale: 1, top: 0 });
  useEffect(() => {
    const measure = (): void => {
      const style = page.current === null ? undefined : window.getComputedStyle(page.current);
      const top = style === undefined ? 0 : Number.parseFloat(style.paddingTop) || 0;
      const bottom = style === undefined ? 0 : Number.parseFloat(style.paddingBottom) || 0;
      // Either side can hold a status bar or a sensor housing on its own, so each side's inset is read.
      const left = style === undefined ? 0 : Number.parseFloat(style.paddingLeft) || 0;
      const right = style === undefined ? 0 : Number.parseFloat(style.paddingRight) || 0;
      const across = window.innerWidth - left - right;
      // The design keeps 22 px clear under its keys, which may sit behind the home bar.
      const room = window.innerHeight - top - Math.max(0, bottom - 22);
      const s = Math.min(across / W, room / H);
      // A phone a little larger than the design shows it at its own size, so every art pixel stays square.
      // The canvas is centred in the space between the insets, not on the whole screen.
      setFit({ scale: s >= 1 && s < 1.25 ? 1 : s, top, left: left + across / 2 });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [page]);
  return fit;
}

export function Monitor(): ReactNode {
  const page = useRef<HTMLDivElement>(null);
  const { shown: run, events, meter, linked, refresh } = useApp();
  const fit = useFit(page);
  const [shift, setShift] = useState(0);

  useEffect(() => {
    document.title = "Monitor · Ensemble";
    const move = window.setInterval(() => setShift((n) => (n + 1) % SHIFTS.length), SHIFT_MS);
    return () => window.clearInterval(move);
  }, []);

  const view: MonitorView = useMemo(() => buildMonitor(events, { interrupted: run?.status === "interrupted" }), [events, run?.status]);
  const going = run !== undefined && run.live && (view.status === "running" || view.status === "awaiting_approval");
  // This screen has no page beside it, so a run that stopped short is picked up or started over from its keys.
  const choices = useMemo(() => stopChoices(run), [run]);
  const c = useConsole({ run, view, going, meter, stopped: choices === undefined ? undefined : { canContinue: choices.canContinue, canRestart: choices.canRestart, onDone: refresh } });
  const theme = c.oc ? "th-den" : c.day ? "th-day" : "th-night";
  const [dx, dy] = SHIFTS[shift] ?? [0, 0];

  return (
    <div ref={page} className={`mon-page lcd ${theme}`}>
      <div className="mon-fit" style={{ top: fit.top, left: fit.left, transform: `translateX(-50%) scale(${fit.scale})` }}>
        <main className="mon" aria-label="Team monitor" style={{ transform: `translate(${dx}px, ${dy}px)` }}>
          <div style={box(16, 14)}>
            <ClockFace c={c} />
          </div>
          <div style={{ position: "absolute", right: 22, top: 20 }}>
            <StatusIcons c={c} linked={linked} percent={view.budgetPercent} percentOf="Budget" />
          </div>
          <div style={box(15, 74)}>
            <Headline c={c} />
          </div>
          <div style={box(15, 157)}>
            <SummaryLine c={c} />
          </div>
          <div style={box(15, 186)}>
            {/* The work in the middle of the room is the way from this screen into the rest of the app. */}
            <Room c={c} workHref={run === undefined ? "#runs" : `#run-${run.id}`} />
          </div>
          <div style={box(15, 486)}>{c.oc ? <Wiretap c={c} /> : <AgentCard c={c} />}</div>
          <div style={box(15, 750)}>
            {/* A tool that waits is answered on the run's own page, where what it would send can be read. That holds in Overclock too. */}
            {c.ask !== undefined && going && run !== undefined ? (
              <AskKeys c={c} href={`#run-${run.id}`} />
            ) : c.oc ? (
              <OperatorKeys c={c} />
            ) : c.atGate && going ? (
              <GateKeys c={c} />
            ) : c.stop !== undefined ? (
              <StopKeys c={c} />
            ) : (
              <NavKeys c={c} />
            )}
          </div>

          <div className="grid" aria-hidden="true" />
          {c.oc && c.booting && <BootScreen style={box(0, 0, W, H)} />}
          {!c.oc && c.cooling && <CoolScreen style={box(0, 0, W, H)} />}
        </main>
      </div>
    </div>
  );
}
