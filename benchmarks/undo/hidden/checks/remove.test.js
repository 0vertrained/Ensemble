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

test("a task removed from the middle goes back to the middle", () => {
  const store = after("add A", "add B", "add C", "done 2", "remove 2");
  assert.equal(run(["list"], store), "[ ] 1 A\n[ ] 3 C");
  assert.equal(run(["undo"], store), "Undid remove 2");
  assert.equal(run(["list"], store), "[ ] 1 A\n[x] 2 B\n[ ] 3 C");
});

test("a task removed from the front goes back to the front", () => {
  const store = after("add A", "add B", "remove 1");
  run(["undo"], store);
  assert.equal(run(["list"], store), "[ ] 1 A\n[ ] 2 B");
});
