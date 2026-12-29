/**
 * The logs of small jobs, for the tests of what each screen makes of one. One that a team planned, where the
 * harness counted the design and gave the work to one developer and a reviewer. One that a single agent did, with
 * nobody but a reviewer beside it. And one that agent had first and that went to the team. The replies are
 * scripted, and there is none for a role that has no part in it. The files and the test runs are real.
 */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ScriptedProvider, Workspace, runTeam, type RunEvent, type ScriptedReply, type TeamConfigInput } from "@ensemble/core";

const SLUG = "export const slugify = (text) => text.trim().toLowerCase().replaceAll(' ', '-');\n";
const SLUG_TEST = 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { slugify } from "../src/slug.mjs";\n\ntest("lowercases and joins with dashes", () => {\n  assert.equal(slugify("Hello World"), "hello-world");\n});\n';

const approve = { verdict: "approve", findings: [] };
/** The replies of a team that plans the job as a small one. */
const TEAM: Record<string, ScriptedReply[]> = {
  prd: [{ title: "A slug helper", problem: "Titles cannot be put in an address.", goals: ["Turn a title into a slug"], nonGoals: [], acceptanceCriteria: [{ id: "AC-1", statement: "slugify lowercases its input and joins its words with dashes." }], hasUserInterface: false }],
  architecture: [{ approach: "One module with one function.", components: [{ name: "slug", responsibility: "Make slugs", files: ["src/slug.mjs"] }], interfaces: [{ file: "src/slug.mjs", contract: "slugify(text: string): string" }], decisions: [], risks: [], tests: ["test/slug.test.mjs"] }],
  "change_set:T-1": [{ taskId: "T-1", summary: "Add slugify, with its test", files: [{ path: "src/slug.mjs", content: SLUG }, { path: "test/slug.test.mjs", content: SLUG_TEST }] }],
  review: [approve],
  security_review: [{ verdict: "pass", findings: [] }],
  release_note: [{ title: "Add slugify", summary: "Adds a slug helper.", changes: ["slugify"], risks: [] }],
};
/** One agent's change: the first draft has no words in it about what a slug is, and its reviewer asks for them. */
const ONE = { taskId: "T-0", summary: "Add slugify, with its test.", files: [{ path: "src/slug.mjs", content: SLUG }, { path: "test/slug.test.mjs", content: SLUG_TEST }] };
const SAID = { taskId: "T-0", summary: "Add slugify, with its test and a line on what a slug is.", edits: [{ path: "src/slug.mjs", find: "export const slugify", replace: "// A slug: lower case, and words joined by dashes.\nexport const slugify" }] };
const ASKS = { verdict: "request_changes", findings: [{ severity: "major", file: "src/slug.mjs", comment: "Say what a slug is.", shows: "whoever reads the file finds no word on it" }] };

async function events(script: Record<string, ScriptedReply[]>, config: TeamConfigInput, files: { path: string; content: string }[] = []): Promise<RunEvent[]> {
  const workspace = await Workspace.open(await mkdtemp(path.join(tmpdir(), "ensemble-small-")));
  await workspace.write(files);
  const result = await runTeam({
    request: { title: "Add a slug helper", body: "slugify turns a title into a URL slug." },
    workspace,
    provider: new ScriptedProvider(script),
    config: { testCommand: "node --test", models: { fast: "f", strong: "s" }, ...config },
    approve: async () => ({ approved: true, by: "you" }),
  });
  if (result.status !== "succeeded") throw new Error(`the small job did not finish: ${result.reason ?? result.status}`);
  return result.events;
}

/** A small job of the team's: planned, and done by one of its developers. */
export const smallEvents = (): Promise<RunEvent[]> => events(TEAM, { team: "planned" });
/** A job one agent did, in two drafts, each tried by the harness before the reviewer read it. */
export const oneAgentEvents = (): Promise<RunEvent[]> => events({ "change_set:T-0": [ONE, SAID], "review:T-0": [ASKS, approve] }, { team: "sized", trial: true });
/**
 * A job one agent did whose first draft came with a test that is wrong, and that its reviewer let through all the
 * same. The second was let through as well, with a remark: the reviewer did not say what shows it when it was asked.
 */
export const remarkEvents = (): Promise<RunEvent[]> => {
  const wrong = { ...ONE, files: ONE.files.map((file) => (file.path === "test/slug.test.mjs" ? { ...file, content: SLUG_TEST.replace('"hello-world"', '"hello_world"') } : file)) };
  const right = { taskId: "T-0", summary: "Joined with dashes, as its test says now.", files: ONE.files.slice(1) };
  const doubt = { verdict: "request_changes", findings: [{ severity: "major", file: "src/slug.mjs", comment: "Nobody has checked a title with accents." }, { severity: "minor", comment: "I would call it toSlug." }] };
  return events({ "change_set:T-0": [wrong, right], "review:T-0": [approve, doubt] }, { team: "sized", trial: true, limits: { trialRounds: 0 } });
};
/**
 * A job in a project that had a test, which the change breaks and has left out of `npm test`. Its author stands by it,
 * and its reviewer lets it through twice, the second time having been asked whether that is what was asked for.
 */
export const startedAnewEvents = (): Promise<RunEvent[]> => {
  const had = [
    { path: "package.json", content: '{ "type": "module", "scripts": { "test": "node --test" } }\n' },
    { path: "src/slug.mjs", content: "export const slugify = (text) => text;\n" },
    { path: "test/old.test.mjs", content: 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { slugify } from "../src/slug.mjs";\n\ntest("leaves a title as it is", () => {\n  assert.equal(slugify("Hello"), "Hello");\n});\n' },
  ];
  const cut = { ...ONE, edits: [{ path: "package.json", find: "node --test", replace: "node --test test/slug.test.mjs" }] };
  return events({ "change_set:T-0": [cut, { ...ONE, summary: "Titles are lowercased now, as was asked for.", files: ONE.files.slice(0, 1) }], "review:T-0": [approve] }, { team: "sized", trial: true, testCommand: "npm test" }, had);
};
/**
 * A job whose one agent wrote a test that holds nothing, and broke a test that was there twice in trying to do better. The
 * harness went back to its first draft, which had passed, and that landed.
 */
export const keptEvents = (): Promise<RunEvent[]> => {
  const had = [
    { path: "src/slug.mjs", content: "export const slugify = (text) => text;\n" },
    { path: "test/old.test.mjs", content: 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { slugify } from "../src/slug.mjs";\n\ntest("leaves a word as it is", () => {\n  assert.equal(slugify("hello"), "hello");\n});\n' },
  ];
  const hollow = { ...ONE, files: [...ONE.files.slice(0, 1), { path: "test/slug.test.mjs", content: 'import { test } from "node:test";\n\ntest("lowercases and joins with dashes", () => {});\n' }] };
  const breaks = (word: string): ScriptedReply => ({ taskId: "T-0", summary: `Every slug is ${word}.`, files: [{ path: "src/slug.mjs", content: `export const slugify = () => "${word}";\n` }] });
  return events({ "change_set:T-0": [hollow, breaks("one"), breaks("two")], "review:T-0": [approve] }, { team: "sized", trial: true, limits: { trialRounds: 2 } }, had);
};
/** A job whose one agent sent a change that its reviewer turned down for as many rounds as there are, so that it went to the team. */
export const handedOverEvents = (): Promise<RunEvent[]> => events({ ...TEAM, "change_set:T-0": [ONE, SAID], "review:T-0": [ASKS] }, { team: "sized", limits: { reviewRounds: 1 } });
