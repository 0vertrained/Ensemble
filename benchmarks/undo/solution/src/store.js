/** An in-memory list of tasks. Ids start at 1 and are never reused. */
export function createStore() {
  const tasks = [];
  let nextId = 1;
  /** One entry for each add, done or remove, newest last. */
  const history = [];

  function find(id) {
    const task = tasks.find((t) => t.id === id);
    if (!task) throw new Error(`No task with id ${id}`);
    return task;
  }

  return {
    add(title) {
      const trimmed = String(title ?? "").trim();
      if (trimmed === "") throw new Error("A task needs a title");
      const task = { id: nextId++, title: trimmed, done: false };
      tasks.push(task);
      history.push({ command: "add", id: task.id });
      return { ...task };
    },

    complete(id) {
      const task = find(id);
      history.push({ command: "done", id, wasDone: task.done });
      task.done = true;
      return { ...task };
    },

    remove(id) {
      const task = find(id);
      const index = tasks.indexOf(task);
      tasks.splice(index, 1);
      history.push({ command: "remove", id, task, index });
    },

    /** Reverse the newest add, done or remove. Returns what was reversed, or null when there is nothing. */
    undo() {
      const last = history.pop();
      if (!last) return null;
      if (last.command === "add") tasks.splice(tasks.findIndex((t) => t.id === last.id), 1);
      else if (last.command === "done") find(last.id).done = last.wasDone;
      else tasks.splice(last.index, 0, last.task);
      return { command: last.command, id: last.id };
    },

    /** Copies of every task, in the order they were added. */
    all() {
      return tasks.map((t) => ({ ...t }));
    },
  };
}
