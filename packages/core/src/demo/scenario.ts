/**
 * A scripted run used by `ensemble demo` and by the end-to-end test.
 *
 * No model is involved: the replies below stand in for one. Everything else
 * is real. The engine validates the artifacts, writes the files, and runs the
 * test suite with `node --test`. The script is written so the run hits each
 * failure path the harness has to handle:
 *
 *   1. The product owner's first PRD has no acceptance criteria -> rejected by the schema, retried.
 *   2. The reviewer tries T-1 out where it has a desk, and sends it back once -> developer reworks it.
 *   3. The reviewer misses an off-by-one in T-2 -> the real test run fails,
 *      QA routes the defect to T-2's developer, the fix is reviewed, tests pass.
 */
import type { TeamConfigInput } from "../engine.js";
import type { ScriptedReply } from "../provider.js";

export const demoRequest = {
  title: "Add text utilities: slugify and truncate",
  body:
    "We need two small helpers for building URLs and previews. slugify turns a title into a URL slug. " +
    "truncate shortens long text for previews and must never return more characters than the limit.",
};

export const demoConfig: TeamConfigInput = {
  // The demo is there to show the whole team at work, so it is not sized to its small job.
  team: "whole",
  developers: 2,
  testCommand: "node --test",
  testTimeoutMs: 60_000,
  models: { fast: "demo-fast", strong: "demo-strong" },
  // Illustrative prices so the cost report has something to add up.
  pricing: {
    "demo-fast": { inputPerMTok: 1, outputPerMTok: 5 },
    "demo-strong": { inputPerMTok: 3, outputPerMTok: 15 },
  },
};

const prd = {
  title: "Text utilities: slugify and truncate",
  problem: "URL slugs and preview text are built by hand in several places, inconsistently.",
  goals: ["One slugify helper for URLs", "One truncate helper for previews"],
  nonGoals: ["Transliteration of non-Latin scripts", "Word-aware truncation"],
  acceptanceCriteria: [
    { id: "AC-1", statement: "slugify lowercases its input and joins words with single hyphens, with no leading or trailing hyphen and no punctuation." },
    { id: "AC-2", statement: "truncate returns text no longer than the limit, ending in an ellipsis character when it had to cut." },
    { id: "AC-3", statement: "truncate returns the input unchanged when it already fits the limit." },
  ],
  hasUserInterface: false,
};

const architecture = {
  approach: "Two dependency-free ES modules with one function each, re-exported from a single entry point.",
  components: [
    { name: "slugify", responsibility: "Turn arbitrary text into a URL slug", files: ["src/slugify.mjs"] },
    { name: "truncate", responsibility: "Shorten text to a character limit", files: ["src/truncate.mjs"] },
    { name: "entry point", responsibility: "Public surface of the package", files: ["src/index.mjs"] },
  ],
  interfaces: [
    { file: "src/index.mjs", contract: "Named exports slugify(text: string): string and truncate(text: string, limit: number): string." },
  ],
  decisions: [
    { title: "Ellipsis counts toward the limit", decision: "The ellipsis is one character and is included in the limit.", rationale: "AC-2 says the result is never longer than the limit." },
  ],
  risks: ["Non-ASCII letters are dropped by slugify; accepted as a non-goal."],
};

const plan = {
  tasks: [
    { id: "T-1", title: "slugify", description: "Implement slugify per AC-1.", files: ["src/slugify.mjs"], dependsOn: [], criteria: ["AC-1"] },
    { id: "T-2", title: "truncate", description: "Implement truncate per AC-2 and AC-3.", files: ["src/truncate.mjs"], dependsOn: [], criteria: ["AC-2", "AC-3"] },
    { id: "T-3", title: "entry point", description: "Re-export both helpers.", files: ["src/index.mjs"], dependsOn: ["T-1", "T-2"], criteria: ["AC-1", "AC-2", "AC-3"] },
  ],
};

const slugifyV1 = `export function slugify(text) {
  return text.trim().replace(/\\s+/g, "-");
}
`;

const slugifyV2 = `export function slugify(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
`;

const truncateV1 = `export function truncate(text, limit) {
  if (text.length <= limit) return text;
  return text.slice(0, limit) + "\\u2026";
}
`;

const truncateV2 = `export function truncate(text, limit) {
  if (text.length <= limit) return text;
  return text.slice(0, Math.max(0, limit - 1)) + "\\u2026";
}
`;

const entryPoint = `export { slugify } from "./slugify.mjs";
export { truncate } from "./truncate.mjs";
`;

const tests = `import assert from "node:assert/strict";
import test from "node:test";
import { slugify, truncate } from "../src/index.mjs";

test("AC-1 slugify lowercases, hyphenates and strips punctuation", () => {
  assert.equal(slugify("  Hello, World!  "), "hello-world");
  assert.equal(slugify("Already--Slugged"), "already-slugged");
});

test("AC-2 truncate never exceeds the limit and marks the cut", () => {
  const out = truncate("abcdefghij", 5);
  assert.ok(out.length <= 5, \`expected at most 5 characters, got \${out.length}\`);
  assert.ok(out.endsWith("\\u2026"));
});

test("AC-3 truncate leaves short text alone", () => {
  assert.equal(truncate("short", 10), "short");
});
`;

/** What the reviewer of T-1 runs at its desk before it says that the code is wrong. */
const tryIt: ScriptedReply = { use_tools: [{ tool: "run", command: `node --input-type=module -e 'import { slugify } from "./src/slugify.mjs"; console.log(slugify("Hello, World!"))'` }] };

/**
 * A fresh script each call: the provider consumes queues as it goes. `commands` says whether the agents of the run
 * may run any. Its reviewer tries out what it says then, since one that does not is asked to.
 */
export function demoScript(commands = false): Record<string, ScriptedReply[]> {
  // Cloned so a caller that edits its copy cannot change the next run's script.
  return structuredClone(script(commands));
}

function script(commands: boolean): Record<string, ScriptedReply[]> {
  return {
    prd: [{ ...prd, acceptanceCriteria: [] }, prd],
    architecture: [architecture],
    task_plan: [plan],
    "change_set:T-1": [
      { taskId: "T-1", summary: "slugify: replace whitespace with hyphens", files: [{ path: "src/slugify.mjs", content: slugifyV1 }] },
      { taskId: "T-1", summary: "slugify: lowercase, strip punctuation, trim hyphens", files: [{ path: "src/slugify.mjs", content: slugifyV2 }] },
    ],
    "change_set:T-2": [
      { taskId: "T-2", summary: "truncate: cut at the limit and add an ellipsis", files: [{ path: "src/truncate.mjs", content: truncateV1 }] },
      { taskId: "T-2", summary: "truncate: count the ellipsis toward the limit", files: [{ path: "src/truncate.mjs", content: truncateV2 }] },
    ],
    "change_set:T-3": [
      { taskId: "T-3", summary: "entry point re-exporting slugify and truncate", files: [{ path: "src/index.mjs", content: entryPoint }] },
    ],
    "review:T-1": [
      ...(commands ? [tryIt] : []),
      {
        verdict: "request_changes",
        findings: [
          { severity: "blocker", file: "src/slugify.mjs", comment: "AC-1 requires lowercase output with punctuation removed; this only replaces whitespace. Lowercase the input and collapse every run of non-alphanumerics into one hyphen.", about: "code", shows: "slugify(\"Hello, World!\") gives \"Hello,-World!\", and AC-1 asks for \"hello-world\"." },
        ],
      },
      { verdict: "approve", findings: [] },
    ],
    "review:T-2": [{ verdict: "approve", findings: [] }],
    "review:T-3": [{ verdict: "approve", findings: [] }],
    test_suite: [
      {
        files: [{ path: "test/textkit.test.mjs", content: tests }],
        covers: [
          { criterion: "AC-1", test: "AC-1 slugify lowercases, hyphenates and strips punctuation" },
          { criterion: "AC-2", test: "AC-2 truncate never exceeds the limit and marks the cut" },
          { criterion: "AC-3", test: "AC-3 truncate leaves short text alone" },
        ],
      },
    ],
    defect_report: [
      {
        defects: [
          { owner: "T-2", description: "truncate('abcdefghij', 5) returned 6 characters. Expected at most 5 including the ellipsis (AC-2)." },
        ],
      },
    ],
    security_review: [{ verdict: "pass", findings: [] }],
    release_note: [
      {
        title: "Add slugify and truncate text utilities",
        summary: "Adds two dependency-free helpers, slugify and truncate, exported from src/index.mjs.",
        changes: [
          "slugify lowercases, strips punctuation and joins words with single hyphens",
          "truncate shortens text to a limit, counting the ellipsis toward it",
          "src/index.mjs re-exports both",
        ],
        risks: ["slugify drops non-ASCII letters (stated non-goal)"],
      },
    ],
  };
}
