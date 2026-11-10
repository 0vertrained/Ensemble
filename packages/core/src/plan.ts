/**
 * Deterministic checks on a task plan. These run in code, not in a model:
 * a plan with a cycle or two developers writing the same file at once is
 * rejected before a single line is implemented.
 */
import type { Prd, Task, TaskPlan } from "./artifacts.js";

/**
 * Group tasks into waves. Every task in a wave has all of its dependencies
 * in earlier waves, so a wave can run in parallel.
 * Returns null when the dependency graph has a cycle or a dangling edge.
 */
export function computeWaves(plan: TaskPlan): Task[][] | null {
  const remaining = new Map(plan.tasks.map((t) => [t.id, t]));
  const done = new Set<string>();
  const waves: Task[][] = [];
  while (remaining.size > 0) {
    const ready = [...remaining.values()].filter((t) => t.dependsOn.every((d) => done.has(d)));
    if (ready.length === 0) return null;
    for (const t of ready) remaining.delete(t.id);
    for (const t of ready) done.add(t.id);
    waves.push(ready);
  }
  return waves;
}

/** Every reason this plan cannot be executed. Empty means the plan is sound. */
export function planProblems(plan: TaskPlan, prd: Prd): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const t of plan.tasks) {
    if (ids.has(t.id)) problems.push(`duplicate task id ${t.id}`);
    ids.add(t.id);
  }
  for (const t of plan.tasks) {
    for (const d of t.dependsOn) {
      if (d === t.id) problems.push(`${t.id} depends on itself`);
      else if (!ids.has(d)) problems.push(`${t.id} depends on unknown task ${d}`);
    }
  }

  const known = new Set(prd.acceptanceCriteria.map((c) => c.id));
  const covered = new Set<string>();
  for (const t of plan.tasks) {
    for (const c of t.criteria) {
      if (known.has(c)) covered.add(c);
      else problems.push(`${t.id} references unknown criterion ${c}`);
    }
  }
  for (const c of known) {
    if (!covered.has(c)) problems.push(`no task covers acceptance criterion ${c}`);
  }

  if (problems.length > 0) return problems;

  const waves = computeWaves(plan);
  if (waves === null) return ["task dependencies contain a cycle"];

  // Two tasks may share a file only when one runs strictly after the other.
  for (const wave of waves) {
    const owner = new Map<string, string>();
    for (const t of wave) {
      for (const f of t.files) {
        const other = owner.get(f);
        if (other !== undefined) {
          problems.push(
            `${other} and ${t.id} would write ${f} in parallel; add a dependency between them or split the file`,
          );
        }
        owner.set(f, t.id);
      }
    }
  }
  return problems;
}
