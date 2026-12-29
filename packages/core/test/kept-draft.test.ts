/**
 * A change that passed its trial and went back only for what its tests hold. Whatever comes of that, the work is not lost
 * for it: where nothing better comes, it goes on as it was. What came after it is not lost either, since a test that its
 * author wrote then may be what shows that the code is wrong. The replies are scripted. The rest is real, but where a run
 * is cut at every event.
 */
import { describe, expect, it } from "vitest";
import { snapshotWorkspace, type RunEvent, type ScriptedProvider, type ScriptedReply, type Workspace } from "../src/index.js";
import { endsAsItWouldHave, live, type Scenario, type Tests } from "./cuts.js";
import { CART_EDITS, CART_TEST, CART_WITH_DISCOUNT, DISCOUNT_TESTS, ONE_CHANGE, runOnly, runShop, shop, smallShopScript } from "./shop.js";

const isolated = (await shop()).isolated;
const ofType = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T) => events.filter((event): event is Extract<RunEvent, { type: T }> => event.type === type);
const prompts = (provider: ScriptedProvider, role: string): string[] => provider.requests.filter((request) => request.role === role).map((request) => request.prompt);
const trials = (events: readonly RunEvent[]) => ofType(events, "trial.ran").map((event) => [event.exitCode, event.unrun]);
const kept = (events: readonly RunEvent[]) => ofType(events, "draft.kept").map(({ taskId, draft, why }) => [taskId, draft, why]);
const approve = { verdict: "approve", findings: [] };
const no = (...findings: object[]): ScriptedReply => ({ verdict: "request_changes", findings });
const OWN = "test/discount.test.js";
const NOTHING = { files: [OWN], passes: true };

/** The code is right, and its test holds nothing of it. What its author sends when it is told so breaks the project's own test. */
const EMPTY = 'import { test } from "node:test";\n\ntest("SAVE10 takes ten percent off", () => {});\n';
const hollow = { ...ONE_CHANGE, files: [ONE_CHANGE.files[0], { path: OWN, content: EMPTY }] } as ScriptedReply;
/** A file that only comes with what is given up. */
const LATER = "src/later.js";
const breaks = (word: string, taskId = "T-0") => ({ taskId, summary: `Text, ${word}.`, files: [{ path: OWN, content: DISCOUNT_TESTS }, ...(taskId === "T-0" ? [{ path: LATER, content: `export const later = "${word}";\n` }] : [])], edits: [{ path: "src/cart.js", find: word === "once" ? "return applyDiscount(sum, code);" : 'return "once";', replace: `return "${word}";` }] }) as ScriptedReply;
const garbled = "I had a look, and it is fine.";
const away = { hand_over: "Its tests need a database, and I have none." };
/** What a reviewer finds: of the tests, and of the code. */
const cover = { severity: "major", file: OWN, comment: "The test holds nothing.", about: "tests", shows: "the code could take nothing off with every test passing" };
const letters = { severity: "major", file: "src/discount.js", comment: "A code in small letters is not known.", about: "code", against: "request", asked: "total should accept a discount code", shows: "total(items, 'save10') gives the full price" };
const anyLetters = (taskId = "T-0") => ({ taskId, summary: "Any letters.", edits: [{ path: "src/discount.js", find: "CODES[code]", replace: "CODES[code?.toUpperCase()]" }] }) as ScriptedReply;
const config = { trial: true, commands: false, limits: { trialRounds: 2 } };
const WHY = "what came after it failed its trial, since the project's tests passed before the change and fail with it";
const KEPT = "Its author was shown this, and nothing better came of it. It does not go back for its tests again: what you find of them is a remark for its owner.";
const BACK = `The harness went back to this draft: ${WHY}.`;
const JUDGE = "The harness went back to this draft from a later one that failed its trial, and what failed then is shown. Find out whether that is because the code is wrong, in this draft as well. If so, that is a finding about `code`, and what failed shows it.";
/** Its tests are never run, and then they are and hold nothing: that is two reasons to go back, and each has its turn. Both times nothing more comes of it. */
const nowhere = { ...ONE_CHANGE, files: [ONE_CHANGE.files[0], { path: "test/codes/discount.test.js", content: EMPTY }] } as ScriptedReply;
const found = { ...(anyLetters() as object), files: [{ path: OWN, content: EMPTY }], deletes: ["test/codes/discount.test.js"] } as ScriptedReply;
const TWICE = { "change_set:T-0": [nowhere, garbled, garbled, garbled, found, garbled, garbled, garbled], "review:T-0": [no(letters), approve] };
/** The first draft of a small job, whose test holds nothing. */
const small = (smallShopScript()["change_set:T-1"] ?? []).at(-1) as { files: { path: string }[] };
const first = { ...small, files: small.files.map((file) => (file.path === OWN ? { path: OWN, content: EMPTY } : file)) } as ScriptedReply;

describe("a change that passed, and whose author came to nothing better for its tests", () => {
  it("lands as it was, once its reviewer has read that with what came after it, and is not taken from its author for it", async () => {
    // What its reviewer finds of the tests by then is no reason to send it back once more.
    const { result, provider, workspace } = await runOnly({ "change_set:T-0": [hollow, breaks("once"), breaks("twice")], "review:T-0": [no(cover)] }, undefined, config);
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    // It is tried once more as it is then.
    expect(trials(result.events)).toEqual([[0, NOTHING], [1, undefined], [1, undefined], [0, NOTHING]]);
    expect(kept(result.events)).toEqual([["T-0", 1, WHY]]);
    expect(ofType(result.events, "handed.over")).toEqual([]);
    expect(await workspace.read("src/cart.js")).toBe(CART_WITH_DISCOUNT);
    const [read, ...more] = prompts(provider, "reviewer") as [string];
    expect(more).toEqual([]);
    expect(read).toContain(`The tests that this work brings in ${OWN} pass without it as well. They hold nothing of what is new. ${KEPT}`);
    expect(read).toContain("+  return applyDiscount(sum, code);");
    // Of what came after it, it has the tests and what they printed, and none of the code.
    expect(read).toContain(`${BACK}\n\nThe tests as they were in what came after it:\n### ${OWN} (changes to the existing file)\n`);
    expect(read).toMatch(/\n\+ {2}assert\.equal\(total\([^\n]*"SAVE10"\), 900\);[\s\S]*\n\nWhat the tests printed with that, from the end:\n[\s\S]*not ok \d - total multiplies price by quantity/);
    expect(read).not.toContain('return "twice";');
    // What it is to do with that is said where it is told its job, and not among what the run printed.
    expect(read.slice(read.indexOf("## Your job"))).toContain(JUDGE);
    // Its owner has all of it to read.
    expect(ofType(result.events, "run.finished")[0]).toMatchObject({ status: "succeeded", remarks: 1, unrun: NOTHING });
    expect(result.pullRequest?.body).toContain("The test holds nothing.");
    expect(result.pullRequest?.body).toContain(ONE_CHANGE.summary);
    expect(result.pullRequest?.body).toContain(`- The harness went back to an earlier draft, which had passed: ${WHY}. Its reviewer was shown that.`);
  });

  it("is mended where the test that its author wrote then shows that its code is wrong, which its reviewer sees and nobody else could", async () => {
    // It takes one percent off, and nothing in the project says so. The tests that would are right, and fail.
    const one = { ...ONE_CHANGE, files: [{ ...(ONE_CHANGE.files[0] as { path: string; content: string }), content: (ONE_CHANGE.files[0] as { content: string }).content.replace("0.1", "0.01") }, { path: OWN, content: EMPTY }] } as ScriptedReply;
    const asks = { taskId: "T-0", summary: "Its test asks for the price.", files: [{ path: OWN, content: DISCOUNT_TESTS }, { path: LATER, content: "export const later = 1;\n" }] } as ScriptedReply;
    const still = { taskId: "T-0", summary: "And in whole cents.", edits: [{ path: "src/discount.js", find: "return Math.round(", replace: "return Math.floor(" }] } as ScriptedReply;
    const rate = { severity: "blocker", file: "src/discount.js", comment: "SAVE10 takes one percent off.", about: "code", against: "request", asked: "SAVE10 takes 10% off", shows: "its author's own test gets 990 for 1000 and expects 900" };
    const ten = { taskId: "T-0", summary: "Ten percent.", files: [{ path: OWN, content: DISCOUNT_TESTS }], edits: [{ path: "src/discount.js", find: "0.01", replace: "0.1" }] } as ScriptedReply;
    const { result, provider, workspace } = await runOnly({ "change_set:T-0": [one, asks, still, ten], "review:T-0": [no(rate), approve] }, undefined, config);
    expect(result.reason).toBeUndefined();
    const why = `what came after it failed its trial, since the tests fail only for what the change does in its own test files (${OWN}): without that, every test passes`;
    expect(kept(result.events)).toEqual([["T-0", 1, why]]);
    const [read, again] = prompts(provider, "reviewer") as [string, string];
    expect(read).toContain(`The harness went back to this draft: ${why}.\n`);
    expect(read).toContain(JUDGE);
    expect(read).toMatch(/What the tests printed with that, from the end:\n[\s\S]*990 !== 900/);
    // The draft that puts it right is one that passes, and nothing is said any more of those before it.
    expect(again).not.toContain("The harness went back to this draft");
    expect(await workspace.read("src/discount.js")).toContain("SAVE10: 0.1 ");
    expect(await workspace.read(LATER)).toBeNull();
    expect(result.pullRequest?.body).not.toContain("went back to an earlier draft");
    expect(ofType(result.events, "run.finished")[0]).not.toHaveProperty("unrun");
  });

  it("is what its reviewer has on its desk then, with all that the tests build of it, and not the one that was tried last", async (context) => {
    if (!isolated) return context.skip();
    // The project has a build of the code as it was. Without another one, that is what a command there would run.
    const built = await shop();
    await built.write([{ path: "build.js", content: 'import { cpSync } from "node:fs";\ncpSync("src", "dist", { recursive: true });\n' }, { path: ".gitignore", content: "dist/\n" }, { path: "dist/cart.js", content: "export const total = () => 'the old build';\n" }]);
    const look = { use_tools: [{ tool: "run", command: `tail -n 3 src/cart.js; git status --short; node --input-type=module -e "import { total } from './dist/cart.js'; console.log(total([{ price: 1000, quantity: 1 }], 'SAVE10'))"` }] };
    const { result, provider } = await runOnly({ "change_set:T-0": [hollow, breaks("once"), breaks("twice")], "review:T-0": [look, approve] }, built, { ...config, commands: true, testCommand: "node build.js && node --test test/*.test.js" });
    expect(result.reason).toBeUndefined();
    expect(kept(result.events)).toHaveLength(1);
    expect(prompts(provider, "reviewer")[1]).toContain("  return applyDiscount(sum, code);\n}\n M src/cart.js\n?? src/discount.js\n?? test/discount.test.js\n900\n[exit code 0]\n");
  });

  it("does so where its author ran out of attempts, gives the job away or came to more than a job for one has, and says which", async () => {
    // The first time it gives the job away it is asked whether it means that.
    for (const [answers, why] of [
      [[garbled, garbled, garbled], "its author came to no other change that the harness could take"],
      [[away, away], "its author gave the job away after it: Its tests need a database, and I have none"],
    ] as const) {
      const stuck = await runOnly({ "change_set:T-0": [hollow, ...answers], "review:T-0": [approve] }, undefined, config);
      expect(stuck.result.reason).toBeUndefined();
      expect(kept(stuck.result.events)).toEqual([["T-0", 1, why]]);
      expect(ofType(stuck.result.events, "handed.over")).toEqual([]);
      expect(prompts(stuck.provider, "developer")).toHaveLength(1 + answers.length);
      // Nothing failed that its reviewer could judge.
      expect(prompts(stuck.provider, "reviewer")[0]).toContain(`The harness went back to this draft: ${why}.\n`);
      expect(prompts(stuck.provider, "reviewer")[0]).not.toContain(JUDGE);
      expect(stuck.result.pullRequest?.body).toContain(`which had passed: ${why}.`);
    }
    // One that ran out of them after a draft that failed has left that for its reviewer.
    const failed = await runOnly({ "change_set:T-0": [hollow, breaks("once"), garbled, garbled, garbled], "review:T-0": [approve] }, undefined, config);
    expect(kept(failed.result.events)).toEqual([["T-0", 1, "its author came to no other change that the harness could take"]]);
    expect(prompts(failed.provider, "reviewer")[0]).toMatch(/What the tests printed with that, from the end:\n[\s\S]*not ok \d - total multiplies price by quantity/);

    const long = { path: "src/long.js", content: Array.from({ length: 230 }, (_, n) => `export const c${n} = ${n};\n`).join("") };
    const large = { taskId: "T-0", summary: "All codes there may be.", files: [long] } as ScriptedReply;
    const grown = await runOnly({ "change_set:T-0": [hollow, large, large], "review:T-0": [approve] }, undefined, config);
    expect(grown.result.reason).toBeUndefined();
    expect(kept(grown.result.events)).toEqual([["T-0", 1, "what came after it has 243 lines in 3 files, tests not counted, and a job for one agent has 200 at most"]]);
    expect(await grown.workspace.read(long.path)).toBeNull();
  });

  it("is said to be gone back to for what the trial found, which may be tests that are not run any more", async () => {
    const had = await shop();
    await had.write([{ path: "package.json", content: '{ "name": "shop", "type": "module", "scripts": { "test": "node --test" } }\n' }, { path: "test/more.test.js", content: CART_TEST.replace("total multiplies", "total still multiplies") }]);
    const fewer = (which: string) => ({ taskId: "T-0", summary: `Only ${which}.`, files: [{ path: OWN, content: DISCOUNT_TESTS }], edits: [{ path: "package.json", find: which === "two" ? '"node --test"' : '"node --test test/cart.test.js test/discount.test.js"', replace: which === "two" ? '"node --test test/cart.test.js test/discount.test.js"' : '"node --test test/discount.test.js"' }] }) as ScriptedReply;
    const { result } = await runOnly({ "change_set:T-0": [hollow, fewer("two"), fewer("one")], "review:T-0": [approve] }, had, { ...config, testCommand: "npm test" });
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "trial.ran").map((event) => [event.exitCode, event.lost])).toEqual([[0, undefined], [0, true], [0, true], [0, undefined]]);
    expect(kept(result.events)).toEqual([["T-0", 1, "what came after it failed its trial, since with it, of the 2 tests the project had, none is still run"]]);
  });

  it("goes back for what is wrong with its code all the same, and is the team's in the end where that does not come right", async () => {
    const { result } = await runOnly({ "change_set:T-0": [hollow, breaks("once"), breaks("twice"), breaks("once")], "review:T-0": [no(letters)] }, undefined, config);
    expect(kept(result.events)).toHaveLength(1);
    expect(ofType(result.events, "rework.requested").map((event) => event.source)).toEqual(["trial", "trial", "review"]);
    expect(ofType(result.events, "handed.over")).toHaveLength(1);
  });

  it("is not gone back to once a later draft of its passed as well and was read: what is wrong with that one may have been wrong before", async () => {
    const better = { taskId: "T-0", summary: "Its test asks for the price.", files: [{ path: OWN, content: DISCOUNT_TESTS }] } as ScriptedReply;
    const { result, provider } = await runOnly({ "change_set:T-0": [hollow, better, breaks("once"), breaks("twice"), breaks("once")], "review:T-0": [no(letters)] }, undefined, config);
    expect(trials(result.events)).toEqual([[0, NOTHING], [0, undefined], [1, undefined], [1, undefined]]);
    expect(kept(result.events)).toEqual([]);
    // As for any change that does not come right, another begins anew.
    expect(ofType(result.events, "handed.over")).toHaveLength(1);
    expect(prompts(provider, "reviewer")).toHaveLength(1);
  });

  it("does so in a project that had no tests, whose command fails with none", async () => {
    const bare = await shop();
    await bare.remove(["test/cart.test.js"]);
    await bare.run("rmdir test", 5_000);
    // Its own test is all that can fail there, and it does.
    const { result, workspace } = await runOnly({ "change_set:T-0": [hollow, breaks("once"), breaks("twice")], "review:T-0": [approve] }, bare, { ...config, testCommand: "ls test && node --test" });
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "trial.ran").map((event) => [event.before, event.exitCode, event.unrun])).toEqual([["failed", 0, NOTHING], ["failed", 1, undefined], ["failed", 1, undefined], ["failed", 0, NOTHING]]);
    expect(kept(result.events)).toEqual([["T-0", 1, "what came after it failed its trial, since the project's tests still fail with the change"]]);
    expect(await workspace.read("src/cart.js")).toBe(CART_WITH_DISCOUNT);
  });

  it("does so on a small job, with the files as they were for whatever its developer is asked next", async () => {
    const { result, provider, workspace } = await runShop({ ...smallShopScript(), "change_set:T-1": [first, breaks("once", "T-1"), breaks("twice", "T-1"), anyLetters("T-1")], "review:T-1": [no(cover, letters), approve] }, undefined, { ...config, team: "short" });
    expect(result.reason).toBeUndefined();
    expect(kept(result.events)).toEqual([["T-1", 1, WHY]]);
    const [read, again] = prompts(provider, "reviewer") as [string, string];
    for (const said of [KEPT, BACK, JUDGE]) expect(read).toContain(said);
    // The later one has the same tests with other code, and it is no draft that the harness went back to.
    expect(again).toContain(KEPT);
    expect(again).not.toContain("The harness went back to this draft");
    // Its developer is told what was wrong with the code, and nothing of the tests.
    expect(ofType(result.events, "rework.requested").at(-1)?.reasons.join()).toContain("small letters");
    expect(await workspace.read("src/cart.js")).toBe(CART_WITH_DISCOUNT);
    expect(await workspace.read("src/discount.js")).toContain("CODES[code?.toUpperCase()]");
    expect(result.pullRequest?.body).not.toContain("went back to an earlier draft");

    // A file that only came with what was given up is not there any more, and one that was taken away before that is.
    const [look, design] = smallShopScript()["architecture"] as [ScriptedReply, { components: { files: string[] }[] }];
    const plan = { ...design, components: design.components.map((one, n) => (n === 0 ? { ...one, files: [...one.files, "src/old.js"] } : one)) };
    const had = await shop();
    await had.write([{ path: "src/old.js", content: "export const old = 1;\n" }]);
    const cart = (line: string): { path: string; content: string } => ({ path: "src/cart.js", content: `export function total(items, code) {\n  const sum = items.reduce((sum, item) => sum + item.price * item.quantity, 0);\n  ${line}\n}\n` });
    const inOne = { taskId: "T-1", summary: "In one file.", files: [cart('return code === "SAVE10" ? Math.round(sum * 0.9) : sum;'), { path: OWN, content: EMPTY }], deletes: ["src/old.js"] } as ScriptedReply;
    const given = (word: string): ScriptedReply => ({ taskId: "T-1", summary: "Text.", files: [cart(`return "${word}";`), { path: "src/discount.js", content: `export const word = "${word}";\n` }, { path: "src/old.js", content: "export const old = 2;\n" }] });
    const small = { taskId: "T-1", summary: "Any letters.", edits: [{ path: "src/cart.js", find: 'code === "SAVE10"', replace: 'code?.toUpperCase() === "SAVE10"' }] };
    const files = await runShop({ ...smallShopScript(), architecture: [look, plan], "change_set:T-1": [inOne, given("once"), given("twice"), small], "review:T-1": [no({ ...letters, file: "src/cart.js" }), approve] }, had, { ...config, team: "short" });
    expect(files.result.reason).toBeUndefined();
    expect(kept(files.result.events)).toHaveLength(1);
    expect(await files.workspace.read("src/cart.js")).toBe(cart('return code?.toUpperCase() === "SAVE10" ? Math.round(sum * 0.9) : sum;').content);
    for (const path of ["src/discount.js", "src/old.js"]) expect(await files.workspace.read(path)).toBeNull();

    // What its reviewer finds of the tests alone holds it up no more, with rounds left.
    const alone = await runShop({ ...smallShopScript(), "change_set:T-1": [first, breaks("once", "T-1"), breaks("twice", "T-1")], "review:T-1": [no(cover)] }, undefined, { ...config, team: "short" });
    expect(alone.result.reason).toBeUndefined();
    expect(prompts(alone.provider, "reviewer")).toHaveLength(1);
    expect(alone.result.pullRequest?.body).toContain(`- The harness went back to an earlier draft of T-1, which had passed: ${WHY}. Its reviewer was shown that.`);

    // Nor is that one gone back to once a later draft was read that passed. What fails then is for the reviewer to judge, as ever.
    const better = { taskId: "T-1", summary: "Its test asks for the price.", files: [{ path: OWN, content: DISCOUNT_TESTS }] };
    const later = await runShop({ ...smallShopScript(), "change_set:T-1": [first, better, breaks("once", "T-1"), breaks("twice", "T-1")], "review:T-1": [no(letters), no(letters)] }, undefined, { ...config, team: "short", limits: { trialRounds: 2, reviewRounds: 1 } });
    expect(later.result.reason).toContain("T-1 was still not approved");
    expect(kept(later.result.events)).toEqual([]);
    expect(prompts(later.provider, "reviewer")).toHaveLength(2);

    // With no tests in the project before, and a command that fails for that, its own that fail are its own doing.
    const bare = await shop();
    await bare.remove(["test/cart.test.js"]);
    await bare.run("rmdir test", 5_000);
    const none = await runShop({ ...smallShopScript(), "change_set:T-1": [first, breaks("once", "T-1"), breaks("twice", "T-1")], "review:T-1": [approve] }, bare, { ...config, team: "short", testCommand: "ls test && node --test" });
    expect(none.result.reason).toBeUndefined();
    expect(kept(none.result.events)).toHaveLength(1);
  });

  it("is counted as one more draft, so that whoever goes back to a later one means the same as whoever reads of it", async () => {
    const { result } = await runOnly(TWICE, undefined, { ...config, testCommand: "node --test test/*.test.js" });
    expect(result.reason).toBeUndefined();
    expect(kept(result.events).map(([, draft]) => draft)).toEqual([1, 3]);
    expect(result.pullRequest?.body.match(/went back to an earlier draft/g)).toHaveLength(1);
  });
});

describe("a change whose author stands by what fails, after one that passed", () => {
  /** It gives text where no code is given, as was asked for, and the project's test is out of date with that. */
  const TEXT = "code === undefined ? String(sum) : applyDiscount(sum, code)";
  const text = (taskId = "T-0") => ({ taskId, summary: "A price without a code is text, as was asked for.", files: [{ path: OWN, content: DISCOUNT_TESTS }], edits: [{ path: "src/cart.js", find: "applyDiscount(sum, code)", replace: TEXT }] }) as ScriptedReply;
  const says = (taskId = "T-0") => ({ taskId, summary: "The project's test is what is out of date: a price without a code is text now." });

  it("has its reviewer judge that one", async () => {
    // There would be a round left for it.
    for (const team of ["sized", "short"] as const) {
      const taskId = team === "sized" ? "T-0" : "T-1";
      const drafts = { [`change_set:${taskId}`]: [team === "sized" ? hollow : first, text(taskId), says(taskId)] };
      const { result, provider } = await (team === "sized" ? runOnly({ ...drafts, "review:T-0": [approve] }, undefined, { ...config, limits: { trialRounds: 3 } }) : runShop({ ...smallShopScript(), ...drafts, "review:T-1": [approve] }, undefined, { ...config, team, limits: { trialRounds: 3, testRounds: 0 } }));
      expect(kept(result.events)).toEqual([]);
      const read = prompts(provider, "reviewer")[0] as string;
      expect(read).toContain(`+  return ${TEXT};`);
      expect(read).toContain("was shown this and sent the same change again");
      // What its author says of itself is not put in front of the reviewer.
      expect(read).not.toContain("a price without a code is text now");
    }
  });

  it("goes on as the one that passed where its reviewer turns the later one down for good, rather than being lost", async () => {
    const wrong = { severity: "blocker", file: "src/cart.js", comment: "Nobody asked for text.", about: "code", against: "request", asked: "total should accept a discount code", shows: "total([]) gives '0', and the project's test says 0" };
    for (const team of ["sized", "short"] as const) {
      const taskId = team === "sized" ? "T-0" : "T-1";
      const script = { [`change_set:${taskId}`]: [team === "sized" ? hollow : first, text(taskId), says(taskId)], [`review:${taskId}`]: [no(wrong), approve] };
      const one = { ...config, limits: { trialRounds: 3, reviewRounds: 0 } };
      const { result, provider, workspace } = await (team === "sized" ? runOnly(script, undefined, one) : runShop({ ...smallShopScript(), ...script }, undefined, { ...one, team }));
      expect(result.reason).toBeUndefined();
      expect(kept(result.events)).toEqual([[taskId, 1, "its reviewer turned down what came after it"]]);
      expect(ofType(result.events, "handed.over")).toEqual([]);
      expect(prompts(provider, "reviewer")[1]).toContain("The harness went back to this draft: its reviewer turned down what came after it.\n\nThe tests as they were in what came after it:\n");
      expect(await workspace.read("src/cart.js")).toBe(CART_WITH_DISCOUNT);
    }
    // Where it turns that one down as well, that is the end of it.
    const lost = await runShop({ ...smallShopScript(), "change_set:T-1": [first, text("T-1"), says("T-1")], "review:T-1": [no(wrong), no(letters)] }, undefined, { ...config, team: "short", limits: { trialRounds: 3, reviewRounds: 0 } });
    expect(lost.result.reason).toContain("T-1 was still not approved");
    expect(kept(lost.result.events)).toHaveLength(1);
  });
});

describe("a run with such a change, cut off at any point and continued", () => {
  // What the shop's tests would say, read off its files.
  const tests: Tests = async (at: Workspace) => {
    const [cart = "", own = null, had = "", code = null] = await Promise.all(["src/cart.js", OWN, "test/cart.test.js", "src/discount.js"].map((path) => at.read(path)));
    const text = /return "(?:once|twice)";/.test(cart ?? "");
    const failed = (text ? 1 : 0) + (own?.includes("NOPE") === true && (code === null || text) ? 1 : 0) + [had, own].filter((one) => one?.includes("broken on purpose") === true).length;
    return { exitCode: failed > 0 ? 1 : 0, outputTail: `ℹ fail ${failed}`, tests: { passed: (own === null ? 1 : 2) - Math.min(failed, own === null ? 1 : 2), failed } };
  };
  const scenario = { request: { title: "Add discount codes", body: "total should accept a discount code. SAVE10 takes 10% off." }, workspace: shop, tests, config: { developers: 2, testCommand: "node --test", models: { fast: "f", strong: "s" }, team: "sized", ...config } as const };

  it("ends as it would have, on the draft that passed", async () => {
    const job: Scenario = { ...scenario, script: () => ({ "change_set:T-0": [hollow, breaks("once"), breaks("twice")] as ScriptedReply[], "review:T-0": [approve] }) };
    expect(kept(await endsAsItWouldHave(job))).toEqual([["T-0", 1, WHY]]);
    // And with nothing more from its author, whose turn is not begun once more after that, and whose reason is told as it was.
    for (const answers of [["no", "no", "no"], [away, away]] as ScriptedReply[][]) {
      const stuck: Scenario = { ...scenario, script: () => ({ "change_set:T-0": [hollow, ...answers], "review:T-0": [approve] }) };
      expect(kept(await endsAsItWouldHave(stuck))).toHaveLength(1);
    }
  }, 120_000);

  it("does so where its author sends more after that, which is not taken for what it had not come to before", async () => {
    // It came to nothing the first time, its reviewer asked for something, and that came.
    const job: Scenario = { ...scenario, script: () => ({ "change_set:T-0": ["no", "no", "no"].reduce<ScriptedReply[]>((all, one) => [...all, one], [hollow]).concat([anyLetters()]), "review:T-0": [no(letters), approve] }) };
    const log = await endsAsItWouldHave(job);
    expect(kept(log)).toHaveLength(1);
    expect(ofType(log, "artifact.accepted").filter((event) => event.kind === "change_set")).toHaveLength(2);
  }, 120_000);

  it("does so where the harness went back twice", async () => {
    const job: Scenario = { ...scenario, config: { ...scenario.config, testCommand: "node --test test/*.test.js" }, script: () => TWICE };
    expect(kept(await endsAsItWouldHave(job)).map(([, draft]) => draft)).toEqual([1, 3]);
  }, 120_000);

  it("does so where its reviewer turned the later one down, on a small job", async () => {
    const stays = { taskId: "T-1", summary: "The project's test is what is wrong." };
    const job: Scenario = {
      ...scenario,
      config: { ...scenario.config, team: "short", limits: { trialRounds: 3, reviewRounds: 0 } },
      script: () => ({ ...smallShopScript(), "change_set:T-1": [first, breaks("once", "T-1"), stays], "review:T-1": [no({ ...letters, file: "src/cart.js" }), approve] }) as Record<string, ScriptedReply[]>,
    };
    expect(kept(await endsAsItWouldHave(job))).toEqual([["T-1", 1, "its reviewer turned down what came after it"]]);
  }, 120_000);

  it("goes as its log says it went, where that is of a version that had its reviewer read the later draft", async () => {
    // A small job, whose reviewer let through what failed.
    const job: Scenario = { ...scenario, config: { ...scenario.config, team: "short" }, script: () => ({ ...smallShopScript(), "change_set:T-1": [first, breaks("once", "T-1"), breaks("twice", "T-1")], "review:T-1": [approve] }) };
    const at = { workspace: await shop(), log: [] as RunEvent[] };
    const before = await snapshotWorkspace(at.workspace);
    await live(job, { ...at, before });
    const review = at.log.findIndex((event) => event.type === "artifact.accepted" && event.kind === "review");
    const went = at.log.findIndex((event) => event.type === "draft.kept");
    // That one had no draft to go back to, and so tried none once more.
    const old = at.log.slice(0, review + 1).filter((event, n) => n < went || (event.type !== "draft.kept" && event.type !== "trial.ran")).map((event, n) => ({ ...event, seq: n + 1 }));
    const workspace = await shop();
    const { result } = await live(job, { workspace, log: old, before, resume: true });
    expect(kept(result.events)).toEqual([]);
    // Its tests fail on what landed, as they would have then.
    expect(ofType(result.events, "files.written").length).toBeGreaterThan(0);
    expect(ofType(result.events, "command.ran")[0]).toMatchObject({ exitCode: 1 });
  });
});
