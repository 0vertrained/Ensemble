import { describe, expect, it } from "vitest";
import { renderChange, unifiedDiff } from "../src/index.js";
import { runShop } from "./shop.js";

const numbered = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`);

/** Apply a unified diff to its source. If this reproduces the target, the diff is right. */
function patch(before: string, diff: string): string {
  const source = before.split("\n");
  if (source.at(-1) === "") source.pop();
  const out: string[] = [];
  let at = 0;
  for (const line of diff.split("\n")) {
    const header = /^@@ -(\d+),\d+ \+\d+,\d+ @@$/.exec(line);
    if (header) {
      const start = Number(header[1]) - 1;
      out.push(...source.slice(at, start));
      at = start;
    } else if (line.startsWith("+")) out.push(line.slice(1));
    else if (line.startsWith("-")) {
      expect(source[at]).toBe(line.slice(1));
      at += 1;
    } else {
      expect(source[at]).toBe(line.slice(1));
      out.push(source[at++] as string);
    }
  }
  out.push(...source.slice(at));
  return out.join("\n") + "\n";
}

describe("unified diff", () => {
  it("is empty when nothing changed", () => {
    expect(unifiedDiff("a\nb\n", "a\nb\n")).toBe("");
  });

  it("shows a changed line with its surroundings", () => {
    const before = numbered(20);
    const after = [...before];
    after[9] = "line ten";
    expect(unifiedDiff(before.join("\n") + "\n", after.join("\n") + "\n", 2)).toBe(
      ["@@ -8,5 +8,5 @@", " line 8", " line 9", "-line 10", "+line ten", " line 11", " line 12"].join("\n"),
    );
  });

  it("splits distant changes into separate hunks and merges near ones", () => {
    const before = numbered(60);
    const far = [...before];
    far[4] = "changed 5";
    far[49] = "changed 50";
    expect(unifiedDiff(before.join("\n"), far.join("\n"), 3).match(/^@@/gm)).toHaveLength(2);

    const near = [...before];
    near[4] = "changed 5";
    near[8] = "changed 9";
    expect(unifiedDiff(before.join("\n"), near.join("\n"), 3).match(/^@@/gm)).toHaveLength(1);
  });

  it("produces a diff that rebuilds the new text, for edits of every kind", () => {
    const before = numbered(40).join("\n") + "\n";
    const cases: string[][] = [
      ["inserted at top", ...numbered(40)],
      [...numbered(40), "appended"],
      numbered(40).filter((_, i) => i !== 0 && i !== 20 && i !== 39),
      numbered(40).flatMap((l, i) => (i % 7 === 0 ? [l, `extra after ${l}`] : i % 11 === 0 ? [] : [l])),
      ["everything", "is", "different"],
      [],
    ];
    for (const lines of cases) {
      const after = lines.length === 0 ? "" : lines.join("\n") + "\n";
      const rebuilt = patch(before, unifiedDiff(before, after));
      expect(rebuilt === "\n" ? "" : rebuilt).toBe(after);
    }
  });

  it("shows a long file by what was changed in it, however far apart the changes are", () => {
    // An import at the top and a function near the end, in a file of three thousand lines.
    const lines = Array.from({ length: 3000 }, (_, i) => `line ${i}`);
    const before = `${lines.join("\n")}\n`;
    const after = `${lines.flatMap((line, i) => (i === 10 ? ["line ten"] : i === 2900 ? [line, "one more"] : [line])).join("\n")}\n`;
    expect(unifiedDiff(before, after, 1)).toBe(
      ["@@ -10,3 +10,3 @@", " line 9", "-line 10", "+line ten", " line 11", "@@ -2901,2 +2901,3 @@", " line 2900", "+one more", " line 2901"].join("\n"),
    );

    // Whatever is changed in such a file, the diff makes the one of the other, and names no more lines than were changed.
    let seed = 7;
    const pick = (n: number): number => (seed = (seed * 48_271) % 2_147_483_647) % n;
    for (const edits of [1, 7, 60, 400]) {
      // Many lines are alike, as blank lines and closing brackets are.
      const old = Array.from({ length: 2600 + pick(900) }, () => ["", "}", `  call(${pick(40)});`, `const n${pick(5_000)} = 1;`][pick(4)] as string);
      const now = [...old];
      let touched = 0;
      for (let n = 0; n < edits; n++) {
        const at = pick(now.length);
        const kind = pick(3);
        if (kind === 0) now.splice(at, 1);
        else if (kind === 1) now.splice(at, 0, `added ${n}`);
        else now[at] = `changed ${n}`;
        touched += kind === 2 ? 2 : 1;
      }
      const [was, is] = [`${old.join("\n")}\n`, `${now.join("\n")}\n`];
      const diff = unifiedDiff(was, is);
      expect(patch(was, diff)).toBe(is);
      expect(diff.split("\n").filter((line) => /^[+-]/.test(line)).length).toBeLessThanOrEqual(touched);
    }
  });

  it("does not take long over long files that were written to make it", () => {
    const alike = "x\n".repeat(200_000);
    const pairs: [string, string][] = [
      [`a\n${alike}b\n`, `c\n${alike}d\n`],
      [`a\n${alike}b\n`, `c\n${"x\n".repeat(199_000)}d\n`],
      [`a\n${"x\ny\n".repeat(100_000)}b\n`, `c\n${"y\nx\n".repeat(100_000)}d\n`],
      [`${"x\n".repeat(100_000)}${"y\n".repeat(100_000)}`, `${"y\n".repeat(100_000)}${"x\n".repeat(100_000)}`],
    ];
    const began = process.cpuUsage();
    for (const [before, after] of pairs) unifiedDiff(before, after);
    const { user, system } = process.cpuUsage(began);
    expect((user + system) / 1000).toBeLessThan(10_000);
  });

  it("handles a file too large to align without failing", () => {
    const before = Array.from({ length: 2500 }, (_, i) => `a${i}`).join("\n");
    const after = Array.from({ length: 2500 }, (_, i) => `b${i}`).join("\n");
    const diff = unifiedDiff(before, after);
    expect(diff.split("\n")).toHaveLength(5001);
  });
});

describe("how a change is shown to a reviewer", () => {
  it("shows a diff for a file that existed and full contents for a new one", () => {
    const shown = renderChange(
      [
        { path: "old.js", content: "const a = 2;\n" },
        { path: "new.js", content: "const b = 1;\n" },
        { path: "same.js", content: "same\n" },
      ],
      new Map([["old.js", "const a = 1;\n"], ["same.js", "same\n"]]),
    );
    expect(shown).toContain("### old.js (changes to the existing file)\n```diff\n@@ -1,1 +1,1 @@\n-const a = 1;\n+const a = 2;");
    expect(shown).toContain("### new.js\n```\nconst b = 1;");
    expect(shown).toContain("### same.js\n(no change to the existing file)");
  });

  it("gives the reviewer and the security reviewer a diff of an existing file", async () => {
    const { provider } = await runShop();
    for (const kind of ["review", "security_review"] as const) {
      const prompt = provider.requests.find((r) => r.kind === kind && (kind !== "review" || r.subject === "T-2"))?.prompt ?? "";
      expect(prompt, kind).toContain("### src/cart.js (changes to the existing file)");
      expect(prompt, kind).toContain("-export function total(items) {");
      expect(prompt, kind).toContain("+export function total(items, code) {");
      expect(prompt, kind).toContain("lines starting with - were removed");
    }
    // A new file is still shown whole, with no talk of diffs.
    const first = provider.requests.find((r) => r.kind === "review" && r.subject === "T-1")?.prompt ?? "";
    expect(first).toContain("### src/discount.js\n```\nconst CODES");
    expect(first).not.toContain("lines starting with -");
  });
});
