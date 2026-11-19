import { mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CodeMap, Lookup, RepoTools, isSensitivePath, type Workspace } from "../src/index.js";
import { tempWorkspace } from "./helpers.js";

async function repo(): Promise<Workspace> {
  const ws = await tempWorkspace();
  await ws.write([
    { path: "README.md", content: "# Shop\n" },
    { path: "src/cart.js", content: "export function total(items) {\n  return items.reduce((sum, i) => sum + i.price, 0);\n}\n" },
    { path: "src/tax.js", content: "export const TAX_RATE = 0.2;\nexport const withTax = (n) => n * (1 + TAX_RATE);\n" },
    { path: "test/cart.test.js", content: "import { total } from '../src/cart.js';\n" },
    { path: ".env", content: "API_KEY=do-not-show\n" },
    { path: "node_modules/dep/index.js", content: "export const TAX_RATE = 99;\n" },
  ]);
  return ws;
}

describe("repository tools", () => {
  it("lists files, leaving out dependencies", async () => {
    const tools = new RepoTools(await repo());
    const all = await tools.run({ tool: "list_files" });
    expect(all.ok).toBe(true);
    expect(all.output).toContain("src/cart.js");
    expect(all.output).not.toContain("node_modules");

    const src = await tools.run({ tool: "list_files", dir: "./src/" });
    expect(src.output).toContain("2 file(s) under src");
    expect(src.output).not.toContain("README.md");
  });

  it("summarizes a directory that is too large to list", async () => {
    const ws = await tempWorkspace();
    await ws.write([
      ...Array.from({ length: 320 }, (_, i) => ({ path: `src/gen/file${i}.js`, content: "" })),
      { path: "src/main.js", content: "" },
    ]);
    const result = await new RepoTools(ws).run({ tool: "list_files", dir: "src" });
    expect(result.output).toContain("src/gen/ (320 files)");
    expect(result.output).toContain("src/main.js");
    expect(result.output).not.toContain("file17.js");
  });

  it("reads a file with line numbers and honors a line range", async () => {
    const tools = new RepoTools(await repo());
    const whole = await tools.run({ tool: "read_file", path: "src/cart.js" });
    expect(whole.output).toContain("src/cart.js, lines 1-3 of 3");
    expect(whole.output).toContain("2 |   return items.reduce");

    const part = await tools.run({ tool: "read_file", path: "src/cart.js", startLine: 2, endLine: 2 });
    expect(part.output).toContain("lines 2-2 of 3");
    expect(part.output).not.toContain("export function total");
    expect(part.output).toContain("1 more lines. Ask again with startLine 3");
  });

  it("returns a long file in pieces", async () => {
    const ws = await tempWorkspace();
    await ws.write([{ path: "big.txt", content: Array.from({ length: 1000 }, (_, i) => `line ${i + 1}`).join("\n") }]);
    const tools = new RepoTools(ws);
    const first = await tools.run({ tool: "read_file", path: "big.txt" });
    expect(first.output).toContain("lines 1-400 of 1000");
    const next = await tools.run({ tool: "read_file", path: "big.txt", startLine: 401 });
    expect(next.output).toContain("401 | line 401");
  });

  it("searches for exact text, case-insensitive unless asked otherwise", async () => {
    const tools = new RepoTools(await repo());
    const found = await tools.run({ tool: "search", query: "tax_rate" });
    expect(found.output).toContain("src/tax.js:1: export const TAX_RATE = 0.2;");
    expect(found.output).toContain("found in 1 file(s)");
    expect(found.output).not.toContain("node_modules");

    const strict = await tools.run({ tool: "search", query: "tax_rate", caseSensitive: true });
    expect(strict.output).toContain("No line contains");

    const scoped = await tools.run({ tool: "search", query: "total", dir: "test" });
    expect(scoped.output).toContain("test/cart.test.js:1");
    expect(scoped.output).not.toContain("src/cart.js:");
  });

  it("treats the query as text, never as a pattern", async () => {
    const tools = new RepoTools(await repo());
    const result = await tools.run({ tool: "search", query: "(a+)+$" });
    expect(result.ok).toBe(true);
    expect(result.output).toContain("No line contains");
  });

  it("never shows a file that may hold secrets", async () => {
    const tools = new RepoTools(await repo());
    const read = await tools.run({ tool: "read_file", path: ".env" });
    expect(read.ok).toBe(false);
    expect(read.output).not.toContain("do-not-show");
    const search = await tools.run({ tool: "search", query: "API_KEY" });
    expect(search.output).not.toContain("do-not-show");

    for (const secret of [".env", "config/.env.production", "deploy/id_rsa", "certs/server.pem", ".npmrc", "secrets.yaml"]) {
      expect(isSensitivePath(secret), secret).toBe(true);
    }
    for (const fine of [".env.example", "src/environment.js", "docs/keys.md", "src/secretary.js"]) {
      expect(isSensitivePath(fine), fine).toBe(false);
    }
  });

  it("refuses paths outside the repository and files behind links", async () => {
    const ws = await repo();
    const outside = await mkdtemp(path.join(tmpdir(), "ensemble-outside-"));
    await writeFile(path.join(outside, "private.txt"), "outside the workspace");
    await symlink(path.join(outside, "private.txt"), path.join(ws.root, "linked.txt"));
    await symlink(outside, path.join(ws.root, "linked-dir"));
    const tools = new RepoTools(ws);

    for (const p of ["../private.txt", "/etc/passwd", "linked.txt", "linked-dir/private.txt", ".git/config", "node_modules/dep/index.js"]) {
      const result = await tools.run({ tool: "read_file", path: p });
      expect(result.ok, p).toBe(false);
      expect(result.output, p).not.toContain("outside the workspace");
    }
    const search = await tools.run({ tool: "search", query: "outside the workspace" });
    expect(search.output).toContain("No line contains");
  });

  it("hides the files an agent is not meant to see", async () => {
    const tools = new RepoTools(await repo(), {
      hidden: (p) => (p.startsWith("src/") ? `${p} is the code under test` : undefined),
    });
    const read = await tools.run({ tool: "read_file", path: "src/cart.js" });
    expect(read).toEqual({ ok: false, output: "src/cart.js is the code under test" });
    const search = await tools.run({ tool: "search", query: "total" });
    expect(search.output).toContain("test/cart.test.js:1");
    expect(search.output).not.toContain("src/cart.js:");
  });

  it("reports a missing, binary or empty file instead of failing", async () => {
    const ws = await repo();
    await writeFile(path.join(ws.root, "logo.png"), Buffer.from([0x89, 0x50, 0x00, 0x01]));
    const tools = new RepoTools(ws);
    expect((await tools.run({ tool: "read_file", path: "src/nope.js" })).output).toContain("does not exist");
    expect((await tools.run({ tool: "read_file", path: "logo.png" })).output).toContain("binary");
    await ws.write([{ path: "empty.txt", content: "" }]);
    expect(await tools.run({ tool: "read_file", path: "empty.txt" })).toEqual({ ok: true, output: "empty.txt is empty" });
    const past = await tools.run({ tool: "read_file", path: "src/cart.js", startLine: 50 });
    expect(past.output).toContain("lines 3-3 of 3");
  });

  it("says what a file defines, each with its line, where the run has a map of the code", async () => {
    const ws = await repo();
    const tools = new RepoTools(ws, { map: new CodeMap(ws) });
    // With a map an agent is told of three more ways to look. Without one it is not.
    for (const name of ["find_code", "find_symbol", "outline"]) expect(tools.describe()).toContain(`"tool": "${name}"`);
    expect(new RepoTools(ws).describe()).not.toContain("find_code");

    const outline = await tools.run({ tool: "outline", path: "./src/tax.js" });
    expect(outline).toEqual({ ok: true, output: "src/tax.js, 2 lines. It defines, by line:\n1  export const TAX_RATE = 0.2;\n2  export const withTax = (n) => n * (1 + TAX_RATE);" });
    expect((await tools.run({ tool: "outline", path: "README.md" })).output).toBe("README.md, 1 lines. Nothing in it has the shape of a definition. Use read_file to see it.");
    expect((await tools.run({ tool: "outline", path: "src/nowhere.js" })).output).toBe("src/nowhere.js does not exist. Use list_files to see what does.");
    expect((await tools.run({ tool: "outline", path: ".env" })).output).toContain("may hold secrets");
    expect((await tools.run({ tool: "outline", path: "../x.js" })).ok).toBe(false);
    // Without a map the request is turned down in words that say what to use.
    expect(await new RepoTools(ws).run({ tool: "outline", path: "src/tax.js" })).toEqual({ ok: false, output: "There is no map of the code in this run. Use read_file." });
  });

  it("says where a name is defined and which lines use it", async () => {
    const ws = await repo();
    const tools = new RepoTools(ws, { map: new CodeMap(ws) });
    const found = await tools.run({ tool: "find_symbol", name: "total" });
    expect(found).toEqual({
      ok: true,
      output: ['"total" is defined in:', "  src/cart.js:1  export function total(items)", "It is used on these lines:", "  test/cart.test.js:1: import { total } from '../src/cart.js';"].join("\n"),
    });
    // What is installed is no part of the project, and a file that may hold secrets is never read.
    const rate = await tools.run({ tool: "find_symbol", name: "TAX_RATE" });
    expect(rate.output).toContain("src/tax.js:1  export const TAX_RATE = 0.2;");
    expect(rate.output).toContain("src/tax.js:2: export const withTax = (n) => n * (1 + TAX_RATE);");
    expect(rate.output).not.toContain("node_modules");
    expect((await tools.run({ tool: "find_symbol", name: "API_KEY" })).output).toBe('Nothing the map of the code reads defines or uses "API_KEY". It goes by whole names: try search for part of one.');
    expect((await tools.run({ tool: "find_symbol", name: "reduce" })).output).toContain('No file defines "reduce" in a way the map can tell.');
  });

  it("finds the passages of code that answer a question, with their lines", async () => {
    const ws = await repo();
    const tools = new RepoTools(ws, { map: new CodeMap(ws) });
    const found = await tools.run({ tool: "find_code", query: "add up the price of the items" });
    expect(found.ok).toBe(true);
    expect(found.output.split("\n").slice(0, 6)).toEqual([
      '"add up the price of the items": one passage, best first. Read more of one with read_file.',
      "",
      "src/cart.js, lines 1-3: total (found by its words)",
      "1 | export function total(items) {",
      "2 |   return items.reduce((sum, i) => sum + i.price, 0);",
      "3 | }",
    ]);
    expect((await tools.run({ tool: "find_code", query: "xylophone" })).output).toBe('No passage of the code shares a word with "xylophone". Ask with other words, or use search for an exact text.');
  });

  it("tells an agent nothing from a file it may not see, by any of the three", async () => {
    const ws = await repo();
    const tools = new RepoTools(ws, { map: new CodeMap(ws), hidden: (path) => (path === "src/cart.js" ? "part of the change you are testing" : undefined) });
    expect((await tools.run({ tool: "outline", path: "src/cart.js" })).output).toBe("part of the change you are testing");
    const found = await tools.run({ tool: "find_symbol", name: "total" });
    // The line of a file it may see is shown as it is. Where the name is defined, in the file it may not see, is not.
    expect(found.output).not.toContain("is defined in");
    expect(found.output).not.toContain("export function total");
    expect(found.output).toContain("test/cart.test.js:1");
    expect((await tools.run({ tool: "find_code", query: "add up the price of the items" })).output).not.toContain("src/cart.js");
  });

  it("says so with every answer from a map that holds part of the project, so that what was not found is not taken to be absent", async () => {
    const ws = await repo();
    const map = new CodeMap(ws, { limits: { files: 1 } });
    const tools = new RepoTools(ws, { map });
    const part = "The map of the code holds part of this project, which is larger than it reads. search looks through every file.";
    const held = (await ws.list()).find((file) => file.endsWith(".js")) as string;
    expect((await tools.run({ tool: "outline", path: held })).output).not.toContain(part);
    const other = (await ws.list()).find((file) => file.endsWith(".js") && file !== held) as string;
    expect(await tools.run({ tool: "outline", path: other })).toEqual({ ok: false, output: `${other} is not on the map of the code: the project is larger than the map holds. Use read_file.` });
    expect((await tools.run({ tool: "find_symbol", name: "noSuchName" })).output).toBe(`Nothing the map of the code reads defines or uses "noSuchName". It goes by whole names: try search for part of one.\n\n${part}`);
    expect((await tools.run({ tool: "find_code", query: "xylophone" })).output.endsWith(`\n\n${part}`)).toBe(true);
    expect((await tools.run({ tool: "find_code", query: "tax" })).output.endsWith(`\n\n${part}`)).toBe(true);
    // A map that holds everything says nothing of the kind.
    expect((await new RepoTools(ws, { map: new CodeMap(ws) }).run({ tool: "find_code", query: "tax" })).output).not.toContain(part);
  });

  it("says which definition a later piece of a long one is more of, and how many more files hold a name than were read", async () => {
    const ws = await tempWorkspace();
    await ws.write([
      { path: "src/long.js", content: `export function settle(order) {\n${Array.from({ length: 70 }, (_, n) => `  order.step${n}();`).join("\n")}\n  return order.refund.amount;\n}\n` },
      { path: "src/shared.js", content: "export function shared() {\n  return 1;\n}\n" },
      ...Array.from({ length: 82 }, (_, n) => ({ path: `src/use/u${String(n).padStart(2, "0")}.js`, content: `import { shared } from "../shared.js";\nexport const v${n} = shared();\n` })),
    ]);
    const tools = new RepoTools(ws, { map: new CodeMap(ws) });
    expect((await tools.run({ tool: "find_code", query: "the amount of a refund" })).output).toContain("src/long.js, lines 61-73: more of settle (found by its words)");
    const used = (await tools.run({ tool: "find_symbol", name: "shared" })).output;
    expect(used).toContain('"shared" is defined in:\n  src/shared.js:1  export function shared()');
    expect(used).toContain("It is used on these lines, and 118 more, and more in 3 other files that hold the name:");
  });

  it("accepts up to four requests in one lookup", () => {
    const one = { tool: "read_file", path: "a.js" };
    expect(Lookup.safeParse({ use_tools: [one] }).success).toBe(true);
    expect(Lookup.safeParse({ use_tools: [] }).success).toBe(false);
    expect(Lookup.safeParse({ use_tools: Array(5).fill(one) }).success).toBe(false);
    expect(Lookup.safeParse({ use_tools: [{ tool: "run_command", command: "rm -rf /" }] }).success).toBe(false);
  });
});
