/**
 * What each screen makes of a run that brought tests the project already had up to date. The replies are
 * scripted; the files, the desks and every run of the tests are real.
 */
import { describe, expect, it } from "vitest";
import type { RunEvent } from "@ensemble/core";
import { CART_IN_EUROS, COUNT, OUTDATED, STEADFAST, UPDATE, eurosScript, runEuros, smallEurosScript } from "../../core/test/euros.js";
import { buildDocument, kindWords, statusLine, testsThePlanChanges } from "../src/model/document.js";
import { LOG_CHARS, buildMonitor } from "../src/monitor/model.js";

const loose = { ...UPDATE, edits: [{ path: "test/cart.test.js", find: "assert.equal(total(ITEMS), 600);", replace: "assert.ok(total(ITEMS));" }] };
const finding = { severity: "major", file: "test/cart.test.js", comment: "Say what the total is." };
const stands = [{ file: "test/cart.test.js", test: COUNT, why: "How many there are is still a number." }];
type Files = { files: { path: string; content: string }[] };

/** Named in the design. The harness sends QA's first version back, the reviewer its second, and the third lands. */
const foreseen = (
  await runEuros({
    ...eurosScript([OUTDATED, { ...OUTDATED, tests: [COUNT], why: "It counts." }]),
    test_update: [{ ...loose, stands }, { ...UPDATE, stands }, { ...UPDATE, stands }],
    "review:tests": [{ verdict: "request_changes", findings: [finding] }, { verdict: "approve", findings: [] }],
  })
).events;
/** Named by the tech lead once the tests had failed on the code. */
const found = (await runEuros({ ...eurosScript([]), ...STEADFAST, defect_report: [{ outdated: [OUTDATED] }] })).events;
/** A small job whose developer was not given the file: the tech lead and QA were called in after all. */
const small = (
  await runEuros(
    {
      ...smallEurosScript({ outdated: [], tests: ["test/euros.test.js"] }),
      "change_set:T-1": [{ taskId: "T-1", summary: "total returns euros, with its tests", files: [...(eurosScript()["change_set:T-1"]?.[0] as Files).files, ...(eurosScript()["test_suite"]?.[1] as Files).files, { path: "src/cart.js", content: CART_IN_EUROS }] }],
      defect_report: [{ outdated: [OUTDATED] }],
      test_update: [UPDATE],
    },
    { config: { team: "sized" } },
  )
).events;
/** The log up to the first event that is so, and that one. */
const upTo = (events: readonly RunEvent[], so: (event: RunEvent) => boolean, more = 0): RunEvent[] => {
  const at = events.findIndex(so);
  expect(at).toBeGreaterThan(-1);
  return events.slice(0, at + 1 + more);
};
const nth = (n: number, so: (event: RunEvent) => boolean): ((event: RunEvent) => boolean) => {
  let seen = 0;
  return (event) => so(event) && ++seen === n;
};

describe("tests the project had, brought up to date, in the case file", () => {
  it("lists before the plan is approved which ones a yes opens for change, and why", () => {
    const waiting = buildDocument(upTo(foreseen, (e) => e.type === "approval.requested"));
    expect(waiting.status).toBe("awaiting_approval");
    expect(testsThePlanChanges(waiting)).toEqual([OUTDATED, { ...OUTDATED, tests: [COUNT], why: "It counts." }]);
    // Nothing has been done about them yet.
    expect(waiting.updates).toEqual([]);
    // On a team without QA nobody would change them, whatever a design says.
    const without = foreseen.map((e) => (e.type === "run.started" ? { ...e, without: ["qa" as const] } : e));
    expect(testsThePlanChanges(buildDocument(without))).toEqual([]);
    // A model wrote the design and a log can hold anything. Only what has the shape is kept.
    const odd = (said: unknown) => testsThePlanChanges(buildDocument(foreseen.map((e) => (e.type === "artifact.accepted" && e.kind === "architecture" ? { ...e, artifact: { ...(e.artifact as object), outdated: said } } : e))));
    for (const said of [undefined, null, "all", { file: "x" }, [null, 7, {}, { file: "a" }, { tests: ["b"] }]]) expect(odd(said)).toEqual([]);
    expect(odd([{ file: "a.test.js", tests: ["b", 7] }])).toEqual([{ file: "a.test.js", tests: ["b"], criterion: "", why: "" }]);
  });

  it("keeps each version QA wrote, what the harness found, who sent it back and what the reviewer said", () => {
    const doc = buildDocument(foreseen);
    expect(doc.updates).toHaveLength(1);
    const [update] = doc.updates;
    expect(update).toMatchObject({ by: "architect", state: "landed" });
    expect(update?.drafts.map((d) => [d.n, d.verdict, d.sentBackBy, d.trials.map((t) => `${t.file} ${t.found}`), d.findings.length])).toEqual([
      [1, "sent_back", "harness", ["test/cart.test.js passes"], 0],
      [2, "sent_back", "reviewer", ["test/cart.test.js fails"], 1],
      [3, "approved", undefined, ["test/cart.test.js fails"], 0],
    ]);
    expect(update?.drafts[2]).toMatchObject({ changed: UPDATE.changed, stands, deletes: [] });
    expect(doc.testsChanged).toBe(1);
    expect(statusLine(doc)).toBe("Finished. Every check passed. One test file you already had was changed for it.");
    // A draft of code that was tried while the test waited says which file ran as it was.
    expect(doc.tasks.map((t) => t.drafts.map((d) => d.trial?.asBefore))).toEqual([[["test/cart.test.js"]], [undefined]]);
  });

  it("keeps which test files a trial was run without, and what a changed one was tried with", () => {
    const events = foreseen.map((e): RunEvent =>
      e.type === "update.tried"
        ? { ...e, along: ["test/helpers.js"] }
        : e.type !== "trial.ran"
          ? e
          : e.taskId === "T-1"
            ? { ...e, asBefore: [], leftOut: ["test/cart.test.js"] }
            : { ...e, unfinished: ["test/cart.test.js"] },
    );
    const doc = buildDocument(events);
    expect(doc.tasks.map((t) => t.drafts.map((d) => [d.trial?.asBefore, d.trial?.leftOut, d.trial?.unfinished]))).toEqual([[[undefined, ["test/cart.test.js"], undefined]], [[undefined, undefined, ["test/cart.test.js"]]]]);
    expect(doc.updates[0]?.drafts.flatMap((d) => d.trials.map((t) => t.along))).toEqual([["test/helpers.js"], ["test/helpers.js"], ["test/helpers.js"]]);
    expect(buildDocument(foreseen).updates[0]?.drafts[0]?.trials[0]).not.toHaveProperty("along");
  });

  it("says at each moment where it stands, in plain words", () => {
    const at = (so: (event: RunEvent) => boolean, more = 0) => buildDocument(upTo(foreseen, so, more));
    const writing = at((e) => e.type === "agent.called" && e.kind === "test_update");
    expect(writing.updates[0]?.state).toBe("writing");
    expect(writing.updates[0]?.named).toHaveLength(2);
    expect(statusLine(writing)).toBe("QA is writing the change to the project's own tests.");
    const tried = at((e) => e.type === "artifact.accepted" && e.kind === "test_update");
    expect(tried.updates[0]?.state).toBe("in_trial");
    expect(statusLine(tried)).toBe("The harness is trying the changed tests on the project as it was.");
    expect(at((e) => e.type === "rework.requested").updates[0]?.state).toBe("reworking");
    const reviewed = at((e) => e.type === "agent.called" && e.kind === "review" && e.subject === "tests");
    expect(reviewed.updates[0]?.state).toBe("in_review");
    expect(statusLine(reviewed)).toBe("Reviewer is writing a review of the change to the project's own tests.");
    expect(kindWords("review", "T-1")).toBe("a review for T-1");
    // The tasks are not touched by any of it: they are named like tasks and "tests" is none.
    expect(reviewed.tasks.every((t) => t.state === "waiting" && t.drafts.length === 0)).toBe(true);
    const landed = at((e) => e.type === "files.written");
    expect(landed.updates[0]?.state).toBe("landed");
    expect(landed.tasks.every((t) => t.state === "waiting")).toBe(true);
  });

  it("says that the tech lead named them where it was found once the tests had failed", () => {
    const doc = buildDocument(found);
    expect(doc.triage).toMatchObject([{ defects: [], outdated: [OUTDATED] }]);
    expect(doc.updates).toMatchObject([{ by: "tech_lead", state: "landed", named: [OUTDATED] }]);
    // It stands between the test run that failed and the one that passed, which is where the page shows it.
    expect(doc.testRuns.map((r) => r.passed)).toEqual([false, true]);
    expect(doc.updates[0]?.seq).toBeGreaterThan(doc.testRuns[0]?.seq ?? Infinity);
    expect(doc.updates[0]?.seq).toBeLessThan(doc.testRuns[1]?.seq ?? 0);
    expect(testsThePlanChanges(doc)).toEqual([]);
  });

  it("says that QA left them as they are, where it found nothing to contradict them", () => {
    const events = upTo(foreseen, (e) => e.type === "artifact.accepted" && e.kind === "test_update").map((e) =>
      e.type === "artifact.accepted" && e.kind === "test_update" ? { ...e, artifact: { edits: [], deletes: [], changed: [], stands } } : e,
    );
    expect(buildDocument(events).updates).toMatchObject([{ state: "left", drafts: [{ stands, changed: [] }] }]);
  });

  it("reads a log from before there was any of this", () => {
    const older = found.flatMap((e): RunEvent[] => {
      if (e.type === "update.tried" || (e.type === "artifact.accepted" && e.kind === "test_update") || (e.type === "agent.called" && e.kind === "test_update")) return [];
      if (e.type !== "artifact.accepted") return [e];
      const { outdated: _, ...artifact } = e.artifact as Record<string, unknown>;
      return [{ ...e, artifact }];
    });
    const doc = buildDocument(older);
    expect(doc.updates).toEqual([]);
    expect(doc.triage.map((t) => t.outdated)).toEqual([[]]);
    expect(testsThePlanChanges(doc)).toEqual([]);
  });
});

describe("tests the project had, brought up to date, on the phone monitor", () => {
  const seat = (events: readonly RunEvent[], id: string) => buildMonitor(events).seats.find((one) => one.id === id);

  it("shows QA at it and the reviewer reading it, without counting it as a task", () => {
    expect(seat(upTo(foreseen, (e) => e.type === "agent.called" && e.kind === "test_update"), "qa")).toMatchObject({ state: "work", task: "Bringing tests you had up to date.", next: "Reviewer checks it" });
    const reading = upTo(foreseen, (e) => e.type === "agent.called" && e.kind === "review" && e.subject === "tests");
    expect(seat(reading, "reviewer")).toMatchObject({ state: "work", task: "Reviewing the change to tests you had.", now: 0, tot: 2 });
    const passed = upTo(foreseen, (e) => e.type === "gate.evaluated" && e.gate === "review" && e.subject === "tests" && e.passed);
    expect(seat(passed, "reviewer")).toMatchObject({ now: 0, tot: 2 });
    expect(seat(foreseen, "reviewer")?.task).toBe("Passed 2 changes.");
  });

  it("tells in QA's log what the harness found and who sent it back, in lines that fit", () => {
    const log = seat(upTo(foreseen, nth(2, (e) => e.type === "rework.requested")), "qa")?.log.map((line) => line.t) ?? [];
    expect(log).toContain("$ try cart.test.js on old code");
    expect(log).toContain("[fail] passes there as well");
    expect(log).toContain("[fail] update back from trial");
    expect(log).toContain("[ok] fails there, as it should");
    expect(log).toContain("[fail] update back from review");
    expect(log.every((line) => line.length <= LOG_CHARS && !line.endsWith(".."))).toBe(true);
  });

  it("lights the seats of a small job's tech lead and QA once they are called in, and not before", () => {
    const before = upTo(small, (e) => e.type === "command.ran");
    for (const id of ["tech-lead", "qa"]) expect(seat(before, id)?.present).toBe(false);
    const judging = upTo(small, (e) => e.type === "agent.called" && e.kind === "defect_report");
    expect(seat(judging, "tech-lead")).toMatchObject({ present: true, state: "work", task: "Judging why the tests failed." });
    expect(seat(small, "tech-lead")).toMatchObject({ present: true, state: "done", task: "Judged why the tests failed." });
    expect(seat(small, "qa")).toMatchObject({ present: true, state: "done", task: "Brought tests you had up to date." });
    // A small job that needed neither leaves both seats unlit to the end.
    expect(seat(small.filter((e) => !("agent" in e) || (e.agent !== "tech-lead" && e.agent !== "qa")), "qa")?.present).toBe(false);
  });
});
