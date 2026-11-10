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

export function reviewCall(spec: Spec, task: Task, change: ChangeSet): AgentCall<"review"> {
  return {
    role: "reviewer",
    agent: "reviewer",
    kind: "review",
    subject: task.id,
    instructions: `Review the change for task ${task.id} against the acceptance criteria it serves and the architecture's contracts.`,
    context: [
      ...specSections(spec),
      { title: "The task", body: json(task) },
      { title: "The change under review", body: renderFiles(change.files), untrusted: true },
    ],
  };
}
