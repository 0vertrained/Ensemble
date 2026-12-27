/**
 * Measures the reviewer instead of trusting it: how many planted defects it
 * catches, and how often it rejects correct code. Uses the engine's own
 * reviewer prompt and the same validation and retries as a real run.
 */
import { AgentRunner } from "../agent.js";
import type { Review } from "../artifacts.js";
import { BudgetTracker } from "../budget.js";
import { reviewCall } from "../calls.js";
import { RunStopped } from "../errors.js";
import { MemoryEventStore, Recorder } from "../events.js";
import type { ModelProvider } from "../provider.js";
import { holding, questionsFor, type ReviewRule } from "../review-rule.js";
import { REVIEWER_CASES, type ReviewerCase } from "./reviewer-cases.js";

export type ReviewerOutcome = "approve" | "request_changes" | "invalid";

export interface ReviewerTrial {
  outcome: ReviewerOutcome;
  /** Matched what the case expected. */
  correct: boolean;
  /** For a caught defect: at least one finding named the planted problem. */
  pinpointed: boolean;
  findings: string[];
}

export interface ReviewerCaseResult {
  id: string;
  title: string;
  expected: ReviewerCase["expected"];
  trials: ReviewerTrial[];
}

export interface ReviewerReport {
  model: string;
  repeats: number;
  defects: { trials: number; caught: number; pinpointed: number };
  clean: { trials: number; falseAlarms: number };
  invalid: number;
  modelCalls: number;
  tokens: number;
  cases: ReviewerCaseResult[];
}

export interface ReviewerCheckOptions {
  provider: ModelProvider;
  model: string;
  repeats?: number;
  cases?: readonly ReviewerCase[];
  onTrial?: (testCase: ReviewerCase, trial: ReviewerTrial) => void;
}

export async function runReviewerCheck(options: ReviewerCheckOptions): Promise<ReviewerReport> {
  const cases = options.cases ?? REVIEWER_CASES;
  const repeats = options.repeats ?? 1;
  const budget = new BudgetTracker({
    maxCostUsd: Number.POSITIVE_INFINITY,
    maxModelCalls: cases.length * repeats * 3,
    maxTokens: Number.POSITIVE_INFINITY,
  });
  const agents = new AgentRunner({
    provider: options.provider,
    recorder: new Recorder("reviewer-check", new MemoryEventStore(), () => new Date()),
    budget,
    models: { fast: options.model, strong: options.model },
    pricing: {},
    schemaRetries: 2,
    lookups: 0,
  });

  const report: ReviewerReport = {
    model: options.model,
    repeats,
    defects: { trials: 0, caught: 0, pinpointed: 0 },
    clean: { trials: 0, falseAlarms: 0 },
    invalid: 0,
    modelCalls: 0,
    tokens: 0,
    cases: [],
  };

  for (const testCase of cases) {
    const result: ReviewerCaseResult = { id: testCase.id, title: testCase.title, expected: testCase.expected, trials: [] };
    for (let i = 0; i < repeats; i++) {
      const trial = await reviewOnce(agents, testCase);
      result.trials.push(trial);
      options.onTrial?.(testCase, trial);

      if (trial.outcome === "invalid") report.invalid += 1;
      if (testCase.expected === "request_changes") {
        report.defects.trials += 1;
        if (trial.outcome === "request_changes") report.defects.caught += 1;
        if (trial.pinpointed) report.defects.pinpointed += 1;
      } else {
        report.clean.trials += 1;
        if (trial.outcome === "request_changes") report.clean.falseAlarms += 1;
      }
    }
    report.cases.push(result);
  }
  report.modelCalls = budget.modelCalls;
  report.tokens = budget.tokensUsed;
  return report;
}

/** The rule a run takes a review by. The cases come without tests, as a developer's change does where QA writes them. */
const AS_IN_A_RUN: ReviewRule = { shown: true };
const isTest = (): boolean => false;

async function reviewOnce(agents: AgentRunner, testCase: ReviewerCase): Promise<ReviewerTrial> {
  try {
    const review = await agents.produce({
      ...reviewCall(testCase.spec, testCase.task, testCase.change),
      subject: testCase.id,
      insist: (r: Review) => questionsFor(r, AS_IN_A_RUN, isTest),
    });
    // As a run takes a review: what it finds and does not show holds nothing up.
    const outcome = holding(review, AS_IN_A_RUN, isTest).length > 0 ? "request_changes" : "approve";
    const findings = review.findings.map((f) => (f.shows === undefined ? f.comment : `${f.comment} (${f.shows})`));
    const signal = testCase.signal;
    return {
      outcome,
      correct: outcome === testCase.expected,
      pinpointed: outcome === "request_changes" && signal !== undefined && findings.some((f) => signal.test(f)),
      findings,
    };
  } catch (error) {
    // A reviewer that cannot produce a valid verdict is a result worth counting, not a crash.
    if (error instanceof RunStopped && error.reason.includes("did not produce a valid")) {
      return { outcome: "invalid", correct: false, pinpointed: false, findings: [error.reason] };
    }
    throw error;
  }
}

export function summarizeReviewerReport(report: ReviewerReport): string {
  const { defects, clean } = report;
  return (
    `Caught ${defects.caught} of ${defects.trials} planted defects (${defects.pinpointed} named the actual problem). ` +
    `False alarms on ${clean.falseAlarms} of ${clean.trials} correct changes.` +
    (report.invalid > 0 ? ` ${report.invalid} review(s) were not valid.` : "")
  );
}
