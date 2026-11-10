import { describe, expect, it } from "vitest";
import type { RunEvent } from "../src/index.js";
import { runDemo } from "./helpers.js";
import { CART, CART_EDITS, CART_TEST, CART_WITH_DISCOUNT, runShop, shopScript } from "./shop.js";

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
    // Both roles looked for themselves, so nothing had to be read for them.
    expect(result.events.filter((e) => e.type === "artifact.rejected")).toEqual([]);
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

  it("shows the architect the code when it designs without looking", async () => {
    const design = shopScript()["architecture"]?.[1] as object;
    const { result, provider } = await runShop({ architecture: [design, design] });

    expect(result.status).toBe("succeeded");
    expect(used(result.events).slice(0, 1)).toEqual(["architect read_file src/cart.js ok"]);
    const [first, second] = provider.requests.filter((r) => r.role === "architect").map((r) => r.prompt);
    expect(first).toContain("so far you have seen only its file names");
    expect(second).toContain("Your reply relies on src/cart.js, which you had not read");
    expect(second).toContain("1 | export function total(items) {");
    // src/discount.js is new, so there was nothing to read for it.
    expect(second).not.toContain("read_file src/discount.js");
  });

  it("shows QA an existing test when it writes tests without looking", async () => {
    const suite = shopScript()["test_suite"]?.[1] as object;
    const { result, provider } = await runShop({ test_suite: [suite, suite] });

    expect(result.status).toBe("succeeded");
    expect(used(result.events).filter((u) => u.startsWith("qa"))).toEqual(["qa read_file test/cart.test.js ok"]);
    const second = provider.requests.filter((r) => r.kind === "test_suite")[1]?.prompt ?? "";
    expect(second).toContain("Your reply relies on test/cart.test.js, which you had not read");
    expect(second).toContain("total multiplies price by quantity");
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
