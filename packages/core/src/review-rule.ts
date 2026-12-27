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
  /** Test files it writes, or that are not as they were. */
  brought: string[];
  /** Test files that were there before the work, of which it alters, takes away or switches off what they held. */
  altered: string[];
}

export function itsTests(change: Pick<Change, "files" | "deletes">, before: ReadonlyMap<string, string>, isTest: (path: string) => boolean): ItsTests {
  const brought: string[] = [];
  const altered: string[] = [];
  for (const { path, content } of change.files) {
    const was = before.get(path);
    if (!isTest(path) || content === was) continue;
    brought.push(path);
    if (was === undefined) continue;
    const code = isCode(path);
    const { tests, shared } = testsTouched(was, content, code);
    if (tests.length + shared.length > 0 || (code && switchedOff(was, content).length > 0)) altered.push(path);
  }
  for (const path of change.deletes ?? []) if (isTest(path) && before.has(path)) altered.push(path);
  return { brought, altered };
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
    // That there is no test at all is plain to see, and work without one is not let through at the end either.
    return rule.tests.brought.length === 0 || (finding.shows !== undefined && rule.last !== true);
  });
}

/** Words with which reviewers of real runs said that they had not found out what they held a change up for. */
const NOT_FOUND_OUT =
  /\b(?:un(?:verified|confirmed|proven)|not (?:been |yet )?(?:verified|confirmed|proven)|(?:was|were) not read|has not been (?:checked|tested)|did not (?:check|verify|confirm|test)|(?:cannot|can't|could not|couldn't) (?:be )?(?:check|confirm|verif|tell|say)\w*)\b/i;

const count = (n: number, one: string, many: string): string => (n === 1 ? one : `${n} ${many}`);

/**
 * What a reviewer is asked about its review, once, before it is taken. Asked only where the answer decides whether the
 * change is held up: what shows a finding, whether it has been found out, and at the end, whether it is only about the
 * tests that came with the change.
 */
export function questionsFor(review: Review, rule: ReviewRule, isTest: (path: string) => boolean): string[] {
  const serious = aboveMinor(review);
  if (!rule.shown || serious.length === 0) return [];
  if (review.verdict === "approve") {
    return [
      `You approve this change with ${count(serious.length, "a finding", "findings")} above minor, and what is above minor holds a change up. If you can show it, ask for changes and say in \`shows\` what shows it. If you cannot, make it minor.`,
    ];
  }
  if (rule.broken === true) return [];
  const holds = holding(review, rule, isTest);
  const ofTests = serious.filter((finding) => aboutOf(finding, rule, isTest) === "tests");
  const unshown = serious.filter((finding) => finding.shows === undefined && !holds.includes(finding) && !(rule.tests === undefined && ofTests.includes(finding)));
  const asks: string[] = [];
  if (holds.length === 0 && unshown.length > 0) {
    asks.push(
      `You ask for changes${unshown.length === serious.length ? " and show nothing" : `, and do not say what shows ${count(unshown.length, "one of your findings", "of your findings")}`}. For each finding above minor, say in \`shows\` an input or an action, what the change gives for it and what it should give. ` +
        `For its tests, say what could break with every test still passing. What was asked for and is not there, a rule that is broken, and a fact that nobody looked up are shown by naming them. ` +
        `Where you cannot say it, it is a doubt: make it minor. A change is not held up for doubts, so where nothing else is left, approve it.`,
    );
  }
  const unsure = holds.map((finding) => (finding.shows === undefined ? undefined : NOT_FOUND_OUT.exec(finding.shows)));
  const first = unsure[0];
  if (first != null && unsure.every((found) => found != null)) {
    const near = first.input.slice(Math.max(0, first.index - 60), first.index + first[0].length + 40).replace(/\s+/g, " ").trim();
    asks.push(
      `What you give in \`shows\` reads as if you had not found it out: "${near}". If so, it is a doubt: make it minor, and approve where nothing else is left. If you have found it out, send it again as it is. A fact that nobody looked up is found out by that alone.`,
    );
  }
  if (rule.last === true && holds.length === 0 && ofTests.some((finding) => finding.shows !== undefined)) {
    const altered = rule.tests?.altered ?? [];
    asks.push(
      `No round is left for this change, and what you show is about the tests that came with it. If the code does what was asked, leave it at that: the work lands, and its owner reads your findings. ` +
        `A finding about what the code does has to say \`code\` in \`about\`, and one about a test that was there before the work \`old_tests\`. Either holds the work up.` +
        (altered.length === 0 ? "" : ` The change alters or takes away tests that were there before in ${altered.join(", ")}.`),
    );
  }
  return asks;
}

/** A finding as the change's author is told it. `doubted` is one that would not have held the change up by itself. */
export function toAuthor(finding: ReviewFinding, doubted: boolean): string {
  const shows = finding.shows !== undefined ? ` What shows it: ${finding.shows}` : doubted ? " The reviewer did not say what shows this: find out whether it is so." : "";
  return `[${finding.severity}]${finding.file === undefined ? "" : ` ${finding.file}:`} ${finding.comment}${shows}`;
}
