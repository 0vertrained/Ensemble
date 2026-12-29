import { ScriptedProvider, runTeam, type RunOptions, type RunResult, type ScriptedReply, type TeamConfigInput, type Workspace } from "../src/index.js";
import { approveAll, tempWorkspace } from "./helpers.js";

/**
 * A small shop that already has code and a passing test. The request adds
 * discount codes, which means one new file and a change to an existing one.
 */
export const CART = `export function total(items) {
  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}
`;
export const CART_TEST = `import assert from "node:assert/strict";
import { test } from "node:test";
import { total } from "../src/cart.js";

test("total multiplies price by quantity", () => {
  assert.equal(total([{ price: 250, quantity: 2 }, { price: 100, quantity: 1 }]), 600);
});
`;
const DISCOUNT = `const CODES = { SAVE10: 0.1 };

export function applyDiscount(cents, code) {
  const rate = CODES[code] ?? 0;
  return Math.round(cents * (1 - rate));
}
`;
export const CART_WITH_DISCOUNT = `import { applyDiscount } from "./discount.js";

export function total(items, code) {
  const sum = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  return applyDiscount(sum, code);
}
`;
export const CART_EDITS = [
  { path: "src/cart.js", find: "export function total(items) {", replace: 'import { applyDiscount } from "./discount.js";\n\nexport function total(items, code) {' },
  { path: "src/cart.js", find: "  return items.reduce(", replace: "  const sum = items.reduce(" },
  { path: "src/cart.js", find: "quantity, 0);\n", replace: "quantity, 0);\n  return applyDiscount(sum, code);\n" },
];
const DISCOUNT_TEST = `import assert from "node:assert/strict";
import { test } from "node:test";
import { total } from "../src/cart.js";

test("SAVE10 takes ten percent off", () => {
  assert.equal(total([{ price: 1000, quantity: 1 }], "SAVE10"), 900);
});

test("an unknown code changes nothing", () => {
  assert.equal(total([{ price: 1000, quantity: 1 }], "NOPE"), 1000);
});
`;

export async function shop(): Promise<Workspace> {
  const workspace = await tempWorkspace();
  await workspace.write([
    { path: "package.json", content: '{ "name": "shop", "type": "module" }\n' },
    { path: "src/cart.js", content: CART },
    { path: "test/cart.test.js", content: CART_TEST },
  ]);
  return workspace;
}

/** What the one agent that has a job first says when the job is for the team. */
export const FOR_THE_TEAM = { hand_over: "it leaves open which codes there are, and its owner has to say" };

export function shopScript(): Record<string, ScriptedReply[]> {
  return {
    // Only asked for where the team is sized to the job, and then one agent has it first.
    "change_set:T-0": [FOR_THE_TEAM],
    prd: [
      {
        title: "Discount codes",
        problem: "Shoppers cannot use a discount code.",
        goals: ["Apply a discount code to a cart total"],
        nonGoals: ["Managing codes"],
        acceptanceCriteria: [
          { id: "AC-1", statement: "total with the code SAVE10 is ten percent less than without it." },
          { id: "AC-2", statement: "total with an unknown code is the same as without a code." },
        ],
        hasUserInterface: false,
      },
    ],
    architecture: [
      { use_tools: [{ tool: "read_file", path: "src/cart.js" }, { tool: "read_file", path: "test/cart.test.js" }, { tool: "search", query: "total(" }] },
      {
        approach: "A discount module that the existing total function calls.",
        components: [
          { name: "discount", responsibility: "Look up a code and apply it", files: ["src/discount.js"] },
          { name: "cart", responsibility: "Add up a cart", files: ["src/cart.js"] },
        ],
        interfaces: [
          { file: "src/discount.js", contract: "applyDiscount(cents: number, code?: string): number" },
          { file: "src/cart.js", contract: "total(items, code?: string): number, in cents" },
        ],
        decisions: [],
        risks: [],
      },
    ],
    task_plan: [
      {
        tasks: [
          { id: "T-1", title: "Discount module", description: "Create applyDiscount.", files: ["src/discount.js"], dependsOn: [], criteria: ["AC-1", "AC-2"] },
          { id: "T-2", title: "Use it in total", description: "total takes an optional code.", files: ["src/cart.js"], dependsOn: ["T-1"], criteria: ["AC-1", "AC-2"] },
        ],
      },
    ],
    "change_set:T-1": [{ taskId: "T-1", summary: "Add applyDiscount", files: [{ path: "src/discount.js", content: DISCOUNT }] }],
    "change_set:T-2": [{ taskId: "T-2", summary: "total applies a code", edits: CART_EDITS }],
    review: [{ verdict: "approve", findings: [] }],
    test_suite: [
      { use_tools: [{ tool: "read_file", path: "test/cart.test.js" }, { tool: "read_file", path: "src/cart.js" }] },
      {
        files: [{ path: "test/discount.test.js", content: DISCOUNT_TEST }],
        covers: [
          { criterion: "AC-1", test: "SAVE10 takes ten percent off" },
          { criterion: "AC-2", test: "an unknown code changes nothing" },
        ],
      },
    ],
    security_review: [{ verdict: "pass", findings: [] }],
    release_note: [{ title: "Add discount codes", summary: "Cart totals accept a discount code.", changes: ["total takes a code"], risks: [] }],
  };
}

/** The tests a small job's developer writes with its change. */
export const DISCOUNT_TESTS = DISCOUNT_TEST;

/**
 * The same request as a small job: the design names the test that would prove it, one developer writes the
 * change and that test, and a reviewer reads both. There is no reply for a tech lead or for QA: on a small job
 * nobody asks them, and a call to either would fail the run.
 */
export function smallShopScript(): Record<string, ScriptedReply[]> {
  const whole = shopScript();
  const design = (whole["architecture"] ?? []).at(-1) as Record<string, unknown>;
  return {
    "change_set:T-0": [FOR_THE_TEAM],
    prd: whole["prd"] ?? [],
    architecture: [{ use_tools: [{ tool: "read_file", path: "src/cart.js" }] }, { ...design, tests: ["test/discount.test.js"] }],
    "change_set:T-1": [{ taskId: "T-1", summary: "total takes a discount code, with its tests", files: [{ path: "src/discount.js", content: DISCOUNT }, { path: "test/discount.test.js", content: DISCOUNT_TEST }], edits: CART_EDITS }],
    review: whole["review"] ?? [],
    security_review: whole["security_review"] ?? [],
    release_note: whole["release_note"] ?? [],
  };
}

/** The change of one agent that has the job to itself: the code and its tests, sent as one. */
export const ONE_CHANGE = {
  taskId: "T-0",
  summary: "total takes a discount code. SAVE10 takes ten percent off, and any other code changes nothing.",
  files: [{ path: "src/discount.js", content: DISCOUNT }, { path: "test/discount.test.js", content: DISCOUNT_TEST }],
  edits: CART_EDITS,
};

/**
 * The same request done by one agent and read by a reviewer. There is no reply for anybody else: nobody writes
 * requirements, a design or a plan, and a call to anyone who does would fail the run.
 */
export function oneAgentScript(): Record<string, ScriptedReply[]> {
  return {
    "change_set:T-0": [{ use_tools: [{ tool: "read_file", path: "src/cart.js" }, { tool: "read_file", path: "test/cart.test.js" }] }, ONE_CHANGE],
    "review:T-0": [{ verdict: "approve", findings: [] }],
  };
}

/** Run a script and nothing else: a call it has no reply for fails the run. */
export async function runOnly(
  script: Record<string, ScriptedReply[]>,
  given?: Workspace,
  config: TeamConfigInput = {},
  more: Partial<RunOptions> = {},
): Promise<{ result: RunResult; provider: ScriptedProvider; workspace: Workspace }> {
  const workspace = given ?? (await shop());
  const provider = new ScriptedProvider(script);
  const result = await runTeam({
    request: { title: "Add discount codes", body: "total should accept a discount code. SAVE10 takes 10% off." },
    workspace,
    provider,
    config: { developers: 2, testCommand: "node --test", models: { fast: "f", strong: "s" }, team: "sized", ...config },
    approve: approveAll,
    ...more,
  });
  return { result, provider, workspace };
}

export async function runShop(
  script: Record<string, ScriptedReply[]> = {},
  /** The shop to run in, when it is not the plain one. */
  given?: Workspace,
  /** What this run is configured with beyond the usual. */
  config: TeamConfigInput = {},
  /** What else the run is given: what the roles are told, or when it is stopped, for two. */
  more: Partial<RunOptions> = {},
): Promise<{ result: RunResult; provider: ScriptedProvider; workspace: Workspace }> {
  const workspace = given ?? (await shop());
  const provider = new ScriptedProvider({ ...shopScript(), ...script });
  const result = await runTeam({
    request: { title: "Add discount codes", body: "total should accept a discount code. SAVE10 takes 10% off." },
    workspace,
    provider,
    config: { developers: 2, testCommand: "node --test", models: { fast: "f", strong: "s" }, ...config },
    approve: approveAll,
    ...more,
  });
  return { result, provider, workspace };
}

