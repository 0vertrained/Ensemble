import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "../src/cli.js";
import { createStore } from "../src/store.js";

test("add, done and list work together", () => {
  const store = createStore();
  assert.equal(run(["add", "Buy", "milk"], store), "Added 1: Buy milk");
  assert.equal(run(["add", "Call Sam"], store), "Added 2: Call Sam");
  assert.equal(run(["done", "1"], store), "Completed 1");
  assert.equal(run(["list"], store), "[x] 1 Buy milk\n[ ] 2 Call Sam");
});

test("list says so when there is nothing to show", () => {
  assert.equal(run(["list"], createStore()), "Nothing to do.");
});

test("remove deletes a task", () => {
  const store = createStore();
  run(["add", "Buy milk"], store);
  assert.equal(run(["remove", "1"], store), "Removed 1");
  assert.equal(run(["list"], store), "Nothing to do.");
});

test("a bad id or an unknown command is an error", () => {
  const store = createStore();
  assert.throws(() => run(["done", "abc"], store), /Not a task id: abc/);
  assert.throws(() => run(["explode"], store), /Unknown command: explode/);
});
