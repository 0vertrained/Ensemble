/**
 * What a test suite can be held to in code, where it says which acceptance criterion each test proves.
 *
 * A test is only known to cover a criterion by saying so, and a model writes both the test and the claim. The
 * first real run that got a fact wrong passed every test: the design had swapped a value the requirements
 * stated for one worked out another way, and the test for that criterion worked its expectation out the same
 * way. Nothing here asks a model anything.
 */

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

/**
 * The exact values an acceptance criterion states: what it puts in single or double quotes. A name, a number, a
 * message: something a test can hold the result to letter for letter. They come back in the order the criterion
 * gives them. "The user's list isn't empty" states no value.
 */
export function statedValues(statement: string): string[] {
  const found: { at: number; value: string }[] = [];
  for (const quoted of QUOTED) {
    for (const match of statement.matchAll(quoted)) {
      const value = (match[1] ?? "").trim();
      if (value !== "") found.push({ at: match.index ?? 0, value });
    }
  }
  return [...new Set(found.sort((a, b) => a.at - b.at).map((one) => one.value))];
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
 * It reads text and can be wrong, about a word quoted only to name it.
 */
export function unheldValues(criteria: readonly { id: string; statement: string }[], files: readonly { content: string }[]): Unheld[] {
  const written = files.map((file) => file.content).join("\n");
  return criteria.map((criterion) => ({ criterion: criterion.id, values: statedValues(criterion.statement).filter((value) => !written.includes(value)) })).filter((one) => one.values.length > 0);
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
  return [
    ...unheld.map((one) => `${one.criterion} states ${quoted(one.values)}, and no test has ${one.values.length === 1 ? "it" : "them"} written out.`),
    "A test proves a criterion by holding the result to what the criterion states. Write each value above into a test that fails when the result does not have it. " +
      "Do not work a value out the way the code would: a test that computes its expectation as the code computes its answer passes whatever the code does. " +
      "A quoted word that only names something and is no part of the result, such as a command or a file, needs no test of its own: where that is all that is listed, send the same tests again.",
  ];
}
