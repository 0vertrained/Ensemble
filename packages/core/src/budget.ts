/**
 * Hard limits on a run. An agent loop with no ceiling is a bill with no
 * ceiling, so the engine checks the budget before every model call and stops
 * the run the moment a limit is crossed.
 */
import { RunStopped } from "./errors.js";

export interface BudgetLimits {
  maxCostUsd: number;
  maxModelCalls: number;
  /** Input plus output tokens. The limit that matters on flat-rate plans with no per-token price. */
  maxTokens: number;
}

export interface ModelPrice {
  inputPerMTok: number;
  outputPerMTok: number;
}

export function priceOf(price: ModelPrice | undefined, inputTokens: number, outputTokens: number): number {
  if (price === undefined) return 0;
  return (inputTokens * price.inputPerMTok + outputTokens * price.outputPerMTok) / 1_000_000;
}

/** What a run has spent so far. */
export interface Spent {
  /** Model calls started, whether or not each one came back. */
  calls: number;
  costUsd: number;
  tokens: number;
}

export class BudgetTracker {
  private calls: number;
  private costUsd: number;
  private tokens: number;

  /** `spent` is what the run had used before this process took it up, for a run that is being continued. */
  constructor(
    private readonly limits: BudgetLimits,
    spent: Spent = { calls: 0, costUsd: 0, tokens: 0 },
  ) {
    this.calls = spent.calls;
    this.costUsd = spent.costUsd;
    this.tokens = spent.tokens;
  }

  /** Call before a model request. Throws when the run has no budget left. */
  reserveCall(): void {
    if (this.calls >= this.limits.maxModelCalls) {
      throw new RunStopped("failed", `budget: reached the limit of ${this.limits.maxModelCalls} model calls`, { kind: "budget", limit: "calls" });
    }
    if (this.costUsd >= this.limits.maxCostUsd) {
      throw new RunStopped("failed", `budget: spent $${this.costUsd.toFixed(4)} of $${this.limits.maxCostUsd.toFixed(2)}`, { kind: "budget", limit: "cost" });
    }
    if (this.tokens >= this.limits.maxTokens) {
      throw new RunStopped("failed", `budget: used ${this.tokens} of ${this.limits.maxTokens} tokens`, { kind: "budget", limit: "tokens" });
    }
    this.calls += 1;
  }

  charge(costUsd: number, tokens: number): void {
    this.costUsd += costUsd;
    this.tokens += tokens;
  }

  get tokensUsed(): number {
    return this.tokens;
  }

  get spentUsd(): number {
    return this.costUsd;
  }

  get modelCalls(): number {
    return this.calls;
  }
}
