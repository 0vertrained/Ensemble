/**
 * A line diff, so a reviewer of a change to an existing file sees what
 * changed instead of rereading the whole file and guessing.
 */
import type { FileWrite } from "./artifacts.js";

type Op = { kind: " " | "-" | "+"; line: string };

/** Above this many cell comparisons the middle of a file is aligned by what was changed in it, and not line by line. */
const ALIGN_LIMIT = 4_000_000;
/** Most lines the middle of such a file may differ by, and most steps taken to find them. Past either it is shown as replaced outright. */
const MOST_CHANGED = 2_000;
const MOST_STEPS = 50_000_000;

function lines(text: string): string[] {
  const out = text.split("\n");
  if (out.at(-1) === "") out.pop();
  return out;
}

/**
 * The shortest way from one long text to another that differs from it by little, as a long file does after an edit
 * near its top and one near its end. It looks for how far each number of changed lines can reach (Myers), so what
 * it takes grows with how much was changed, and not with how long the file is. Undefined where too much was.
 */
function alignLong(a: readonly string[], b: readonly string[]): Op[] | undefined {
  // Lines are compared by number: two long lines that differ at their ends are told apart in one step.
  const numbers = new Map<string, number>();
  const numbered = (all: readonly string[]): Int32Array =>
    Int32Array.from(all, (line) => {
      const known = numbers.get(line) ?? numbers.size;
      numbers.set(line, known);
      return known;
    });
  const [from, to] = [numbered(a), numbered(b)];
  // How far into `a` the furthest way on each diagonal has come, a diagonal being how many lines `a` is ahead of `b`.
  const reach = new Int32Array(2 * MOST_CHANGED + 3);
  const at = (diagonal: number): number => (reach[diagonal + MOST_CHANGED + 1] as number);
  /** The same before each further change, for walking back along the way that got there. */
  const earlier: Int32Array[] = [];
  let steps = 0;
  for (let changed = 0; changed <= MOST_CHANGED && steps < MOST_STEPS; changed++) {
    earlier.push(reach.slice(MOST_CHANGED - changed, MOST_CHANGED + changed + 3));
    for (let diagonal = -changed; diagonal <= changed; diagonal += 2) {
      const added = diagonal === -changed || (diagonal !== changed && at(diagonal - 1) < at(diagonal + 1));
      let x = added ? at(diagonal + 1) : at(diagonal - 1) + 1;
      const start = x;
      while (x < from.length && x - diagonal < to.length && from[x] === to[x - diagonal]) x += 1;
      steps += x - start + 1;
      reach[diagonal + MOST_CHANGED + 1] = x;
      if (x >= from.length && x - diagonal >= to.length) return walkedBack(a, b, earlier);
    }
  }
  return undefined;
}

function walkedBack(a: readonly string[], b: readonly string[], earlier: readonly Int32Array[]): Op[] {
  const ops: Op[] = [];
  let x = a.length;
  let y = b.length;
  for (let changed = earlier.length - 1; changed > 0; changed--) {
    const at = (diagonal: number): number => earlier[changed]?.[diagonal + changed + 1] as number;
    const diagonal = x - y;
    const added = diagonal === -changed || (diagonal !== changed && at(diagonal - 1) < at(diagonal + 1));
    const cameFrom = at(added ? diagonal + 1 : diagonal - 1);
    const start = added ? cameFrom : cameFrom + 1;
    for (; x > start; x--, y--) ops.push({ kind: " ", line: a[x - 1] as string });
    if (added) ops.push({ kind: "+", line: b[--y] as string });
    else ops.push({ kind: "-", line: a[--x] as string });
  }
  for (; x > 0; x--) ops.push({ kind: " ", line: a[x - 1] as string });
  ops.reverse();
  // Of lines that were changed where they stand, those that went are shown before those that came.
  const shown: Op[] = [];
  let came: Op[] = [];
  for (const op of ops) {
    if (op.kind === "+") came.push(op);
    else if (op.kind === "-") shown.push(op);
    else {
      shown.push(...came, op);
      came = [];
    }
  }
  return [...shown, ...came];
}

function align(a: readonly string[], b: readonly string[]): Op[] {
  if (a.length * b.length > ALIGN_LIMIT) {
    return alignLong(a, b) ?? [...a.map((line): Op => ({ kind: "-", line })), ...b.map((line): Op => ({ kind: "+", line }))];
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
  /** How many lines of the old text and of the new one come before the op the walk has come to. */
  let [seen, olds, news] = [0, 0, 0];
  const walkTo = (index: number): void => {
    for (; seen < index; seen++) {
      if (ops[seen]?.kind !== "+") olds += 1;
      if (ops[seen]?.kind !== "-") news += 1;
    }
  };
  let start = 0;
  while (start < changed.length) {
    // Grow the hunk while the next change is close enough for the two contexts to touch.
    let end = start;
    while (end + 1 < changed.length && (changed[end + 1] as number) - (changed[end] as number) <= context * 2) end += 1;
    const from = Math.max(0, (changed[start] as number) - context);
    const to = Math.min(ops.length - 1, (changed[end] as number) + context);

    walkTo(from);
    const [oldFrom, newFrom] = [olds, news];
    walkTo(to + 1);
    out.push(`@@ -${oldFrom + 1},${olds - oldFrom} +${newFrom + 1},${news - newFrom} @@`);
    for (const op of ops.slice(from, to + 1)) out.push(`${op.kind}${op.line}`);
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
