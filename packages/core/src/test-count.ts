/**
 * How many tests a run ran, read off what test runners print at the end. That a run passes says nothing of the tests
 * that were not in it, and how many there were does: with as many as before, none was left out, whatever else became of
 * the way they are started.
 */
import type { OnOldCode, StartedNow, StillRun, Unrun } from "./events.js";

/** What the runners of a run say of it, all of them taken together. */
export interface TestCount {
  passed: number;
  /** Those that failed or broke off. One that was skipped is in neither. */
  failed: number;
  /** Set where something counts packages and not tests. Fewer of them are fewer tests, and as many of them say nothing of what is in each. */
  coarse?: true;
}

/** How many ran. */
export const ranIn = ({ passed, failed }: TestCount): number => passed + failed;

/** Whether some of the tests a project had are not run any more, or one that fails does not count. */
export const isWorse = ({ had, runs, unfelt, short }: StillRun): boolean => runs < had || unfelt !== undefined || short !== undefined;

const howMany = (runs: number): string => (runs === 0 ? "none is" : runs === 1 ? "one is" : `${runs} are`);

/** What a count says of the tests a project had, in one sentence. `whose` says whose they are: "you had", or "the project had". */
export function stillInShort({ had, runs, atMost, untouched, packages, silent, unfelt, tables, short }: StillRun, whose: string): string {
  if (short !== undefined) return `Of the ${short.had === 1 ? "one test" : `${short.had} tests`} in ${short.files.length === 1 ? "a file" : `${short.files.length} files`} that this work changes, ${howMany(short.runs)} run.`;
  const those = `${had === 1 ? "one" : had} ${packages === true ? `package${had === 1 ? "" : "s"} with tests` : `test${had === 1 ? "" : "s"}`} ${whose}${untouched === true ? " in files that this work leaves alone" : ""}`;
  if (silent === true) return `The test command does not say any more whether it runs the ${those}, and one that fails does not count.`;
  if (runs < had) return `Of the ${those}, ${atMost === true && runs > 0 ? "at most " : ""}${howMany(runs)} still run.${tables === true ? " Some files have a test for each entry of a table, so it may only be that one of those has fewer entries now." : ""}`;
  return `${had === 1 ? `The ${those} is` : `All ${those} are`} still run${unfelt === undefined ? "" : ", and one that fails does not count any more"}.`;
}

/** The same with where that is, and with how the harness knows of a failure that does not count. That names files of the project's. */
export const stillSaid = (still: StillRun, whose: string): string => `${stillInShort(still, whose)}${whereItIs(still)}`;

const whereItIs = ({ unfelt, files = 1, short }: StillRun): string =>
  short !== undefined ? ` ${short.files.length === 1 ? "It is" : "They are"} ${short.files.slice(0, 3).join(", ")}${short.files.length > 3 ? ` and ${short.files.length - 3} more` : ""}.` : unfelt === undefined ? "" : ` The harness made one in ${unfelt}${files === 1 ? "" : `, and one in ${files === 2 ? "another file" : `each of ${files - 1} other files`},`} fail on purpose, and the test command passed all the same.`;

const testsIt = (files: readonly string[], named: boolean): string =>
  `The tests that this work brings in ${named ? `${files.slice(0, 3).join(", ")}${files.length > 3 ? ` and ${files.length - 3} more files` : ""}` : files.length === 1 ? "a file of its own" : `${files.length} files of its own`}`;

/** What is said of tests that the work brings and that prove nothing. `named` has it name the files, which are the project's. */
export const unrunSaid = ({ files, passes }: Unrun, named = true): string => `${testsIt(files, named)} ${passes === true ? "pass without it as well" : "are never run by the test command"}.`;

/** What is said of them where something would notice if the work were taken out again. Which of them do, a run of all of them does not tell. */
export const heldSaid = ({ files }: Pick<OnOldCode, "files">, named = true): string => `At least one of the ${testsIt(files, named).slice("The ".length)} fails without it, as it should be.`;

/** The same for whoever has the work in the end, with what that means. */
export const unrunTold = (unrun: Unrun): string => `${unrunSaid(unrun)} ${unrun.passes === true ? "They hold nothing that is new." : "They prove nothing yet."}`;

/** What the work does to how a project's tests are run, before it is said what: something that is known to have them started another way, or not. */
export const startedSaid = ({ altered }: Pick<StartedNow, "altered">, whose: string): string => (altered.length > 0 ? `This work has ${whose} tests started another way than before.` : `Not all of ${whose} tests count with this work.`);

/** What became of the tests a project had once they were started as before the work. */
export const oldWaySaid = ({ altered, before }: Pick<StartedNow, "altered" | "before">): string =>
  before === "passed"
    ? "Started as they were before, they pass as well."
    : before === "needed"
      ? "Started as they were before, the test command fails. That hides nothing: all of them are run as they are started now, and one that fails counts."
      : before === "failed"
        ? "Started as they were before, some of them fail. The reviewer was shown that and let it through."
        : altered.length === 0
          ? "The harness knows of nothing that was altered for that."
          : "How they end as they were started before is not known.";

/** What one line adds to the count. */
interface Said {
  passed?: number;
  failed?: number;
}

/** One way in which a runner says it, on one line. */
interface Way {
  line: RegExp;
  says: (found: readonly (string | undefined)[]) => Said;
  /** Printed again and again as the run goes on: the last one goes for all. */
  last?: true;
  /** Taken only where no runner gave a count in another way: a line for each test, or for each package. */
  otherwise?: "test" | "package";
}

const n = (text: string | undefined): number => Number(text ?? 0);
/** The numbers in a text that stand before one of some words, taken together: "2 failed, 1 error". */
const before = (text: string | undefined, words: RegExp): number => [...(text ?? "").matchAll(/(\d+) ([a-z]+)/gi)].reduce((sum, [, count, word]) => sum + (words.test(word as string) ? n(count) : 0), 0);
/** The same where the word stands first: "Failures: 2", "errors=1". */
const after = (text: string | undefined, words: RegExp): number => [...(text ?? "").matchAll(/([a-z]+)(?:: |=)(\d+)/gi)].reduce((sum, [, word, count]) => sum + (words.test(word as string) ? n(count) : 0), 0);

const PASSED = /^(?:pass(?:ed|ing)?|xfailed|xpassed|flaky|success)$/i;
const FAILED = /^(?:fail(?:s|ed|ures?|ing)?|errors?|cancelled)$/i;
const NOT_RUN = /^(?:pendings?|skip(?:s|ped)?|excluded|omissions?|ignored|incomplete|todo)$/i;

/**
 * Node's own runner, and others that print what TAP calls a summary. Node takes a file in which no test ran for one that
 * passed, and has a line for it as it has for a test. So with one test in each, as many would pass with all of them left out.
 * It has such a line for a suite as well, which may be called as a file is, and does not count that.
 */
const NODE: Way = { line: /^(?:#|ℹ) (pass|fail|cancelled) (\d+)$/, says: ([, word, count]) => (word === "pass" ? { passed: n(count) } : { failed: n(count) }) };
const NODE_FILE: Way = { line: /^(?:ok \d+ - |✔ (?=\S+ \([\d.]+ms\)$))(\S*(?:\/|test|spec)\S*\.[cm]?[jt]sx?)(?: \([\d.]+ms\))?$/, says: () => ({ passed: 1 }) };
/** How it says that one of those lines is of a suite: before it, for people, and right after it as TAP. */
const NODE_SUITE = /^▶ (\S+)$|^ {2}type: '(suite)'$/;

const WAYS: readonly Way[] = [
  NODE,
  NODE_FILE,
  // Jest, "Tests: 1 failed, 5 passed, 6 total", and Vitest, "Tests  1 failed | 5 passed (6)".
  { line: /^\s*Tests:?\s+(.*(?:\d+ total|\(\d+\)))$/, says: ([, rest]) => ({ passed: before(rest, PASSED), failed: before(rest, FAILED) }) },
  // Playwright, "5 passed (2.1s)", Bun, "5 pass", Mocha, "5 passing (3ms)", and AVA, "5 tests passed".
  { line: /^[^\w#]*(\d+) (?:tests? )?(pass(?:ed|ing)?|fail(?:ed|ing)?|flaky)(?: \([^)]*\))?$/, says: ([, count, word]) => (PASSED.test(word as string) ? { passed: n(count) } : { failed: n(count) }) },
  // pytest, "5 passed, 1 skipped, 2 subtests passed in 0.10s".
  { line: /^=*\s*((?:\d+ (?:subtests )?[a-z]+(?:, )?)+) in [\d.]+s\b/, says: ([, rest]) => ({ passed: before(rest, PASSED), failed: before(rest, FAILED) }) },
  { line: /^=*\s*no tests ran in [\d.]+s\b/, says: () => ({ passed: 0 }) },
  // unittest says how many it ran, and then what became of them.
  { line: /^Ran (\d+) tests? in [\d.]+s$/, says: ([, count]) => ({ passed: n(count) }) },
  {
    line: /^(?:OK|FAILED) \(((?:[a-z ]+=\d+(?:, )?)+)\)$/,
    says: ([, rest]) => ({ passed: -after(rest, FAILED) - after(rest, NOT_RUN), failed: after(rest, FAILED) }),
  },
  // Cargo, for each of its targets, and nextest.
  { line: /^test result: \w+\. (\d+) passed; (\d+) failed;/, says: ([, passed, failed]) => ({ passed: n(passed), failed: n(failed) }) },
  { line: /^\s*Summary \[.*\] +\d+(?:\/\d+)? tests? run: (.*)$/, says: ([, rest]) => ({ passed: before(rest, PASSED), failed: before(rest, FAILED) }) },
  // RSpec, Jasmine, ExUnit, bats, minitest and test-unit: "5 examples, 1 failure, 1 pending".
  {
    line: /^((?:\d+ (?:doctests?|propert(?:y|ies)), )*\d+ (?:examples?|specs?|tests?|runs?)), (?:\d+ assertions, )?(\d+ failures?.*)$/,
    says: ([, count, rest]) => ({ passed: before(count, /./) - before(rest, FAILED) - before(rest, NOT_RUN), failed: before(rest, FAILED) }),
  },
  // PHPUnit.
  { line: /^OK \((\d+) tests?, \d+ assertions?\)$/, says: ([, count]) => ({ passed: n(count) }) },
  { line: /^Tests: (\d+), Assertions: \d+(.*)\.$/, says: ([, count, rest]) => ({ passed: n(count) - after(rest, FAILED) - after(rest, NOT_RUN), failed: after(rest, FAILED) }) },
  // Surefire, all of a module's tests: the lines for each class say how long it took as well.
  {
    line: /^(?:\[[A-Z]+\]\s+)?Tests run: (\d+), Failures: (\d+), Errors: (\d+), Skipped: (\d+)$/,
    says: ([, count, failures, errors, skipped]) => ({ passed: n(count) - n(failures) - n(errors) - n(skipped), failed: n(failures) + n(errors) }),
  },
  // .NET, for each project.
  { line: /^(?:Passed|Failed)!\s+- Failed:\s+(\d+), Passed:\s+(\d+), /, says: ([, failed, passed]) => ({ passed: n(passed), failed: n(failed) }) },
  { line: /^Test summary: total: (\d+), failed: (\d+), succeeded: (\d+)/, says: ([, , failed, passed]) => ({ passed: n(passed), failed: n(failed) }) },
  // Automake, and Meson with its numbers one below the other. A test may well print "Error: 404". Perl's prove and Zig.
  { line: /^# (X?PASS|X?FAIL|ERROR):\s+(\d+)$/, says: ([, word, count]) => (/^(?:X?PASS|XFAIL)$/.test(word as string) ? { passed: n(count) } : { failed: n(count) }) },
  { line: /^(Ok|Expected Fail|Fail|Unexpected Pass|Timeout):\s{3,}(\d+)$/, says: ([, word, count]) => (/^(?:Ok|Expected Fail|Unexpected Pass)$/.test(word as string) ? { passed: n(count) } : { failed: n(count) }) },
  { line: /^(?:Files=\d+, Tests=(\d+),.*|All (\d+) tests passed\.)$/, says: ([, proved, all]) => ({ passed: n(proved ?? all) }) },
  // CTest, Deno and gotestsum.
  { line: /^\d+% tests passed, (\d+) tests? failed out of (\d+)$/, says: ([, failed, count]) => ({ passed: n(count) - n(failed), failed: n(failed) }) },
  { line: /^(?:ok|FAILED) \| (\d+) passed(?: \([^)]*\))? \| (\d+) failed/, says: ([, passed, failed]) => ({ passed: n(passed), failed: n(failed) }) },
  { line: /^DONE (\d+) tests?(.*)$/, says: ([, count, rest]) => ({ passed: n(count) - before(rest, FAILED) - before(rest, NOT_RUN), failed: before(rest, FAILED) }) },
  // Karma, and Swift's, which say it once more for whatever the last one is a part of.
  { line: /\bExecuted (\d+) of \d+\b(.*)$/, says: ([, count, rest]) => ({ passed: n(count) - before(rest, FAILED), failed: before(rest, FAILED) }), last: true },
  { line: /^\s*Executed (\d+) tests?, with (.*?)\bfailures?\b/, says: ([, count, rest]) => ({ passed: n(count) - n(/(\d+) $/.exec(rest as string)?.[1]), failed: n(/(\d+) $/.exec(rest as string)?.[1]) }), last: true },
  // Go says it for each test only where it is asked to, and for each package otherwise.
  { line: /^\s*--- (PASS|FAIL): /, says: ([, word]) => (word === "PASS" ? { passed: 1 } : { failed: 1 }), otherwise: "test" },
  { line: /^(not )?ok \d+\b(?!.*# (?:skip|todo))/i, says: ([, not]) => (not === undefined ? { passed: 1 } : { failed: 1 }), otherwise: "test" },
  { line: /^(ok|FAIL|\?)\s+\S+\s+(\(cached\)|[\d.]+s|\[no test files\])(.*)$/, says: ([, word, , rest]) => (word === "FAIL" ? { failed: 1 } : { passed: word === "?" || /no tests to run/.test(rest as string) ? 0 : 1 }), otherwise: "package" },
];

/** What a line that counts tests has in it. Nearly none has, and the others are not looked at any further. */
const COUNTS = /\d.*\b(?:pass|fail|errors?|skip|desel|tests?|specs?|examples?|runs?|ran|executed)|\b(?:x?pass|x?fail|error|tests?|ran|ok|executed).*\d|^\s*--- |^(?:ok|✔|▶|\?)\s|^ {2}type: 'suite'/i;
const COLOURS = /\u001b\[[0-9;?]*[A-Za-z]/g;
/** What stands before every line of a package or a script whose tests run beside those of others: under Turborepo, pnpm, Yarn, Lerna, and concurrently. */
const WHOSE = /^(?:[@\w./-]+:[\w.:-]*test[\w.:-]*: |[@\w./-]+ [\w.:-]*test[\w.:-]*: |(?:➤ YN0000: )?\[[@\w./: -]+\]:? |@[\w.-]+\/[\w.-]+: )/;
/** A line longer than this is something a test printed. */
const LINE_CHARS = 400;

/** Counts the tests of a run as its output comes in, so that nothing is lost of what is too long to be kept. */
export class TestCounter {
  private readonly said = new Map<Way, { passed: number; failed: number }>();
  /** The suites that Node said it began, and the way in which the last line was read that counted something. */
  private readonly suites = new Set<string>();
  private last: Way | undefined;

  /** Reads one stream of the output. Each has lines of its own, however the two come mixed. */
  stream(): { add: (text: string) => void; end: () => void } {
    let rest = "";
    const add = (text: string): void => {
      const lines = (rest + text).split(/\r\n|\n|\r/);
      rest = (lines.pop() as string).slice(-LINE_CHARS * 4);
      for (const line of lines) this.read(line);
    };
    return { add, end: () => (this.read(rest), (rest = ""), undefined) };
  }

  private read(line: string): void {
    if (line.length > LINE_CHARS * 4) return;
    const plain = (line.includes("\u001b") ? line.replace(COLOURS, "") : line).trimEnd();
    if (plain.length > LINE_CHARS || !COUNTS.test(plain)) return;
    const suite = NODE_SUITE.exec(plain);
    if (suite === null) return void (this.take(plain) || (WHOSE.test(plain) && this.take(plain.replace(WHOSE, ""))));
    if (suite[1] !== undefined) this.suites.add(suite[1]);
    else if (this.last === NODE_FILE) this.add(NODE_FILE, { passed: -1 });
    this.last = undefined;
  }

  private add(way: Way, { passed = 0, failed = 0 }: Said): void {
    const sum = this.said.get(way);
    this.said.set(way, sum === undefined || way.last === true ? { passed, failed } : { passed: sum.passed + passed, failed: sum.failed + failed });
  }

  /** Whether a line says it in one of the ways. */
  private take(line: string): boolean {
    for (const way of WAYS) {
      const found = way.line.exec(line);
      if (found === null || (way === NODE_FILE && this.suites.delete(found[1] as string))) continue;
      this.add(way, way.says(found));
      this.last = way;
      return true;
    }
    return false;
  }

  /** Undefined where no runner said it in a way that is known. */
  get count(): TestCount | undefined {
    const files = this.said.get(NODE_FILE)?.passed ?? 0;
    const of = (which: Way["otherwise"]) => [...this.said].filter(([way]) => way !== NODE_FILE && way.otherwise === which).map(([, sum]) => sum);
    const [plain, tests, packages] = [of(undefined), of("test"), of("package")];
    if (files > 0) (this.said.has(NODE) ? plain : tests).push({ passed: this.said.has(NODE) ? -files : files, failed: 0 });
    // A runner that counts them itself has said a line for each as well.
    const all = [...plain, ...(plain.length === 0 ? tests : []), ...(tests.length === 0 ? packages : [])];
    if (all.length === 0) return undefined;
    const sum = (key: "passed" | "failed"): number => Math.max(0, all.reduce((total, one) => total + one[key], 0));
    return { passed: sum("passed"), failed: sum("failed"), ...(tests.length === 0 && packages.length > 0 ? { coarse: true } : {}) };
  }
}

/** How many tests a run ran whose output is all there. */
export function countTests(output: string): TestCount | undefined {
  const counter = new TestCounter();
  const { add, end } = counter.stream();
  add(output);
  end();
  return counter.count;
}
