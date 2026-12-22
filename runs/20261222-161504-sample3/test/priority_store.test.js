import assert from "node:assert/strict";
import { test } from "node:test";
import { createStore } from "../src/store.js";

test("AC-1: add without priority defaults to normal", () => {
  const store = createStore();
  store.add("Default Task");
  const tasks = store.all();
  assert.equal(tasks[0].priority, "normal");
});

test("AC-4 & AC-5: all() returns tasks sorted by priority then insertion order", () => {
  const store = createStore();
  store.add("Low 1", "low");
  store.add("High 1", "high");
  store.add("Normal 1", "normal");
  store.add("High 2", "high");
  store.add("Low 2", "low");

  const tasks = store.all();
  const titles = tasks.map(t => t.title);
  
  assert.deepEqual(titles, ["High 1", "High 2", "Normal 1", "Low 1", "Low 2"]);
});