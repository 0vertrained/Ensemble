/** One task as a line of text, for example "[x] 3 Buy milk (high)". */
export function formatTask(task) {
  const box = task.done ? "[x]" : "[ ]";
  const priority = (task.priority === "high" || task.priority === "low")
    ? ` (${task.priority})`
    : "";
  return `${box} ${task.id} ${task.title}${priority}`;
}

/** Every task on its own line, or a short message when there are none. */
export function formatList(tasks) {
  if (tasks.length === 0) return "Nothing to do.";
  return tasks.map(formatTask).join("\n");
}
