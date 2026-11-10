import { formatList } from "./format.js";

/**
 * Run one command against a store and return the text to print.
 *
 *   add <title...>   add a task
 *   done <id>        mark a task as done
 *   remove <id>      delete a task
 *   list             show every task
 */
export function run(args, store) {
  const [command, ...rest] = args;
  switch (command) {
    case "add": {
      const priorityIndex = rest.indexOf("--priority");
      let priority = "normal";
      let titleArgs = rest;

      if (priorityIndex !== -1) {
        const value = rest[priorityIndex + 1];
        const allowed = ["low", "normal", "high"];
        if (!value || !allowed.includes(value)) {
          throw new Error(`Invalid priority: ${value ?? "(missing)"}`);
        }
        priority = value;
        // Remove the --priority flag and its value from the title
        titleArgs = [
          ...rest.slice(0, priorityIndex),
          ...rest.slice(priorityIndex + 2),
        ];
      }

      const task = store.add(titleArgs.join(" "), priority);
      return `Added ${task.id}: ${task.title}`;
    }
    case "done": {
      const task = store.complete(parseId(rest[0]));
      return `Completed ${task.id}`;
    }
    case "remove": {
      const id = parseId(rest[0]);
      store.remove(id);
      return `Removed ${id}`;
    }
    case "list":
      return formatList(store.all());
    default:
      throw new Error(`Unknown command: ${command ?? "(none)"}`);
  }
}

function parseId(text) {
  const id = Number(text);
  if (!Number.isInteger(id) || id < 1) throw new Error(`Not a task id: ${text}`);
  return id;
}
