import assert from 'node:assert';
import test from 'node:test';
import { slugify, truncate } from '../src/text-utils.mjs';

test('AC-1: slugify converts spaces to hyphens and uppercase to lowercase', () => {
  const input = 'Hello World Test';
  const expected = 'hello-world-test';
  assert.strictEqual(slugify(input), expected);
});

test('AC-2: slugify removes special characters', () => {
  const input = 'Hello @World! #2024$';
  const result = slugify(input);
  // Check that no special characters (non-alphanumeric/non-hyphen) remain
  assert.ok(!/[^a-z0-9-]/.test(result), `Result contains unsafe characters: ${result}`);
});

test('AC-3: truncate returns string of exact limit length when input exceeds limit', () => {
  const input = 'This is a long string';
  const limit = 10;
  const result = truncate(input, limit);
  assert.strictEqual(result.length, limit);
});

test('AC-4: truncate returns identical string when input is shorter than limit', () => {
  const input = 'Short';
  const limit = 10;
  assert.strictEqual(truncate(input, limit), input);
});

test('AC-5: truncate returns empty string when limit is 0', () => {
  const input = 'Some text';
  assert.strictEqual(truncate(input, 0), '');
});