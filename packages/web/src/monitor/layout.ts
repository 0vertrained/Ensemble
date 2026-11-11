/**
 * Where things go in the monitor's team room, and the small pieces of
 * arithmetic the screen needs. Nothing here touches the page.
 */
import type { RunSummary } from "../data.js";
import type { Seat } from "./model.js";

/** Left edge of a seat in the room, and how wide a seat is. */
export const SEAT_W = 70;
export const seatLeft = (col: number): number => 2 + col * SEAT_W;

/** Break a sentence into lines of at most `n` characters, at spaces. */
export function wrap(text: string, n: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line.length > 0 && line.length + 1 + word.length > n) {
      lines.push(line);
      line = word;
    } else line = line.length > 0 ? `${line} ${word}` : word;
  }
  if (line.length > 0) lines.push(line);
  return lines;
}

/** The run the screen should be showing: one that is waiting on a person, else the newest one that is going, else the newest there is. */
export function pickRun(runs: readonly RunSummary[]): RunSummary | undefined {
  const newest = [...runs].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  return newest.find((run) => run.live && run.status === "awaiting_approval") ?? newest.find((run) => run.live && run.status === "running") ?? newest[0];
}

export interface Wire {
  left: number;
  top: number;
  w: number;
  h: number;
  cls: string;
}

/** The wires from the seats to the model core. A stretch shared by two seats carries whichever is busier. */
export function wiresOf(seats: readonly Seat[]): Wire[] {
  const level = (seat: Seat | undefined): number => (seat === undefined || !seat.present ? -1 : !seat.calling ? 0 : seat.boosted !== undefined ? 2 : 1);
  const wires: Wire[] = [];
  const seg = (left: number, top: number, w: number, h: number, lvl: number, flow: string): void => {
    if (lvl < 0) return;
    wires.push({ left, top, w, h, cls: `w ${w > 3 ? "wh" : "wv"} ${lvl === 2 ? "wa" : lvl === 1 ? "wg" : "wd"}${lvl > 0 ? ` ${flow}` : ""}` });
  };
  for (const top of [true, false]) {
    const row = seats.filter((seat) => seat.top === top);
    const at = (col: number): number => level(row.find((seat) => seat.col === col));
    const cx = (col: number): number => seatLeft(col) + 34;
    const stub = top ? 135 : 177;
    const bus = top ? 138 : 174;
    const entry = top ? 141 : 171;
    const toCore = top ? "fd" : "fu";
    // The middle seat is right over the core, or right under it.
    seg(cx(2), top ? 135 : 171, 3, 9, at(2), toCore);
    // The two seats on the left share a wire that runs right to the core.
    seg(cx(0), stub, 3, 3, at(0), toCore);
    seg(cx(1), stub, 3, 3, at(1), toCore);
    seg(cx(0), bus, cx(1) - cx(0), 3, at(0), "fr");
    seg(cx(1), bus, 147 - cx(1), 3, Math.max(at(0), at(1)), "fr");
    seg(144, entry, 3, 3, Math.max(at(0), at(1)), toCore);
    // And the two on the right share one that runs left.
    seg(cx(3), stub, 3, 3, at(3), toCore);
    seg(cx(4), stub, 3, 3, at(4), toCore);
    seg(cx(3) + 3, bus, cx(4) - cx(3), 3, at(4), "fl");
    seg(210, bus, cx(3) + 3 - 210, 3, Math.max(at(3), at(4)), "fl");
    seg(210, entry, 3, 3, Math.max(at(3), at(4)), toCore);
  }
  return wires;
}
