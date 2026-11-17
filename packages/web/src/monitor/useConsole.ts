/**
 * What a person can do at the team's display, wherever it is drawn: choose
 * an agent, answer the plan, and, in Overclock, reach into the run.
 *
 * The phone monitor and the app's own screens show the same room and the
 * same keys. This is the part they share that is not drawing.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { ApiError, continueRun, decide, operate, startAgain, type OperatorAction } from "../data.js";
import { setDay, setOverclock, useDisplay } from "../lcd/display.js";
import type { Meter } from "./meter.js";
import { firstSeat, type MonitorView, type Seat } from "./model.js";

/** How long a second tap has to confirm a key that cannot be taken back, and how close together the chip's taps must be. */
const CONFIRM_MS = 3000;
const CHIP_MS = 2000;
export const BOOT_MS = 3200;
const NOTE_FROM_MONITOR = "Sent back from the monitor.";

export interface ConsoleInput {
  run: { id: string } | undefined;
  view: MonitorView;
  /** The run is going and this screen is at its newest moment, so what is pressed here reaches it. */
  going: boolean;
  meter: Meter;
  /** Where sending the plan back leads on a screen that can ask why. Without it, a second tap sends it back with a stock reason. */
  onSendBack?: (() => void) | undefined;
  /**
   * What can be done about the run when it stopped short, on a screen that is the only place to do it. A screen
   * beside the run's own page leaves this out: the page says it, with the reason and room for a note.
   */
  stopped?: { canContinue: boolean; canRestart: boolean; onDone?: (() => void) | undefined } | undefined;
}

export interface Console {
  run: { id: string } | undefined;
  view: MonitorView;
  going: boolean;
  meter: Meter;
  day: boolean;
  oc: boolean;
  booting: boolean;
  cooling: boolean;
  /** How many of the chip's three taps have been counted. */
  chip: number;
  /** The seats that have someone in them this run. */
  present: Seat[];
  sel: Seat;
  selId: string;
  /** Goes up whenever what the card shows should type itself out again. */
  tick: number;
  /** The key that has been tapped once and is waiting for its second tap. */
  armed: string | undefined;
  /** A line from the server, such as why a command was refused. */
  notice: string | undefined;
  /** Someone is waiting on a person. */
  needs: boolean;
  /** The chosen agent is the one whose plan is waiting. */
  atGate: boolean;
  /** The tool the chosen agent is waiting to use, when it is waiting for a yes or a no about one. */
  ask: { tool: string; server: string } | undefined;
  /** The chosen agent can be paused, boosted or written to. */
  canCommand: boolean;
  /** The run stopped short, and this is what this screen can do about it. Undefined when that is nothing. */
  stop: { canContinue: boolean; canRestart: boolean } | undefined;
  input: RefObject<HTMLInputElement | null>;
  /** Whatever else was pressed, the chip's count starts again and a half-given command is dropped. */
  touch: (keep?: string) => void;
  pick: (id: string) => void;
  step: (by: number) => void;
  approve: () => void;
  sendBack: () => void;
  /** Pick the run up where it stopped. The second tap does it. */
  goOn: () => void;
  /** Start the run over as a new run. The second tap does it. */
  again: () => void;
  force: () => void;
  togglePause: () => void;
  toggleBoost: () => void;
  nudge: () => void;
  sendMessage: () => void;
  tapChip: () => void;
  tapClock: () => void;
}

export function useConsole({ run, view, going, meter, onSendBack, stopped }: ConsoleInput): Console {
  const { day, oc } = useDisplay();
  const input = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<string>();
  const [tick, setTick] = useState(0);
  const [chip, setChip] = useState(0);
  const chipAt = useRef(0);
  const [booting, setBooting] = useState(false);
  const [cooling, setCooling] = useState(false);
  const [armed, setArmed] = useState<string>();
  const [notice, setNotice] = useState<string>();
  /** A run is being picked up or started over, and the server has not answered yet. */
  const sending = useRef(false);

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

  // When someone starts to need a person, the screen turns to them, so the keys that answer are already there.
  const gate = view.gate ?? view.asks[0]?.seat;
  useEffect(() => {
    if (gate !== undefined) setPicked(gate);
  }, [gate]);

  const present = view.seats.filter((seat) => seat.present);
  const selId = picked !== undefined && present.some((seat) => seat.id === picked) ? picked : firstSeat(view);
  const sel = view.seats.find((seat) => seat.id === selId) ?? (view.seats[0] as Seat);
  const needs = view.gate !== undefined || view.asks.length > 0;
  const atGate = view.gate !== undefined && sel.id === view.gate;
  const ask = atGate ? undefined : view.asks.find((waiting) => waiting.seat === sel.id);
  const canCommand = going && sel.present && sel.state !== "done";
  const stop = stopped !== undefined && !going && (stopped.canContinue || stopped.canRestart) ? { canContinue: stopped.canContinue, canRestart: stopped.canRestart } : undefined;

  // The line under the headline holds about forty characters, so a longer answer is cut to its first sentence.
  const say = useCallback((text: string) => setNotice((/^.*?\.(?=\s|$)/.exec(text)?.[0] ?? text).toUpperCase().slice(0, 44)), []);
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
    if (run !== undefined && going) send(decide(run.id, true));
  };
  const bounce = (): void => {
    touch("back");
    if (run === undefined || !going || !confirmed("back")) return;
    const typed = (input.current?.value ?? "").replace(/\s+/g, " ").trim();
    if (input.current !== null) input.current.value = "";
    send(decide(run.id, false, typed === "" ? NOTE_FROM_MONITOR : typed));
  };
  const sendBack = (): void => {
    // In Overclock the reason is typed on the line above the keys. Otherwise a screen that can ask for one does.
    if (oc || onSendBack === undefined) return bounce();
    touch();
    onSendBack();
  };
  /** Ask the server for something that takes a moment and must not be asked for twice. */
  const once = (work: () => Promise<unknown>): void => {
    if (sending.current) return;
    sending.current = true;
    void work()
      .then(
        () => stopped?.onDone?.(),
        (error: unknown) => say(error instanceof ApiError ? error.message : "That did not reach the server"),
      )
      .finally(() => {
        sending.current = false;
      });
  };
  // Going on spends more of the day's allowance and starting over makes a new run, so each is tapped twice. The
  // line under the headline says what the second tap will do.
  const goOn = (): void => {
    touch("go");
    const id = run?.id;
    if (id === undefined || stop?.canContinue !== true) return;
    if (!confirmed("go")) return setNotice("KEEPS WHAT IS DONE. TAP AGAIN TO GO ON.");
    setNotice("PICKING THE RUN UP");
    once(() => continueRun(id));
  };
  const again = (): void => {
    touch("again");
    const id = run?.id;
    if (id === undefined || stop?.canRestart !== true) return;
    if (!confirmed("again")) return setNotice("A NEW RUN, SAME REQUEST. TAP AGAIN.");
    setNotice("STARTING A NEW RUN");
    once(() => startAgain(id));
  };
  const force = (): void => {
    touch("force");
    if (run !== undefined && going && confirmed("force")) send(decide(run.id, true));
  };
  const togglePause = (): void => {
    touch();
    if (canCommand) command(sel, sel.state === "paused" ? "resume" : "pause");
  };
  const toggleBoost = (): void => {
    touch("boost");
    if (!canCommand) return;
    if (sel.boosted !== undefined) command(sel, "unboost");
    else if (confirmed("boost")) command(sel, "boost");
  };
  const nudge = (): void => {
    touch();
    if (going && sel.present) command(sel, "nudge");
  };
  const sendMessage = (): void => {
    touch();
    const text = (input.current?.value ?? "").replace(/\s+/g, " ").trim();
    if (text === "" || !canCommand) return;
    if (input.current !== null) input.current.value = "";
    command(sel, "message", text);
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
      setOverclock(false);
      setCooling(true);
      setChip(0);
      setTick((n) => n + 1);
      return;
    }
    const at = Date.now();
    const count = at - chipAt.current <= CHIP_MS ? chip + 1 : 1;
    chipAt.current = at;
    if (count >= 3) {
      setOverclock(true);
      setBooting(true);
      setChip(0);
      setTick((n) => n + 1);
    } else setChip(count);
  };
  const tapClock = (): void => {
    touch();
    if (!oc) setDay(!day);
  };

  return {
    run, view, going, meter, day, oc, booting, cooling, chip, present, sel, selId, tick, armed, notice, needs, atGate, ask, canCommand, stop, input,
    touch, pick, step, approve, sendBack, goOn, again, force, togglePause, toggleBoost, nudge, sendMessage, tapChip, tapClock,
  };
}
