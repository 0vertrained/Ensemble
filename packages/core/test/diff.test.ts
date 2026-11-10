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
