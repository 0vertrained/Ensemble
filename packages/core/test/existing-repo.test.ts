import { describe, expect, it } from "vitest";
import { ScriptedProvider, runTeam, type RunEvent, type RunResult, type ScriptedReply, type Workspace } from "../src/index.js";
import { approveAll, runDemo, tempWorkspace } from "./helpers.js";

/**
 * A small shop that already has code and a passing test. The request adds
 * discount codes, which means one new file and a change to an existing one.
 */
const CART = `export function total(items) {
  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}
`;
const CART_TEST = `import assert from "node:assert/strict";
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
const CART_WITH_DISCOUNT = `import { applyDiscount } from "./discount.js";

export function total(items, code) {
  const sum = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  return applyDiscount(sum, code);
}
`;
const CART_EDITS = [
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

export function shopScript(): Record<string, ScriptedReply[]> {
  return {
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
      { use_tools: [{ tool: "read_file", path: "src/cart.js" }, { tool: "search", query: "total(" }] },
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

export async function runShop(
  script: Record<string, ScriptedReply[]> = {},
): Promise<{ result: RunResult; provider: ScriptedProvider; workspace: Workspace }> {
  const workspace = await shop();
  const provider = new ScriptedProvider({ ...shopScript(), ...script });
  const result = await runTeam({
    request: { title: "Add discount codes", body: "total should accept a discount code. SAVE10 takes 10% off." },
    workspace,
    provider,
    config: { developers: 2, testCommand: "node --test", models: { fast: "f", strong: "s" } },
    approve: approveAll,
  });
  return { result, provider, workspace };
}

const used = (events: RunEvent[]) =>
  events.flatMap((e) => (e.type === "tool.used" ? [`${e.agent} ${e.tool} ${e.target} ${e.ok ? "ok" : "refused"}`] : []));

describe("a run in a repository that already has code", () => {
  it("reads the code, changes it, and keeps the old tests passing", async () => {
    const { result, provider, workspace } = await runShop();

    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    expect(await workspace.list()).toEqual(["package.json", "src/cart.js", "src/discount.js", "test/cart.test.js", "test/discount.test.js"]);
    expect(await workspace.read("test/cart.test.js")).toBe(CART_TEST);

    const run = result.events.find((e) => e.type === "command.ran");
    expect(run?.type === "command.ran" && run.exitCode).toBe(0);
    expect(run?.type === "command.ran" && run.outputTail).toMatch(/pass 3/);

    const architect = provider.requests.filter((r) => r.role === "architect").map((r) => r.prompt);
    expect(architect).toHaveLength(2);
    expect(architect[0]).toContain("The repository already has code");
    expect(architect[1]).toContain("1 | export function total(items) {");
  });

  it("gives tools to the roles that need them and to no one else", async () => {
    const { provider } = await runShop();
    const offered = new Set(provider.requests.filter((r) => r.prompt.includes("## Looking at the repository")).map((r) => r.role));
    expect([...offered].sort()).toEqual(["architect", "developer", "qa", "reviewer"]);
  });

  it("keeps QA from reading the code it is testing", async () => {
    const { result, provider } = await runShop();
    expect(used(result.events)).toEqual([
      "architect read_file src/cart.js ok",
      "architect search total( ok",
      "qa read_file test/cart.test.js ok",
      "qa read_file src/cart.js refused",
    ]);
    const qa = provider.requests.filter((r) => r.kind === "test_suite").at(-1)?.prompt ?? "";
    expect(qa).toContain("total multiplies price by quantity");
    expect(qa).toContain("src/cart.js is part of the change you are testing");
    expect(qa).not.toContain("applyDiscount(sum, code)");
  });

  it("tells the reviewer the repository still holds the old code", async () => {
    const { provider } = await runShop();
    const review = provider.requests.find((r) => r.kind === "review")?.prompt ?? "";
    expect(review).toContain("The change has not been applied yet");
  });

  it("will not plan a change to a file that holds secrets", async () => {
    const script = shopScript();
    const architecture = script["architecture"]?.[1] as { components: { files: string[] }[] };
    const leaky = structuredClone(architecture);
    leaky.components[0]?.files.push(".env");
    const { result } = await runShop({ architecture: [leaky, architecture] });
    expect(result.status).toBe("succeeded");
    const rejected = result.events.find((e) => e.type === "artifact.rejected");
    expect(rejected?.type === "artifact.rejected" && rejected.errors.join(" ")).toContain(".env is a kind of file that holds secrets");
  });

  it("applies a developer's edits to the existing file", async () => {
    const { result, provider, workspace } = await runShop();
    expect(await workspace.read("src/cart.js")).toBe(CART_WITH_DISCOUNT);

    const developer = provider.requests.find((r) => r.kind === "change_set" && r.subject === "T-2")?.prompt ?? "";
    expect(developer).toContain("## Current contents of your files");
    expect(developer).toContain("To change a file that already exists, use edits");
    // The reviewer judges the result of the edits, not the edits themselves.
    const review = provider.requests.find((r) => r.kind === "review" && r.subject === "T-2")?.prompt ?? "";
    expect(review).toContain("return applyDiscount(sum, code);");
    expect(result.events.some((e) => e.type === "files.written" && e.paths.includes("src/cart.js"))).toBe(true);
  });

  it("sends back an edit that does not match the file, and nothing lands until it does", async () => {
    const wrong = { taskId: "T-2", summary: "total applies a code", edits: [{ path: "src/cart.js", find: "function sum(", replace: "x" }] };
    const right = shopScript()["change_set:T-2"]?.[0] as object;
    const { result, provider, workspace } = await runShop({ "change_set:T-2": [wrong, right] });

    expect(result.status).toBe("succeeded");
    const retry = provider.requests.filter((r) => r.kind === "change_set" && r.subject === "T-2")[1]?.prompt ?? "";
    expect(retry).toContain("the find text is not in the file");
    expect(await workspace.read("src/cart.js")).toBe(CART_WITH_DISCOUNT);
  });

  it("will not let a developer edit a file another task owns", async () => {
    const sneaky = { taskId: "T-1", summary: "s", edits: [{ path: "src/cart.js", find: "items", replace: "things" }] };
    const { result, workspace } = await runShop({ "change_set:T-1": [sneaky] });
    expect(result.status).toBe("failed");
    expect(result.reason).toContain("src/cart.js is not owned by T-1");
    expect(await workspace.read("src/cart.js")).toBe(CART);
  });

  it("keeps earlier edits when a rework round changes something else", async () => {
    const [first, second, third] = CART_EDITS;
    const half = { taskId: "T-2", summary: "first half", edits: [first, second] };
    const rest = { taskId: "T-2", summary: "second half", edits: [third] };
    const { result, provider, workspace } = await runShop({
      "change_set:T-2": [half, rest],
      "review:T-2": [
        { verdict: "request_changes", findings: [{ severity: "major", file: "src/cart.js", comment: "total never returns the sum" }] },
        { verdict: "approve", findings: [] },
      ],
    });
    expect(result.status).toBe("succeeded");
    expect(await workspace.read("src/cart.js")).toBe(CART_WITH_DISCOUNT);
    const rework = provider.requests.filter((r) => r.kind === "change_set" && r.subject === "T-2")[1]?.prompt ?? "";
    expect(rework).toContain("## Your previous version");
    expect(rework).toContain("const sum = items.reduce(");
  });

  it("offers no tools when the repository is empty", async () => {
    const { provider } = await runDemo();
    for (const request of provider.requests) expect(request.prompt).not.toContain("Looking at the repository");
  });
});
