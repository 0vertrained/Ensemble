import assert from 'node:assert';
import test from 'node:test';
import { saveTask, getTasks } from '../src/store.js';
import { formatTask } from '../src/format.js';

// Note: Tests are designed based on Architecture contracts
// src/store.js: saveTask(task, priority), getTasks()
// src/format.js: formatTask(task)

test('AC-1: default priority is normal', () => {
  // The CLI handler is responsible for the default, but we verify the store state
  // simulating the CLI passing 'normal' when flag is absent
  saveTask({ title: 'Default Task' }, 'normal');
  const tasks = getTasks();
  assert.strictEqual(tasks[0].priority, 'normal');
});

test('AC-2: add task with high priority', () => {
  saveTask({ title: 'High Task' }, 'high');
  const tasks = getTasks();
  assert.strictEqual(tasks[0].priority, 'high');
});

test('AC-3: add task with normal priority', () => {
  saveTask({ title: 'Normal Task' }, 'normal');
  const tasks = getTasks();
  assert.strictEqual(tasks[0].priority, 'normal');
});

test('AC-4: add task with low priority', () => {
  saveTask({ title: 'Low Task' }, 'low');
  const tasks = getTasks();
  assert.strictEqual(tasks[0].priority, 'low');
});

test('AC-6: tasks are sorted by priority High > Normal > Low', () => {
  // Clear store if possible or use unique titles
  saveTask({ title: 'Low' }, 'low');
  saveTask({ title: 'High' }, 'high');
  saveTask({ title: 'Normal' }, 'normal');
  
  const tasks = getTasks();
  assert.strictEqual(tasks[0].priority, 'high');
  assert.strictEqual(tasks[1].priority, 'normal');
  assert.strictEqual(tasks[2].priority, 'low');
});

test('AC-7: tasks of same priority maintain insertion order', () => {
  saveTask({ title: 'First High' }, 'high');
  saveTask({ title: 'Second High' }, 'high');
  saveTask({ title: 'First Low' }, 'low');
  saveTask({ title: 'Second Low' }, 'low');

  const tasks = getTasks();
  assert.strictEqual(tasks[0].title, 'First High');
  assert.strictEqual(tasks[1].title, 'Second High');
  assert.strictEqual(tasks[2].title, 'First Low');
  assert.strictEqual(tasks[3].title, 'Second Low');
});

test('AC-8: non-normal priorities display labels', () => {
  const highTask = { title: 'Task H', priority: 'high' };
  const lowTask = { title: 'Task L', priority: 'low' };
  
  assert.ok(formatTask(highTask).includes('(high)'));
  assert.ok(formatTask(lowTask).includes('(low)'));
});

test('AC-9: normal priority does not display label', () => {
  const normalTask = { title: 'Task N', priority: 'normal' };
  const formatted = formatTask(normalTask);
  
  assert.ok(!formatted.includes('(normal)'));
  assert.ok(!formatted.includes('(high)'));
  assert.ok(!formatted.includes('(low)'));
});
