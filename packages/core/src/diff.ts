/**
 * A line diff, so a reviewer of a change to an existing file sees what
 * changed instead of rereading the whole file and guessing.
 */
import type { FileWrite } from "./artifacts.js";

type Op = { kind: " " | "-" | "+"; line: string };

/** Above this many cell comparisons the middle of a file is shown as replaced outright rather than aligned. */
const ALIGN_LIMIT = 4_000_000;

function lines(text: string): string[] {
  const out = text.split("\n");
  if (out.at(-1) === "") out.pop();
  return out;
}

function align(a: readonly string[], b: readonly string[]): Op[] {
  if (a.length * b.length > ALIGN_LIMIT) {
    return [...a.map((line): Op => ({ kind: "-", line })), ...b.map((line): Op => ({ kind: "+", line }))];
  }
  // Longest common subsequence, filled from the end so the walk below reads forwards.
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * width + j] =
        a[i] === b[j]
          ? (table[(i + 1) * width + j + 1] as number) + 1
          : Math.max(table[(i + 1) * width + j] as number, table[i * width + j + 1] as number);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      ops.push({ kind: " ", line: a[i] as string });
      i += 1;
      j += 1;
    } else if ((table[(i + 1) * width + j] as number) >= (table[i * width + j + 1] as number)) {
      ops.push({ kind: "-", line: a[i++] as string });
    } else {
      ops.push({ kind: "+", line: b[j++] as string });
    }
  }
  while (i < a.length) ops.push({ kind: "-", line: a[i++] as string });
  while (j < b.length) ops.push({ kind: "+", line: b[j++] as string });
  return ops;
}

/** Unified diff of two texts with `context` unchanged lines around each change. Empty when nothing changed. */
export function unifiedDiff(before: string, after: string, context = 5): string {
  const a = lines(before);
  const b = lines(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;

  const ops: Op[] = [
    ...a.slice(0, head).map((line): Op => ({ kind: " ", line })),
    ...align(a.slice(head, a.length - tail), b.slice(head, b.length - tail)),
    ...a.slice(a.length - tail).map((line): Op => ({ kind: " ", line })),
  ];
  const changed = ops.flatMap((op, index) => (op.kind === " " ? [] : [index]));
  if (changed.length === 0) return "";

  const out: string[] = [];
  let start = 0;
  while (start < changed.length) {
    // Grow the hunk while the next change is close enough for the two contexts to touch.
    let end = start;
    while (end + 1 < changed.length && (changed[end + 1] as number) - (changed[end] as number) <= context * 2) end += 1;
    const from = Math.max(0, (changed[start] as number) - context);
    const to = Math.min(ops.length - 1, (changed[end] as number) + context);

    const before1 = ops.slice(0, from).filter((op) => op.kind !== "+").length + 1;
    const after1 = ops.slice(0, from).filter((op) => op.kind !== "-").length + 1;
    const hunk = ops.slice(from, to + 1);
    const beforeCount = hunk.filter((op) => op.kind !== "+").length;
    const afterCount = hunk.filter((op) => op.kind !== "-").length;
    out.push(`@@ -${before1},${beforeCount} +${after1},${afterCount} @@`, ...hunk.map((op) => `${op.kind}${op.line}`));
    start = end + 1;
  }
  return out.join("\n");
}

/**
 * A change as a reviewer should read it: a diff for each file that existed
 * before, complete contents for each file that did not, and a line for each
 * file the change removes, with what it held where that is known.
 */
export function renderChange(files: readonly FileWrite[], before: ReadonlyMap<string, string>, deletes: readonly string[] = []): string {
  return [
    ...files.map((file) => {
      const old = before.get(file.path);
      if (old === undefined) return `### ${file.path}\n\`\`\`\n${file.content}\n\`\`\``;
      const diff = unifiedDiff(old, file.content);
      return diff === ""
        ? `### ${file.path}\n(no change to the existing file)`
        : `### ${file.path} (changes to the existing file)\n\`\`\`diff\n${diff}\n\`\`\``;
    }),
    ...deletes.map((path) => {
      const old = before.get(path);
      return old === undefined || old === ""
        ? `### ${path} (the file is removed)`
        : `### ${path} (the file is removed)\n\`\`\`diff\n${unifiedDiff(old, "")}\n\`\`\``;
    }),
  ].join("\n\n");
}
