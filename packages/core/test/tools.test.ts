import { mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Lookup, RepoTools, isSensitivePath, type Workspace } from "../src/index.js";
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

  it("accepts up to four requests in one lookup", () => {
    const one = { tool: "read_file", path: "a.js" };
    expect(Lookup.safeParse({ use_tools: [one] }).success).toBe(true);
    expect(Lookup.safeParse({ use_tools: [] }).success).toBe(false);
    expect(Lookup.safeParse({ use_tools: Array(5).fill(one) }).success).toBe(false);
    expect(Lookup.safeParse({ use_tools: [{ tool: "run_command", command: "rm -rf /" }] }).success).toBe(false);
  });
});
