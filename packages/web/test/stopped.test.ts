import { describe, expect, it } from "vitest";
import { stopChoices, stoppedLine } from "../src/model/stopped.js";

const run = (more: Partial<Parameters<typeof stoppedLine>[0]> = {}): Parameters<typeof stoppedLine>[0] => ({ status: "failed", live: false, canContinue: true, canRestart: true, ...more });
const KEPT_BEFORE = "This run was kept before the app could pick a run up where it stopped. It can be read here, and not continued.";
const USE_NEW_RUN = "To start this run over, use New run: it was started before the app kept what a run is started with.";

describe("what can be done about a run that stopped short", () => {
  it("is both things, with nothing to explain, for a run that can be picked up or started over", () => {
    expect(stopChoices(run())).toEqual({ canContinue: true, canRestart: true, says: [], newRun: false });
    expect(stoppedLine(run())).toBe("Can be continued");
    expect(stoppedLine(run({ status: "interrupted" }))).toBe("Can be continued");
    expect(stoppedLine(run({ status: "escalated" }))).toBe("Can be continued");
  });

  it("says why, in the server's words, for each thing that cannot be done", () => {
    expect(stopChoices(run({ canContinue: false, whyNotContinue: KEPT_BEFORE }))).toEqual({ canContinue: false, canRestart: true, says: [KEPT_BEFORE], newRun: false });
    expect(stoppedLine(run({ canContinue: false, whyNotContinue: KEPT_BEFORE }))).toBe("Can be started again");
    // Nothing can be done to the run itself: both reasons are given, and the way on is a new run.
    const neither = run({ canContinue: false, canRestart: false, whyNotContinue: KEPT_BEFORE, whyNotRestart: USE_NEW_RUN });
    expect(stopChoices(neither)).toEqual({ canContinue: false, canRestart: false, says: [KEPT_BEFORE, USE_NEW_RUN], newRun: true });
    expect(stoppedLine(neither)).toBeUndefined();
    // It can go on, and starting it over takes the form: the one reason is given beside the key.
    expect(stopChoices(run({ canRestart: false, whyNotRestart: USE_NEW_RUN }))).toEqual({ canContinue: true, canRestart: false, says: [USE_NEW_RUN], newRun: true });
  });

  it("does not say twice that a plan was sent back", () => {
    const back = run({ status: "rejected", canContinue: false, whyNotContinue: "This run ended when its plan was sent back. Start it again for a new plan." });
    expect(stopChoices(back)).toEqual({ canContinue: false, canRestart: true, says: [], newRun: false });
    // The list already says "Sent back" at the start of the row.
    expect(stoppedLine(back)).toBeUndefined();
  });

  it("is nothing for a run that is going, has finished, or that the server has not described", () => {
    expect(stopChoices(undefined)).toBeUndefined();
    expect(stopChoices(run({ status: "succeeded", canContinue: false, canRestart: false }))).toBeUndefined();
    expect(stopChoices(run({ status: "running", live: true, canContinue: false, canRestart: false }))).toBeUndefined();
    // A run that was just told to go on is going, whatever its log still ends with.
    expect(stopChoices(run({ status: "failed", live: true }))).toBeUndefined();
    expect(stoppedLine(run({ status: "succeeded", canContinue: false, canRestart: false }))).toBeUndefined();
  });
});
