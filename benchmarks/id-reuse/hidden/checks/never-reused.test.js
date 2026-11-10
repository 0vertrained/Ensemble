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

test("removing the newest task does not free its id", () => {
  const store = after("add A", "remove 1");
  assert.equal(run(["add", "B"], store), "Added 2: B");
});

test("ids keep climbing through many removals", () => {
  const store = createStore();
  const seen = new Set();
  for (let i = 0; i < 6; i++) {
    const id = store.add(`task ${i}`).id;
    assert.equal(seen.has(id), false, `id ${id} was given out twice`);
    seen.add(id);
    if (i % 2 === 0) store.remove(id);
  }
});
