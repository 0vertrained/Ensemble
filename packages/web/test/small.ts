/**
 * The log of a small job, for the tests of what each screen makes of one: a team sized to its job, where the
 * harness counted the design and gave the work to one developer and a reviewer. The replies are scripted and
 * there is none for a tech lead or for QA. The files and the test run are real.
 */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ScriptedProvider, Workspace, runTeam, type RunEvent } from "@ensemble/core";

const SLUG = "export const slugify = (text) => text.trim().toLowerCase().replaceAll(' ', '-');\n";
const SLUG_TEST = 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { slugify } from "../src/slug.mjs";\n\ntest("lowercases and joins with dashes", () => {\n  assert.equal(slugify("Hello World"), "hello-world");\n});\n';

export async function smallEvents(): Promise<RunEvent[]> {
  const workspace = await Workspace.open(await mkdtemp(path.join(tmpdir(), "ensemble-small-")));
  const result = await runTeam({
    request: { title: "Add a slug helper", body: "slugify turns a title into a URL slug." },
    workspace,
    provider: new ScriptedProvider({
      prd: [{ title: "A slug helper", problem: "Titles cannot be put in an address.", goals: ["Turn a title into a slug"], nonGoals: [], acceptanceCriteria: [{ id: "AC-1", statement: "slugify lowercases its input and joins its words with dashes." }], hasUserInterface: false }],
      architecture: [{ approach: "One module with one function.", components: [{ name: "slug", responsibility: "Make slugs", files: ["src/slug.mjs"] }], interfaces: [{ file: "src/slug.mjs", contract: "slugify(text: string): string" }], decisions: [], risks: [], tests: ["test/slug.test.mjs"] }],
      "change_set:T-1": [{ taskId: "T-1", summary: "Add slugify, with its test", files: [{ path: "src/slug.mjs", content: SLUG }, { path: "test/slug.test.mjs", content: SLUG_TEST }] }],
      review: [{ verdict: "approve", findings: [] }],
      security_review: [{ verdict: "pass", findings: [] }],
      release_note: [{ title: "Add slugify", summary: "Adds a slug helper.", changes: ["slugify"], risks: [] }],
    }),
    config: { team: "sized", testCommand: "node --test", models: { fast: "f", strong: "s" } },
    approve: async () => ({ approved: true, by: "you" }),
  });
  if (result.status !== "succeeded") throw new Error(`the small job did not finish: ${result.reason ?? result.status}`);
  return result.events;
}
