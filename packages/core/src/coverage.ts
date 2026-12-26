/**
 * What a test suite can be held to in code, where it says which acceptance criterion each test proves.
 *
 * A test is only known to cover a criterion by saying so, and a model writes both the test and the claim. The
 * first real run that got a fact wrong passed every test: the design had swapped a value the requirements
 * stated for one worked out another way, and the test for that criterion worked its expectation out the same
 * way. Nothing here asks a model anything.
 */
import { testsIn } from "./outdated.js";

/** The longest thing in quotes that is still read as a value. Longer is a passage, which no test spells out. */
const VALUE_CHARS = 120;

/**
 * What stands between a pair of quotes, for each kind of quote a criterion is written with. A quote opens only
 * where no letter or digit comes before it, and closes only where none follows, so an apostrophe inside a word
 * opens nothing. Backticks are left out on purpose: they mark code, a command or a path, which is named in a
 * criterion far more often than it is printed.
 */
const QUOTED = [
  new RegExp(`(?<![A-Za-z0-9])['‘]([^'‘’\\n]{1,${VALUE_CHARS}})['’](?![A-Za-z0-9])`, "g"),
  new RegExp(`(?<![A-Za-z0-9])["“]([^"“”\\n]{1,${VALUE_CHARS}})["”](?![A-Za-z0-9])`, "g"),
];

/** What the result is no longer to have: "it prints 'a' instead of 'b'" states one value, and not two. */
const NO_LONGER = /\b(?:instead of|rather than)\s*$/i;

/**
 * Whether what stands between two quotation marks was quoted, and is not the words between one thing that was and
 * the next. Where quotation marks are what a text is about, as in "'\'' returns the char ' and no error", every
 * other pair of them holds such words. Those begin and end with the space that set them apart. A value may have a
 * space at one end, as ' (late)' has, and then its quotes stand where quotes are put: after a space, before one.
 */
function isQuoted(text: string, from: number, to: number): boolean {
  const said = text.slice(from + 1, to);
  const [opens, closes] = [/^\s/.test(said), /\s$/.test(said)];
  if (!opens && !closes) return true;
  return !(opens && closes) && /[\s([{]/.test(text[from - 1] ?? " ") && /[\s.,;:!?)\]}]/.test(text[to + 1] ?? " ");
}

/**
 * The exact values an acceptance criterion states: what it puts in single or double quotes. A name, a number, a
 * message: something a test can hold the result to letter for letter. They come back in the order the criterion
 * gives them. "The user's list isn't empty" states no value.
 */
export function statedValues(statement: string): string[] {
  const found: { at: number; value: string }[] = [];
  for (const quoted of QUOTED) {
    quoted.lastIndex = 0;
    for (let match = quoted.exec(statement); match !== null; match = quoted.exec(statement)) {
      const at = match.index;
      if (!isQuoted(statement, at, quoted.lastIndex - 1)) {
        // The mark at the end of what was not quoted may open what is.
        quoted.lastIndex = at + 1;
        continue;
      }
      const value = (match[1] ?? "").trim();
      if (value !== "" && !NO_LONGER.test(statement.slice(Math.max(0, at - 20), at))) found.push({ at, value });
    }
  }
  return [...new Set(found.sort((a, b) => a.at - b.at).map((one) => one.value))];
}

/** Letters that stand for the figures of a date or a time. */
const FIGURES = "(?:[Yy]{4}|[Yy]{2}|[Mm]{2}|[Dd]{2}|[Hh]{2}|[Ss]{2})";

/**
 * A blank in a value that is a form to be filled in: "Added [id]: <title>", "(due YYYY-MM-DD)", "Undid remove N",
 * "Added 1: ...". What may well be printed as it is written is none: the marks "[ ]" and "[x]", a word in capitals
 * such as "[ERROR]", a tag with its text right after it, and the dots of a word that was cut, as in "Hello...".
 */
const BLANK = new RegExp(
  "(?<![\\p{L}\\p{N}])(?:" +
    "\\[(?:ID|(?=[^\\]]*\\p{Ll})\\p{L}[\\p{L}\\p{N} _-]+)\\]" +
    "|[<{]\\p{L}[\\p{L}\\p{N} _-]*[>}]" +
    `|${FIGURES}(?:[-/.:]${FIGURES})+` +
    "|(?<![/-])N(?![/-])" +
    ")(?![\\p{L}\\p{N}])" +
    "|(?<=^|\\s)(?:\\.{3}|…)(?![\\p{L}\\p{N}.])",
  "gu",
);

/** A line that says how something is used, which is printed with its blanks: "Usage: tasks add <title>". */
const USAGE = /^\s*usage\b/i;

/** What stands around the blanks of a value, in order. A value that has none, or is nothing else, comes back whole. */
function around(value: string): string[] {
  const parts = USAGE.test(value) ? [] : value.split(BLANK);
  return parts.some((part) => part.trim() !== "") ? parts : [value];
}

/** Whether these parts stand in a text in this order, with something in the place of every blank between them. */
function inOrder(parts: readonly string[], text: string): boolean {
  let from = 0;
  for (const part of parts) {
    const at = text.indexOf(part, from);
    // Looked for past the end of the text, nothing at all is found at its end.
    if (at < from) return false;
    from = at + part.length + 1;
  }
  return true;
}

/** What a test has in quotes, or between slashes as a pattern. This reads text: a quote in a comment opens one too. */
const STRING = /(?<!\\)(["'])((?:\\.|(?!\1)[^\\\n]){0,2000})\1|(?<!\\)`((?:\\[\s\S]|[^\\`]){0,2000})`|\/(?<=[(,=:[]\s*\/)(?![/*])((?:\\.|[^\\/\n]){1,2000})\//g;
/** What opens a group of tests, and has the group's title after it. */
const GROUP = /\b(?:describe|context|suite|group|feature)(?:\.\w+)*\s*\(?$/;
/**
 * What stands between two strings that are passed one after the other: a comma, an arrow in PHP, where an option is
 * passed as `'--priority' => 'high'`, or what Rust writes for it, `.arg("--priority").arg("high")`.
 */
const NEXT = /^(?:,|=>|\]?\s*\)\s*\.args?\(\s*(?:&?\[)?)$/;

/** The words of a command, with a space around each and without the quotes that a shell takes off. */
const asWords = (text: string): string => ` ${text.replace(/["'`]/g, "").replace(/\s+/g, " ").trim()} `;

/** What the tests say, in the three ways a value can be written out in them. */
interface Written {
  /** As it stands in their files. */
  text: string;
  /**
   * The lines of every string in them, without what a string or a pattern needs a backslash for. What a test is
   * called is left out: "overdue lists what is late" holds no result to anything.
   */
  lines: string[];
  /** Strings that are passed one after another, as the words of a command are, each such row as one. */
  rows: string[];
}

function writtenIn(files: readonly { content: string }[]): Written {
  const text = files.map((file) => file.content).join("\n");
  const titles = new Set(files.flatMap((file) => testsIn(file.content).map(({ name }) => name)));
  const lines: string[] = [];
  const rows: string[][] = [];
  let end = 0;
  for (const match of text.matchAll(STRING)) {
    const written = match[2] ?? match[3] ?? match[4] ?? "";
    const before = text.slice(end, match.index).trim();
    end = match.index + match[0].length;
    const said = written.replace(/\\(n|[^\p{L}\p{N}\s])/gu, (_, one: string) => (one === "n" ? "\n" : one));
    if (!titles.has(written.trim()) && !GROUP.test(before.slice(-40))) lines.push(...said.split("\n"));
    const row = rows.at(-1);
    if (row !== undefined && NEXT.test(before)) row.push(said);
    else rows.push([said]);
  }
  return { text, lines, rows: rows.filter((row) => row.length > 1).map((row) => asWords(row.join(" "))) };
}

/**
 * Whether a value is written out in the tests. Real suites were found to write one in more ways than letter for
 * letter, and to be sent back for it: a test runs '--priority high' as `run(["add", "Pay rent", "--priority", "high"])`,
 * and no test can have 'Added [id]: [title]' in it. So the words of a command may be passed one after another, and
 * of a form what stands around its blanks is looked for, in one string or in one such row. A row that begins as the
 * value does has to end as it does too, since `["rename", "2", "Call Sam"]` is not the command 'rename 2'. An option
 * is no command, and may stand before other words.
 */
function has(tests: Written, value: string): boolean {
  if (tests.text.includes(value)) return true;
  const form = around(value);
  const command = around(asWords(value));
  const first = command[0] as string;
  const last = command.at(-1) as string;
  const goesOn = (row: string): boolean => row.startsWith(first) && !first.startsWith(" -") && !row.endsWith(last);
  return tests.lines.some((line) => inOrder(form, line)) || tests.rows.some((row) => inOrder(command, row) && !goesOn(row));
}

/** A criterion, and the values it states that no test has written out. */
export interface Unheld {
  criterion: string;
  values: string[];
}

/**
 * Where a test suite does not hold the result to a value a criterion states. A test is only known to cover a
 * criterion by saying so. This is the part of that which can be checked: a value the criterion states has to
 * be written out somewhere in the tests. A test that instead works the value out the way the code does passes
 * whatever the code does, and that is how a wrong result gets through with every test green.
 *
 * It reads text and can be wrong: about a word quoted only to name it, about an example that a test gives with
 * other words, and about a value that a test takes from a table of its own.
 */
export function unheldValues(criteria: readonly { id: string; statement: string }[], files: readonly { content: string }[]): Unheld[] {
  const tests = writtenIn(files);
  return criteria.map((criterion) => ({ criterion: criterion.id, values: statedValues(criterion.statement).filter((value) => !has(tests, value)) })).filter((one) => one.values.length > 0);
}

/** The values, as they are written when they are spoken of: each in quotes, the last joined with "and". */
export const quoted = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(" and ");

/**
 * The same, as it is put to the tests' author. Comes back empty when nothing is missing. Otherwise there is a
 * line for each criterion with a value missing, and a last one that says what to do about them.
 *
 * Because the reading can be wrong, it is put to the author once, the author is told that a word quoted only to
 * name something needs nothing done, and what comes back is taken.
 */
export function unprovenValues(criteria: readonly { id: string; statement: string }[], files: readonly { content: string }[]): string[] {
  const unheld = unheldValues(criteria, files);
  if (unheld.length === 0) return [];
  const blank = unheld.flatMap((one) => one.values).find((value) => around(value).length > 1)?.match(BLANK)?.[0];
  return [
    ...unheld.map((one) => `${one.criterion} states ${quoted(one.values)}, and no test has ${one.values.length === 1 ? "it" : "them"} written out.`),
    "A test proves a criterion by holding the result to what the criterion states. Write each value above into a test that fails when the result does not have it. " +
      (blank === undefined ? "" : `Where a value has a blank in it, as '${blank}' is one, write it with the blank filled in. `) +
      "Do not work a value out the way the code would: a test that computes its expectation as the code computes its answer passes whatever the code does. " +
      "A quoted word that only names something and is no part of the result, such as a command or a file, needs no test of its own: where that is all that is listed, send the same tests again.",
  ];
}
