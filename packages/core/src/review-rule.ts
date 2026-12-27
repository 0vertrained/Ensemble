/**
 * What a review holds a change up for. A reviewer of a real run turned down a change that passed every test, round
 * after round, for what it had not seen proven, until the rounds ran out and the work was thrown away. So a finding
 * above minor has to show something, and work is not given up for what its own tests might hold besides. What is left
 * then is told to the owner, who can judge it.
 */
import type { Change, Review, ReviewFinding } from "./artifacts.js";
import { isCode, switchedOff, testsTouched } from "./outdated.js";

/** What a change does to tests, by the files. */
export interface ItsTests {
  /** Test files it writes, or that are not as they were. One with nothing in it but comments is none. */
  brought: string[];
  /** Test files that were there before the work, of which it alters, takes away or switches off what they held. */
  altered: string[];
  /** Whether it changes code that a test could hold. */
  code: boolean;
}

/** Whether a file of code says nothing: it is empty, or all comments. */
const saysNothing = (content: string): boolean => content.split("\n").every((line) => /^\s*(?:$|\/\/|\/?\*|#|--|;)/.test(line));

export function itsTests(change: Pick<Change, "files" | "deletes">, before: ReadonlyMap<string, string>, isTest: (path: string) => boolean): ItsTests {
  const brought: string[] = [];
  const altered: string[] = [];
  for (const { path, content } of change.files) {
    const was = before.get(path);
    if (!isTest(path) || content === was) continue;
    const code = isCode(path);
    if (!code || !saysNothing(content)) brought.push(path);
    if (was === undefined) continue;
    const { tests, shared } = testsTouched(was, content, code);
    if (tests.length + shared.length > 0 || (code && switchedOff(was, content).length > 0)) altered.push(path);
  }
  const deletes = change.deletes ?? [];
  for (const path of deletes) if (isTest(path) && before.has(path)) altered.push(path);
  return { brought, altered, code: [...change.files.map((file) => file.path), ...deletes].some((path) => !isTest(path) && isCode(path)) };
}

/** How a review of a change is taken. */
export interface ReviewRule {
  /** A finding has to show something. A run that began before it had to goes on without. */
  shown: boolean;
  /** The change fails tests that passed before it. Whatever its reviewer finds holds it up then. */
  broken?: boolean;
  /** No round is left: a change that is held up now is given up. */
  last?: boolean;
  /** What the change does to tests. Left out where its author may not write any, and could put nothing right that is said of them. */
  tests?: ItsTests;
  /**
   * Set where its reviewer has a desk with the change on it, and what it says of the code can be tried there: whether
   * it ran anything, and whether the project's tests passed when the harness ran them with the change.
   */
  desk?: { ran: () => boolean; pass: boolean };
  /** The tests pass with the change only as it has them run: those the project had fail once they are started as before, or it is what `lost` says. */
  oldStartFails?: boolean;
  /** Set beside that where none of them fails that way, or nobody can say: not all of them are run with the change, or one that fails does not count. */
  lost?: boolean;
}

const aboveMinor = (review: Review): ReviewFinding[] => review.findings.filter((finding) => finding.severity !== "minor");

/** What a finding is about: by its own word, and where it says nothing, by the files it names. */
function aboutOf(finding: ReviewFinding, { tests }: ReviewRule, isTest: (path: string) => boolean): "code" | "tests" | "old_tests" {
  if (finding.about !== undefined) return finding.about;
  const { file } = finding;
  if (file === undefined || !file.split(/,\s*/).every(isTest)) return "code";
  return tests?.altered.some((path) => file.includes(path)) === true ? "old_tests" : "tests";
}

/** The findings that hold a change up. Where there are none, its reviewer lets it through, whatever else it says. */
export function holding(review: Review, rule: ReviewRule, isTest: (path: string) => boolean): ReviewFinding[] {
  const serious = aboveMinor(review);
  // A reviewer that asks for changes but lists nothing above minor has stated a preference, and that sends no work back.
  if (!rule.shown) return review.verdict === "approve" ? [] : serious;
  // Of a change that breaks tests, a reviewer that asks for changes is taken at its word, whatever it calls what it finds.
  if (rule.broken === true) return review.verdict === "approve" ? serious : review.findings;
  return serious.filter((finding) => {
    if (aboutOf(finding, rule, isTest) !== "tests") return finding.shows !== undefined;
    if (rule.tests === undefined) return false;
    // That code comes with no test at all is plain to see, and it is not let through at the end either.
    return (rule.tests.brought.length === 0 && rule.tests.code) || (finding.shows !== undefined && rule.last !== true);
  });
}

/** Words with which reviewers of real runs said that they had not found out what they held a change up for. */
const NOT_FOUND_OUT =
  /\b(?:un(?:verified|confirmed|proven)|not (?:been |yet )?(?:verified|confirmed|proven)|(?:was|were) not read|has not been (?:checked|tested)|did not (?:check|verify|confirm|test)|(?:cannot|can't|could not|couldn't) (?:be )?(?:check|confirm|verif|tell|say)\w*)\b/i;

const count = (n: number, one: string, many: string): string => (n === 1 ? one : `${n} ${many}`);

/**
 * What a reviewer is put to that would hold a change up for what its code does, and tried nothing. One of a real run
 * said three times that inputs were not read which were, in tests that had just passed: it went by what it had said
 * before. The change was right, and the job was taken from its author for it.
 */
const tryIt = ({ desk }: ReviewRule): string =>
  `You hold this change up for what its code does, and ran nothing at your desk, which has the change on it.` +
  `${desk?.pass !== true ? "" : " The harness ran the project's tests with the change, and they pass."} ` +
  `Try it before you say it: run the input you give in \`shows\` there, with a short script or one test, and put in \`shows\` what came out. ` +
  `If the code does what was asked after all, take the finding out, and approve where nothing else is left. ` +
  `What cannot be run, such as a comment or a rule of the project's, needs no trying: send that again as it is.`;

/**
 * What a reviewer is put to that would let a change through with which the tests a project had fail, unless they are
 * started the new way. Only the request can call for that, and whether it does is for somebody to say who has read it.
 */
const ONLY_THE_NEW_WAY =
  "With this change the tests the project had fail once they are started as they were before the work, and if you let it through it lands all the same. " +
  "That is right only where what was asked for calls for it: it cannot be done with the tests started as before, or it changes what fails. If so, send your review again as it is. " +
  "If not, ask for changes, with `old_tests` in `about`: the tests the project had have to pass as they were started before.";

/** The same where what a count says is that not all of them are run, or that one that fails does not count. */
const NOT_ALL_OF_THEM =
  "With this change not all of the tests the project had are run, or one that fails does not count, as what the harness found says, and if you let it through it lands all the same. " +
  "That is right only where what was asked for calls for it. If so, send your review again as it is. " +
  "If not, ask for changes, with `old_tests` in `about`: all of the tests the project had have to be run, and one that fails has to fail the command.";

/**
 * What a reviewer is asked about its review, once, before it is taken. Asked only where the answer decides whether the
 * change is held up: what shows a finding, whether it has been found out or tried, and whether it is about tests, where
 * that is what lets the change through or holds it up.
 */
export function questionsFor(review: Review, rule: ReviewRule, isTest: (path: string) => boolean): string[] {
  const about = (finding: ReviewFinding): string => aboutOf(finding, rule, isTest);
  // What is said of tests to somebody who writes none holds nothing up, whatever it is called.
  const serious = aboveMinor(review);
  const counts = rule.tests === undefined && rule.broken !== true ? serious.filter((finding) => about(finding) !== "tests") : serious;
  if (!rule.shown) return [];
  const anew = rule.oldStartFails === true && (review.verdict === "approve" || holding(review, rule, isTest).length === 0) ? [rule.lost === true ? NOT_ALL_OF_THEM : ONLY_THE_NEW_WAY] : [];
  if (serious.length === 0) return anew;
  if (review.verdict === "approve") {
    if (counts.length === 0) return anew;
    return [
      ...anew,
      `You approve this change with ${count(counts.length, "a finding", "findings")} above minor, and what is above minor holds a change up. If you can show it, ask for changes and say in \`shows\` what shows it. If you cannot, make it minor.`,
    ];
  }
  const holds = holding(review, rule, isTest);
  const untried = rule.desk !== undefined && !rule.desk.ran();
  const claims = untried && holds.some((finding) => finding.severity !== "minor" && about(finding) === "code");
  if (rule.broken === true) return claims ? [tryIt(rule)] : [];
  const unshown = counts.filter((finding) => finding.shows === undefined && !holds.includes(finding));
  const asks: string[] = [];
  if (holds.length === 0 && unshown.length > 0) {
    asks.push(
      `You ask for changes${unshown.length === serious.length ? " and show nothing" : `, and do not say what shows ${count(unshown.length, "one of your findings", "of your findings")}`}. For each finding above minor, say in \`shows\` an input or an action, what the change gives for it and what it should give. ` +
        `For its tests, say what could break with every test still passing. What was asked for and is not there, a rule that is broken, and a fact that nobody looked up are shown by naming them. ` +
        `${untried ? "You have a desk with the change on it: run it there and see. " : ""}Where you cannot say it, it is a doubt: make it minor. A change is not held up for doubts, so where nothing else is left, approve it.`,
    );
  }
  if (claims) asks.push(tryIt(rule));
  const unsure = holds.map((finding) => (finding.shows === undefined ? undefined : NOT_FOUND_OUT.exec(finding.shows)));
  const first = unsure[0];
  if (!claims && first != null && unsure.every((found) => found != null)) {
    const near = first.input.slice(Math.max(0, first.index - 60), first.index + first[0].length + 40).replace(/\s+/g, " ").trim();
    asks.push(
      `What you give in \`shows\` reads as if you had not found it out: "${near}". If so, it is a doubt: make it minor, and approve where nothing else is left. If you have found it out, send it again as it is. A fact that nobody looked up is found out by that alone.`,
    );
  }
  // Where no round is left, or whoever made the change writes no tests, its reviewer's word for what a finding is about
  // decides. So it is asked for in so many words: a defect of the code would go by for one, and the work for another.
  const { altered = [] } = rule.tests ?? {};
  const byItsWord = serious.filter((finding) => finding.shows !== undefined && (about(finding) === "tests" ? !holds.includes(finding) : about(finding) === "old_tests" && altered.length === 0));
  if ((rule.last === true || rule.tests === undefined) && byItsWord.length > 0 && holds.every((finding) => byItsWord.includes(finding))) {
    asks.push(
      `${rule.tests === undefined ? "What you show is about tests, and whoever made this change writes none, so nothing would be put right by sending it back." : "No round is left for this change, and what you show is about tests."} ` +
        `If the code does what was asked, say \`tests\` in \`about\`: the work lands, and its owner reads your findings. ` +
        `A finding about what the code does has to say \`code\`, and one about what the change does to a test that was there before the work \`old_tests\`. Either holds the work up. ` +
        (altered.length === 0 ? "The change touches nothing that the test files held before." : `The change alters or takes away tests that were there before in ${altered.join(", ")}.`),
    );
  }
  return asks;
}

/** A finding as the change's author is told it. `doubted` is one that would not have held the change up by itself. */
export function toAuthor(finding: ReviewFinding, doubted: boolean): string {
  const shows = finding.shows !== undefined ? ` What shows it: ${finding.shows}` : doubted ? " The reviewer did not say what shows this: find out whether it is so." : "";
  return `[${finding.severity}]${finding.file === undefined ? "" : ` ${finding.file}:`} ${finding.comment}${shows}`;
}
