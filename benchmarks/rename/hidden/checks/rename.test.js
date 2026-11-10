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

test("replies with the id and the new title", () => {
  const store = after("add Buy milk", "add Call Sam");
  assert.equal(run(["rename", "2", "Call", "Sam", "back"], store), "Renamed 2: Call Sam back");
  assert.equal(run(["list"], store), "[ ] 1 Buy milk\n[ ] 2 Call Sam back");
});

test("keeps the done mark and the position", () => {
  const store = after("add A", "add B", "add C", "done 2");
  run(["rename", "2", "Bee"], store);
  assert.equal(run(["list"], store), "[ ] 1 A\n[x] 2 Bee\n[ ] 3 C");
});

test("trims the new title", () => {
  const store = after("add A");
  assert.equal(run(["rename", "1", "  Spaced  "], store), "Renamed 1: Spaced");
});
