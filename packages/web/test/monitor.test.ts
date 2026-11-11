import { describe, expect, it } from "vitest";
import { ScriptedProvider, Workspace, demoConfig, demoRequest, demoScript, runTeam, type RunEvent } from "@ensemble/core";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LOG_CHARS, SEAT_IDS, buildMonitor, firstSeat, headline, logLine, seatOf, wrapLog, type MonitorView } from "../src/monitor/model.js";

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

  it("raises the alarm for the tech lead while the plan waits for a signature", () => {
    const view = buildMonitor(upTo((e) => e.type === "approval.requested"));
    expect(view.status).toBe("awaiting_approval");
    expect(view.gate).toBe("tech-lead");
    expect(seat(view, "tech-lead")).toMatchObject({ state: "gate", task: "The plan is ready. Waiting for you to sign it.", now: 1, tot: 1 });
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
    expect(headline(failed)).toEqual({ text: "RUN FAILED", alarm: true, steady: true });
    expect(failed.reason).toBe("stopped by you");
    expect(failed.seats.filter((s) => s.present).every((s) => s.state === "done")).toBe(true);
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
