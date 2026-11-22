import { describe, expect, it } from "vitest";
import type { RunEvent } from "@ensemble/core";
import { describe as line } from "../src/format.js";

const started = (more: object = {}): RunEvent =>
  ({ type: "run.started", request: { title: "Add codes", body: "" }, developers: 2, seq: 1, runId: "r", at: "2026-11-21T00:00:00.000Z", ...more }) as RunEvent;

describe("a run's first line on the command line", () => {
  it("says who did the work: the team, one agent alone, Aider, or the team without some of its roles", () => {
    expect(line(started())).toBe('RUN    "Add codes" with 2 developers');
    expect(line(started({ alone: true }))).toBe('RUN    "Add codes" with one agent alone');
    expect(line(started({ developers: 1, harness: "aider" }))).toBe('RUN    "Add codes" with Aider');
    expect(line(started({ without: ["reviewer"] }))).toBe('RUN    "Add codes" with 2 developers, without its code reviewer');
    expect(line(started({ without: ["tech_lead", "qa", "release"] }))).toBe('RUN    "Add codes" with 2 developers, without its tech lead, QA engineer and release engineer');
  });
});
