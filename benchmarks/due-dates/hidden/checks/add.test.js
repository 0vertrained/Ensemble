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

test("the flag is not part of the title", () => {
  const store = createStore();
  assert.equal(run(["add", "Pay", "rent", "--due", "2026-12-01"], store), "Added 1: Pay rent");
  assert.equal(run(["add", "Call", "Sam"], store), "Added 2: Call Sam");
  assert.equal(run(["list"], store), "[ ] 1 Pay rent (due 2026-12-01)\n[ ] 2 Call Sam");
});

test("a leap day is a real date", () => {
  const store = after("add Leap --due 2028-02-29", "done 1");
  assert.equal(run(["list"], store), "[x] 1 Leap (due 2028-02-29)");
});
