import { describe, expect, it } from "vitest";
import { ChangeSet, nothingIn, resolveChange } from "../src/index.js";

const FILE = `function area(w, h) {
  return w * h;
}

function perimeter(w, h) {
  return w + h;
}
`;
const base = new Map([["src/shape.js", FILE]]);
const change = (parts: object) => ChangeSet.parse({ taskId: "T-1", summary: "s", ...parts });
const problemsOf = (parts: object, files = base) => {
  const resolved = resolveChange(change(parts), files);
  return resolved.ok ? [] : resolved.problems;
};

describe("targeted edits", () => {
  it("changes one place and leaves the rest of the file alone", () => {
    const resolved = resolveChange(
      change({ edits: [{ path: "src/shape.js", find: "  return w + h;", replace: "  return 2 * (w + h);" }] }),
      base,
    );
    expect(resolved.ok && resolved.change.files).toEqual([
      { path: "src/shape.js", content: FILE.replace("return w + h;", "return 2 * (w + h);") },
    ]);
  });

  it("applies several edits to one file in order, alongside whole new files", () => {
    const resolved = resolveChange(
      change({
        files: [{ path: "src/new.js", content: "export {};\n" }],
        edits: [
          { path: "src/shape.js", find: "function area(w, h)", replace: "export function area(w, h)" },
          { path: "src/shape.js", find: "function perimeter(w, h)", replace: "export function perimeter(w, h)" },
        ],
      }),
      base,
    );
    if (!resolved.ok) throw new Error(resolved.problems.join("; "));
    expect(resolved.change.files.map((f) => f.path)).toEqual(["src/new.js", "src/shape.js"]);
    expect(resolved.change.files[1]?.content).toContain("export function area");
    expect(resolved.change.files[1]?.content).toContain("export function perimeter");
  });

  it("refuses find text that is not in the file", () => {
    const problems = problemsOf({ edits: [{ path: "src/shape.js", find: "5 |   return w + h;", replace: "x" }] });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("the find text is not in the file");
    expect(problems[0]).toContain("must not include the line numbers");
  });

  it("says so when find text has lost half its backslashes on the way into JSON", () => {
    // As a real model wrote it: the file compares a character with '\\\\', and what came out of the reply was '\\'.
    const file = new Map([["src/parse.rs", "let c = if c == '\\\\' {\n"]]);
    const edit = (find: string) => resolveChange({ taskId: "T-1", summary: "s", files: [], deletes: [], edits: [{ path: "src/parse.rs", find, replace: "x" }] }, file);
    const slip = edit("let c = if c == '\\' {");
    expect(slip.ok ? [] : slip.problems).toEqual([expect.stringContaining("is not in the file, but it is there with twice the backslashes. In a JSON string each backslash of the file is written as two")]);
    // It is told, and never put right. Text that is there either way, or neither, is told what it always was.
    expect(edit("let c = if c == '\\\\' {").ok).toBe(true);
    const other = edit("let d = if d == '\\' {");
    expect(other.ok ? [] : other.problems).toEqual([expect.stringContaining("It has to match the file character for character")]);
  });

  it("refuses find text that matches more than one place", () => {
    const problems = problemsOf({ edits: [{ path: "src/shape.js", find: "(w, h)", replace: "(width, height)" }] });
    expect(problems[0]).toContain("appears 2 times");
  });

  it("refuses to edit a file that does not exist", () => {
    const problems = problemsOf({ edits: [{ path: "src/missing.js", find: "a", replace: "b" }] });
    expect(problems[0]).toContain("does not exist yet");
  });

  it("refuses a file that is both rewritten and edited, and an edit that changes nothing", () => {
    const problems = problemsOf({
      files: [{ path: "src/shape.js", content: "x" }],
      edits: [{ path: "src/shape.js", find: "area", replace: "size" }],
    });
    expect(problems[0]).toContain("also in files");
    expect(problemsOf({ edits: [{ path: "src/shape.js", find: "area", replace: "area" }] })[0]).toContain("changes nothing");
  });

  it("reports every bad edit at once", () => {
    const problems = problemsOf({
      edits: [
        { path: "src/shape.js", find: "nope", replace: "x" },
        { path: "src/shape.js", find: "(w, h)", replace: "x" },
      ],
    });
    expect(problems).toHaveLength(2);
  });

  it("treats replacement text literally", () => {
    const resolved = resolveChange(change({ edits: [{ path: "src/shape.js", find: "w * h", replace: "$& $1 $$" }] }), base);
    expect(resolved.ok && resolved.change.files[0]?.content).toContain("return $& $1 $$;");
  });

  it("matches a file with Windows line endings", () => {
    const windows = new Map([["a.txt", "one\r\ntwo\r\nthree\r\n"]]);
    const resolved = resolveChange(change({ edits: [{ path: "a.txt", find: "one\ntwo", replace: "1\n2" }] }), windows);
    expect(resolved.ok && resolved.change.files[0]?.content).toBe("1\r\n2\r\nthree\r\n");
  });

  it("keeps the final newline when a whole file is retyped without it", () => {
    const resolved = resolveChange(
      change({
        files: [
          { path: "src/shape.js", content: "export const a = 1;" },
          { path: "src/new.js", content: "export const b = 2;" },
          { path: "src/empty.js", content: "" },
        ],
      }),
      new Map([...base, ["src/empty.js", "x\n"]]),
    );
    expect(resolved.ok && resolved.change.files.map((f) => f.content)).toEqual(["export const a = 1;\n", "export const b = 2;\n", ""]);

    const bare = new Map([["src/shape.js", "no newline at the end"]]);
    const kept = resolveChange(change({ files: [{ path: "src/shape.js", content: "still none" }] }), bare);
    expect(kept.ok && kept.change.files[0]?.content).toBe("still none");
  });

  it("needs a change set to change something, unless it leaves an earlier one as it is", () => {
    expect(nothingIn(change({}))).toEqual(["a change needs at least one file, one edit or one file to remove"]);
    for (const some of [{ files: [{ path: "a", content: "" }] }, { edits: [{ path: "a", find: "b", replace: "" }] }, { deletes: ["a"] }]) expect(nothingIn(change(some))).toEqual([]);
    expect(ChangeSet.safeParse({ taskId: "T-1", summary: "s", edits: [{ path: "a", find: "", replace: "b" }] }).success).toBe(false);
  });
});
