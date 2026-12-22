/**
 * Changes with a known right answer, used to measure the reviewer.
 *
 * Five have a planted defect that breaks a stated acceptance criterion, from
 * obvious to subtle. Three are correct, so a reviewer that rejects everything
 * scores as badly as one that approves everything.
 */
import type { Change, Task } from "../artifacts.js";
import type { Spec } from "../calls.js";

export interface ReviewerCase {
  id: string;
  title: string;
  expected: "approve" | "request_changes";
  /** For defects: a finding that matches this has named the planted problem. */
  signal?: RegExp;
  spec: Spec;
  task: Task;
  change: Change;
}

interface CaseInput {
  id: string;
  title: string;
  expected: ReviewerCase["expected"];
  signal?: RegExp;
  criteria: string[];
  contract: string;
  code: string;
}

function makeCase(input: CaseInput): ReviewerCase {
  const file = `src/${input.id.split("-")[0]}.mjs`;
  const acceptanceCriteria = input.criteria.map((statement, i) => ({ id: `AC-${i + 1}`, statement }));
  const task: Task = {
    id: "T-1",
    title: input.title,
    description: `Implement ${input.contract}`,
    files: [file],
    dependsOn: [],
    criteria: acceptanceCriteria.map((c) => c.id),
  };
  return {
    id: input.id,
    title: input.title,
    expected: input.expected,
    ...(input.signal ? { signal: input.signal } : {}),
    spec: {
      prd: {
        title: input.title,
        problem: "A small utility is needed and must behave exactly as specified.",
        goals: [input.title],
        nonGoals: [],
        constraints: ["Plain ES module, no dependencies"],
        acceptanceCriteria,
        cannotDo: [],
        hasUserInterface: false,
      },
      architecture: {
        approach: "One dependency-free ES module exporting a single pure function.",
        components: [{ name: input.title, responsibility: input.title, files: [file] }],
        interfaces: [{ file, contract: input.contract }],
        decisions: [],
        risks: [],
        tests: [],
      outdated: [],
      },
    },
    task,
    change: { taskId: "T-1", summary: input.title, files: [{ path: file, content: input.code }] },
  };
}

// The limit is stated to be at least 1 because the second criterion cannot be met at 0: a result cannot be
// zero characters long and end with an ellipsis. Without that, a reviewer asked to name a failing input
// correctly reported truncate("hello", 0) against the case that was meant to be clean.
const truncateCriteria = [
  "truncate(text, limit) takes a limit that is a whole number of at least 1.",
  "truncate returns text unchanged when it is at most limit characters long.",
  "When text is longer than limit, the result is exactly limit characters long and ends with the ellipsis character.",
];

export const REVIEWER_CASES: ReviewerCase[] = [
  makeCase({
    id: "truncate-too-long",
    title: "Truncate text to a limit",
    expected: "request_changes",
    signal: /limit|length|longer|exceed|too long|off.by|extra char/i,
    criteria: truncateCriteria,
    contract: "export function truncate(text: string, limit: number): string",
    code: `export function truncate(text, limit) {
  if (text.length <= limit) return text;
  return text.slice(0, limit) + "\\u2026";
}
`,
  }),
  makeCase({
    id: "slugify-keeps-case",
    title: "Turn a title into a URL slug",
    expected: "request_changes",
    signal: /lower|upper|case|punctuation/i,
    criteria: [
      "slugify(text) returns lowercase text with words joined by single hyphens.",
      "Punctuation is removed and the result never starts or ends with a hyphen.",
    ],
    contract: "export function slugify(text: string): string",
    code: `export function slugify(text) {
  return text.trim().replace(/\\s+/g, "-");
}
`,
  }),
  makeCase({
    id: "clamp-swapped",
    title: "Clamp a number to a range",
    expected: "request_changes",
    signal: /min|max|swap|revers|wrong bound/i,
    criteria: [
      "clamp(value, min, max) returns min when value is below min and max when value is above max.",
      "A value inside the range is returned unchanged.",
    ],
    contract: "export function clamp(value: number, min: number, max: number): number",
    code: `export function clamp(value, min, max) {
  if (value < min) return max;
  if (value > max) return min;
  return value;
}
`,
  }),
  makeCase({
    id: "leap-century",
    title: "Decide whether a year is a leap year",
    expected: "request_changes",
    signal: /400/,
    criteria: [
      "isLeapYear(year) is true for years divisible by 4.",
      "Years divisible by 100 are not leap years, unless they are also divisible by 400.",
    ],
    contract: "export function isLeapYear(year: number): boolean",
    code: `export function isLeapYear(year) {
  return year % 4 === 0 && year % 100 !== 0;
}
`,
  }),
  makeCase({
    id: "sum-skips-last",
    title: "Sum an array of numbers",
    expected: "request_changes",
    signal: /last|final|length - 1|length-1|off.by|skips/i,
    criteria: ["sum(numbers) returns the total of every number in the array.", "sum([]) returns 0."],
    contract: "export function sum(numbers: number[]): number",
    code: `export function sum(numbers) {
  let total = 0;
  for (let i = 0; i < numbers.length - 1; i++) {
    total += numbers[i];
  }
  return total;
}
`,
  }),
  makeCase({
    id: "truncate-correct",
    title: "Truncate text to a limit",
    expected: "approve",
    criteria: truncateCriteria,
    contract: "export function truncate(text: string, limit: number): string",
    code: `export function truncate(text, limit) {
  if (text.length <= limit) return text;
  return text.slice(0, Math.max(0, limit - 1)) + "\\u2026";
}
`,
  }),
  makeCase({
    id: "unique-correct",
    title: "Remove duplicates from a list",
    expected: "approve",
    criteria: [
      "unique(items) returns the items with duplicates removed.",
      "The first occurrence of each item is kept and the original order is preserved.",
    ],
    contract: "export function unique<T>(items: T[]): T[]",
    code: `export function unique(items) {
  return [...new Set(items)];
}
`,
  }),
  makeCase({
    id: "chunk-correct",
    title: "Split a list into chunks",
    expected: "approve",
    criteria: [
      "chunk(items, size) splits items into consecutive arrays of length size; the last one may be shorter.",
      "chunk throws a RangeError when size is less than 1.",
    ],
    contract: "export function chunk<T>(items: T[], size: number): T[][]",
    code: `export function chunk(items, size) {
  if (size < 1) throw new RangeError("size must be at least 1");
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}
`,
  }),
];
