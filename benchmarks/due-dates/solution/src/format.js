/** One task as a line of text, for example "[x] 3 Buy milk". */
export function formatTask(task) {
  const box = task.done ? "[x]" : "[ ]";
  const due = task.due ? ` (due ${task.due})` : "";
  return `${box} ${task.id} ${task.title}${due}`;
}

/** Every task on its own line, or a short message when there are none. */
export function formatList(tasks) {
  if (tasks.length === 0) return "No tasks.";
  return tasks.map(formatTask).join("\n");
}
