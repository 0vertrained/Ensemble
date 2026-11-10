import assert from "node:assert/strict";
import { test } from "node:test";
import { createStore } from "../src/store.js";

test("add gives each task the next id and trims its title", () => {
  const store = createStore();
  const task = store.add("  Buy milk ");
  assert.equal(task.id, 1);
  assert.equal(task.title, "Buy milk");
  assert.equal(task.done, false);
  assert.equal(store.add("Call Sam").id, 2);
});

test("add refuses an empty title", () => {
  const store = createStore();
  assert.throws(() => store.add("   "), /needs a title/);
  assert.deepEqual(store.all(), []);
});

test("complete marks one task as done", () => {
  const store = createStore();
  store.add("Buy milk");
  store.add("Call Sam");
  store.complete(2);
  assert.deepEqual(store.all().map((t) => t.done), [false, true]);
});

test("complete and remove refuse an id that does not exist", () => {
  const store = createStore();
  assert.throws(() => store.complete(7), /No task with id 7/);
  assert.throws(() => store.remove(7), /No task with id 7/);
});

test("ids are not reused after a task is removed", () => {
  const store = createStore();
  store.add("one");
  store.remove(1);
  assert.equal(store.add("two").id, 2);
});

test("all returns copies, so callers cannot change the store", () => {
  const store = createStore();
  store.add("Buy milk");
  store.all()[0].title = "changed";
  assert.equal(store.all()[0].title, "Buy milk");
});
