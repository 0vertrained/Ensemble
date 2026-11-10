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

test("high and low are labelled, normal is not", () => {
  const store = after("add Milk", "add Rent --priority high", "add Nap --priority low");
  assert.equal(run(["list"], store), "[ ] 2 Rent (high)\n[ ] 1 Milk\n[ ] 3 Nap (low)");
});

test("a done task keeps its label", () => {
  const store = after("add Rent --priority high", "done 1");
  assert.equal(run(["list"], store), "[x] 1 Rent (high)");
});
