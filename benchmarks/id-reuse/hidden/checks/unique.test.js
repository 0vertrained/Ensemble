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

test("the report's own steps", () => {
  const store = after("add A", "add B", "add C", "remove 1");
  assert.equal(run(["add", "D"], store), "Added 4: D");
  run(["done", "3"], store);
  assert.equal(run(["list"], store), "[ ] 2 B\n[x] 3 C\n[ ] 4 D");
});
