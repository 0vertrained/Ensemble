/**
 * Which of the tests a project has are nearest to a change, so that whoever designs the change is shown the ones
 * it may make untrue and does not have to guess where they are.
 *
 * The first run of this with a real model showed why. Its architect knew that some test expected the words the
 * request changed. It had seen only the names of the files, named a test file that is not there, was told that it
 * is not, and left the test out. So the owner approved a plan that said nothing of it.
 *
 * Nearness is told from words and from which files a test uses, so much of what is found has nothing to do with
 * the change. It is shown to a role to judge from, and nothing is decided by it.
 */
import type { FileWrite } from "./artifacts.js";
import { countTerms, rankCode } from "./codemap.js";
import { statedValues } from "./coverage.js";
import { IMPORTS, isCode, regionsOf } from "./outdated.js";

/** A test as it stands in its file: the first of its lines and the last, counted from 1, and its text. */
interface TestText {
  path: string;
  name: string;
  from: number;
  to: number;
  text: string;
}

export interface NearTest extends TestText {
  /** Whether its file goes by one the change is made in: it is called after it, or uses it. */
  ofChange: boolean;
}

/**
 * What a test counts for by the file it is in: one that is called after a file the change is made in, one that
 * uses such a file, and any other. Words alone are not enough. In this repository's own history the thirty nearest
 * hold nine in ten of the tests a commit rewrote, and only six in ten where the files it changed are left out of it.
 */
const CALLED_AFTER = 1;
const USES = 0.6;
const ANY_OTHER = 0.3;
/** The most questions that are asked of a project's tests for one change. */
const QUESTIONS = 40;
/** A name of a file shorter than this is found in any other. */
const NAME_CHARS = 3;

const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** What a file goes by where it is used: its name without the ending, or its folder's where the file only stands for the folder. */
function goesBy(path: string): string {
  const name = nameOf(path).replace(/\.[^.]+$/, "");
  const folder = nameOf(folderOf(path));
  return /^(?:index|main|mod|lib|__init__)$/.test(name) && !/^(?:|src|lib)$/.test(folder) ? folder : name;
}

/** The same without what says that it is a test: "format" for format.js, format.test.js, test_format.py and FormatTest.java. */
const bare = (path: string): string =>
  goesBy(path)
    .replace(/^Tests?(?=[A-Z])|(?:Tests?|Spec|IT)$/g, "")
    .toLowerCase()
    .replace(/(^|[._-])(?:tests?|spec|it)(?=[._-]|$)/g, "$1")
    .replace(/[._-]+/g, " ")
    .trim();

/** Whether a test file is called after another file. */
export function calledAfter(test: string, file: string): boolean {
  const name = bare(file);
  return name !== "" && bare(test) === name;
}

/** A file whose imports give a path in quotes, where the other words on the line are names. */
const PATHS_IN_QUOTES = /\.(?:[cm]?[jt]sx?|vue|svelte)$/;

/** Whether a test file uses another file, as far as its text says: it gives its path in quotes, imports it, or uses a class of its name. */
function uses(test: FileWrite, lines: readonly string[], file: string): boolean {
  // In Go what stands in one folder is one package, and is used without a word.
  if (test.path.endsWith(".go") && file.endsWith(".go") && folderOf(test.path) === folderOf(file)) return true;
  const name = goesBy(file);
  if (name.length < NAME_CHARS || !test.content.includes(name)) return false;
  const written = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // The word alone in quotes may be anything, such as the name of a branch.
  if (new RegExp(`(?:[/.\\\\]${written}(?:\\.\\w+)?|["'\`]${written}\\.\\w+)["'\`]`).test(test.content)) return true;
  if (PATHS_IN_QUOTES.test(test.path)) return false;
  const word = new RegExp(`(?<![\\w$])${written}(?![\\w$])`);
  return /^[A-Z][a-z]/.test(name) ? word.test(test.content) : lines.some((line) => IMPORTS.test(line) && word.test(line));
}

/** The sentences of a request, each of which may be about another thing. */
export const sentencesOf = (text: string): string[] =>
  text
    .replace(/\r/g, "")
    .split(/\n\s*\n|(?<=[.!?:])\s+(?=[A-Z"'`-])/)
    .map((one) => one.replace(/\s+/g, " ").trim())
    .filter((one) => one.length > 12);

const testsOf = ({ path, content }: FileWrite, lines = content.split("\n")): TestText[] =>
  regionsOf(content, lines).map(({ name, from, to }) => ({ path, name, from: from + 1, to, text: lines.slice(from, to).join("\n") }));

/**
 * The tests of these files, nearest first, for what is `asked`, a sentence or a criterion at a time, of a change
 * to the files `changing`. A test that shares nothing with what is asked comes last where its file goes by one of
 * those files, since it holds what that code does today, and is left out where it does not.
 *
 * Each question gives a test a part of what it gives the test that answers it best, so that a long request does
 * not bury one criterion under the others. A test that holds a value a question puts in quotes answers it by that
 * alone, and the more so the fewer do.
 */
export function nearestTests(files: readonly FileWrite[], asked: readonly string[], changing: readonly string[]): NearTest[] {
  const tests: NearTest[] = [];
  const counts: number[] = [];
  const code = changing.filter(isCode);
  for (const file of files) {
    const lines = file.content.split("\n");
    const own = testsOf(file, lines);
    if (own.length === 0) continue;
    const counting = code.some((one) => calledAfter(file.path, one)) ? CALLED_AFTER : code.some((one) => uses(file, lines, one)) ? USES : ANY_OTHER;
    for (const test of own) {
      tests.push({ ...test, ofChange: counting !== ANY_OTHER });
      counts.push(counting);
    }
  }
  const words = tests.map(({ name, text }) => countTerms(name, text));
  const total = new Float64Array(tests.length);
  for (const question of [...new Set(asked)].slice(0, QUESTIONS)) {
    const answers = new Map(rankCode(words, question).map(({ index, score }) => [index, score]));
    for (const value of statedValues(question)) {
      const holding = tests.flatMap(({ text }, index) => (value.length >= NAME_CHARS && text.includes(value) ? [index] : []));
      // As much as a word counts for that stands in so many of them.
      const weight = 2.4 * Math.log(1 + (tests.length - holding.length + 0.5) / (holding.length + 0.5));
      for (const index of holding) answers.set(index, (answers.get(index) ?? 0) + weight);
    }
    let best = 0;
    for (const score of answers.values()) best = Math.max(best, score);
    for (const [index, score] of answers) total[index] = (total[index] as number) + (score / best) ** 2;
  }
  return tests
    .map((test, index) => ({ test, index, score: (total[index] as number) * (counts[index] as number) }))
    .filter(({ test, score }) => score > 0 || test.ofChange)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ test }) => test);
}

/** How many of the nearest are shown at all, how many of them with their text, and how long that may be: for one, and for all. */
const SHOWN = 30;
const WITH_TEXT = 12;
const TEXT_LINES = 40;
const TEXT_CHARS = 1_400;
const ALL_CHARS = 8_000;

export interface ShownTests {
  output: string;
  /** Whether any of them is in a file that goes by one the change is made in. */
  ofChange: boolean;
  /** Those whose whole text is in it. Whoever was shown it has read these tests. */
  whole: NearTest[];
  /** How many tests it shows or names, and the files they are in. */
  tests: number;
  files: string[];
}

/** The nearest tests as text for a role: the first ones as they stand in their files, and then more by name. Those in a file of `seen` are left out. */
export function showNearest(nearest: readonly NearTest[], seen: ReadonlySet<string> = new Set()): ShownTests | undefined {
  const shown: { test: NearTest; text: string; cut: boolean }[] = [];
  const named = new Map<string, NearTest[]>();
  let left = ALL_CHARS;
  for (const test of nearest.slice(0, SHOWN)) {
    if (seen.has(test.path)) continue;
    // A test inside of one that is shown is shown with it, and one around it would show it again.
    if (shown.some(({ test: other }) => other.path === test.path && test.from <= other.to && other.from <= test.to)) continue;
    const lines = test.text.split("\n");
    const text = lines.slice(0, TEXT_LINES).join("\n").slice(0, TEXT_CHARS);
    if (shown.length < WITH_TEXT && text.length <= left) {
      left -= text.length;
      shown.push({ test, text, cut: text.length < test.text.length });
    } else named.set(test.path, [...(named.get(test.path) ?? []), test]);
  }
  const first = shown.map(({ test, text, cut }) => `${test.path}, lines ${test.from}-${test.to}:\n${text}${cut ? "\n[cut: read the file for the rest]" : ""}`);
  const rest = [...named].map(([path, tests]) => `- ${path}: ${tests.map(({ name, from }) => `"${name}" (line ${from})`).join(", ")}`);
  if (first.length === 0) return undefined;
  return {
    output: ["The nearest first.", ...first, ...(rest.length === 0 ? [] : [`More of them, by name only:\n${rest.join("\n")}`])].join("\n\n"),
    ofChange: [...shown.map(({ test }) => test), ...[...named.values()].flat()].some((test) => test.ofChange),
    whole: shown.filter(({ cut }) => !cut).map(({ test }) => test),
    tests: shown.length + [...named.values()].flat().length,
    files: [...new Set([...shown.map(({ test }) => test.path), ...named.keys()])],
  };
}

/**
 * The tests somebody means who names them in a file that is not there: those called what they say, wherever they
 * are, or else those that hold what they put in quotes, going by the quote that fewest tests hold.
 */
export function testsMeant(files: readonly FileWrite[], names: readonly string[], why: string): { path: string; name: string }[] {
  const tests = files.flatMap((file) => testsOf(file));
  const called = tests.filter(({ name }) => names.includes(name));
  if (called.length > 0) return called;
  return (
    statedValues(why)
      .filter((value) => value.length >= NAME_CHARS)
      .map((value) => tests.filter(({ text }) => text.includes(value)))
      .filter((holding) => holding.length > 0)
      .sort((a, b) => a.length - b.length)[0] ?? []
  );
}
