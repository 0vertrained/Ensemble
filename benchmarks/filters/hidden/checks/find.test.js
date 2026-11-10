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

test("ignores case and keeps list order", () => {
  const store = after("add Buy milk", "add Call Sam", "add MILK the cow", "done 3");
  assert.equal(run(["find", "milk"], store), "[ ] 1 Buy milk\n[x] 3 MILK the cow");
  assert.equal(run(["find", "SAM"], store), "[ ] 2 Call Sam");
});

test("several words are one phrase", () => {
  const store = after("add Buy oat milk", "add Buy milk and oats");
  assert.equal(run(["find", "oat", "milk"], store), "[ ] 1 Buy oat milk");
});

test("says so when nothing matches", () => {
  assert.equal(run(["find", "zebra"], after("add Buy milk")), "No tasks.");
});
