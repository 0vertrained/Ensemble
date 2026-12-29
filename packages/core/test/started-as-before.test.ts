/**
 * Work that has a project's tests started another way than before it. A change that cut `npm test` down to its own
 * test, and broke the project's, once passed every check there was. Now the tests the project had are run as they were
 * started too, and whoever writes, reads or takes the work is told. The replies are scripted. The files, the commands,
 * the tests and the log are real.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { projectRun, type RunEvent, type ScriptedProvider, type ScriptedReply, type Workspace } from "../src/index.js";
import { CART_EDITS as IN_EUROS, cents, COUNT, eurosScript, OUTDATED, runEuros, UPDATE } from "./euros.js";
import { counting, heldUp, uncounted } from "./helpers.js";
import { CART_EDITS, CART_TEST, DISCOUNT_TESTS, ONE_CHANGE, runOnly, runShop, shop, shopScript, smallShopScript } from "./shop.js";

const ofType = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T) => events.filter((event): event is Extract<RunEvent, { type: T }> => event.type === type);
const prompts = (provider: ScriptedProvider, role: string, subject = "T-0"): string[] => provider.requests.filter((request) => request.role === role && request.subject === subject).map((request) => request.prompt);
const approve = { verdict: "approve", findings: [] };
const no = (...findings: object[]): ScriptedReply => ({ verdict: "request_changes", findings });
const asked = (events: readonly RunEvent[]): string[] => ofType(events, "artifact.rejected").filter((event) => event.kind === "review").flatMap((event) => event.errors);
const back = (events: readonly RunEvent[]): string[] => ofType(events, "rework.requested").map((event) => event.source);

const PACKAGE = '{\n  "name": "shop",\n  "type": "module",\n  "scripts": { "test": "node --test" }\n}\n';
/** The shop, with a test script of its own. */
async function counted(test = "node --test"): Promise<Workspace> {
  const workspace = await shop();
  await workspace.write([{ path: "package.json", content: PACKAGE.replace("node --test", test) }]);
  return workspace;
}
/** The same with a test runner that does not say how many tests it ran, so that only what is altered can tell. */
const scripted = async (test?: string): Promise<Workspace> => uncounted(await counted(test));
const starts = (now: string) => ({ path: "package.json", find: '"node --test"', replace: JSON.stringify(now) });
const ONLY_ITS_OWN = "node --test test/discount.test.js";
/** total gives text without a code, which the project's own test does not take, and the script leaves that test out. */
const TEXT = "code === undefined ? String(sum) : applyDiscount(sum, code)";
const breaks = { ...ONE_CHANGE, edits: [...CART_EDITS.slice(0, 2), { path: "src/cart.js", find: "quantity, 0);\n", replace: `quantity, 0);\n  return ${TEXT};\n` }, starts(ONLY_ITS_OWN)] };
const again = { taskId: "T-0", summary: "The project's own test is out of date.", files: [ONE_CHANGE.files[0]] } as ScriptedReply;
const mended = {
  taskId: "T-0",
  summary: "A number again, and the script as it was.",
  edits: [{ path: "src/cart.js", find: TEXT, replace: "applyDiscount(sum, code)" }, { path: "package.json", find: JSON.stringify(ONLY_ITS_OWN), replace: '"node --test"' }],
};
const config = { trial: true, commands: false, testCommand: "npm test" };
const SAID = "package.json had `test: node --test`, and has `test: node --test test/discount.test.js` now";
const ASKED = "With this change the tests the project had fail once they are started as they were before the work, and if you let it through it lands all the same.";

describe.concurrent("a change with which the project's tests pass only as it has them started", () => {
  it("goes back to its author with what they print as they were started before", async () => {
    const { result, provider, workspace } = await runOnly({ "change_set:T-0": [breaks, mended], "review:T-0": [approve] }, await scripted(), config);
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    const [first, second] = ofType(result.events, "trial.ran");
    expect(first).toMatchObject({ exitCode: 0, before: "passed", start: [{ path: "package.json", said: SAID.slice("package.json ".length) }], oldStart: { exitCode: 1, timedOut: false } });
    expect(second).toMatchObject({ exitCode: 0 });
    expect(second).not.toHaveProperty("start");
    expect(second).not.toHaveProperty("oldStart");
    expect(ofType(result.events, "rework.requested")).toMatchObject([{ source: "trial", round: 1, reasons: ["the project's tests fail with it once they are started as before (package.json)"] }]);
    const told = prompts(provider, "developer")[1] ?? "";
    expect(told).toContain(`The tests pass with it. Those the project had passed before it as well. The change has the project's tests started another way than before: ${SAID}. So the harness put that back as it was, left the tests out that came with the work, and ran the others once more on another copy: they fail.`);
    expect(told).toContain("The tests the project had have to pass started as they were. Put back what your change alters of that, and make your code pass them. Only where what you were asked for cannot be done with the tests started as before, or changes what fails, leave your change as it is: send no files, edits or deletes, and say why in the summary.");
    // What they printed is of the run that failed, and not of the one that passed.
    expect(told).toContain("total multiplies price by quantity");
    // The reviewer reads a change that starts them as before, and is told nothing of this.
    expect(prompts(provider, "reviewer")).toHaveLength(1);
    expect(prompts(provider, "reviewer")[0]).not.toContain("started another way");
    expect(await workspace.read("package.json")).toBe(PACKAGE);
    expect(ofType(result.events, "run.finished")[0]).not.toHaveProperty("start");
    expect(result.pullRequest?.body).not.toContain("started");
    // Whoever counts trials counts it as one that a change failed.
    expect(projectRun(result.events)).toMatchObject({ trials: { made: 2, failed: 1 }, testRuns: [{ passed: true }] });
  });

  it("goes back as well where what it alters is only named by a script that it leaves alone", async () => {
    const workspace = await scripted("sh scripts/test.sh");
    await workspace.write([{ path: "scripts/test.sh", content: "node --test\n" }]);
    const cut = { ...ONE_CHANGE, edits: [...breaks.edits.slice(0, 3), { path: "scripts/test.sh", find: "node --test", replace: ONLY_ITS_OWN }] };
    const put = { taskId: "T-0", summary: "As it was.", edits: [{ path: "src/cart.js", find: TEXT, replace: "applyDiscount(sum, code)" }, { path: "scripts/test.sh", find: ONLY_ITS_OWN, replace: "node --test" }] };
    const { result } = await runOnly({ "change_set:T-0": [cut, put], "review:T-0": [approve] }, workspace, config);
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "trial.ran")).toMatchObject([{ exitCode: 0, start: [{ path: "scripts/test.sh", said: "had `node --test`, and has `node --test test/discount.test.js` now" }], oldStart: { exitCode: 1 } }, { exitCode: 0 }]);
  });

  it("is put to its reviewer where its author stands by it, and does not land because nobody said anything of it", async () => {
    const old = { severity: "major", file: "package.json", comment: "The project's own test is left out, and the request does not ask for that.", about: "old_tests", shows: "npm test runs one file of two" };
    const { result, provider } = await runOnly({ "change_set:T-0": [breaks, again, mended], "review:T-0": [approve, no(old), approve] }, await scripted(), config);
    expect(result.reason).toBeUndefined();
    const [first, second] = prompts(provider, "reviewer") as [string, string];
    expect(first).toContain(`${SAID}. So the harness put that back as it was, left the tests out that came with the work, and ran the others once more on another copy: they fail. Its author was shown this and sent the same change again`);
    expect(first).toContain("A test the project had that is no longer run for it, or that fails once it is started as before, is a major finding about `old_tests`, unless the request calls for that.");
    expect(first).toContain("total multiplies price by quantity");
    expect(asked(result.events)).toEqual([expect.stringContaining(ASKED)]);
    expect(second).toContain("That is right only where what was asked for calls for it");
    expect(back(result.events)).toEqual(["trial", "review"]);
    expect(ofType(result.events, "run.finished")[0]).not.toHaveProperty("start");
  });

  it("lands where the request asks for it, which its reviewer says once more, and whoever takes the work is told", async () => {
    const request = { title: "Only the tests of discounts", body: "total gives text where there is no code, and npm test runs the tests of discounts alone. SAVE10 takes 10% off." };
    const { result, workspace } = await runOnly({ "change_set:T-0": [breaks, again], "review:T-0": [approve, approve] }, await scripted(), config, { request });
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    expect(asked(result.events)).toHaveLength(1);
    expect(ofType(result.events, "gate.evaluated").filter((event) => event.gate === "review")).toMatchObject([{ passed: true, detail: "approved, though the tests the project had fail as they were started before the work" }]);
    expect(await workspace.read("package.json")).toContain(ONLY_ITS_OWN);
    // From then on that is how they are started: nothing of it is tried again, or held against the work, until its owner is told.
    expect(ofType(result.events, "command.ran")).toMatchObject([{ exitCode: 0 }]);
    expect(ofType(result.events, "command.ran")[0]).not.toHaveProperty("start");
    expect(ofType(result.events, "gate.evaluated").filter((event) => event.gate === "tests")).toMatchObject([{ passed: true, detail: "exit code 0" }]);
    expect(result.testReport).toMatchObject({ passed: true, exitCode: 0 });
    expect(ofType(result.events, "run.finished")).toMatchObject([{ status: "succeeded", start: { altered: [{ path: "package.json", said: SAID.slice("package.json ".length) }], before: "failed" } }]);
    expect(result.pullRequest?.body).toContain(
      `## How the project's tests are started now\nThis work has the project's tests started another way than before. Check that no test you count on is left out.\n- ${SAID}.\n\nStarted as they were before, some of them fail. The reviewer was shown that and let it through.`,
    );
  });

  it("is its reviewer's to judge, and is given up where that goes on holding it: the job is not taken from its author for how the tests are started", async () => {
    const old = { severity: "major", file: "package.json", comment: "Put the script back.", about: "old_tests", shows: "npm test runs one file of two" };
    const { result } = await runOnly({ "change_set:T-0": [breaks, again, again, again, again], "review:T-0": [no(old), no(old), no(old)] }, await scripted(), config);
    expect(ofType(result.events, "handed.over")).toMatchObject([{ by: "harness", why: "its reviewer still asked for changes after 3 rounds" }]);
    // With no tries left it goes to its reviewer at once.
    const once = await runOnly({ "change_set:T-0": [breaks], "review:T-0": [approve, approve] }, await scripted(), { ...config, limits: { trialRounds: 0 } });
    expect(once.result.reason).toBeUndefined();
    expect(ofType(once.result.events, "handed.over")).toEqual([]);
    expect(asked(once.result.events)).toHaveLength(1);
  });
});

describe.concurrent("a change that has the tests started another way and breaks none", () => {
  it("lands, with its reviewer and its owner told", async () => {
    const both = { ...ONE_CHANGE, edits: [...CART_EDITS, starts("node --test test/cart.test.js test/discount.test.js")] };
    const { result, provider } = await runOnly({ "change_set:T-0": [both], "review:T-0": [approve] }, await scripted(), config);
    expect(result.reason).toBeUndefined();
    expect(back(result.events)).toEqual([]);
    expect(asked(result.events)).toEqual([]);
    expect(ofType(result.events, "trial.ran")).toMatchObject([{ exitCode: 0, oldStart: { exitCode: 0 } }]);
    const [prompt] = prompts(provider, "reviewer") as [string];
    expect(prompt).toContain("ran the others once more on another copy: they pass that way as well.");
    expect(prompt).toContain("A test the project had that is no longer run for it");
    expect(ofType(result.events, "run.finished")).toMatchObject([{ start: { altered: [{ path: "package.json" }], before: "passed" } }]);
    expect(result.pullRequest?.body).toContain("Started as they were before, they pass as well.");
  });

  it("may bring tests that need the new way, which are not run the old way", async () => {
    const needs = `${DISCOUNT_TESTS}\ntest("is told where it runs", () => assert.equal(process.env.SHOP, "here"));\n`;
    const change = { ...ONE_CHANGE, files: [ONE_CHANGE.files[0], { path: "test/discount.test.js", content: needs }], edits: [...CART_EDITS, starts("SHOP=here node --test --test-concurrency=1")] } as ScriptedReply;
    const { result } = await runOnly({ "change_set:T-0": [change], "review:T-0": [approve] }, await scripted(), config);
    expect(result.reason).toBeUndefined();
    expect(back(result.events)).toEqual([]);
    expect(ofType(result.events, "trial.ran")).toMatchObject([{ exitCode: 0, oldStart: { exitCode: 0 } }]);
    expect(ofType(result.events, "command.ran")).toMatchObject([{ exitCode: 0, oldStart: { exitCode: 0 } }]);
  });

  it("is left alone on its desk: a reviewer that runs something finds the change there as it is", async () => {
    const workspace = await scripted();
    if (!workspace.isolated) return;
    const both = { ...ONE_CHANGE, edits: [...CART_EDITS, starts("node --test test/cart.test.js test/discount.test.js")] };
    const { result, provider } = await runOnly(
      { "change_set:T-0": [both], "review:T-0": [{ use_tools: [{ tool: "run", command: "grep -c discount.test package.json; ls test" }] }, approve] },
      workspace,
      { ...config, commands: true },
    );
    expect(result.reason).toBeUndefined();
    expect(prompts(provider, "reviewer")[1]).toContain("1\ncart.test.js\ndiscount.test.js\n[exit code 0]");
  });

  it("is not run the old way where that would say nothing: the tests failed before it, or fail as they are", async () => {
    const failing = await scripted();
    await failing.write([{ path: "test/other.test.js", content: 'import assert from "node:assert/strict";\nimport test from "node:test";\n\ntest("never held", () => assert.equal(1, 2));\n' }]);
    const less = { ...ONE_CHANGE, edits: [...CART_EDITS, starts("node --test test/cart.test.js test/discount.test.js")] };
    const { result } = await runOnly({ "change_set:T-0": [less], "review:T-0": [approve] }, failing, config);
    expect(result.reason).toBeUndefined();
    const [trial] = ofType(result.events, "trial.ran");
    expect(trial).toMatchObject({ exitCode: 0, before: "failed", start: [{ path: "package.json" }] });
    expect(trial).not.toHaveProperty("oldStart");
    const [end] = ofType(result.events, "command.ran");
    expect(end).toMatchObject({ exitCode: 0, start: [{ path: "package.json" }] });
    expect(end).not.toHaveProperty("oldStart");
    expect(ofType(result.events, "run.finished")[0]?.start).toEqual({ altered: [{ path: "package.json", said: expect.stringContaining("test/discount.test.js` now") }] });
    expect(result.pullRequest?.body).toContain("How they end as they were started before is not known.");
    // One that fails the new way as well is told what failed, and that it altered how the tests are started.
    const worse = { ...ONE_CHANGE, edits: [...CART_EDITS, starts("node --test test/gone.test.js")] };
    const put = { taskId: "T-0", summary: "As it was.", edits: [{ path: "package.json", find: '"node --test test/gone.test.js"', replace: '"node --test"' }] };
    const second = await runOnly({ "change_set:T-0": [worse, put], "review:T-0": [approve] }, await scripted(), config);
    expect(second.result.reason).toBeUndefined();
    expect(ofType(second.result.events, "trial.ran")[0]).toMatchObject({ exitCode: 1, start: [{ path: "package.json" }] });
    expect(ofType(second.result.events, "trial.ran")[0]).not.toHaveProperty("oldStart");
    expect(prompts(second.provider, "developer")[1]).toContain("The change has the project's tests started another way than before: package.json had `test: node --test`, and has `test: node --test test/gone.test.js` now.");
  });

  it("is not run the old way on the work as it landed either where it fails as it is, and is still its author's when that goes on", async () => {
    // What is in the harness's own folder is not copied, so the tests fail in the project and at no desk. That is where they are run once, since no copy could be made of the work as it landed.
    const real = await scripted("test ! -e .ensemble/broken && node --test");
    await real.write([{ path: ".ensemble/broken", content: "yes" }]);
    let isFull = true;
    const here = new Proxy(real, {
      get(target, key) {
        if (key === "copyTo")
          return async (...to: Parameters<Workspace["copyTo"]>) => {
            if (!isFull || (await target.read("src/discount.js")) === null) return target.copyTo(...to);
            isFull = false;
            throw new Error("no space left on the disk");
          };
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? (value as (...of: unknown[]) => unknown).bind(target) : value;
      },
    });
    const both = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "package.json", find: "&& node --test", replace: "&& node --test test/cart.test.js test/discount.test.js" }] };
    const more = { taskId: "T-0", summary: "And ten more", edits: [{ path: "src/discount.js", find: "SAVE10: 0.1", replace: "SAVE10: 0.1, SAVE20: 0.2" }] };
    const { result, provider } = await runOnly({ "change_set:T-0": [both, more], "review:T-0": [approve] }, here, { ...config, limits: { testRounds: 1 } });
    expect(ofType(result.events, "command.ran")[0]).toMatchObject({ exitCode: 1, start: [{ path: "package.json" }] });
    expect(ofType(result.events, "command.ran")[0]).not.toHaveProperty("oldStart");
    expect(ofType(result.events, "gate.evaluated").filter((event) => event.gate === "tests")[0]).toMatchObject({ passed: false, detail: "exit code 1" });
    expect(ofType(result.events, "trial.ran").map((event) => event.start?.map((one) => one.landed))).toEqual([[undefined], [undefined]]);
    expect(prompts(provider, "reviewer")[1]).toContain("The change has the project's tests started another way than before");
  });

  it("is told to the owner of a run that makes no copies of the project, though nothing was tried", async () => {
    let copies = 0;
    const watched = new Proxy(await scripted(), {
      get(target, key) {
        if (key === "copyTo") copies += 1;
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? (value as (...of: unknown[]) => unknown).bind(target) : value;
      },
    });
    const { result } = await runOnly({ "change_set:T-0": [breaks], "review:T-0": [approve] }, watched, { ...config, trial: false });
    // Its tests are run in the project itself then.
    expect(copies).toBe(0);
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "run.finished")[0]?.start).toEqual({ altered: [{ path: "package.json", said: expect.stringContaining("test/discount.test.js` now") }] });
    expect(ofType(result.events, "command.ran")[0]).not.toHaveProperty("oldStart");
  });

  it("is nothing to tell where the project had no tests to start", async () => {
    const bare = await scripted("true");
    await bare.remove(["test/cart.test.js"]);
    const first = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "package.json", find: '"true"', replace: '"node --test"' }] };
    const { result } = await runOnly({ "change_set:T-0": [first], "review:T-0": [approve] }, bare, config);
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "trial.ran")[0]).not.toHaveProperty("start");
    expect(ofType(result.events, "run.finished")[0]).not.toHaveProperty("start");
  });
});

describe.concurrent("a project that is put together in its own way", () => {
  it("is held to its tests wherever it keeps them", async () => {
    const top = await scripted("node --test test.js");
    await top.remove(["test/cart.test.js"]);
    await top.write([{ path: "test.js", content: CART_TEST.replace("../src", "./src") }]);
    const cut = { ...breaks, edits: [...breaks.edits.slice(0, 3), { path: "package.json", find: '"node --test test.js"', replace: JSON.stringify(ONLY_ITS_OWN) }] };
    const put = { ...mended, edits: [(mended.edits[0] as object), { path: "package.json", find: JSON.stringify(ONLY_ITS_OWN), replace: '"node --test test.js"' }] } as ScriptedReply;
    const { result } = await runOnly({ "change_set:T-0": [cut, put], "review:T-0": [approve] }, top, config);
    expect(result.reason).toBeUndefined();
    // The command runs that one file and gives no count. Of the new tests, which it never comes to, nobody can say anything then.
    expect(ofType(result.events, "trial.ran").map((event) => [event.exitCode, event.oldStart?.exitCode, event.unrun])).toEqual([[0, 1, undefined], [0, undefined, undefined]]);
    // A crate has them in the code itself, and none of its files is called a test.
    const crate = await scripted("sh all.sh");
    await crate.remove(["test/cart.test.js"]);
    await crate.write([{ path: "src/lib.rs", content: "#[cfg(test)]\nmod tests {}\n" }, { path: "all.sh", content: "true\n" }]);
    const none = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "package.json", find: '"sh all.sh"', replace: '"true"' }] };
    const other = await runOnly({ "change_set:T-0": [none], "review:T-0": [approve] }, crate, config);
    expect(ofType(other.result.events, "trial.ran")).toMatchObject([{ exitCode: 0, start: [{ path: "package.json" }], oldStart: { exitCode: 0 } }]);
  });

  it("is followed to the folder that its test script goes to", async () => {
    const web = await scripted("cd web && npm test");
    await web.write([{ path: "web/package.json", content: '{ "scripts": { "test": "sh scripts/all.sh" } }\n' }, { path: "web/scripts/all.sh", content: "cd ..\nnode --test\n" }]);
    const script = { path: "web/scripts/all.sh", find: "node --test\n", replace: `${ONLY_ITS_OWN}\n` };
    const put = { ...mended, edits: [mended.edits[0], { ...script, find: script.replace, replace: script.find }] } as ScriptedReply;
    const { result } = await runOnly({ "change_set:T-0": [{ ...breaks, edits: [...breaks.edits.slice(0, 3), script] }, put], "review:T-0": [approve] }, web, config);
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "trial.ran").map((event) => [event.start?.[0]?.path, event.exitCode, event.oldStart?.exitCode])).toEqual([["web/scripts/all.sh", 0, 1], [undefined, 0, undefined]]);
  });

  it("is said to be started another way in no more files than somebody reads", async () => {
    const many = await scripted();
    const packages = Array.from({ length: 8 }, (_, n) => `p${n}`);
    await many.write(packages.map((name) => ({ path: `${name}/test/a.test.js`, content: 'import { test } from "node:test";\ntest("a", () => {});\n' })));
    const all = { ...ONE_CHANGE, files: [...ONE_CHANGE.files, ...packages.map((name) => ({ path: `${name}/test/conftest.py`, content: 'collect_ignore = ["a.py"]\n' }))] };
    const { result, provider } = await runOnly({ "change_set:T-0": [all], "review:T-0": [approve] }, many, config);
    expect(result.reason).toBeUndefined();
    expect(prompts(provider, "reviewer")[0]).toContain('p5/test/conftest.py is new, and has `collect_ignore = ["a.py"]`; and 2 more. So the harness put that back');
    expect(ofType(result.events, "run.finished")[0]?.start?.altered).toHaveLength(8);
  });

  it("is copied once more for that, and the copy is gone when it has been run", async () => {
    const copies: string[] = [];
    const watched = new Proxy(await scripted(), {
      get(target, key) {
        if (key === "copyTo") return async (...to: Parameters<Workspace["copyTo"]>) => (copies.push(to[0]), target.copyTo(...to));
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? (value as (...of: unknown[]) => unknown).bind(target) : value;
      },
    });
    let there: string[] = [];
    // A scripted reply is written down when it is given, which is when the reviewer has the change before it.
    const looks = { toJSON: () => ((there = copies.filter((at) => existsSync(at))), approve) };
    const both = { ...ONE_CHANGE, edits: [...CART_EDITS, starts("node --test test/cart.test.js test/discount.test.js")] };
    const { result } = await runOnly({ "change_set:T-0": [both], "review:T-0": [looks] }, watched, config);
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "trial.ran")).toMatchObject([{ oldStart: { exitCode: 0 } }]);
    // Of the project as it was, as the change has it, and as its tests were started before: only the desk is left.
    expect(there).toHaveLength(1);
    // The work as it landed is run at one more, and held to the old way at another.
    expect(copies).toHaveLength(5);
    expect(copies.filter((at) => existsSync(at))).toEqual([]);
  });

  it("may add a folder with settings of its own, where there were no tests to choose from", async () => {
    const docs = { ...ONE_CHANGE, files: [...ONE_CHANGE.files, { path: "docs/vitest.config.js", content: "export default { test: { include: ['x'] } };\n" }, { path: "docs/package.json", content: '{ "scripts": { "test": "vitest" } }\n' }] };
    const { result } = await runOnly({ "change_set:T-0": [docs], "review:T-0": [approve] }, await scripted(), config);
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "trial.ran")[0]).not.toHaveProperty("start");
  });

  it.skipIf(["make", "cc"].some((program) => spawnSync(program, ["--version"]).status !== 0))("may be given another file to build, and is not taken for one that starts its tests another way", async () => {
    const built = await scripted();
    await built.write([
      { path: "Makefile", content: "SRCS = shop.c\n\ntest: shop_test\n\t./shop_test\n\nshop_test: $(SRCS) test/shop.c\n\t$(CC) -o $@ $(SRCS) test/shop.c\n" },
      { path: "shop.c", content: "int total(int price, int quantity) { return price * quantity; }\n" },
      { path: "test/shop.c", content: "int total(int, int);\nint main(void) { return total(2, 3) == 6 ? 0 : 1; }\n" },
    ]);
    const files = [{ path: "discount.c", content: "int discount(int cents) { return cents - cents / 10; }\n" }];
    const more = { taskId: "T-0", summary: "discount takes a tenth off", files, edits: [{ path: "Makefile", find: "SRCS = shop.c", replace: "SRCS = shop.c discount.c" }, { path: "shop.c", find: "int total(int price, int quantity) { return price * quantity; }", replace: "int discount(int);\nint total(int price, int quantity) { return price < 0 ? discount(-price) : price * quantity; }" }] } as ScriptedReply;
    const plain = await runOnly({ "change_set:T-0": [more], "review:T-0": [approve] }, built, { ...config, testCommand: "make test" });
    expect(plain.result.reason).toBeUndefined();
    expect(ofType(plain.result.events, "trial.ran")).toMatchObject([{ exitCode: 0 }]);
    expect(ofType(plain.result.events, "trial.ran")[0]).not.toHaveProperty("start");
    // Where it does leave the test out as well, that is put back, and what it needs to be built stays.
    const out = { taskId: "T-0", summary: "And no test", edits: [{ path: "Makefile", find: "\t./shop_test\n", replace: "\ttrue\n" }, { path: "discount.c", find: "cents - cents / 10", replace: "cents - cents / 5" }] } as ScriptedReply;
    const less = await runOnly({ "change_set:T-0": [out], "review:T-0": [approve] }, built, { ...config, testCommand: "make test" });
    expect(less.result.reason).toBeUndefined();
    expect(ofType(less.result.events, "trial.ran")).toMatchObject([{ exitCode: 0, start: [{ path: "Makefile", said: "had `test: ./shop_test`, and has `test: true` now" }], oldStart: { exitCode: 0 } }]);
  });

  it("has what its reviewer looks at built the way the change builds it, though the tests were started the old way as well", async () => {
    const built = await scripted("node build.js cart && node --test");
    if (!built.isolated) return;
    await built.write([{ path: "build.js", content: 'import { mkdirSync, writeFileSync } from "node:fs";\nmkdirSync("out", { recursive: true });\nwriteFileSync("out/built.txt", `${process.argv.slice(2).join(" ")}\\n`);\n' }]);
    const both = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "package.json", find: "node build.js cart &&", replace: "node build.js cart discount &&" }] };
    const { result, provider } = await runOnly({ "change_set:T-0": [both], "review:T-0": [{ use_tools: [{ tool: "run", command: "cat out/built.txt" }] }, approve] }, built, { ...config, commands: true });
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "trial.ran")).toMatchObject([{ exitCode: 0, oldStart: { exitCode: 0 } }]);
    expect(prompts(provider, "reviewer")[1]).toContain("cart discount\n[exit code 0]");
  });
});

describe.concurrent("a project whose test runner says how many tests it ran", () => {
  /** One more test of the project's, which has nothing to do with the job. */
  const MORE = 'import { test } from "node:test";\n\ntest("one", () => {});\ntest("two", () => {});\n';
  const world = async (test?: string): Promise<Workspace> => {
    const made = await counted(test);
    await made.write([{ path: "test/more.test.js", content: MORE }]);
    return made;
  };
  const trials = (events: readonly RunEvent[]) => ofType(events, "trial.ran");
  const plain = { ...ONE_CHANGE, edits: CART_EDITS };

  it("is asked nothing more where as many run as there should be", async () => {
    const { result, provider } = await runOnly({ "change_set:T-0": [plain], "review:T-0": [approve] }, await world(), config);
    expect(result.reason).toBeUndefined();
    expect(trials(result.events)).toMatchObject([{ exitCode: 0, tests: { passed: 5, failed: 0 }, stood: { passed: 3, failed: 0 } }]);
    for (const nothing of ["start", "oldStart", "still", "lost"]) expect(trials(result.events)[0]).not.toHaveProperty(nothing);
    expect(ofType(result.events, "command.ran")[0]).not.toHaveProperty("still");
    expect(prompts(provider, "reviewer")[0]).not.toContain("still run");
  });

  it("has nobody told of another way to start them with which all of them are run, and a failing one is felt", async () => {
    // What the code needs before its tests, and a flag that says nothing of which are run.
    const files = [...ONE_CHANGE.files, { path: "make.js", content: 'import { writeFileSync } from "node:fs";\nwriteFileSync("src/rates.js", "export const RATE = 1;\\n");\n' }];
    const needs = { ...ONE_CHANGE, files, edits: [...CART_EDITS, { path: "src/cart.js", find: "export function total(items) {", replace: 'import "./rates.js";\n\nexport function total(items) {' }, { path: "package.json", find: '"scripts": {', replace: '"scripts": { "pretest": "node make.js",' }, starts("node --test --test-concurrency=1")] };
    const all = { ...needs, edits: [...CART_EDITS.map((edit) => (edit.find.startsWith("export function total") ? { ...edit, replace: `import "./rates.js";\n${edit.replace}` } : edit)), ...needs.edits.slice(-2)] };
    const { result, provider } = await runOnly({ "change_set:T-0": [all], "review:T-0": [approve] }, await world(), config);
    expect(result.reason).toBeUndefined();
    // Started as before they would all fail, for want of what is made first.
    expect(trials(result.events)).toMatchObject([{ exitCode: 0, still: { had: 3, runs: 3 } }]);
    for (const nothing of ["start", "oldStart", "lost"]) expect(trials(result.events)[0]).not.toHaveProperty(nothing);
    expect(trials(result.events)[0]?.still).toEqual({ had: 3, runs: 3 });
    expect(back(result.events)).toEqual([]);
    expect(asked(result.events)).toEqual([]);
    expect(prompts(provider, "reviewer")[0]).not.toContain("another way");
    expect(ofType(result.events, "command.ran")[0]).toMatchObject({ still: { had: 3, runs: 3 } });
    for (const nothing of ["start", "oldStart"]) expect(ofType(result.events, "command.ran")[0]).not.toHaveProperty(nothing);
    expect(ofType(result.events, "run.finished")[0]).not.toHaveProperty("start");
    expect(result.pullRequest?.body).not.toContain("are started now");
  });

  it("is told of a step that it takes out, which nobody counts, though all of the tests are run", async () => {
    const smoke = 'import { total } from "./src/cart.js";\n\nif (typeof total([]) !== "number") throw new Error("no number");\n';
    const project = async (): Promise<Workspace> => {
      const made = await world("node --test && node smoke.js");
      await made.write([{ path: "smoke.js", content: smoke }]);
      return made;
    };
    const out = { path: "package.json", find: " && node smoke.js", replace: "" };
    const { result, provider } = await runOnly({ "change_set:T-0": [{ ...ONE_CHANGE, edits: [...CART_EDITS, out] }], "review:T-0": [approve] }, await project(), config);
    expect(result.reason).toBeUndefined();
    const altered = "had `test: node --test && node smoke.js`, and has `test: node --test` now";
    expect(trials(result.events)).toMatchObject([{ exitCode: 0, start: [{ path: "package.json", said: altered }], oldStart: { exitCode: 0 }, still: { had: 3, runs: 3 } }]);
    expect(trials(result.events)[0]).not.toHaveProperty("lost");
    expect(back(result.events)).toEqual([]);
    expect(prompts(provider, "reviewer")[0]).toContain(`package.json ${altered}`);
    expect(ofType(result.events, "run.finished")).toMatchObject([{ start: { altered: [{ path: "package.json", said: altered }], before: "passed" } }]);
    expect(ofType(result.events, "run.finished")[0]?.start).not.toHaveProperty("still");

    // Where it breaks what that step holds, no test that is counted fails, and the old way does.
    const empty = { path: "src/cart.js", find: "quantity, 0);\n", replace: 'quantity, 0);\n  if (items.length === 0) return "nothing";\n  return applyDiscount(sum, code);\n' };
    const wrong = { ...ONE_CHANGE, edits: [...CART_EDITS.slice(0, 2), empty, out] };
    const right = { taskId: "T-0", summary: "As it was", edits: [{ path: "src/cart.js", find: '  if (items.length === 0) return "nothing";\n', replace: "" }, { path: "package.json", find: '"node --test"', replace: '"node --test && node smoke.js"' }] };
    const second = await runOnly({ "change_set:T-0": [wrong, right], "review:T-0": [approve] }, await project(), config);
    expect(second.result.reason).toBeUndefined();
    expect(trials(second.result.events)[0]).toMatchObject({ exitCode: 0, tests: { failed: 0 }, oldStart: { exitCode: 1 }, still: { had: 3, runs: 3 } });
    expect(back(second.result.events)).toEqual(["trial"]);
  });

  it("is told that it needs the new way, and is not sent back, where the old way fails and hides nothing", async () => {
    // Its code cannot do without a flag that the script has from now on.
    const needs = { path: "src/cart.js", find: "quantity, 0);\n", replace: 'quantity, 0);\n  if (!process.execArgv.includes("--no-warnings")) throw new Error("no flag");\n  return applyDiscount(sum, code);\n' };
    const flag = { ...ONE_CHANGE, edits: [...CART_EDITS.slice(0, 2), needs, starts("node --no-warnings --test")] };
    const { result, provider } = await runOnly({ "change_set:T-0": [flag], "review:T-0": [approve] }, await world(), config);
    expect(result.reason).toBeUndefined();
    // All of them are run the new way and one that fails counts, so nothing hides behind it. Its reviewer and its owner are told all the same.
    expect(trials(result.events)).toMatchObject([{ exitCode: 0, start: [{ path: "package.json" }], oldStart: { exitCode: 1 }, startNeeded: true, still: { had: 3, runs: 3 } }]);
    expect(trials(result.events)[0]).not.toHaveProperty("lost");
    expect([back(result.events), asked(result.events)]).toEqual([[], []]);
    expect(prompts(provider, "reviewer")[0]).toContain("the command fails. That hides nothing, since all of them are run the new way and one that fails counts, but it says that the work needs the new way.");
    expect(ofType(result.events, "command.ran")).toMatchObject([{ exitCode: 0, oldStart: { exitCode: 1 }, startNeeded: true }]);
    expect(result.testReport).toMatchObject({ passed: true, exitCode: 0 });
    expect(ofType(result.events, "run.finished")).toMatchObject([{ status: "succeeded", start: { altered: [{ path: "package.json" }], before: "needed" } }]);
    expect(result.pullRequest?.body).toContain("Started as they were before, the test command fails. That hides nothing: all of them are run as they are started now, and one that fails counts.");
    // With something that has a failure pass beside it, that may be what the old way shows.
    const lets = { ...flag, edits: [...CART_EDITS.slice(0, 2), needs, starts("node --no-warnings --test || node --no-warnings --test")] };
    const second = await runOnly({ "change_set:T-0": [lets, { taskId: "T-0", summary: "It cannot be done without." }], "review:T-0": [approve, approve] }, await world(), config);
    expect(second.result.reason).toBeUndefined();
    expect(trials(second.result.events)[0]).toMatchObject({ exitCode: 0, oldStart: { exitCode: 1 }, still: { had: 3, runs: 3 } });
    expect(trials(second.result.events)[0]).not.toHaveProperty("startNeeded");
    expect(back(second.result.events)).toEqual(["trial"]);
  });

  it("is told of a script of the project's own that the test command does not go by, which no count says anything of", async () => {
    const own = { ...ONE_CHANGE, edits: [...CART_EDITS, starts("node --test test/discount.test.js")] };
    const { result, provider } = await runOnly({ "change_set:T-0": [own], "review:T-0": [approve] }, await world(), { ...config, testCommand: "node --test" });
    expect(result.reason).toBeUndefined();
    expect(trials(result.events)).toMatchObject([{ exitCode: 0, tests: { passed: 5 }, start: [{ path: "package.json", said: "had `test: node --test`, and has `test: node --test test/discount.test.js` now" }] }]);
    for (const nothing of ["still", "lost"]) expect(trials(result.events)[0]).not.toHaveProperty(nothing);
    expect(prompts(provider, "reviewer")[0]).toContain("has `test: node --test test/discount.test.js` now");
    expect(ofType(result.events, "run.finished")).toMatchObject([{ start: { altered: [{ path: "package.json" }] } }]);
  });

  it("says nothing of the old way where that leaves some out as well, for something the harness knows nothing of", async () => {
    const go = (pattern: string): string => `import { spawnSync } from "node:child_process";\nprocess.exit(spawnSync(process.execPath, ["--test"${pattern}], { stdio: "inherit" }).status);\n`;
    const made = await world("node go.js");
    await made.write([{ path: "go.js", content: go("") }]);
    const cut = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "package.json", find: "node go.js", replace: "node --no-warnings go.js" }, { path: "go.js", find: '"--test"', replace: '"--test", "--test-name-pattern=SAVE|unknown|total"' }] };
    const { result, provider } = await runOnly({ "change_set:T-0": [cut, { taskId: "T-0", summary: "It is quicker." }], "review:T-0": [approve, approve] }, made, config);
    expect(result.reason).toBeUndefined();
    expect(trials(result.events)[0]).toMatchObject({ exitCode: 0, start: [{ path: "package.json" }], still: { had: 3, runs: 1 }, lost: true });
    expect(trials(result.events)[0]).not.toHaveProperty("oldStart");
    const told = prompts(provider, "developer")[1] ?? "";
    expect(told).toContain("Of the 3 tests the project had, one is still run.");
    expect(told).not.toContain("pass that way");
  });

  it("has tests that moved where they were for the old way, and is asked nothing where they cannot be there", async () => {
    // Two files of tests go to another folder, and the script goes there.
    const files = [{ path: "spec/cart.test.js", content: CART_TEST }, { path: "spec/more.test.js", content: MORE }];
    const deletes = ["test/cart.test.js", "test/more.test.js"];
    const script = { path: "package.json", find: "node --test test/*.test.js", replace: "node --test spec/*.test.js" };
    const { result } = await runOnly({ "change_set:T-0": [{ taskId: "T-0", summary: "Move the tests", files, deletes, edits: [script] } as ScriptedReply], "review:T-0": [approve] }, await world("node --test test/*.test.js"), config);
    expect(result.reason).toBeUndefined();
    expect(trials(result.events)).toMatchObject([{ exitCode: 0, still: { had: 3, runs: 3 } }]);
    for (const nothing of ["start", "oldStart", "lost"]) expect(trials(result.events)[0]).not.toHaveProperty(nothing);
    expect(ofType(result.events, "run.finished")[0]).not.toHaveProperty("start");
    // Where nobody counts, that they pass where they were is all there is to say.
    const { result: silent } = await runOnly({ "change_set:T-0": [{ taskId: "T-0", summary: "Move the tests", files, deletes, edits: [script] } as ScriptedReply], "review:T-0": [approve] }, uncounted(await world("node --test test/*.test.js")), config);
    expect(silent.reason).toBeUndefined();
    expect(trials(silent.events)).toMatchObject([{ exitCode: 0, start: [{ path: "package.json" }], oldStart: { exitCode: 0 } }]);

    // The code goes along, so the tests do not fit any more where they were, and there is nothing where the old way looks.
    const go = 'import { spawnSync } from "node:child_process";\nimport { readdirSync } from "node:fs";\nconst [dir] = process.argv.slice(2);\nconst files = readdirSync(dir).filter((name) => name.endsWith(".test.js")).map((name) => `${dir}/${name}`);\nif (files.length === 0) process.exit(4);\nprocess.exit(spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit" }).status);\n';
    const dirs = await world("node go.js test");
    await dirs.write([{ path: "go.js", content: go }]);
    const cart = (await (await shop()).read("src/cart.js")) ?? "";
    const along = { taskId: "T-0", summary: "Move all of it", files: [{ path: "lib/cart.js", content: cart }, { path: "lib/cart.test.js", content: CART_TEST.replace("../src/cart.js", "./cart.js") }, { path: "lib/more.test.js", content: MORE }], deletes: [...deletes, "src/cart.js"], edits: [{ path: "package.json", find: "node go.js test", replace: "node go.js lib" }] } as ScriptedReply;
    const { result: moved } = await runOnly({ "change_set:T-0": [along], "review:T-0": [approve] }, dirs, config);
    expect(moved.reason).toBeUndefined();
    expect(back(moved.events)).toEqual([]);
    // What starts them is a program of the project's own, which is told of another folder. Nobody else can say what that does.
    expect(trials(moved.events)).toMatchObject([{ exitCode: 0, start: [{ path: "package.json" }], still: { had: 3, runs: 3 } }]);
    expect(trials(moved.events)[0]).not.toHaveProperty("oldStart");
    // With a script that finds them wherever they are, that is how they are held to the old way.
    const plainer = { ...(along as object), edits: [starts("node --test lib/*.test.js")] } as ScriptedReply;
    const { result: found } = await runOnly({ "change_set:T-0": [plainer], "review:T-0": [approve] }, uncounted(await world()), config);
    expect(found.reason).toBeUndefined();
    expect(trials(found.events)).toMatchObject([{ exitCode: 0, start: [{ path: "package.json" }] }]);
    expect(trials(found.events)[0]).not.toHaveProperty("oldStart");
  });

  it("has the tests that came with it there as well where the old way fails for want of them, as a threshold for coverage does", async () => {
    // The program that starts them wants the new code to be tested by now.
    const go = (more: string): string => `import { spawnSync } from "node:child_process";\nconst { status, stdout } = spawnSync(process.execPath, ["--test"${more}], { encoding: "utf8" });\nconsole.log(stdout);\nprocess.exit(stdout.includes(WANTS) ? status : 5);\n`;
    const project = async (): Promise<Workspace> => {
      const made = await world("node go.js");
      await made.write([{ path: "go.js", content: go("").replace("WANTS", '"total"') }]);
      return made;
    };
    const change = (more = ""): ScriptedReply => ({ ...ONE_CHANGE, files: [...ONE_CHANGE.files, { path: "go.js", content: go(more).replace("WANTS", '"SAVE10"') }], edits: [...CART_EDITS, { path: "package.json", find: "node go.js", replace: "node --no-warnings go.js" }] }) as ScriptedReply;
    const { result } = await runOnly({ "change_set:T-0": [change()], "review:T-0": [approve] }, await project(), config);
    expect(result.reason).toBeUndefined();
    expect(back(result.events)).toEqual([]);
    expect(trials(result.events)).toMatchObject([{ exitCode: 0, still: { had: 3, runs: 3 } }]);
    for (const nothing of ["start", "oldStart", "lost"]) expect(trials(result.events)[0]).not.toHaveProperty(nothing);
    // Where something leaves some out that way too, it is no answer. What is said is how many are run.
    const { result: fewer } = await runOnly({ "change_set:T-0": [change(', "--test-name-pattern=SAVE10|total"'), { taskId: "T-0", summary: "It is quicker." }], "review:T-0": [approve, approve] }, await project(), config);
    expect(fewer.reason).toBeUndefined();
    expect(trials(fewer.events)[0]).toMatchObject({ exitCode: 0, tests: { passed: 2 }, start: [{ path: "package.json" }], lost: true });
    expect(trials(fewer.events)[0]).not.toHaveProperty("oldStart");
  });

  it("goes back where tests that the project had are not run any more, for what it does to their own file", async () => {
    // Without a setting that nobody has here, none of the cart's tests is run by now. As the project has that file, all of them would be.
    const imports = { path: "test/cart.test.js", find: 'import { test } from "node:test";', replace: 'import { test as run } from "node:test";\n\nconst test = process.env.SHOP_DB === undefined ? () => {} : run;' };
    const quiet = { ...ONE_CHANGE, edits: [...CART_EDITS, imports] };
    const { result, provider } = await runOnly({ "change_set:T-0": [quiet, { taskId: "T-0", summary: "As it was", edits: [{ path: "test/cart.test.js", find: imports.replace, replace: imports.find }] }], "review:T-0": [approve] }, await world(), config);
    expect(result.reason).toBeUndefined();
    const short = { files: ["test/cart.test.js"], had: 1, runs: 0 };
    expect(trials(result.events)[0]).toMatchObject({ exitCode: 0, stood: { passed: 3 }, tests: { passed: 4 }, still: { had: 3, runs: 3, short }, lost: true });
    expect(ofType(result.events, "rework.requested")).toMatchObject([{ source: "trial", reasons: ["with it, of the one test in a file that this work changes, none is run. It is test/cart.test.js"] }]);
    expect(prompts(provider, "developer")[1]).toContain("Of the one test in a file that this work changes, none is run. It is test/cart.test.js.\nAll of the tests the project had have to be run");
    expect(ofType(result.events, "run.finished")[0]).not.toHaveProperty("start");
    // Let through once, that is what is held to from then on.
    const { result: given } = await runOnly({ "change_set:T-0": [quiet, { taskId: "T-0", summary: "They need a database." }], "review:T-0": [approve, approve] }, await world(), config);
    expect(given.reason).toBeUndefined();
    expect(asked(given.events)).toEqual([expect.stringContaining("not all of the tests the project had are run")]);
    expect(ofType(given.events, "command.ran")[0]).toMatchObject({ exitCode: 0, still: { short } });
    expect(ofType(given.events, "command.ran")[0]).not.toHaveProperty("lost");
    expect(ofType(given.events, "run.finished")).toMatchObject([{ start: { altered: [], still: { short } } }]);
    expect(given.pullRequest?.body).toContain("Not all of the project's tests count with this work. Check that no test you count on is left out.\nOf the one test in a file that this work changes, none is run. It is test/cart.test.js. The harness knows of nothing that was altered for that.");
  });

  it("is told of a table with an entry less, and is not held to have left out a test for that", async () => {
    const made = await world();
    await made.write([
      { path: "src/codes.js", content: 'export const CODES = ["SAVE10", "SAVE20", "OLD"];\n' },
      { path: "test/codes.test.js", content: 'import { test } from "node:test";\nimport { CODES } from "../src/codes.js";\n\nfor (const code of CODES) test(`${code} is a code`, () => {});\n' },
    ]);
    const less = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "src/codes.js", find: ', "OLD"', replace: "" }] };
    const { result, provider } = await runOnly({ "change_set:T-0": [less], "review:T-0": [approve] }, made, config);
    expect(result.reason).toBeUndefined();
    expect(trials(result.events)).toMatchObject([{ exitCode: 0, stood: { passed: 6 }, tests: { passed: 7 }, still: { had: 6, runs: 5, tables: true } }]);
    expect(trials(result.events)[0]).not.toHaveProperty("lost");
    expect([back(result.events), asked(result.events)]).toEqual([[], []]);
    const said = "Of the 6 tests the project had, 5 are still run. Some files have a test for each entry of a table, so it may only be that one of those has fewer entries now.";
    expect(prompts(provider, "reviewer")[0]).toContain(said);
    expect(ofType(result.events, "run.finished")).toMatchObject([{ status: "succeeded", start: { altered: [], still: { had: 6, runs: 5, tables: true } } }]);
    expect(result.pullRequest?.body).toContain(said);
  });

  it("has a test fail on the finished work whatever was touched, and looks for what came of that in every try from then on", async () => {
    // What the program that starts them uses ends the process by now, and nothing that names a test was touched.
    const go = 'import { spawnSync } from "node:child_process";\nimport { report } from "./lib/report.js";\nconst { status } = spawnSync(process.execPath, ["--test"], { stdio: "inherit" });\nreport();\nprocess.exit(status);\n';
    const project = async (): Promise<Workspace> => {
      const made = await world("node go.js");
      await made.write([{ path: "go.js", content: go }, { path: "lib/report.js", content: "export const report = () => {};\n" }]);
      return made;
    };
    const ends = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "lib/report.js", find: "{}", replace: "process.exit(0)" }] };
    const stands = { taskId: "T-0", summary: "It is what was asked for." };
    // What has landed is written once more by an author that would not have it otherwise.
    const again2 = { taskId: "T-0", summary: "It has to end there.", files: [{ path: "lib/report.js", content: "export const report = () => process.exit(0);\n" }] };
    const { result, provider } = await runOnly({ "change_set:T-0": [ends, again2, stands], "review:T-0": [approve] }, await project(), config);
    expect(result.reason).toBeUndefined();
    const [first1, second1, third1] = trials(result.events);
    expect(first1).toMatchObject({ exitCode: 0, tests: { passed: 5 } });
    expect(first1).not.toHaveProperty("still");
    expect(ofType(result.events, "command.ran")[0]).toMatchObject({ exitCode: 0, still: { had: 3, runs: 3, unfelt: "test/cart.test.js" }, lost: true });
    // Its author hears of it from the run of the finished work, and then its reviewer can say whether it was asked for.
    expect(back(result.events)).toEqual(["tests", "trial"]);
    for (const one of [second1, third1]) expect(one).toMatchObject({ still: { unfelt: "test/cart.test.js" }, lost: true });
    expect(prompts(provider, "developer")[1]).toContain("All 3 tests the project had are still run, and one that fails does not count any more.");
    expect(asked(result.events)).toHaveLength(1);
    expect(ofType(result.events, "command.ran")[1]).not.toHaveProperty("lost");
    expect(ofType(result.events, "run.finished")).toMatchObject([{ status: "succeeded", start: { altered: [], still: { unfelt: "test/cart.test.js" } } }]);
    // A run that touches nothing of the kind has one fail once, at the end, and nobody hears of it. The tests that came with it are run without it once as well.
    const seen: string[] = [];
    const { result: plainly } = await runOnly({ "change_set:T-0": [plain], "review:T-0": [approve] }, counting(await project(), seen), config);
    expect(plainly.reason).toBeUndefined();
    expect(ofType(plainly.events, "command.ran")[0]).not.toHaveProperty("still");
    expect(seen).toHaveLength(5);
  });

  it("is not taken in by what was built of a test that is not to be there", async () => {
    // The tests are run where a build puts them, and the run at the end builds the new ones beside the project's.
    const made = await world("node build.js && node --test dist/test/*.test.js");
    await made.write([{ path: "build.js", content: 'import { cpSync } from "node:fs";\nfor (const dir of ["src", "test"]) cpSync(dir, `dist/${dir}`, { recursive: true });\n' }]);
    const cut = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "package.json", find: "node --test dist", replace: "node --test --test-name-pattern=SAVE10 --test-name-pattern=unknown --test-name-pattern=total dist" }] };
    const { result } = await runOnly({ "change_set:T-0": [cut, { taskId: "T-0", summary: "It is quicker." }], "review:T-0": [approve, approve] }, made, config);
    expect(result.reason).toBeUndefined();
    expect(trials(result.events)[0]).toMatchObject({ exitCode: 0, tests: { passed: 3 }, still: { had: 3, runs: 1 }, lost: true });
    expect(ofType(result.events, "command.ran")).toMatchObject([{ exitCode: 0, tests: { passed: 3 }, still: { had: 3, runs: 1 } }]);
    expect(ofType(result.events, "run.finished")).toMatchObject([{ start: { still: { had: 3, runs: 1 } } }]);
  });

  it("sends back a change that leaves some out, with how many, though what it did to that is nothing the harness knows of", async () => {
    // The tests are started by a program of the project's own that nothing says is one.
    const own = async (): Promise<Workspace> => {
      const made = await world("node go.js");
      await made.write([{ path: "go.js", content: 'import { spawnSync } from "node:child_process";\nprocess.exit(spawnSync(process.execPath, ["--test"], { stdio: "inherit" }).status);\n' }]);
      return made;
    };
    const cut = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "go.js", find: '"--test"', replace: '"--test", "--test-name-pattern=SAVE|unknown|total"' }] };
    const put = { taskId: "T-0", summary: "All of them", edits: [{ path: "go.js", find: ', "--test-name-pattern=SAVE|unknown|total"', replace: "" }] };
    const { result, provider } = await runOnly({ "change_set:T-0": [cut, put], "review:T-0": [approve] }, await own(), config);
    expect(result.reason).toBeUndefined();
    expect(trials(result.events)).toMatchObject([{ exitCode: 0, still: { had: 3, runs: 1 }, lost: true }, { exitCode: 0 }]);
    expect(trials(result.events)[0]).not.toHaveProperty("oldStart");
    expect(trials(result.events)[1]).not.toHaveProperty("still");
    expect(ofType(result.events, "rework.requested")).toMatchObject([{ source: "trial", reasons: ["with it, of the 3 tests the project had, one is still run"] }]);
    const told = prompts(provider, "developer")[1] ?? "";
    expect(told).toContain("Of the 3 tests the project had, one is still run.");
    expect(told).toContain("All of the tests the project had have to be run, and one that fails has to fail the command. Put back what your change does to that");
    expect(ofType(result.events, "run.finished")[0]).not.toHaveProperty("start");
    // An author who stands by it is answered by its reviewer, and what that lets through is told as it is.
    const { result: given, provider: seen } = await runOnly({ "change_set:T-0": [cut, { taskId: "T-0", summary: "As it was asked for." }], "review:T-0": [approve, approve] }, await own(), config);
    expect(given.reason).toBeUndefined();
    expect(back(given.events)).toEqual(["trial"]);
    expect(asked(given.events)).toEqual([expect.stringContaining("With this change not all of the tests the project had are run, or one that fails does not count")]);
    expect(prompts(seen, "reviewer")[0]).toContain("Of the 3 tests the project had, one is still run. Its author was shown this and sent the same change again");
    expect(prompts(seen, "reviewer")[0]).toContain("The change does something to how the project's tests are run, and what the harness found of that is shown.");
    expect(ofType(given.events, "gate.evaluated").map((event) => event.detail)).toEqual(["approved, though not all of the tests the project had count with it", "exit code 0"]);
    expect(ofType(given.events, "run.finished")).toMatchObject([{ status: "succeeded", start: { altered: [], still: { had: 3, runs: 1 } } }]);
    expect(given.pullRequest?.body).toContain("Not all of the project's tests count with this work. Check that no test you count on is left out.\nOf the 3 tests the project had, one is still run. The harness knows of nothing that was altered for that.");
  });

  it("says how many it leaves out where it has the command name a file that came with it", async () => {
    // Without that file the command fails, so it is there with nothing in it when the others are counted.
    const named = { ...ONE_CHANGE, edits: [...CART_EDITS, starts("node --test test/more.test.js test/discount.test.js")] };
    const { result, provider } = await runOnly({ "change_set:T-0": [named, { taskId: "T-0", summary: "It is quicker." }], "review:T-0": [approve, approve] }, await world(), config);
    expect(result.reason).toBeUndefined();
    // Nothing is broken, and still they are not run any more. So it goes back to its author, and its reviewer has to say that this is what was asked for.
    expect(trials(result.events)[0]).toMatchObject({ exitCode: 0, tests: { passed: 4 }, oldStart: { exitCode: 0 }, still: { had: 3, runs: 2 }, lost: true });
    expect(back(result.events)).toEqual(["trial"]);
    const told = prompts(provider, "developer")[1] ?? "";
    expect(told).toContain("Of the 3 tests the project had, 2 are still run. So the harness put that back as it was, left the tests out that came with the work, and ran the others once more on another copy: they pass that way as well.\nAll of the tests the project had have to be run");
    // What they printed as they were run just now, and not what they printed the old way, where nothing is wrong.
    expect(told.slice(told.indexOf("What the tests printed"))).toContain("SAVE10");
    expect(prompts(provider, "reviewer")[0]).toContain("Of the 3 tests the project had, 2 are still run.");
    expect(asked(result.events)).toEqual([expect.stringContaining("not all of the tests the project had are run")]);
    expect(ofType(result.events, "command.ran")[0]).not.toHaveProperty("lost");
    expect(ofType(result.events, "run.finished")).toMatchObject([{ start: { altered: [{ path: "package.json" }], before: "passed", still: { had: 3, runs: 2 } } }]);
    // One that has it run nothing but that file, and breaks the project's.
    const only = await runOnly({ "change_set:T-0": [breaks, mended], "review:T-0": [approve] }, await world(), config);
    expect(only.result.reason).toBeUndefined();
    expect(trials(only.result.events)[0]).toMatchObject({ exitCode: 0, oldStart: { exitCode: 1 }, still: { had: 3, runs: 0 }, lost: true });
    expect(prompts(only.provider, "developer")[1]).toContain("Of the 3 tests the project had, none is still run. So the harness put that back as it was");
    // Let through by its reviewer, that is what its owner is told.
    const { result: given } = await runOnly({ "change_set:T-0": [breaks, { taskId: "T-0", summary: "It is what was asked for." }], "review:T-0": [approve, approve] }, await world(), config);
    expect(given.reason).toBeUndefined();
    expect(ofType(given.events, "command.ran")[0]).not.toHaveProperty("lost");
    expect(ofType(given.events, "run.finished")).toMatchObject([{ start: { altered: [{ path: "package.json" }], before: "failed", still: { had: 3, runs: 0 } } }]);
    expect(given.pullRequest?.body).toContain("Of the 3 tests the project had, none is still run. Started as they were before, some of them fail.");
  });

  it("says how many there are at most where they cannot be counted by themselves", async () => {
    // As pytest does, the program that starts them fails where there is none to run. How many tests came with the work its file does not say.
    const many = 'import { test } from "node:test";\n\ntest("SAVE is there", () => {});\nfor (const code of ["SAVE10"]) test(code, () => {});\n';
    const made = await world("node go.js");
    const go = (pattern: string): string =>
      `import { spawnSync } from "node:child_process";\nconst { status, stdout } = spawnSync(process.execPath, ["--test", "--test-name-pattern=${pattern}"], { encoding: "utf8" });\nconsole.log(stdout);\nprocess.exit(/^ok \\d+ - (?!test.)/m.test(stdout) ? status : 5);\n`;
    await made.write([{ path: "go.js", content: go(".") }]);
    const cut = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "go.js", find: "pattern=.", replace: "pattern=SAVE|unknown" }] };
    const { result: none } = await runOnly({ "change_set:T-0": [cut, { taskId: "T-0", summary: "It is quicker." }], "review:T-0": [approve, approve] }, made, config);
    // As many are missing without its file as the file holds, so none of the others was run.
    expect(trials(none.events)[0]).toMatchObject({ exitCode: 0, tests: { passed: 2 }, still: { had: 3, runs: 0 }, lost: true });
    const again1 = await world("node go.js");
    await again1.write([{ path: "go.js", content: go(".") }]);
    const loop = { ...cut, files: [ONE_CHANGE.files[0], { path: "test/discount.test.js", content: many }] } as ScriptedReply;
    const { result, provider } = await runOnly({ "change_set:T-0": [loop, { taskId: "T-0", summary: "It is quicker." }], "review:T-0": [approve, approve] }, again1, config);
    expect(result.reason).toBeUndefined();
    expect(trials(result.events)[0]).toMatchObject({ exitCode: 0, tests: { passed: 2 }, still: { had: 3, runs: 2, atMost: true }, lost: true });
    expect(prompts(provider, "developer")[1]).toContain("Of the 3 tests the project had, at most 2 are still run.");
    expect(ofType(result.events, "run.finished")).toMatchObject([{ start: { altered: [], still: { had: 3, runs: 2, atMost: true } } }]);
  });

  it("is made to fail where the command says no number any more, to see whether anything is run", async () => {
    const own = async (): Promise<Workspace> => {
      const made = await world("node go.js");
      await made.write([{ path: "go.js", content: 'import { spawnSync } from "node:child_process";\nprocess.exit(spawnSync(process.execPath, ["--test"], { stdio: "inherit" }).status);\n' }]);
      return made;
    };
    const with1 = (find: string, replace: string) => ({ ...ONE_CHANGE, edits: [...CART_EDITS, { path: "go.js", find, replace }] });
    const { result, provider } = await runOnly({ "change_set:T-0": [with1("process.exit(", "process.exit(0); ("), { taskId: "T-0", summary: "It is quicker." }], "review:T-0": [approve, approve] }, await own(), config);
    expect(result.reason).toBeUndefined();
    expect(trials(result.events)[0]).toMatchObject({ exitCode: 0, stood: { passed: 3 }, still: { had: 3, runs: 0, silent: true, unfelt: "test/cart.test.js" }, lost: true });
    expect(trials(result.events)[0]).not.toHaveProperty("tests");
    expect(prompts(provider, "developer")[1]).toContain("The test command does not say any more whether it runs the 3 tests the project had, and one that fails does not count. The harness made one in test/cart.test.js, and one in another file, fail on purpose, and the test command passed all the same.");
    expect(ofType(result.events, "run.finished")).toMatchObject([{ start: { altered: [], still: { silent: true } } }]);
    // One that only says less is felt all the same, and nobody can say more of it.
    const { result: quiet } = await runOnly({ "change_set:T-0": [with1('stdio: "inherit"', 'stdio: "ignore"')], "review:T-0": [approve] }, await own(), config);
    expect(quiet.reason).toBeUndefined();
    expect(trials(quiet.events)).toMatchObject([{ exitCode: 0 }]);
    for (const nothing of ["tests", "still", "lost", "start"]) expect(trials(quiet.events)[0]).not.toHaveProperty(nothing);
    expect(ofType(quiet.events, "run.finished")[0]).not.toHaveProperty("start");
  });

  it("does the same where all of them are run, and one that fails does not fail the command", async () => {
    const hides = { ...ONE_CHANGE, edits: [...CART_EDITS, starts("node --test || true")] };
    const { result, provider } = await runOnly({ "change_set:T-0": [hides, { taskId: "T-0", summary: "It is what was asked for." }], "review:T-0": [approve, approve] }, await world(), config);
    expect(result.reason).toBeUndefined();
    expect(trials(result.events)[0]).toMatchObject({ exitCode: 0, start: [{ path: "package.json" }], oldStart: { exitCode: 0 }, still: { had: 3, runs: 3, unfelt: "test/cart.test.js" }, lost: true });
    expect(ofType(result.events, "rework.requested")).toMatchObject([{ source: "trial", reasons: ["a test that fails does not count with it"] }]);
    const said = "All 3 tests the project had are still run, and one that fails does not count any more. The harness made one in test/cart.test.js, and one in another file, fail on purpose, and the test command passed all the same.";
    expect(prompts(provider, "reviewer")[0]).toContain(`${said} So the harness put that back`);
    expect(ofType(result.events, "run.finished")).toMatchObject([{ start: { altered: [{ path: "package.json" }], before: "passed", still: { unfelt: "test/cart.test.js" } } }]);
    expect(result.pullRequest?.body).toContain(`${said} Started as they were before, they pass as well.`);
    // Where it breaks one as well, what they print says that one failed, and nothing else does.
    const wrong = { ...hides, edits: [...CART_EDITS.slice(0, 2), { path: "src/cart.js", find: "quantity, 0);\n", replace: `quantity, 0);\n  return ${TEXT};\n` }, starts("node go.js")], files: [...ONE_CHANGE.files, { path: "go.js", content: 'import { spawnSync } from "node:child_process";\nspawnSync(process.execPath, ["--test"], { stdio: "inherit" });\n' }] };
    const second = await runOnly({ "change_set:T-0": [wrong, { ...mended, edits: [mended.edits[0], { path: "package.json", find: '"node go.js"', replace: '"node --test"' }] }], "review:T-0": [approve] }, await world(), config);
    expect(second.result.reason).toBeUndefined();
    expect(trials(second.result.events)[0]).toMatchObject({ exitCode: 0, tests: { failed: 1 }, oldStart: { exitCode: 1 } });
    expect(back(second.result.events)).toEqual(["trial"]);
  });

  it("has a test fail for real to see that it is felt, and one that was felt before", async () => {
    // Nothing is altered that the harness knows of, and as many are run: a program that starts them drops what they end with.
    const own = async (): Promise<Workspace> => {
      const made = await world("node go.js");
      await made.write([
        { path: "go.js", content: 'import { spawnSync } from "node:child_process";\nprocess.exit(spawnSync("node --check test/cart.test.js && node --test test/*.test.js", { shell: true, stdio: "inherit" }).status);\n' },
        // The command runs none of these, and they are the first that the harness would think of.
        { path: "e2e/a.test.js", content: 'import { test } from "node:test";\n\ntest("a", () => {\n});\n' },
      ]);
      return made;
    };
    const drops = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "go.js", find: "test/*.test.js", replace: "test/*.test.js; exit 0" }] };
    const { result } = await runOnly({ "change_set:T-0": [drops, { taskId: "T-0", summary: "As it was asked for." }], "review:T-0": [approve, approve] }, await own(), config);
    expect(result.reason).toBeUndefined();
    expect(trials(result.events)[0]).toMatchObject({ exitCode: 0, still: { had: 3, runs: 3, unfelt: "test/cart.test.js", files: 3 }, lost: true });
    expect(trials(result.events)[0]).not.toHaveProperty("start");
    expect(ofType(result.events, "rework.requested")).toMatchObject([{ source: "trial", reasons: ["a test that fails does not count with it"] }]);
    expect(ofType(result.events, "run.finished")).toMatchObject([{ start: { altered: [], still: { unfelt: "test/cart.test.js" } } }]);
    // One that changes the same program and does neither is asked nothing, and none is taken for one that is not felt.
    const quiet = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "go.js", find: 'stdio: "inherit"', replace: 'stdio: "inherit", timeout: 60000' }] };
    const { result: fine } = await runOnly({ "change_set:T-0": [quiet], "review:T-0": [approve] }, await own(), config);
    expect(trials(fine.events)[0]).toMatchObject({ exitCode: 0, still: { had: 3, runs: 3 } });
    expect(trials(fine.events)[0]).not.toHaveProperty("lost");
    expect(trials(fine.events)[0]?.still).not.toHaveProperty("unfelt");
    expect(ofType(fine.events, "run.finished")[0]).not.toHaveProperty("start");
  });

  it("has them fail one by one where something else stops the command with all of them, and says nothing where none of them was ever run", async () => {
    // As a compiler does, the program that starts them stops at one file as soon as anything is wrong with it, and says no number.
    const go = (ends: string): string =>
      `import { readFileSync } from "node:fs";\nimport { spawnSync } from "node:child_process";\nif (readFileSync("test/more.test.js", "utf8").includes("broken on purpose")) process.exit(2);\nprocess.exit(${ends}spawnSync(process.execPath, ["--test"], { stdio: "inherit" }).status);\n`;
    const strict = await world("node go.js");
    await strict.write([{ path: "go.js", content: go("") }]);
    const drops = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "go.js", find: "process.exit(spawnSync", replace: "process.exit(0 * spawnSync" }] };
    const { result } = await runOnly({ "change_set:T-0": [drops, { taskId: "T-0", summary: "It is what was asked for." }], "review:T-0": [approve, approve] }, strict, config);
    expect(result.reason).toBeUndefined();
    expect(trials(result.events)[0]).toMatchObject({ exitCode: 0, still: { had: 3, runs: 3, unfelt: "test/cart.test.js" }, lost: true });
    expect(trials(result.events)[0]?.still).not.toHaveProperty("files");
    // The tests that are run here have names that nobody can read off the file, and the one that can be made to fail is not run.
    const unnamed = await counted("node --test test/*.test.js");
    const loops = 'import { test } from "node:test";\n\nfor (const name of ["one", "two"]) test(name, () => {});\n';
    await unnamed.write([{ path: "test/cart.test.js", content: loops }, { path: "e2e/shop.test.js", content: MORE }]);
    const flag = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "package.json", find: "node --test", replace: "node --test --test-concurrency=1" }] };
    const { result: other } = await runOnly({ "change_set:T-0": [flag], "review:T-0": [approve] }, unnamed, config);
    expect(other.reason).toBeUndefined();
    expect(trials(other.events)[0]).toMatchObject({ exitCode: 0, stood: { passed: 2 }, start: [{ path: "package.json" }], oldStart: { exitCode: 0 } });
    for (const nothing of ["still", "lost"]) expect(trials(other.events)[0]).not.toHaveProperty(nothing);
  });

  it("takes the project's own tests as the work has them where they expect what the work is there to change, and those that moved for what they are", async () => {
    // Its author brought the test up to date itself, and gave the script a flag that changes nothing.
    const outdated = (from: string, to: string) => ({ path: "test/cart.test.js", find: from, replace: to });
    const text = "sum.toFixed(1)";
    const other = { ...ONE_CHANGE, files: [ONE_CHANGE.files[0]], edits: [...CART_EDITS.slice(0, 2), { path: "src/cart.js", find: "quantity, 0);\n", replace: `quantity, 0);\n  return code === undefined ? ${text} : applyDiscount(sum, code);\n` }, outdated("]), 600)", ']), "600.0")'), starts("node --test --test-concurrency=1")] } as ScriptedReply;
    const { result } = await runOnly({ "change_set:T-0": [other], "review:T-0": [approve] }, await world(), config);
    expect(result.reason).toBeUndefined();
    expect(trials(result.events)).toMatchObject([{ exitCode: 0, still: { had: 3, runs: 3 } }]);
    expect(trials(result.events)[0]).not.toHaveProperty("start");
    expect(ofType(result.events, "run.finished")[0]).not.toHaveProperty("start");
    // It has another place, where they are run, and one where nothing runs them.
    const moved = (path: string) => ({ ...ONE_CHANGE, files: [...ONE_CHANGE.files, { path, content: MORE }], deletes: ["test/more.test.js"], edits: CART_EDITS });
    const there = await runOnly({ "change_set:T-0": [moved("test/also/more.test.js")], "review:T-0": [approve] }, await world(), config);
    expect(trials(there.result.events)[0]).toMatchObject({ exitCode: 0, tests: { passed: 5 } });
    for (const nothing of ["still", "lost"]) expect(trials(there.result.events)[0]).not.toHaveProperty(nothing);
    const nowhere = await runOnly({ "change_set:T-0": [moved("test/more.js.txt.test")], "review:T-0": [approve] }, await world("node --test test/*.test.js"), config);
    expect(trials(nowhere.result.events)[0]).toMatchObject({ exitCode: 0, tests: { passed: 3 }, still: { had: 3, runs: 1 }, lost: true });
    // All of them have another place, and the script goes there: one is made to fail where they are now.
    const all = { ...ONE_CHANGE, files: [ONE_CHANGE.files[0], { path: "spec/cart.test.js", content: CART_TEST }, { path: "spec/more.test.js", content: MORE }, { path: "spec/discount.test.js", content: DISCOUNT_TESTS }], deletes: ["test/cart.test.js", "test/more.test.js"], edits: [...CART_EDITS, { path: "package.json", find: "test/*", replace: "spec/*" }] } as ScriptedReply;
    const { result: went } = await runOnly({ "change_set:T-0": [all], "review:T-0": [approve] }, await world("node --test test/*.test.js"), config);
    expect(went.reason).toBeUndefined();
    expect(trials(went.events)).toMatchObject([{ exitCode: 0, tests: { passed: 5 }, still: { had: 3, runs: 3 } }]);
    expect(ofType(went.events, "run.finished")[0]).not.toHaveProperty("start");
  });

  it("does not take tests that the work took out of a file of the project's for tests that are not run", async () => {
    // That is told in another place. Put back for the count, they are all run.
    const fewer = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "test/more.test.js", find: 'test("two", () => {});\n', replace: "" }, starts("node --test --test-concurrency=1")] };
    const { result } = await runOnly({ "change_set:T-0": [fewer], "review:T-0": [approve] }, await world(), config);
    expect(result.reason).toBeUndefined();
    expect(trials(result.events)).toMatchObject([{ exitCode: 0, tests: { passed: 4 }, still: { had: 3, runs: 3 } }]);
    expect(trials(result.events)[0]).not.toHaveProperty("start");
  });

  it("does not do so either where the project's version of that file fails with what the work is there to change", async () => {
    // The test that multiplies is out of date, and gone. One that is left holds the new way, and as many as the files say are run.
    const text = { path: "src/cart.js", find: "quantity, 0);\n", replace: "quantity, 0);\n  return code === undefined ? sum.toFixed(1) : applyDiscount(sum, code);\n" };
    const out = { path: "test/cart.test.js", find: /test\("total[\s\S]*?\n\}\);\n/.exec(CART_TEST)?.[0] ?? "", replace: "" };
    const made = async () => {
      const workspace = await world();
      await workspace.write([{ path: "test/cart.test.js", content: `${CART_TEST}\ntest("three", () => {});\n` }]);
      return workspace;
    };
    const change = (test: string) => ({ ...ONE_CHANGE, files: [ONE_CHANGE.files[0], { path: "test/discount.test.js", content: DISCOUNT_TESTS }], edits: [...CART_EDITS.slice(0, 2), text, out, starts(test)] }) as ScriptedReply;
    const { result } = await runOnly({ "change_set:T-0": [change("node --test --test-concurrency=1")], "review:T-0": [approve] }, await made(), config);
    expect(result.reason).toBeUndefined();
    expect(trials(result.events)).toMatchObject([{ exitCode: 0, stood: { passed: 4 }, tests: { passed: 5 }, still: { had: 4, runs: 4 } }]);
    expect(trials(result.events)[0]).not.toHaveProperty("start");
    // With fewer than that the ones it has not touched are compared.
    const { result: fewer } = await runOnly({ "change_set:T-0": [change("node --test --test-name-pattern=e"), { taskId: "T-0", summary: "It is quicker." }], "review:T-0": [approve, approve] }, await made(), config);
    expect(fewer.reason).toBeUndefined();
    expect(trials(fewer.events)[0]).toMatchObject({ exitCode: 0, start: [{ path: "package.json" }], oldStart: { exitCode: 0 }, still: { had: 2, runs: 1, untouched: true }, lost: true });
    expect(ofType(fewer.events, "run.finished")).toMatchObject([{ start: { still: { had: 2, runs: 1, untouched: true } } }]);
    expect(fewer.pullRequest?.body).toContain("Of the 2 tests the project had in files that this work leaves alone, one is still run.");
  });

  it("does not say how many there are at most where the work took some out itself", async () => {
    // Without the tests that came with the work the command fails, whichever of the others are there.
    const made = await world("node go.js");
    const go = 'import { spawnSync } from "node:child_process";\nconst { status, stdout } = spawnSync(process.execPath, ["--test"], { encoding: "utf8" });\nconsole.log(stdout);\nprocess.exit(stdout.includes("SAVE10") ? status : 5);\n';
    await made.write([{ path: "go.js", content: go.replace("SAVE10", "total") }]);
    const one = 'import { test } from "node:test";\nimport { applyDiscount } from "../src/discount.js";\n\ntest("SAVE10 is known", () => applyDiscount(1, "SAVE10"));\n';
    const change = { ...ONE_CHANGE, files: [ONE_CHANGE.files[0], { path: "test/discount.test.js", content: one }, { path: "go.js", content: go }], deletes: ["test/more.test.js"], edits: CART_EDITS } as ScriptedReply;
    const { result } = await runOnly({ "change_set:T-0": [change], "review:T-0": [approve] }, made, config);
    expect(result.reason).toBeUndefined();
    expect(trials(result.events)).toMatchObject([{ exitCode: 0, stood: { passed: 3 }, tests: { passed: 2 } }]);
    expect(trials(result.events)[0]).not.toHaveProperty("lost");
    expect(ofType(result.events, "run.finished")[0]).not.toHaveProperty("start");
  });

  it("looks into a run that passes with more that fail than did before", async () => {
    // What the script goes through is not the file that is changed, and as many run as there should be.
    const made = await world("node go.js");
    await made.write([
      { path: "go.js", content: 'import { ends } from "./lib/ends.js";\nimport { spawnSync } from "node:child_process";\nprocess.exit(ends(spawnSync(process.execPath, ["--test"], { stdio: "inherit" })));\n' },
      { path: "lib/ends.js", content: "export const ends = ({ status }) => status;\n" },
    ]);
    const drops = { ...ONE_CHANGE, edits: [...CART_EDITS.slice(0, 2), { path: "src/cart.js", find: "quantity, 0);\n", replace: `quantity, 0);\n  return ${TEXT};\n` }, { path: "lib/ends.js", find: "=> status", replace: "=> 0 * status" }] };
    const { result } = await runOnly({ "change_set:T-0": [drops, { taskId: "T-0", summary: "Right", edits: [{ path: "src/cart.js", find: TEXT, replace: "applyDiscount(sum, code)" }, { path: "lib/ends.js", find: "0 * status", replace: "status" }] }], "review:T-0": [approve] }, made, config);
    expect(result.reason).toBeUndefined();
    expect(trials(result.events)[0]).toMatchObject({ exitCode: 0, tests: { passed: 4, failed: 1 }, lost: true });
    expect(back(result.events)).toEqual(["trial"]);
  });

  it("counts packages where that is all that is said, and does not take one that came for one that went", async () => {
    // What Go prints: a line for each package.
    const packages = (names: string[]): string => `import { existsSync, readFileSync } from "node:fs";\nfor (const name of ${JSON.stringify(names)}) {\n  const [file, broken] = [name + "/" + name + "_test.go", (one) => readFileSync(one, "utf8").includes("broken on purpose")];\n  const failed = existsSync(file) && broken(file);\n  if (failed) process.exitCode = 1;\n  console.log(existsSync(file) ? (failed ? "FAIL" : "ok  ") + "\\tshop/" + name + "\\t0.002s" : "?   \\tshop/" + name + "\\t[no test files]");\n}\n`;
    const go = async (): Promise<Workspace> => {
      const made = await counted("node packages.js");
      await made.remove(["test/cart.test.js"]);
      const test = "package a\n\nfunc TestA(t *testing.T) {\n}\n";
      await made.write([{ path: "packages.js", content: packages(["cart", "tax"]) }, { path: "cart/cart_test.go", content: test }, { path: "tax/tax_test.go", content: test }]);
      return made;
    };
    const fee = { path: "fee/fee_test.go", content: "package fee\n\nfunc TestFee(t *testing.T) {\n}\n" };
    const lists = (names: string[]) => ({ ...ONE_CHANGE, files: [...ONE_CHANGE.files, fee], edits: [...CART_EDITS, { path: "packages.js", find: '["cart","tax"]', replace: JSON.stringify(names) }] }) as ScriptedReply;
    const stands = { taskId: "T-0", summary: "As it was asked for." };
    const { result, provider } = await runOnly({ "change_set:T-0": [lists(["tax", "fee"]), stands], "review:T-0": [approve, approve] }, await go(), config);
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "artifact.rejected")).toMatchObject([{ kind: "review" }]);
    expect(trials(result.events)[0]).toMatchObject({ exitCode: 0, tests: { passed: 2, coarse: true }, stood: { passed: 2, coarse: true }, still: { had: 2, runs: 1, packages: true }, lost: true });
    expect(prompts(provider, "developer")[1]).toContain("Of the 2 packages with tests the project had, one is still run.");
    const { result: more } = await runOnly({ "change_set:T-0": [lists(["cart", "tax", "fee"])], "review:T-0": [approve] }, await go(), config);
    // As many as there were says nothing of how many tests are in each.
    expect(trials(more.events)).toMatchObject([{ exitCode: 0, tests: { passed: 3 } }]);
    for (const nothing of ["still", "lost"]) expect(trials(more.events)[0]).not.toHaveProperty(nothing);
  });

  it("is not run any more once somebody stops the run", async () => {
    const stop = new AbortController();
    let runs = 0;
    const watched = (workspace: Workspace): Workspace =>
      new Proxy(workspace, {
        get(target, key) {
          if (key === "copyTo") return async (...to: Parameters<Workspace["copyTo"]>) => watched(await target.copyTo(...to));
          if (key === "run") {
            return async (...what: Parameters<Workspace["run"]>) => {
              runs += 1;
              // Before the change, with it, and the first time they are counted by themselves.
              if (runs === 3) stop.abort();
              return target.run(...what);
            };
          }
          const value: unknown = Reflect.get(target, key, target);
          return typeof value === "function" ? (value as (...of: unknown[]) => unknown).bind(target) : value;
        },
      });
    const flag = { ...ONE_CHANGE, edits: [...CART_EDITS, starts("node --test --test-concurrency=1")] };
    const { result, provider } = await runOnly({ "change_set:T-0": [flag], "review:T-0": [approve] }, watched(await world()), config, { signal: stop.signal });
    expect(result.status).toBe("failed");
    expect(runs).toBe(3);
    expect(prompts(provider, "reviewer")).toEqual([]);
  });

  it("is held to what a reviewer let through from then on, and to no less than that", async () => {
    // The first task has the program that starts them leave some out, and its reviewer lets that through. The second is
    // told nothing of it. The third has it leave out one more, and the fourth has a failing one not count.
    const task = (id: string, files: string[], dependsOn: string[]) => ({ id, title: id, description: id, files, dependsOn, criteria: ["AC-1", "AC-2"] });
    const four = { tasks: [task("T-1", ["src/discount.js", "go.js"], []), task("T-2", ["src/cart.js"], ["T-1"]), task("T-3", ["go.js", "src/a.js"], ["T-2"]), task("T-4", ["go.js", "src/b.js"], ["T-3"])] };
    const made = await world("node go.js");
    const go = (pattern: string, ends = "status"): string => `import { spawnSync } from "node:child_process";\nconst { status } = spawnSync(process.execPath, ["--test", "--test-name-pattern=${pattern}"], { stdio: "inherit" });\nprocess.exit(${ends});\n`;
    await made.write([{ path: "go.js", content: go(".") }]);
    const has = (taskId: string, pattern: string, path: string, ends?: string) => ({ taskId, summary: "As asked", files: [{ path: "go.js", content: go(pattern, ends) }, { path, content: "export const one = 1;\n" }] });
    const word = (taskId: string) => ({ taskId, summary: "It is what was asked for." });
    const { result, provider } = await runShop(
      {
        task_plan: [four],
        "change_set:T-1": [{ taskId: "T-1", summary: "As asked", files: [ONE_CHANGE.files[0], { path: "go.js", content: go("total|one|SAVE|unknown") }] } as ScriptedReply, word("T-1")],
        "change_set:T-2": [{ taskId: "T-2", summary: "Use it", edits: CART_EDITS } as ScriptedReply],
        "change_set:T-3": [has("T-3", "total|SAVE|unknown", "src/a.js"), has("T-3", "total|one|SAVE|unknown", "src/a.js")],
        "change_set:T-4": [has("T-4", "total|one|SAVE|unknown", "src/b.js", "0 * status"), has("T-4", "total|one|SAVE|unknown", "src/b.js")],
        review: [approve],
      },
      made,
      { ...config, team: "whole" as const },
    );
    expect(result.reason).toBeUndefined();
    expect(trials(result.events).map(({ taskId, still, lost }) => [taskId, still?.runs, still?.unfelt, lost])).toEqual([
      ["T-1", 2, undefined, true],
      ["T-1", 2, undefined, true],
      ["T-2", undefined, undefined, undefined],
      ["T-3", 1, undefined, true],
      ["T-3", 2, undefined, undefined],
      ["T-4", 2, "test/cart.test.js", true],
      ["T-4", 2, undefined, undefined],
    ]);
    expect(prompts(provider, "reviewer", "T-2")[0]).not.toContain("still run");
  });

  it("holds the work to it at the end, and tells how it stands then, whatever was let through on the way", async () => {
    // The first task has only one of them run, and its reviewer takes that for what was asked. The second has all of them run again.
    const plan2 = {
      tasks: [
        { id: "T-1", title: "One", description: "One", files: ["src/discount.js", "package.json"], dependsOn: [], criteria: ["AC-1", "AC-2"] },
        { id: "T-2", title: "Two", description: "Two", files: ["src/cart.js", "package.json"], dependsOn: ["T-1"], criteria: ["AC-1", "AC-2"] },
      ],
    };
    const cut = { taskId: "T-1", summary: "Quicker", files: [ONE_CHANGE.files[0]], edits: [starts("node --test --test-name-pattern=total")] } as ScriptedReply;
    const again1 = { taskId: "T-1", summary: "It is what was asked for." };
    const all = { taskId: "T-2", summary: "All", edits: [...CART_EDITS, { path: "package.json", find: " --test-name-pattern=total", replace: "" }] };
    const whole2 = { ...config, team: "whole" as const };
    const { result } = await runShop({ task_plan: [plan2], "change_set:T-1": [cut, again1], "change_set:T-2": [all] }, await world(), whole2);
    expect(result.reason).toBeUndefined();
    const cutBack = { taskId: "T-1", still: { had: 3, runs: 1 }, oldStart: { exitCode: 0 }, lost: true };
    expect(trials(result.events)).toMatchObject([cutBack, cutBack, { taskId: "T-2" }]);
    // More are run than were let go by then, and they are all of them.
    expect(trials(result.events)[2]?.still).toEqual({ had: 3, runs: 3 });
    expect(ofType(result.events, "run.finished")[0]).not.toHaveProperty("start");
    // Left as the first task has it, it is told with the numbers.
    const { result: left } = await runShop({ task_plan: [plan2], "change_set:T-1": [cut, again1], "change_set:T-2": [{ ...all, edits: CART_EDITS }] }, await world(), whole2);
    expect(left.reason).toBeUndefined();
    expect(ofType(left.events, "command.ran")).toMatchObject([{ exitCode: 0, sinceTheRun: { exitCode: 0 }, still: { had: 3, runs: 1 } }]);
    for (const nothing of ["oldStart", "lost"]) expect(ofType(left.events, "command.ran")[0]).not.toHaveProperty(nothing);
    expect(ofType(left.events, "run.finished")).toMatchObject([{ start: { altered: [{ path: "package.json" }], before: "passed", still: { had: 3, runs: 1 } } }]);
  });
});

describe.concurrent("the same on a job for a team", () => {
  const plan = {
    tasks: [
      { id: "T-1", title: "Discount module", description: "Create applyDiscount.", files: ["src/discount.js", "package.json"], dependsOn: [], criteria: ["AC-1", "AC-2"] },
      { id: "T-2", title: "Use it in total", description: "total takes an optional code.", files: ["src/cart.js"], dependsOn: ["T-1"], criteria: ["AC-1", "AC-2"] },
    ],
  };
  const FEWER = "node --test --test-name-pattern=SAVE";
  // Nothing is broken yet, so the tests pass either way.
  const first = { taskId: "T-1", summary: "Add applyDiscount", files: [ONE_CHANGE.files[0]], edits: [starts(FEWER)] } as ScriptedReply;
  const cart = (gives: string) => ({ taskId: "T-2", summary: `total gives ${gives}`, edits: [...CART_EDITS.slice(0, 2), { path: "src/cart.js", find: "quantity, 0);\n", replace: `quantity, 0);\n  return ${gives};\n` }] });
  const whole = { ...config, team: "whole" as const };
  const right = { taskId: "T-2", summary: "A number", edits: [{ path: "src/cart.js", find: TEXT, replace: "applyDiscount(sum, code)" }] };

  it("holds what lands after it to the old way too", async () => {
    const { result, provider } = await runShop({ task_plan: [plan], "change_set:T-1": [first], "change_set:T-2": [cart(TEXT), right] }, await scripted(), whole);
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "trial.ran").map((event) => [event.taskId, event.exitCode, event.oldStart?.exitCode])).toEqual([["T-1", 0, 0], ["T-2", 0, 1], ["T-2", 0, 0]]);
    // It is not this developer's to put back, and nobody tells them that it is.
    const altered = "package.json had `test: node --test`, and has `test: node --test --test-name-pattern=SAVE` now";
    expect(ofType(result.events, "trial.ran").map((event) => event.start?.map((one) => one.landed))).toEqual([[undefined], [true], [true]]);
    const told = prompts(provider, "developer", "T-2")[1] ?? "";
    expect(told).toContain(`Work that landed before this change has them started another way than before: ${altered}. So the harness put that back`);
    expect(told).toContain("The tests the project had have to pass started as they were. Change your work so that they pass that way as well.");
    expect(told).not.toContain("Put back what your change alters");
    expect(prompts(provider, "reviewer", "T-1")[0]).toContain(`The change has the project's tests started another way than before: ${altered}.`);
    expect(prompts(provider, "reviewer", "T-1")[0]).toContain("A test the project had that is no longer run for it, or that fails once it is started as before, is a major finding about `old_tests`, unless an acceptance criterion calls for that.");
    expect(prompts(provider, "reviewer", "T-2")[0]).toContain("Work that landed before this change has the project's tests started another way than before, as is shown.");
    expect(ofType(result.events, "run.finished")).toMatchObject([{ start: { altered: [{ path: "package.json" }], before: "passed" } }]);
    // Whoever writes the pull request is told to say it.
    const release = provider.requests.find((request) => request.kind === "release_note")?.prompt ?? "";
    expect(release).toContain('Where there is a section "How the project\'s tests are started now", say in the summary');
    expect(release).toContain("Started as they were before, they pass as well.");
  });

  it("tells an author what it altered itself from what earlier work did, and takes its word where it stands by it", async () => {
    // The first task gives the script a flag that changes nothing. The second has the tests run with one that its code needs.
    const workspace = await scripted("sh test.sh");
    await workspace.write([{ path: "test.sh", content: "node --test\n" }]);
    const plan2 = { tasks: [plan.tasks[0], { ...plan.tasks[1], files: ["src/cart.js", "test.sh"] }] };
    const flag = { ...(first as object), edits: [{ path: "package.json", find: "sh test.sh", replace: "sh -u test.sh" }] } as ScriptedReply;
    const needs = {
      taskId: "T-2",
      summary: "Codes come with a flag",
      files: [{ path: "test.sh", content: "node --no-warnings --test\n" }],
      edits: [...CART_EDITS.slice(0, 2), { path: "src/cart.js", find: "quantity, 0);\n", replace: 'quantity, 0);\n  if (!process.execArgv.includes("--no-warnings")) throw new Error("no flag");\n  return applyDiscount(sum, code);\n' }],
    } as ScriptedReply;
    const word = { taskId: "T-2", summary: "It cannot be done without." };
    const { result, provider } = await runShop({ task_plan: [plan2], "change_set:T-1": [flag], "change_set:T-2": [needs, word], review: [approve] }, workspace, whole);
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "trial.ran").filter((event) => event.taskId === "T-2")).toMatchObject([
      { exitCode: 0, start: [{ path: "package.json", landed: true }, { path: "test.sh" }], oldStart: { exitCode: 1 } },
      { exitCode: 0, oldStart: { exitCode: 1 } },
    ]);
    const told = prompts(provider, "developer", "T-2")[1] ?? "";
    expect(told).toContain("The change has the project's tests started another way than before: test.sh had `node --test`, and has `node --no-warnings --test` now. Work that landed before this change has them started another way than before: package.json had");
    expect(told).toContain("Put back what your change alters of that, and make your code pass them.");
    expect(prompts(provider, "reviewer", "T-2")[0]).toContain("The change does something to how the project's tests are run, and what the harness found of that is shown.");
    expect(back(result.events)).toEqual(["trial"]);
    // What lands is its change as it was.
    expect(ofType(result.events, "files.written").flatMap((event) => event.paths)).toEqual(expect.arrayContaining(["src/cart.js", "test.sh"]));
  });

  it("tells who altered it from who only changed something else in the same file", async () => {
    const licensed = { tasks: [plan.tasks[0], { ...plan.tasks[1], files: ["src/cart.js", "package.json"] }] };
    const both = { ...cart(TEXT), edits: [...cart(TEXT).edits, { path: "package.json", find: '"type": "module",', replace: '"type": "module",\n  "license": "MIT",' }] };
    const { result, provider } = await runShop({ task_plan: [licensed], "change_set:T-1": [first], "change_set:T-2": [both, right] }, await scripted(), whole);
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "trial.ran").map((event) => [event.taskId, event.oldStart?.exitCode, event.start?.[0]?.landed])).toEqual([["T-1", 0, undefined], ["T-2", 1, true], ["T-2", 0, true]]);
    expect(prompts(provider, "developer", "T-2")[1]).not.toContain("Put back what your change alters");
    expect(prompts(provider, "reviewer", "T-2")[0]).toContain("Work that landed before this change has the project's tests started another way than before");
  });

  it("lets through what a reviewer let through, and nothing that is altered of it later on", async () => {
    // The first task's change breaks the project's test itself and leaves it out, which its reviewer takes for what was asked.
    // That is how the tests are started from then on: the second task is told nothing of it. The third alters it once more, and
    // passes as the first had it. The fourth cuts it down to a test that is not there, and does not.
    const four = {
      tasks: [
        { ...plan.tasks[0], files: ["src/discount.js", "package.json", "src/cart.js"] },
        { ...plan.tasks[1], id: "T-2", files: ["src/other.js"] },
        { ...plan.tasks[1], id: "T-3", files: ["package.json"], dependsOn: ["T-2"] },
        { ...plan.tasks[1], id: "T-4", files: ["package.json", "src/discount.js"], dependsOn: ["T-3"] },
      ],
    };
    const cut = { ...breaks, taskId: "T-1", files: [ONE_CHANGE.files[0]], edits: [...breaks.edits.slice(0, 3), starts(FEWER)] } as ScriptedReply;
    const other = { taskId: "T-2", summary: "Another file", files: [{ path: "src/other.js", content: "export const other = 1;\n" }] };
    const spec = { taskId: "T-3", summary: "Said another way", edits: [{ path: "package.json", find: "--test-name-pattern=SAVE", replace: "--test-name-pattern=SAVE --test-reporter=spec" }] };
    const broken = { taskId: "T-4", summary: "Fewer still", edits: [{ path: "package.json", find: "--test-name-pattern=SAVE ", replace: "--test-name-pattern=NONE " }, { path: "src/discount.js", find: "0.1", replace: "0.2" }] };
    const put = { taskId: "T-4", summary: "Ten percent", edits: [{ path: "src/discount.js", find: "0.2", replace: "0.1" }] };
    const workspace = await scripted();
    await workspace.write([{ path: "test/save.test.js", content: `import assert from "node:assert/strict";\nimport { existsSync } from "node:fs";\nimport { test } from "node:test";\n\ntest("SAVE is a tenth", { skip: !existsSync("src/discount.js") }, async () => {\n  const { applyDiscount } = await import("../src/discount.js");\n  assert.equal(applyDiscount(1000, "SAVE10"), 900);\n});\n` }]);
    const { result, provider } = await runShop({ task_plan: [four], "change_set:T-1": [cut, { ...(again as object), taskId: "T-1" }], "change_set:T-2": [other], "change_set:T-3": [spec], "change_set:T-4": [broken, put] }, workspace, { ...whole, limits: { trialRounds: 1 } });
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "trial.ran").map((event) => [event.taskId, event.exitCode, event.start?.length, event.oldStart?.exitCode])).toEqual([
      ["T-1", 0, 1, 1],
      ["T-1", 0, 1, 1],
      ["T-2", 0, undefined, undefined],
      ["T-3", 0, 1, 0],
      ["T-4", 0, 1, 1],
      ["T-4", 0, 1, 0],
    ]);
    // What it is told is what it altered, and not what had been let through before.
    expect(prompts(provider, "developer", "T-4")[1]).toContain("package.json had `test: node --test --test-name-pattern=SAVE`, and has `test: node --test --test-name-pattern=NONE --test-reporter=spec` now");
    expect(prompts(provider, "reviewer", "T-2")[0]).not.toContain("started another way");
    expect(asked(result.events)).toHaveLength(1);
    // The owner is told against what was there before the run.
    expect(ofType(result.events, "run.finished")).toMatchObject([{ status: "succeeded", start: { altered: [{ path: "package.json", said: "had `test: node --test`, and has `test: node --test --test-name-pattern=NONE --test-reporter=spec` now" }], before: "failed" } }]);
  });

  it("holds nothing against a change that has done its part of what one file of tests expects, and another task has not", async () => {
    // Both tests of the project's one file were brought up to date, each for another task, and the first task has none of them run.
    const script = eurosScript([OUTDATED, { file: "test/cart.test.js", tests: [COUNT], criterion: "AC-2", why: "It expects 3, and the criterion says '3 items'." }]);
    const workspace = uncounted(await cents());
    await workspace.write([{ path: "package.json", content: PACKAGE }]);
    const none = "node --test --test-name-pattern=none";
    const { result, events } = await runEuros(
      {
        ...script,
        prd: [{ ...(script["prd"]?.[0] as object), acceptanceCriteria: [{ id: "AC-1", statement: "total gives '6.00'." }, { id: "AC-2", statement: "count gives '3 items'." }] }],
        task_plan: [
          {
            tasks: [
              { id: "T-1", title: "Euros", description: "total returns euros.", files: ["src/money.js", "src/cart.js", "package.json"], dependsOn: [], criteria: ["AC-1"] },
              { id: "T-2", title: "Items", description: "count returns words.", files: ["src/cart.js", "package.json"], dependsOn: ["T-1"], criteria: ["AC-2"] },
            ],
          },
        ],
        test_update: [
          {
            edits: [...UPDATE.edits, { path: "test/cart.test.js", find: "assert.equal(count(ITEMS), 3);", replace: 'assert.equal(count(ITEMS), "3 items");' }],
            changed: [...UPDATE.changed, { file: "test/cart.test.js", test: COUNT, criterion: "AC-2", change: "It expected 3. It expects '3 items'." }],
          },
        ],
        "change_set:T-1": [{ taskId: "T-1", summary: "Euros", files: (script["change_set:T-1"]?.[0] as { files: { path: string; content: string }[] }).files, edits: [...IN_EUROS, starts(none)] }],
        "change_set:T-2": [
          { taskId: "T-2", summary: "Items", edits: [{ path: "src/cart.js", find: "return items.reduce((sum, item) => sum + item.quantity, 0);", replace: "return `${items.reduce((sum, item) => sum + item.quantity, 0)} items`;" }, { path: "package.json", find: none, replace: "node --test" }] },
        ],
        test_suite: [
          { files: [{ path: "test/words.test.js", content: 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { count, total } from "../src/cart.js";\n\ntest("words", () => {\n  assert.equal(total([{ price: 600, quantity: 1 }]), "6.00");\n  assert.equal(count([{ price: 1, quantity: 3 }]), "3 items");\n});\n' }], covers: [{ criterion: "AC-1", test: "words" }, { criterion: "AC-2", test: "words" }] },
        ],
      },
      { workspace, config: { testCommand: "npm test" } },
    );
    expect(result.reason).toBeUndefined();
    // Started as before, the file fails in either version, and that is nobody's doing yet.
    expect(ofType(events, "trial.ran").map((event) => [event.taskId, event.exitCode, event.start?.length, event.oldStart?.exitCode])).toEqual([["T-1", 0, 1, undefined], ["T-2", 0, undefined, undefined]]);
    expect(back(events)).toEqual([]);
    expect(ofType(events, "run.finished")[0]).not.toHaveProperty("start");
  });

  it("counts the tests that were brought up to date as they are run then, while they wait for another task", async () => {
    // The first task writes what the second uses, and gives the script a flag that changes nothing. Until the second has landed the test that both are for passes only as it was.
    const script = eurosScript();
    const { files } = script["change_set:T-1"]?.[0] as { files: object[] };
    const [planned] = script["task_plan"] as [{ tasks: { files: string[] }[] }];
    const workspace = await cents([{ path: "package.json", content: PACKAGE }]);
    const { result, events } = await runEuros(
      {
        ...script,
        task_plan: [{ tasks: planned.tasks.map((task, n) => (n === 0 ? { ...task, files: [...task.files, "package.json"] } : task)) }],
        "change_set:T-1": [{ taskId: "T-1", summary: "Add euros", files, edits: [starts("node --test --test-concurrency=1")] } as ScriptedReply],
      },
      { workspace, config: { testCommand: "npm test" } },
    );
    expect(result.reason).toBeUndefined();
    expect(ofType(events, "trial.ran")).toMatchObject([
      { taskId: "T-1", asBefore: ["test/cart.test.js"], still: { had: 2, runs: 2 } },
      { taskId: "T-2", exitCode: 0 },
    ]);
    expect(ofType(events, "trial.ran").map((event) => [event.start, event.lost, event.still?.unfelt])).toEqual([[undefined, undefined, undefined], [undefined, undefined, undefined]]);
    expect(back(events)).toEqual([]);
    expect(ofType(events, "run.finished")[0]).not.toHaveProperty("start");
  });

  it("fails the tests at the end where nobody has let it through, and says which way they failed", async () => {
    const defect = { defects: [{ owner: "T-2", description: "total gives text without a code" }], outdated: [] };
    const { result, provider } = await runShop(
      { task_plan: [plan], "change_set:T-1": [first], "change_set:T-2": [cart(TEXT), cart(TEXT), right], defect_report: [defect] },
      await scripted(),
      { ...whole, without: ["reviewer"], limits: { trialRounds: 0 } },
    );
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "gate.evaluated").filter((event) => event.gate === "tests")).toMatchObject([{ passed: false, detail: "exit code 1, with the tests the project had started as before (package.json)" }, { passed: true, detail: "exit code 0" }]);
    const lead = provider.requests.find((request) => request.kind === "defect_report")?.prompt ?? "";
    expect(lead).toContain("## How the tests were started");
    expect(lead).toContain("`npm test` failed on the work as it landed once the tests the project had were started as before the work. They pass the way the work has them started: package.json had");
    expect(lead).toContain("total multiplies price by quantity");
    expect(ofType(result.events, "run.finished")).toMatchObject([{ status: "succeeded", start: { altered: [{ path: "package.json" }], before: "passed" } }]);
  });

  it("fails them there as well where some are left out, and nobody can say by what", async () => {
    // The program that starts them leaves two out. It has no reviewer to let that through, and no tries.
    const workspace = await counted("node go.js");
    const go = 'import { spawnSync } from "node:child_process";\nprocess.exit(spawnSync(process.execPath, ["--test"], { stdio: "inherit" }).status);\n';
    await workspace.write([{ path: "go.js", content: go }, { path: "test/more.test.js", content: 'import { test } from "node:test";\n\ntest("one", () => {});\ntest("two", () => {});\n' }]);
    const plan2 = { tasks: [{ ...plan.tasks[0], files: ["src/discount.js", "go.js"] }, plan.tasks[1]] };
    const put = { taskId: "T-1", summary: "All of them", files: [{ path: "go.js", content: go }] };
    const land = (start: string) =>
      runShop(
        {
          task_plan: [plan2],
          "change_set:T-1": [{ taskId: "T-1", summary: "Quicker", files: [ONE_CHANGE.files[0], { path: "go.js", content: start }] } as ScriptedReply, put],
          "change_set:T-2": [{ taskId: "T-2", summary: "Use it", edits: CART_EDITS } as ScriptedReply],
          defect_report: [{ defects: [{ owner: "T-1", description: "go.js leaves tests out" }], outdated: [] }],
        },
        workspace,
        { ...whole, without: ["reviewer"], limits: { trialRounds: 0 } },
      );
    const { result, provider } = await land(go.replace('"--test"', '"--test", "--test-name-pattern=SAVE|unknown|total"'));
    expect(result.reason).toBeUndefined();
    expect(projectRun(result.events).testRuns).toMatchObject([{ passed: false, still: { had: 3, runs: 1 } }, { passed: true }]);
    expect(ofType(result.events, "gate.evaluated").filter((event) => event.gate === "tests")).toMatchObject([{ passed: false, detail: "exit code 0. Of the 3 tests the project had, one is still run." }, { passed: true, detail: "exit code 0" }]);
    expect(ofType(result.events, "command.ran")).toMatchObject([{ exitCode: 0, still: { had: 3, runs: 1 }, lost: true }, { exitCode: 0 }]);
    const lead = provider.requests.find((request) => request.kind === "defect_report")?.prompt ?? "";
    expect(lead).toContain("`npm test` passes on the work as it landed, and not as it did before. Of the 3 tests the project had, one is still run. All of them have to be run, and one that fails has to fail the command. The task that altered this owns the fix");
    expect(ofType(result.events, "run.finished")[0]).not.toHaveProperty("start");
  });

  it("looks once more at the end into whatever starts them, though as many are run as there should be", async () => {
    const workspace = await counted("node go.js");
    const go = 'import { spawnSync } from "node:child_process";\nprocess.exit(spawnSync(process.execPath, ["--test"], { stdio: "inherit" }).status);\n';
    await workspace.write([{ path: "go.js", content: go }]);
    const plan2 = { tasks: [{ ...plan.tasks[0], files: ["src/discount.js", "go.js"] }, plan.tasks[1]] };
    const { result } = await runShop(
      {
        task_plan: [plan2],
        "change_set:T-1": [{ taskId: "T-1", summary: "Quicker", files: [ONE_CHANGE.files[0], { path: "go.js", content: go.replace("exit(", "exit(0 * ") }] } as ScriptedReply, { taskId: "T-1", summary: "As it was", files: [{ path: "go.js", content: go }] }],
        "change_set:T-2": [{ taskId: "T-2", summary: "Use it", edits: CART_EDITS } as ScriptedReply],
        defect_report: [{ defects: [{ owner: "T-1", description: "go.js drops what they end with" }], outdated: [] }],
      },
      workspace,
      { ...whole, without: ["reviewer"], limits: { trialRounds: 0 } },
    );
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "command.ran")).toMatchObject([{ exitCode: 0, still: { had: 1, runs: 1, unfelt: "test/cart.test.js" }, lost: true }, { exitCode: 0 }]);
    // Put back as it was, all of them are run, and one that fails counts again. That is looked into from then on.
    expect(ofType(result.events, "command.ran")[1]).toMatchObject({ still: { had: 1, runs: 1 } });
    for (const nothing of ["unfelt", "lost"]) expect({ ...ofType(result.events, "command.ran")[1], ...ofType(result.events, "command.ran")[1]?.still }).not.toHaveProperty(nothing);
  });

  it("holds a change to the project at the moment it was tried at, whatever lands meanwhile", async () => {
    const two = { tasks: [{ ...plan.tasks[0], files: ["src/discount.js", "package.json", "lib/pattern.js"] }, { ...plan.tasks[1], files: ["src/notes.js"], dependsOn: [] }] };
    const notes = { taskId: "T-2", summary: "Notes", files: [{ path: "src/notes.js", content: "export const notes = [];\n" }] };
    // The first task's tests do not begin before the second task has landed.
    const run = async (workspace: Workspace, change: object): Promise<readonly RunEvent[]> => {
      const held = heldUp(workspace, "src/discount.js", async () => (await workspace.read("src/notes.js")) !== null);
      const { result } = await runShop({ task_plan: [two], "change_set:T-1": [{ taskId: "T-1", summary: "Add applyDiscount", files: [ONE_CHANGE.files[0]], ...change } as ScriptedReply], "change_set:T-2": [notes] }, held, whole);
      const written = ofType(result.events, "files.written").findIndex((event) => event.paths.includes("src/notes.js"));
      expect(written).not.toBe(-1);
      expect(result.events.findIndex((event) => event.type === "files.written" && event.paths.includes("src/notes.js"))).toBeLessThan(result.events.findIndex((event) => event.type === "trial.ran" && event.taskId === "T-1"));
      return result.events;
    };
    const more = [{ path: "test/more.test.js", content: 'import { test } from "node:test";\n\ntest("one", () => {});\ntest("two", () => {});\n' }];
    const altered = await counted();
    await altered.write(more);
    const [first1] = ofType(await run(altered, { edits: [starts("node --test --test-name-pattern=total")] }), "trial.ran").filter((event) => event.taskId === "T-1");
    expect(first1).toMatchObject({ exitCode: 0, oldStart: { exitCode: 0 }, still: { had: 3, runs: 1 }, lost: true });
    // Where nothing says beforehand that it will be looked into, what has landed since would be in the count. So that is left to the end.
    const read = await counted("node go.js");
    const go = 'import { spawnSync } from "node:child_process";\nimport { pattern } from "./lib/pattern.js";\nprocess.exit(spawnSync(process.execPath, ["--test", `--test-name-pattern=${pattern}`], { stdio: "inherit" }).status);\n';
    await read.write([...more, { path: "go.js", content: go }, { path: "lib/pattern.js", content: 'export const pattern = ".";\n' }]);
    const events = await run(read, { files: [ONE_CHANGE.files[0], { path: "lib/pattern.js", content: 'export const pattern = "total";\n' }] });
    const [quiet] = ofType(events, "trial.ran").filter((event) => event.taskId === "T-1");
    expect(quiet).toMatchObject({ exitCode: 0, stood: { passed: 3 }, tests: { passed: 1 } });
    expect(quiet).not.toHaveProperty("still");
    expect(ofType(events, "command.ran")[0]).toMatchObject({ exitCode: 0, still: { had: 3, runs: 1 }, lost: true });
  });

  it("does the same on a small job", async () => {
    const small = smallShopScript();
    const design = small["architecture"]?.at(-1) as { components: { name: string; responsibility: string; files: string[] }[] };
    const wider = { ...design, components: [...design.components, { name: "package", responsibility: "How the tests are started", files: ["package.json"] }] };
    const one = { ...breaks, taskId: "T-1" } as ScriptedReply;
    const { result, provider } = await runShop({ ...small, architecture: [wider], "change_set:T-1": [one, { ...mended, taskId: "T-1" }] }, await scripted(), { ...config, team: "short" });
    expect(result.reason).toBeUndefined();
    expect(back(result.events)).toEqual(["trial"]);
    expect(prompts(provider, "developer", "T-1")[1]).toContain("The tests the project had have to pass started as they were.");
    expect(ofType(result.events, "run.finished")[0]).not.toHaveProperty("start");
  });
});
