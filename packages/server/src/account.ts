/**
 * What the model account says about itself: the dollars used today and
 * what is left to spend.
 *
 * Ollama bills per token and reports both through its API (GET /api/usage
 * and GET /api/balance). The app's own count of tokens is exact and
 * immediate, but it covers only this app; these figures are the account's
 * own, so they also count what a GitHub workflow or another tool spent with
 * the same account. They arrive with a delay, which is why the token limit
 * stays as the first line and this is the second.
 *
 * Both endpoints allow ten requests a minute for the whole account, so the
 * figures are read at most once a minute and kept in between.
 *
 * A model service without these addresses, such as Ollama running on this
 * machine, has no account to ask. It is asked once and then left alone.
 */

export interface AccountView {
  /** Dollars used since local midnight, as the model service reports them. */
  todayUsd: number;
  /** What is left of the credit the plan includes, out of how much, and when it starts again. */
  included?: { leftUsd: number; ofUsd: number; until: string };
  /** What is left of credit bought on top of the plan. */
  purchasedUsd?: number;
  /** An older plan has no dollar figures: it says how much of a session and of a week is left. */
  legacy?: { sessionLeftPercent: number; weeklyLeftPercent: number };
  /** When these figures were read. */
  readAt: string;
}

export interface AccountReading {
  /** The newest figures there are. Absent when none could ever be read. */
  view?: AccountView;
  /** Why the newest read failed, in words for a person. Absent when it worked. */
  problem?: string;
}

export interface AccountOptions {
  /** Where the model service is. */
  base: () => string;
  key: () => string | undefined;
  fetch?: typeof fetch;
  now?: () => Date;
  /** The least time between two reads. */
  refreshMs?: number;
}

/** The service answered that it has no such address: it is not one that keeps accounts. */
class NoAccount extends Error {}

const number = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

interface Balance {
  included?: { leftUsd: number; ofUsd: number; until: string };
  purchasedUsd?: number;
  legacy?: { sessionLeftPercent: number; weeklyLeftPercent: number };
}

/** One figure that is read, kept, and read again when it is old enough. */
class Kept<T> {
  value: T | undefined;
  problem: string | undefined;
  private triedAt = Number.NEGATIVE_INFINITY;
  private reading: Promise<void> | undefined;

  /** Start a read if the last try is at least `maxAgeMs` old. Returns the read under way, if there is one. */
  renew(now: number, maxAgeMs: number, read: () => Promise<T>): Promise<void> | undefined {
    if (this.reading === undefined && now - this.triedAt >= maxAgeMs) {
      this.triedAt = now;
      this.reading = read()
        .then(
          (value) => {
            this.value = value;
            this.problem = undefined;
          },
          (error: unknown) => {
            if (error instanceof NoAccount) throw error;
            this.problem = `Ollama's figures could not be read just now (${error instanceof Error && !/abort|timeout/i.test(error.name) ? error.message : "no answer in time"}).`;
          },
        )
        .finally(() => {
          this.reading = undefined;
        });
    }
    return this.reading;
  }

  forget(): void {
    this.value = undefined;
    this.problem = undefined;
    this.triedAt = Number.NEGATIVE_INFINITY;
  }
}

export class OllamaAccount {
  private readonly spent = new Kept<{ todayUsd: number; readAt: string }>();
  private readonly balance = new Kept<Balance>();
  private keyInUse: string | undefined;
  /** The key for which the service said it has no such addresses. */
  private absentFor: string | undefined;

  constructor(private readonly options: AccountOptions) {}

  private get now(): Date {
    return (this.options.now ?? (() => new Date()))();
  }

  private async get(route: string, key: string): Promise<unknown> {
    const response = await (this.options.fetch ?? fetch)(`${this.options.base().replace(/\/+$/, "")}${route}`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 404) throw new NoAccount();
      throw new Error(response.status === 401 || response.status === 403 ? "the model service did not accept the key" : `the model service answered ${response.status}`);
    }
    return response.json();
  }

  private async readSpent(key: string): Promise<{ todayUsd: number; readAt: string }> {
    const usage = (await this.get("/api/usage?range=24h", key)) as { buckets?: { until?: string; usage_usd?: number }[] };
    const midnight = new Date(this.now);
    midnight.setHours(0, 0, 0, 0);
    // Hourly buckets in UTC. One that ends after local midnight counts as today's, which errs on the side of
    // counting too much where a time zone is not a whole number of hours from UTC.
    const todayUsd = (usage.buckets ?? []).reduce((sum, b) => (Date.parse(b.until ?? "") > midnight.getTime() ? sum + (number(b.usage_usd) ?? 0) : sum), 0);
    return { todayUsd: Math.round(todayUsd * 10_000) / 10_000, readAt: this.now.toISOString() };
  }

  private async readBalance(key: string): Promise<Balance> {
    const balance = (await this.get("/api/balance", key)) as {
      included?: { balance_usd?: number; allowance_usd?: number; period?: { until?: string }; session?: { remaining_percent?: number }; weekly?: { remaining_percent?: number } };
      purchased?: { balance_usd?: number };
    };
    const included = balance.included ?? {};
    const leftUsd = number(included.balance_usd);
    const session = number(included.session?.remaining_percent);
    const weekly = number(included.weekly?.remaining_percent);
    const purchasedUsd = number(balance.purchased?.balance_usd);
    return {
      ...(leftUsd === undefined ? {} : { included: { leftUsd, ofUsd: number(included.allowance_usd) ?? leftUsd, until: included.period?.until ?? "" } }),
      ...(purchasedUsd === undefined ? {} : { purchasedUsd }),
      ...(leftUsd === undefined && (session !== undefined || weekly !== undefined) ? { legacy: { sessionLeftPercent: session ?? 100, weeklyLeftPercent: weekly ?? 100 } } : {}),
    };
  }

  /**
   * The account's figures. A page gets the kept ones at once, renewed behind it at most once a minute. A limit
   * is checked with `fresh`, which waits for what was used today to be read again if it is over fifteen seconds
   * old. That keeps well inside the ten requests a minute the service allows the whole account.
   */
  async read(options: { fresh?: boolean } = {}): Promise<AccountReading | null> {
    const key = this.options.key();
    if (key === undefined || this.absentFor === key) return null;
    if (this.keyInUse !== key) {
      this.keyInUse = key;
      this.spent.forget();
      this.balance.forget();
    }
    const refreshMs = this.options.refreshMs ?? 60_000;
    const now = this.now.getTime();
    const never = this.spent.value === undefined;
    const absent = (error: unknown): void => {
      if (!(error instanceof NoAccount)) throw error;
      this.absentFor = key;
    };
    const spent = this.spent.renew(now, options.fresh === true ? Math.min(refreshMs, 15_000) : refreshMs, () => this.readSpent(key))?.catch(absent);
    const balance = this.balance.renew(now, refreshMs, () => this.readBalance(key))?.catch(absent);
    if (options.fresh === true || never) await spent;
    if (never) await balance;
    if (this.absentFor === key) return null;
    const problem = this.spent.problem ?? this.balance.problem;
    return {
      ...(this.spent.value === undefined ? {} : { view: { ...this.spent.value, ...(this.balance.value ?? {}) } }),
      ...(problem === undefined ? {} : { problem }),
    };
  }
}
