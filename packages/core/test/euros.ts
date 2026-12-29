import { ScriptedProvider, runTeam, type RunEvent, type RunOptions, type RunResult, type ScriptedReply, type TeamConfigInput, type Workspace } from "../src/index.js";
import { approveAll, tempWorkspace } from "./helpers.js";
import { FOR_THE_TEAM } from "./shop.js";

/**
 * A shop whose cart adds up cents, with tests that say so. The request wants the total in euros, as text, so
 * one of its tests is out of date and the other still says what has to keep working.
 */
export const CART = `export function total(items) {
  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}

export function count(items) {
  return items.reduce((sum, item) => sum + item.quantity, 0);
}
`;
export const CART_TEST = `import assert from "node:assert/strict";
import { test } from "node:test";
import { count, total } from "../src/cart.js";

const ITEMS = [{ price: 250, quantity: 2 }, { price: 100, quantity: 1 }];

test("total multiplies price by quantity", () => {
  assert.equal(total(ITEMS), 600);
});

test("count adds up the quantities", () => {
  assert.equal(count(ITEMS), 3);
});
`;
export const TOTAL = "total multiplies price by quantity";
export const COUNT = "count adds up the quantities";
export const UPDATED_TEST = CART_TEST.replace("600", '"6.00"');

const MONEY = `export function euros(cents) {
  return (cents / 100).toFixed(2);
}
`;
export const CART_EDITS = [
  { path: "src/cart.js", find: "export function total(items) {\n  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);", replace: 'import { euros } from "./money.js";\n\nexport function total(items) {\n  return euros(items.reduce((sum, item) => sum + item.price * item.quantity, 0));' },
];
/** The same change sent as a whole file, for a task that is sent back and gives the same answer again. */
export const CART_IN_EUROS = CART.replace(CART_EDITS[0]?.find ?? "", CART_EDITS[0]?.replace ?? "");
/** A second task that is sent back and sends the same change again. */
export const STEADFAST = { "change_set:T-2": [{ taskId: "T-2", summary: "total returns euros", files: [{ path: "src/cart.js", content: CART_IN_EUROS }] }] };
/** The change as a developer gets it wrong: euros, and one decimal. */
export const WRONG_MONEY = MONEY.replace("toFixed(2)", "toFixed(1)");
const EUROS_TEST = `import assert from "node:assert/strict";
import { test } from "node:test";
import { total } from "../src/cart.js";

test("an empty cart is 0.00", () => {
  assert.equal(total([]), "0.00");
});

test("a cart of 600 cents is 6.00", () => {
  assert.equal(total([{ price: 600, quantity: 1 }]), "6.00");
});
`;

/** What the design says of the test that expects cents. */
export const OUTDATED = { file: "test/cart.test.js", tests: [TOTAL], criterion: "AC-1", why: "It expects 600, and the criterion says '6.00'." };

/** QA's change to that test. */
export const UPDATE = {
  edits: [{ path: "test/cart.test.js", find: "assert.equal(total(ITEMS), 600);", replace: 'assert.equal(total(ITEMS), "6.00");' }],
  changed: [{ file: "test/cart.test.js", test: TOTAL, criterion: "AC-1", change: "It expected 600. It expects '6.00'." }],
};

export async function cents(more: { path: string; content: string }[] = []): Promise<Workspace> {
  const workspace = await tempWorkspace();
  await workspace.write([
    { path: "package.json", content: '{ "name": "shop", "type": "module" }\n' },
    { path: "src/cart.js", content: CART },
    { path: "test/cart.test.js", content: CART_TEST },
    ...more,
  ]);
  return workspace;
}

/** The whole team on it. With `outdated`, the design says beforehand which test the request makes untrue. */
export function eurosScript(outdated: unknown[] = [OUTDATED]): Record<string, ScriptedReply[]> {
  return {
    prd: [
      {
        title: "Totals in euros",
        problem: "Shoppers see cents.",
        goals: ["Show euros"],
        nonGoals: [],
        acceptanceCriteria: [
          { id: "AC-1", statement: "total returns the total in euros as text, so a cart of 600 cents gives '6.00'." },
          { id: "AC-2", statement: "total of an empty cart gives '0.00'." },
        ],
        hasUserInterface: false,
      },
    ],
    architecture: [
      { use_tools: [{ tool: "read_file", path: "src/cart.js" }, { tool: "read_file", path: "test/cart.test.js" }] },
      {
        approach: "A function that writes cents as euros, called by total.",
        components: [
          { name: "money", responsibility: "Write cents as euros", files: ["src/money.js"] },
          { name: "cart", responsibility: "Add up a cart", files: ["src/cart.js"] },
        ],
        interfaces: [
          { file: "src/money.js", contract: "euros(cents: number): string" },
          { file: "src/cart.js", contract: "total(items): string, in euros. count(items): number" },
        ],
        decisions: [],
        risks: [],
        outdated,
      },
    ],
    task_plan: [
      {
        tasks: [
          { id: "T-1", title: "Write euros", description: "Create euros.", files: ["src/money.js"], dependsOn: [], criteria: ["AC-1"] },
          { id: "T-2", title: "Use them in total", description: "total returns euros.", files: ["src/cart.js"], dependsOn: ["T-1"], criteria: ["AC-1", "AC-2"] },
        ],
      },
    ],
    test_update: [UPDATE],
    "change_set:T-1": [{ taskId: "T-1", summary: "Add euros", files: [{ path: "src/money.js", content: MONEY }] }],
    "change_set:T-2": [{ taskId: "T-2", summary: "total returns euros", edits: CART_EDITS }],
    review: [{ verdict: "approve", findings: [] }],
    test_suite: [
      { use_tools: [{ tool: "read_file", path: "test/cart.test.js" }] },
      {
        files: [{ path: "test/euros.test.js", content: EUROS_TEST }],
        covers: [
          { criterion: "AC-1", test: "a cart of 600 cents is 6.00" },
          { criterion: "AC-2", test: "an empty cart is 0.00" },
        ],
      },
    ],
    security_review: [{ verdict: "pass", findings: [] }],
    release_note: [{ title: "Totals in euros", summary: "Cart totals are in euros.", changes: ["total returns text"], risks: [] }],
  };
}

/**
 * The same as a small job: one developer writes the change and its tests, the one that is out of date among them.
 * Where the team is sized to the job one agent has it first, and gives this one to the team.
 */
export function smallEurosScript(more: Record<string, unknown> = {}): Record<string, ScriptedReply[]> {
  const whole = eurosScript();
  const design = (whole["architecture"] ?? []).at(-1) as Record<string, unknown>;
  return {
    "change_set:T-0": [FOR_THE_TEAM],
    prd: whole["prd"] ?? [],
    architecture: [(whole["architecture"] ?? [])[0] as ScriptedReply, { ...design, ...more }],
    "change_set:T-1": [
      {
        taskId: "T-1",
        summary: "total returns euros, with its tests",
        files: [{ path: "src/money.js", content: MONEY }, { path: "test/euros.test.js", content: EUROS_TEST }],
        edits: [...CART_EDITS, ...UPDATE.edits],
      },
    ],
    review: whole["review"] ?? [],
    security_review: whole["security_review"] ?? [],
    release_note: whole["release_note"] ?? [],
  };
}

export async function runEuros(
  script: Record<string, ScriptedReply[]>,
  options: { workspace?: Workspace; config?: TeamConfigInput; more?: Partial<Pick<RunOptions, "ledger" | "approve" | "project">> } = {},
): Promise<{ result: RunResult; provider: ScriptedProvider; workspace: Workspace; events: RunEvent[] }> {
  const workspace = options.workspace ?? (await cents());
  const provider = new ScriptedProvider(script);
  const result = await runTeam({
    request: { title: "Totals in euros", body: "total should return euros as text, such as '6.00'." },
    workspace,
    provider,
    config: { developers: 2, testCommand: "node --test", models: { fast: "f", strong: "s" }, team: "whole", trial: true, commands: false, ...options.config },
    approve: approveAll,
    ...options.more,
  });
  return { result, provider, workspace, events: result.events };
}

export const ofType = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T): Extract<RunEvent, { type: T }>[] =>
  events.filter((e): e is Extract<RunEvent, { type: T }> => e.type === type);

interface Asked {
  kind: string;
  subject?: string | undefined;
  prompt: string;
  system: string;
}
/** What a role was shown the last time it was asked for something, or the time given. */
export const asked = (provider: { requests: readonly Asked[] }, kind: string, subject?: string, nth = -1): Asked =>
  provider.requests.filter((r) => r.kind === kind && (subject === undefined || r.subject === subject)).at(nth) as Asked;
/** How often a role was asked for something. */
export const times = (provider: { requests: readonly Asked[] }, kind: string, subject?: string): number =>
  provider.requests.filter((r) => r.kind === kind && (subject === undefined || r.subject === subject)).length;
/** What a piece of work was sent back for, in the order it was. */
export const sentBack = (events: readonly RunEvent[], taskId: string): string[] => ofType(events, "rework.requested").filter((e) => e.taskId === taskId).map((e) => `${e.source} ${e.round}: ${e.reasons.join("; ")}`);
/** What was refused of the replies of one kind, or put to their author. */
/** Not counting the one agent that has the job first, and is asked whether it is sure when it gives it away. */
export const refused = (events: readonly RunEvent[], kind: string): string[] => ofType(events, "artifact.rejected").filter((e) => e.kind === kind && e.subject !== "T-0").map((e) => e.errors.join("\n"));
