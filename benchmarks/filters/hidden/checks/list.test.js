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

test("open and done split the list", () => {
  const store = after("add A", "add B", "add C", "done 2");
  assert.equal(run(["list", "--open"], store), "[ ] 1 A\n[ ] 3 C");
  assert.equal(run(["list", "--done"], store), "[x] 2 B");
  assert.equal(run(["list"], store), "[ ] 1 A\n[x] 2 B\n[ ] 3 C");
});

test("says so when the filter matches nothing", () => {
  const store = after("add A");
  assert.equal(run(["list", "--done"], store), "No tasks.");
  assert.equal(run(["list", "--open"], createStore()), "No tasks.");
});
