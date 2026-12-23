/** One task as a line of text, for example "[x] 3 Buy milk (high)". */
export function formatTask(task) {
  const box = task.done ? "[x]" : "[ ]";
  const priorityLabel = (task.priority && task.priority !== "normal") ? ` (${task.priority})` : "";
  return `${box} ${task.id} ${task.title}${priorityLabel}`;
}

/** Every task on its own line, or a short message when there are none. */
export function formatList(tasks) {
  if (tasks.length === 0) return "Nothing to do.";

  const priorityMap = {
    high: 1,
    normal: 2,
    low: 3,
  };

  const sortedTasks = [...tasks].sort((a, b) => {
    const pA = priorityMap[a.priority] || priorityMap.normal;
    const pB = priorityMap[b.priority] || priorityMap.normal;
    return pA - pB;
  });

  return sortedTasks.map(formatTask).join("\n");
}
