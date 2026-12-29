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

  it("says where the work has the project's tests started another way, and how they end started as before", () => {
    const start = [{ path: "package.json", said: "had `test: node --test`, and has `test: true` now" }];
    const ended = (exitCode: number) => ({ exitCode, timedOut: false, durationMs: 80, outputTail: "" });
    const trial = { type: "trial.ran", taskId: "T-2", agent: "developer-1", round: 1, command: "npm test", exitCode: 0, timedOut: false, durationMs: 90, outputTail: "", before: "passed", start };
    expect(line(event(trial))).toMatch(/\(passed before the change, and starts the project's tests another way: package\.json had `test: node --test`, and has `test: true` now\)$/);
    expect(line(event({ ...trial, oldStart: ended(1) }))).toMatch(/now; started as before they end with exit 1\)$/);
    const ran = { type: "command.ran", command: "npm test", exitCode: 0, timedOut: false, durationMs: 90, outputTail: "", sandbox: "bubblewrap", start };
    expect(line(event({ ...ran, oldStart: ended(0) }))).toBe("  RAN `npm test` -> exit 0 in 90 ms (isolated); started as before they end with exit 0");
    expect(line(event(ran))).toBe("  RAN `npm test` -> exit 0 in 90 ms (isolated)");
    const finished = (before?: "passed" | "failed") => line(event({ type: "run.finished", status: "succeeded", start: { altered: start, ...(before === undefined ? {} : { before }) } }));
    const how = "DONE   succeeded, with the project's tests started another way than before: package.json had `test: node --test`, and has `test: true` now";
    expect(finished()).toBe(how);
    expect(finished("passed")).toBe(`${how}. Started as before, they pass as well`);
    expect(finished("failed")).toBe(`${how}. Started as before, they fail`);
    // What earlier work altered is not this change's doing, and of many files only some are named.
    expect(line(event({ ...trial, start: start.map((one) => ({ ...one, landed: true })) }))).toContain("(passed before the change, with the project's tests started another way by earlier work: package.json had");
    const many = Array.from({ length: 9 }, (_, i) => ({ path: `p${i}/package.json`, said: "no longer has `test: a`" }));
    expect(line(event({ type: "run.finished", status: "succeeded", start: { altered: many } }))).toMatch(/p5\/package\.json no longer has `test: a`; and 3 more$/);
  });

  it("says where tests that the work brings are never run", () => {
    const unrun = { files: ["spec/a.test.js", "spec/b.test.js"] };
    const ran = { exitCode: 0, timedOut: false, durationMs: 90, outputTail: "", unrun };
    const said = "The tests that this work brings in spec/a.test.js, spec/b.test.js are never run by the test command";
    expect(line(event({ type: "trial.ran", taskId: "T-2", agent: "developer-1", round: 1, command: "npm test", ...ran, before: "passed" }))).toBe(`  TRIED  T-2 at a desk: \`npm test\` -> exit 0 in 90 ms (passed before the change. ${said})`);
    expect(line(event({ type: "command.ran", command: "npm test", ...ran }))).toBe(`  RAN \`npm test\` -> exit 0 in 90 ms. ${said}`);
    expect(line(event({ type: "run.finished", status: "succeeded", unrun }))).toBe(`DONE   succeeded. ${said}`);
  });

  it("says whether tests that the work brings pass without it", () => {
    const files = ["spec/a.test.js"];
    const [ran, held] = [{ type: "command.ran", command: "npm test", exitCode: 0, timedOut: false, durationMs: 90, outputTail: "" }, { files, exitCode: 1, outputTail: "not ok" }];
    expect(line(event({ ...ran, unrun: { files, passes: true } }))).toBe("  RAN `npm test` -> exit 0 in 90 ms. The tests that this work brings in spec/a.test.js pass without it as well");
    expect(line(event({ ...ran, oldCode: held }))).toBe("  RAN `npm test` -> exit 0 in 90 ms. At least one of the tests that this work brings in spec/a.test.js fails without it, as it should be");
    expect(line(event({ type: "draft.kept", taskId: "T-2", agent: "developer-1", draft: 1, why: "the tests fail with what came after it" }))).toBe("  KEPT   T-2 goes on as draft 1 had it, which had passed: the tests fail with what came after it");
    expect(line(event({ ...ran, type: "trial.ran", taskId: "T-2", agent: "developer-1", round: 1, before: "passed", oldCode: held }))).toContain("(passed before the change. At least one of the tests that this work brings in spec/a.test.js fails without it, as it should be)");
  });

  it("says how many of the tests the project had are run, where that is not all, or one that fails does not count", () => {
    const [fewer, unfelt, all] = [{ had: 12, runs: 10 }, { had: 12, runs: 12, unfelt: "test/a.test.js" }, { had: 12, runs: 12 }];
    const ran = { exitCode: 0, timedOut: false, durationMs: 90, outputTail: "" };
    const trial = (more: object) => line(event({ type: "trial.ran", taskId: "T-2", agent: "developer-1", round: 1, command: "npm test", ...ran, before: "passed", ...more }));
    expect(trial({ still: fewer, lost: true })).toMatch(/ms \(passed before the change\. Of the 12 tests the project had, 10 are still run\)$/);
    expect(trial({ still: all })).toMatch(/ms \(passed before the change\)$/);
    expect(line(event({ type: "command.ran", command: "npm test", ...ran, still: unfelt }))).toBe(
      "  RAN `npm test` -> exit 0 in 90 ms. All 12 tests the project had are still run, and one that fails does not count any more. The harness made one in test/a.test.js fail on purpose, and the test command passed all the same",
    );
    const start = [{ path: "package.json", said: "no longer has `test: a`" }];
    const finished = (more: object) => line(event({ type: "run.finished", status: "succeeded", start: { altered: start, ...more } }));
    expect(finished({ still: fewer, before: "passed" })).toBe("DONE   succeeded, with the project's tests started another way than before: package.json no longer has `test: a`. Started as before, they pass as well. Of the 12 tests the project had, 10 are still run");
    expect(finished({ altered: [], still: fewer })).toBe("DONE   succeeded, and not all of the project's tests count with it. Of the 12 tests the project had, 10 are still run");
    // Where they fail the old way, and all of them are run the new way and count, that hides nothing.
    expect(finished({ before: "needed" })).toMatch(/no longer has `test: a`\. Started as before, the command fails, which hides none of them$/);
    expect(trial({ start, oldStart: { ...ran, exitCode: 1 }, startNeeded: true, still: all })).toMatch(/; started as before they end with exit 1, which hides none of them\)$/);
    expect(trial({ still: { ...all, short: { files: ["test/a.test.js"], had: 4, runs: 3 } }, lost: true })).toMatch(/\. Of the 4 tests in a file that this work changes, 3 are run\. It is test\/a\.test\.js\)$/);
  });

  it("says that an agent ran a command, and whether it failed or was not run", () => {
    const used = (ok: boolean, chars: number) => line(event({ type: "tool.used", role: "reviewer", agent: "reviewer", tool: "run", target: "node try.mjs", ok, chars }));
    expect(used(true, 10)).toBe("  reviewer ran node try.mjs");
    expect(used(false, 10)).toBe("  reviewer ran node try.mjs (it failed)");
    expect(used(false, 0)).toBe("  reviewer ran node try.mjs (nothing shown)");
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
