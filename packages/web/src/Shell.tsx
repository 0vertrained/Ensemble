/**
 * The frame every screen of the app sits in: the status row across the top,
 * the team's display down the left, and the screen itself beside it.
 *
 * On a wide screen the three are side by side. On a narrow one they stack,
 * and the screens that are forms leave the team's display out.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { RunEvent } from "@ensemble/core";
import { isStatic, type ServerState } from "./data.js";
import { useDisplay } from "./lcd/display.js";
import { jumpTo } from "./lcd/ui.js";
import { Meter } from "./monitor/meter.js";
import { buildMonitor } from "./monitor/model.js";
import { AgentCard, AskKeys, BootScreen, ClockFace, CoolScreen, GateKeys, Headline, NavKeys, OperatorKeys, Room, StatusIcons, SummaryLine, Wiretap } from "./monitor/parts.js";
import { useConsole } from "./monitor/useConsole.js";
import { useApp } from "./store.js";
import "./lcd/lcd.css";

/** The run the team's display is showing, and how far this screen may reach into it. */
export interface DeviceSource {
  run: { id: string } | undefined;
  events: readonly RunEvent[];
  /** The run is going and this screen is at its newest moment. */
  live: boolean;
  /** The server stopped under the run. */
  interrupted: boolean;
  meter: Meter;
  /** The screen is showing an earlier moment, so an alarm on it is a record and not a call. */
  past?: boolean;
  /** Where the work in the middle of the room leads. */
  workHref?: string | undefined;
  /** What sending the plan back does on a screen that can ask why. */
  onSendBack?: (() => void) | undefined;
}

interface FrameProps {
  /** What the link for keyboards and screen readers that skips the frame says. */
  skip: string;
  /** The first screen carries the app's name. Every other one carries the way back to it. */
  home?: boolean;
  /** A screen that is one form reads better narrow. */
  form?: boolean;
  /** Nothing on this screen is new, so nothing on it arrives. */
  settled?: boolean;
  source: DeviceSource | null;
  /** The team's display is this screen's own run, not the one the app picked. */
  ownRun: boolean;
  /** How much of the team's display a narrow screen keeps: all of it, the room without the chosen agent's card, or none. */
  deviceOnPhone: "whole" | "brief" | "none";
  linked: boolean;
  /** How much of today's limit is used. Null where no limit is set. */
  today: number | null;
  /** The runs the server last said were waiting on a person. */
  asking: readonly string[];
  /** Whether the four status icons are shown. They say nothing true before the server knows who is there. */
  icons: boolean;
  /**
   * What a person can act on about this screen's subject, such as a run that stopped. It comes first: above the
   * team's display on a narrow screen, where it would otherwise be a screen and a half down, and at the head of
   * the screen's own column on a wide one.
   */
  lead?: ReactNode;
  /** What the link that skips to it says. It comes before the link that skips to the screen itself. */
  leadSkip?: string | undefined;
  children: ReactNode;
}

const NO_EVENTS: readonly RunEvent[] = [];
const NOBODY: readonly string[] = [];
const calm = (): boolean => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// A segment display lights every segment for a moment when it is switched on. This one does so once, when the app opens.
let switchedOn = false;
function usePowerOn(): boolean {
  const [testing, setTesting] = useState(() => !switchedOn && !calm());
  useEffect(() => {
    switchedOn = true;
    if (!testing) return;
    const timer = window.setTimeout(() => setTesting(false), 700);
    return () => window.clearTimeout(timer);
  }, [testing]);
  return testing;
}

/** Where the team's display stands beside the screen instead of above it. The stylesheet draws the same line. */
const WIDE = 1180;

/**
 * The status row and the team's display are drawn for a phone 390 px wide, and the display for a window tall
 * enough to hold it. A narrower screen, or a shorter window, shows them whole and a little smaller.
 */
function useDeviceZoom(height: number): { row: number; device: number } {
  const [fit, setFit] = useState({ row: 1, device: 1 });
  useEffect(() => {
    const measure = (): void => {
      const width = document.documentElement.clientWidth;
      const narrow = Math.min(1, (width - 30) / 360);
      // Beside the screen the display stays in view while the screen scrolls, so all of it has to fit the window.
      const short = width >= WIDE ? Math.min(1, Math.max(0.8, (window.innerHeight - 24) / height)) : 1;
      setFit({ row: narrow, device: Math.min(narrow, short) });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [height]);
  return fit;
}

function Frame({ skip, home = false, form = false, settled = false, source, ownRun, deviceOnPhone, linked, today, asking, icons, lead, leadSkip, children }: FrameProps): ReactNode {
  const { theme } = useDisplay();
  const idle = useMemo(() => new Meter(), []);
  const events = source?.events ?? NO_EVENTS;
  const interrupted = source?.interrupted === true;
  const view = useMemo(() => buildMonitor(events, { interrupted }), [events, interrupted]);
  const going = source !== null && source.live && (view.status === "running" || view.status === "awaiting_approval");
  const c = useConsole({ run: source?.run, view, going, meter: source?.meter ?? idle, onSendBack: source?.onSendBack });
  const test = usePowerOn();
  // The room, the card and what is above them; in Overclock the keys under them too.
  const zoom = useDeviceZoom(c.oc ? 748 : 664);
  const overlay = { position: "fixed", inset: 0, zIndex: 50 } as const;
  // The bell is for any run that waits on a person. For the run on this screen the events say so at once; the
  // server's list of the others is a few seconds behind.
  const shownId = source?.run?.id;
  const planWaits = going && view.gate !== undefined;
  const toolWaits = going && view.asks.length > 0;
  const asksHere = planWaits || toolWaits;
  const bell = asksHere ? shownId : asking.find((id) => id !== shownId);
  const bellIsHere = ownRun && bell !== undefined && bell === shownId;
  // On the run's own page the plan is answered where it is written, and a tool at the top, where it is shown whole.
  const answerAt = planWaits ? "#sec-plan" : "#ahead";
  const leads = lead !== undefined && lead !== null && lead !== false;

  return (
    <div className={`app lcd ${theme}${settled ? " settled" : ""}`}>
      <div className="app-in">
        {leads && leadSkip !== undefined && (
          <a className="skip" href="#ahead">
            {leadSkip}
          </a>
        )}
        <a className="skip" href="#main">
          {skip}
        </a>
        <header className="top" style={zoom.row < 1 ? { zoom: zoom.row } : undefined}>
          <ClockFace c={c} test={test} />
          <div className="top-mid">
            {home ? (
              <>
                <p className="wordmark">Ensemble</p>
                <p className="tagline">A team of agents that plans, writes, reviews and tests a change, and shows its work.</p>
              </>
            ) : (
              <a className="btn sm" href="#runs">
                &lt; Runs
              </a>
            )}
          </div>
          {icons && !isStatic && (
            <StatusIcons
              c={c}
              linked={linked}
              percent={ownRun ? view.budgetPercent : today}
              percentOf={ownRun ? "This run's budget" : today === null ? "No daily limit is set" : "Today's limit"}
              needs={bell !== undefined}
              bellHref={bell === undefined ? undefined : bellIsHere ? answerAt : `#run-${bell}`}
              onBell={bellIsHere ? jumpTo : undefined}
              gaugeHref={ownRun ? undefined : "#settings"}
              test={test}
            />
          )}
        </header>

        <div className={`cols${source === null ? " solo" : ""}${leads ? " has-ahead" : ""}`}>
          {leads && (
            <div className="ahead" id="ahead">
              {lead}
            </div>
          )}
          {source !== null && (
            <aside className={`dev${deviceOnPhone === "none" ? " wide-only" : deviceOnPhone === "brief" ? " brief" : ""}`} aria-label="The team">
              <div className="dev-fit" style={zoom.device < 1 ? { zoom: zoom.device } : undefined}>
                {/* Beside a wide screen the plan is answered where it can be read, and the alarm is the way there. */}
                <Headline c={c} still={source.past === true} href={asksHere ? (ownRun ? answerAt : source.workHref) : undefined} to={planWaits ? "the plan" : "the tool that waits"} onFollow={ownRun ? jumpTo : undefined} />
                <div className="gap5">
                  <SummaryLine c={c} />
                </div>
                <div className="gap7">
                  <Room c={c} workHref={source.workHref} />
                </div>
                <div className="gap12 dev-card">{c.oc ? <Wiretap c={c} /> : <AgentCard c={c} />}</div>
                {c.ask !== undefined && going ? (
                  <div className="gap12 dev-gate">
                    <AskKeys c={c} href={ownRun ? "#ahead" : (source.workHref ?? "#runs")} onFollow={ownRun ? jumpTo : undefined} />
                  </div>
                ) : c.oc ? (
                  <div className="gap12">
                    <OperatorKeys c={c} />
                  </div>
                ) : c.atGate && going ? (
                  <div className="gap12 dev-gate">
                    <GateKeys c={c} />
                  </div>
                ) : (
                  <div className="gap12 dev-nav">
                    <NavKeys c={c} />
                  </div>
                )}
              </div>
            </aside>
          )}
          <main className={`main${form ? " form" : ""}`} id="main">
            {children}
          </main>
        </div>
      </div>

      <div className="glass" aria-hidden="true" />
      {c.oc && c.booting && <BootScreen style={{ ...overlay, paddingLeft: "max(30px, calc(50% - 150px))" }} />}
      {!c.oc && c.cooling && <CoolScreen style={overlay} />}
    </div>
  );
}

/** How much of what today may use is used, by whichever limit is nearer. Null where no limit is set. */
function todayPercent(state: ServerState | null): number | null {
  if (state === null) return null;
  const shares: number[] = [];
  if (state.usage.limit > 0) shares.push(state.usage.tokens / state.usage.limit);
  const spend = state.spend;
  if (spend !== null && spend.legacy === undefined && spend.limitUsd > 0 && spend.todayUsd !== undefined) shares.push(spend.todayUsd / spend.limitUsd);
  return shares.length === 0 ? null : Math.max(0, Math.min(100, Math.round(Math.max(...shares) * 100)));
}

export interface ShellProps {
  skip: string;
  home?: boolean;
  form?: boolean;
  settled?: boolean;
  /** This screen's own run. Without one, the team's display shows the run the app picks. */
  device?: DeviceSource;
  /** How much of the team's display a narrow screen keeps. Forms leave it out there. */
  deviceOnPhone?: "whole" | "brief" | "none";
  /** What comes first on the screen, above the team's display, and what the link that skips to it says. */
  lead?: ReactNode;
  leadSkip?: string | undefined;
  children: ReactNode;
}

/** The frame for someone the server knows: it has runs to show and a team to watch. */
export function Shell({ device, deviceOnPhone = "none", children, ...rest }: ShellProps): ReactNode {
  const app = useApp();
  const picked = useMemo<DeviceSource>(
    () => ({
      run: app.shown,
      events: app.events,
      live: app.shown?.live === true,
      interrupted: app.shown?.status === "interrupted",
      meter: app.meter,
      workHref: app.shown === undefined ? undefined : `#run-${app.shown.id}`,
    }),
    [app.shown, app.events, app.meter],
  );
  const asking = useMemo(() => (app.runs ?? []).filter((run) => run.live && (run.status === "awaiting_approval" || (run.asks ?? 0) > 0)).map((run) => run.id), [app.runs]);
  return (
    <Frame {...rest} source={device ?? picked} ownRun={device !== undefined} deviceOnPhone={deviceOnPhone} linked={app.linked} today={todayPercent(app.state)} asking={asking} icons>
      {children}
    </Frame>
  );
}

/** The frame with nobody in it yet: the screen in front of the app, and the moment before it knows who is there. */
export function Door({ skip, children }: { skip: string; children: ReactNode }): ReactNode {
  return (
    <Frame skip={skip} home source={null} ownRun={false} deviceOnPhone="none" linked today={null} asking={NOBODY} icons={false}>
      {children}
    </Frame>
  );
}
