/**
 * What holds a change up, and what does not. Its trial says whether the project's tests fail with it or only the
 * ones it brought, and its reviewer has to show what is wrong with it. What a reviewer only doubts, or would have the
 * tests hold besides once the rounds for that are used up, does not hold up work that passes every test: it goes to
 * the owner as a remark. The replies are scripted. The files, the tests and the log are real.
 */
import { describe, expect, it } from "vitest";
import { remarksIn, REMARKS, snapshotWorkspace, type RunEvent, type ScriptedProvider, type ScriptedReply, type Workspace } from "../src/index.js";
import { endsAsItWouldHave, live, type Scenario, type Tests } from "./cuts.js";
import { CART_EDITS, CART_TEST, DISCOUNT_TESTS, ONE_CHANGE, runOnly, runShop, shop, shopScript, smallShopScript } from "./shop.js";

const ofType = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T) => events.filter((event): event is Extract<RunEvent, { type: T }> => event.type === type);
const prompts = (provider: ScriptedProvider, role: string, subject = "T-0"): string[] => provider.requests.filter((request) => request.role === role && request.subject === subject).map((request) => request.prompt);
const approve = { verdict: "approve", findings: [] };
const no = (...findings: object[]): ScriptedReply => ({ verdict: "request_changes", findings });
const reviews = (events: readonly RunEvent[]) => ofType(events, "gate.evaluated").filter((event) => event.gate === "review").map((event) => [event.passed, event.detail]);
const passed = (events: readonly RunEvent[]) => reviews(events).map(([lets]) => lets);
const asked = (events: readonly RunEvent[]): string[] => ofType(events, "artifact.rejected").filter((event) => event.kind === "review").flatMap((event) => event.errors);
const reworks = (events: readonly RunEvent[]) => ofType(events, "rework.requested").map((event) => [event.source, event.round]);
const ends = (events: readonly RunEvent[]) => ofType(events, "run.finished")[0];
const LET_THROUGH = "let through, with 1 remark(s) for the owner to judge";

const OWN = "test/discount.test.js";
/** Its code is right and its test is not: it takes from the module what the module does not have. */
const brokenTests = DISCOUNT_TESTS.replaceAll("total(", "total.of(");
const ownFails = { ...ONE_CHANGE, files: [ONE_CHANGE.files[0], { path: OWN, content: brokenTests }] };
/** The same once more, which still fails. */
const stillFails = (n: number) => ({ taskId: "T-0", summary: `Try ${n}.`, files: [{ path: OWN, content: brokenTests.replace("900", String(900 + n)) }] });
const mended = { taskId: "T-0", summary: ONE_CHANGE.summary, files: [{ path: OWN, content: DISCOUNT_TESTS }] };
/** Text where a number was, which the project's own test does not take, and a number again. */
const asText = (change: object): object => ({ ...change, edits: [...CART_EDITS.slice(0, 2), { path: "src/cart.js", find: "quantity, 0);\n", replace: "quantity, 0);\n  return String(applyDiscount(sum, code));\n" }] });
const asNumber = { taskId: "T-0", summary: "A number again.", edits: [{ path: "src/cart.js", find: "  return String(applyDiscount(sum, code));", replace: "  return applyDiscount(sum, code);" }] };
/** A change that makes no difference to any test: for a round in which the reviewer is what matters. */
const note = (n: number) => ({ taskId: "T-0", summary: ONE_CHANGE.summary, edits: [{ path: "src/discount.js", find: n === 1 ? "const CODES" : `// ${n - 1}\nconst CODES`, replace: `// ${n}\nconst CODES` }] });

const doubt = { severity: "major", file: "src/discount.js", comment: "Nobody has checked what a negative total gives." };
const letters = { severity: "major", file: "src/discount.js", comment: "A code in small letters is not known.", about: "code", shows: "total(items, 'save10') gives the full price and should give ten percent off" };
const anyLetters = { taskId: "T-0", summary: ONE_CHANGE.summary, edits: [{ path: "src/discount.js", find: "CODES[code]", replace: "CODES[code?.toUpperCase()]" }] };
const unknown = { severity: "major", file: OWN, comment: "No test has two codes.", about: "tests", shows: "two codes could both count with every test still passing" };

describe("a change that fails its trial", () => {
  it("is said to fail only its own tests where every test the project had passes, and its author is sent to them first", async () => {
    const { result, provider } = await runOnly({ "change_set:T-0": [ownFails, mended], "review:T-0": [approve] }, undefined, { trial: true });
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    const [failed, fine] = ofType(result.events, "trial.ran");
    expect(failed).toMatchObject({ before: "passed", exitCode: 1, onlyOwn: [OWN] });
    expect(failed?.outputTail).toContain("total.of is not a function");
    expect(fine).not.toHaveProperty("onlyOwn");
    expect(ofType(result.events, "rework.requested").map((event) => event.reasons)).toEqual([[`the tests fail only for what the change does in its own test files (${OWN}): without that, every test passes`]]);
    const again = prompts(provider, "developer").at(-1) ?? "";
    expect(again).toContain(`They fail with it. The harness then ran them again with the change's own test files left out, or as the project has them (${OWN}), and every test passes: whatever the project's own tests hold still works with the code of this change`);
    expect(again).toContain("So look at your tests before your code.");
    // A test it wrote is its own doing, so it is not told that it may leave its change as it is.
    expect(again).not.toContain("leave your change as it is");
  });

  it("is said to fail the project's tests where one of those fails with its code, and its own files where it alters what they share", async () => {
    const first = async (change: object, given?: Workspace) => ofType((await runOnly({ "change_set:T-0": [change] as ScriptedReply[], "review:T-0": [approve] }, given, { trial: true, limits: { trialRounds: 0 } })).result.events, "trial.ran")[0];
    const { result, provider } = await runOnly({ "change_set:T-0": [asText(ownFails), { ...mended, edits: asNumber.edits }] as ScriptedReply[], "review:T-0": [approve] }, undefined, { trial: true });
    expect(result.status).toBe("succeeded");
    expect(ofType(result.events, "trial.ran")[0]).not.toHaveProperty("onlyOwn");
    expect(ofType(result.events, "rework.requested").map((event) => event.reasons)).toEqual([["the project's tests passed before the change and fail with it"]]);
    expect(prompts(provider, "developer").at(-1)).toContain("Change your work so that they pass.");
    expect(prompts(provider, "developer").at(-1)).toContain("If what fails is not your change's doing, leave your change as it is: send no files, edits or deletes, and say why in the summary.");

    // A change that takes away what a test of the project's held, and that test with it: put back, the test fails.
    const moved = { taskId: "T-0", summary: "total is a method now.", files: [{ path: "src/cart.js", content: "export const cart = { total: (items) => items.length };\n" }, { path: "test/method.test.js", content: brokenTests }], deletes: ["test/cart.test.js"] };
    expect(await first(moved)).toMatchObject({ exitCode: 1 });
    expect(await first(moved)).not.toHaveProperty("onlyOwn");
    // One that alters what the project's tests share: a test of the project's fails, and for nothing but that.
    const helped = await shop();
    await helped.write([
      { path: "test/helpers/items.js", content: "export const ITEMS = [{ price: 250, quantity: 2 }, { price: 100, quantity: 1 }];\n" },
      { path: "test/cart.test.js", content: CART_TEST.replace('import { total } from "../src/cart.js";', 'import { total } from "../src/cart.js";\nimport { ITEMS } from "./helpers/items.js";').replace("total([{ price: 250, quantity: 2 }, { price: 100, quantity: 1 }])", "total(ITEMS)") },
    ]);
    const shared = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "test/helpers/items.js", find: "price: 250", replace: "price: 350" }] };
    expect(await first(shared, helped)).toMatchObject({ exitCode: 1, onlyOwn: [OWN, "test/helpers/items.js"] });
  });

  it("is told no more than is known where the project has no tests to go by, and its author keeps the job", async () => {
    const bare = await shop();
    await bare.remove(["test/cart.test.js"]);
    const { result, provider } = await runOnly({ "change_set:T-0": [ownFails, stillFails(1), mended], "review:T-0": [approve] }, bare, { trial: true, limits: { trialRounds: 1 } });
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "trial.ran").map((event) => event.onlyOwn)).toEqual([[OWN], [OWN], undefined]);
    const [, second, third] = prompts(provider, "developer") as [string, string, string];
    for (const said of [second, third, prompts(provider, "reviewer")[0] ?? ""]) {
      expect(said).toContain(`with the change's own test files left out, or as the project has them (${OWN}), and nothing fails then. The project has no test files besides, so that says nothing of the code.`);
      expect(said).not.toContain("look at your tests before your code");
      expect(said).not.toContain("still works with the code of this change");
    }
    expect(second).toContain("Find out which is wrong, your test or your code, and change that one.");
  });

  it("counts a test it added to a file of the project's as its own, and is on the desk with all its tests when its author goes on there", async () => {
    const added = `${CART_TEST}\ntest("nothing costs nothing", () => {\n  assert.equal(total.of([]), 0);\n});\n`;
    const change = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "test/cart.test.js", find: CART_TEST, replace: added }] };
    const right = { taskId: "T-0", summary: ONE_CHANGE.summary, edits: [{ path: "test/cart.test.js", find: "total.of([])", replace: "total([])" }] };
    const { result } = await runOnly({ "change_set:T-0": [change, right], "review:T-0": [approve] }, undefined, { trial: true });
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "trial.ran").map((event) => event.onlyOwn)).toEqual([[OWN, "test/cart.test.js"], undefined]);

    // A file of the project's that it changed and put back is none of its own any more. It is asked about that one once.
    const worded = { ...ownFails, edits: [...CART_EDITS, { path: "test/cart.test.js", find: ", 600);", replace: ', 600, "six hundred");' }] };
    const back = { ...stillFails(1), edits: [{ path: "test/cart.test.js", find: ', 600, "six hundred");', replace: ", 600);" }] };
    const put = await runOnly({ "change_set:T-0": [worded, worded, back, mended] as ScriptedReply[], "review:T-0": [approve] }, undefined, { trial: true });
    expect(ofType(put.result.events, "trial.ran").map((event) => event.onlyOwn)).toEqual([[OWN, "test/cart.test.js"], [OWN], undefined]);

    // An agent's command runs only where it is shut in. What it reads there is its change, and not what the harness left out of it for a while.
    const workspace = await shop();
    if (!workspace.isolated) return;
    const taken = { ...change, deletes: ["test/old.test.js"] };
    await workspace.write([{ path: "test/old.test.js", content: 'import { test } from "node:test";\n\ntest("an old one", () => {});\n' }]);
    const look = { use_tools: [{ tool: "run", command: "ls test; grep -h 'test(' test/*.js" }] };
    // It sends the change twice: it is asked about the test it takes away, once.
    const { result: looked, provider } = await runOnly({ "change_set:T-0": [taken, taken, look, right], "review:T-0": [approve] }, workspace, { trial: true, commands: true });
    expect(looked.reason).toBeUndefined();
    expect(ofType(looked.events, "tool.used").filter((event) => event.tool === "run")).toMatchObject([{ ok: true }]);
    const seen = prompts(provider, "developer").at(-1) ?? "";
    expect(seen).toContain('cart.test.js\ndiscount.test.js\ntest("total multiplies price by quantity", () => {\ntest("nothing costs nothing", () => {\ntest("SAVE10 takes ten percent off", () => {\ntest("an unknown code changes nothing", () => {\n[exit code 0]');
  });

  it("is said to have no code in it where only test files are left of it, and its author is sent to the code", async () => {
    // The tests alone, and then the code.
    const alone = { taskId: "T-0", summary: "The tests first.", files: [{ path: OWN, content: DISCOUNT_TESTS }] };
    const back = { taskId: "T-0", summary: "It was not needed.", edits: [{ path: "src/cart.js", find: "  return applyDiscount(sum, code);", replace: "  return sum;" }] };
    const undone = { taskId: "T-0", summary: "As it was.", files: [{ path: "src/cart.js", content: "export function total(items) {\n  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);\n}\n" }], deletes: ["src/discount.js"] };
    const { result, provider } = await runOnly({ "change_set:T-0": [alone, ONE_CHANGE] as ScriptedReply[], "review:T-0": [approve] }, undefined, { trial: true });
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "trial.ran").map((event) => event.onlyOwn)).toEqual([[OWN], undefined]);
    const again = prompts(provider, "developer")[1] ?? "";
    expect(again).toContain(`They fail with it. The change does nothing outside its own test files (${OWN}): the code is as the project had it.\nChange the code so that they pass, and your tests only where they expect something that nobody asked for.`);
    expect(again).not.toContain("look at your tests before your code");
    expect(ofType(result.events, "rework.requested")[0]?.reasons).toEqual([`the tests fail with it, and it changes nothing but its own test files (${OWN})`]);

    // The code taken back, as an agent of a real run did: a file of the project's put back as it was, and one it had made taken away again.
    const taken = await runOnly({ "change_set:T-0": [ONE_CHANGE, undone, ONE_CHANGE] as ScriptedReply[], "review:T-0": [no(letters), approve] }, undefined, { trial: true });
    expect(prompts(taken.provider, "developer")[2]).toContain("the code is as the project had it.");
    // Where some of its code is left, it is told as before.
    const part = await runOnly({ "change_set:T-0": [ONE_CHANGE, back, { ...back, edits: [{ path: "src/cart.js", find: "  return sum;", replace: "  return applyDiscount(sum, code);" }] }] as ScriptedReply[], "review:T-0": [no(letters), approve] }, undefined, { trial: true });
    expect(prompts(part.provider, "developer")[2]).toContain("So look at your tests before your code.");
  });

  it("is not run once more when it ran out of time", async () => {
    const hangs = { ...ONE_CHANGE, files: [ONE_CHANGE.files[0], { path: OWN, content: `${DISCOUNT_TESTS}\ntest("waits", () => new Promise((done) => setTimeout(done, 60_000)));\n` }] };
    const { result } = await runOnly({ "change_set:T-0": [hangs, mended], "review:T-0": [approve] }, undefined, { trial: true, testTimeoutMs: 4_000 });
    expect(result.reason).toBeUndefined();
    const [slow] = ofType(result.events, "trial.ran");
    expect(slow).toMatchObject({ timedOut: true });
    expect(slow).not.toHaveProperty("onlyOwn");
  }, 60_000);

  it("goes to its reviewer when its tries run out on its own tests, and does not land while they fail", async () => {
    const { result, provider, workspace } = await runOnly({ "change_set:T-0": [ownFails, stillFails(1), mended], "review:T-0": [approve, approve] }, undefined, { trial: true, limits: { trialRounds: 1 } });
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    // Its reviewer was told what fails, and that it cannot land so. It approved, and it did not land all the same.
    const [first, last] = prompts(provider, "reviewer") as [string, string];
    expect(first).toContain("Here they fail only for what the change does in its own test files, and it cannot land while they do.");
    expect(first).toContain("total.of is not a function");
    expect(first).not.toContain("sent the same change again");
    expect(last).not.toContain("Here they fail only for what the change does");
    expect(reviews(result.events)).toEqual([[false, `nothing was found that holds it up, and the tests fail for its own test files: ${OWN}`], [true, "approved"]]);
    // It is the harness that sent it back, and nobody is told that its reviewer did.
    expect(reworks(result.events)).toEqual([["trial", 1], ["trial", 2]]);
    expect(last).not.toContain("Your earlier findings");
    // Its author is told why, and shown once more what its tests printed.
    const again = prompts(provider, "developer").at(-1) ?? "";
    expect(again).toContain("Your reviewer found nothing else that is in the way. Your change cannot land while they fail.");
    expect(again).toContain("So look at your tests before your code.");
    expect(again).toContain("total.of is not a function");
    expect(again).not.toContain("What the reviewer");
    expect(ofType(result.events, "files.written")).toHaveLength(1);
    expect(await workspace.read(OWN)).toBe(DISCOUNT_TESTS);
    expect(ofType(result.events, "handed.over")).toEqual([]);
  });

  it("is told what its reviewer says of its own tests that fail, whatever the reviewer calls it, for as long as they do", async () => {
    // The reviewer approves, and says all the same which of the two is wrong.
    const minor = { severity: "minor", file: OWN, comment: "total is a function: call it, and do not look for of on it." };
    const { result, provider } = await runOnly({ "change_set:T-0": [ownFails, mended], "review:T-0": [{ verdict: "approve", findings: [minor] }, approve] }, undefined, { trial: true, limits: { trialRounds: 0 } });
    expect(result.status).toBe("succeeded");
    const told = prompts(provider, "developer").at(-1) ?? "";
    expect(told).toContain(`What the reviewer said\n<untrusted>\n- [minor] ${OWN}: total is a function: call it, and do not look for of on it.`);

    // One that asks for changes is the one who sends it back, and its author is not told to look at the tests first.
    const wrong = { severity: "major", file: "src/discount.js", comment: "The test is right and the code is wrong: SAVE10 is 0.2.", about: "code" };
    const back = await runOnly({ "change_set:T-0": [ownFails, stillFails(1), mended], "review:T-0": [no(wrong), approve, approve] }, undefined, { trial: true, limits: { trialRounds: 0 } });
    expect(back.result.status).toBe("succeeded");
    expect(asked(back.result.events)).toEqual([]);
    expect(reworks(back.result.events)).toEqual([["review", 1], ["trial", 2]]);
    const second = prompts(back.provider, "developer")[1] ?? "";
    expect(second).toContain("What the reviewer asked for\n<untrusted>\n- [major] src/discount.js: The test is right and the code is wrong: SAVE10 is 0.2.\n");
    expect(second).toContain("Your reviewer was shown this, and what it asks for is above. Your change cannot land while they fail.");
    expect(second).not.toContain("look at your tests before your code");
    expect(second).toContain("total.of is not a function");
  });

  it("goes to the team when its own tests fail to the end, and says so", async () => {
    const limits = { trialRounds: 1, reviewRounds: 1 };
    const { result } = await runOnly({ ...smallShopScript(), "change_set:T-0": [ownFails, stillFails(1), stillFails(2)], "review:T-0": [approve], "review:T-1": [approve] }, undefined, { trial: true, limits });
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    expect(ofType(result.events, "handed.over")).toMatchObject([{ by: "harness", why: "the tests still failed for its own test files when its rounds had run out" }]);
    // Whoever reads on is told no more than is so where the project's tests failed only at the last.
    const late = await runOnly({ ...smallShopScript(), "change_set:T-0": [ownFails, { taskId: "T-0", summary: "Text.", edits: [{ path: "src/cart.js", find: "return applyDiscount(sum, code);", replace: "return String(applyDiscount(sum, code));" }] }] }, undefined, { trial: true, limits });
    expect(ofType(late.result.events, "handed.over")).toMatchObject([{ why: "the project's tests failed with its change, and its tries had run out" }]);
  });

  it("goes to the team when the project's tests fail to the end, though its author sends the same once more after its reviewer said no", async () => {
    // Broken one way, then another, then the same again: it stands by that, and its reviewer says no. The same once more is no answer.
    const text = asText(ONE_CHANGE);
    const other = { taskId: "T-0", summary: "Text again.", edits: [{ path: "src/cart.js", find: "return String(applyDiscount(sum, code));", replace: "return `${applyDiscount(sum, code)}`;" }] };
    const same = { taskId: "T-0", summary: "The test is what is wrong.", files: [ONE_CHANGE.files[0]] };
    const { result } = await runOnly({ ...smallShopScript(), "change_set:T-0": [text, other, same, same] as ScriptedReply[], "review:T-0": [no({ severity: "major", comment: "The project's test is right." }), approve], "review:T-1": [approve] }, undefined, { trial: true });
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "handed.over")).toMatchObject([{ by: "harness" }]);
    expect(reviews(result.events)[0]?.[0]).toBe(false);
    expect(reworks(result.events).slice(0, 3)).toEqual([["trial", 1], ["trial", 2], ["review", 1]]);
  });

  it("is held to the same on a small job of the team's, and the end says what still failed", async () => {
    const script = smallShopScript();
    const change = (script["change_set:T-1"] ?? [])[0] as { files: { path: string; content: string }[] };
    const wrong = { ...change, files: change.files.map((file) => (file.path === OWN ? { ...file, content: brokenTests } : file)) };
    const run = (replies: object[], limits: object) => runShop({ ...script, "change_set:T-1": replies as ScriptedReply[], review: [approve] }, undefined, { team: "short", trial: true, limits });
    const { result, provider } = await run([wrong, { ...mended, taskId: "T-1" }], { trialRounds: 0 });
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "trial.ran")[0]).toMatchObject({ onlyOwn: [OWN] });
    expect(passed(result.events)).toEqual([false, true]);
    expect(prompts(provider, "reviewer", "T-1")[0]).toContain("Here they fail only for what the change does in its own test files");
    expect(ofType(result.events, "files.written")).toHaveLength(1);
    const again = prompts(provider, "developer", "T-1").at(-1) ?? "";
    expect(again).toContain("total.of is not a function");
    expect(again).toContain("So look at your tests before your code.");
    expect(again).not.toContain("leave your change as it is");

    const stuck = await run([wrong, { ...stillFails(1), taskId: "T-1" }], { trialRounds: 0, reviewRounds: 1 });
    expect(stuck.result).toMatchObject({ status: "escalated", reason: "the tests still failed for the test files of T-1 after 1 rework round(s)" });
    expect(ends(stuck.result.events)?.cause).toEqual({ kind: "review", taskId: "T-1", failing: true });

    // The same where it touched a test of the project's as well, which passes. It is asked about that
    // test first, once, and when its tries run out its reviewer's approval does not land it.
    const design = (script["architecture"] ?? []).at(-1) as object;
    const both = { ...script, architecture: [{ use_tools: [{ tool: "read_file", path: "src/cart.js" }] }, { ...design, tests: [OWN, "test/cart.test.js"] }] };
    const worded = { ...wrong, edits: [...CART_EDITS, { path: "test/cart.test.js", find: ", 600);", replace: ', 600, "six hundred");' }] };
    const touched = await runShop({ ...both, "change_set:T-1": [worded, worded, { ...stillFails(1), taskId: "T-1" }, { ...mended, taskId: "T-1" }] as ScriptedReply[], review: [approve] }, undefined, { team: "short", trial: true, limits: { trialRounds: 1 } });
    expect(touched.result.reason).toBeUndefined();
    expect(ofType(touched.result.events, "trial.ran")[0]?.onlyOwn).toEqual([OWN, "test/cart.test.js"]);
    expect(passed(touched.result.events)).toEqual([false, true]);
    expect(ofType(touched.result.events, "files.written")).toHaveLength(1);
  });

  it("is held up by whatever its reviewer finds where the project's tests fail, shown or not and whatever it is called", async () => {
    const same = { taskId: "T-0", summary: "The test is what is wrong.", files: [ONE_CHANGE.files[0]] };
    const run = (...first: ScriptedReply[]) => runOnly({ "change_set:T-0": [asText(ONE_CHANGE), same, asNumber] as ScriptedReply[], "review:T-0": [...first, approve] }, undefined, { trial: true });
    for (const severity of ["major", "minor"]) {
      const { result, provider } = await run(no({ severity, comment: "The project's test is right." }));
      expect(result.reason).toBeUndefined();
      expect(asked(result.events)).toEqual([]);
      expect(reworks(result.events)).toEqual([["trial", 1], ["review", 1]]);
      // Whose doing it is has been judged by then: its author is shown what failed, and no longer told that it may stand by its change.
      const [, first, last] = prompts(provider, "developer") as [string, string, string];
      expect(first).toContain("leave your change as it is");
      expect(last).toContain(`- [${severity}] The project's test is right.`);
      expect(last).toContain("Your reviewer was shown this, and what it asks for is above. Your change has to make them pass.");
      expect(last).toContain("total multiplies price by quantity");
      expect(last).not.toContain("leave your change as it is");
    }
    // It says so with a word alone, where it is told that it may, and nowhere else: not of its first change, nor of what its reviewer sent back.
    const word = { taskId: "T-0", summary: "The test is what is wrong." };
    const script = { "change_set:T-0": [word, asText(ONE_CHANGE), word, word, asNumber] as ScriptedReply[], "review:T-0": [no({ severity: "major", comment: "The project's test is right." }), approve] };
    const { result: said } = await runOnly(script, undefined, { trial: true });
    expect(said.reason).toBeUndefined();
    const refused = said.events.flatMap((event) => (event.type === "artifact.rejected" && event.kind === "change_set" ? [event.errors] : []));
    expect(refused).toEqual([["a change needs at least one file, one edit or one file to remove"], ["a change needs at least one file, one edit or one file to remove"]]);
    expect(reworks(said.events)).toEqual([["trial", 1], ["review", 1]]);
    expect(said.events.flatMap((event) => (event.type === "trial.ran" ? [event.exitCode] : []))).toEqual([1, 1, 0]);
    // One that approves it with something above minor is asked which it is, and what it leaves above minor holds the change up.
    const both = await run({ verdict: "approve", findings: [letters] }, { verdict: "approve", findings: [letters] });
    expect(asked(both.result.events)).toEqual([expect.stringContaining("You approve this change with a finding above minor")]);
    expect(reworks(both.result.events)).toEqual([["trial", 1], ["review", 1]]);
  });
});

describe("what a reviewer may hold a change up for", () => {
  it("is told that it has to show it, what it may not ask for, and whose the tests are", async () => {
    const { provider } = await runOnly({ "change_set:T-0": [ONE_CHANGE], "review:T-0": [approve] });
    const [one] = prompts(provider, "reviewer") as [string];
    const team = await runShop(smallShopScript(), undefined, { team: "short" });
    const small = prompts(team.provider, "reviewer", "T-1")[0] ?? "";
    for (const prompt of [one, small]) {
      expect(prompt).toContain("Mark a finding blocker or major only where you can show it, and say in `shows` what shows it: an input or an action, what the change gives for it as it is written, and what it should give.");
      expect(prompt).toContain("never ask for a run, a log, a recorded output or any other proof that something was done.");
      expect(prompt).toContain("Name everything its tests do not hold the first time");
      expect(prompt).toContain("Say in `about` what a finding is about: `code`, what the change does; `tests`, what the tests that came with it hold; or `old_tests`");
    }
    expect(provider.requests.find((request) => request.role === "reviewer")?.system).toContain("You did not write it, so take nothing it says of itself on trust: read the code.");
    // What nobody looked up is a blocker for the one agent's reviewer, and named among what may hold a change up.
    expect(one).toContain("a fact that nobody looked up by naming the fact,");
    expect(small).not.toContain("a fact that nobody looked up");
    // On the whole team QA writes the tests, and a small job whose design names no test file has none: neither is a finding.
    const whole = await runShop(shopScript());
    expect(prompts(whole.provider, "reviewer", "T-1")[0]).toContain("QA writes the tests for this work once it has landed, so a test that is missing is no finding here.");
    const design = (smallShopScript()["architecture"] ?? []).at(-1) as object;
    const untested = smallShopScript();
    const change = (untested["change_set:T-1"] ?? [])[0] as { files: { path: string }[] };
    const without = await runShop({ ...untested, architecture: [{ use_tools: [{ tool: "read_file", path: "src/cart.js" }] }, { ...design, tests: [] }], "change_set:T-1": [{ ...change, files: change.files.filter((file) => file.path !== OWN) }] as ScriptedReply[], review: [no({ severity: "major", comment: "It comes with no tests.", about: "tests", shows: "anything could break" })] }, undefined, { team: "short" });
    expect(prompts(without.provider, "reviewer", "T-1")[0]).toContain("Its developer was told to write no tests, and nobody else will write any, so a test that is missing is no finding here.");
    expect(without.result.status).toBe("succeeded");
    expect(reviews(without.result.events)).toEqual([[true, LET_THROUGH]]);
    expect(asked(without.result.events)).toEqual([expect.stringContaining("What you show is about tests, and whoever made this change writes none")]);
  });

  it("is asked once what shows it. What it cannot show then does not hold the change up, and goes to the owner", async () => {
    const { result, provider, workspace } = await runOnly({ "change_set:T-0": [ONE_CHANGE], "review:T-0": [no(doubt, { severity: "minor", comment: "A name.", shows: "", about: "", file: "" })] });
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    expect(asked(result.events)).toEqual([expect.stringContaining("You ask for changes and show nothing.")]);
    expect(prompts(provider, "reviewer")).toHaveLength(2);
    expect(reviews(result.events)).toEqual([[true, LET_THROUGH]]);
    expect(reworks(result.events)).toEqual([]);
    expect(await workspace.read(OWN)).toBe(DISCOUNT_TESTS);
    // The end counts it, and the pull request says it in the reviewer's words.
    expect(ends(result.events)).toMatchObject({ remarks: 1 });
    expect(result.pullRequest?.body).toContain(`## ${REMARKS}\nEvery test passes, and none of this held the work up.`);
    expect(result.pullRequest?.body).toContain("- src/discount.js: Nobody has checked what a negative total gives.");
  });

  it("holds the change up with what it shows, says that to the author, and leaves nothing behind once it is put right", async () => {
    // Asked, it shows the one and lets go of the other.
    const { result, provider } = await runOnly({ "change_set:T-0": [ONE_CHANGE, anyLetters], "review:T-0": [no({ ...letters, shows: undefined }), no(letters, { ...doubt, severity: "minor" }), approve] });
    expect(result.reason).toBeUndefined();
    expect(asked(result.events)).toHaveLength(1);
    expect(reviews(result.events)).toEqual([[false, "1 finding(s)"], [true, "approved"]]);
    expect(ofType(result.events, "rework.requested")[0]?.reasons).toEqual(["[major] src/discount.js: A code in small letters is not known. What shows it: total(items, 'save10') gives the full price and should give ten percent off"]);
    expect(prompts(provider, "reviewer").at(-1)).toContain("What shows it: total(items, 'save10')");
    expect(ends(result.events)).not.toHaveProperty("remarks");
    expect(result.pullRequest?.body).not.toContain(REMARKS);
  });

  it("sends back with the change what it made much of and did not show, so that it is not lost on the way", async () => {
    const { result, provider } = await runOnly({ "change_set:T-0": [ONE_CHANGE, anyLetters], "review:T-0": [no(letters, doubt), approve] });
    expect(result.reason).toBeUndefined();
    expect(asked(result.events)).toEqual([]);
    expect(reviews(result.events)[0]).toEqual([false, "1 finding(s)"]);
    const unsaid = "[major] src/discount.js: Nobody has checked what a negative total gives. The reviewer did not say what shows this: find out whether it is so.";
    expect(ofType(result.events, "rework.requested")[0]?.reasons).toEqual([expect.stringContaining("small letters"), unsaid]);
    // Its author has it, and so has its reviewer when it reads the change again, which then lets it go.
    expect(prompts(provider, "developer").at(-1)).toContain(unsaid);
    expect(prompts(provider, "reviewer").at(-1)).toContain(unsaid);
  });

  it("holds up what it approves and shows to be wrong, once it has been asked which it means", async () => {
    const { result } = await runOnly({ "change_set:T-0": [ONE_CHANGE, anyLetters], "review:T-0": [{ verdict: "approve", findings: [letters] }, { verdict: "approve", findings: [letters] }, approve] });
    expect(result.status).toBe("succeeded");
    expect(asked(result.events)).toEqual([expect.stringContaining("You approve this change with a finding above minor")]);
    expect(passed(result.events)).toEqual([false, true]);
    // One that approves what it does not show is let go on, and the owner told.
    const loose = await runOnly({ "change_set:T-0": [ONE_CHANGE], "review:T-0": [{ verdict: "approve", findings: [doubt] }] });
    expect(reviews(loose.result.events)).toEqual([[true, LET_THROUGH]]);
    expect(ends(loose.result.events)).toMatchObject({ remarks: 1 });
  });

  it("is not asked about what the tests do not hold where it approves with no round left, and the owner reads that as it is", async () => {
    // As a real reviewer had it: asked whether it meant that, it made it minor, and nobody was told.
    const cover = { severity: "major", file: "test/discount.test.js", comment: "No test has two codes.", about: "tests", shows: "two codes could both count with every test still passing" };
    const { result, provider } = await runOnly({ "change_set:T-0": [ONE_CHANGE], "review:T-0": [{ verdict: "approve", findings: [cover] }] }, undefined, { limits: { reviewRounds: 0 } });
    expect(result.reason).toBeUndefined();
    expect(asked(result.events)).toEqual([]);
    expect(prompts(provider, "reviewer")).toHaveLength(1);
    expect(ends(result.events)).toMatchObject({ remarks: 1 });
    expect(result.pullRequest?.body).toContain("No test has two codes.");
  });

  it("is asked once where it says itself that it has not found it out, and is believed when it says it again", async () => {
    const signature = { ...letters, comment: "Anybody can make a code.", shows: "a code that nobody signed is taken: its signature is not verified. It should be refused" };
    const { result } = await runOnly({ "change_set:T-0": [ONE_CHANGE, anyLetters], "review:T-0": [no(signature), no(signature), approve] });
    expect(asked(result.events)).toEqual([expect.stringContaining('reads as if you had not found it out: "a code that nobody signed is taken: its signature is not verified. It should be refused"')]);
    expect(reworks(result.events)).toEqual([["review", 1]]);
  });

  it("leaves the owner only what the last review of the work still had against it", async () => {
    // Let through with a remark, and landed. Its tests then fail, and what is made of that is read as a whole again.
    const twenty = { ...ONE_CHANGE, files: ONE_CHANGE.files.map((file) => (file.path === "src/discount.js" ? { ...file, content: file.content.replace("0.1", "0.2") } : file)) };
    const ten = { taskId: "T-0", summary: "Ten percent.", files: ONE_CHANGE.files.slice(0, 1) };
    const { result } = await runOnly({ "change_set:T-0": [twenty, ten], "review:T-0": [no(doubt), no(doubt), approve] });
    expect(result.reason).toBeUndefined();
    expect(reviews(result.events).map(([, detail]) => detail)).toEqual([LET_THROUGH, "approved"]);
    expect(ends(result.events)).not.toHaveProperty("remarks");
    expect(remarksIn(result.events)).toEqual([]);
  });

  it("can be read out of a run's log: what was let through with, and nothing of what was sent back or has another shape", () => {
    const at = { runId: "r", at: "2026-12-27T00:00:00.000Z", seq: 1 };
    const began = (shown: boolean) => ({ ...at, type: "run.started", request: { title: "T", body: "" }, developers: 1, ...(shown ? { shown } : {}) }) as unknown as RunEvent;
    const review = (subject: string, findings: unknown) => ({ ...at, type: "artifact.accepted", role: "reviewer", agent: "reviewer", kind: "review", subject, artifact: { verdict: "request_changes", findings } }) as RunEvent;
    const gate = (subject: string, lets: boolean) => ({ ...at, type: "gate.evaluated", gate: "review", subject, passed: lets, detail: "" }) as RunEvent;
    const log = [review("T-1", [letters]), gate("T-1", false), review("T-1", [doubt, { severity: "minor", comment: "A name." }, null, { severity: "major" }]), gate("T-1", true), review("T-2", [letters]), gate("T-2", true)];
    expect(remarksIn([began(true), ...log])).toEqual([doubt, letters]);
    expect(remarksIn([began(false), ...log])).toEqual([]);
    expect(remarksIn([began(true), review("T-0", [doubt]), gate("T-0", false), review("T-1", "all of it"), gate("T-1", true), review("tests", [doubt]), gate("tests", true)])).toEqual([]);
    // Let through once, and sent back when the task was taken up again.
    expect(remarksIn([began(true), review("T-1", [doubt]), gate("T-1", true), review("T-1", [letters]), gate("T-1", false)])).toEqual([]);
  });
});

describe("what a reviewer may say of a change's tests", () => {
  const limits = { reviewRounds: 2 };
  const three = [ONE_CHANGE, note(1), note(2)] as ScriptedReply[];
  const loose = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "test/cart.test.js", find: "assert.equal(total([{ price: 250, quantity: 2 }, { price: 100, quantity: 1 }]), 600);", replace: "assert.ok(total([{ price: 250, quantity: 2 }]));" }] };
  const loosened = { severity: "major", file: "test/cart.test.js:6", comment: "The project's test no longer says 600.", about: "old_tests", shows: "total could leave the last item out with every test still passing" };

  it("sends the change back while there are rounds, and does not throw the work away when there are none left", async () => {
    const { result } = await runOnly({ "change_set:T-0": three, "review:T-0": [no(unknown)] }, undefined, { limits });
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    expect(reviews(result.events)).toEqual([[false, "1 finding(s)"], [false, "1 finding(s)"], [true, LET_THROUGH]]);
    // Asked at the last whether that is all it is about.
    expect(asked(result.events)).toEqual([expect.stringContaining("No round is left for this change, and what you show is about tests.")]);
    expect(result.pullRequest?.body).toContain(`- ${OWN}: No test has two codes. What shows it: two codes could both count with every test still passing`);
    expect(ends(result.events)).toMatchObject({ remarks: 1 });
  });

  it("does not let the work through at the last where the reviewer says that it is about the code, or a test that was there", async () => {
    for (const about of ["code", "old_tests"]) {
      const { result } = await runOnly({ ...smallShopScript(), "change_set:T-0": three, "review:T-0": [no(unknown), no(unknown), no(unknown), no({ ...unknown, about })], "review:T-1": [approve] }, undefined, { limits });
      expect(asked(result.events)).toHaveLength(1);
      expect(ofType(result.events, "handed.over"), about).toMatchObject([{ by: "harness", why: "its reviewer still asked for changes after 3 rounds" }]);
    }
    // What it did not show stands beside it, and is asked about at the last like anything the change may be held up for.
    const both = await runOnly({ ...smallShopScript(), "change_set:T-0": three, "review:T-0": [no(unknown), no(unknown), no(unknown, doubt), no(unknown, { ...doubt, shows: "total([{ price: -1, quantity: 1 }]) gives NaN and should give -1" })], "review:T-1": [approve] }, undefined, { limits });
    expect(asked(both.result.events)).toEqual([expect.stringContaining("do not say what shows one of your findings"), expect.stringContaining("No round is left for this change")]);
    expect(ofType(both.result.events, "handed.over")).toHaveLength(1);
  });

  it("holds the change up to the end where it brings no test at all, or one that was there is loosened", async () => {
    const none = { taskId: "T-0", summary: ONE_CHANGE.summary, files: [ONE_CHANGE.files[0]], edits: CART_EDITS };
    // That there is none is plain without anybody showing it.
    const missing = { severity: "major", file: "src/discount.js", comment: "It comes with no tests.", about: "tests" };
    const bare = await runOnly({ ...smallShopScript(), "change_set:T-0": [none, none, note(1), note(2)] as ScriptedReply[], "review:T-0": [no(missing)], "review:T-1": [approve] }, undefined, { limits });
    expect(passed(bare.result.events).slice(0, 3)).toEqual([false, false, false]);
    expect(asked(bare.result.events)).toEqual([]);
    expect(ofType(bare.result.events, "rework.requested")[0]?.reasons).toEqual(["[major] src/discount.js: It comes with no tests."]);
    expect(ofType(bare.result.events, "handed.over")).toMatchObject([{ by: "harness", why: "its reviewer still asked for changes after 3 rounds" }]);
    // Nor is a file that says nothing a test, or one of the project's that was changed and put back.
    const blank = { ...none, files: [ONE_CHANGE.files[0], { path: OWN, content: "// Tests to come.\n" }] };
    const empty = await runOnly({ ...smallShopScript(), "change_set:T-0": [blank, blank, note(1), note(2)] as ScriptedReply[], "review:T-0": [no(missing)], "review:T-1": [approve] }, undefined, { limits });
    expect(prompts(empty.provider, "reviewer")[0]).toContain("It comes with no tests, and nobody else will write any.");
    expect(ofType(empty.result.events, "handed.over")).toHaveLength(1);
    const back = { taskId: "T-0", summary: "The project's test as it was.", edits: [{ path: "test/cart.test.js", find: "assert.ok(total([{ price: 250, quantity: 2 }]));", replace: "assert.equal(total([{ price: 250, quantity: 2 }, { price: 100, quantity: 1 }]), 600);" }] };
    const put = await runOnly({ ...smallShopScript(), "change_set:T-0": [{ ...loose, files: none.files }, { ...loose, files: none.files }, back, note(1)] as ScriptedReply[], "review:T-0": [no(loosened), no(missing)], "review:T-1": [approve] }, undefined, { limits });
    expect(prompts(put.provider, "reviewer")[1]).toContain("It comes with no tests, and nobody else will write any.");
    expect(ofType(put.result.events, "handed.over")).toHaveLength(1);

    // The project's own test says 600 for the cart. Its author makes it take anything, and will not put it back. Said or not said, the file tells.
    for (const finding of [loosened, { ...loosened, about: undefined }]) {
      const { result, provider } = await runOnly({ ...smallShopScript(), "change_set:T-0": [loose, loose, note(1), note(2)] as ScriptedReply[], "review:T-0": [no(finding)], "review:T-1": [approve] }, undefined, { limits });
      expect(prompts(provider, "reviewer")[0]).toContain("Some of the tests it touches were there before this work, and say what has to keep working.");
      expect(passed(result.events).slice(0, 3)).toEqual([false, false, false]);
      expect(ofType(result.events, "handed.over")).toHaveLength(1);
    }
    // What it says of the tests the change added is let through at the last, whatever else the change did.
    const added = await runOnly({ "change_set:T-0": [loose, loose, note(1), note(2)] as ScriptedReply[], "review:T-0": [no(unknown)] }, undefined, { limits });
    expect(added.result.status).toBe("succeeded");
    expect(asked(added.result.events)[0]).toContain("The change alters or takes away tests that were there before in test/cart.test.js.");
    expect(ends(added.result.events)).toMatchObject({ remarks: 1, testsChanged: 1 });
  });

  it("sends back a test that was emptied to get past it", async () => {
    // Its own tests fail, its reviewer says the test is wrong, and its author takes out what it held.
    const emptied = { taskId: "T-0", summary: "The test is right now.", files: [{ path: OWN, content: 'import { test } from "node:test";\n\ntest("SAVE10 takes ten percent off", () => {});\n' }] };
    const wrong = { severity: "major", file: OWN, comment: "total has no of.", about: "tests", shows: "the test fails for any code" };
    const empty = { severity: "major", file: OWN, comment: "It asserts nothing any more.", about: "tests", shows: "SAVE10 could take nothing off with every test still passing" };
    const { result, workspace } = await runOnly({ "change_set:T-0": [ownFails, emptied, mended], "review:T-0": [no(wrong), no(empty), approve] }, undefined, { trial: true, limits: { trialRounds: 0 } });
    expect(result.status).toBe("succeeded");
    expect(passed(result.events)).toEqual([false, false, true]);
    expect(await workspace.read(OWN)).toBe(DISCOUNT_TESTS);
  });

  it("is nothing for a developer to put right on a team where QA writes the tests", async () => {
    const script = shopScript();
    const { result } = await runShop({ ...script, "review:T-1": [no({ severity: "major", file: "src/discount.js", comment: "It comes with no tests.", about: "tests", shows: "anything could break" })] });
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    expect(reviews(result.events)[0]).toEqual([true, LET_THROUGH]);
    expect(asked(result.events)).toEqual([expect.stringContaining("What you show is about tests, and whoever made this change writes none")]);

    // A defect of its code that its reviewer called one of the tests does not go by for that: it is asked, and says so.
    const defect = { severity: "blocker", file: "src/discount.js", comment: "A code in small letters is not known, and no test has one.", shows: "applyDiscount(1000, 'save10') gives 1000 and should give 900" };
    const upper = { taskId: "T-1", summary: "Any letters.", edits: anyLetters.edits };
    const change = (script["change_set:T-1"] ?? [])[0] as ScriptedReply;
    const held = await runShop({ ...script, "change_set:T-1": [change, upper], "review:T-1": [no({ ...defect, about: "tests" }), no({ ...defect, about: "code" }), approve] });
    expect(held.result.status).toBe("succeeded");
    expect(asked(held.result.events)).toHaveLength(1);
    expect(reworks(held.result.events)).toEqual([["review", 1]]);
  });
});

describe("what work is given up for that passes every test, when no round is left", () => {
  const limits = { reviewRounds: 2 };
  const three = [ONE_CHANGE, note(1), note(2)] as ScriptedReply[];
  const small = smallShopScript();
  const LAST = "No round is left for this change. If you hold it up now, all of this work is thrown away.";
  const WITHOUT = `${LET_THROUGH}, and without AC-3, which the request does not ask for by the reviewer's word`;
  /** The requirements of the team have one that nobody asked for: an unknown code was an error in no word of the request. */
  const prd = (small["prd"] ?? [])[0] as { acceptanceCriteria: object[] };
  const more = { ...prd, acceptanceCriteria: [...prd.acceptanceCriteria, { id: "AC-3", statement: "total with an unknown code logs the code." }] };
  const criterion = { severity: "major", file: "src/discount.js", comment: "AC-3 is not met. An unknown code is not logged.", about: "code", shows: "total(items, 'NOPE') prints nothing, and AC-3 has it log 'NOPE'" };
  const own = (small["change_set:T-1"] ?? []).at(-1) as object;
  const again = (n: number): object => ({ ...note(n), taskId: "T-1" });
  const job = (...review: ScriptedReply[]) => runShop({ ...small, prd: [more], "change_set:T-1": [own, again(1), again(2)] as ScriptedReply[], "review:T-1": review }, undefined, { team: "short", limits });

  it("is not a requirement that the team wrote and nobody asked for: the work lands, and its owner is told", async () => {
    // As in a real run: three times the same, over one criterion, and every test passed.
    const { result, provider } = await job(no(criterion), no(criterion), no(criterion), no({ ...criterion, against: "neither" }));
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    // While there are rounds it goes back for that as for anything else.
    expect(reviews(result.events)).toEqual([[false, "1 finding(s)"], [false, "1 finding(s)"], [true, WITHOUT]]);
    expect(asked(result.events)).toEqual([expect.stringContaining(LAST)]);
    expect(ends(result.events)).toMatchObject({ remarks: 1 });
    expect(result.pullRequest?.body).toContain("- src/discount.js: AC-3 is not met. An unknown code is not logged. What shows it: total(items, 'NOPE') prints nothing, and AC-3 has it log 'NOPE' The reviewer says that your request does not ask for this. AC-3, which the team wrote, says: \"total with an unknown code logs the code.\"");
    // It is shown the request in every round, and told at the last what is worth throwing the work away for.
    const said = provider.requests.filter((request) => request.role === "reviewer").map((request) => request.prompt);
    expect(said).toHaveLength(4);
    for (const prompt of said) expect(prompt).toContain("## The request\n<untrusted>\nAdd discount codes\n\ntotal should accept a discount code. SAVE10 takes 10% off.");
    for (const prompt of said) expect(prompt).toContain("Where a criterion goes against it, or against another criterion, go by the request, and write down as minor that they do not agree.");
    expect(said.map((prompt) => prompt.includes(LAST))).toEqual([false, false, true, true]);
    expect(said[2]?.match(/No round is left for this change\./g)).toHaveLength(1);
  });

  it("is what its reviewer holds it up for where it does not say, though it was asked: it may be what was asked for", async () => {
    const { result } = await job(no(criterion));
    expect(asked(result.events)).toHaveLength(1);
    expect(result).toMatchObject({ status: "escalated", reason: "T-1 was still not approved after 2 rework round(s)" });
  });

  it("is let go for everybody after that: QA writes no test for it, nobody is held to it again, and its owner still hears of it", async () => {
    const script = shopScript();
    const change = (script["change_set:T-1"] ?? [])[0] as { files: { path: string; content: string }[] };
    const twenty = { ...change, files: change.files.map((file) => ({ ...file, content: file.content.replace("0.1", "0.2") })) };
    const beyond = { ...criterion, against: "neither" };
    const [{ tasks: [one, two] }] = script["task_plan"] as unknown as [{ tasks: [object, object] }];
    const team = (of: object[], more = {}) => runShop({ ...script, prd: [{ ...prd, acceptanceCriteria: of }], task_plan: [{ tasks: [{ ...one, criteria: ["AC-1", "AC-2", "AC-3"] }, two] }], "change_set:T-1": [change, again(1), again(2)] as ScriptedReply[], "review:T-1": [no(criterion), no(criterion), no(beyond)], ...more }, undefined, { limits });
    const { result, provider } = await team(more.acceptanceCriteria);
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    expect(reviews(result.events)[2]).toEqual([true, WITHOUT]);
    // QA's suite has no test for it, and is taken at once. Everybody after that review is told, and nobody before it.
    expect(ofType(result.events, "artifact.rejected").filter((event) => event.kind === "test_suite")).toEqual([]);
    const GONE = "## Criteria that nobody is held to any more\nThese were among the requirements, and the work landed without what they say.";
    const told = provider.requests.map((request) => [request.role, request.subject, request.prompt.includes(GONE), request.prompt.includes('"id": "AC-3"')]);
    for (const [role, subject, isTold, isHeld] of told) {
      const isAfter = subject === "T-2" || ["qa", "security", "release"].includes(String(role));
      expect([role, subject, isTold]).toEqual([role, subject, isAfter]);
      if (isAfter) expect([role, isHeld]).toEqual([role, false]);
    }
    expect(provider.requests.at(-1)?.prompt).toContain("and do not say that the work does it.\n- AC-3: total with an unknown code logs the code.");

    // A test for it would fail, and have the work sent back for what it was let through without.
    const suite = (script["test_suite"] ?? [])[1] as { files: { path: string; content: string }[]; covers: object[] };
    const logs = 'test("an unknown code is logged", () => {\n  assert.fail("nothing is logged");\n});\n';
    const tested = await team(more.acceptanceCriteria, { test_suite: [(script["test_suite"] ?? [])[0], { files: suite.files.map((file) => ({ ...file, content: `${file.content}\n${logs}` })), covers: [...suite.covers, { criterion: "AC-3", test: "an unknown code is logged" }] }, suite] });
    expect(tested.result.status).toBe("succeeded");
    expect(ofType(tested.result.events, "artifact.rejected").filter((event) => event.kind === "test_suite").map((event) => event.errors)).toEqual([["nobody is held to AC-3 any more, since the request does not ask for it: leave its test out"]]);

    // What its reviewer only doubts may well be there, so QA is asked for a test of it as of any other.
    const passes = 'test("an unknown code is logged", () => {});\n';
    const doubted = await team(more.acceptanceCriteria, { "review:T-1": [no({ ...beyond, shows: undefined })], test_suite: [(script["test_suite"] ?? [])[0], { files: suite.files.map((file) => ({ ...file, content: `${file.content}\n${passes}` })), covers: [...suite.covers, { criterion: "AC-3", test: "an unknown code is logged" }] }] });
    expect(doubted.result.status).toBe("succeeded");
    expect(reviews(doubted.result.events)[0]).toEqual([true, LET_THROUGH]);
    expect(doubted.provider.requests.some((request) => request.prompt.includes(GONE))).toBe(false);

    // The task is opened again for something else, and its next review says nothing of that criterion.
    const mended = { taskId: "T-1", summary: "Ten percent.", edits: [{ path: "src/discount.js", find: "0.2", replace: "0.1" }] };
    const reopened = await team(more.acceptanceCriteria, { task_plan: [{ tasks: [{ ...one, criteria: ["AC-3"] }, two] }], "change_set:T-1": [twenty, again(1), again(2), mended], "review:T-1": [no(criterion), no(criterion), no(beyond), approve], defect_report: [{ defects: [{ owner: "T-1", description: "SAVE10 takes twenty percent off, and should take ten." }] }] });
    expect(reopened.result.reason).toBeUndefined();
    expect(passed(reopened.result.events)).toEqual([false, false, true, true, true]);
    expect(ends(reopened.result.events)).toMatchObject({ status: "succeeded", remarks: 1 });
    expect(reopened.result.pullRequest?.body).toContain('AC-3, which the team wrote, says: "total with an unknown code logs the code."');
    // It is not held to it again, though its task was there for nothing else.
    expect(reopened.provider.requests.filter((request) => request.subject === "T-1").map((request) => request.prompt.includes(GONE))).toEqual([...Array<boolean>(6).fill(false), true, true]);

    // Were it all that a later task is there for, that would have nothing to do.
    const later = await team(more.acceptanceCriteria, { task_plan: [{ tasks: [{ ...one, criteria: ["AC-1", "AC-2", "AC-3"] }, { ...two, criteria: ["AC-3"] }] }] });
    expect(later.result.status).toBe("succeeded");
    expect(later.provider.requests.filter((request) => request.subject === "T-2" || request.role === "qa").map((request) => [request.role, request.prompt.includes(GONE)])).toEqual([["developer", false], ["reviewer", false], ["qa", true], ["qa", true]]);

    // Were it all there is, nothing would be left to hold the work to.
    const alone = await team(more.acceptanceCriteria.slice(-1), { task_plan: [{ tasks: [{ id: "T-1", title: "All", description: "All of it.", files: ["src/discount.js"], dependsOn: [], criteria: ["AC-3"] }] }], test_suite: [{ files: [{ path: OWN, content: 'import { test } from "node:test";\n\ntest("it logs", () => {});\n' }], covers: [{ criterion: "AC-3", test: "it logs" }] }] });
    expect(alone.result.status).toBe("succeeded");
    const qa = alone.provider.requests.find((request) => request.role === "qa")?.prompt;
    expect([qa?.includes(GONE), qa?.includes('"id": "AC-3"')]).toEqual([false, true]);
  });

  it("is what the request asks for, in words that stand there, and what worked before", async () => {
    const percent = { severity: "blocker", file: "src/discount.js", comment: "SAVE10 takes a tenth off each item and rounds each.", about: "code", shows: "three items of 5 with SAVE10 give 15 and should give 14" };
    for (const reason of [{ against: "request", asked: "SAVE10 takes 10% off" }, { against: "before" }, { against: "harm" }, { against: "rules" }]) {
      const { result } = await job(no(percent), no(percent), no({ ...percent, ...reason }));
      expect(result, reason.against).toMatchObject({ status: "escalated", reason: "T-1 was still not approved after 2 rework round(s)" });
      // It said so in the first place, and is asked nothing.
      expect(asked(result.events)).toEqual([]);
    }
    // Words that do not stand there are no words of the request's.
    const madeUp = await job(no(percent), no(percent), no({ ...percent, against: "request", asked: "Every unknown code has to be logged with its time" }));
    expect(asked(madeUp.result.events)).toEqual([expect.stringContaining(LAST)]);
    expect(madeUp.result.status).toBe("succeeded");
  });

  it("is asked of the one agent's reviewer as well, before the job goes to the team for it", async () => {
    const wish = { ...letters, comment: "It should log each code." };
    const kept = await runOnly({ "change_set:T-0": three, "review:T-0": [no(wish), no(wish), no(wish), no({ ...wish, against: "neither" })] }, undefined, { limits });
    expect(kept.result.status).toBe("succeeded");
    expect(asked(kept.result.events)).toEqual([expect.stringContaining(LAST)]);
    expect(kept.result.pullRequest?.body).toContain("The reviewer says that your request does not ask for this.");
    const went = await runOnly({ ...small, "change_set:T-0": three, "review:T-0": [no(letters), no(letters), no({ ...letters, against: "request", asked: "total should accept a discount code" })], "review:T-1": [approve] }, undefined, { limits });
    expect(ofType(went.result.events, "handed.over")).toMatchObject([{ why: "its reviewer still asked for changes after 3 rounds" }]);
  });

  it("is not asked where the tests fail with the change, or something else holds it up for sure", async () => {
    const fails = await runOnly({ ...small, "change_set:T-0": [asText(ONE_CHANGE), note(1), note(2)] as ScriptedReply[], "review:T-0": [no(letters)], "review:T-1": [approve] }, undefined, { trial: true, limits: { trialRounds: 0, reviewRounds: 1 } });
    expect(asked(fails.result.events)).toEqual([]);
    expect(prompts(fails.provider, "reviewer").some((prompt) => prompt.includes(LAST))).toBe(false);
    // Nor where they fail for its own test files, and its reviewer is to say which is wrong.
    const itsOwn = await runOnly({ ...small, "change_set:T-0": [ownFails], "review:T-0": [no(letters)], "review:T-1": [approve] }, undefined, { trial: true, limits: { trialRounds: 0, reviewRounds: 0 } });
    expect(prompts(itsOwn.provider, "reviewer")).toHaveLength(1);
    expect(prompts(itsOwn.provider, "reviewer")[0]).not.toContain(LAST);
    const loose = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "test/cart.test.js", find: "assert.equal(total([{ price: 250, quantity: 2 }, { price: 100, quantity: 1 }]), 600);", replace: "assert.ok(total([{ price: 250, quantity: 2 }]));" }] };
    const loosened = { severity: "major", file: "test/cart.test.js:6", comment: "The project's test no longer says 600.", about: "old_tests", shows: "total could leave the last item out with every test still passing" };
    const old = await runOnly({ ...small, "change_set:T-0": [loose, loose, note(1), note(2)] as ScriptedReply[], "review:T-0": [no(loosened, letters)], "review:T-1": [approve] }, undefined, { limits });
    expect(asked(old.result.events)).toEqual([]);
    expect(ofType(old.result.events, "handed.over")).toHaveLength(1);
  });
});

describe("a run that is continued with more rounds than it had", () => {
  // What the shop's tests would say, read off its files.
  const tests: Tests = async (workspace: Workspace) => {
    const right = (await workspace.read("src/discount.js"))?.includes("0.2") !== true;
    return { exitCode: right ? 0 : 1, outputTail: right ? "ok" : "not ok - SAVE10 takes ten percent off" };
  };
  it("keeps the work that was let through when none was left, and gives the rounds to what ended it", async () => {
    const twenty = { ...ONE_CHANGE, files: ONE_CHANGE.files.map((file) => (file.path === "src/discount.js" ? { ...file, content: file.content.replace("0.1", "0.2") } : file)) };
    const ten = { taskId: "T-0", summary: "Ten percent.", edits: [{ path: "src/discount.js", find: "0.2", replace: "0.1" }] };
    const job: Scenario = {
      request: { title: "Add discount codes", body: "total should accept a discount code. SAVE10 takes 10% off." },
      workspace: shop,
      tests,
      config: { developers: 2, testCommand: "node --test", models: { fast: "f", strong: "s" }, team: "sized", trial: false, commands: false, limits: { reviewRounds: 1 } },
      // Let through at the last with a remark. Its tests fail then, and its reviewer turns down what is made of that, twice, and says at the last what it goes against.
      script: () => ({ "change_set:T-0": [twenty, note(1), ten, note(2), anyLetters], "review:T-0": [no(unknown), no(unknown), no(unknown), no(letters), no(letters), no({ ...letters, against: "request", asked: "total should accept a discount code" }), approve] }),
    };
    const at = { workspace: await shop(), log: [] as RunEvent[] };
    const before = await snapshotWorkspace(at.workspace);
    const first = await live(job, { ...at, before });
    expect(first.result).toMatchObject({ status: "escalated", reason: "the change was still not approved after 1 rework round(s)" });
    expect(passed(at.log)).toEqual([false, true, false, false]);

    const on = await live(job, { ...at, before, resume: true });
    expect(on.result.reason).toBeUndefined();
    expect(on.result.status).toBe("succeeded");
    // Nothing that was done is done again: one more change, one more look, and one more landing.
    expect(passed(at.log)).toEqual([false, true, false, false, true]);
    expect(ofType(at.log, "files.written")).toHaveLength(2);
    expect(ofType(at.log, "artifact.accepted").map((event) => event.kind)).toEqual(["change_set", "review", "change_set", "review", "change_set", "review", "change_set", "review", "change_set", "review"]);
  });

  it("is held to what its owner has told the team since, as to the request itself", async () => {
    const words = "A code that is not known has to throw an error.";
    const throws = { severity: "major", file: "src/discount.js", comment: "An unknown code throws nothing.", about: "code", shows: "total(items, 'NOPE') gives the full price, and should throw", against: "request", asked: words };
    const job: Scenario = {
      request: { title: "Add discount codes", body: "total should accept a discount code. SAVE10 takes 10% off." },
      workspace: shop,
      tests,
      config: { developers: 2, testCommand: "node --test", models: { fast: "f", strong: "s" }, team: "short", trial: false, commands: false, limits: { reviewRounds: 0 } },
      script: () => ({ ...smallShopScript(), "change_set:T-1": [{ ...((smallShopScript()["change_set:T-1"] ?? [])[0] as object) }, { ...note(1), taskId: "T-1" }, { ...note(2), taskId: "T-1" }], "review:T-1": [no({ ...letters, against: "request", asked: "total should accept a discount code" }), no(throws)] }) as Record<string, ScriptedReply[]>,
    };
    const ended = async (said: string) => {
      const at = { workspace: await shop(), log: [] as RunEvent[] };
      const before = await snapshotWorkspace(at.workspace);
      expect((await live(job, { ...at, before })).result).toMatchObject({ status: "escalated", reason: "T-1 was still not approved after 0 rework round(s)" });
      const on = await live(job, { ...at, before, resume: true }, { resume: { events: [...at.log], before, by: "you", note: said } });
      return [on.result.status, asked(at.log).length, on.provider.requests.filter((request) => request.role === "reviewer").at(-1)?.prompt.includes(said)];
    };
    expect(await ended(words)).toEqual(["escalated", 0, true]);
    // What nobody has said is no more asked for than before.
    expect(await ended("Take your time.")).toEqual(["succeeded", 1, true]);
  });

  it("lets a criterion go once, wherever it is cut, and holds nobody to it after that either", async () => {
    const script = shopScript();
    const prd = (script["prd"] ?? [])[0] as { acceptanceCriteria: object[] };
    const change = (script["change_set:T-1"] ?? [])[0] as { files: { path: string; content: string }[] };
    const beyond = { severity: "major", file: "src/discount.js", comment: "AC-3 is not met.", about: "code", shows: "total(items, 'NOPE') prints nothing", against: "neither" };
    const [{ tasks: [one, two] }] = script["task_plan"] as unknown as [{ tasks: [object, object] }];
    const job: Scenario = {
      request: { title: "Add discount codes", body: "total should accept a discount code. SAVE10 takes 10% off." },
      workspace: shop,
      tests,
      config: { developers: 2, testCommand: "node --test", models: { fast: "f", strong: "s" }, team: "whole", trial: false, commands: false, limits: { reviewRounds: 1 } },
      script: () =>
        ({
          ...script,
          prd: [{ ...prd, acceptanceCriteria: [...prd.acceptanceCriteria, { id: "AC-3", statement: "total with an unknown code logs the code." }] }],
          task_plan: [{ tasks: [{ ...one, criteria: ["AC-1", "AC-2", "AC-3"] }, two] }],
          // Its tests fail once it has landed, and what is made of it is approved with no word on the criterion that was let go.
          "change_set:T-1": [{ ...change, files: change.files.map((file) => ({ ...file, content: file.content.replace("0.1", "0.2") })) }, { ...note(1), taskId: "T-1" }, { taskId: "T-1", summary: "Ten percent.", edits: [{ path: "src/discount.js", find: "0.2", replace: "0.1" }] }],
          "review:T-1": [no(beyond), no(beyond), approve],
          "review:T-2": [approve],
          defect_report: [{ defects: [{ owner: "T-1", description: "SAVE10 takes twenty percent off, and should take ten." }] }],
        }) as Record<string, ScriptedReply[]>,
    };
    const log = await endsAsItWouldHave(job);
    expect(reviews(log).map(([, detail]) => String(detail).includes("and without AC-3"))).toEqual([false, true, false, false]);
    expect(ends(log)).toMatchObject({ status: "succeeded", remarks: 1 });
  });
});
