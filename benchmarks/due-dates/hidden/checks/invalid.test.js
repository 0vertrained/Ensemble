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

for (const bad of ["2026-02-30", "2026-13-01", "2026-1-5", "tomorrow", "2027-02-29", "01-12-2026"]) {
  test(`${bad} is refused and nothing is added`, () => {
    const store = createStore();
    assert.throws(() => run(["add", "Pay", "rent", "--due", bad], store));
    assert.equal(run(["list"], store), "No tasks.");
  });
}
