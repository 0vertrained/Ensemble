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

test("high, then normal, then low", () => {
  const store = after("add Milk", "add Nap --priority low", "add Rent --priority high", "add Sam");
  const titles = run(["list"], store).split("\n").map((line) => line.split(" ")[3]);
  assert.deepEqual(titles, ["Rent", "Milk", "Sam", "Nap"]);
});

test("the order added is kept within a level", () => {
  const store = after("add A --priority high", "add B --priority low", "add C --priority high", "add D --priority low", "add E", "add F");
  const ids = run(["list"], store).split("\n").map((line) => line.split(" ")[2]);
  assert.deepEqual(ids, ["1", "3", "5", "6", "2", "4"]);
});
