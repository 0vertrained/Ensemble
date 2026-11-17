/**
 * When work that starts by itself is due.
 *
 * A standing order is a request the owner wrote once and wants started without them: at set times, or when an
 * issue is labelled on a public repository. This file is the part of that which is only arithmetic and reading,
 * so that it can be tested without a clock or a network: the next moment a set of times comes round, in the
 * owner's own time zone, and which of a repository's issues an order takes.
 *
 * Nothing here starts anything. Whoever holds the orders asks these questions and starts runs the way a person's
 * press does, under the same limits.
 */

/** Days of the week and a time of day, on the clock of one time zone. No days means every day. */
export interface Times {
  /** 0 is Sunday, 6 is Saturday. Empty for every day. */
  days: readonly number[];
  /** The time on a 24-hour clock, as HH:MM. */
  at: string;
  /** An IANA time zone, such as America/Denver. */
  zone: string;
}

/** Whether a time zone is one this machine knows. */
export function knownZone(zone: string): boolean {
  if (typeof zone !== "string" || zone === "" || zone.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The hour and minute of an HH:MM time, or undefined when it is not one. */
export function clockTime(at: string): { hour: number; minute: number } | undefined {
  const found = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(typeof at === "string" ? at.trim() : "");
  return found === null ? undefined : { hour: Number(found[1]), minute: Number(found[2]) };
}

interface Reading {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

/** What a clock and a calendar in a time zone show at a moment. */
function reading(at: Date, zone: string): Reading {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(at);
  const part = (type: string): number => Number(parts.find((one) => one.type === type)?.value ?? "0");
  return { year: part("year"), month: part("month"), day: part("day"), hour: part("hour"), minute: part("minute") };
}

const asUtc = (r: Reading): number => Date.UTC(r.year, r.month - 1, r.day, r.hour, r.minute);

/**
 * The moment at which a clock in a time zone shows a given date and time. Found by taking the reading as if it
 * were UTC and moving it by how far the zone's clock is from UTC there; twice, because that distance differs on
 * the two sides of a clock change. A time the clocks skip in spring comes out an hour later.
 */
function momentOf(wanted: Reading, zone: string): Date {
  const target = asUtc(wanted);
  let guess = target;
  for (let pass = 0; pass < 2; pass++) guess += target - asUtc(reading(new Date(guess), zone));
  // A time the clocks skip is shown by no moment at all. The two passes land just before the change; the moment
  // meant is the one as far after it.
  const shown = asUtc(reading(new Date(guess), zone));
  if (shown < target) guess += target - shown;
  return new Date(guess);
}

/** The next moment after `after` at which the times come round. */
export function nextTime(times: Times, after: Date): Date {
  const clock = clockTime(times.at) ?? { hour: 0, minute: 0 };
  const today = reading(after, times.zone);
  for (let ahead = 0; ahead <= 8; ahead++) {
    // The calendar day that many days on, in the zone. A date past the end of a month rolls into the next.
    const day = new Date(Date.UTC(today.year, today.month - 1, today.day + ahead));
    if (times.days.length > 0 && !times.days.includes(day.getUTCDay())) continue;
    const moment = momentOf({ year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate(), ...clock }, times.zone);
    if (moment.getTime() > after.getTime()) return moment;
  }
  // Not reached with a real set of days: a week holds every one of them.
  return new Date(after.getTime() + 7 * 86_400_000);
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const listed = (items: readonly string[]): string => (items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/** A set of times in words: "Every day at 07:00", "Every Monday and Thursday at 18:30", with the zone they are in. */
export function timesInWords(times: Times): string {
  const clock = clockTime(times.at);
  const at = clock === undefined ? times.at : `${String(clock.hour).padStart(2, "0")}:${String(clock.minute).padStart(2, "0")}`;
  const days = [...new Set(times.days)].filter((day) => day >= 0 && day <= 6).sort((a, b) => a - b);
  const weekdays = days.length === 5 && [1, 2, 3, 4, 5].every((day) => days.includes(day));
  const which = days.length === 0 || days.length === 7 ? "Every day" : weekdays ? "Every weekday" : `Every ${listed(days.map((day) => DAY_NAMES[day] ?? ""))}`;
  return `${which} at ${at}, ${times.zone.replaceAll("_", " ")} time`;
}

/** An issue of a repository, as much of it as a run is started from. What it says is its author's, and is untrusted. */
export interface Issue {
  number: number;
  title: string;
  body: string;
  author: string;
  url: string;
}

/** How much of an issue becomes a request. A run's request is read by every role, so it is kept to a length. */
const ISSUE_TITLE_CHARS = 200;
const ISSUE_BODY_CHARS = 8_000;

/**
 * The issues an order takes, oldest first, out of what GitHub lists for a repository: the open ones that carry
 * the label, were opened by someone the owner named, and have not been taken before. A pull request is listed
 * among issues and is passed over. Who opened an issue matters because its words become the team's request:
 * anyone can open an issue on a public repository, and the owner names whose they act on.
 */
export function issuesToTake(listed: unknown, wanted: { label: string; authors: readonly string[]; taken: readonly number[] }): Issue[] {
  if (!Array.isArray(listed)) return [];
  const label = wanted.label.trim().toLowerCase();
  const authors = new Set(wanted.authors.map((author) => author.trim().toLowerCase()).filter((author) => author !== ""));
  const taken = new Set(wanted.taken);
  const issues: Issue[] = [];
  for (const raw of listed as Record<string, unknown>[]) {
    if (typeof raw !== "object" || raw === null || raw["pull_request"] !== undefined) continue;
    const number = raw["number"];
    if (typeof number !== "number" || !Number.isInteger(number) || number <= 0 || taken.has(number)) continue;
    if (raw["state"] !== undefined && raw["state"] !== "open") continue;
    const labels = Array.isArray(raw["labels"]) ? (raw["labels"] as unknown[]).map((one) => (typeof one === "string" ? one : typeof one === "object" && one !== null ? String((one as { name?: unknown }).name ?? "") : "").toLowerCase()) : [];
    if (!labels.includes(label)) continue;
    const user = raw["user"];
    const author = typeof user === "object" && user !== null && typeof (user as { login?: unknown }).login === "string" ? ((user as { login: string }).login) : "";
    if (!authors.has(author.toLowerCase())) continue;
    const title = typeof raw["title"] === "string" ? raw["title"].replace(/\s+/g, " ").trim() : "";
    if (title === "") continue;
    const body = typeof raw["body"] === "string" ? raw["body"] : "";
    issues.push({
      number,
      title: title.slice(0, ISSUE_TITLE_CHARS),
      body: body.length > ISSUE_BODY_CHARS ? `${body.slice(0, ISSUE_BODY_CHARS)}\n[cut: the issue goes on]` : body,
      author,
      url: typeof raw["html_url"] === "string" && /^https:\/\/github\.com\//.test(raw["html_url"]) ? raw["html_url"] : "",
    });
  }
  return issues.sort((a, b) => a.number - b.number);
}
