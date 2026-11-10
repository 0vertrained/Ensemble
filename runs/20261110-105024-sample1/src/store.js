/** An in-memory list of tasks. Ids start at 1 and are never reused. */
export function createStore() {
  const tasks = [];
  let nextId = 1;

  const PRIORITY_WEIGHTS = {
    high: 0,
    normal: 1,
    low: 2,
  };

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
     * Copies of every task, sorted by priority (High > Normal > Low),
     * then by original sequence.
     */
    getTasks() {
      return [...tasks]
        .sort((a, b) => {
          const weightA = PRIORITY_WEIGHTS[a.priority] ?? 1;
          const weightB = PRIORITY_WEIGHTS[b.priority] ?? 1;
          return weightA - weightB || a.id - b.id;
        })
        .map((t) => ({ ...t }));
    },

    all() {
      return this.getTasks();
    },
  };
}