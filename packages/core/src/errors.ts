import type { RunStatus } from "./events.js";

/**
 * Thrown anywhere inside a run to end it with a definite status.
 * "escalated" means the team could not finish within its limits and a human
 * has to decide; "failed" means the harness itself could not continue.
 */
export class RunStopped extends Error {
  constructor(
    readonly status: Exclude<RunStatus, "succeeded">,
    readonly reason: string,
  ) {
    super(reason);
    this.name = "RunStopped";
  }
}
