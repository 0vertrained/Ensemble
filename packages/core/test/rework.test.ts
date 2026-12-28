import { describe, expect, it } from "vitest";
import type { RunEvent, ScriptedReply } from "../src/index.js";
import { CART, CART_EDITS, CART_TEST, CART_WITH_DISCOUNT, runShop, shopScript, smallShopScript } from "./shop.js";

const approve = { verdict: "approve", findings: [] };
const gates = (events: RunEvent[], gate: string) =>
  events.flatMap((e) => (e.type === "gate.evaluated" && e.gate === gate ? [e] : []));

/**
 * The first real run on a real project failed like this: the tests found a
 * problem, the developer fixed it, the reviewer objected to something else,
 * and the next version dropped the fix because nobody was still asking for it.
 */
describe("a task reopened after a failed test run", () => {
  const [signature, sum, apply] = CART_EDITS;
  // First version: takes a code but never applies it, so the discount tests fail.
  const ignoresCode = { taskId: "T-2", summary: "accept a code", edits: [signature] };
  const fix = { taskId: "T-2", summary: "apply the code", edits: [sum, apply] };
  const restyle = { taskId: "T-2", summary: "add a comment", edits: [{ path: "src/cart.js", find: "  const sum", replace: "  // Add up, then discount.\n  const sum" }] };
  const objection = { verdict: "request_changes", findings: [{ severity: "major", file: "src/cart.js", comment: "Explain the two steps in a comment.", shows: "whoever reads total finds no word on its two steps" }] };

  const run = () =>
    runShop({
      "change_set:T-2": [ignoresCode, fix, restyle],
      "review:T-2": [approve, objection, approve],
      defect_report: [{ defects: [{ owner: "T-2", description: "total ignores the discount code: SAVE10 gave 1000, expected 900." }] }],
    });

  it("keeps the reason in front of the developer through every review round", async () => {
    const { result, provider } = await run();
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");

    const developer = provider.requests.filter((r) => r.kind === "change_set" && r.subject === "T-2").map((r) => r.prompt);
    expect(developer).toHaveLength(3);
    expect(developer[0]).not.toContain("Why this task was reopened");
    for (const prompt of developer.slice(1)) {
      expect(prompt).toContain("## Why this task was reopened");
      expect(prompt).toContain("total ignores the discount code");
      expect(prompt).toContain("must keep fixing it whatever else you are asked to change");
    }
    expect(developer[1]).not.toContain("What the reviewer asked for");
    expect(developer[2]).toContain("## What the reviewer asked for");
    expect(developer[2]).toContain("Explain the two steps in a comment.");
  });

  it("tells the reviewer why the task was reopened and what it said before", async () => {
    const { provider } = await run();
    const reviews = provider.requests.filter((r) => r.kind === "review" && r.subject === "T-2").map((r) => r.prompt);
    expect(reviews).toHaveLength(3);
    expect(reviews[0]).not.toContain("Why this task was reopened");
    expect(reviews[1]).toContain("## Why this task was reopened");
    expect(reviews[1]).toContain("a version without the fix is a defect");
    expect(reviews[1]).not.toContain("Your earlier findings on this task");
    expect(reviews[2]).toContain("## Your earlier findings on this task");
    expect(reviews[2]).toContain("Round 1:\n- [major] src/cart.js: Explain the two steps in a comment.");
    expect(reviews[2]).toContain("Never ask for the opposite of something you asked for before");
  });
});

describe("what stops a change at review", () => {
  it("lets a change through when the reviewer lists nothing above minor", async () => {
    const preference = { verdict: "request_changes", findings: [{ severity: "minor", comment: "I would name this subtotal." }] };
    const { result, provider } = await runShop({ "review:T-2": [preference] });

    expect(result.status).toBe("succeeded");
    expect(result.events.some((e) => e.type === "rework.requested")).toBe(false);
    expect(gates(result.events, "review").map((g) => [g.subject, g.passed, g.detail])).toContainEqual([
      "T-2",
      true,
      "approved: 1 minor finding(s) noted, none blocking",
    ]);
    expect(provider.requests.filter((r) => r.kind === "change_set" && r.subject === "T-2")).toHaveLength(1);
  });

  it("sends back only the blocking findings", async () => {
    const mixed = {
      verdict: "request_changes",
      findings: [
        { severity: "blocker", file: "src/cart.js", comment: "total returns undefined.", shows: "total([]) gives undefined and should give 0" },
        { severity: "minor", comment: "I would name this subtotal." },
      ],
    };
    const { result } = await runShop({ "review:T-2": [mixed, approve] });
    const rework = result.events.find((e) => e.type === "rework.requested");
    expect(rework?.type === "rework.requested" && rework.reasons).toEqual(["[blocker] src/cart.js: total returns undefined. What shows it: total([]) gives undefined and should give 0"]);
  });

  it("tells the reviewer what counts as a defect", async () => {
    const { provider } = await runShop();
    const review = provider.requests.find((r) => r.kind === "review")?.prompt ?? "";
    expect(review).toContain("Ask for changes only when you find a defect");
    expect(review).toContain("A different way of writing the same computation is not a defect");
  });
});

describe("a change that would wipe a file", () => {
  it("is put to the developer that sent it, on the whole team and on a small job, before anybody reads it", async () => {
    const own = (shopScript()["change_set:T-2"] ?? [])[0] as ScriptedReply;
    const wiped = { taskId: "T-2", summary: "total applies a code", files: [{ path: "src/cart.js", content: "" }] };
    const { result, workspace } = await runShop({ "change_set:T-2": [wiped, own] });
    expect(result.status).toBe("succeeded");
    expect(await workspace.read("src/cart.js")).toBe(CART_WITH_DISCOUNT);
    const asked = (events: readonly RunEvent[]) => events.flatMap((event) => (event.type === "artifact.rejected" && event.kind === "change_set" ? [event.errors] : []));
    expect(asked(result.events)).toEqual([[expect.stringMatching(/^src\/cart\.js has nothing in it with your change, and has \d+ lines now\. To leave it as it is, leave it out of your change\./)]]);
    const small = (smallShopScript()["change_set:T-1"] ?? []).at(-1) as { files: object[] };
    const job = await runShop({ ...smallShopScript(), "change_set:T-1": [{ ...small, edits: [], files: [...small.files, { path: "src/cart.js", content: "" }] }, small] }, undefined, { team: "short" });
    expect(job.result.status).toBe("succeeded");
    expect(asked(job.result.events)).toEqual([[expect.stringMatching(/^src\/cart\.js has nothing in it/)]]);
  });
});

describe("tests that were in the repository before the run", () => {
  it("cannot be replaced by QA", async () => {
    const suite = shopScript()["test_suite"]?.[1] as { files: { path: string; content: string }[]; covers: object[] };
    const overwrite = { ...suite, files: [{ path: "test/cart.test.js", content: suite.files[0]?.content ?? "" }] };
    const { result, workspace } = await runShop({ test_suite: [overwrite, suite] });

    expect(result.status).toBe("succeeded");
    const rejected = result.events.find((e) => e.type === "artifact.rejected" && e.kind === "test_suite");
    expect(rejected?.type === "artifact.rejected" && rejected.errors[0]).toContain(
      "test/cart.test.js was already in the repository, and replacing it would delete the tests it holds",
    );
    expect(await workspace.read("test/cart.test.js")).toBe(CART_TEST);
  });
});

/** Two tasks that own the same file, one after the other, as a real tech lead planned it. */
describe("a file that more than one task owns", () => {
  const RATES_WRONG = "export const RATES = { SAVE10: 0.2 };\n";
  const RATES = "export const RATES = { SAVE10: 0.1 };\n";
  const DISCOUNT = `import { RATES } from "./rates.js";

export function applyDiscount(cents, code) {
  return Math.round(cents * (1 - (RATES[code] ?? 0)));
}
`;
  const script = (): Record<string, ScriptedReply[]> => {
    const base = shopScript();
    const architecture = structuredClone(base["architecture"]?.[1]) as { components: { name: string; responsibility: string; files: string[] }[] };
    architecture.components.push({ name: "rates", responsibility: "The discount rates", files: ["src/rates.js"] });
    return {
      architecture: [base["architecture"]?.[0] as ScriptedReply, architecture],
      task_plan: [
        {
          tasks: [
            { id: "T-1", title: "Rates and signature", description: "Add the rates; total accepts a code.", files: ["src/rates.js", "src/cart.js"], dependsOn: [], criteria: ["AC-1", "AC-2"] },
            { id: "T-2", title: "Apply the discount", description: "total applies the code.", files: ["src/discount.js", "src/cart.js"], dependsOn: ["T-1"], criteria: ["AC-1", "AC-2"] },
          ],
        },
      ],
      "change_set:T-1": [
        { taskId: "T-1", summary: "rates and signature", files: [{ path: "src/rates.js", content: RATES_WRONG }], edits: [{ path: "src/cart.js", find: "total(items)", replace: "total(items, code)" }] },
        { taskId: "T-1", summary: "correct the rate", files: [{ path: "src/rates.js", content: RATES }] },
      ],
      "change_set:T-2": [
        {
          taskId: "T-2",
          summary: "apply the discount",
          files: [{ path: "src/discount.js", content: DISCOUNT }],
          edits: [{ ...CART_EDITS[0], find: "export function total(items, code) {" }, CART_EDITS[1], CART_EDITS[2]],
        },
      ],
      defect_report: [{ defects: [{ owner: "T-1", description: "SAVE10 takes 20% off; the rate should be 0.1." }] }],
    };
  };

  it("keeps the second task's work when the first task is reopened", async () => {
    const { result, workspace } = await runShop(script());
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    // T-1's fix touched only rates.js. Its old copy of cart.js, from before T-2, must not come back.
    expect(await workspace.read("src/cart.js")).toBe(CART_WITH_DISCOUNT);
    expect(await workspace.read("src/rates.js")).toBe(RATES);
    expect(gates(result.events, "tests").map((g) => g.passed)).toEqual([false, true]);
  });

  it("shows the tech lead and the security reviewer the file once, as it is now", async () => {
    const { provider } = await runShop(script());
    for (const kind of ["defect_report", "security_review"] as const) {
      const prompt = provider.requests.find((r) => r.kind === kind)?.prompt ?? "";
      expect(prompt.match(/^### src\/cart\.js/gm), kind).toHaveLength(1);
      expect(prompt, kind).toContain("applyDiscount(sum, code)");
    }
    expect(CART).not.toContain("applyDiscount");
  });
});
