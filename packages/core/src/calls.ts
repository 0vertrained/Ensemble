/**
 * Agent calls that are built in more than one place. The engine and the
 * evals both import from here, so an eval always measures the exact prompt
 * the engine sends.
 */
import type { AgentCall, ContextSection } from "./agent.js";
import type { Architecture, ChangeSet, DesignSpec, FileWrite, Prd, Task } from "./artifacts.js";

export interface Spec {
  prd: Prd;
  architecture: Architecture;
  design?: DesignSpec | undefined;
}

export const json = (value: unknown): string => JSON.stringify(value, null, 2);

export const renderFiles = (files: readonly FileWrite[]): string =>
  files.map((f) => `### ${f.path}\n\`\`\`\n${f.content}\n\`\`\``).join("\n\n");

export function specSections(spec: Spec): ContextSection[] {
  const sections: ContextSection[] = [
    { title: "Requirements (PRD)", body: json(spec.prd) },
    { title: "Architecture", body: json(spec.architecture) },
  ];
  if (spec.design) sections.push({ title: "Design spec", body: json(spec.design) });
  return sections;
}

export function reviewCall(
  spec: Spec,
  task: Task,
  change: ChangeSet,
  otherTasks: readonly Task[] = [],
): AgentCall<"review"> {
  const context: ContextSection[] = [...specSections(spec), { title: "The task under review", body: json(task) }];
  if (otherTasks.length > 0) {
    // Without this the reviewer holds one task responsible for the whole PRD and sends it back for work it does not own.
    context.push({
      title: "Other tasks (not under review)",
      body: json(otherTasks.map((t) => ({ id: t.id, title: t.title, files: t.files, criteria: t.criteria }))),
    });
  }
  context.push({ title: "The change under review", body: renderFiles(change.files), untrusted: true });
  return {
    role: "reviewer",
    agent: "reviewer",
    kind: "review",
    subject: task.id,
    instructions:
      `Review the change for task ${task.id} against the acceptance criteria it serves (${task.criteria.join(", ")}) ` +
      `and the architecture's contracts. Judge only this task's scope: work that belongs to another task is not ` +
      `missing from this one, so do not ask for it.`,
    context,
  };
}
