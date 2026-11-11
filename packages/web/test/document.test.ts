import { describe, expect, it } from "vitest";
import { ScriptedProvider, Workspace, demoConfig, demoRequest, demoScript, runTeam, type RunEvent } from "@ensemble/core";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildDocument, inkOf, statusLine } from "../src/model/document.js";

async function demoEvents(): Promise<RunEvent[]> {
  const workspace = await Workspace.open(await mkdtemp(path.join(tmpdir(), "ensemble-doc-")));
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

describe("the case file built from a run's events", () => {
  it("shows the finished run", () => {
    const doc = buildDocument(events);
    expect(doc).toMatchObject({ title: demoRequest.title, status: "succeeded", approval: { state: "signed", by: "you" } });
    expect(doc.prd?.acceptanceCriteria.length).toBeGreaterThan(0);
    expect(doc.architecture?.interfaces.length).toBeGreaterThan(0);
    expect(doc.tasks.map((t) => [t.id, t.state])).toEqual([["T-1", "landed"], ["T-2", "landed"], ["T-3", "landed"]]);
    expect(doc.stages).toMatchObject({ requirements: "done", design: "skipped", release: "done" });
    expect(doc.designSkipped).toBeTruthy();
    expect(doc.release?.title).toBeTruthy();
    expect(doc.testRuns.map((r) => r.passed)).toEqual([false, true]);
    // Each test run says whether it was shut in a sandbox; a log kept before that was recorded says nothing.
    const isolated = events.some((e) => e.type === "command.ran" && e.sandbox !== undefined && e.sandbox !== "none");
    expect(doc.testRuns.map((r) => r.isolated)).toEqual([isolated, isolated]);
    const older = events.map((e) => (e.type === "command.ran" ? (({ sandbox: _, ...rest }) => rest)(e) : e)) as RunEvent[];
    expect(buildDocument(older).testRuns.map((r) => r.isolated)).toEqual([undefined, undefined]);
    expect(doc.writing).toEqual([]);
    expect(doc.limits).toEqual({ maxModelCalls: demoConfig.budget?.maxModelCalls ?? 80, maxTokens: 2_000_000 });
    expect(statusLine(doc)).toBe("Finished. Every check passed.");
  });

  it("keeps every draft of a task, with what the reviewer said about each", () => {
    const doc = buildDocument(events);
    const reworked = doc.tasks.find((t) => t.drafts.length > 1);
    expect(reworked).toBeDefined();
    expect(reworked?.drafts[0]).toMatchObject({ n: 1, verdict: "sent_back" });
    expect(reworked?.drafts[0]?.findings.length).toBeGreaterThan(0);
    expect(reworked?.drafts.at(-1)?.verdict).toBe("approved");
    // A task sent back by the tests remembers why.
    expect(doc.tasks.some((t) => t.reopened.length > 0)).toBe(true);
    expect(doc.triage.length).toBeGreaterThan(0);
    expect(doc.sentBack.length).toBeGreaterThan(0);
  });

  it("can be rebuilt at any earlier moment, which is what replay is", () => {
    const waiting = buildDocument(upTo((e) => e.type === "approval.requested"));
    expect(waiting).toMatchObject({ status: "awaiting_approval", approval: { state: "waiting" } });
    expect(waiting.tasks.every((t) => t.state === "waiting")).toBe(true);
    expect(waiting.suite).toBeUndefined();
    expect(statusLine(waiting)).toBe("Waiting for you to approve the plan.");

    const firstDraft = buildDocument(upTo((e) => e.type === "artifact.accepted" && e.kind === "change_set"));
    expect(firstDraft.tasks.some((t) => t.state === "in_review" && t.drafts[0]?.verdict === undefined)).toBe(true);

    const start = buildDocument(events.slice(0, 3));
    expect(start.writing).toEqual([{ agent: "product-owner", ink: "po", kind: "prd" }]);
    expect(start.members).toEqual([{ ink: "po", badge: "PO", name: "Product owner", writing: "the requirements" }]);
    expect(statusLine(start)).toBe("Product owner is writing the requirements.");
    expect(buildDocument([]).status).toBe("running");
  });

  it("gives each agent its own ink and counts what was spent", () => {
    const doc = buildDocument(events);
    expect(doc.members.map((m) => m.badge)).toEqual(["PO", "Ar", "TL", "D1", "D2", "Rv", "QA", "Se", "Re"]);
    expect(inkOf("developer", "developer-1")).toBe("d1");
    expect(inkOf("developer", "developer-2")).toBe("d2");
    expect(inkOf("developer", "developer-3")).toBe("d1");
    expect(inkOf("tech_lead", "tech-lead")).toBe("tl");
    expect(doc.modelCalls).toBe(events.filter((e) => e.type === "model.responded").length);
    expect(doc.tokens).toBeGreaterThan(0);
  });

  it("says plainly why a run stopped", () => {
    const failed = buildDocument([...events.slice(0, 5), { type: "run.finished", status: "escalated", reason: "tests were still failing after 2 fix round(s)", seq: 6, runId: "r", at: "2026-01-01T00:00:00Z" }]);
    expect(statusLine(failed)).toBe("Stopped. Tests were still failing after 2 fix round(s).");
  });
});
