import { describe, expect, it } from "vitest";
import { computeWaves, planProblems, type Prd, type Task, type TaskPlan } from "../src/index.js";

const prd: Prd = {
  title: "t",
  problem: "p",
  goals: ["g"],
  nonGoals: [],
  constraints: [],
  acceptanceCriteria: [
    { id: "AC-1", statement: "a" },
    { id: "AC-2", statement: "b" },
  ],
  cannotDo: [],
  hasUserInterface: false,
};

const task = (id: string, over: Partial<Task> = {}): Task => ({
  id,
  title: id,
  description: id,
  files: [`src/${id}.ts`],
  dependsOn: [],
  criteria: ["AC-1", "AC-2"],
  ...over,
});

const plan = (...tasks: Task[]): TaskPlan => ({ tasks });

describe("task plans", () => {
  it("groups tasks into waves by dependency", () => {
    const waves = computeWaves(plan(task("T-1"), task("T-2"), task("T-3", { dependsOn: ["T-1", "T-2"] })));
    expect(waves?.map((w) => w.map((t) => t.id))).toEqual([["T-1", "T-2"], ["T-3"]]);
  });

  it("accepts a sound plan", () => {
    expect(planProblems(plan(task("T-1"), task("T-2", { dependsOn: ["T-1"] })), prd)).toEqual([]);
  });

  it("rejects a dependency cycle", () => {
    const cyclic = plan(task("T-1", { dependsOn: ["T-2"] }), task("T-2", { dependsOn: ["T-1"] }));
    expect(computeWaves(cyclic)).toBeNull();
    expect(planProblems(cyclic, prd)).toEqual(["task dependencies contain a cycle"]);
  });

  it("rejects two parallel tasks that own the same file", () => {
    const clash = plan(task("T-1", { files: ["src/a.ts"] }), task("T-2", { files: ["src/a.ts"] }));
    expect(planProblems(clash, prd)[0]).toMatch(/T-1 and T-2 would write src\/a.ts in parallel/);
  });

  it("allows a shared file when one task runs after the other", () => {
    const ordered = plan(task("T-1", { files: ["src/a.ts"] }), task("T-2", { files: ["src/a.ts"], dependsOn: ["T-1"] }));
    expect(planProblems(ordered, prd)).toEqual([]);
  });

  it("rejects a plan that leaves an acceptance criterion uncovered", () => {
    expect(planProblems(plan(task("T-1", { criteria: ["AC-1"] })), prd)).toEqual([
      "no task covers acceptance criterion AC-2",
    ]);
  });

  it("rejects unknown dependencies, unknown criteria and duplicate ids", () => {
    const bad = plan(task("T-1", { dependsOn: ["T-9"], criteria: ["AC-1", "AC-2", "AC-7"] }), task("T-1"));
    expect(planProblems(bad, prd)).toEqual([
      "duplicate task id T-1",
      "T-1 depends on unknown task T-9",
      "T-1 references unknown criterion AC-7",
    ]);
  });
});
