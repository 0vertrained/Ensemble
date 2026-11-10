import assert from 'node:assert';
import test from 'node:test';
import { slugify, truncate } from '../src/text-utils.mjs';

test('AC-1: slugify converts spaces to hyphens and uppercase to lowercase', () => {
  const input = 'Hello World Test';
  const expected = 'hello-world-test';
  assert.strictEqual(slugify(input), expected);
});

test('AC-2: slugify removes non-alphanumeric characters', () => {
  const input = 'Hello @World! 2023#';
  const expected = 'hello-world-2023';
  assert.strictEqual(slugify(input), expected);
});

test('AC-3: truncate returns original string if length is within limit', () => {
  const input = 'Hello';
  const limit = 10;
  assert.strictEqual(truncate(input, limit), 'Hello');
});

test('AC-4: truncate cuts string to exact limit when longer', () => {
  const input = 'Hello World';
  const limit = 5;
  const result = truncate(input, limit);
  assert.strictEqual(result.length, limit);
  assert.strictEqual(result, 'Hello');
});

test('AC-5: truncate returns empty string when limit is 0', () => {
  const input = 'Hello World';
  const limit = 0;
  assert.strictEqual(truncate(input, limit), '');
});