/**
 * Agent calls that are built in more than one place. The engine and the
 * evals both import from here, so an eval measures the same instructions
 * the engine sends. The engine adds repository tools on top when a run
 * starts in an existing repository; the evals review standalone changes.
 */
import type { AgentCall, ContextSection } from "./agent.js";
import type { Architecture, Change, DesignSpec, FileWrite, Prd, Task } from "./artifacts.js";
import { renderChange } from "./diff.js";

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
  change: Pick<Change, "files">,
  otherTasks: readonly Task[] = [],
  options: {
    /** The run started in a repository that already had code. */
    inRepository?: boolean;
    /** What the task's files held before the task began. Files listed here are shown as diffs. */
    before?: ReadonlyMap<string, string>;
  } = {},
): AgentCall<"review"> {
  const before = options.before ?? new Map<string, string>();
  const hasDiff = change.files.some((f) => before.has(f.path));
  const context: ContextSection[] = [...specSections(spec), { title: "The task under review", body: json(task) }];
  if (otherTasks.length > 0) {
    // Without this the reviewer holds one task responsible for the whole PRD and sends it back for work it does not own.
    context.push({
      title: "Other tasks (not under review)",
      body: json(otherTasks.map((t) => ({ id: t.id, title: t.title, files: t.files, criteria: t.criteria }))),
    });
  }
  context.push({ title: "The change under review", body: renderChange(change.files, before), untrusted: true });
  return {
    role: "reviewer",
    agent: "reviewer",
    kind: "review",
    subject: task.id,
    instructions:
      `Review the change for task ${task.id} against the acceptance criteria it serves (${task.criteria.join(", ")}) ` +
      `and the architecture's contracts. Judge only this task's scope: work that belongs to another task is not ` +
      `missing from this one, so do not ask for it.` +
      (hasDiff
        ? ` Files that already existed are shown as a diff: lines starting with - were removed and lines ` +
          `starting with + were added.`
        : "") +
      (options.inRepository === true
        ? ` The change has not been applied yet, so the repository still holds the code as it was before it. ` +
          `Read the code around the change when you need to know how it is used.`
        : ""),
    context,
  };
}
