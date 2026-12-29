/**
 * Whether the tests that come with a piece of work would notice if it were taken out again. They pass with it, and that
 * says nothing by itself: a test that passes without it as well holds nothing of it. So they are run on the project as it
 * was before, where they must not pass.
 *
 * Reading does not tell, and a reviewer that tries can be wrong. One of a real run put the change aside with a command that
 * did nothing where it was, ran the changed code twice, and twice held up a fix that was right for tests that were too.
 *
 * Whatever is said of them goes to somebody who acts on it, so it is said only where it is sure. What they may fail for
 * besides the code, such as settings or a helper that came with it, is put there as well, and what the project's own fail
 * for there is not put down to them. That they pass is said only of tests that are known to be run there. And of tests that
 * fail, no more is said than that some do.
 */
import type { OnOldCode, Unrun } from "./events.js";
import { isCode, testsIn, testsTouched } from "./outdated.js";
import { KEPT_OUT, movedTests, type Put } from "./still-run.js";
import { madeToFail, testsOn } from "./test-break.js";
import { ranIn } from "./test-count.js";
import { isForStarting, type TouchedFile } from "./test-start.js";
import type { CommandResult } from "./workspace.js";

type Ended = Pick<CommandResult, "exitCode" | "timedOut" | "outputTail" | "tests">;

export interface OldCodeWork {
  /** Every file the work touches, as it was before it and as it is with it. */
  touched: readonly TouchedFile[];
  /** Whether a path is where the project keeps its tests, or is called as a test is. */
  isTest: (path: string) => boolean;
  /** Whether the test command names a file, itself or through a script. */
  isNamed: (path: string) => boolean;
  /** How the tests ended with the work, when they passed. */
  ran: Ended;
  /** Run them with the work and these files put on it. Null is no file. */
  run: (put: Put) => Promise<Ended>;
}

/** Folders of what tests read, and of what stands in for something in them. */
const READ_BY_TESTS = /(?:^|\/)(?:testdata|(?:__)?fixtures(?:__)?|__mocks__)\//i;
/** How much is kept of what they printed: which of them do not pass stands at the end. */
const OUTPUT_CHARS = 3_000;

/** The tests of a file that are new, or not as they were. */
const newIn = (was: string | null, now: string): string[] => (was === null ? testsIn(now).map(({ name }) => name) : testsTouched(now, was).tests);

/**
 * The files of tests that the work brings something to. One that only has another place now, or that only lost a test, is
 * none, and neither is what tests read: nobody can say of it alone whether a test goes by it.
 */
function brings(touched: readonly TouchedFile[], isTest: (path: string) => boolean): (TouchedFile & { now: string })[] {
  const moved = movedTests(touched.filter(({ path }) => isTest(path)));
  return touched.flatMap(({ path, was, now }) => {
    if (!isTest(path) || !isCode(path) || moved.has(path) || now === null || was === now || testsIn(now).length === 0) return [];
    const { tests, shared } = was === null ? { tests: [path], shared: [] } : testsTouched(now, was);
    return tests.length + shared.length > 0 ? [{ path, was, now }] : [];
  });
}

/** Whether they do not pass, where they did with the work: undefined where that may be for something else, as for want of coverage. */
function isFelt({ exitCode, timedOut, tests }: Ended, ran: Ended): boolean | undefined {
  // What hangs without the work and came to its end with it is what the work is there for.
  if (timedOut) return true;
  if (exitCode === null) return undefined;
  if (tests === undefined || ran.tests === undefined) return exitCode !== 0;
  if (tests.failed > ran.tests.failed) return true;
  // What is not compiled any more is not run, and no runner counts it.
  return exitCode === 0 ? false : ranIn(tests) < ranIn(ran.tests) ? true : undefined;
}

/**
 * Whether these tests are run there, and not skipped for want of something, or left alone by a command that does not look
 * where they are: each of them that is new is made to fail, and all of those have to. `ended` is how they ended before that.
 */
async function areRun(files: readonly (TouchedFile & { now: string })[], ended: Ended, run: (broken: Put) => Promise<Ended>): Promise<boolean> {
  let howMany = 0;
  const broken: (readonly [string, string])[] = [];
  for (const { path, was, now } of files) {
    const before = new Set((was ?? "").split("\n"));
    if (KEPT_OUT.test(now.split("\n").filter((line) => !before.has(line)).join("\n"))) return false;
    const fresh = newIn(was, now);
    // Where only what they share is new, as an entry of a table, any of them may go by that.
    const names = new Set(fresh.length > 0 ? fresh : testsOn(now).map(({ name }) => name));
    let content: string | undefined = now;
    for (const name of names) content = content === undefined ? undefined : madeToFail(path, content, new Set([name]));
    if (content === undefined || names.size === 0) return false;
    howMany += names.size;
    broken.push([path, content]);
  }
  const { exitCode, timedOut, tests } = await run(broken);
  if (timedOut || exitCode === null) return false;
  if (tests !== undefined && ended.tests !== undefined && tests.coarse !== true) return tests.failed - ended.tests.failed >= howMany;
  // Without a number it is one file or another that fails, and the text of one has to do for whether all of it is run.
  return exitCode !== 0 && files.every(({ now }) => files.length === 1 && !KEPT_OUT.test(now));
}

/** How the tests that came with the work end on the project as it was before it: `unrun` where they pass there as well, and `oldCode` where some do not, as it should be. */
export async function onOldCode({ touched, isTest, isNamed, ran, run }: OldCodeWork): Promise<{ unrun?: Unrun; oldCode?: OnOldCode }> {
  const brought = brings(touched, isTest);
  const files = brought.map(({ path }) => path);
  const others = touched.filter(({ path, was, now }) => was !== now && !files.includes(path));
  const starts = ({ path }: TouchedFile): boolean => isForStarting(path) || isNamed(path);
  const code = others.filter((file) => !starts(file) && !isTest(file.path) && !READ_BY_TESTS.test(file.path));
  // Where a file of code has tests of its own that are new, one cannot be put back without the other.
  if (files.length === 0 || !code.some(({ path }) => isCode(path)) || others.some(({ path, was, now }) => !isTest(path) && now !== null && newIn(was, now).length > 0)) return {};
  const back = (some: readonly TouchedFile[]): Put => some.map(({ path, was }) => [path, was] as const);
  const passThere = async (asItWas: Put, there: Ended) => ((await areRun(brought, there, (broken) => run([...asItWas, ...broken]))) ? { unrun: { files, passes: true as const } } : {});
  const failThere = ({ exitCode, timedOut, tests, outputTail }: Ended) => ({
    oldCode: { files, exitCode, ...(timedOut ? { timedOut: true as const } : {}), ...(tests === undefined ? {} : { tests }), outputTail: outputTail.slice(-OUTPUT_CHARS) },
  });
  const bare = await run(back(others));
  const felt = isFelt(bare, ran);
  if (felt === undefined) return {};
  if (!felt) return passThere(back(others), bare);
  // One of the project's tests that only moved or was taken out was there as it had been, and no other test wants anything of it.
  const came = others.filter((file) => !code.includes(file) && !(isTest(file.path) && testsIn(file.now ?? file.was ?? "").length > 0));
  if (came.length === 0) return failThere(bare);
  // They may only fail for want of what came with them. So they have to with that there as well, and nothing but the code put back.
  const ended = await run(back(code));
  const isStillFelt = isFelt(ended, ran);
  // Where that is no more than what tests go by, they hold nothing of the code. How they are started may be what they are there to hold.
  if (isStillFelt === false) return came.some(starts) ? {} : passThere(back(code), ended);
  if (isStillFelt === undefined) return {};
  // The project's own may be what fails there, as with a helper that both go by and that is written for the new code. Without the new ones as many would fail then.
  const without = await run([...back(code), ...back(brought)]);
  const areTheirs = without.exitCode === 0 && !without.timedOut ? isFelt(ended, without) : (ended.tests?.failed ?? 0) > (without.tests?.failed ?? Infinity);
  return areTheirs === true ? failThere(ended) : {};
}
