import { describe, expect, it } from "vitest";
import type { RunEvent } from "../src/index.js";
import { runDemo } from "./helpers.js";
import { CART, CART_EDITS, CART_TEST, CART_WITH_DISCOUNT, runShop, shop, shopScript } from "./shop.js";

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
      "architect read_file test/cart.test.js ok",
      "architect search total( ok",
      "qa read_file test/cart.test.js ok",
      "qa read_file src/cart.js refused",
    ]);
    const qa = provider.requests.filter((r) => r.kind === "test_suite").at(-1)?.prompt ?? "";
    expect(qa).toContain("total multiplies price by quantity");
    expect(qa).toContain("src/cart.js is part of the change you are testing");
    expect(qa).not.toContain("applyDiscount(sum, code)");
  });

  it("shows the roles that design and build the part of the code's map nearest to their work", async () => {
    const { result, provider } = await runShop({
      // The architect asks the map before it designs: where the name is defined, and what answers a question.
      architecture: [{ use_tools: [{ tool: "read_file", path: "src/cart.js" }, { tool: "find_symbol", name: "total" }, { tool: "find_code", query: "add up the items of a cart" }, { tool: "outline", path: "src/cart.js" }] }, ...(shopScript()["architecture"] ?? []).slice(1)],
    });
    expect(result.status).toBe("succeeded");
    // The log says what the map held when the team began, before anyone was asked anything: the shop's package
    // file, its one file of code with the one function in it, and its test.
    const mapped = result.events.findIndex((event) => event.type === "code.mapped");
    expect(result.events[mapped]).toMatchObject({ type: "code.mapped", files: 3, symbols: 1, partial: false });
    expect(mapped).toBeLessThan(result.events.findIndex((event) => event.type === "agent.called"));
    expect(result.events.filter((event) => event.type === "code.mapped")).toHaveLength(1);
    const MAP = "## A map of the code nearest to this work: each file, then what it defines and on which line";
    // The architect starts with the file the request is about, and what it defines, before it has looked at anything.
    const architect = provider.requests.filter((r) => r.role === "architect").map((r) => r.prompt);
    expect(architect[0]).toContain(`${MAP}\n`);
    expect(architect[0]).toContain("src/cart.js (3 lines)\n  1  export function total(items)");
    // And is told of the three ways to ask the map, and answered by them.
    expect(architect[0]).toContain('{"tool": "find_symbol", "name": "formatPace"}');
    expect(architect[1]).toContain('"total" is defined in:\n  src/cart.js:1  export function total(items)');
    expect(architect[1]).toContain("src/cart.js, lines 1-3: total (found by its words)");
    expect(architect[1]).toContain("src/cart.js, 3 lines. It defines, by line:\n1  export function total(items)");
    expect(used(result.events).slice(0, 4)).toEqual(["architect read_file src/cart.js ok", "architect find_symbol total ok", "architect find_code add up the items of a cart ok", "architect outline src/cart.js ok"]);

    // A developer's map is of what is around its task. Its own files are shown to it whole, so they are not on it.
    const second = provider.requests.find((r) => r.kind === "change_set" && r.prompt.includes('"id": "T-2"'))?.prompt ?? "";
    expect(second).toContain(`${MAP}\n`);
    expect(second).toContain("src/discount.js (6 lines)\n  3  export function applyDiscount(cents, code)");
    expect(second.slice(second.indexOf(MAP)).split("\n## ")[0]).not.toContain("src/cart.js (");
    // Nothing in the project has a word in common with the first task, so that developer is shown no map at all.
    const first = provider.requests.find((r) => r.kind === "change_set" && r.prompt.includes('"id": "T-1"'))?.prompt ?? "";
    expect(first).not.toContain(MAP);

    // QA is shown no file the run changes, on a map or anywhere else. Here that leaves nothing to put on one.
    const qa = provider.requests.filter((r) => r.kind === "test_suite").map((r) => r.prompt);
    for (const prompt of qa) {
      expect(prompt).not.toContain(MAP);
      expect(prompt).not.toContain("export function applyDiscount");
    }
    // The planner and the product owner do not look at code, and are shown no map.
    for (const request of provider.requests.filter((r) => r.role === "tech_lead" || r.role === "product_owner")) expect(request.prompt).not.toContain(MAP);
  });

  it("works as it did before there was a map when the map is switched off", async () => {
    const { result, provider } = await runShop({}, undefined, { codeMap: false });
    expect(result.status).toBe("succeeded");
    expect(result.events.some((event) => event.type === "code.mapped")).toBe(false);
    for (const request of provider.requests) {
      expect(request.prompt).not.toContain("A map of the code");
      // The three ways to ask a map are not offered where there is none to ask.
      expect(request.prompt).not.toContain('"tool": "find_code"');
      expect(request.prompt).not.toContain('"tool": "outline"');
    }
    expect(provider.requests.some((request) => request.prompt.includes('"tool": "read_file"'))).toBe(true);
  });

  it("sums up the folders of a repository too large to list", async () => {
    const workspace = await shop();
    await workspace.write(Array.from({ length: 320 }, (_, n) => ({ path: `assets/icons/icon${n}.svg`, content: "" })));
    const { provider } = await runShop({}, workspace);
    const owner = provider.requests.find((r) => r.role === "product_owner")?.prompt ?? "";
    expect(owner).toContain("## The repository's folders\n");
    expect(owner).toContain("323 files, too many to list. Each folder, with how many files are in it and below it:\nassets/ (320 files)\nassets/icons/ (320 files)\nsrc/ (1 file)\ntest/ (1 file)\n(list a folder to see its files)");
    expect(owner).not.toContain("assets/icons/icon0.svg");
    expect(owner).not.toContain("## Files in the repository");
    // A small repository is listed as it always was.
    const small = (await runShop()).provider.requests.find((r) => r.role === "product_owner")?.prompt ?? "";
    expect(small).toContain("## Files in the repository\n");
    expect(small).toContain("src/cart.js");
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
        { verdict: "request_changes", findings: [{ severity: "major", file: "src/cart.js", comment: "total never returns the sum", shows: "total([]) gives undefined and should give 0" }] },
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
