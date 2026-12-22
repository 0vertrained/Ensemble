/**
 * What can be checked in code about bringing a project's own tests up to date.
 *
 * A test that was in the project before a run says what has to keep working, so a team may change one only
 * where a requirement makes it untrue. Whether one does is judged by roles, and nothing here judges it. This
 * finds the tests a failing run names, says which tests a change touches, takes away or switches off, and
 * picks out the part of a long test file that matters, so that the roles judge from the tests themselves.
 *
 * It reads text, by the shapes a test is written in across languages, and no set of shapes fits everything.
 * So nothing built on it may be a dead end: a test it says is gone is answered for by naming it.
 */
import type { FileWrite } from "./artifacts.js";

/** A test in a file: its name as it is written there, and the line it starts on, counted from 0. */
export interface TestAt {
  name: string;
  line: number;
}

/** How much of one line is read. It keeps a file that is one enormous line from costing more than it is worth. */
const LINE_CHARS = 600;
/** How far below a mark such as @Test the function it is on may start. */
const MARK_REACH = 12;

const COMMENT = /^\s*(?:\/\/|\/\*|#(?!\[)|--\s|<!--|\*(?!\s*@test\b))/;
/** What opens a comment of several lines at the start of a line, and what closes it. In C it may be an #if that never holds. */
const BLOCKS: readonly { opens: RegExp; closes: string }[] = [
  { opens: /^\s*\/\*/, closes: "*/" },
  { opens: /^\s*<!--/, closes: "-->" },
  { opens: /^=begin\b/, closes: "=end" },
  { opens: /^\s*#\s*if\s+0\b/, closes: "#endif" },
];
/** A string in three quotes that stands by itself, which is how a comment of several lines is written in Python. */
const QUOTES = /"""|'''/g;
const ALONE = /^\s*[rRuUbBfF]{0,2}$/;
/** test("name", …), it.only('name', …), test.each(rows)("name", …), t.test("name", …), Deno.test("name", …), test("name") { */
const CALLED =
  /(?:^|[^\w$.])(?:(?:t|tc|ctx|context|Deno|Bun|QUnit|tap)\.)?(?:test|it|specify|testWidgets|test_that)(?:\.[A-Za-z]+)*(?:\([^()]*\)|`[^`]*`)?\s*\(\s*(["'`])((?:\\.|(?!\1)[^\\])+)\1\s*(?:,|\)\s*\{)/g;
/** The same with its name on the next line, which is how a formatter writes a long one. */
const OPENED = /(?:^|[^\w$.])(?:(?:t|tc|ctx|context|Deno|Bun|QUnit|tap)\.)?(?:test|it|specify|testWidgets)(?:\.[A-Za-z]+)*(?:\([^()]*\))?\s*\(\s*$/;
const NAME_ALONE = /^\s*(["'`])((?:\\.|(?!\1)[^\\])+)\1\s*,?/;
/** ])("name", …), where a table of cases took several lines. */
const AFTER_TABLE = /^\s*(?:\]|`)\s*(?:as const\s*)?\)?\s*\(\s*(["'`])((?:\\.|(?!\1)[^\\])+)\1\s*,/;
/** it "name" do, test "name", %{…} do, @test "name" { */
const BARE = /^\s*(?:@?test|@testset|subtest|it|specify|scenario|example|property|should)\s+(["'])((?:\\.|(?!\1)[^\\])+)\1/;
/** def test_name in Python, Ruby and Scala, the features of Spock, which are named with a string, and (deftest name in Clojure. */
const DEFINED = /^\s*(?:async\s+)?def\s+(?:(test\w*[?!]?)|"((?:\\.|[^"\\])+)"\s*\()|^\s*\(deftest\s+([^\s()]+)/;
/** func TestName( in Go, func testName( in Swift */
const FUNC = /^\s*(?:[@\w]+\s+)*func\s+((?:Test|Benchmark|Example|Fuzz|test)\w*)\s*\(/;
/** t.Run("name", …) in Go */
const SUBTEST = /\.Run\(\s*"((?:\\.|[^"\\])+)"\s*,/g;
/** function testName( in PHP */
const FUNCTION = /\bfunction\s+(test\w*)\s*\(/;
/** TEST(Suite, Name) and TEST_CASE("name") in C++ */
const MACRO = /^\s*(?:TYPED_TEST|TEST_F|TEST_P|TEST)\s*\(\s*\w+\s*,\s*(\w+)\s*\)|^\s*(?:TEST_CASE|SCENARIO)\s*\(\s*"((?:\\.|[^"\\])+)"/;
/** #[test] in Rust, @Test in Java, Kotlin and Swift, [Fact] in C#, #[Test] and @test in PHP: the function comes after it. */
const MARK =
  /^\s*(?:#\[\s*(?:\w+::)*(?:test|rstest|test_case|wasm_bindgen_test)\b|#\[\s*(?:\w+\\)*Test\b|\*\s*@test\b|@(?:[\w.]+\.)?(?:Test|ParameterizedTest|RepeatedTest|TestFactory|TestTemplate|Property)\b|\[(?:Fact|Theory|Test|TestCase|TestMethod|DataTestMethod)\b)/;
/** The one mark that stands in a comment. */
const DOCUMENTED = /^\s*\*\s*@test\b/;
const MARKED = /\b(?:fn|fun|func|function|void|Task(?:<[^>]*>)?|ValueTask)\s+(?:`([^`]+)`|(\w+))\s*(?:<[^>]*>)?\s*\(/;

/**
 * Which lines are inside a comment of several lines. A test in one is switched off as surely as one that is
 * gone. What nothing closes was no comment, and is left as it is.
 */
function commentedOut(lines: readonly string[]): boolean[] {
  const out = new Array<boolean>(lines.length).fill(false);
  const unclosed = new Set<string>();
  for (let at = 0; at < lines.length; at += 1) {
    const text = lines[at] as string;
    const block = BLOCKS.find(({ opens, closes }) => !unclosed.has(closes) && opens.test(text));
    if (block === undefined || text.indexOf(block.closes, text.search(/\S/) + 2) !== -1) continue;
    let end = at + 1;
    while (end < lines.length && !(lines[end] as string).includes(block.closes)) end += 1;
    if (end === lines.length) unclosed.add(block.closes);
    else {
      out.fill(true, at, end + 1);
      at = end;
    }
  }
  // Every string in three quotes is followed to its end, or the end of one would be taken for the start of another.
  let string: { quote: string; from: number; alone: boolean } | undefined;
  for (const [at, text] of lines.entries()) {
    if (out[at] === true || (string === undefined && COMMENT.test(text))) continue;
    for (const { 0: quote, index } of text.matchAll(QUOTES)) {
      if (string === undefined) string = { quote, from: at, alone: index < LINE_CHARS && ALONE.test(text.slice(0, index)) };
      else if (string.quote === quote) {
        if (string.alone && at > string.from) out.fill(true, string.from, at + 1);
        string = undefined;
      }
    }
  }
  return out;
}

/**
 * The tests a file defines, in the order it has them. A name is given without spaces around it, which is how
 * every role's answer holds it, or a test called "adds " could never be named.
 */
export function testsIn(content: string): TestAt[] {
  const found: TestAt[] = [];
  const lines = content.split("\n");
  const out = commentedOut(lines);
  let marked = -1;
  let opened = false;
  for (const [line, whole] of lines.entries()) {
    const text = whole.length > LINE_CHARS ? whole.slice(0, LINE_CHARS) : whole;
    const at = (name: string | undefined, start = line): void => {
      if (name !== undefined && name.trim() !== "") found.push({ name: name.trim(), line: start });
    };
    if (out[line] === true) {
      // PHP says in the comment above a function that it is a test.
      if (DOCUMENTED.test(text)) marked = line;
      opened = false;
      continue;
    }
    if (opened) {
      // The name of a call that was opened on the line above, where the test starts.
      opened = false;
      const name = NAME_ALONE.exec(text)?.[2];
      if (name !== undefined) {
        at(name, line - 1);
        continue;
      }
    }
    if (MARK.test(text)) marked = line;
    else if (COMMENT.test(text)) continue;
    if (marked !== -1) {
      const under = MARKED.exec(text);
      if (under !== null) {
        at(under[1] ?? under[2]);
        marked = -1;
        continue;
      }
      if (line - marked >= MARK_REACH) marked = -1;
      if (marked === line) continue;
    }
    for (const call of text.matchAll(CALLED)) at(call[2]);
    for (const call of text.matchAll(SUBTEST)) at(call[1]);
    const rest = AFTER_TABLE.exec(text)?.[2] ?? BARE.exec(text)?.[2] ?? FUNC.exec(text)?.[1] ?? FUNCTION.exec(text)?.[1];
    if (rest !== undefined) at(rest);
    const other = DEFINED.exec(text) ?? MACRO.exec(text);
    if (other !== null) at(other[1] ?? other[2] ?? other[3]);
    opened = OPENED.test(text);
  }
  return found;
}

/** A test and the lines it takes up: `from` is the first of them, with what is right above its name and belongs to it, and `to` is the one after the last. */
export interface Region {
  name: string;
  line: number;
  from: number;
  to: number;
}

/** The most lines a test is taken to have. */
const REGION_LINES = 2_000;
/** A line that imports something, or begins to. */
export const IMPORTS =
  /^\s*(?:import\b|from\s+\S+\s+import\b|(?:const|let|var)\b.*=\s*(?:await\s+)?(?:require|import)\s*\(|use\s|using\s|#\s*include\b|require(?:_relative|_once)?\b|include\b|package\b|alias\b|extern\b|mod\s|"use strict")/;
/** Closes what a test opened, unless it opens something again, as the end of a long signature does. */
const CLOSES = /^\s*(?:[})\]]|end\b)/;
const OPENS = /(?:[{([:]|=>|\bdo(?:\s*\|[^|]*\|)?)\s*$/;
/** What stands above a test and belongs to it: a decorator, an attribute, an annotation, a comment. */
const ABOVE = /^\s*(?:@|#|\[|\/[/*]|\*)/;
const indentOf = (line: string): number => line.length - line.trimStart().length;

/**
 * Where each test of a file begins and ends, told from its indentation: a test goes on for as long as its lines
 * are further in than its first, and ends with what closes it. Its marks above it are part of it, and so is a
 * table of its cases. That holds in a file anyone has formatted. In one nobody has, a test may come out
 * shorter than it is.
 */
export function regionsOf(content: string, lines: readonly string[] = content.split("\n")): Region[] {
  const tests = testsIn(content);
  if (tests.length === 0) return [];
  // How far in each line is. An empty line, and a bracket that opens what the line above began, end nothing.
  const depth = lines.map((line) => (line.trim() === "" || line.trimStart().startsWith("{") ? Infinity : indentOf(line)));
  const regions: Region[] = [];
  const around: Region[] = [];
  let ended = 0;
  for (const { name, line } of tests) {
    const own = indentOf(lines[line] as string);
    let to = line + 1;
    for (; to < lines.length && to - line < REGION_LINES; to += 1) {
      if ((depth[to] as number) > own) continue;
      const text = lines[to] as string;
      if (!CLOSES.test(text)) break;
      if (OPENS.test(text)) continue;
      to += 1;
      break;
    }
    while (to > line + 1 && (lines[to - 1] as string).trim() === "") to -= 1;
    while (around.length > 0 && (around.at(-1) as Region).to <= line) ended = Math.max(ended, (around.pop() as Region).to);
    const floor = Math.max(ended, (around.at(-1)?.line ?? -1) + 1);
    // The line that opened what a line closes: the nearest above it that is no further in than the test.
    const opener = (at: number): number => {
      let up = at - 1;
      while (up > floor && ((depth[up] as number) > own || CLOSES.test(lines[up] as string))) up -= 1;
      return Math.max(up, floor);
    };
    let from = CLOSES.test(lines[line] as string) ? opener(line) : line;
    while (from > floor) {
      const above = lines[from - 1] as string;
      const top = CLOSES.test(above) && indentOf(above) === own ? opener(from - 1) : from - 1;
      if (!ABOVE.test(lines[top] as string) || IMPORTS.test(lines[top] as string)) break;
      from = top;
    }
    const region = { name, line, from, to };
    regions.push(region);
    around.push(region);
  }
  return regions;
}

/** The most lines one import is taken to have. */
const IMPORT_LINES = 200;
/** An import that may go on for several lines, which its brackets tell. Any other takes one. */
const LONG_IMPORT = /^\s*(?:import\b(?!\s*\(\s*["'`])|from\s+\S+\s+import\b|use\s+(?!constant\b))/;
/** const { a, b } = require("x"), over several lines: how it begins, and how it ends. */
const TAKES_APART = /^\s*(?:const|let|var)\s*\{\s*$/;
const FROM_REQUIRE = /^\s*\}\s*=\s*(?:await\s+)?(?:require|import)\s*\(/;
/** What an import takes from: the words in quotes, or the name of a module of Python's. */
const TAKES_FROM = /(?:\bfrom|\brequire\s*\(|\bimport\s*\(?)\s*(["'`])([^"'`]+)\1|^\s*from\s+(\S+)\s+import\b|^\s*import\s+([\w.]+)\s+as\b/;

/** Which lines belong to what a file imports, over as many lines as each import takes. */
function imported(lines: readonly string[]): boolean[] {
  const found = new Array<boolean>(lines.length).fill(false);
  // How many brackets each line leaves open, or closes for the lines before it.
  const open = lines.map((line) => (line.length > LINE_CHARS ? 0 : (line.match(/[({]/g)?.length ?? 0) - (line.match(/[)}]/g)?.length ?? 0)));
  for (let at = 0; at < lines.length; at += 1) {
    const text = lines[at] as string;
    if (text.length > LINE_CHARS) continue;
    const apart = TAKES_APART.test(text);
    if (!apart && !IMPORTS.test(text)) continue;
    let end = at;
    if (apart || LONG_IMPORT.test(text)) {
      let left = open[at] as number;
      while (left > 0 && end + 1 < lines.length && end - at < IMPORT_LINES) left += open[(end += 1)] as number;
      if (left > 0) end = at;
    }
    if (apart && !FROM_REQUIRE.test(lines[end] as string)) continue;
    found.fill(true, at, end + 1);
    at = end;
  }
  return found;
}

/** A file taken apart: what each test says, without the tests inside it, what is outside them all, and where its imports take from. */
interface Parts {
  tests: { name: string; text: string }[];
  outside: string[];
  from: string[];
}

function partsOf(content: string): Parts {
  const lines = content.split("\n");
  const regions = regionsOf(content, lines);
  const imports = imported(lines);
  const texts = regions.map((): string[] => []);
  const own = regions.map(({ line }) => indentOf(lines[line] as string));
  const outside: string[] = [];
  const from: string[] = [];
  const around: number[] = [];
  let next = 0;
  for (const [at, line] of lines.entries()) {
    while (next < regions.length && (regions[next] as Region).from <= at) around.push(next++);
    while (around.length > 0 && (regions[around.at(-1) as number] as Region).to <= at) around.pop();
    if (line.trim() === "") continue;
    const inside = around.at(-1);
    if (inside !== undefined) {
      // As far in as it is from its test's first line: a test that was put into a group as it was is as it was.
      (texts[inside] as string[]).push(line.slice(Math.min(own[inside] as number, indentOf(line))).trimEnd());
    } else if (imports[at] !== true) outside.push(line.trim());
    else {
      const taken = TAKES_FROM.exec(line.slice(0, LINE_CHARS));
      if (taken !== null) from.push((taken[2] ?? taken[3] ?? taken[4]) as string);
    }
  }
  return { tests: regions.map(({ name }, i) => ({ name, text: (texts[i] as string[]).join("\n") })), outside, from };
}

/** A line of nothing but what closes something, or opens it. */
const ONLY_BRACKETS = /^(?:[{}()[\];,\s]*|end;?)$/;

/** Files that tests, or what tests share, are written in. What any other file holds is there to be compared with, or read. */
const CODE = /\.(?:[cm]?[jt]sx?|vue|svelte|snap|py|go|rs|java|kts?|scala|groovy|cs|fs|vb|rb|php|exs?|swift|c|cc|cpp|cxx|h|hh|hpp|m|mm|clj[cs]?|dart|lua|jl|pl|pm|t|r|sh|bash|bats|zig|hs|ml|erl|feature|robot)$/i;
export const isCode = (path: string): boolean => CODE.test(path);

/** What one list has and the other does not, counting what is there more than once. */
function lacking(all: readonly string[], from: readonly string[]): string[] {
  const left = new Map<string, number>();
  for (const item of from) left.set(item, (left.get(item) ?? 0) + 1);
  return all.filter((item) => {
    const n = left.get(item) ?? 0;
    if (n > 0) left.set(item, n - 1);
    return n === 0;
  });
}

/**
 * What of a test file is not in the next version of it as it was: the tests by name, those that are gone or
 * have another name among them, and the lines its tests share. What the next version only adds, such as a new
 * test, is no part of it, and neither is what it imports, unless it is taken from somewhere else now.
 *
 * A file that is no code, such as one that holds the text a result is compared with, is all shared, and there
 * a line that is only added counts as well.
 */
export function testsTouched(before: string, after: string, code = true): { tests: string[]; shared: string[] } {
  if (before === after) return { tests: [], shared: [] };
  if (!code) {
    const [was, now] = [before.split("\n"), after.split("\n")];
    const lines = [...lacking(was, now), ...lacking(now, was)].map((line) => line.trim()).filter((line) => line !== "");
    return { tests: [], shared: lines.length > 0 ? lines : ["the order of its lines, or the space in it"] };
  }
  const was = partsOf(before);
  const now = partsOf(after);
  const said = ({ name, text }: { name: string; text: string }): string => `${name}\n${text}`;
  const changed = new Set(lacking(was.tests.map(said), now.tests.map(said)));
  // An import that is gone may only be one that nothing uses any more. Where another came, the tests may be run on something else.
  const from = lacking(now.from, was.from).length > 0 ? lacking(was.from, now.from).map((one) => `import from ${one}`) : [];
  return {
    tests: [...new Set(was.tests.filter((test) => changed.has(said(test))).map(({ name }) => name))],
    shared: [...from, ...lacking(was.outside, now.outside).filter((line) => line.length > LINE_CHARS || !ONLY_BRACKETS.test(line))],
  };
}

/** Whether the next version of a test file only takes tests away: at least one, and every test it still has is one that was there, as it was. */
export function onlyTakesAway(before: string, after: string, code = true): boolean {
  if (!code || missingTests(before, after).length === 0) return false;
  const { tests, shared } = testsTouched(after, before);
  return tests.length === 0 && shared.length === 0;
}

/** The tests one version of a file has and the next does not, each named once. A test given another name is one of them. */
export function missingTests(before: string, after: string): string[] {
  return [...new Set(lacking(testsIn(before).map(({ name }) => name), testsIn(after).map(({ name }) => name)))];
}

/**
 * The ways a test is kept from being run without being taken away: it is switched off, others are run alone, or
 * the file ends before it.
 */
const OFF: readonly RegExp[] = [
  // JavaScript, and others that name a test in a call. Its options may stand on a line of their own.
  /\b(?:test|it|describe|suite|specify|context)(?:\.(?:concurrent|sequential|serial|parallel|each|describe))*\.(?:skip|skipIf|runIf|todo|fails|failing|fixme|only)\b/,
  /(?:^|[^\w$.])(?:x(?:it|test|describe|specify|context)\s*\(|f(?:it|test|describe|specify|context)\s*\(\s*["'`])/,
  /^\s*[xf](?:it|describe|specify|context|feature|scenario|example)\s+["']/,
  /^\s*\{\s*(?:skip|todo|only)\s*:(?!\s*(?:false\b|\d))[^{}]*\}[\s,]*$/,
  /\b(?:t|tc|ctx|context|this)\.(?:skip|todo)\s*\(/,
  // Python
  /\bpytest\.(?:mark\.)?(?:skip|skipif|xfail)\b/,
  /\bunittest\.(?:skip\w*|expectedFailure)\b|\bself\.skipTest\s*\(|\bSkipTest\b/,
  /^\s*(?:__test__\s*=\s*False\b|collect_ignore(?:_glob)?\b)/,
  // Java, Kotlin, C#, PHP and Swift
  /^\s*@(?:skip\w*|expectedFailure|xfail|Disabled\w*|Ignore)\b/,
  /\bassume(?:True|False|That)\s*\(/,
  /^\s*\[(?:Ignore|Explicit)\b|\bSkip\s*=\s*["@$]/,
  /\bmarkTest(?:Skipped|Incomplete)\b/,
  /\bXCTSkip\b|^\s*@(?:Test|Suite)\b[^)]*\.disabled\s*\(/,
  // Go, Rust and C++. Go runs only what TestMain runs.
  /\bt\.Skip(?:f|Now)?\s*\(|^func\s+TestMain\s*\(/,
  /^\s*#\[\s*(?:ignore\b|cfg_attr\b.*\bignore\b|cfg\s*\(\s*(?!test\s*\)))/,
  /\bGTEST_SKIP\b|\bDISABLED_\w/,
  // Ruby and Elixir
  /^\s*(?:skip|pending)\s*(?:\(|["']|$)/,
  /,\s*(?::focus\b|focus:\s*true\b)|^\s*@(?:focus|tag\s+:?skip)\b/,
  // A file that ends before its tests, and a condition that never holds around them
  /^\s*(?:process\.exit|os\._exit|sys\.exit|System\.exit|os\.Exit)\s*\(/,
  /^\s*if\s*\(?\s*(?:false|False|0)\s*\)?\s*(?:\{|:|$)/,
];
/** test("name", { skip: true }, …): options on the line of the test they are for. */
const WITH_OPTIONS = /\b(?:test|it|describe|suite)\s*\(/;
const OFF_OPTION = /[{,]\s*(?:skip|todo|only)\s*:(?!\s*(?:false\b|\d))/;
/** What a comment at the top of a file of Go's says about when it is built. */
const OTHER_BUILD = /^\/\/\s*(?:go:build|\+build)\b/;

const keepsFromRunning = (line: string): boolean =>
  OTHER_BUILD.test(line) || (!COMMENT.test(line) && (OFF.some((shape) => shape.test(line)) || (WITH_OPTIONS.test(line) && OFF_OPTION.test(line))));

/** Lines the later version of a file has and the earlier does not, that keep a test from being run. */
export function switchedOff(before: string, after: string): string[] {
  const off = (content: string): string[] => {
    const lines = content.split("\n");
    const out = commentedOut(lines);
    return lines
      .map((line) => line.slice(0, LINE_CHARS))
      .filter((line, at) => out[at] !== true && keepsFromRunning(line))
      .map((line) => line.trim());
  };
  return lacking(off(after), off(before));
}

const unescaped = (text: string): string => text.replace(/\\(["'`\\])/g, "$1");

/**
 * A test's name as its file has it, from the name somebody gave. Test runners do not print a name as it is
 * written: they add the case it was run with, the file or the group it is in, or join its words with
 * underscores. Undefined when the file has nothing of the kind. A file with no tests in it, such as one that
 * holds the output a test compares with, has no names to go by, and what was given is taken.
 */
export function nameInFile(content: string, given: string): string | undefined {
  const tests = testsIn(content);
  const written = tests.find(({ name }) => name === given || unescaped(name) === unescaped(given));
  if (written !== undefined) return written.name;
  const last = given.split(/::|\s>\s|\s›\s/).at(-1) ?? given;
  // Short pieces are left out, or a word such as "it" would be found in any file.
  const tries = [given, last, last.replace(/\[.*\]$/, ""), ...last.split("/").reverse(), last.slice(last.lastIndexOf(".") + 1)].map((one) => one.trim()).filter((one) => one.length > 3);
  for (const one of tries) {
    const named = tests.find(({ name }) => unescaped(name) === unescaped(one) || name.replace(/\s+/g, "_") === one);
    if (named !== undefined) return named.name;
  }
  // A shape this does not know: the text itself has to be there.
  return tries.find((one) => content.includes(one)) ?? (tests.length === 0 ? given : undefined);
}

/** A file a text names, and the lines of it the text points at. */
export interface NamedFile {
  path: string;
  lines: number[];
}

/** Where a name stands on its own in a text, and not as a part of a longer one. */
function places(text: string, name: string, joinsBefore: RegExp): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(name); at !== -1; at = text.indexOf(name, at + name.length)) {
    const before = at === 0 ? "" : text.charAt(at - 1);
    const after = text.slice(at + name.length, at + name.length + 2);
    if ((before === "" || !joinsBefore.test(before)) && !/^(?:[\w-]|\.\w)/.test(after)) found.push(at);
  }
  return found;
}

/** What follows a file's name when a line of it is meant: ":12", ", line 12", ":line 12", "(12". */
const AT_LINE = /^(?:["']?,? line |:line |:|\()(\d{1,6})/;

/**
 * Which of these files what the tests printed names, those it names most first. A file is known by its path,
 * by its own name where the path is not given, or, where a runner prints only the name of a class or a module,
 * by its name without the ending.
 */
export function filesNamedIn(output: string, paths: readonly string[]): NamedFile[] {
  const text = output.replace(/\u001b\[[0-9;]*m/g, "").replaceAll("\\", "/");
  const found: (NamedFile & { how: number; times: number; base: string })[] = [];
  for (const path of paths) {
    const base = path.slice(path.lastIndexOf("/") + 1);
    const stem = base.replace(/\.[^.]+$/, "");
    const ways: [string, number[]][] = [
      [path, places(text, path, /[\w.-]/)],
      [base, base === path ? [] : places(text, base, /[\w./-]/)],
      // Only a name that says it is a test: "index" and "main" are in the output of anything.
      [stem, /test|spec/i.test(stem) && stem.length > 5 ? stems(text, stem) : []],
    ];
    const how = ways.findIndex(([, at]) => at.length > 0);
    const way = ways[how];
    if (way === undefined) continue;
    const [name, at] = way;
    const lines = at.flatMap((place) => {
      const line = AT_LINE.exec(text.slice(place + name.length, place + name.length + 20))?.[1];
      return line === undefined ? [] : [Number(line)];
    });
    found.push({ path, lines: [...new Set(lines)], how, times: at.length, base });
  }
  // Where two files share a name and the text gives the path of one, it means that one.
  const byPath = new Set(found.filter((one) => one.how === 0).map((one) => one.base));
  return found
    .filter((one) => one.how === 0 || !byPath.has(one.base))
    .sort((a, b) => a.how - b.how || b.times - a.times)
    .map(({ path, lines }) => ({ path, lines }));
}

/** A class or a module may be followed by a dot and the test's name, or come after the name of its package. */
function stems(text: string, stem: string): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(stem); at !== -1; at = text.indexOf(stem, at + stem.length)) {
    if (!/[\w-]/.test(text.charAt(at - 1)) && !/[\w-]/.test(text.charAt(at + stem.length))) found.push(at);
  }
  return found;
}

/** The longest test file that is shown whole, and so the most of a longer one that is shown. */
export const TEST_FILE_CHARS = 24_000;
/** From the top of a longer file: what it imports and sets up. */
const HEAD_LINES = 40;
/** The most of one test that is shown, and how much around a line that is in a longer one or in none. */
const TEST_LINES = 90;
const AROUND_LINES = 25;

/**
 * A test file as a role is shown it. A long one is shown in parts: its first lines, and the tests that are
 * asked about by name or by a line in them. What is left out is said, with how to read it.
 */
export function renderTestFile(file: FileWrite, about: { tests?: readonly string[]; lines?: readonly number[] } = {}): string {
  const whole = (content: string): string => `\`\`\`\n${content}\n\`\`\``;
  if (file.content.length <= TEST_FILE_CHARS) return `### ${file.path}\n${whole(file.content)}`;

  const lines = file.content.split("\n");
  const regions = regionsOf(file.content, lines);
  const spans: [number, number][] = [[0, Math.min(HEAD_LINES, lines.length)]];
  const around = (at: number): [number, number] => [Math.max(0, at - AROUND_LINES), Math.min(lines.length, at + AROUND_LINES)];
  for (const name of about.tests ?? []) {
    const region = regions.find((one) => one.name === name);
    const at = lines.findIndex((line) => line.includes(name));
    if (region !== undefined) spans.push([region.from, Math.min(region.to, region.line + TEST_LINES)]);
    else if (at !== -1) spans.push(around(at));
  }
  for (const line of about.lines ?? []) {
    const region = regions.findLast((one) => one.from <= line - 1 && line - 1 < one.to);
    spans.push(region === undefined || region.to - region.from > TEST_LINES ? around(line - 1) : [region.from, region.to]);
  }

  // The parts are taken in the order they were asked for, for as long as there is room, and shown in the file's own.
  const taken: [number, number][] = [];
  let room = TEST_FILE_CHARS;
  for (const [from, to] of spans) {
    const size = lines.slice(from, to).join("\n").length;
    if (from >= to || (size > room && taken.length > 0)) continue;
    room -= size;
    taken.push([from, to]);
  }
  taken.sort((a, b) => a[0] - b[0]);
  const parts: [number, number][] = [];
  for (const [from, to] of taken) {
    const last = parts.at(-1);
    if (last !== undefined && from <= last[1]) last[1] = Math.max(last[1], to);
    else parts.push([from, to]);
  }
  return [
    `### ${file.path} (parts of it: the file has ${lines.length.toLocaleString("en-US")} lines. Read the rest with read_file)`,
    ...parts.map(([from, to]) => `Lines ${from + 1} to ${to}:\n${whole(lines.slice(from, to).join("\n").slice(0, TEST_FILE_CHARS))}`),
  ].join("\n\n");
}
