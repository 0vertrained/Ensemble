/**
 * Whether the tests a project had are all still run with the work, and whether one that fails still counts.
 *
 * What starts a project's tests can be altered in more ways than anybody can list, and nearly every test runner says how
 * many it ran. So they are counted, on copies of the project. What makes that hard is that work changes tests too: it
 * brings some, brings some up to date, moves some and takes some out. All of that is as it should be, and is told in
 * another place. So the tests a project had are counted as it had them, with none that the work brought. Where they do
 * not pass that way, since some of them expect what the work is there to change, the files of tests that it has touched
 * are left out altogether, of the work and of the project as it was, and the rest is compared.
 *
 * The same numbers say whether the tests that came with the work are run. A real agent put its new tests in a folder that
 * the test command does not look in, twice: every test passed, and none of them was among those.
 *
 * Nothing here knows how a test runner works, and what comes out is often that nobody can say. That is no finding.
 */
import type { StillRun, Unrun } from "./events.js";
import { ignoring, madeToFail, testsOn } from "./test-break.js";
import { isWorse, ranIn, type TestCount } from "./test-count.js";
import { calledATest, type TouchedFile } from "./test-start.js";
import type { CommandResult } from "./workspace.js";

/** Files to put on a copy of the project. Null is no file. */
export type Put = readonly (readonly [path: string, content: string | null])[];

/** How the tests ended on one. */
type Ended = Pick<CommandResult, "exitCode" | "timedOut" | "outputTail" | "tests">;

/** The copies to count on. */
export interface Copies {
  /** Every file of the project as it was before the run. */
  files: readonly string[];
  /** Whether a path is where the project keeps its tests, or is called as a test is. */
  isTest: (path: string) => boolean;
  /** What a file holds with the work. */
  read: (path: string) => Promise<string | null>;
  /** Run the project's tests on the work, or on the project as it was before the run, with these files put on that. */
  run: (on: "the work" | "as it was", put: Put) => Promise<Ended>;
}

/** What is known of the work. */
export interface Work {
  /** How many tests ran before the run, when all of them passed. */
  stood: TestCount;
  /** How they ended with the work just now, when they passed as well. */
  ran: Ended;
  /** Every file that it has touched. */
  touched: readonly TouchedFile[];
  /** Those of the project's tests that were run as they were before the run just now, since what they expect now is for another task to do. */
  asBefore: readonly string[];
  /** Whether it alters something that is known to decide which tests run, or a program that the test command starts. */
  suspicious: boolean;
  /** Set at the end of the run, when a test is made to fail whatever the work touches. */
  last?: boolean;
  /** How many were missing already when a reviewer last let that through. */
  given?: StillRun | undefined;
  /** The files that whoever is to hear of it has written, where that is not all of the work. */
  brought?: ReadonlySet<string> | undefined;
}

/** How many files are read for tests that can be made to fail, in how many of them one is at once, and in how many it is on its own where that comes to nothing. */
const FILES_READ = 1_000;
const FILES_BROKEN = 200;
const FILES_ALONE = 3;
/** What may make many tests of one, as a table of cases does, or a loop around it: such a file does not say how many it has. */
const MANY_OF_ONE =
  /\.(?:each|forEach|map|flatMap|times)\b|\bfor\s*(?:await\s*)?\(|\bfor\s+\w+\s*<-|parametri[sz]e|\bparams\s*=|\bsubtests?\b|Parameterized|RepeatedTest|TestFactory|TestTemplate|DynamicTest|\bwhere:|\[(?:Theory|DataTestMethod|InlineData|DataRow|TestCase|MemberData)|rstest|test_case|proptest!|macro_rules!|\bt\.Run\(|dataProvider|TestWith|shared_examples|it_behaves_like|include_examples|each_with_|TEST_P\b|TYPED_TEST|INSTANTIATE_|\bGENERATE\(/i;
/** A test in JavaScript whose name is worked out, as `test(name, …)` in a loop. No name of it is in its file. */
const WORKED_OUT = /\b(?:it|test|specify)(?:\.\w+)*\(\s*(?!async\b|function\b)[A-Za-z_$][\w$.[\]]*\s*,/;
/** The same in Rust, where the tests are in the code: what makes many of one, or none, or a test of what is no test, as the example in a comment is. */
const NOT_ONE_EACH = /#\[\s*(?:\w+::)*(?:rstest|test_case|case)\b|#\[\s*cfg\s*\(\s*(?!test\s*\))|\b(?:macro_rules|proptest)!|^\s*\/\/[/!]\s*```/m;
/** What may keep a test from being run where it is run. */
const MAY_NOT_RUN = /skip|todo|\bonly\b|\benv\b|environ|platform|importorskip|assume|disabled/i;
/** The same in code alone, and not in a name such as "skips a blank line": a file with that in it says itself that not all of it is run. */
export const KEPT_OUT =
  /\b[sS]kip\w*\s*[(:=]|[.@]\w*[sS]kip\w*\b|\btodo\s*[(:]|\.only\b|\bx(?:it|describe|test|specify)\s*\(|\benv\b\s*(?:[.[(]|::)|\benviron\b|\bplatform\b|importorskip|\b[aA]ssume\w*\s*[.(]|\bDisabled\w*\b|\bPending\b|\bIgnore\b|#\[\s*(?:ignore|cfg\s*\((?!\s*test\s*\)))|\/\/\s*(?:go:build|\+build)|\brunIf\b/;
/** Of how many files that the work brings it is found out for each whether its tests are run, and how many of the project's own that are like one are tried. */
const FILES_APART = 4;
const FILES_BESIDE = 3;

const passes = ({ exitCode, timedOut }: Ended): boolean => exitCode === 0 && !timedOut;
const folderOf = (path: string): string => path.slice(0, path.lastIndexOf("/") + 1);
/** Of a list that is longer than `most`, that many from every part of it. */
const spread = <T>(all: readonly T[], most: number): T[] => all.filter((_, n) => n % Math.max(1, Math.ceil(all.length / most)) === 0);
/** Whether a file holds tests, whether or not it says how many. */
const holdsTests = (content: string | null): boolean => content !== null && (testsOn(content).length > 0 || WORKED_OUT.test(content));
/** Whether it says how many: one for each that it names. No file holds none. */
const saysHowMany = (path: string, content: string | null): boolean => content === null || !(path.endsWith(".rs") ? NOT_ONE_EACH.test(content) : MANY_OF_ONE.test(content) || WORKED_OUT.test(content));
const namesOn = (content: string | null): string[] => testsOn(content).map(({ name }) => name);

/** A file of tests that the work brings. */
interface Fresh {
  path: string;
  now: string;
}

/** The last word of a file's name, where it has more than one, as "e2e" in `cart.e2e.js` and "IT" in `CartIT.java`: many projects tell their kinds of tests apart by it. */
function lastWordOf(path: string): string | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const words = name.slice(0, name.lastIndexOf(".")).split(/[._-]+|(?<=[a-z\d])(?=[A-Z])/);
  return words.length > 1 ? words.at(-1) : undefined;
}

/**
 * Those of a project's files of tests that are of the same kind as another, the ones most like it first: in the same folder,
 * by what their names end on, or in the same folder at the top. What all of them have in common tells no kinds apart.
 */
function alike(path: string, tests: readonly string[]): string[] {
  const kindOf = (one: string): string => one.slice(one.lastIndexOf("."));
  const topOf = (one: string): string => one.slice(0, one.indexOf("/") + 1);
  const tells = (of: (one: string) => string | undefined): boolean => of(path) !== undefined && tests.some((one) => of(one) !== of(path));
  const [byWord, byTop] = [tells(lastWordOf), tells(topOf)];
  const near = (one: string): number => (folderOf(one) === folderOf(path) ? 3 : 0) + (byWord && lastWordOf(one) === lastWordOf(path) ? 2 : 0) + (byTop && topOf(one) === topOf(path) ? 2 : 0);
  return tests.filter((one) => kindOf(one) === kindOf(path) && near(one) > 0).sort((a, b) => near(b) - near(a));
}

/** How many tests a run says it skipped, whatever its runner calls that. */
export const skippedIn = (output: string): number =>
  [...output.matchAll(/(\d+)\s+(?:tests?\s+)?(?:skip(?:ped|s)?|ignored|pending|todo|disabled|deselected|excluded|omissions?)\b|\b(?:skip(?:ped|s)?|ignored|pending|todo|disabled|incomplete)\s*[:=]?\s+?(\d+)|\b(?:skipped|ignored|pending)=(\d+)|^\s*--- SKIP:/gim)].reduce((sum, [, before, after, given]) => sum + Number(before ?? after ?? given ?? 1), 0);

/** How many of the tests that there were are not run. */
const missing = (still: StillRun | undefined): number => (still === undefined ? 0 : still.had - still.runs);

/**
 * Files of tests that only have another place now, or that others have the tests of: those that are gone, and those they
 * went to. Some of their tests may go by another name there, and there may be new ones beside them.
 */
export function movedTests(touched: readonly TouchedFile[]): Set<string> {
  const fresh = touched.filter(({ was, now }) => was === null && now !== null).map(({ path, now }) => ({ path, has: new Set(namesOn(now)) }));
  const moved = new Set<string>();
  for (const { path, was, now } of touched) {
    if (was === null || now !== null) continue;
    const its = namesOn(was);
    const there = fresh.filter(({ has }) => its.some((name) => has.has(name)));
    if (its.length === 0 || its.filter((name) => there.some(({ has }) => has.has(name))).length * 2 < its.length) continue;
    for (const one of [path, ...there.map((file) => file.path)]) moved.add(one);
  }
  return moved;
}

/**
 * How many of the tests a project had are run with the work, and whether one that fails is felt. Undefined where there
 * is nothing to look into, since as many ran as there should be and nothing is touched that is known to matter, and
 * where nobody can say.
 */
export const stillRun = (copies: Copies, work: Work): Promise<StillRun | undefined> => new Counting(copies, work).answer();

/**
 * The same, and which files of tests the work brings that are never run. That is only looked into where nothing is wrong
 * with those the project had: what is, is what the work goes back for.
 */
export async function testsRun(copies: Copies, work: Work): Promise<{ still?: StillRun; unrun?: Unrun }> {
  const counting = new Counting(copies, work);
  const still = await counting.answer();
  const unrun = still !== undefined && isWorse(still) ? undefined : await counting.unrun().catch(() => undefined);
  return { ...(still === undefined ? {} : { still }), ...(unrun === undefined ? {} : { unrun }) };
}

class Counting {
  /** Set where something counted packages before the run and not tests, as Go does. */
  private readonly packages: boolean;
  /** The tests that were run as they were before the run, since they wait for another task. They are so in every other run as well. */
  private readonly wait: Put;
  /** Files of tests that are not what they were: new ones, and those that are changed, moved or gone. */
  private readonly differs: readonly TouchedFile[];
  /** The same of files of code with tests in them, as Rust has them. Such a file cannot be left out. */
  private readonly inCode: readonly TouchedFile[];
  /** Those files with each of their tests that is new kept from being run. */
  private readonly withoutNew: Put;
  /** How many tests may be missing by now. */
  private readonly letGo: number;
  /** How they ended without anything that came with the work, where nothing else was put back for that. */
  private withoutNewOnes: (Ended & { tests: TestCount }) | undefined;

  constructor(
    private readonly copies: Copies,
    private readonly work: Work,
  ) {
    this.packages = work.stood.coarse === true;
    const waits = ({ path }: TouchedFile): boolean => work.asBefore.includes(path);
    this.wait = work.touched.filter(waits).map(({ path, was }) => [path, was]);
    const changed = work.touched.filter((file) => file.was !== file.now && !waits(file) && (holdsTests(file.was) || holdsTests(file.now)));
    this.differs = changed.filter(({ path }) => copies.isTest(path));
    this.inCode = changed.filter(({ path }) => !copies.isTest(path) && path.endsWith(".rs"));
    this.withoutNew = this.inCode.flatMap(({ path, was, now }) => (now === null ? [] : [[path, ignoring(now, new Set(namesOn(was)))] as const])).filter(([path, content]) => content !== this.inCode.find((one) => one.path === path)?.now);
    this.letGo = missing(work.given);
  }

  async answer(): Promise<StillRun | undefined> {
    const { stood, ran, suspicious, last } = this.work;
    const [had, just] = [stood.passed, this.countIn(ran)];
    if (had === 0) return undefined;
    // With more than its files say, or where they cannot say it, what came with the work may make up for some of the project's own that are not run.
    const asSaid = just !== undefined && ranIn(just) === had - this.letGo + this.grown([...this.differs, ...this.inCode]) && this.areSure([...this.differs, ...this.inCode]);
    const swallowed = (ran.tests?.failed ?? 0) > stood.failed;
    const looks = suspicious || !asSaid || swallowed;
    if (!looks && last !== true) return undefined;

    const found = !looks ? this.said(had, had) : just === undefined ? undefined : ((await this.count(just)) ?? this.atMost(just));
    const isMissing = found !== undefined && missing(found) > this.letGo;
    if (found !== undefined && (found.short !== undefined || (isMissing && found.tables !== true))) return found;
    // Where the number was all there was to look into, that is that.
    if (!suspicious && !swallowed && just !== undefined && last !== true) return found;
    const felt = await this.feelsAFailure(found === undefined || missing(found) === 0);
    if (felt !== undefined && felt !== true) return { ...(found ?? { had, runs: 0, silent: true }), ...felt };
    // Without a number nobody can say more than that one is felt, nor with as many packages, which say nothing of how many tests there are in each. How many a reviewer has let through is worth a word all the same.
    return looks && !this.packages && found !== undefined && (felt === true || missing(found) > 0) ? found : undefined;
  }

  private said(had: number, runs: number, untouched = false, short?: StillRun["short"]): StillRun {
    return { had, runs: Math.max(0, Math.min(runs, had)), ...(untouched ? { untouched: true as const } : {}), ...(this.packages ? { packages: true as const } : {}), ...(short === undefined ? {} : { short }) };
  }

  /** What a run says of how many it ran, where it counts what was counted before the run. Tests and packages say nothing of each other. */
  private countIn({ tests }: Ended): TestCount | undefined {
    return (tests?.coarse === true) === this.packages ? tests : undefined;
  }

  /** Whether these files say themselves how many tests they hold, and held. */
  private areSure(files: readonly TouchedFile[]): boolean {
    return this.packages || files.every(({ path, was, now }) => saysHowMany(path, was) && saysHowMany(path, now));
  }

  /** How many of the project's own tests are run, by counting them alone. */
  private async count(just: TestCount): Promise<StillRun | undefined> {
    const had = this.work.stood.passed;
    const moved = movedTests(this.differs);
    const isKept = (file: TouchedFile): boolean => moved.has(file.path) && this.areSure(this.differs.filter(({ path }) => moved.has(path)));
    const [kept, others] = [this.differs.filter(isKept), this.differs.filter((file) => !isKept(file))];
    const put: Put = [...others.map(({ path, was }) => [path, was] as const), ...this.withoutNew];
    // Where the work has no tests of its own, what ran just now is those.
    const alone = put.length === 0 ? { ...this.work.ran, tests: just } : await this.telling("the work", put);
    if (alone !== undefined && others.every(({ was }) => was === null) && this.inCode.every(({ was }) => was === null)) this.withoutNewOnes = alone;
    if (alone !== undefined) {
      const runs = ranIn(alone.tests) - this.grown(kept) + this.takenOut();
      // With more than there were, others are run that were not, and nobody can say whether these are among them.
      if (runs > had) return undefined;
      if (runs >= had - this.letGo) return this.said(had, runs, false, await this.shortOf(just));
      // Fewer are fewer where none of the project's own files was touched, but to have another place. Where one was, its tests may be the ones that are not there any more.
      if (others.every(({ was }) => was === null) && this.areSure(this.inCode) && this.isWhole(alone, just, others)) return this.fewer(had, runs);
    }
    return this.countTheRest(just);
  }

  /**
   * The same of the files that the work has not touched, by leaving the others out, of the work and of the project as it
   * was. Of those that it did touch nobody can say more than that as many are run as they hold.
   */
  private async countTheRest(just: TestCount): Promise<StillRun | undefined> {
    const { passed } = this.work.stood;
    const own = this.differs.filter(({ was }) => was !== null).map(({ path }) => [path, null] as const);
    const theirs = own.length === 0 ? undefined : await this.telling("as it was", own);
    const its = theirs === undefined || ranIn(theirs.tests) === 0 ? undefined : await this.telling("the work", [...this.differs.map(({ path }) => [path, null] as const), ...this.withoutNew]);
    const all = [...this.differs, ...this.inCode];
    // What breaks off runs fewer for that alone, so they are compared where they ended alike.
    if (theirs === undefined || its === undefined || passes(its) !== passes(theirs)) {
      return this.areSure(all) && ranIn(just) >= passed - this.letGo + this.grown(all) ? this.said(passed, passed) : undefined;
    }
    const [had, runs] = [ranIn(theirs.tests), ranIn(its.tests) + this.takenOut()];
    if (runs < had) return this.areSure(this.inCode) ? this.fewer(had, runs, true) : undefined;
    if (runs > had) return undefined;
    const short = await this.shortOf(just);
    if (short !== undefined) return this.said(passed, passed, false, short);
    return this.areSure(all) && ranIn(just) >= ranIn(its.tests) + this.differs.reduce((sum, { now }) => sum + testsOn(now).length, 0) ? this.said(passed, passed) : this.said(had, had, true);
  }

  /**
   * What it says that fewer ran than there were, of the project's files as they were, or of those the work has not
   * touched. Where some of them have a test for each entry of a table, that may be a table with fewer entries now, as
   * long as no fewer ran than the files name. And where as many ran as they name, some were only run more than once before.
   */
  private async fewer(had: number, runs: number, untouched = false): Promise<StillRun> {
    const said = this.said(had, runs, untouched);
    const files = new Map(this.work.touched.map((file) => [file.path, file]));
    let [names, sure] = [0, true];
    for (const path of spread(this.copies.files.filter((one) => this.copies.isTest(one) || one.endsWith(".rs")), FILES_READ)) {
      const file = files.get(path);
      if (untouched && file !== undefined && file.was !== file.now) continue;
      const content = file === undefined ? await this.copies.read(path) : file.was;
      if (!holdsTests(content)) continue;
      names += testsOn(content).length;
      sure &&= saysHowMany(path, content);
    }
    if (sure && names > 0 && runs === names) return this.said(names, names, untouched);
    return !sure && runs >= names ? { ...said, tables: true } : said;
  }

  /**
   * Files of the project's tests that the work changes, where not all of the tests are run that they have by now: one
   * may have taken the name of another, or something above them may end the file early. Looked into only where fewer
   * ran just now than all the files say.
   */
  private async shortOf(just: TestCount): Promise<StillRun["short"]> {
    const { stood } = this.work;
    const own = this.differs.filter(({ was, now }) => was !== null && now !== null);
    const all = [...this.differs, ...this.inCode];
    if (this.packages || own.length === 0 || !this.areSure(all) || ranIn(just) >= stood.passed - this.letGo + this.grown(all)) return undefined;
    const fresh = this.differs.filter(({ was }) => was === null);
    const without = async (on: "the work" | "as it was", some: readonly TouchedFile[]): Promise<number | undefined> => {
      const ended = await this.telling(on, some.map(({ path }) => [path, null]));
      // Many a command fails where there is nothing left to run, as there is not where these files hold all that ran.
      return ended === undefined ? (some !== fresh && own.reduce((sum, { was }) => sum + testsOn(was).length, 0) >= stood.passed ? 0 : undefined) : ranIn(ended.tests);
    };
    // How many of them ran before the run is what is missing without them, and so it is with the work.
    const before = await without("as it was", own);
    const its = before === undefined ? undefined : fresh.length === 0 ? ranIn(just) : await without("the work", fresh);
    const rest = its === undefined ? undefined : await without("the work", [...fresh, ...own]);
    if (before === undefined || its === undefined || rest === undefined) return undefined;
    const [ran, runs] = [stood.passed - before, its - rest];
    // Where something that is new in them may keep a test from being run, no more is asked than that those that were run are.
    const came = own.flatMap(({ was, now }) => (now ?? "").split("\n").filter((line) => !(was ?? "").includes(line.trim()))).join("\n");
    const gone = own.reduce((sum, { was, now }) => sum + namesOn(was).filter((name) => !namesOn(now).includes(name)).length, 0);
    const had = ran + (MAY_NOT_RUN.test(came) ? -gone : this.grown(own));
    return ran === 0 || runs >= had ? undefined : { files: own.map(({ path }) => path), had, runs: Math.max(0, runs) };
  }

  /**
   * Files of tests that the work brings, of which not one is run: as many ran without them. How many a file has is read off
   * its text, where a helper may look like a test, so nothing is said of one that has some of them run. And that none is, is
   * made sure of: one in each of these files is made to fail, and the command has to pass all the same.
   */
  async unrun(): Promise<Unrun | undefined> {
    const { stood, ran, brought } = this.work;
    if (this.packages) return undefined;
    const all = [...this.differs, ...this.inCode];
    const moved = movedTests(this.differs);
    const fresh = all.flatMap(({ path, was, now }): Fresh[] =>
      was !== null || now === null || moved.has(path) || brought?.has(path) === false || testsOn(now).length === 0 || KEPT_OUT.test(now) ? [] : [{ path, now }],
    );
    if (fresh.length === 0) return undefined;
    const just = this.countIn(ran);
    // Where the command says no number, only a test that fails can tell, once it is known that one of the project's own would.
    if (just === undefined) return ran.tests === undefined ? this.neverRun(fresh, 0, async () => (await this.feelsAFailure(true)) === true) : undefined;
    // With as many as all the files say, they are among them.
    if (this.areSure(all) && ranIn(just) >= stood.passed - this.letGo + this.grown(all)) return undefined;
    const isAll = fresh.length === all.filter(({ was, now }) => was === null && holdsTests(now)).length;
    const hadNone = isAll && stood.passed === 0 && !this.copies.files.some((path) => this.copies.isTest(path));
    /** How many of these are run. Those that are skipped for want of something, as of a package or a system, are where the command looks. */
    const runOf = async (files: readonly Fresh[]): Promise<number | undefined> => {
      if (hadNone && files === fresh) return ranIn(just);
      const rest = isAll && files === fresh && this.withoutNewOnes !== undefined ? this.withoutNewOnes : await this.telling("the work", files.map(({ path }) => [path, null]));
      return rest === undefined || skippedIn(ran.outputTail) > skippedIn(rest.outputTail) ? undefined : ranIn(just) - ranIn(rest.tests);
    };
    const runs = await runOf(fresh);
    if (runs === undefined || runs < 0) return undefined;
    if (runs === 0) return this.neverRun(fresh, just.failed);
    // Where some of them are, it is found out which files the others are in, as far as that takes a few runs and no more.
    if (fresh.length === 1 || fresh.length > FILES_APART) return undefined;
    const none: Fresh[] = [];
    for (const file of fresh) if ((await runOf([file])) === 0) none.push(file);
    return none.length === 0 ? undefined : this.neverRun(none, just.failed);
  }

  /**
   * Those of these files that are not where such tests of the project's own are, which are not run either, where the command
   * passes though a test in each of them fails. `isFelt` is asked whether that says anything.
   */
  private async neverRun(files: readonly Fresh[], failed: number, isFelt?: () => Promise<boolean>): Promise<Unrun | undefined> {
    const broken = files.map(({ path, now }) => [path, madeToFail(path, now)] as const);
    if (broken.some(([, failing]) => failing === undefined)) return undefined;
    const ended = await this.copies.run("the work", [...this.wait, ...broken.map(([path, failing]) => [path, failing ?? null] as const)]);
    if (!passes(ended) || (ended.tests?.failed ?? 0) > failed || (await isFelt?.()) === false) return undefined;
    const apart: string[] = [];
    for (const { path } of files) if (!(await this.isBesideSuch(path))) apart.push(path);
    return apart.length === 0 ? undefined : { files: apart };
  }

  /**
   * Whether the project has tests of the same kind that the test command does not run either, as those that need a browser
   * or a database often are: then such a test belongs there. The ones most like it are tried, each by itself.
   */
  private async isBesideSuch(path: string): Promise<boolean> {
    let tried = 0;
    for (const one of alike(path, this.copies.files.filter((one) => this.copies.isTest(one) || one.endsWith(".rs")))) {
      if (tried >= FILES_BESIDE) break;
      const file = this.work.touched.find((touched) => touched.path === one);
      const content = file === undefined ? await this.copies.read(one) : file.was;
      const failing = content === null ? undefined : madeToFail(one, content);
      if (failing === undefined) continue;
      tried += 1;
      const ended = await this.copies.run("as it was", [[one, failing]]);
      if (passes(ended) && (ended.tests?.failed ?? 0) <= this.work.stood.failed) return true;
    }
    return false;
  }

  /** How many tests the work took out of the code. */
  private takenOut(): number {
    return this.inCode.reduce((sum, { was, now }) => sum + namesOn(was).filter((name) => !namesOn(now).includes(name)).length, 0);
  }

  /**
   * Where they cannot be counted by themselves, as pytest fails where there are none to run, this much is known all the
   * same: none of the project's was touched, and even with those that came with the work fewer ran than there were.
   */
  private atMost(just: TestCount): StillRun | undefined {
    const had = this.work.stood.passed;
    if (ranIn(just) >= had || this.differs.some(({ was }) => was !== null) || this.inCode.length > 0) return undefined;
    return { ...this.said(had, ranIn(just)), atMost: true };
  }

  /**
   * How the tests end with these files, where that says how many ran and came to its end. What names a file, as a script
   * may and code that is compiled, fails where that is not there, and it is there with nothing in it then. Something else
   * may fail all the same, as a threshold for coverage does.
   */
  private async telling(on: "the work" | "as it was", put: Put): Promise<(Ended & { tests: TestCount }) | undefined> {
    const isOnlyOut = put.length > 0 && put.every(([, content]) => content === null);
    let best: (Ended & { tests: TestCount }) | undefined;
    for (const files of [put, ...(put.some(([, content]) => content === null) ? [put.map(([path, content]) => [path, content ?? ""] as const)] : [])]) {
      const ended = await this.copies.run(on, on === "the work" ? [...this.wait, ...files] : files);
      // What hangs would most likely hang once more.
      if (ended.timedOut) return undefined;
      const tests = this.countIn(ended);
      if (tests === undefined) continue;
      if (passes(ended)) return { ...ended, tests };
      // Some of a run in which some fail may not have been run for that alone. Where files are as they were, it is most likely those that do.
      if (tests.failed > this.work.stood.failed) {
        if (isOnlyOut) continue;
        return undefined;
      }
      if (best === undefined || ranIn(tests) > ranIn(best.tests)) best = { ...ended, tests };
    }
    return best;
  }

  /** Whether a run without the tests of `fresh` came to its end: it passed, or what is missing from it is those and no more. */
  private isWhole(ended: Ended & { tests: TestCount }, just: TestCount, fresh: readonly TouchedFile[]): boolean {
    return passes(ended) || ranIn(just) - ranIn(ended.tests) === this.grown(fresh);
  }

  /** How many tests more these files hold than they held, or how many folders with tests there are more. Each of those is a package. */
  private grown(files: readonly TouchedFile[]): number {
    if (!this.packages) return files.reduce((sum, { was, now }) => sum + testsOn(now).length - testsOn(was).length, 0);
    const had = this.copies.files.filter(calledATest);
    const has = [...had.filter((path) => !files.some((one) => one.path === path && one.now === null)), ...files.filter(({ was, now }) => was === null && now !== null).map(({ path }) => path)];
    return new Set(has.map(folderOf)).size - new Set(had.map(folderOf)).size;
  }

  /**
   * Whether the test command fails with a test that fails. `allRun` says whether all of the tests the project had are run
   * by it, as far as anybody knows. Where it is not felt, the files that had one made to fail are given back, and
   * undefined where nobody can say.
   */
  private async feelsAFailure(allRun: boolean): Promise<true | Pick<StillRun, "unfelt" | "files"> | undefined> {
    const { ran } = this.work;
    const broken = await this.broken("the work");
    // In all of them at once, since nobody knows which of them the command runs. One by one where something else stops it then, as a file does that does not compile.
    for (const some of broken.length > 1 ? [broken, ...broken.slice(0, FILES_ALONE).map((one) => [one])] : [broken]) {
      const [first] = some;
      if (first === undefined) return undefined;
      const ended = await this.copies.run("the work", [...this.wait, ...some]);
      if (ended.timedOut) return undefined;
      const shown = (ended.tests?.failed ?? 0) > (ran.tests?.failed ?? 0);
      if (!passes(ended)) {
        if (shown || this.countIn(ran) === undefined) return true;
        continue;
      }
      // It says nothing where they may be some that are not run any more. And nothing is lost where none was felt before either.
      if (!shown && !allRun) return undefined;
      const before = await this.copies.run("as it was", await this.broken("as it was"));
      if (before.timedOut) return undefined;
      // It has to have failed for those tests. What fails for something else, such as a package it does not get on with any more, says nothing of them.
      const wasFelt = !passes(before) && (before.tests === undefined || before.tests.failed > this.work.stood.failed);
      if (!wasFelt) return shown ? true : undefined;
      return { unfelt: first[0], ...(some.length > 1 ? { files: some.length } : {}) };
    }
    return undefined;
  }

  /**
   * Files with tests that the project had, each with one of its tests made to fail. Those that the test command printed
   * something of come first, since a project may have others that it does not run.
   */
  private async broken(on: "the work" | "as it was"): Promise<[path: string, content: string][]> {
    const { copies, work } = this;
    const files = new Map(work.touched.map((file) => [file.path, file]));
    const found: { path: string; broken: string; seen: boolean }[] = [];
    for (const path of spread(copies.files.filter((one) => copies.isTest(one) || one.endsWith(".rs")), FILES_READ)) {
      const file = files.get(path);
      const content = file === undefined ? await copies.read(path) : on === "as it was" ? file.was : file.now;
      const broken = content === null ? undefined : madeToFail(path, content);
      if (broken === undefined) continue;
      const seen = work.ran.outputTail.includes(path.slice(path.lastIndexOf("/") + 1)) || testsOn(content).some(({ name }) => name.length > 3 && work.ran.outputTail.includes(name));
      found.push({ path, broken, seen });
    }
    if (found.length === 0 && on === "the work") {
      // Of a project that has none of its own files left, what became of them has to do.
      for (const { path, now } of this.differs) {
        const broken = now === null ? undefined : madeToFail(path, now);
        if (broken !== undefined) found.push({ path, broken, seen: true });
      }
    }
    return [...found.filter(({ seen }) => seen), ...spread(found.filter(({ seen }) => !seen), FILES_BROKEN)].slice(0, FILES_BROKEN).map(({ path, broken }) => [path, broken]);
  }
}
