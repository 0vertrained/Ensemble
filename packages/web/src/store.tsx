/**
 * What every screen of the app needs from the server, asked for in one
 * place: the runs, the server's own state, and the events of the run the
 * team's display shows.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { RunEvent } from "@ensemble/core";
import { ApiError, getState, isStatic, listRuns, openStream, type RunSummary, type ServerState } from "./data.js";
import { pickRun } from "./monitor/layout.js";
import { Meter } from "./monitor/meter.js";
import { seatOf } from "./monitor/model.js";

export interface AppData {
  /** Every run the server knows. Null until it has answered once. */
  runs: RunSummary[] | null;
  /** Why the runs could not be read, the last time they could not. */
  runsError: string;
  /** Whether the server answered the last time it was asked. */
  linked: boolean;
  state: ServerState | null;
  /** Take a newer state the server has just handed back, after a change in Settings. */
  setState: (state: ServerState) => void;
  /** The run the team's display shows when a screen has none of its own, and its events so far. */
  shown: RunSummary | undefined;
  events: RunEvent[];
  meter: Meter;
  /** Ask for the runs now, after something this page did changed one, and not at the next look. */
  refresh: () => void;
}

const Context = createContext<AppData | null>(null);

export function useApp(): AppData {
  const data = useContext(Context);
  if (data === null) throw new Error("useApp is used outside the app");
  return data;
}

/**
 * The events of one run as they arrive. A stream that drops finds its own way back, and so does one that had
 * ended when the run is picked up again: `live` is whether the server says the run is going.
 */
function useFeed(id: string | undefined, live: boolean, meter: Meter): RunEvent[] {
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [again, setAgain] = useState(0);
  const held = useRef<string | undefined>(undefined);
  useEffect(() => {
    // Another run starts from nothing. The same run, listened to again, keeps what it has and takes what is new.
    if (held.current !== id) setEvents([]);
    held.current = id;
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
  }, [id, live, again, meter]);
  return events;
}

/**
 * `ownRun` is true while the screen in front is one run's own page. That page follows its run itself, so the
 * display's feed rests until the screen changes.
 */
export function AppProvider({ ownRun, children }: { ownRun: boolean; children: ReactNode }): ReactNode {
  const [runs, setRuns] = useState<RunSummary[] | null>(null);
  const [runsError, setRunsError] = useState("");
  const [linked, setLinked] = useState(true);
  const [state, setState] = useState<ServerState | null>(null);
  const meter = useRef(new Meter()).current;
  const looker = useRef<() => void>(() => {});

  useEffect(() => {
    let gone = false;
    const look = (): void =>
      void listRuns().then(
        (found) => {
          if (gone) return;
          // Most looks find nothing new. Keeping the list that is already held saves every screen a redraw.
          setRuns((held) => (held !== null && JSON.stringify(held) === JSON.stringify(found) ? held : found));
          setRunsError("");
          setLinked(true);
        },
        (problem: unknown) => {
          if (gone) return;
          setRunsError(problem instanceof ApiError ? problem.message : "The runs could not be loaded.");
          setLinked(false);
        },
      );
    const ask = (): void => void getState().then((found) => !gone && setState(found), () => {});
    looker.current = look;
    look();
    ask();
    // Runs change while the app is open, and so does what today has used; look again now and then.
    const often = isStatic ? 0 : window.setInterval(look, 4000);
    const seldom = isStatic ? 0 : window.setInterval(ask, 30_000);
    return () => {
      gone = true;
      window.clearInterval(often);
      window.clearInterval(seldom);
    };
  }, []);

  const shown = useMemo(() => (runs === null ? undefined : pickRun(runs)), [runs]);
  const events = useFeed(ownRun ? undefined : shown?.id, shown?.live === true, meter);
  const take = useCallback((next: ServerState) => setState(next), []);
  const refresh = useCallback(() => looker.current(), []);
  const data = useMemo<AppData>(() => ({ runs, runsError, linked, state, setState: take, shown, events, meter, refresh }), [runs, runsError, linked, state, take, shown, events, meter, refresh]);
  return <Context.Provider value={data}>{children}</Context.Provider>;
}
