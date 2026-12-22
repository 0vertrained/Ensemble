import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "../src/cli.js";
import { createStore } from "../src/store.js";

test("AC-2: add command with valid priorities", () => {
  const store = createStore();
  
  run(["add", "Task High", "--priority", "high"], store);
  run(["add", "Task Normal", "--priority", "normal"], store);
  run(["add", "Task Low", "--priority", "low"], store);

  const tasks = store.all();
  assert.equal(tasks[0].priority, "high");
  assert.equal(tasks[1].priority, "normal");
  assert.equal(tasks[2].priority, "low");
});

test("AC-3: add command with invalid priority throws error", () => {
  const store = createStore();
  assert.throws(() => {
    run(["add", "Task Invalid", "--priority", "urgent"], store);
  }, Error);
  assert.deepEqual(store.all(), []);
});