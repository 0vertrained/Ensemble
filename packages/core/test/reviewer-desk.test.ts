/**
 * A reviewer that tries a change out before it says what is wrong with it: at a desk, a copy of the project with the
 * change on it, shut in as a developer's is. Where there is no sandbox nobody is given commands, and these tests say
 * nothing. The replies are scripted. The files, the commands, the tests and the log are real.
 */
import { readdir } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { type RunEvent, type ScriptedProvider, type ScriptedReply, type Workspace } from "../src/index.js";
import { tempWorkspace } from "./helpers.js";
import { CART_EDITS, DISCOUNT_TESTS, ONE_CHANGE, runOnly, runShop, shop, shopScript, smallShopScript } from "./shop.js";

const ofType = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T) => events.filter((event): event is Extract<RunEvent, { type: T }> => event.type === type);
const prompts = (provider: ScriptedProvider, role: string, subject = "T-0"): string[] => provider.requests.filter((request) => request.role === role && request.subject === subject).map((request) => request.prompt);
const approve = { verdict: "approve", findings: [] };
const no = (...findings: object[]): ScriptedReply => ({ verdict: "request_changes", findings });
const run = (command: string): ScriptedReply => ({ use_tools: [{ tool: "run", command }] });
const passed = (events: readonly RunEvent[]) => ofType(events, "gate.evaluated").filter((event) => event.gate === "review").map((event) => event.passed);
const asked = (events: readonly RunEvent[]): string[] => ofType(events, "artifact.rejected").filter((event) => event.kind === "review").flatMap((event) => event.errors);
const ran = (events: readonly RunEvent[]) => ofType(events, "tool.used").filter((event) => event.tool === "run").map((event) => [event.role, event.target]);

const OWN = "test/discount.test.js";
const price = (code: string): string => `node --input-type=module -e "import { total } from './src/cart.js'; console.log('total', total([{ price: 1000, quantity: 1 }], '${code}'))"`;
/** What a reviewer says without having tried it, and is wrong about: the change takes ten percent off. */
const wrong = { severity: "blocker", file: "src/discount.js", comment: "The code takes nothing off.", about: "code", shows: "total of 1000 with SAVE10 gives 1000 and should give 900" };
const letters = { severity: "major", file: "src/discount.js", comment: "A code in small letters is not known.", about: "code", shows: "total(items, 'save10') gives the full price and should give ten percent off" };
const anyLetters = { taskId: "T-0", summary: ONE_CHANGE.summary, edits: [{ path: "src/discount.js", find: "CODES[code]", replace: "CODES[code?.toUpperCase()]" }] };
const TRY = "You hold this change up for what its code does, and ran nothing at your desk";
const config = { trial: true, commands: true };
const isolated = (await shop()).isolated;

describe("a reviewer where commands are not shut in", () => {
  it("is given none, whatever the run allows, and is not asked to use any", async () => {
    let ranAny = 0;
    const open = new Proxy(await shop(), {
      get(target, key) {
        if (key === "isolated") return false;
        if (key === "copyTo") return async (...to: Parameters<Workspace["copyTo"]>) => new Proxy(await target.copyTo(...to), { get: (copy, of) => (of === "isolated" ? false : of === "run" ? async (...what: Parameters<Workspace["run"]>) => (what[0].startsWith("echo") ? ((ranAny += 1), copy.run(...what)) : copy.run(...what)) : typeof Reflect.get(copy, of, copy) === "function" ? (Reflect.get(copy, of, copy) as (...a: unknown[]) => unknown).bind(copy) : Reflect.get(copy, of, copy)) });
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? (value as (...of: unknown[]) => unknown).bind(target) : value;
      },
    });
    const { result, provider } = await runOnly({ "change_set:T-0": [ONE_CHANGE], "review:T-0": [run("echo mine"), no(wrong), approve] }, open, config);
    expect(prompts(provider, "reviewer")[0]).not.toContain('"tool": "run"');
    expect(prompts(provider, "reviewer")[0]).not.toContain("You have a desk of your own");
    expect(ranAny).toBe(0);
    expect(asked(result.events).filter((one) => one.includes(TRY))).toEqual([]);
  });
});

describe.skipIf(!isolated)("a reviewer with a desk", () => {
  it("is told of it, on every kind of job, and only where commands are allowed", async () => {
    const told = "You have a desk of your own: a copy of the project with this change on it, where you can run commands. Before you hold the change up for what its code does, try it there";
    const one = await runOnly({ "change_set:T-0": [ONE_CHANGE], "review:T-0": [approve] }, undefined, config);
    const small = await runShop(smallShopScript(), undefined, { ...config, team: "short" });
    const whole = await runShop(shopScript(), undefined, { ...config, team: "whole" });
    for (const [provider, subject] of [[one.provider, "T-0"], [small.provider, "T-1"], [whole.provider, "T-2"]] as const) {
      const [prompt] = prompts(provider, "reviewer", subject) as [string];
      expect(prompt).toContain(`${told}: run the input you would name, and say in \`shows\` what came out. The harness has run the project's tests, so there is no need to run them all again.`);
      expect(prompt).toContain("Your desk is a copy of the project with the change under review on it, shut in a sandbox with no network.");
      expect(prompt).toContain('"tool": "read_file"');
    }
    const off = await runOnly({ "change_set:T-0": [ONE_CHANGE], "review:T-0": [no(letters), approve] }, undefined, { trial: true, commands: false });
    expect(prompts(off.provider, "reviewer")[0]).not.toContain('"tool": "run"');
    expect(prompts(off.provider, "reviewer")[0]).not.toContain("You have a desk of your own");
    expect(asked(off.result.events)).toEqual([]);
  });

  it("runs what it asks for on the project with the change on it, and leaves nothing of it to the author or the project", async () => {
    const { result, provider, workspace } = await runOnly(
      { "change_set:T-0": [ONE_CHANGE, run("ls; cat src/discount.js | head -n 1"), anyLetters], "review:T-0": [run(`${price("SAVE10")}; ${price("save10")}; echo mine > left.txt`), no(letters), approve] },
      undefined,
      config,
    );
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    const [, tried] = prompts(provider, "reviewer") as [string, string];
    expect(tried).toContain("total 900\ntotal 1000\n[exit code 0]");
    // It ran something, so what it says of the code is taken as it says it.
    expect(asked(result.events)).toEqual([]);
    expect(passed(result.events)).toEqual([false, true]);
    // The author goes on at a desk with its change on it, and without what the reviewer had left there.
    const author = prompts(provider, "developer").at(-1) ?? "";
    expect(author).toContain("package.json\nsrc\ntest\nconst CODES = { SAVE10: 0.1 };\n[exit code 0]");
    expect(author).not.toContain("left.txt");
    expect(ran(result.events).map(([role]) => role)).toEqual(["reviewer", "developer"]);
    expect(await workspace.read("left.txt")).toBeNull();
  });

  it("leaves nothing in the machine's own folder for that either: no desk, and no record of the project as it was", async () => {
    const [here, given] = [await tempWorkspace(), await shop()];
    const usual = process.env["TMPDIR"];
    process.env["TMPDIR"] = here.root;
    try {
      // What lands has the project recorded once more, for a task that comes after it.
      const { result } = await runShop({ "change_set:T-2": [run("git log --format=%s"), (shopScript()["change_set:T-2"] ?? []).at(-1) as ScriptedReply], "review:T-1": [run("git stash; ls; git stash pop"), approve] }, given, config);
      expect(result.reason).toBeUndefined();
      expect(ran(result.events).map(([role]) => role).sort()).toEqual(["developer", "reviewer"]);
    } finally {
      if (usual === undefined) delete process.env["TMPDIR"];
      else process.env["TMPDIR"] = usual;
    }
    // The home its commands had goes with the project's own workspace.
    await given.dispose();
    expect(await readdir(here.root)).toEqual([]);
  });

  it("can run the same thing on the code as it was, and on a job for a team that is the code before its task", async () => {
    // The very way a real reviewer tried to, at a desk that had no git: both times it ran the changed code, and it said that the tests pass without the change.
    const both = `git stash >/dev/null 2>&1; echo BEFORE; ${price("SAVE10")}; git stash pop >/dev/null 2>&1; echo AFTER; ${price("SAVE10")}`;
    const { result, provider } = await runOnly({ "change_set:T-0": [ONE_CHANGE], "review:T-0": [run(both), approve] }, undefined, config);
    expect(result.reason).toBeUndefined();
    expect(prompts(provider, "reviewer")[0]).toContain("It is a git repository whose last commit is the project as it was before this change");
    expect(prompts(provider, "reviewer")[1]).toContain("BEFORE\ntotal 1000\nAFTER\ntotal 900\n[exit code 0]");
    // The second task of a team builds on the first, which has landed by then.
    const whole = await runShop({ ...shopScript(), "review:T-2": [run("git log --format=%s; git show HEAD:src/discount.js | head -n 1; git diff --stat | tail -n 1"), approve] }, undefined, { ...config, team: "whole" });
    expect(whole.result.reason).toBeUndefined();
    expect(prompts(whole.provider, "reviewer", "T-2")[1]).toMatch(/The project as it was before this change\nconst CODES = [^\n]*\n 1 file changed, /);
  });

  it("can do so with a file that the project itself leaves out as well, though it was recorded for its author before there was a change", async () => {
    const left = await shop();
    await left.write([{ path: ".gitignore", content: "local.js\n" }, { path: "config/local.js", content: "export const RATE = 1;\n" }]);
    left.configure({ ignore: ["local.js"] });
    const change = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "config/local.js", find: "RATE = 1", replace: "RATE = 2" }] } as ScriptedReply;
    const { result, provider } = await runOnly({ "change_set:T-0": [run("git ls-files config"), change], "review:T-0": [run("git stash -q; cat config/local.js; git stash pop -q; cat config/local.js"), approve] }, left, config);
    expect(result.reason).toBeUndefined();
    expect(prompts(provider, "developer")[1]).toContain("### run `git ls-files config`\n(it printed nothing)\n[exit code 0]");
    expect(prompts(provider, "reviewer")[1]).toContain("export const RATE = 1;\nexport const RATE = 2;\n[exit code 0]\n");
  });

  it("has it beside another desk that is made at the same time, for a change to a file that was not recorded for that one", async () => {
    // Two developers at once, and only one of them changes a file that the project leaves out.
    const plan = structuredClone((shopScript()["task_plan"] ?? [])[0]) as { tasks: { files: string[]; dependsOn: string[] }[] };
    plan.tasks = plan.tasks.map((task, n) => ({ ...task, dependsOn: [], files: n === 0 ? ["src/discount.js", "src/cart.js", "src/local.js"] : ["src/other.js"] }));
    const first = { taskId: "T-1", summary: "All of it.", files: [ONE_CHANGE.files[0], { path: "src/local.js", content: "export const RATE = 2;\n" }], edits: CART_EDITS } as ScriptedReply;
    const second = { taskId: "T-2", summary: "Another file.", files: [{ path: "src/other.js", content: "export const other = 1;\n" }] } as ScriptedReply;
    for (let n = 0; n < 4; n++) {
      const left = await shop();
      await left.write([{ path: ".gitignore", content: "local.js\n" }, { path: "src/local.js", content: "export const RATE = 1;\n" }]);
      left.configure({ ignore: ["local.js"] });
      const script = { task_plan: [plan as unknown as ScriptedReply], "change_set:T-1": [first], "change_set:T-2": [second], "review:T-1": [run("git stash -q; cat src/local.js; git stash pop -q"), approve], "review:T-2": [run("git log --format=%s"), approve] };
      const { result, provider } = await runShop(script, left, { ...config, team: "whole", developers: 2 });
      expect(result.reason).toBeUndefined();
      expect(prompts(provider, "reviewer", "T-1")[1]).toContain("export const RATE = 1;\n[exit code 0]\n");
      expect(prompts(provider, "reviewer", "T-2")[1]).toContain("The project as it was before this change\n[exit code 0]\n");
    }
  }, 60_000);

  it("is told while the change is put aside, however many commands ago that was, and not once it is back", async () => {
    const { result, provider } = await runOnly({ "change_set:T-0": [ONE_CHANGE], "review:T-0": [run("git stash -q; sleep 30; git stash pop"), run(price("SAVE10")), run(`git stash pop -q; ${price("SAVE10")}`), approve] }, undefined, { ...config, commandTimeoutMs: 1_000 });
    expect(result.reason).toBeUndefined();
    const outputs = prompts(provider, "reviewer").slice(1).map((prompt) => prompt.slice(prompt.lastIndexOf("### run")));
    const aside = "[not as the change has it at this desk now: src/cart.js. What you run here goes by what is here, and `git stash pop` brings back what is put aside, or says which files are in its way]";
    // The first was cut off with the change put aside, and the second would have said that the change does nothing.
    expect(outputs[0]).toContain(`[stopped after 1 seconds]\n${aside}`);
    expect(outputs[1]).toContain(`total 1000\n[exit code 0]\n${aside}`);
    expect(outputs[2]).toContain("total 900\n[exit code 0]\n");
    expect(outputs[2]).not.toContain("not as the change has it");
  });

  it("runs what a file of Python holds and not what another version of it was compiled to, though one letter is all that changed, and that a moment ago", async () => {
    const made = await tempWorkspace();
    const [cart, test] = ["def due(cents):\n    return cents > 0\n", "import unittest\n\nfrom cart import due\n\n\nclass TestDue(unittest.TestCase):\n    def test_nothing(self):\n        self.assertFalse(due(0))\n"];
    await made.write([{ path: "cart.py", content: cart }, { path: "test_cart.py", content: test }]);
    const less = { taskId: "T-0", summary: "Owed is below nought.", edits: [{ path: "cart.py", find: ">", replace: "<" }], files: [{ path: "test_owed.py", content: test.replace("nothing", "owed").replace("assertFalse(due(0))", "assertTrue(due(-1))") }] };
    const say = "python3 -c 'from cart import due; print(due(-1))'";
    const back = `for n in 1 2 3; do git stash -q; ${say}; git stash pop -q; ${say}; done`;
    const { result, provider } = await runOnly({ "change_set:T-0": [less], "review:T-0": [run(back), approve] }, made, { ...config, testCommand: "python3 -m unittest" });
    expect(result.reason).toBeUndefined();
    expect(prompts(provider, "reviewer")[1]).toContain("False\nTrue\nFalse\nTrue\nFalse\nTrue\n[exit code 0]");
  });

  it("shows its author what it has changed so far, and before it has changed anything the project alone", async () => {
    const look = run("echo FROM; git status --short; git show HEAD:src/cart.js | head -n 1");
    const { result, provider } = await runOnly({ "change_set:T-0": [look, ONE_CHANGE, look, anyLetters], "review:T-0": [no(letters), no(letters), approve] }, undefined, config);
    expect(result.reason).toBeUndefined();
    const said = prompts(provider, "developer").map((prompt) => /^FROM\n([\s\S]*?)\n\[exit code 0\]/m.exec(prompt)?.[1]);
    expect(said[1]).toBe("export function total(items) {");
    expect(said[3]?.split("\n").sort()).toEqual([" M src/cart.js", "?? src/discount.js", "?? test/discount.test.js", "export function total(items) {"]);
  });

  it("is asked to try what it says of the code where it tried nothing, and takes it back when it is not so", async () => {
    const { result, provider } = await runOnly({ "change_set:T-0": [ONE_CHANGE], "review:T-0": [no(wrong), run(price("SAVE10")), approve] }, undefined, config);
    expect(result.reason).toBeUndefined();
    expect(asked(result.events)).toEqual([expect.stringContaining(`${TRY}, which has the change on it. The harness ran the project's tests with the change, and they pass.`)]);
    expect(prompts(provider, "reviewer").at(-1)).toContain("total 900\n[exit code 0]");
    expect(passed(result.events)).toEqual([true]);
    expect(ofType(result.events, "rework.requested")).toEqual([]);
  });

  it("is believed when it says it again, and is not asked about what is no matter of trying", async () => {
    const again = await runOnly({ "change_set:T-0": [ONE_CHANGE, anyLetters], "review:T-0": [no(letters), no(letters), approve] }, undefined, config);
    expect(asked(again.result.events)).toHaveLength(1);
    expect(passed(again.result.events)).toEqual([false, true]);
    const cover = { severity: "major", file: OWN, comment: "No test has two codes.", about: "tests", shows: "two codes could both count with every test still passing" };
    const tests = await runOnly({ "change_set:T-0": [ONE_CHANGE, anyLetters], "review:T-0": [no(cover), approve] }, undefined, config);
    expect(asked(tests.result.events)).toEqual([]);
    expect(passed(tests.result.events)).toEqual([false, true]);
    // Where the project's own test fails with the change, that shows what is wrong with it.
    const text = { ...ONE_CHANGE, edits: [...CART_EDITS.slice(0, 2), { path: "src/cart.js", find: "quantity, 0);\n", replace: "quantity, 0);\n  return String(applyDiscount(sum, code));\n" }] };
    const same = { taskId: "T-0", summary: "The test is what is wrong.", files: [ONE_CHANGE.files[0]] };
    const number = { taskId: "T-0", summary: "A number again.", edits: [{ path: "src/cart.js", find: "  return String(applyDiscount(sum, code));", replace: "  return applyDiscount(sum, code);" }] };
    const broken = await runOnly({ "change_set:T-0": [text, same, number] as ScriptedReply[], "review:T-0": [no({ severity: "major", comment: "The project's test is right.", about: "code" }), approve] }, undefined, config);
    expect(asked(broken.result.events)).toEqual([]);
    expect(broken.result.status).toBe("succeeded");
  });

  it("is asked as well where the tests fail for the change's own test files alone, and it says that the code is what is wrong", async () => {
    const ownFails = { ...ONE_CHANGE, files: [ONE_CHANGE.files[0], { path: OWN, content: DISCOUNT_TESTS.replaceAll("total(", "total.of(") }] };
    const mended = { taskId: "T-0", summary: ONE_CHANGE.summary, files: [{ path: OWN, content: DISCOUNT_TESTS }] };
    const test = { severity: "major", file: OWN, comment: "The test calls total.of, which there is not.", about: "tests", shows: "total.of is not a function" };
    const { result, provider } = await runOnly({ "change_set:T-0": [ownFails, mended], "review:T-0": [no(wrong), run(price("SAVE10")), no(test), approve] }, undefined, { ...config, limits: { trialRounds: 0 } });
    expect(result.reason).toBeUndefined();
    expect(asked(result.events)).toEqual([expect.stringMatching(new RegExp(`^${TRY}, which has the change on it\\. Try it before you say it`))]);
    // What goes back to the author is what it found once it had tried, and not what it had thought.
    const told = prompts(provider, "developer").at(-1) ?? "";
    expect(told).toContain("The test calls total.of, which there is not.");
    expect(told).not.toContain("The code takes nothing off.");
  });

  it("is still asked to try it where what it sent to do so came out garbled, and can take back what it said", async () => {
    // The first two are what a real reviewer sent when it was asked. The question was gone after that, and it said the same again untried.
    const nothing = "\n<invoke_placeholder>\n</invoke_placeholder>";
    const { result, provider } = await runOnly({ "change_set:T-0": [ONE_CHANGE], "review:T-0": [no(wrong), nothing, approve] }, undefined, config);
    expect(result.reason).toBeUndefined();
    const said = prompts(provider, "reviewer");
    expect(said).toHaveLength(3);
    expect(said[2]).toContain(TRY);
    expect(said[2]).toContain("The code takes nothing off.");
    expect(said[2]).toContain("Nothing was run or looked up. You set out to use a tool");
    expect(passed(result.events)).toEqual([true]);

    // One that says what it wants is run, however it is written.
    const tagged = `I'll run the inputs at my desk before answering.\n\n\n<invoke_tool>\n${JSON.stringify(run(price("SAVE10")))}\n</invoke_tool>\nelse`;
    const tried = await runOnly({ "change_set:T-0": [ONE_CHANGE], "review:T-0": [no(wrong), tagged, approve] }, undefined, config);
    expect(ran(tried.result.events)).toEqual([["reviewer", price("SAVE10")]]);
    expect(prompts(tried.provider, "reviewer")[2]).toContain("total 900\n[exit code 0]");
    expect(prompts(tried.provider, "reviewer")[2]).toContain(TRY);
    expect(passed(tried.result.events)).toEqual([true]);
  });

  it("has a few lookups when it is asked, though it had used up all it had", async () => {
    const look = { use_tools: [{ tool: "search", text: "total" }] };
    const { result, provider } = await runOnly({ "change_set:T-0": [ONE_CHANGE], "review:T-0": [look, no(wrong), run(price("SAVE10")), run(price("save10")), run("ls"), approve] }, undefined, { ...config, limits: { lookups: 1 } });
    expect(result.reason).toBeUndefined();
    const said = prompts(provider, "reviewer");
    expect(said[1]).toContain("You have no lookups left in this turn.");
    expect(said[2]).toContain("You have 3 lookup(s) left in this turn.");
    expect(said).toHaveLength(6);
    expect(ran(result.events)).toHaveLength(3);
    expect(passed(result.events)).toEqual([true]);
  });

  it("has room to see what comes out when it is asked, though it had read as much as it may", async () => {
    const long = await shop();
    const file = (n: number): string => Array.from({ length: 390 }, (_, i) => `export const n${n}_${i} = "${"x".repeat(60)}";`).join("\n");
    await long.write([0, 1, 2, 3].map((n) => ({ path: `src/long${n}.js`, content: `${file(n)}\n` })));
    const read = { use_tools: [0, 1, 2, 3].map((n) => ({ tool: "read_file", path: `src/long${n}.js` })) };
    const { result, provider } = await runOnly({ "change_set:T-0": [ONE_CHANGE], "review:T-0": [read, no(wrong), run(price("SAVE10")), approve] }, long, config);
    expect(result.reason).toBeUndefined();
    expect(prompts(provider, "reviewer")[1]).toContain("[cut: this turn has read as much as it may]");
    expect(prompts(provider, "reviewer").at(-1)).toContain("total 900\n[exit code 0]");
  });

  it("has no desk where the run allows no lookups, and is not asked to use one", async () => {
    const { result, provider } = await runOnly({ "change_set:T-0": [ONE_CHANGE, anyLetters], "review:T-0": [no(letters), approve] }, undefined, { ...config, limits: { lookups: 0 } });
    expect(result.reason).toBeUndefined();
    expect(asked(result.events)).toEqual([]);
    expect(prompts(provider, "reviewer")[0]).not.toContain('"tool": "run"');
    // Nor does a question about what shows a finding give it any.
    const { shows: _, ...doubt } = letters;
    const doubts = await runOnly({ "change_set:T-0": [ONE_CHANGE], "review:T-0": [no(doubt), approve] }, undefined, { ...config, limits: { lookups: 0 } });
    expect(asked(doubts.result.events)).toHaveLength(1);
    expect(prompts(doubts.provider, "reviewer")[1]).toContain("You have no lookups left in this turn.");
  });

  it("has the change it reads on its desk where nothing was tried before, whatever the author had run there", async () => {
    // Its author looks at its desk before it has written anything, and the harness tries nothing.
    const { result, provider } = await runOnly({ "change_set:T-0": [run("echo mine > left.txt; ls src"), ONE_CHANGE], "review:T-0": [run("ls . src"), approve] }, undefined, { trial: false, commands: true });
    expect(result.reason).toBeUndefined();
    const seen = prompts(provider, "reviewer").at(-1) ?? "";
    expect(seen).toContain("src:\ncart.js\ndiscount.js\n[exit code 0]");
    expect(seen).not.toContain("left.txt");
    // The same for a developer of a team.
    const own = (shopScript()["change_set:T-2"] ?? [])[0] as ScriptedReply;
    const team = await runShop({ "change_set:T-2": [run("echo mine > left.txt; ls src"), own], "review:T-2": [run("ls . src; grep -c applyDiscount src/cart.js"), approve] }, undefined, { trial: false, commands: true, team: "whole" });
    expect(team.result.reason).toBeUndefined();
    const read = prompts(team.provider, "reviewer", "T-2").at(-1) ?? "";
    expect(read).toContain("src:\ncart.js\ndiscount.js\n2\n[exit code 0]");
    expect(read).not.toContain("left.txt");
  });

  it("keeps what it made at that desk for its next command", async () => {
    const { result } = await runOnly({ "change_set:T-0": [ONE_CHANGE], "review:T-0": [run("echo mine > note.txt"), run("grep mine note.txt"), approve] }, undefined, { trial: false, commands: true });
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "tool.used").filter((event) => event.tool === "run")).toMatchObject([{ ok: true }, { ok: true }]);
    expect(result.events.some((event) => event.type === "files.written" && event.paths.includes("note.txt"))).toBe(false);
  });

  it("leaves the author a desk with its change on it where a trial broke off halfway", async () => {
    // The tests fail for its own test file, which the harness takes off the desk to run the rest, and there that run breaks off.
    let runs = 0;
    const breaking = (of: Workspace): Workspace =>
      new Proxy(of, {
        get(target, key) {
          if (key === "copyTo") return async (...to: Parameters<Workspace["copyTo"]>) => breaking(await target.copyTo(...to));
          if (key === "run") {
            return async (...of: Parameters<Workspace["run"]>) => {
              if (of[0] === "node --test" && (runs += 1) === 3) throw new Error("no room left");
              return target.run(...of);
            };
          }
          const value: unknown = Reflect.get(target, key, target);
          return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        },
      });
    const small = smallShopScript();
    const own = (small["change_set:T-1"] ?? [])[0] as { files: { path: string; content: string }[] };
    const fails = { ...own, files: own.files.map((file) => (file.path === OWN ? { ...file, content: file.content.replace("900", "901") } : file)) } as ScriptedReply;
    const mended = { taskId: "T-1", summary: "Nine hundred.", files: own.files.filter((file) => file.path === OWN) };
    const test = { severity: "major", file: OWN, comment: "It wants 901.", about: "tests", shows: "ten percent off 1000 is 900" };
    const { result, provider } = await runShop({ ...small, "change_set:T-1": [fails, run("ls test"), mended], "review:T-1": [no(test), approve] }, breaking(await shop()), { ...config, team: "short" });
    expect(result.reason).toBeUndefined();
    // The first one came to nothing, and nothing is held against anybody for it.
    expect(ofType(result.events, "trial.ran").map((event) => event.exitCode)).toEqual([0]);
    expect(prompts(provider, "developer", "T-1").at(-1)).toContain("cart.test.js\ndiscount.test.js\n[exit code 0]");
  });

  it("does the same for each change of a whole team", async () => {
    const script = shopScript();
    const { result, provider } = await runShop({ ...script, "review:T-2": [no({ ...wrong, file: "src/cart.js" }), run(price("SAVE10")), approve] }, undefined, { ...config, team: "whole" });
    expect(result.reason).toBeUndefined();
    expect(asked(result.events)).toEqual([expect.stringContaining(TRY)]);
    expect(prompts(provider, "reviewer", "T-2").at(-1)).toContain("total 900\n[exit code 0]");
    expect(ofType(result.events, "rework.requested")).toEqual([]);
  });
});
