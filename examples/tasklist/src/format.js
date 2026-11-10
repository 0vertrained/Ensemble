/** One task as a line of text, for example "[x] 3 Buy milk". */
export function formatTask(task) {
  const box = task.done ? "[x]" : "[ ]";
  return `${box} ${task.id} ${task.title}`;
}

/** Every task on its own line, or a short message when there are none. */
export function formatList(tasks) {
  if (tasks.length === 0) return "No tasks.";
  return tasks.map(formatTask).join("\n");
}
