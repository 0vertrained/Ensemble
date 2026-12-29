/**
 * Tests that come with a change, run on the code as it was before it. There they must not pass: one that does would not
 * notice if the change were taken out again. The replies are scripted. The files, the tests, the copies and the log are real.
 */
import { access } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { snapshotWorkspace, type RunEvent, type ScriptedProvider, type ScriptedReply, type Workspace } from "../src/index.js";
import { endsAsItWouldHave, live, type Scenario, type Tests } from "./cuts.js";
import { cents, eurosScript } from "./euros.js";
import { tempWorkspace } from "./helpers.js";
import { CART, CART_EDITS, CART_TEST, CART_WITH_DISCOUNT, DISCOUNT_TESTS, ONE_CHANGE, runOnly, runShop, shop, shopScript, smallShopScript } from "./shop.js";

const there = (target: string): Promise<boolean> =>
  access(target).then(
    () => true,
    () => false,
  );
const ofType = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T) => events.filter((event): event is Extract<RunEvent, { type: T }> => event.type === type);
const prompts = (provider: ScriptedProvider, role: string): string[] => provider.requests.filter((request) => request.role === role).map((request) => request.prompt);
const approve = { verdict: "approve", findings: [] };

const OWN = "test/discount.test.js";
/** A test that reads well and holds nothing: it works out by itself what it takes the code to give. */
const HOLLOW = `import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { total } from "../src/cart.js";\n\ntest("SAVE10 takes ten percent off", () => {\n  const full = total([{ price: 1000, quantity: 1 }]);\n  assert.equal(full - full * 0.1, 900);\n});\n`;
const hollow = { ...ONE_CHANGE, files: [ONE_CHANGE.files[0], { path: OWN, content: HOLLOW }] } as { taskId: string; summary: string; files: { path: string; content: string }[]; edits: object[] };
const solid = { taskId: "T-0", summary: "The tests ask for the code by its name.", files: [{ path: OWN, content: DISCOUNT_TESTS }] };
/** The same test first where the test command does not look, and then where it does. */
const AWAY = "test/codes/discount.test.js";
const apart = {
  away: { ...hollow, files: [hollow.files[0], { path: AWAY, content: HOLLOW.replace("../src/", "../../src/") }] } as ScriptedReply,
  home: { taskId: "T-0", summary: "Where the others are.", files: [{ path: OWN, content: HOLLOW }], deletes: [AWAY] } as ScriptedReply,
};
const stays = { taskId: "T-0", summary: "It is only laid out in another way, so there is nothing to hold." };
const NOTHING = { files: [OWN], passes: true };
const SAID = `The tests that this work brings in ${OWN} pass without it as well.`;
const HELD = `At least one of the tests that this work brings in ${OWN} fails without it, as it should be.`;
const BACK = "The harness then put the code back as it was before the change, kept the change's tests, and ran all of them once more.";
const REST = "What they printed there is shown, from the end: one of the change's tests that passes there as well holds nothing of it.";
const config = { trial: true };

/** The same workspace, keeping what is run on it or on a copy. */
const counting = (real: Workspace, ran: Parameters<Workspace["run"]>[]): Workspace =>
  new Proxy(real, {
    get(target, key) {
      if (key === "copyTo") return async (...to: Parameters<Workspace["copyTo"]>) => counting(await target.copyTo(...to), ran);
      if (key === "run") return async (...what: Parameters<Workspace["run"]>) => (ran.push(what), target.run(...what));
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? (value as (...of: unknown[]) => unknown).bind(target) : value;
    },
  });

describe("a change whose tests hold something of it", () => {
  it("goes on to its reviewer, which is told so and shown what they printed without it, and so is its owner", async () => {
    const ran: Parameters<Workspace["run"]>[] = [];
    const { result, provider } = await runOnly({ "change_set:T-0": [ONE_CHANGE], "review:T-0": [approve] }, counting(await shop(), ran), { ...config, testTimeoutMs: 3_600_000 });
    expect(result.reason).toBeUndefined();
    const [trial] = ofType(result.events, "trial.ran");
    expect(trial).toMatchObject({ exitCode: 0, before: "passed", tests: { passed: 3 }, oldCode: { files: [OWN], exitCode: 1, tests: { passed: 2, failed: 1 } } });
    expect(trial).not.toHaveProperty("unrun");
    const [asked] = prompts(provider, "reviewer") as [string];
    expect(asked).toContain(`The tests pass with it. Those the project had passed before it as well. ${BACK} ${HELD} ${REST}\n\nWhat the tests printed on the code as it was before the change, from the end:\n`);
    expect(asked).toMatch(/not ok \d - SAVE10 takes ten percent off/);
    expect(asked).not.toContain("What the tests printed, from the end:");
    // The project before it, with it, without it, as it landed, and with one of its tests made to fail. What the third said is known in the end.
    expect(ran.map(([command]) => command)).toEqual(Array(5).fill("node --test"));
    // An hour is for tests that take one, and not for old code that may hang where the new does not.
    expect(ran.map(([, timeoutMs]) => timeoutMs)).toEqual([3_600_000, 3_600_000, 60_000, 3_600_000, 3_600_000]);
    const [last] = ofType(result.events, "command.ran");
    expect(last).toMatchObject({ exitCode: 0, oldCode: { files: [OWN], exitCode: 1 } });
    expect(result.pullRequest?.body).toContain(`- ${HELD} The harness ran them on the project as it was before.`);
    expect(ofType(result.events, "run.finished")[0]).not.toHaveProperty("unrun");
  });

  it("holds it as well where the old code never comes to an end with them, which takes no longer than it has to", async () => {
    const waits = CART.replace("return items.reduce", "while (items === undefined) {}\n  return items.reduce");
    const made = await shop();
    await made.write([{ path: "src/cart.js", content: waits }]);
    const mend = {
      taskId: "T-0",
      summary: "total of nothing is nothing.",
      files: [{ path: "test/nothing.test.js", content: 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { total } from "../src/cart.js";\n\ntest("nothing comes to nothing", () => assert.equal(total(), 0));\n' }],
      edits: [{ path: "src/cart.js", find: "while (items === undefined) {}", replace: "if (items === undefined) return 0;" }],
    };
    const { result, provider } = await runOnly({ "change_set:T-0": [mend], "review:T-0": [approve] }, made, { ...config, testTimeoutMs: 3_000 });
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "trial.ran")[0]).toMatchObject({ exitCode: 0, oldCode: { files: ["test/nothing.test.js"], exitCode: null, timedOut: true } });
    expect(prompts(provider, "reviewer")[0]).toContain(`fails without it, as it should be. They were stopped there, since they did not come to an end. ${REST}`);
  });

  it("holds it where they are the first that the project has, whether or not its command passes with none", async () => {
    for (const testCommand of ["node --test", "ls test && node --test"]) {
      const bare = await shop();
      await bare.remove(["test/cart.test.js"]);
      await bare.run("rmdir test", 5_000);
      const { result, provider } = await runOnly({ "change_set:T-0": [ONE_CHANGE], "review:T-0": [approve] }, bare, { ...config, testCommand });
      expect(result.reason).toBeUndefined();
      expect(ofType(result.events, "trial.ran")[0]).toMatchObject({ before: testCommand === "node --test" ? "passed" : "failed", oldCode: { files: [OWN], exitCode: 1 } });
      expect(ofType(result.events, "command.ran")[0]).toMatchObject({ oldCode: { files: [OWN] } });
      expect(prompts(provider, "reviewer")[0]).toContain("The tests pass with it. The harness found none in the project before it. The harness then");
    }
  });
});

describe("a change whose tests hold nothing of it", () => {
  it("goes back to the one agent that made it, which is told why that is no good, and lands once one of them does", async () => {
    const { result, provider } = await runOnly({ "change_set:T-0": [hollow, solid], "review:T-0": [approve] }, undefined, config);
    expect(result.reason).toBeUndefined();
    const [first, second] = ofType(result.events, "trial.ran");
    expect([first?.exitCode, first?.unrun]).toEqual([0, NOTHING]);
    expect(first).not.toHaveProperty("oldCode");
    expect(second).toMatchObject({ exitCode: 0, oldCode: { files: [OWN] } });
    expect(second).not.toHaveProperty("unrun");
    expect(ofType(result.events, "rework.requested")).toMatchObject([{ taskId: "T-0", source: "trial", round: 1, reasons: [`the tests that this work brings in ${OWN} pass without it as well`] }]);
    const told = prompts(provider, "developer")[1] ?? "";
    expect(told).toContain(`The tests pass with it. Those the project had passed before it as well. ${BACK} ${SAID}\nSo nothing would notice if your change were taken out again. Find out why your tests do not`);
    expect(told).toContain("Then change them, or add one, so that a test fails without your change and passes with it.");
    expect(told).toContain("Only where there is nothing in your change that a test could hold, leave your change as it is: send no files, edits or deletes, and say why in the summary.");
    expect(prompts(provider, "reviewer")).toHaveLength(1);
    expect(prompts(provider, "reviewer")[0]).toContain(HELD);
    expect(ofType(result.events, "run.finished")[0]).not.toHaveProperty("unrun");
  });

  it("goes back once. Where its author stands by it, its reviewer reads why, and its owner is told in the end", async () => {
    const { result, provider } = await runOnly({ "change_set:T-0": [hollow, stays], "review:T-0": [approve] }, undefined, config);
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "trial.ran").map((event) => event.unrun)).toEqual([NOTHING, NOTHING]);
    expect(ofType(result.events, "rework.requested")).toHaveLength(1);
    const [asked] = prompts(provider, "reviewer") as [string];
    expect(asked).toContain(`${SAID} They hold nothing of what is new. Its author was shown this and left the change as it is. That is a major finding about \`tests\`, unless there is nothing in the change that a test could hold.`);
    expect(ofType(result.events, "gate.evaluated").map((event) => [event.gate, event.passed])).toEqual([["review", true], ["tests", true]]);
    expect(ofType(result.events, "command.ran")[0]?.unrun).toEqual(NOTHING);
    expect(ofType(result.events, "run.finished")[0]).toMatchObject({ status: "succeeded", unrun: NOTHING });
    expect(result.pullRequest?.body).toContain(`- ${SAID} They hold nothing that is new.`);
  });

  it("goes to its reviewer with that where no round is left for what a trial found, and back again for what the reviewer makes of it", async () => {
    const no = { verdict: "request_changes", findings: [{ severity: "major", file: OWN, comment: "The test works the price out itself.", about: "tests", shows: "the code could take nothing off with every test passing" }] };
    const { result, provider } = await runOnly({ "change_set:T-0": [hollow, solid], "review:T-0": [no, approve] }, undefined, { ...config, limits: { trialRounds: 0 } });
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "rework.requested").map((event) => event.source)).toEqual(["review"]);
    expect(prompts(provider, "reviewer")[0]).toContain(`${SAID} They hold nothing of what is new. That is a major finding about \`tests\``);
    expect(prompts(provider, "reviewer")[1]).toContain(HELD);
  });

  it("goes back for each reason by itself: tests that are never run, and those that hold nothing once they are", async () => {
    const { away, home } = apart;
    const { result } = await runOnly({ "change_set:T-0": [away, home, solid], "review:T-0": [approve] }, undefined, { ...config, testCommand: "node --test test/*.test.js" });
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "trial.ran").map((event) => event.unrun)).toEqual([{ files: [AWAY] }, NOTHING, undefined]);
    expect(ofType(result.events, "rework.requested").map((event) => event.source)).toEqual(["trial", "trial"]);
  });

  it("goes back to the developer of a small job in the same way, and of a whole team its tester's tests are told of", async () => {
    const small = (smallShopScript()["change_set:T-1"] ?? []).at(-1) as { files: { path: string; content: string }[] };
    const empty = { ...small, files: small.files.map((file) => (file.path === OWN ? { ...file, content: HOLLOW } : file)) };
    const job = await runShop({ ...smallShopScript(), "change_set:T-1": [empty, { ...stays, taskId: "T-1" }] as ScriptedReply[] }, undefined, { ...config, team: "short" });
    expect(job.result.reason).toBeUndefined();
    expect(ofType(job.result.events, "rework.requested")).toMatchObject([{ taskId: "T-1", source: "trial", reasons: [expect.stringContaining("pass without it as well")] }]);
    expect(prompts(job.provider, "reviewer")[0]).toContain("Its author was shown this and left the change as it is");
    const shown = await runShop(smallShopScript(), undefined, { ...config, team: "short" });
    expect(prompts(shown.provider, "reviewer")[0]).toMatch(/What the tests printed on the code as it was before the change, from the end:\n[\s\S]*not ok \d - SAVE10/);
    expect(ofType(job.result.events, "run.finished")[0]?.unrun).toEqual(NOTHING);

    const suite = (shopScript()["test_suite"] ?? []) as [ScriptedReply, { files: object[]; covers: object[] }];
    const whole = await runShop({ test_suite: [suite[0], { ...suite[1], files: [{ path: OWN, content: HOLLOW }], covers: [{ criterion: "AC-1", test: "SAVE10 takes ten percent off" }, { criterion: "AC-2", test: "SAVE10 takes ten percent off" }] }] }, undefined, { ...config, team: "whole" });
    expect(whole.result.reason).toBeUndefined();
    // No developer of a whole team brings any, so none of its changes is held to that.
    for (const trial of ofType(whole.result.events, "trial.ran")) for (const one of ["unrun", "oldCode"]) expect(trial).not.toHaveProperty(one);
    expect(ofType(whole.result.events, "rework.requested")).toEqual([]);
    expect(ofType(whole.result.events, "command.ran")[0]?.unrun).toEqual(NOTHING);
    expect(whole.result.pullRequest?.body).toContain(`- ${SAID} They hold nothing that is new.`);
    // And where they do hold something, that is told as well.
    const good = await runShop({}, undefined, { ...config, team: "whole" });
    expect(ofType(good.result.events, "command.ran")[0]).toMatchObject({ oldCode: { files: [OWN], exitCode: 1 } });
    expect(good.result.pullRequest?.body).toContain(`- ${HELD}`);
  });
});

describe("what is said of a change's tests, and is sure", () => {
  const said = (events: readonly RunEvent[]) => ofType(events, "trial.ran").map((event) => [event.unrun, event.oldCode?.files]);
  /** What a build makes is run, and not what it is made of. `to` is where it puts that. */
  const built = async (to: string, more: { path: string; content: string }[] = []): Promise<Workspace> => {
    const made = await shop();
    const build = `import { cpSync } from "node:fs";\nfor (const dir of ["src", "test"]) cpSync(dir, \`${to}/\${dir}\`, { recursive: true });\n`;
    await made.write([{ path: "build.js", content: build }, ...more]);
    return made;
  };
  const builds = (to: string) => ({ ...config, testCommand: `node build.js && node --test ${to}/test/*.test.js` });

  it("goes by no build of the work: at the end that is there for the project as it was, and in a run that goes on", async () => {
    // They ask the new file alone, and what a build made of that is still there when the file is not.
    const alone = { path: OWN, content: 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { applyDiscount } from "../src/discount.js";\n\ntest("SAVE10 takes ten percent off", () => {\n  assert.equal(applyDiscount(1000, "SAVE10"), 900);\n});\n\ntest("an unknown code changes nothing", () => {\n  assert.equal(applyDiscount(1000, "NOPE"), 1000);\n});\n' };
    const [looks, wrote] = shopScript()["test_suite"] as [ScriptedReply, object];
    const change = { ...ONE_CHANGE, files: [ONE_CHANGE.files[0], alone] } as ScriptedReply;
    // The second keeps what it builds where nobody would look for that, under a name that .gitignore has by a pattern.
    for (const to of ["dist", "packages/shop/lib"]) {
      const made = (): Promise<Workspace> => built(to, [{ path: ".gitignore", content: "packages/*/lib/\n" }]);
      const whole = await runShop({ test_suite: [looks, { ...wrote, files: [alone] }] }, await made(), { ...builds(to), team: "whole" });
      expect(whole.result.reason).toBeUndefined();
      // The tests are never run in the project itself, so nothing is built there that somebody could take for the code as it was.
      expect(await there(path.join(whole.workspace.root, to))).toBe(false);
      expect(ofType(whole.result.events, "command.ran")[0]).toMatchObject({ exitCode: 0, oldCode: { files: [OWN], exitCode: 1 } });
      // The one agent's is known from its trial. Where the run was cut off since, it is found out once more.
      const job: Scenario = { request: { title: "Add discount codes", body: "total should accept a discount code. SAVE10 takes 10% off." }, workspace: made, config: { developers: 2, models: { fast: "f", strong: "s" }, team: "sized", commands: false, ...builds(to) }, script: () => ({ "change_set:T-0": [change] as ScriptedReply[], "review:T-0": [approve] }) };
      const at = { workspace: await made(), log: [] as RunEvent[] };
      const before = await snapshotWorkspace(at.workspace);
      await live(job, { ...at, before, killAt: 9 });
      expect(at.log.some((event) => event.type === "trial.ran") && !at.log.some((event) => event.type === "command.ran")).toBe(true);
      const { result } = await live(job, { ...at, before, resume: true });
      expect(result.pullRequest?.body).toContain(`- ${HELD}`);
    }
  }, 60_000);

  it("is that one of them fails, and not that each does: which ones, their reviewer sees", async () => {
    const more = { path: "test/receipt.test.js", content: 'import { test } from "node:test";\n\ntest("the receipt names the code", () => {});\n' };
    const { result, provider } = await runOnly({ "change_set:T-0": [{ ...ONE_CHANGE, files: [...ONE_CHANGE.files, more] }], "review:T-0": [approve] }, undefined, config);
    expect(said(result.events)).toEqual([[undefined, [OWN, more.path]]]);
    const both = `At least one of the tests that this work brings in ${OWN}, ${more.path} fails without it, as it should be.`;
    expect(prompts(provider, "reviewer")[0]).toContain(`${both} ${REST}`);
    expect(prompts(provider, "reviewer")[0]).toMatch(/not ok \d - SAVE10[\s\S]*\nok \d - the receipt names the code/);
    expect(result.pullRequest?.body).toContain(`- ${both}`);
  });

  it("is said of the new tests and of nothing else that came with them: a helper that others use, or how the project is set", async () => {
    // The helper gives its code by now, which the old total does not take. The project's own test fails there for that.
    const helped = await shop();
    const price = "export const price = (total, items) => ";
    await helped.write([{ path: "test/helpers.js", content: `${price}total(items);\n` }, { path: "test/cart.test.js", content: CART_TEST.replace('"../src/cart.js";', '"../src/cart.js";\nimport { price } from "./helpers.js";').replace("total([", "price(total, [") }]);
    const throwing = CART_EDITS.map((edit, n) => (n === 0 ? { ...edit, replace: edit.replace.replace("total(items, code) {", 'total(items, code) {\n  if (code === undefined) throw new Error("say which code, or none");') } : edit));
    const change = { ...hollow, files: [...hollow.files.slice(0, 1), { path: OWN, content: HOLLOW.replace("quantity: 1 }])", 'quantity: 1 }], "none")') }, { path: "test/helpers.js", content: `${price}(total.length === 2 ? total(items, "none") : fail("the old total"));\nconst fail = (why) => {\n  throw new Error(why);\n};\n` }], edits: throwing } as ScriptedReply;
    const before = await snapshotWorkspace(helped);
    const first = await runOnly({ "change_set:T-0": [change, stays], "review:T-0": [approve] }, helped, config);
    expect(first.result.reason).toBeUndefined();
    expect(said(first.result.events)).toEqual([[NOTHING, undefined], [NOTHING, undefined]]);
    // Where the new one asks for something of that helper that it had not, it fails for want of it, and with it there the project's own does. That is no word on the new one.
    const again = await shop();
    await again.write([...before].map(([path, content]) => ({ path, content })));
    const [code, own, helper] = (change as { files: { path: string; content: string }[] }).files as [object, object, { path: string; content: string }];
    const receipt = { path: OWN, content: 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { receipt } from "./helpers.js";\n\ntest("SAVE10 is on the receipt", () => {\n  assert.equal(receipt("SAVE10"), "with SAVE10");\n});\n' };
    const shared = await runOnly({ "change_set:T-0": [{ ...(change as object), files: [code, receipt, { ...helper, content: `${helper.content}export const receipt = (code) => \`with ${"${code}"}\`;\n` }] } as ScriptedReply], "review:T-0": [approve] }, again, config);
    expect(shared.result.reason).toBeUndefined();
    expect(said(shared.result.events)).toEqual([[undefined, undefined]]);
    expect(own).toMatchObject({ path: OWN });

    // The old code is written for another kind of module than the settings that came with the new, and does not load with those.
    const common = await shop();
    await common.write([{ path: "package.json", content: '{ "name": "shop" }\n' }, { path: "src/cart.js", content: "exports.total = () => 0;\n" }, { path: "test/cart.test.js", content: 'const { test } = require("node:test");\nconst { total } = require("../src/cart.js");\n\ntest("nothing comes to nothing", () => total([]));\n' }]);
    const AS_MODULE = "test/new.test.mjs";
    const modules = {
      taskId: "T-0",
      summary: "Modules.",
      files: [{ path: "package.json", content: '{ "name": "shop", "type": "module" }\n' }, { path: "src/cart.js", content: CART }, { path: AS_MODULE, content: 'import { test } from "node:test";\nimport cart from "../src/cart.js";\n\ntest("the cart is there", () => cart);\n'.replace("import cart", "import * as cart") }],
      deletes: ["test/cart.test.js"],
    };
    const second = await runOnly({ "change_set:T-0": [modules, stays, stays], "review:T-0": [approve, approve, approve] }, common, config);
    expect(second.result.reason).toBeUndefined();
    expect(said(second.result.events)[0]).toEqual([{ files: [AS_MODULE], passes: true }, undefined]);
  });

  it("goes by what the tests read that came with them, which they cannot do without on the old code either", async () => {
    const orders = { path: "test/fixtures/orders.json", content: '[{ "price": 1000, "quantity": 1 }]\n' };
    const reads = (says: string): { path: string; content: string } => ({
      path: OWN,
      content: `import assert from "node:assert/strict";\nimport { readFileSync } from "node:fs";\nimport { test } from "node:test";\nimport { total } from "../src/cart.js";\n\nconst orders = JSON.parse(readFileSync(new URL("./fixtures/orders.json", import.meta.url), "utf8"));\n\ntest("SAVE10 takes ten percent off", () => {\n  ${says}\n});\n`,
    });
    const change = (says: string): ScriptedReply => ({ ...ONE_CHANGE, files: [ONE_CHANGE.files[0], reads(says), orders] }) as ScriptedReply;
    const { result } = await runOnly({ "change_set:T-0": [change("assert.equal(orders.length, 1);"), { taskId: "T-0", summary: "It asks for the price.", files: [reads('assert.equal(total(orders, "SAVE10"), 900);')] }], "review:T-0": [approve] }, undefined, config);
    expect(result.reason).toBeUndefined();
    expect(said(result.events)).toEqual([[NOTHING, undefined], [undefined, [OWN]]]);
  });

  it("is nothing of tests that are not run here, for want of something or because the command does not come to them", async () => {
    const needs = `import { test } from "node:test";\n\ntest("a code from the database is taken off", { skip: process.env.DATABASE_URL === undefined ? "needs DATABASE_URL" : false }, () => {\n  throw new Error("not reached");\n});\n`;
    const one = await runOnly({ "change_set:T-0": [{ ...ONE_CHANGE, files: [ONE_CHANGE.files[0], { path: OWN, content: needs }] }], "review:T-0": [approve] }, undefined, config);
    expect(one.result.reason).toBeUndefined();
    expect(said(one.result.events)).toEqual([[undefined, undefined]]);
    // A list of files, and a program that says no number.
    const listed = await shop();
    await listed.write([{ path: "test/all.js", content: 'import "./cart.test.js";\n' }]);
    const two = await runOnly({ "change_set:T-0": [ONE_CHANGE], "review:T-0": [approve] }, listed, { ...config, testCommand: "node test/all.js > /dev/null" });
    expect(two.result.reason).toBeUndefined();
    expect(said(two.result.events)).toEqual([[undefined, undefined]]);
  });

  it("is nothing where the tests failed before, however few of them the harness finds, and it does not say that there were none", async () => {
    // Rust has them in the code, and none of its files is called a test.
    const crate = async (state: string): Promise<Workspace> => {
      const made = await tempWorkspace();
      await made.write([{ path: "src/lib.rs", content: `pub fn total() -> i64 { 0 } // ${state}\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn adds_up() {}\n}\n` }, { path: "all.sh", content: "grep -q right src/lib.rs\n" }]);
      return made;
    };
    const mends = (state: string) => ({ taskId: "T-0", summary: "It adds up.", edits: [{ path: "src/lib.rs", find: `// ${state}`, replace: "// all right" }], files: [{ path: "tests/receipt.rs", content: "#[test]\nfn names_the_code() {}\n" }] });
    for (const [state, before] of [["wrong", "failed"], ["right", "passed"]] as const) {
      const { result, provider } = await runOnly({ "change_set:T-0": [mends(state)], "review:T-0": [approve] }, await crate(state), { ...config, testCommand: "sh all.sh" });
      expect(result.reason).toBeUndefined();
      expect(ofType(result.events, "trial.ran")[0]).toMatchObject({ before, exitCode: 0 });
      expect(said(result.events)).toEqual([[undefined, undefined]]);
      expect(prompts(provider, "reviewer")[0]).toContain(before === "failed" ? "The tests were failing before the change, and pass with it." : "The tests pass with it. Those the project had passed before it as well.");
    }
    // So can any other project, and then it shows in how many are run.
    for (const [due, before] of [["0", "failed"], ["cents", "passed"]] as const) {
      const made = await tempWorkspace();
      await made.write([{ path: "src/due.mjs", content: `import assert from "node:assert/strict";\nimport { test } from "node:test";\n\nexport const due = (cents) => ${due};\n\ntest("all of it is due", () => {\n  assert.equal(due(2), 2);\n});\n` }]);
      const change = { taskId: "T-0", summary: "All of it is due.", files: [{ path: "test/due.test.mjs", content: 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { due } from "../src/due.mjs";\n\ntest("nothing is due of nothing", () => {\n  assert.equal(due(0), 0);\n});\n' }], edits: [{ path: "src/due.mjs", find: `=> ${due};`, replace: "=> cents + 0;" }] };
      const { result, provider } = await runOnly({ "change_set:T-0": [change, stays], "review:T-0": [approve] }, made, { ...config, testCommand: "node --test $(ls src/*.mjs test/*.mjs 2>/dev/null)" });
      expect(result.reason).toBeUndefined();
      expect(ofType(result.events, "trial.ran")[0]).toMatchObject({ before, exitCode: 0 });
      // Where they passed before, that the new one passes there as well can be told, as in any project.
      expect(said(result.events)[0]).toEqual([before === "failed" ? undefined : { files: ["test/due.test.mjs"], passes: true }, undefined]);
      // How many there were is in the log as well, for a run that goes on.
      expect(ofType(result.events, "trial.ran")[0]?.stood).toEqual(before === "failed" ? { passed: 0, failed: 1 } : { passed: 1, failed: 0 });
      expect(prompts(provider, "reviewer")[0]).toContain(before === "failed" ? "The tests were failing before the change, and pass with it." : "The tests pass with it. Those the project had passed before it as well.");
    }
  });

  it("leaves the program that the command names with the tests, and gives them as long as they may need", async () => {
    const own = async (): Promise<Workspace> => {
      const made = await shop();
      await made.write([{ path: "go.js", content: 'import { spawnSync } from "node:child_process";\nprocess.exit(spawnSync(process.execPath, ["--test"], { stdio: "inherit" }).status);\n' }]);
      return made;
    };
    // Without that, there is one way only to put things back, and the tests are run on the old code once.
    const ran: Parameters<Workspace["run"]>[] = [];
    const slower = (real: Workspace): Workspace =>
      new Proxy(real, {
        get(target, key) {
          if (key === "copyTo") return async (...to: Parameters<Workspace["copyTo"]>) => slower(await target.copyTo(...to));
          if (key === "run") return async (...what: Parameters<Workspace["run"]>) => (ran.push(what), { ...(await target.run(...what)), durationMs: 100_000 });
          const value: unknown = Reflect.get(target, key, target);
          return typeof value === "function" ? (value as (...of: unknown[]) => unknown).bind(target) : value;
        },
      });
    const change = { ...ONE_CHANGE, files: [...ONE_CHANGE.files, { path: "go.js", content: 'import { spawnSync } from "node:child_process";\n// The same, and a word on it.\nprocess.exit(spawnSync(process.execPath, ["--test"], { stdio: "inherit" }).status);\n' }] };
    const { result } = await runOnly({ "change_set:T-0": [change], "review:T-0": [approve] }, slower(await own()), { ...config, testCommand: "node go.js", testTimeoutMs: 3_600_000 });
    expect(result.reason).toBeUndefined();
    expect(said(result.events)).toEqual([[undefined, [OWN]]]);
    // Five times as long as they took with the change, three times: with the program as it was, as it is, and as it is without them.
    expect(ran.filter(([, timeoutMs]) => timeoutMs === 500_000)).toHaveLength(3);
  });
});

describe("a run that is stopped while the old code is looked at", () => {
  it("ends at once, however long that would hang, and looks again when it goes on", async () => {
    const waits = await shop();
    await waits.write([{ path: "src/cart.js", content: CART.replace("return items.reduce", "while (items === undefined) {}\n  return items.reduce") }]);
    const before = await snapshotWorkspace(waits);
    const mend = { taskId: "T-0", summary: "Nothing is nothing.", files: [{ path: "test/nothing.test.js", content: 'import { test } from "node:test";\nimport { total } from "../src/cart.js";\n\ntest("nothing comes to nothing", () => total());\n' }], edits: [{ path: "src/cart.js", find: "while (items === undefined) {}", replace: "if (items === undefined) return 0;" }] };
    const stop = new AbortController();
    const ran: Parameters<Workspace["run"]>[] = [];
    const watched = counting(waits, ran);
    const timer = setInterval(() => ran.length >= 3 && stop.abort(), 50);
    const began = Date.now();
    const first = await runOnly({ "change_set:T-0": [mend], "review:T-0": [approve] }, watched, config, { signal: stop.signal });
    clearInterval(timer);
    expect(first.result).toMatchObject({ status: "failed", reason: "stopped by you" });
    expect(Date.now() - began).toBeLessThan(20_000);
    // What was found before that is not in the log as if it were all there is.
    expect(ofType(first.result.events, "trial.ran")).toEqual([]);
    const on = await runOnly({ "review:T-0": [approve] }, waits, { ...config, testTimeoutMs: 3_000 }, { resume: { events: first.result.events, before, by: "you" } });
    expect(on.result.reason).toBeUndefined();
    expect(ofType(on.result.events, "trial.ran")[0]).toMatchObject({ exitCode: 0, oldCode: { timedOut: true } });
  }, 40_000);

  it("does not have it in its log at the end either that nothing was found, where that was cut short", async () => {
    // A whole team's tests are held to the old code once all of its work is there.
    const waits = await shop();
    await waits.write([{ path: "src/cart.js", content: CART.replace("return items.reduce", "while (arguments.length > 1) {}\n  return items.reduce") }]);
    const before = await snapshotWorkspace(waits);
    const script = { "change_set:T-2": [{ taskId: "T-2", summary: "total applies a code.", files: [{ path: "src/cart.js", content: CART_WITH_DISCOUNT }] }] as ScriptedReply[] };
    const stop = new AbortController();
    const ran: Parameters<Workspace["run"]>[] = [];
    // The one that hangs is the only one that takes long.
    let [seen, since] = [0, Date.now()];
    const timer = setInterval(() => {
      if (ran.length !== seen) [seen, since] = [ran.length, Date.now()];
      else if (seen > 0 && Date.now() - since > 2_500 && ran.at(-1)?.[2]?.signal !== undefined) stop.abort();
    }, 50);
    const first = await runShop(script, counting(waits, ran), { ...config, team: "whole" }, { signal: stop.signal });
    clearInterval(timer);
    expect(first.result).toMatchObject({ status: "failed", reason: "stopped by you" });
    expect(ofType(first.result.events, "files.written")).toHaveLength(3);
    expect(ofType(first.result.events, "command.ran")).toEqual([]);
    const on = await runShop(script, waits, { ...config, team: "whole", testTimeoutMs: 3_000 }, { resume: { events: first.result.events, before, by: "you" } });
    expect(on.result.reason).toBeUndefined();
    expect(ofType(on.result.events, "command.ran")[0]).toMatchObject({ exitCode: 0, oldCode: { files: [OWN], timedOut: true } });
  }, 60_000);
});

describe("a change that is not held to the old code", () => {
  const nothing = (events: readonly RunEvent[]): void => {
    for (const one of [...ofType(events, "trial.ran"), ...ofType(events, "command.ran")]) for (const key of ["unrun", "oldCode"]) expect(one).not.toHaveProperty(key);
  };

  it("is one that the tests failed before, one that no copy is made for, and one with no tests of its own", async () => {
    const failing = await shop();
    await failing.write([{ path: "test/cart.test.js", content: CART_TEST.replace("600", "601") }]);
    const mends = { ...hollow, files: [...hollow.files, { path: "test/cart.test.js", content: CART_TEST }] } as ScriptedReply;
    const mended = await runOnly({ "change_set:T-0": [mends], "review:T-0": [approve] }, failing, config);
    expect(mended.result.reason).toBeUndefined();
    expect(ofType(mended.result.events, "trial.ran")[0]).toMatchObject({ before: "failed", exitCode: 0 });
    nothing(mended.result.events);

    const without = await runOnly({ "change_set:T-0": [hollow], "review:T-0": [approve] }, undefined, { trial: false });
    expect(without.result.reason).toBeUndefined();
    nothing(without.result.events);

    const ran: Parameters<Workspace["run"]>[] = [];
    const layout = { taskId: "T-0", summary: "A comment.", edits: [{ path: "src/cart.js", find: "export function", replace: "// In cents.\nexport function" }] };
    const bare = await runOnly({ "change_set:T-0": [layout], "review:T-0": [approve] }, counting(await shop(), ran), config);
    expect(bare.result.reason).toBeUndefined();
    nothing(bare.result.events);
    expect(ran).toHaveLength(4);
  });

  it("is one of a run in which tests of the project's own were brought up to date, which are held to it in another way", async () => {
    const { result } = await runShop({ ...eurosScript() }, await cents(), { ...config, team: "whole" });
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "update.tried")).not.toEqual([]);
    nothing(result.events);
  });
});

describe("a run with such a change, cut off at any point and continued", () => {
  // What the shop's tests would say, read off its files, so that a run cut at every event starts no processes.
  const tests: Tests = async (at: Workspace) => {
    const [own = null, code = null] = await Promise.all([OWN, "src/discount.js"].map((path) => at.read(path)));
    const first = await at.read("test/cart.test.js");
    const failed = (own?.includes("NOPE") === true && code === null ? 1 : 0) + [first, own].filter((text) => text?.includes("broken on purpose") === true).length;
    const passed = (own === null ? 1 : 2) - failed;
    return { exitCode: failed, outputTail: `ℹ pass ${passed}\nℹ fail ${failed}`, tests: { passed, failed } };
  };
  const team = { developers: 2, testCommand: "node --test", models: { fast: "f", strong: "s" }, team: "sized", commands: false, ...config } as const;
  const scenario = { request: { title: "Add discount codes", body: "total should accept a discount code. SAVE10 takes 10% off." }, workspace: shop, tests, config: team };

  it("tells its reviewer and its owner what came of it before the cut", async () => {
    const job: Scenario = { ...scenario, script: () => ({ "change_set:T-0": [ONE_CHANGE] as ScriptedReply[], "review:T-0": [approve] }) };
    for (const type of ["trial.ran", "command.ran"] as const) {
      const whole = { workspace: await shop(), log: [] as RunEvent[] };
      const before = await snapshotWorkspace(whole.workspace);
      await live(job, { ...whole, before });
      const at = { workspace: await shop(), log: [] as RunEvent[], before };
      await live(job, { ...at, killAt: whole.log.findIndex((event) => event.type === type) + 1 });
      expect(at.log.at(-1)?.type).toBe(type);
      const { result, provider } = await live(job, { ...at, resume: true });
      expect(result.status).toBe("succeeded");
      if (type === "trial.ran") expect(prompts(provider, "reviewer")[0]).toContain(`${BACK} ${HELD}`);
      expect(result.pullRequest?.body).toContain(`- ${HELD}`);
    }
  });

  it("ends as it would have where it goes back twice, for one reason after the other", async () => {
    const { away, home } = apart;
    const job: Scenario = { ...scenario, script: () => ({ "change_set:T-0": [away, home, solid] as ScriptedReply[], "review:T-0": [approve] }) };
    const log = await endsAsItWouldHave(job);
    expect(ofType(log, "trial.ran").map((event) => event.unrun)).toEqual([{ files: [AWAY] }, NOTHING, undefined]);
  }, 120_000);

  it("ends as it would have, whether its author puts that right or stands by it", async () => {
    const right: Scenario = { ...scenario, script: () => ({ "change_set:T-0": [hollow, solid] as ScriptedReply[], "review:T-0": [approve] }) };
    const first = await endsAsItWouldHave(right);
    expect(ofType(first, "trial.ran").map((event) => [event.unrun, event.oldCode?.files])).toEqual([[NOTHING, undefined], [undefined, [OWN]]]);
    expect(ofType(first, "rework.requested")).toHaveLength(1);
    const stood: Scenario = { ...scenario, script: () => ({ "change_set:T-0": [hollow, stays] as ScriptedReply[], "review:T-0": [approve] }) };
    const second = await endsAsItWouldHave(stood);
    expect(ofType(second, "rework.requested")).toHaveLength(1);
    expect(ofType(second, "run.finished")[0]?.unrun).toEqual(NOTHING);
  }, 120_000);
});
