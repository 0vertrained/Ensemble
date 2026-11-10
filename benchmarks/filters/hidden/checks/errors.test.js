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

test("list refuses an argument it does not know", () => {
  const store = after("add A");
  assert.throws(() => run(["list", "--all"], store));
  assert.throws(() => run(["list", "open"], store));
});

test("find needs some text", () => {
  assert.throws(() => run(["find"], after("add A")));
});
