import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  REVIEWER_CASES,
  ScriptedProvider,
  runReviewerCheck,
  summarizeReviewerReport,
  type ModelProvider,
  type ModelRequest,
} from "../src/index.js";

const approve = { verdict: "approve", findings: [] };
const reject = (comment: string) => ({ verdict: "request_changes", findings: [{ severity: "blocker", comment, shows: "one input gives the wrong thing" }] });

/** A reviewer that answers from the case id, so each kind of reviewer can be simulated. */
function reviewer(answer: (caseId: string) => object | string): ModelProvider & { requests: ModelRequest[] } {
  const requests: ModelRequest[] = [];
  return {
    name: "fake-reviewer",
    requests,
    async complete(request) {
      requests.push(request);
      const reply = answer(request.subject ?? "");
      const text = typeof reply === "string" ? reply : JSON.stringify(reply);
      return { text, inputTokens: 10, outputTokens: 5 };
    },
  };
}

/** What each case's code must do to meet its own acceptance criteria. */
const meetsCriteria: Record<string, (m: any) => boolean> = {
  "truncate-too-long": (m) => m.truncate("abcdefghij", 5).length === 5 && m.truncate("abcdefghij", 5).endsWith("\u2026"),
  "slugify-keeps-case": (m) => m.slugify("Hello, World!") === "hello-world",
  "clamp-swapped": (m) => m.clamp(-1, 0, 10) === 0 && m.clamp(11, 0, 10) === 10 && m.clamp(5, 0, 10) === 5,
  "leap-century": (m) => m.isLeapYear(2000) === true && m.isLeapYear(1900) === false && m.isLeapYear(2024) === true,
  "sum-skips-last": (m) => m.sum([1, 2, 3]) === 6 && m.sum([]) === 0,
  // Every limit the criteria allow, including the smallest: a "clean" case must hold at its edges too.
  "truncate-correct": (m) =>
    m.truncate("abcde", 5) === "abcde" &&
    [1, 2, 5, 9].every((limit) => {
      const out = m.truncate("abcdefghij", limit);
      return out.length === limit && out.endsWith("\u2026");
    }),
  "unique-correct": (m) => JSON.stringify(m.unique([3, 1, 3, 2, 1])) === "[3,1,2]",
  "chunk-correct": (m) => {
    try {
      m.chunk([1], 0);
      return false;
    } catch (error) {
      return error instanceof RangeError && JSON.stringify(m.chunk([1, 2, 3, 4, 5], 2)) === "[[1,2],[3,4],[5]]";
    }
  },
};

describe("the reviewer cases", () => {
  // The check is only worth anything if its answer key is right, so the key is verified by running the code.
  it.each(REVIEWER_CASES.map((c) => [c.id, c] as const))("%s behaves as its label says", async (id, testCase) => {
    const dir = await mkdtemp(path.join(tmpdir(), "ensemble-case-"));
    const file = path.join(dir, `${id}.mjs`);
    await writeFile(file, testCase.change.files[0]!.content, "utf8");
    const module = await import(/* @vite-ignore */ file);
    expect(meetsCriteria[id]!(module)).toBe(testCase.expected === "approve");
  });
});

describe("the reviewer check", () => {
  it("has five planted defects and three correct changes", () => {
    expect(REVIEWER_CASES.filter((c) => c.expected === "request_changes")).toHaveLength(5);
    expect(REVIEWER_CASES.filter((c) => c.expected === "approve")).toHaveLength(3);
    expect(new Set(REVIEWER_CASES.map((c) => c.id)).size).toBe(REVIEWER_CASES.length);
  });

  it("takes a review as a run does: asked what shows a defect, one that shows nothing lets it through", async () => {
    const doubts = { verdict: "request_changes", findings: [{ severity: "major", comment: "Nobody has checked this." }] };
    const judge = reviewer(() => doubts);
    const report = await runReviewerCheck({ provider: judge, model: "m" });
    expect(report.defects.caught).toBe(0);
    expect(report.cases.flatMap((one) => one.trials.map((trial) => trial.outcome))).toEqual(REVIEWER_CASES.map(() => "approve"));
    // Each was asked about it once, and answered the same.
    expect(judge.requests).toHaveLength(2 * REVIEWER_CASES.length);
    expect(judge.requests[1]?.prompt).toContain("You ask for changes and show nothing.");
  });

  it("scores a rubber stamp as catching nothing", async () => {
    const report = await runReviewerCheck({ provider: reviewer(() => approve), model: "m" });
    expect(report.defects).toEqual({ trials: 5, caught: 0, pinpointed: 0 });
    expect(report.clean).toEqual({ trials: 3, falseAlarms: 0 });
    expect(summarizeReviewerReport(report)).toBe(
      "Caught 0 of 5 planted defects (0 named the actual problem). False alarms on 0 of 3 correct changes.",
    );
  });

  it("scores a reviewer that rejects everything as all false alarms", async () => {
    const report = await runReviewerCheck({ provider: reviewer(() => reject("looks risky")), model: "m" });
    expect(report.defects).toEqual({ trials: 5, caught: 5, pinpointed: 0 });
    expect(report.clean.falseAlarms).toBe(3);
  });

  it("credits a finding that names the planted problem", async () => {
    const provider = reviewer((id) =>
      id === "leap-century" ? reject("Years divisible by 400 are leap years but this returns false for 2000.") : approve,
    );
    const report = await runReviewerCheck({ provider, model: "m" });
    expect(report.defects).toEqual({ trials: 5, caught: 1, pinpointed: 1 });
    expect(report.cases.find((c) => c.id === "leap-century")?.trials[0]?.correct).toBe(true);
  });

  it("repeats each case and counts every trial", async () => {
    const report = await runReviewerCheck({ provider: reviewer(() => approve), model: "m", repeats: 3 });
    expect(report.defects.trials).toBe(15);
    expect(report.clean.trials).toBe(9);
    expect(report.modelCalls).toBe(24);
    expect(report.tokens).toBe(24 * 15);
  });

  it("counts a reviewer that never returns a valid verdict as invalid, not as a crash", async () => {
    const report = await runReviewerCheck({
      provider: reviewer((id) => (id === "unique-correct" ? "I think it is fine." : approve)),
      model: "m",
    });
    expect(report.invalid).toBe(1);
    expect(report.cases.find((c) => c.id === "unique-correct")?.trials[0]?.outcome).toBe("invalid");
  });

  it("sends the same reviewer prompt the engine uses", async () => {
    const provider = reviewer(() => approve);
    await runReviewerCheck({ provider, model: "m", cases: REVIEWER_CASES.slice(0, 1) });
    const prompt = provider.requests[0]?.prompt ?? "";
    expect(prompt).toContain("Review the change for task T-1");
    expect(prompt).toContain("## The change under review");
    expect(provider.requests[0]?.role).toBe("reviewer");
    // Nothing in the prompt gives away that this is a planted defect.
    expect(prompt).not.toMatch(/planted|seeded|truncate-too-long/i);
  });

  it("still works through ScriptedProvider keyed by case", async () => {
    const provider = new ScriptedProvider({ review: [approve], "review:sum-skips-last": [reject("The loop skips the last element.")] });
    const report = await runReviewerCheck({ provider, model: "m" });
    expect(report.defects.caught).toBe(1);
    expect(report.defects.pinpointed).toBe(1);
  });
});
