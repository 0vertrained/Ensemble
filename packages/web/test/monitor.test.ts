import { describe, expect, it } from "vitest";
import { ScriptedProvider, Workspace, demoConfig, demoRequest, demoScript, runTeam, type RunEvent } from "@ensemble/core";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pickRun, wiresOf, wrap } from "../src/monitor/layout.js";
import { Meter } from "../src/monitor/meter.js";
import { LOG_CHARS, SEAT_IDS, buildMonitor, firstSeat, headline, logLine, seatOf, wrapLog, type MonitorView } from "../src/monitor/model.js";
import { handedOverEvents, oneAgentEvents, smallEvents } from "./small.js";

async function demoEvents(): Promise<RunEvent[]> {
  const workspace = await Workspace.open(await mkdtemp(path.join(tmpdir(), "ensemble-monitor-")));
  const result = await runTeam({
    request: demoRequest,
    workspace,
    provider: new ScriptedProvider(demoScript()),
    config: demoConfig,
    approve: async () => ({ approved: true, by: "you" }),
  });
  return result.events;
}
const events = await demoEvents();
const upTo = (predicate: (e: RunEvent) => boolean) => events.slice(0, events.findIndex(predicate) + 1);
const seat = (view: MonitorView, id: string) => view.seats.find((s) => s.id === id)!;
/** One more event on the end of a log, stamped like the rest of it. */
const and = (log: RunEvent[], ...more: object[]): RunEvent[] => [
  ...log,
  ...more.map((body, i) => ({ ...body, seq: log.length + i + 1, runId: log[0]?.runId ?? "r", at: log.at(-1)?.at ?? "2026-11-11T00:00:00.000Z" }) as RunEvent),
];

describe("what the phone monitor shows of a run", () => {
  it("has ten seats in two rows of five, the same every time", () => {
    const view = buildMonitor(events);
    expect(view.seats.map((s) => s.id)).toEqual(SEAT_IDS);
    expect(view.seats.map((s) => s.tag)).toEqual(["PO", "ARCH", "DESIGN", "LEAD", "REVIEW", "DEV A", "DEV B", "QA", "SEC", "REL"]);
    expect(view.seats.map((s) => [s.col, s.top])).toEqual([
      [0, true], [1, true], [2, true], [3, true], [4, true],
      [0, false], [1, false], [2, false], [3, false], [4, false],
    ]);
    // Every robot has a row of its own in the sprite sheets.
    expect(new Set(view.seats.map((s) => s.row)).size).toBe(10);
    // The six the design was approved with keep the rows it gave them.
    expect(["product-owner", "architect", "designer", "developer-1", "developer-2", "qa"].map((id) => seat(view, id).row)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("stands by, with every seat unlit, when there is no run", () => {
    const view = buildMonitor([]);
    expect(view.status).toBe("idle");
    expect(view.seats.every((s) => !s.present)).toBe(true);
    expect(view.count).toEqual({ work: 0, wait: 0, gate: 0, done: 0, paused: 0 });
    expect(headline(view)).toEqual({ text: "STANDING BY", alarm: false, steady: false });
  });

  it("shows the product owner at work and everyone else waiting, at the start", () => {
    const view = buildMonitor(upTo((e) => e.type === "agent.called"));
    expect(seat(view, "product-owner")).toMatchObject({ state: "work", calling: true, task: "Writing the requirements.", next: "Architect reads them", now: 0, tot: 1 });
    expect(seat(view, "architect")).toMatchObject({ state: "wait", task: "Waiting for the requirements." });
    expect(view.count).toMatchObject({ work: 1, done: 0, gate: 0 });
    expect(view.stages).toEqual(["lit", "ghost", "ghost", "ghost"]);
    expect(headline(view).text).toBe("ALL CLEAR");
    expect(firstSeat(view)).toBe("product-owner");
    expect(view.title).toBe(demoRequest.title);
  });

  it("raises the alarm for the tech lead while the plan waits for an answer", () => {
    const view = buildMonitor(upTo((e) => e.type === "approval.requested"));
    expect(view.status).toBe("awaiting_approval");
    expect(view.gate).toBe("tech-lead");
    expect(seat(view, "tech-lead")).toMatchObject({ state: "gate", task: "The plan is ready. Waiting for you to approve it.", now: 1, tot: 1 });
    expect(view.stages[0]).toBe("alarm");
    expect(headline(view)).toEqual({ text: "1 NEEDS YOU", alarm: true, steady: false });
    expect(firstSeat(view)).toBe("tech-lead");
    expect(seat(view, "tech-lead").log.at(-1)).toEqual({ t: "[hold] waiting on operator", tone: "a" });
    // The ones whose part is over have powered down; the ones still to come wait.
    expect(seat(view, "product-owner")).toMatchObject({ state: "done", next: "Nothing more to do" });
    expect(seat(view, "product-owner").task).toMatch(/^Wrote \d+ acceptance criteria\.$/);
    expect(seat(view, "developer-1").state).toBe("wait");

    const signed = buildMonitor(upTo((e) => e.type === "approval.resolved"));
    expect(signed.gate).toBeUndefined();
    expect(seat(signed, "tech-lead").log.at(-1)).toEqual({ t: "[gate] opened by operator", tone: "c" });
  });

  it("leaves the seat of a role the run has no use for unlit, and does not count it", () => {
    const view = buildMonitor(events);
    // The demo's request has no screens to design.
    expect(seat(view, "designer")).toMatchObject({ present: false, task: "Not part of this run." });
    expect(view.seats.filter((s) => s.present)).toHaveLength(9);
    expect(Object.values(view.count).reduce((a, b) => a + b, 0)).toBe(9);
    // Before the run knows that, the designer waits like anyone else.
    expect(seat(buildMonitor(upTo((e) => e.type === "agent.called")), "designer")).toMatchObject({ present: true, state: "wait" });
  });

  it("names the task a developer is on and counts the ones it has landed", () => {
    const view = buildMonitor(upTo((e) => e.type === "agent.called" && e.kind === "change_set"));
    const dev = view.seats.find((s) => s.id.startsWith("developer") && s.state === "work")!;
    expect(dev.task).toMatch(/^Writing T-\d: .+\.$/);
    expect(dev).toMatchObject({ next: "Reviewer checks it", now: 0 });
    expect(dev.tot).toBeGreaterThanOrEqual(1);
    expect(view.stages[2]).toBe("lit");
    expect(dev.log.map((l) => l.t)).toEqual(expect.arrayContaining([expect.stringMatching(/^\[task\] T-\d is yours$/), expect.stringMatching(/^\$ write change T-\d #1$/)]));
  });

  it("powers everyone down when the run is over, and says how it ended", () => {
    const view = buildMonitor(events);
    expect(view.status).toBe("succeeded");
    expect(view.seats.filter((s) => s.present).every((s) => s.state === "done" && !s.calling)).toBe(true);
    expect(view.stages).toEqual(["ghost", "ghost", "ghost", "ghost"]);
    expect(headline(view).text).toBe("RUN DONE");
    expect(seat(view, "tech-lead").task).toBe("Planned 3 tasks.");
    expect(seat(view, "reviewer")).toMatchObject({ task: "Passed 3 changes.", now: 3, tot: 3 });
    const landed = view.seats.filter((s) => s.id.startsWith("developer")).reduce((n, s) => n + s.now, 0);
    expect(landed).toBe(3);
    expect(view.budgetPercent).toBeGreaterThan(0);
    expect(view.budgetPercent).toBeLessThanOrEqual(100);

    const failed = buildMonitor(and(upTo((e) => e.type === "agent.called" && e.kind === "change_set"), { type: "run.finished", status: "failed", reason: "stopped by you" }));
    // A run a person stopped did not fail.
    expect(headline(failed)).toEqual({ text: "RUN STOPPED", alarm: true, steady: true });
    expect(failed.reason).toBe("stopped by you");
    expect(failed.seats.filter((s) => s.present).every((s) => s.state === "done")).toBe(true);
    const broke = buildMonitor(and(upTo((e) => e.type === "agent.called" && e.kind === "change_set"), { type: "run.finished", status: "failed", reason: "model provider error for developer-1: timeout" }));
    expect(headline(broke)).toEqual({ text: "RUN FAILED", alarm: true, steady: true });
  });

  it("lights the room again when a run that stopped is picked up", () => {
    const limits = { maxModelCalls: 160, maxTokens: 2_000_000, maxCostUsd: 5, reviewRounds: 2, testRounds: 2 };
    const writing = upTo((e) => e.type === "agent.called" && e.kind === "change_set");
    const stopped = and(writing, { type: "run.finished", status: "failed", reason: "stopped by you" });
    const going = buildMonitor(and(stopped, { type: "run.resumed", by: "you", note: "Keep it small.", limits }));
    expect(going.status).toBe("running");
    expect(going.reason).toBeUndefined();
    expect(headline(going).text).toBe("ALL CLEAR");
    // Whoever was writing lost that reply, and is not shown writing until asked again.
    expect(going.seats.every((s) => !s.calling)).toBe(true);
    const dev = going.seats.find((s) => s.id.startsWith("developer") && s.log.some((l) => l.t.startsWith("[cut]")));
    expect(dev).toBeDefined();
    expect(seat(going, "tech-lead").log.at(-1)?.t).toBe("[resume] continued by operator");
    // The meter measures against the limits the run goes on under.
    expect(going.budgetPercent).toBe(Math.round(buildMonitor(writing).budgetPercent / 2));

    // Cut off while the plan waited, and picked up by the app: the plan still waits, and still needs a person.
    const atGate = upTo((e) => e.type === "approval.requested");
    expect(buildMonitor(atGate, { interrupted: true }).gate).toBeUndefined();
    const back = buildMonitor(and(atGate, { type: "run.resumed", by: "restart", limits }));
    expect(back.status).toBe("awaiting_approval");
    expect(back.gate).toBe("tech-lead");
    expect(headline(back)).toMatchObject({ text: "1 NEEDS YOU", alarm: true });
    expect(seat(back, "tech-lead").log.at(-1)?.t).toBe("[resume] after a restart");
  });

  it("says a run was cut off when the server stopped under it", () => {
    const view = buildMonitor(upTo((e) => e.type === "approval.requested"), { interrupted: true });
    expect(view.status).toBe("interrupted");
    expect(headline(view).text).toBe("INTERRUPTED");
    expect(buildMonitor(events, { interrupted: true }).status).toBe("succeeded");
  });

  it("keeps a log for each agent that fits the panel, in the words of the run", () => {
    const view = buildMonitor(events);
    const po = seat(view, "product-owner").log.map((l) => l.t);
    expect(po[0]).toBe("$ write prd #1");
    expect(po).toEqual(expect.arrayContaining([expect.stringMatching(/^\[ok\] [\d.k]+ in \/ [\d.k]+ out$/), "[ok] prd accepted"]));
    expect(seat(view, "qa").log.map((l) => l.t)).toEqual(expect.arrayContaining([expect.stringMatching(/^\[(ok|fail)\] exit \d+ in \d+s$/)]));
    for (const s of view.seats) {
      expect(s.log.length).toBeLessThanOrEqual(14);
      for (const line of s.log) expect(line.t.length).toBeLessThanOrEqual(LOG_CHARS);
    }
    // Something the harness turned down, or a test that failed, is marked as an alert.
    const alerts = view.seats.flatMap((s) => s.log).filter((l) => l.t.startsWith("[fail]"));
    expect(alerts.length).toBeGreaterThan(0);
    expect(alerts.every((l) => l.tone === "a")).toBe(true);
  });

  it("shows an agent looking in the wiki, in a line that fits", () => {
    const start = upTo((e) => e.type === "agent.called");
    const looked = and(
      start,
      { type: "tool.used", role: "product_owner", agent: "product-owner", tool: "wiki_search", target: "how the tests are run and what must never be touched by them", ok: true, chars: 200 },
      { type: "tool.used", role: "product_owner", agent: "product-owner", tool: "wiki_read", target: "testing", ok: true, chars: 300 },
      { type: "tool.used", role: "product_owner", agent: "product-owner", tool: "wiki_read", target: "no such page", ok: false, chars: 0 },
    );
    const log = seat(buildMonitor(looked), "product-owner").log.map((l) => l.t);
    expect(log.slice(-3)).toEqual([expect.stringMatching(/^> wiki\? how the tests are run/), "> wiki testing", "[fail] wiki no such page"]);
    for (const line of log) expect(line.length).toBeLessThanOrEqual(LOG_CHARS);
  });

  it("shows what a person did to an agent: paused, boosted, asked and told", () => {
    const base = upTo((e) => e.type === "approval.requested");
    const view = buildMonitor(
      and(
        base,
        { type: "operator.paused", agent: "qa" },
        { type: "operator.boosted", agent: "developer-1", model: "kimi-k3.1-pro" },
        { type: "operator.nudged", agent: "qa", report: "paused, idle: nothing is being asked of it" },
        { type: "operator.message", agent: "developer-1", text: "keep the old function names" },
      ),
    );
    expect(seat(view, "qa")).toMatchObject({ state: "paused", task: "Paused by you before its next step.", next: "Goes on when you resume it" });
    expect(view.count.paused).toBe(1);
    expect(seat(view, "developer-1").boosted).toBe("kimi-k3.1-pro");
    expect(seat(view, "qa").log.map((l) => [l.t, l.tone])).toEqual([
      ["[sigstop] paused by operator", "c"],
      ["> you: status?", "c"],
      ["[ack] paused, idle: nothing is", "g"],
      ["  being asked of it", "d"],
    ]);
    expect(seat(view, "developer-1").log.map((l) => l.t)).toEqual(["[boost] now on kimi-k3.1-pro", "> you: keep the old function", "  names"]);

    // The note is acknowledged at the agent's next step, which is when it goes into a prompt.
    const later = buildMonitor(
      and(base, { type: "operator.message", agent: "developer-1", text: "keep the old function names" }, { type: "agent.called", role: "developer", agent: "developer-1", kind: "change_set", subject: "T-1", attempt: 1 }),
    );
    expect(seat(later, "developer-1").log.map((l) => l.t).slice(-2)).toEqual(["$ write change T-1 #1", "[ack] your note is in its prompt"]);

    const resumed = buildMonitor(and(base, { type: "operator.paused", agent: "qa" }, { type: "operator.resumed", agent: "qa" }, { type: "operator.unboosted", agent: "developer-1" }));
    expect(seat(resumed, "qa").state).toBe("wait");
    expect(seat(resumed, "developer-1").boosted).toBeUndefined();
  });

  it("does not show a boost or a pause on an agent whose part is over", () => {
    const view = buildMonitor(and(upTo((e) => e.type === "approval.requested"), { type: "operator.paused", agent: "product-owner" }, { type: "operator.boosted", agent: "product-owner", model: "x" }));
    expect(seat(view, "product-owner")).toMatchObject({ state: "done", boosted: undefined });
  });

  it("works out how fast the models have been writing, to judge the rate right now against", () => {
    const view = buildMonitor(events);
    expect(view.usualRate).toBeGreaterThanOrEqual(0);
    const timed = buildMonitor([
      { type: "run.started", request: { title: "t", body: "" }, developers: 2, seq: 1, runId: "r", at: "2026-11-11T00:00:00.000Z" },
      { type: "agent.called", role: "product_owner", agent: "product-owner", kind: "prd", attempt: 1, seq: 2, runId: "r", at: "2026-11-11T00:00:00.000Z" },
      { type: "model.responded", role: "product_owner", agent: "product-owner", model: "m", inputTokens: 1000, outputTokens: 500, costUsd: 0, seq: 3, runId: "r", at: "2026-11-11T00:00:10.000Z" },
    ]);
    expect(timed.usualRate).toBe(50);
    expect(seat(timed, "product-owner").context).toBe(1000);
  });

  it("seats developers beyond the second in the two developer seats in turn", () => {
    expect(["developer-1", "developer-2", "developer-3", "developer-4", "qa"].map(seatOf)).toEqual(["developer-1", "developer-2", "developer-1", "developer-2", "qa"]);
  });

  it("fits text to the log panel", () => {
    expect(logLine("x".repeat(40)).t).toBe(`${"x".repeat(31)}..`);
    expect(logLine("> read src/a.ts").tone).toBe("d");
    expect(logLine("[boost] now on big").tone).toBe("a");
    expect(logLine("$ npm test").tone).toBe("g");
    expect(wrapLog("> you: ", "short")).toEqual(["> you: short"]);
    const long = wrapLog("[ack] ", "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen", 3);
    expect(long).toHaveLength(3);
    expect(long.every((line) => line.length <= LOG_CHARS)).toBe(true);
    expect(long[2]?.endsWith("..")).toBe(true);
  });
});

describe("the monitor's room and its small arithmetic", () => {
  const view = buildMonitor(upTo((e) => e.type === "approval.requested"));
  /** The same room with some seats' models writing, and one of those boosted. */
  const busy = (calling: string[], boosted: string[] = []) => view.seats.map((s) => ({ ...s, calling: calling.includes(s.id), boosted: boosted.includes(s.id) ? "big" : undefined }));

  it("draws a dim wire for everyone who is there, and none for a seat nobody sits in", () => {
    const wires = wiresOf(view.seats);
    expect(wires.length).toBeGreaterThan(0);
    expect(wires.every((w) => w.cls.includes("wd"))).toBe(true);
    // Nothing flows while nobody's model is writing.
    expect(wires.some((w) => /\bf[rldu]\b/.test(w.cls))).toBe(false);
    // The designer is not in this run: the middle of the top row has no wire down to the core.
    expect(wires.some((w) => w.top === 135 && w.h === 9)).toBe(false);
    expect(wires.some((w) => w.top === 171 && w.h === 9)).toBe(true);
    // Every wire stays inside the room.
    for (const w of wires) {
      expect(w.left).toBeGreaterThanOrEqual(0);
      expect(w.left + w.w).toBeLessThanOrEqual(354);
    }
  });

  it("lights the whole path from a writing agent to the core, amber when it is boosted", () => {
    const one = wiresOf(busy(["developer-1"]));
    const lit = one.filter((w) => w.cls.includes("wg"));
    // Its own stub, both stretches of the shared wire, and the drop into the core.
    expect(lit).toHaveLength(4);
    expect(lit.every((w) => /\bf[ru]\b/.test(w.cls))).toBe(true);
    expect(one.some((w) => w.cls.includes("wa"))).toBe(false);

    // The seat beside it shares the inner stretch, so only its own stub and that stretch light.
    const inner = wiresOf(busy(["developer-2"])).filter((w) => w.cls.includes("wg"));
    expect(inner).toHaveLength(3);

    // A boosted agent's path is amber, and where two share a wire the busier one shows.
    const both = wiresOf(busy(["developer-1", "developer-2"], ["developer-1"]));
    expect(both.filter((w) => w.cls.includes("wa"))).toHaveLength(4);
    expect(both.filter((w) => w.cls.includes("wg"))).toHaveLength(1);
    // The other side of the room is flowing the other way.
    expect(wiresOf(busy(["reviewer"])).filter((w) => w.cls.includes("wg")).some((w) => w.cls.includes("fl"))).toBe(true);
  });

  it("shows the run that needs a person, else the one that is going, else the newest there is", () => {
    const run = (id: string, startedAt: string, status: string, live: boolean) => ({ id, title: id, source: "demo", startedAt, status, modelCalls: 0, tokens: 0, live }) as Parameters<typeof pickRun>[0][number];
    expect(pickRun([])).toBeUndefined();
    expect(pickRun([run("old", "2026-11-10T10:00:00Z", "succeeded", false), run("new", "2026-11-11T10:00:00Z", "failed", false)])?.id).toBe("new");
    expect(pickRun([run("going", "2026-11-10T10:00:00Z", "awaiting_approval", true), run("newer", "2026-11-11T10:00:00Z", "succeeded", false)])?.id).toBe("going");
    // A run cut off by a restart still says "running" in its log, but nothing is going on in it.
    expect(pickRun([run("cut", "2026-11-11T12:00:00Z", "interrupted", false), run("going", "2026-11-11T10:00:00Z", "running", true)])?.id).toBe("going");
    // With two going, the one that is waiting on a person is the one to show, even when the other is newer.
    expect(pickRun([run("busy", "2026-11-11T12:00:00Z", "running", true), run("asking", "2026-11-11T10:00:00Z", "awaiting_approval", true)])?.id).toBe("asking");
  });

  it("breaks a sentence into lines the card can hold", () => {
    expect(wrap("The plan is ready. Waiting for you to approve it.", 30)).toEqual(["The plan is ready. Waiting for", "you to approve it."]);
    expect(wrap("", 30)).toEqual([]);
    expect(wrap("one", 30)).toEqual(["one"]);
  });

  it("measures how fast a model is writing from what arrived in the last few seconds", () => {
    const meter = new Meter();
    expect(meter.rate("qa", 10_000)).toBe(0);
    // 1,600 characters in four seconds is 400 tokens, or 100 a second.
    for (let at = 6100; at <= 10_000; at += 100) meter.add("qa", 40, at);
    expect(meter.rate("qa", 10_000)).toBe(100);
    expect(meter.rate("developer-1", 10_000)).toBe(0);
    // A model that has stopped writing falls back to nothing, without being told.
    expect(meter.rate("qa", 12_050)).toBe(50);
    expect(meter.rate("qa", 15_000)).toBe(0);
    meter.add("qa", 0, 15_000);
    meter.clear();
    expect(meter.rate("qa", 10_000)).toBe(0);
  });
});

describe("an agent that waits to use a tool, on the monitor", () => {
  const working = upTo((e) => e.type === "agent.called" && e.kind === "change_set");
  // The developers work side by side, so which of them is first to be asked for a change is not the same every time.
  const last = working.at(-1);
  const dev = last?.type === "agent.called" ? last.agent : "developer-1";
  const asked = { type: "tool.asked", ask: "a1", role: "developer", agent: dev, server: "tracker", tool: "create_issue", arguments: "{}" };

  it("needs the person: its seat says what it wants, the alarm is raised, and the screen opens on it", () => {
    const view = buildMonitor(and(working, asked));
    expect(view.asks).toEqual([{ seat: dev, ask: "a1", tool: "create_issue", server: "tracker" }]);
    expect(view.gate).toBeUndefined();
    expect(seat(view, dev)).toMatchObject({ state: "gate", task: "Wants to use the tool create_issue. Waiting for your yes or no.", next: "Goes on when you answer" });
    expect(headline(view)).toEqual({ text: "1 NEEDS YOU", alarm: true, steady: false });
    expect(firstSeat(view)).toBe(dev);
    expect(view.stages[2]).toBe("alarm");
    expect(seat(view, dev).log.at(-1)).toEqual({ t: "[hold] wants tracker.create_issue", tone: "a" });
    // Two of them, and the line counts both.
    const two = buildMonitor(and(working, asked, { ...asked, ask: "a2", role: "qa", agent: "qa", tool: "close_issue" }));
    expect(headline(two).text).toBe("2 NEED YOU");
    expect(two.asks.map((ask) => ask.seat)).toEqual([dev, "qa"]);
  });

  it("goes back to work once the person has answered, and the log says what they said", () => {
    const yes = buildMonitor(and(working, asked, { type: "tool.answered", ask: "a1", allowed: true, by: "you" }));
    expect(yes.asks).toEqual([]);
    expect(seat(yes, dev).state).toBe("work");
    expect(seat(yes, dev).log.at(-1)).toEqual({ t: "[gate] create_issue allowed", tone: "c" });
    expect(headline(yes).text).toBe("ALL CLEAR");
    const no = buildMonitor(and(working, asked, { type: "tool.answered", ask: "a1", allowed: false, by: "you" }));
    expect(seat(no, dev).log.at(-1)?.t).toBe("[gate] create_issue refused");
  });

  it("waits on nobody once the run has ended, was cut off, or was picked up again", () => {
    const ended = buildMonitor(and(working, asked, { type: "run.finished", status: "failed", reason: "stopped by you", cause: { kind: "stopped" } }));
    expect(ended.asks).toEqual([]);
    expect(seat(ended, dev).state).not.toBe("gate");
    expect(buildMonitor(and(working, asked), { interrupted: true }).asks).toEqual([]);
    expect(headline(buildMonitor(and(working, asked), { interrupted: true })).text).toBe("INTERRUPTED");
    const limits = { maxModelCalls: 80, maxTokens: 2_000_000, maxCostUsd: 5, reviewRounds: 2, testRounds: 2 };
    expect(buildMonitor(and(working, asked, { type: "run.resumed", by: "restart", limits })).asks).toEqual([]);
  });

  it("writes what was looked up outside the project in the agent's log, in the display's short words", () => {
    const view = buildMonitor(and(working, { type: "tool.used", role: "developer", agent: dev, tool: "web_search", target: "mock timers", ok: true, chars: 9 }, { type: "tool.used", role: "developer", agent: dev, tool: "mcp", target: "tracker.search", ok: false, chars: 0 }));
    expect(seat(view, dev).log.slice(-2).map((line) => line.t)).toEqual(["> web? mock timers", "[fail] tool tracker.search"]);
  });

  it("leaves the seats of a small job's absent roles unlit, and puts its plan to you at the architect's seat", async () => {
    const small = await smallEvents();
    const done = buildMonitor(small);
    // One developer and a reviewer did the work. The tech lead, the designer and QA were never on it.
    const lit = (view: MonitorView): string[] => view.seats.filter((one) => one.present).map((one) => one.id);
    expect(lit(done)).toEqual(["product-owner", "architect", "reviewer", "developer-1", "developer-2", "security", "release"]);
    expect(seat(done, "developer-1").task).toBe("Landed 1 task.");
    expect(seat(done, "developer-2").task).toBe("Had no task this run.");
    // One criterion is said as one.
    expect(seat(done, "product-owner").task).toBe("Wrote 1 acceptance criterion.");
    // The plan is the design, so it waits where the design came from.
    const waiting = buildMonitor(small.slice(0, small.findIndex((event) => event.type === "approval.requested") + 1));
    expect(seat(waiting, "architect")).toMatchObject({ state: "gate", task: "The plan is ready. Waiting for you to approve it." });
    // That seat is the one the screen opens on, and not one that nobody sits in.
    expect(waiting.gate).toBe("architect");
    expect(firstSeat(waiting)).toBe("architect");
    expect(seat(waiting, "tech-lead").present).toBe(false);
    expect(headline(waiting).text).toBe(headline(buildMonitor(upTo((event) => event.type === "approval.requested"))).text);
    // While its one task is being written, the developer's seat names it.
    const writing = buildMonitor(small.slice(0, small.findIndex((event) => event.type === "agent.called" && event.kind === "change_set") + 1));
    expect(seat(writing, "developer-1")).toMatchObject({ state: "work", task: "Writing T-1: A slug helper.", next: "Harness tries it, then the reviewer reads it" });
  });

  it("lights two seats for the job of one agent, and every one of the team's once it is theirs", async () => {
    const lit = (view: MonitorView): string[] => view.seats.filter((one) => one.present).map((one) => one.id);
    const log = await oneAgentEvents();
    const until = (which: (event: RunEvent) => boolean) => buildMonitor(log.slice(0, log.findIndex(which) + 1));
    const writing = until((event) => event.type === "agent.called");
    expect(lit(writing)).toEqual(["reviewer", "developer-1"]);
    expect(seat(writing, "developer-1")).toMatchObject({ state: "work", task: "Writing Add a slug helper.", next: "Harness tries it, then the reviewer reads it" });
    expect(seat(writing, "reviewer")).toMatchObject({ state: "wait", task: "Waiting for the first change." });
    expect(seat(writing, "product-owner")).toMatchObject({ present: false, task: "Not part of this run." });
    // The light over it is the one for building.
    expect(writing.stages).toEqual(["ghost", "ghost", "lit", "ghost"]);
    const done = buildMonitor(log);
    expect(lit(done)).toEqual(["reviewer", "developer-1"]);
    expect(seat(done, "developer-1").task).toBe("Did the job.");
    expect(seat(done, "reviewer").task).toBe("Passed 1 change.");
    // Its log names no task: there is one job, and it is all of it.
    const said = seat(done, "developer-1").log.map((line) => line.t);
    expect(said).toContain("[fail] change back from review");
    expect(said).toContain("[ok] change landed");
    expect(said.join("\n")).not.toContain("T-0");

    const went = await handedOverEvents();
    const over = buildMonitor(went.slice(0, went.findIndex((event) => event.type === "handed.over") + 1));
    expect(lit(over)).toEqual(SEAT_IDS);
    // The two who had it wait for the team's work like everyone else.
    expect(seat(over, "developer-1")).toMatchObject({ state: "wait", task: "Waiting for a task from the plan.", now: 0 });
    expect(seat(over, "reviewer")).toMatchObject({ state: "wait", task: "Waiting for the first change.", now: 0 });
    expect(seat(over, "developer-1").log.at(-1)?.t).toBe("[task] the job goes to the team");
    const end = buildMonitor(went);
    expect(seat(end, "developer-1").task).toBe("Landed 1 task.");
    expect(seat(end, "reviewer").task).toBe("Passed 1 change.");
  });

  it("writes what was asked of the map of the code in the agent's log, in the display's short words", () => {
    const looked = (tool: string, target: string, ok = true) => ({ type: "tool.used" as const, role: "developer" as const, agent: dev, tool, target, ok, chars: 9 });
    const view = buildMonitor(and(working, looked("outline", "src/cart.js"), looked("find_symbol", "applyDiscount"), looked("find_code", "rounding", false), looked("find_tests", "the 2 tests nearest to the design")));
    expect(seat(view, dev).log.slice(-4).map((line) => line.t)).toEqual(["> map src/cart.js", "> def? applyDiscount", "[fail] code? rounding", "> shown the 2 tests nearest to .."]);
  });
});
