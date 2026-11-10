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
      const task = store.add(rest.join(" "));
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
    case "list": {
      if (rest.length > 1 || (rest.length === 1 && rest[0] !== "--open" && rest[0] !== "--done")) {
        throw new Error(`Unknown option for list: ${rest.join(" ")}`);
      }
      const wanted = rest[0];
      return formatList(store.all().filter((t) => wanted === undefined || t.done === (wanted === "--done")));
    }
    case "find": {
      const text = rest.join(" ").trim().toLowerCase();
      if (text === "") throw new Error("find needs some text to look for");
      return formatList(store.all().filter((t) => t.title.toLowerCase().includes(text)));
    }
    default:
      throw new Error(`Unknown command: ${command ?? "(none)"}`);
  }
}

function parseId(text) {
  const id = Number(text);
  if (!Number.isInteger(id) || id < 1) throw new Error(`Not a task id: ${text}`);
  return id;
}
