/**
 * How fast each agent's model is writing right now.
 *
 * The server passes on every piece of a reply as it arrives, and how much
 * reasoning came with it. This keeps the last few seconds of that and turns
 * it into tokens a second, taking four characters to a token as the rest of
 * the app does when a model gives no count.
 */
const WINDOW_MS = 4000;
const CHARS_PER_TOKEN = 4;

export class Meter {
  private readonly marks = new Map<string, { at: number; chars: number }[]>();

  add(seat: string, chars: number, now = Date.now()): void {
    if (chars <= 0) return;
    const marks = this.marks.get(seat) ?? [];
    marks.push({ at: now, chars });
    while (marks.length > 0 && now - (marks[0]?.at ?? now) > WINDOW_MS) marks.shift();
    this.marks.set(seat, marks);
  }

  /** Tokens a second over the last few seconds. 0 for an agent nothing has arrived for lately. */
  rate(seat: string, now = Date.now()): number {
    const recent = (this.marks.get(seat) ?? []).filter((mark) => now - mark.at <= WINDOW_MS);
    const chars = recent.reduce((sum, mark) => sum + mark.chars, 0);
    return Math.round(chars / CHARS_PER_TOKEN / (WINDOW_MS / 1000));
  }

  clear(): void {
    this.marks.clear();
  }
}
