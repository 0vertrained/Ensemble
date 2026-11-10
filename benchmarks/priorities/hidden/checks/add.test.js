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

test("the flag is not part of the title and the reply is unchanged", () => {
  const store = createStore();
  assert.equal(run(["add", "Pay", "rent", "--priority", "high"], store), "Added 1: Pay rent");
  assert.equal(run(["add", "Nap", "--priority", "low"], store), "Added 2: Nap");
  assert.equal(run(["add", "Call", "Sam"], store), "Added 3: Call Sam");
});

test("an unknown level is an error and adds nothing", () => {
  const store = createStore();
  assert.throws(() => run(["add", "Pay", "rent", "--priority", "urgent"], store));
  assert.equal(run(["list"], store), "No tasks.");
  assert.equal(run(["add", "Next"], store), "Added 1: Next");
});
