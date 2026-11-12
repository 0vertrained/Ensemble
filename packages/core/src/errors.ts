import type { EndCause, RunStatus } from "./events.js";

/**
 * Thrown anywhere inside a run to end it with a definite status.
 * "escalated" means the team could not finish within its limits and a human
 * has to decide; "failed" means the harness itself could not continue.
 * `why` says which of those it was in a form code can act on, so that a
 * run a person continues is given back the one thing that ended it.
 */
export class RunStopped extends Error {
  constructor(
    readonly status: Exclude<RunStatus, "succeeded">,
    readonly reason: string,
    readonly why?: EndCause,
  ) {
    super(reason);
    this.name = "RunStopped";
  }
}
