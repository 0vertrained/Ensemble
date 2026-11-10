import assert from 'node:assert';
import { slugify, truncate } from '../src/text-utils.mjs';
import test from 'node:test';

test('AC-1: slugify converts spaces to hyphens and uppercase to lowercase', () => {
  const input = 'Hello World Test';
  const expected = 'hello-world-test';
  assert.strictEqual(slugify(input), expected);
});

test('AC-2: slugify removes non-alphanumeric characters except hyphens', () => {
  const input = 'Hello @World! #2024$';
  const expected = 'hello-world-2024';
  // Note: based on AC-1 and AC-2, spaces first become hyphens, then special chars are removed.
  // 'Hello @World! #2024$' -> 'hello-@world!-#2024$' -> 'hello-world-2024'
  assert.strictEqual(slugify(input), expected);
});

test('AC-3: truncate returns original string if length is within limit', () => {
  const input = 'Short text';
  const limit = 20;
  assert.strictEqual(truncate(input, limit), 'Short text');
});

test('AC-4: truncate returns string exactly at limit if input exceeds it', () => {
  const input = 'This is a very long string';
  const limit = 10;
  const result = truncate(input, limit);
  assert.strictEqual(result.length, limit);
  assert.strictEqual(result, 'This is a ');
});

test('AC-5: truncate returns empty string when input is empty', () => {
  const input = '';
  const limit = 5;
  assert.strictEqual(truncate(input, limit), '');
});