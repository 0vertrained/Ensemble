/**
 * What a review holds a change up for, and what its reviewer is asked before it is taken: the rule by itself. How a
 * run goes by it is in held-up.test.ts.
 */
import { describe, expect, it } from "vitest";
import { Review, holding, itsTests, questionsFor, toAuthor, type ReviewRule } from "../src/index.js";
import { CART_TEST, DISCOUNT_TESTS } from "./shop.js";

const isTest = (path: string): boolean => path.startsWith("test/");
const review = (verdict: "approve" | "request_changes", ...findings: object[]): Review => Review.parse({ verdict, findings });
const no = (...findings: object[]): Review => review("request_changes", ...findings);
const yes = (...findings: object[]): Review => review("approve", ...findings);
const held = (one: Review, rule: ReviewRule): string[] => holding(one, rule, isTest).map((finding) => finding.comment);
const asks = (one: Review, rule: ReviewRule): string[] => questionsFor(one, rule, isTest);

const code = { severity: "major", file: "src/a.js", comment: "code", about: "code", shows: "f('') gives undefined and should give ''" };
const doubt = { severity: "major", file: "src/a.js", comment: "doubt", about: "code" };
const cover = { severity: "major", file: "test/a.test.js", comment: "cover", about: "tests", shows: "an empty name could be let through with every test still passing" };
const old = { severity: "blocker", file: "test/old.test.js", comment: "old", about: "old_tests", shows: "f could give anything with every test still passing" };
const small = { severity: "minor", comment: "small" };
const tests = { brought: ["test/a.test.js"], altered: [], code: true };
const none = { brought: [], altered: [], code: true };

describe("what a review holds a change up for", () => {
  it("is what it shows, and what its reviewer calls it makes no difference to that", () => {
    const rule: ReviewRule = { shown: true, tests };
    expect(held(no(code, doubt, cover, old, small), rule)).toEqual(["code", "cover", "old"]);
    expect(held(no(doubt, small), rule)).toEqual([]);
    // One that approves what it shows to be wrong has shown it all the same.
    expect(held(review("approve", code, doubt), rule)).toEqual(["code"]);
    expect(held(review("approve", small), rule)).toEqual([]);
  });

  it("is, when no round is left, what the code does and what became of a test that was there, and not what else its tests might hold", () => {
    const rule: ReviewRule = { shown: true, last: true, tests };
    expect(held(no(code, cover, old), rule)).toEqual(["code", "old"]);
    expect(held(no(cover), rule)).toEqual([]);
    // A change without a test is not let through at the end either, and that there is none needs nobody to show it.
    const { shows: _, ...bare } = cover;
    expect(held(no(bare), { shown: true, last: true, tests: none })).toEqual(["cover"]);
    expect(held(no(bare), { shown: true, tests })).toEqual([]);
    // Where no code changed there may be nothing for a test to hold, so what one is missing for has to be shown.
    expect(held(no(bare), { shown: true, tests: { ...none, code: false } })).toEqual([]);
    expect(held(no(cover), { shown: true, tests: { ...none, code: false } })).toEqual(["cover"]);
  });

  it("is nothing about tests where its author may not write any, and could put none of it right", () => {
    expect(held(no(cover, code), { shown: true })).toEqual(["code"]);
    expect(asks(no({ ...cover, shows: undefined }), { shown: true })).toEqual([]);
    expect(asks(review("approve", cover), { shown: true })).toEqual([]);
    expect(asks(review("approve", cover, code), { shown: true })).toEqual([expect.stringContaining("You approve this change with a finding above minor")]);
  });

  it("is all that a reviewer finds in a change that breaks tests, and all above minor in a run that began before", () => {
    expect(held(no(doubt, small), { shown: true, broken: true, tests })).toEqual(["doubt", "small"]);
    expect(held(review("approve", doubt, small), { shown: true, broken: true, tests })).toEqual(["doubt"]);
    expect(held(review("approve", small), { shown: true, broken: true, tests })).toEqual([]);
    expect(held(no(doubt, cover, small), { shown: false, last: true, tests })).toEqual(["doubt", "cover"]);
    expect(held(review("approve", code), { shown: false })).toEqual([]);
  });

  it("goes by the files a finding names where it does not say what it is about", () => {
    const about = (file: string | undefined, altered: string[]) => held(no({ severity: "major", ...(file === undefined ? {} : { file }), comment: "c", shows: "s" }), { shown: true, last: true, tests: { brought: ["test/a.test.js", ...altered], altered, code: true } });
    expect(about("test/a.test.js", [])).toEqual([]);
    expect(about("test/a.test.js, test/b.test.js", [])).toEqual([]);
    expect(about("src/a.js", [])).toEqual(["c"]);
    expect(about("test/a.test.js, src/a.js", [])).toEqual(["c"]);
    expect(about(undefined, [])).toEqual(["c"]);
    // As reviewers name a test that was there, with its line or beside another file.
    expect(about("test/old.test.js:6", ["test/old.test.js"])).toEqual(["c"]);
    expect(about("test/a.test.js, test/old.test.js", ["test/old.test.js"])).toEqual(["c"]);
  });
});

describe("what a reviewer is asked before its review is taken", () => {
  const rule: ReviewRule = { shown: true, tests };

  it("is what shows a finding, where the answer decides", () => {
    expect(asks(no(doubt), rule)).toEqual([expect.stringContaining("You ask for changes and show nothing. For each finding above minor, say in `shows`")]);
    expect(asks(no(doubt, code), rule)).toEqual([]);
    expect(asks(no(small), rule)).toEqual([]);
    expect(asks(review("approve", small), rule)).toEqual([]);
    expect(asks(no(doubt), { shown: false })).toEqual([]);
    expect(asks(no(doubt), { ...rule, broken: true })).toEqual([]);
  });

  it("is whether it means what it approves, on a change that breaks tests as well", () => {
    for (const one of [rule, { ...rule, broken: true }]) {
      expect(asks(review("approve", code), one)).toEqual([expect.stringContaining("You approve this change with a finding above minor")]);
      expect(asks(review("approve", code, doubt), one)).toEqual([expect.stringContaining("You approve this change with 2 findings above minor")]);
    }
  });

  it("is, when no round is left, whether what it has is only about tests", () => {
    const last: ReviewRule = { ...rule, last: true };
    const altered: ReviewRule = { ...last, tests: { ...tests, altered: ["test/old.test.js"] } };
    expect(asks(no(cover), rule)).toEqual([]);
    expect(asks(no(cover), last)).toEqual([expect.stringContaining("No round is left for this change, and what you show is about tests. If the code does what was asked, say `tests` in `about`: the work lands")]);
    expect(asks(no(cover), last)[0]).toContain("The change touches nothing that the test files held before.");
    expect(asks(no(cover), altered)[0]).toContain("The change alters or takes away tests that were there before in test/old.test.js.");
    // One that says it is about a test that was there holds the work up. Where the change touches none, it is asked whether it means that.
    expect(asks(no(old), rule)).toEqual([]);
    expect(asks(no(old), altered)).toEqual([]);
    expect(asks(no(old, cover), last)).toEqual([expect.stringContaining("The change touches nothing that the test files held before.")]);
    expect(asks(no(old, code), last)).toEqual([]);
    // What holds the change up anyway needs no answer, and neither does a change without a test.
    expect(asks(no(cover, code), last)).toEqual([]);
    expect(asks(no(cover), { ...last, tests: none })).toEqual([]);
    // A doubt beside it is asked about too: nothing else would hold the change up for it.
    expect(asks(no(cover, { ...doubt, severity: "blocker" }), last)).toEqual([
      expect.stringContaining("You ask for changes, and do not say what shows one of your findings."),
      expect.stringContaining("No round is left for this change"),
    ]);
  });

  it("is the same in any round where whoever made the change writes no tests, since its word lets the change through at once", () => {
    const words = "What you show is about tests, and whoever made this change writes none, so nothing would be put right by sending it back.";
    expect(asks(no(cover), { shown: true })).toEqual([expect.stringContaining(words)]);
    expect(asks(no(old), { shown: true })).toEqual([expect.stringContaining(words)]);
    expect(asks(no(cover, code), { shown: true })).toEqual([]);
    // What it says then is taken: a defect of the code that went by for one of the tests holds the change up.
    expect(held(no({ ...cover, about: "code" }), { shown: true })).toEqual(["cover"]);
    expect(held(no(old), { shown: true })).toEqual(["old"]);
  });

  it("is whether it has found it out, where its own words say that it has not", () => {
    // Words of real reviewers for what they had not found out, and some that only sound like them.
    for (const shows of ["so this is unverified", "stringify.ts was not read, so the newline may double", "this is still not confirmed", "I cannot tell which of the two it gives", "could not be checked", "This has not been tested", "I did not check the empty case"]) {
      expect(asks(no({ ...code, shows }), rule), shows).toEqual([expect.stringContaining("What you give in `shows` reads as if you had not found it out")]);
    }
    for (const shows of ["prints 'unknown option' and exits 0, and should exit 2", "an unknown code could take everything off with every test still passing", "with err=True the codes are not stripped", "the empty key is never read, and [3] is lost"]) {
      expect(asks(no({ ...code, shows }), rule), shows).toEqual([]);
    }
    expect(asks(no({ ...code, shows: `${"x".repeat(200)} is\nunverified ${"y".repeat(200)}` }), rule)[0]).toMatch(/not found it out: "x{50,60} is unverified y{35,40}"\. If so/);
    // What nobody looked up on the web is a blocker, and its reviewer is not to be talked out of it.
    expect(asks(no({ ...code, shows: "nothing its author looked up says so: it is unverified" }), rule)[0]).toContain("A fact that nobody looked up is found out by that alone.");
    // One that is found out holds the change up by itself.
    expect(asks(no({ ...code, shows: "so this is unverified" }, code), rule)).toEqual([]);
  });
});

describe("what a reviewer is asked that has a desk and tried nothing at it", () => {
  const desk = (ran: boolean, pass = true) => ({ ran: () => ran, pass });
  const TRY = "You hold this change up for what its code does, and ran nothing at your desk, which has the change on it.";

  it("is to try what it says of the code, and it is told that the tests pass where they do", () => {
    const [asked, ...more] = asks(no(code, cover), { shown: true, tests, desk: desk(false) });
    expect(asked).toContain(`${TRY} The harness ran the project's tests with the change, and they pass. Try it before you say it: run the input you give in \`shows\` there`);
    expect(more).toEqual([]);
    expect(asks(no(code), { shown: true, tests, desk: desk(false, false) })[0]).toContain(`${TRY} Try it before you say it`);
    // Not whether it has found it out as well: trying it is how to.
    expect(asks(no({ ...code, shows: "so this is unverified" }), { shown: true, tests, desk: desk(false) })).toEqual([expect.stringContaining(TRY)]);
    // The same in the last round, and where only the change's own tests fail and somebody has to say which is wrong.
    expect(asks(no(code, cover), { shown: true, last: true, tests, desk: desk(false) })).toEqual([expect.stringContaining(TRY)]);
    expect(asks(no(code), { shown: true, broken: true, tests, desk: desk(false, false) })).toEqual([expect.stringContaining(TRY)]);
  });

  it("is nothing where it ran something, has no desk, or says nothing of the code that would hold the change up", () => {
    expect(asks(no(code), { shown: true, tests, desk: desk(true) })).toEqual([]);
    expect(asks(no(code), { shown: true, tests })).toEqual([]);
    expect(asks(no(cover), { shown: true, tests, desk: desk(false) })).toEqual([]);
    expect(asks(no(old), { shown: true, tests, desk: desk(false) })).toEqual([]);
    expect(asks(no({ ...small, about: "code" }), { shown: true, broken: true, tests, desk: desk(false) })).toEqual([]);
    // A minor point of the code beside what does hold it up, though all that is found of a change that breaks tests does.
    expect(asks(no(cover, { ...small, about: "code" }), { shown: true, broken: true, tests, desk: desk(false) })).toEqual([]);
    expect(asks(no(code), { shown: false, desk: desk(false) })).toEqual([]);
    // One that shows nothing is asked for that, and told where it can find out.
    expect(asks(no(doubt), { shown: true, tests, desk: desk(false) })).toEqual([expect.stringMatching(/^You ask for changes and show nothing\..* You have a desk with the change on it: run it there and see\. Where you cannot say it/)]);
    expect(asks(no(doubt), { shown: true, tests, desk: desk(true) })[0]).not.toContain("You have a desk");
  });
});

describe("what a reviewer is asked of a change with which the project's tests pass only as it has them started", () => {
  const ONLY = "With this change the tests the project had fail once they are started as they were before the work";
  const rule: ReviewRule = { shown: true, broken: true, tests, oldStartFails: true };

  it("is whether that was asked for, where it would let the change through", () => {
    expect(asks(yes(), rule)).toEqual([expect.stringContaining(ONLY)]);
    expect(asks(yes(small), rule)).toEqual([expect.stringContaining(ONLY)]);
    expect(asks(yes(), rule)[0]).toContain("That is right only where what was asked for calls for it: it cannot be done with the tests started as before, or it changes what fails. If so, send your review again as it is. If not, ask for changes, with `old_tests` in `about`");
    // One that lets it through with something serious to say is asked about both at once: it is asked only once.
    expect(asks(yes(doubt), rule)).toEqual([expect.stringContaining(ONLY), expect.stringMatching(/^You approve this change with a finding above minor/)]);
  });

  it("is nothing of the kind where it holds the change up, where they pass as before, or in a run that began before this", () => {
    expect(asks(no(old), rule)).toEqual([]);
    expect(asks(no(small), rule)).toEqual([]);
    expect(asks(yes(), { ...rule, broken: false, oldStartFails: false })).toEqual([]);
    expect(asks(yes(), { ...rule, shown: false })).toEqual([]);
  });
});

describe("what a change does to tests", () => {
  const before = new Map([["src/a.js", "a\n"], ["test/cart.test.js", CART_TEST], ["test/data.txt", "600\n"]]);
  const of = (files: Record<string, string>, deletes: string[] = []) => itsTests({ files: Object.entries(files).map(([path, content]) => ({ path, content })), deletes }, before, isTest);

  it("is the files it writes tests in, and those where it touches what was there", () => {
    const more = `${CART_TEST}\ntest("nothing costs nothing", () => {\n  assert.equal(total([]), 0);\n});\n`;
    expect(of({ "src/a.js": "b\n", "test/new.test.js": DISCOUNT_TESTS })).toEqual({ brought: ["test/new.test.js"], altered: [], code: true });
    expect(of({ "test/cart.test.js": more })).toEqual({ brought: ["test/cart.test.js"], altered: [], code: false });
    expect(of({ "README.md": "b\n" })).toEqual({ brought: [], altered: [], code: false });
    expect(of({ "README.md": "b\n" }, ["src/a.js"])).toEqual({ brought: [], altered: [], code: true });
    expect(of({ "test/cart.test.js": CART_TEST.replace("600", "700") })).toEqual({ brought: ["test/cart.test.js"], altered: ["test/cart.test.js"], code: false });
    // One added that runs alone keeps the others from being run.
    expect(of({ "test/cart.test.js": more.replace('test("nothing', 'test.only("nothing') })).toEqual({ brought: ["test/cart.test.js"], altered: ["test/cart.test.js"], code: false });
    expect(of({ "test/data.txt": "700\n" })).toEqual({ brought: ["test/data.txt"], altered: ["test/data.txt"], code: false });
    expect(of({ "test/total.test.js": CART_TEST }, ["test/cart.test.js", "src/a.js", "test/never.test.js"])).toEqual({ brought: ["test/total.test.js"], altered: ["test/cart.test.js"], code: true });
    // A file that was changed and put back is none it brings, and neither is one that says nothing. One it empties was there.
    expect(of({ "src/a.js": "b\n", "test/cart.test.js": CART_TEST })).toEqual({ brought: [], altered: [], code: true });
    for (const nothing of ["", "\n\n", "// Tests to come.\n", "/**\n * Tests to come.\n */\n"]) expect(of({ "test/new.test.js": nothing }), nothing).toEqual({ brought: [], altered: [], code: false });
    expect(of({ "test/cart.test.js": "// Tests to come.\n" })).toEqual({ brought: [], altered: ["test/cart.test.js"], code: false });
    expect(of({ "test/data.txt": "# none\n" }).brought).toEqual(["test/data.txt"]);
  });
});

describe("a review as a model sends it", () => {
  const read = (more: object) => no({ severity: "major", comment: "c", ...more }).findings[0];

  it("is not refused for a field that was filled in with nothing", () => {
    for (const nothing of [{ shows: "" }, { shows: null }, { shows: "  " }, { shows: "N/A" }, { shows: "none." }, { shows: "-" }, { shows: {} }, { shows: [] }, { shows: true }, { about: "" }, { about: null }, { about: "style" }, { about: 7 }, { file: "" }, { file: null }, { file: "n/a" }]) {
      expect(read(nothing), JSON.stringify(nothing)).toEqual({ severity: "major", comment: "c" });
    }
    expect(read({ shows: "none of the codes is taken off" })?.shows).toBe("none of the codes is taken off");
    expect(read({ shows: "合計が0になる" })?.shows).toBe("合計が0になる");
  });

  it("is read as what it plainly means", () => {
    for (const about of ["tests", "Tests", "test", " the tests", "tests of the code", "new tests of the project"]) expect(read({ about })?.about, about).toBe("tests");
    for (const about of ["old_tests", "old tests", "an existing test", "the project's tests"]) expect(read({ about })?.about, about).toBe("old_tests");
    for (const about of ["code", "Code", "the code and its tests"]) expect(read({ about })?.about, about).toBe("code");
    expect(read({ shows: { input: "total([])", gives: null, wants: 0 } })?.shows).toBe("input: total([]), gives: null, wants: 0");
    expect(read({ shows: ["total([]) gives undefined", "it should give 0"] })?.shows).toBe("total([]) gives undefined, it should give 0");
    expect(read({ shows: 404 })?.shows).toBe("404");
  });

  it("is told to the change's author with what shows each finding, or that nobody said", () => {
    const [shown, unshown] = no(code, doubt).findings as [Review["findings"][number], Review["findings"][number]];
    expect(toAuthor(shown, false)).toBe("[major] src/a.js: code What shows it: f('') gives undefined and should give ''");
    expect(toAuthor(unshown, true)).toBe("[major] src/a.js: doubt The reviewer did not say what shows this: find out whether it is so.");
    // One that holds the change up as it is, as where the change breaks tests or comes without any.
    expect(toAuthor(unshown, false)).toBe("[major] src/a.js: doubt");
    expect(toAuthor(no(small).findings[0] as Review["findings"][number], false)).toBe("[minor] small");
  });
});
