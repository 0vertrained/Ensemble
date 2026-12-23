import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "../src/cli.js";
import { createStore } from "../src/store.js";
import { formatTask, formatList } from "../src/format.js";

test("AC-1: add without priority defaults to normal", () => {
  const store = createStore();
  run(["add", "Test Task"], store);
  const tasks = store.all();
  assert.strictEqual(tasks[0].priority, "normal");
});

test("AC-2: add with priority flag saves specific level", () => {
  const store = createStore();
  
  run(["add", "--priority", "high", "High Task"], store);
  assert.strictEqual(store.all()[0].priority, "high");
  
  const storeLow = createStore();
  run(["add", "--priority", "low", "Low Task"], storeLow);
  assert.strictEqual(storeLow.all()[0].priority, "low");
  
  const storeNormal = createStore();
  run(["add", "--priority", "normal", "Normal Task"], storeNormal);
  assert.strictEqual(storeNormal.all()[0].priority, "normal");
});

test("AC-3: add with invalid priority throws error and does not add", () => {
  const store = createStore();
  assert.throws(() => {
    run(["add", "--priority", "urgent", "Bad Task"], store);
  });
  assert.strictEqual(store.all().length, 0);
});

test("AC-4: list sorts by priority high > normal > low", () => {
  const tasks = [
    { id: 1, title: "Low Task", priority: "low", done: false },
    { id: 2, title: "High Task", priority: "high", done: false },
    { id: 3, title: "Normal Task", priority: "normal", done: false }
  ];
  const result = formatList(tasks);
  const lines = result.split("\n").filter(l => l.trim());
  assert.ok(lines[0].includes("High Task"));
  assert.ok(lines[1].includes("Normal Task"));
  assert.ok(lines[2].includes("Low Task"));
});

test("AC-5: list preserves insertion order within same priority", () => {
  const tasks = [
    { id: 1, title: "First High", priority: "high", done: false },
    { id: 2, title: "Second High", priority: "high", done: false },
    { id: 3, title: "First Low", priority: "low", done: false },
    { id: 4, title: "Second Low", priority: "low", done: false }
  ];
  const result = formatList(tasks);
  const lines = result.split("\n").filter(l => l.trim());
  assert.ok(lines[0].includes("First High"));
  assert.ok(lines[1].includes("Second High"));
  assert.ok(lines[2].includes("First Low"));
  assert.ok(lines[3].includes("Second Low"));
});

test("AC-6: high and low priorities show label in brackets", () => {
  const highTask = { id: 1, title: "High Task", priority: "high", done: false };
  const lowTask = { id: 2, title: "Low Task", priority: "low", done: false };
  
  const highFormatted = formatTask(highTask);
  const lowFormatted = formatTask(lowTask);
  
  assert.ok(highFormatted.includes("High Task (high)"));
  assert.ok(lowFormatted.includes("Low Task (low)"));
});

test("AC-7: normal priority shows no label", () => {
  const normalTask = { id: 1, title: "Normal Task", priority: "normal", done: false };
  const formatted = formatTask(normalTask);
  
  assert.ok(formatted.includes("Normal Task"));
  assert.ok(!formatted.includes("(normal)"));
});

test("AC-8: empty list outputs Nothing to do.", () => {
  const result = formatList([]);
  assert.strictEqual(result, "Nothing to do.");
});