import { describe, expect, it } from "vitest";
import type { RunEvent } from "@ensemble/core";
import { describe as line } from "../src/format.js";

const event = (more: object): RunEvent => ({ seq: 1, runId: "r", at: "2026-11-21T00:00:00.000Z", ...more }) as RunEvent;

describe("tests the project had, on the command line", () => {
  it("says which file was tried where nothing else has changed, and what that shows", () => {
    const tried = { type: "update.tried", file: "test/cart.test.js", round: 1, command: "node --test", exitCode: 1, timedOut: false, durationMs: 340, outputTail: "" };
    expect(line(event(tried))).toBe("  TRIED  test/cart.test.js as QA changed it, on the project as it was: `node --test` -> exit 1 in 340 ms (as it should)");
    expect(line(event({ ...tried, exitCode: 0 }))).toMatch(/exit 0 in 340 ms \(it shows nothing new\)$/);
    expect(line(event({ ...tried, exitCode: null, timedOut: true }))).toMatch(/exit null in 340 ms$/);
    const trial = { type: "trial.ran", taskId: "T-1", agent: "developer-1", round: 1, command: "node --test", exitCode: 0, timedOut: false, durationMs: 90, outputTail: "", before: "passed" };
    expect(line(event(trial))).toMatch(/\(passed before the change\)$/);
    expect(line(event({ ...trial, asBefore: ["test/cart.test.js"] }))).toMatch(/\(passed before the change, with test\/cart\.test\.js as before the run\)$/);
    expect(line(event({ ...trial, leftOut: ["test/cart.test.js"] }))).toMatch(/\(passed before the change, without test\/cart\.test\.js, which waits for another task\)$/);
    expect(line(event({ ...trial, exitCode: 1, before: "failed", unfinished: ["test/cart.test.js"] }))).toMatch(/exit 1 in 90 ms \(failed before the change, and test\/cart\.test\.js waits for another task\)$/);
    expect(line(event({ ...trial, exitCode: 1, onlyOwn: ["test/codes.test.js"] }))).toMatch(/exit 1 in 90 ms \(passed before the change, and fails only for its own test files: test\/codes\.test\.js\)$/);
  });

  it("says so where the plan waits and where the run ends", () => {
    expect(line(event({ type: "approval.requested", gate: "plan", outdated: 1 }))).toBe("  WAITING for your approval of the plan. It changes tests the project has, in one file");
    expect(line(event({ type: "approval.requested", gate: "plan", cannotDo: 1, outdated: 2 }))).toBe("  WAITING for your approval of the plan. The team says it cannot do one thing that was asked for. It changes tests the project has, in 2 files");
    expect(line(event({ type: "run.finished", status: "succeeded", testsChanged: 1 }))).toBe("DONE   succeeded, with one test file the project had changed for it");
    expect(line(event({ type: "run.finished", status: "succeeded" }))).toBe("DONE   succeeded");
    expect(line(event({ type: "run.finished", status: "succeeded", remarks: 1 }))).toBe("DONE   succeeded, with one remark of the reviewer's to judge");
    expect(line(event({ type: "run.finished", status: "succeeded", testsChanged: 1, remarks: 3 }))).toBe("DONE   succeeded, with one test file the project had changed for it, with 3 remarks of the reviewer's to judge");
  });
});

describe("what an agent looked at, on the command line", () => {
  it("says what it asked for, and what the harness showed it by itself", () => {
    const used = (tool: string, target: string, ok = true) => line(event({ type: "tool.used", role: "architect", agent: "architect", tool, target, ok, chars: 10 }));
    expect(used("find_code", "where a price is rounded", false)).toBe("  architect searched the code for where a price is rounded (nothing shown)");
    expect(used("find_tests", "the 2 tests nearest to the design")).toBe("  architect was shown the 2 tests nearest to the design");
  });
});

const started = (more: object = {}): RunEvent =>
  ({ type: "run.started", request: { title: "Add codes", body: "" }, developers: 2, seq: 1, runId: "r", at: "2026-11-21T00:00:00.000Z", ...more }) as RunEvent;

describe("a run's first line on the command line", () => {
  it("says who did the work: the team, one agent alone, Aider, or the team without some of its roles", () => {
    expect(line(started())).toBe('RUN    "Add codes" with 2 developers');
    expect(line(started({ alone: true }))).toBe('RUN    "Add codes" with one agent alone');
    expect(line(started({ first: true }))).toBe('RUN    "Add codes" with one agent first');
    expect(line(started({ developers: 1, harness: "aider" }))).toBe('RUN    "Add codes" with Aider');
    expect(line(started({ without: ["reviewer"] }))).toBe('RUN    "Add codes" with 2 developers, without its code reviewer');
    expect(line(started({ without: ["tech_lead", "qa", "release"] }))).toBe('RUN    "Add codes" with 2 developers, without its tech lead, QA engineer and release engineer');
  });
});

describe("who has the job, on the command line", () => {
  it("says that one agent has it, that it did it, and that it went to the team and why", () => {
    expect(line(event({ type: "stage.started", stage: "one_agent" }))).toBe("STAGE  one agent");
    expect(line(event({ type: "team.sized", size: "one", by: "harness", why: "its change had 13 lines in 2 files when it landed, tests not counted" }))).toBe(
      "TEAM   a job for one agent and a reviewer: its change had 13 lines in 2 files when it landed, tests not counted (counted by the harness)",
    );
    expect(line(event({ type: "handed.over", by: "agent", why: "It needs a screen." }))).toBe("TEAM   takes over from the one agent, which says: It needs a screen.");
    expect(line(event({ type: "handed.over", by: "harness", why: "its reviewer still asked for changes after 3 rounds" }))).toBe("TEAM   takes over from the one agent: its reviewer still asked for changes after 3 rounds");
  });
});
