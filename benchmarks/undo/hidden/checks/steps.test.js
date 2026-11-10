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

test("each undo steps one command further back", () => {
  const store = after("add A", "add B", "done 1", "remove 2");
  assert.equal(run(["undo"], store), "Undid remove 2");
  assert.equal(run(["undo"], store), "Undid done 1");
  assert.equal(run(["undo"], store), "Undid add 2");
  assert.equal(run(["list"], store), "[ ] 1 A");
  assert.equal(run(["undo"], store), "Undid add 1");
  assert.equal(run(["undo"], store), "Nothing to undo.");
  assert.equal(run(["list"], store), "No tasks.");
});

test("nothing to undo on a new store", () => {
  assert.equal(run(["undo"], createStore()), "Nothing to undo.");
});

test("a failed command and list are not reversed", () => {
  const store = after("add A");
  assert.throws(() => run(["done", "9"], store));
  run(["list"], store);
  assert.equal(run(["undo"], store), "Undid add 1");
});
