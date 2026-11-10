export const PRIORITIES = ["high", "normal", "low"];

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
      if (!PRIORITIES.includes(priority)) throw new Error(`Unknown priority: ${priority}`);
      const task = { id: nextId++, title: trimmed, done: false, priority };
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

    /** Copies of every task, in the order they were added. */
    all() {
      return tasks.map((t) => ({ ...t }));
    },
  };
}
