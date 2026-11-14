/**
 * What a person can do about a run that stopped short, worked out from what the server says about it.
 *
 * The box on a run's page, the row in the list of runs and the keys on the phone monitor all ask the same
 * question, so they ask it here.
 */
import type { RunSummary } from "../data.js";

type Standing = Pick<RunSummary, "status" | "live" | "canContinue" | "canRestart" | "whyNotContinue" | "whyNotRestart">;

export interface StopChoices {
  canContinue: boolean;
  canRestart: boolean;
  /** One sentence for each thing that cannot be done, in the server's words, for showing beside the keys that are there. */
  says: string[];
  /** The run cannot be started over as it was, so the way to do it over is a new run. */
  newRun: boolean;
}

/**
 * The choices for a run that stopped short, or undefined when there is nothing to choose: the server has not
 * said yet, the run is going, or it finished.
 */
export function stopChoices(run: Standing | undefined): StopChoices | undefined {
  if (run === undefined || run.live || run.status === "succeeded" || run.status === "running" || run.status === "awaiting_approval") return undefined;
  const says: string[] = [];
  // A plan that was sent back says so itself, where the plan is. Saying again that it cannot be continued adds nothing.
  if (!run.canContinue && run.whyNotContinue !== undefined && run.status !== "rejected") says.push(run.whyNotContinue);
  if (!run.canRestart && run.whyNotRestart !== undefined) says.push(run.whyNotRestart);
  return { canContinue: run.canContinue, canRestart: run.canRestart, says, newRun: !run.canRestart };
}

/** What the list of runs says under a run that stopped short, or undefined for a run with nothing to say. */
export function stoppedLine(run: Standing): string | undefined {
  const choices = stopChoices(run);
  if (choices === undefined || run.status === "rejected") return undefined;
  if (choices.canContinue) return "Can be continued";
  if (choices.canRestart) return "Can be started again";
  return undefined;
}
