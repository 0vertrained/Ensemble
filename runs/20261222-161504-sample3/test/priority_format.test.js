import assert from "node:assert/strict";
import { test } from "node:test";
import { formatTask, formatList } from "../src/format.js";

test("AC-6: high and low priority display labels", () => {
  const highTask = { id: 1, title: "Task Name", priority: "high", done: false };
  const lowTask = { id: 2, title: "Task Name", priority: "low", done: false };
  
  assert.equal(formatTask(highTask), "[ ] 1 Task Name (high)");
  assert.equal(formatTask(lowTask), "[ ] 2 Task Name (low)");
});

test("AC-7: normal priority does not display label", () => {
  const normalTask = { id: 3, title: "Task Name", priority: "normal", done: false };
  assert.equal(formatTask(normalTask), "[ ] 3 Task Name");
});

test("AC-8: empty list message", () => {
  assert.equal(formatList([]), "Nothing to do.");
});