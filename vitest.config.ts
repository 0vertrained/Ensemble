import { defineConfig } from "vitest/config";

export default defineConfig({
  // Desks are off unless a test turns them on: a trial runs the project's tests twice more for every task, and
  // the tests that are about something else would take minutes longer and read differently from one machine to
  // the next. The tests about desks say so in their configuration.
  //
  // The whole team works on every job unless a test says otherwise: the scripts the tests play are written for
  // every role, and the tests about a team sized to its job say so in their configuration.
  test: { include: ["packages/*/test/**/*.test.ts"], testTimeout: 30_000, env: { ENSEMBLE_DESKS: "off", ENSEMBLE_TEAM: "whole" } },
});
