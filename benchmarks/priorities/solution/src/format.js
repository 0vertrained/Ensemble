import { PRIORITIES } from "./store.js";

/** One task as a line of text, for example "[x] 3 Buy milk". */
export function formatTask(task) {
  const box = task.done ? "[x]" : "[ ]";
  const label = task.priority && task.priority !== "normal" ? ` (${task.priority})` : "";
  return `${box} ${task.id} ${task.title}${label}`;
}

/** Every task on its own line, or a short message when there are none. */
export function formatList(tasks) {
  if (tasks.length === 0) return "No tasks.";
  const rank = (task) => PRIORITIES.indexOf(task.priority ?? "normal");
  return [...tasks].sort((a, b) => rank(a) - rank(b)).map(formatTask).join("\n");
}
