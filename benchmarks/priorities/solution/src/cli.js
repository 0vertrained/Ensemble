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
      const flag = rest.indexOf("--priority");
      const title = (flag === -1 ? rest : rest.slice(0, flag)).join(" ");
      const task = flag === -1 ? store.add(title) : store.add(title, rest[flag + 1]);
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
