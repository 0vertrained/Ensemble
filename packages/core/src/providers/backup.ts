/**
 * A backup for a model that does not answer. A model service fails in ways the harness cannot prevent: it is
 * overloaded, it times out, a key runs out of credit. Without a backup, one call that fails for good ends the
 * run it belongs to. With one, the same request goes to the next model in line, and the run goes on.
 *
 * A model that failed is left alone for a while. The service behind it has already been asked several times by
 * then, with waits between, and a model that goes quiet is only given up on after minutes: paying that again on
 * every call would turn one outage into an afternoon. So the calls that follow go straight to the backup, and
 * the first model is tried again once it has rested.
 */
import type { ModelProvider, ModelRequest, ModelResponse } from "../provider.js";

export interface BackupOptions {
  /** The models to turn to, in order, when the one asked for does not answer. Read at each call, so a change takes hold at once. */
  backups: () => readonly string[];
  /** How long a model that failed is left alone before it is asked again. */
  restMs?: number;
  now?: () => number;
}

/** How long a model that did not answer is left alone, unless told otherwise. */
export const REST_MS = 5 * 60_000;

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class BackedProvider implements ModelProvider {
  readonly name: string;
  private readonly restMs: number;
  private readonly now: () => number;
  /** When each model that failed may be asked again. */
  private readonly resting = new Map<string, number>();

  constructor(
    private readonly inner: ModelProvider,
    private readonly options: BackupOptions,
  ) {
    this.name = inner.name;
    this.restMs = options.restMs ?? REST_MS;
    this.now = options.now ?? Date.now;
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    const line = [...new Set([request.model, ...this.options.backups()])];
    // The ones that have not just failed first. When every one has, they are all asked anyway, in their order:
    // a model that may be down is a better bet than no model.
    const rested = line.filter((model) => (this.resting.get(model) ?? 0) <= this.now());
    const order = rested.length === 0 ? line : rested;

    const failures: string[] = [];
    for (const [at, model] of order.entries()) {
      let shown = false;
      try {
        const reply = await this.inner.complete({
          ...request,
          model,
          ...(request.onText === undefined
            ? {}
            : {
                onText: (chunk: string) => {
                  shown = true;
                  request.onText?.(chunk);
                },
              }),
        });
        this.resting.delete(model);
        // Said only where it differs from what was asked, so a reply with no model on it is from the one asked.
        return model === request.model ? reply : { ...reply, model: reply.model ?? model };
      } catch (error) {
        // A run that is over wants no reply from any model.
        if (request.signal?.aborted === true) throw error;
        this.resting.set(model, this.now() + this.restMs);
        failures.push(reason(error));
        const next = order[at + 1];
        if (next === undefined) break;
        // What was shown of the reply belongs to a model that will not finish it.
        if (shown) request.onRestart?.();
        request.onSwitch?.({ from: model, to: next, why: reason(error) });
      }
    }
    if (failures.length <= 1) throw new Error(failures[0] ?? "no model was asked");
    throw new Error(`${failures[0]}. ${failures.length === 2 ? "The backup did not answer either" : "The backups did not answer either"}: ${failures.slice(1).join("; ")}`);
  }
}
