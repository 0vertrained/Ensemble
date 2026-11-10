import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "../src/cli.js";
import { createStore } from "../src/store.js";

/** A store with these commands already run against it. */
function after(...commands) {
  const store = createStore();
  for (const command of commands) run(command.split(" "), store);
  return store;
}

test("the task is not done again", () => {
  const store = after("add A", "add B", "done 1");
  assert.equal(run(["undo"], store), "Undid done 1");
  assert.equal(run(["list"], store), "[ ] 1 A\n[ ] 2 B");
});
