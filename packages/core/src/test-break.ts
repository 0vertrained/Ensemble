/**
 * A file of tests with one of them made to fail, to see whether that is felt. A test command that passes all the same
 * tells nobody of a test that breaks, however many it runs.
 *
 * The test fails while it runs, and its file still compiles, and is laid out as the rest of it. One that does not compile
 * would stop most builds, whatever became of a test that fails, and so would one that a check of the layout turns down.
 */
import { switchedOff, testsIn, type TestAt } from "./outdated.js";

const WHY = "broken on purpose";

/** How tests are written in some language: where the body of one begins, looked for from its name on, and what to put first in it. */
interface Way {
  file: RegExp;
  begins: RegExp;
  fails: (why: string, begins: RegExpExecArray) => string;
}

// What always holds is put so that no compiler can tell: many of them mind code that is never reached. Nor is it a clock in JavaScript, where tests set that to nought.
const WAYS: readonly Way[] = [
  { file: /\.[cm]?[jt]sx?$/, begins: /(?:=>|\bfunction\b\s*\w*\s*\([^)]*\)[^{;]*)\s*\{/, fails: (why) => `if (Math.random() < 2) throw new Error(${why});` },
  { file: /\.py$/, begins: /\)\s*(?:->[^:\n]+)?:(?=[ \t]*(?:#[^\n]*)?\r?\n)/, fails: (why) => `raise AssertionError(${why})` },
  { file: /\.(?:java|groovy|scala)$/, begins: /\{/, fails: (why) => `if (System.nanoTime() != 0L) throw new AssertionError(${why});` },
  { file: /\.kts?$/, begins: /\{/, fails: (why) => `if (System.nanoTime() != 0L) throw AssertionError(${why})` },
  { file: /\.cs$/, begins: /\{/, fails: (why) => `if (System.DateTime.Now.Ticks > 0) throw new System.Exception(${why});` },
  { file: /\.rs$/, begins: /\{/, fails: (why) => `assert!(std::env::args().count() == 0, ${why});` },
  { file: /\.go$/, begins: /\((\w+)\s+\*testing\.\w+\)\s*\{/, fails: (why, [, test = "t"]) => `${test}.Fatal(${why})` },
  { file: /\.php$/, begins: /\)[^{;]*\{/, fails: (why) => `if (time() > 0) { throw new \\Exception(${why}); }` },
  { file: /\.dart$/, begins: /\)\s*(?:async\s*)?\{/, fails: (why) => `if (DateTime.now().year > 0) throw ${why};` },
  { file: /\.(?:cc|cpp|cxx)$/, begins: /\{/, fails: () => "if (true) throw 1;" },
  { file: /\.rb$/, begins: /\bdo\b(?:[ \t]*\|[^|\n]*\|)?(?=[ \t]*\r?\n)|^test\w*[?!]?(?:\(\))?(?=[ \t]*\r?\n)/, fails: (why) => `raise ${why}` },
  { file: /\.exs$/, begins: /\bdo(?=[ \t]*\r?\n)/, fails: (why) => `raise ${why}` },
  { file: /\.bats$/, begins: /\{/, fails: () => "false" },
];
/** Those of these languages in which either sort of quotes holds a text. */
const EITHER_QUOTES = /\.(?:[cm]?[jt]sx?|py|rb|php|dart)$/;
/** How far from its name the body of a test may begin. */
const REACH = 2_000;
/**
 * A test in JavaScript that begins its line with what makes it one, as `it("adds", …` does. Many of them have no body to
 * put anything in, and so another one of the same name goes before it.
 */
const JS = /\.[cm]?[jt]sx?$/;
const CALL = /^(\s*)((?:[\w$]+\.)*(?:it|test|specify))(?:\.[A-Za-z]+)*\s*[(`]/;
/** What stands above a function and says something of it: a decorator, an annotation or an attribute. */
const MARK = /^\s*(?:@|#\[|\[)/;

const indentOf = (line: string | undefined): string => /^[ \t]*/.exec(line ?? "")?.[0] ?? "";

/** Whether a test is kept from being run, by its own line or by what is said of it right above. */
function isOff(lines: readonly string[], at: number): boolean {
  let from = at;
  while (from > 0 && MARK.test(lines[from - 1] as string)) from -= 1;
  return switchedOff("", lines.slice(from, at + 1).join("\n")).length > 0;
}

/** The tests that a file holds, but for those that it keeps from being run itself. Null is no file. */
export function testsOn(content: string | null): TestAt[] {
  const tests = testsIn(content ?? "");
  const lines = tests.length === 0 ? [] : (content ?? "").split("\n");
  return tests.filter(({ line }) => !isOff(lines, line));
}

/** `content` of a file in Rust, with each of its tests kept from being run that is not one of `these`. */
export function ignoring(content: string, these: ReadonlySet<string>): string {
  const lines = content.split("\n");
  const others = new Set(testsOn(content).filter(({ name }) => !these.has(name)).map(({ line }) => line));
  return lines.flatMap((line, n) => (others.has(n) ? [`${indentOf(line)}#[ignore]${line.endsWith("\r") ? "\r" : ""}`, line] : [line])).join("\n");
}

/**
 * `content` with the first of its tests that is run made to fail, or with one beside it that does. `among` are the names of
 * those it may be. Undefined where nobody can say how, as in a language that is not known here.
 */
export function madeToFail(path: string, content: string, among?: ReadonlySet<string>): string | undefined {
  const way = WAYS.find(({ file }) => file.test(path));
  if (way === undefined) return undefined;
  const lines = content.split("\n");
  // As the rest of the file has it: its quotes, how far it indents, how its statements and its lines end.
  const quote = EITHER_QUOTES.test(path) && content.split("'").length > content.split('"').length ? "'" : '"';
  const step = indentOf(lines.find((line) => /^[ \t]+[^\s*]/.test(line))) || "  ";
  const end = /;\r?$/m.test(content) ? ";" : "";
  const cr = content.includes("\r\n") ? "\r" : "";
  const why = `${quote}${WHY}${quote}`;
  for (const { name, line } of testsOn(content)) {
    if (among?.has(name) === false) continue;
    const own = lines[line] as string;
    const call = JS.test(path) ? CALL.exec(own) : null;
    if (call !== null) {
      const [, indent = "", what = "test"] = call;
      // The same name as it is written there, unless something is worked out in it.
      const mark = /["'`]/.exec(`${own.slice(call[0].length)}${lines[line + 1] ?? ""}`)?.[0] ?? quote;
      const title = name.includes("${") ? why : `${mark}${name}${mark}`;
      const failing = [`${indent}${what}(${title}, () => {`, `${indent}${step}if (Math.random() < 2) throw new Error(${mark === "`" ? why : `${mark}${WHY}${mark}`})${end}`, `${indent}})${end}`];
      return [...lines.slice(0, line), ...failing.map((one) => `${one}${cr}`), ...lines.slice(line)].join("\n");
    }
    const from = lines.slice(0, line).reduce((sum, one) => sum + one.length + 1, 0) + Math.max(0, own.indexOf(name));
    const begins = way.begins.exec(content.slice(from, from + REACH));
    if (begins === null) continue;
    const at = from + begins.index + begins[0].length;
    const [before, after] = [content.slice(0, at), content.slice(at)];
    const fails = way.fails(why, begins);
    const [rest = "", ...below] = after.split("\n");
    // On a line of its own, as far in as the one below it. A body on one line has it in that line.
    if (/^\s*(?:#.*|\/\/.*)?$/.test(rest) && below.length > 0) {
      const indent = indentOf(before.slice(before.lastIndexOf("\n") + 1));
      const next = indentOf(below.find((one) => one.trim() !== ""));
      return `${before}${rest}\n${next.length > indent.length ? next : `${indent}${step}`}${fails}${cr}\n${below.join("\n")}`;
    }
    return `${before} ${fails}${after}`;
  }
  return undefined;
}
