/** An in-memory list of tasks. Ids start at 1 and are never reused. */
export function createStore() {
  const tasks = [];
  let nextId = 1;

  function find(id) {
    const task = tasks.find((t) => t.id === id);
    if (!task) throw new Error(`No task with id ${id}`);
    return task;
  }

  return {
    add(title, priority = "normal") {
      const trimmed = String(title ?? "").trim();
      if (trimmed === "") throw new Error("A task needs a title");
      const task = { id: nextId++, title: trimmed, priority, done: false };
      tasks.push(task);
      return { ...task };
    },

    complete(id) {
      const task = find(id);
      task.done = true;
      return { ...task };
    },

    remove(id) {
      const task = find(id);
      tasks.splice(tasks.indexOf(task), 1);
    },

    /** 
     * Copies of every task, sorted by priority (high, then normal, then low),
     * maintaining chronological order within each level.
     */
    all() {
      const weights = { high: 0, normal: 1, low: 2 };
      // Map to include index to guarantee stable sort across environments
      return tasks
        .map((task, index) => ({ task, index }))
        .sort((a, b) => {
          const weightDiff = weights[a.task.priority] - weights[b.task.priority];
          if (weightDiff !== 0) return weightDiff;
          return a.index - b.index;
        })
        .map(({ task }) => ({ ...task }));
    },
  };
}