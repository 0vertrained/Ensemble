import { describe, expect, it } from "vitest";
import { clockTime, demoScript, issuesToTake, knownZone, nextTime, timesInWords } from "../src/index.js";
import { runDemo } from "./helpers.js";

const at = (iso: string): Date => new Date(iso);
const next = (days: number[], time: string, zone: string, after: string): string => nextTime({ days, at: time, zone }, at(after)).toISOString();

describe("when a set of times next comes round", () => {
  it("is today when the time is still ahead, and tomorrow once it has passed", () => {
    // 07:00 in Denver is 14:00 UTC in winter.
    expect(next([], "07:00", "America/Denver", "2026-11-17T10:00:00Z")).toBe("2026-11-17T14:00:00.000Z");
    expect(next([], "07:00", "America/Denver", "2026-11-17T14:00:00Z")).toBe("2026-11-18T14:00:00.000Z");
    expect(next([], "07:00", "America/Denver", "2026-11-17T13:59:59Z")).toBe("2026-11-17T14:00:00.000Z");
    expect(next([], "00:00", "UTC", "2026-12-31T23:59:00Z")).toBe("2027-01-01T00:00:00.000Z");
  });

  it("goes by the days of the week as the zone's own calendar has them", () => {
    // Tuesday the 17th in Denver. The next Monday or Thursday at 18:30 is Thursday the 19th.
    expect(next([1, 4], "18:30", "America/Denver", "2026-11-17T20:00:00Z")).toBe("2026-11-20T01:30:00.000Z");
    // Late on Sunday in Denver is already Monday in UTC. It is still Sunday's order that is due.
    expect(next([0], "23:00", "America/Denver", "2026-11-22T12:00:00Z")).toBe("2026-11-23T06:00:00.000Z");
    // One day a week, asked on that day after the time: a week on.
    expect(next([2], "07:00", "America/Denver", "2026-11-17T15:00:00Z")).toBe("2026-11-24T14:00:00.000Z");
  });

  it("keeps to the clock on the wall across a clock change", () => {
    // Denver's clocks go forward on 8 March 2026 and back on 1 November 2026.
    expect(next([], "07:00", "America/Denver", "2026-03-07T15:00:00Z")).toBe("2026-03-08T13:00:00.000Z");
    expect(next([], "07:00", "America/Denver", "2026-10-31T14:00:00Z")).toBe("2026-11-01T14:00:00.000Z");
    // A time the clocks skip that night still comes round once, an hour on.
    expect(next([], "02:30", "America/Denver", "2026-03-08T00:00:00Z")).toBe("2026-03-08T09:30:00.000Z");
    // A zone that is not a whole number of hours from UTC.
    expect(next([], "09:15", "Asia/Kolkata", "2026-11-17T00:00:00Z")).toBe("2026-11-17T03:45:00.000Z");
  });

  it("is always later than the moment it was asked about", () => {
    for (const zone of ["UTC", "America/Denver", "Pacific/Auckland", "Asia/Kathmandu"]) {
      let moment = at("2026-02-27T00:00:00Z");
      for (let n = 0; n < 40; n++) {
        const following = nextTime({ days: [1, 3, 5], at: "06:45", zone }, moment);
        expect(following.getTime()).toBeGreaterThan(moment.getTime());
        expect(following.getTime() - moment.getTime()).toBeLessThanOrEqual(4 * 86_400_000);
        moment = following;
      }
    }
  });

  it("reads a time and a zone, and turns down what is neither", () => {
    expect(clockTime("7:05")).toEqual({ hour: 7, minute: 5 });
    expect(clockTime(" 23:59 ")).toEqual({ hour: 23, minute: 59 });
    for (const not of ["24:00", "7", "07:60", "seven", ""]) expect(clockTime(not)).toBeUndefined();
    expect(knownZone("America/Denver")).toBe(true);
    for (const not of ["Mars/Olympus", "", "x".repeat(80)]) expect(knownZone(not)).toBe(false);
  });

  it("says a set of times in words", () => {
    expect(timesInWords({ days: [], at: "7:00", zone: "America/Denver" })).toBe("Every day at 07:00, America/Denver time");
    expect(timesInWords({ days: [1, 2, 3, 4, 5], at: "18:30", zone: "America/New_York" })).toBe("Every weekday at 18:30, America/New York time");
    expect(timesInWords({ days: [4, 1], at: "09:00", zone: "UTC" })).toBe("Every Monday and Thursday at 09:00, UTC time");
    expect(timesInWords({ days: [0, 6, 3], at: "09:00", zone: "UTC" })).toBe("Every Sunday, Wednesday and Saturday at 09:00, UTC time");
  });
});

describe("which issues a standing order takes", () => {
  const issue = (number: number, more: object = {}): object => ({ number, state: "open", title: `Issue ${number}`, body: `Body of ${number}`, user: { login: "rami" }, labels: [{ name: "ensemble" }], html_url: `https://github.com/acme/app/issues/${number}`, ...more });
  const wanted = { label: "ensemble", authors: ["Rami"], taken: [] as number[] };

  it("takes the open ones that carry the label and were opened by someone the owner named, oldest first", () => {
    const listed = [issue(12), issue(7), issue(9, { labels: [{ name: "bug" }] }), issue(10, { user: { login: "stranger" } }), issue(11, { state: "closed" })];
    expect(issuesToTake(listed, wanted)).toEqual([
      { number: 7, title: "Issue 7", body: "Body of 7", author: "rami", url: "https://github.com/acme/app/issues/7" },
      { number: 12, title: "Issue 12", body: "Body of 12", author: "rami", url: "https://github.com/acme/app/issues/12" },
    ]);
  });

  it("passes over a pull request, one it has taken before, and one with no title", () => {
    const listed = [issue(1, { pull_request: { url: "x" } }), issue(2), issue(3), issue(4, { title: "   " })];
    expect(issuesToTake(listed, { ...wanted, taken: [2] }).map((one) => one.number)).toEqual([3]);
  });

  it("does not care how the label or a name is capitalised, and reads labels given as plain words", () => {
    expect(issuesToTake([issue(5, { labels: ["Ensemble"], user: { login: "RAMI" } })], wanted).map((one) => one.number)).toEqual([5]);
  });

  it("acts on nobody's issues when nobody was named", () => {
    expect(issuesToTake([issue(1)], { ...wanted, authors: [] })).toEqual([]);
    expect(issuesToTake([issue(1)], { ...wanted, authors: [" "] })).toEqual([]);
  });

  it("keeps what it takes from an issue to a length, on one line for the title, and makes do with what is missing", () => {
    const long = issuesToTake([issue(1, { title: `A   title\nover two lines ${"x".repeat(300)}`, body: "y".repeat(9000), html_url: "javascript:alert(1)" }), issue(2, { body: null })], wanted);
    expect(long[0]?.title).toHaveLength(200);
    expect(long[0]?.title.startsWith("A title over two lines")).toBe(true);
    expect(long[0]?.body.endsWith("[cut: the issue goes on]")).toBe(true);
    expect(long[0]?.body.length).toBeLessThan(8100);
    expect(long[0]?.url).toBe("");
    expect(long[1]?.body).toBe("");
    for (const not of [undefined, null, "issues", { message: "Not Found" }, [null, 4, "x"]]) expect(issuesToTake(not, wanted)).toEqual([]);
  });
});

describe("a run that no person's press started", () => {
  it("says in its own log what started it", async () => {
    const { result } = await runDemo({ script: demoScript(), options: { startedBy: "Morning check" } });
    expect(result.events[0]).toMatchObject({ type: "run.started", by: "Morning check" });
    const byHand = await runDemo({ script: demoScript() });
    expect(byHand.result.events[0]).not.toHaveProperty("by");
  });
});
