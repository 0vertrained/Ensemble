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

test("an id that does not exist", () => {
  const store = after("add A");
  assert.throws(() => run(["rename", "7", "B"], store), /No task with id 7/);
  assert.equal(run(["list"], store), "[ ] 1 A");
});

test("something that is not an id", () => {
  const store = after("add A");
  assert.throws(() => run(["rename", "abc", "B"], store), /Not a task id: abc/);
});

test("an empty title leaves the task as it was", () => {
  const store = after("add A");
  assert.throws(() => run(["rename", "1"], store));
  assert.throws(() => run(["rename", "1", "   "], store));
  assert.equal(run(["list"], store), "[ ] 1 A");
});
