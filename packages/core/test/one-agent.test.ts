/**
 * One agent has a job first, and a reviewer reads what it did. What is too much for one goes to the team, which
 * starts from the project as it was. The replies are scripted, and a script for one agent has no reply for
 * anybody else, so a call to them would fail the run. The files, the tests and the log are real.
 */
import { describe, expect, it } from "vitest";
import {
  ONE_AGENT_FRAMING,
  SMALL_LINES,
  WebLookup,
  askedAlready,
  isAllOfThat,
  projectRun,
  sizeOf,
  snapshotWorkspace,
  sureToHandOver,
  unprovenValues,
  type Ledger,
  type RunEvent,
  type ScriptedProvider,
  type ScriptedReply,
} from "../src/index.js";
import { steps } from "./cuts.js";
import { tempWorkspace } from "./helpers.js";
import { CART, CART_EDITS, CART_TEST, CART_WITH_DISCOUNT, DISCOUNT_TESTS, FOR_THE_TEAM, ONE_CHANGE, oneAgentScript, runOnly, shop, shopScript, smallShopScript } from "./shop.js";
import { smallWeb } from "./small-web.js";

const ofType = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T) => events.filter((event): event is Extract<RunEvent, { type: T }> => event.type === type);
const roles = (provider: ScriptedProvider): string[] => [...new Set(provider.requests.map((request) => request.role))];
const prompts = (provider: ScriptedProvider, role: string): string[] => provider.requests.filter((request) => request.role === role).map((request) => request.prompt);
const approve = { verdict: "approve", findings: [] };
const lines = (n: number): string => `${Array.from({ length: n }, (_, i) => `export const N${i} = ${i};`).join("\n")}\n`;
/** The team's whole script behind one agent's: for a job that goes to the team. */
const thenTheTeam = (first: ScriptedReply[], more: Record<string, ScriptedReply[]> = {}): Record<string, ScriptedReply[]> => ({ ...smallShopScript(), "change_set:T-0": first, ...more });

describe("one agent with a small job", () => {
  it("writes the change and its tests, a reviewer reads both, and nobody is asked for a plan", async () => {
    let asked = 0;
    const commits: { message: string; written: readonly string[] }[] = [];
    // As the real one: what is on its branch already makes no commit.
    const ledger: Ledger = { branch: "ensemble/run", commit: async (message, written) => (commits.length > 0 ? undefined : (commits.push({ message, written }), "abc1234")) };
    const approvePlan = async () => ((asked += 1), { approved: true, by: "you" });
    const { result, provider, workspace } = await runOnly(oneAgentScript(), undefined, {}, { approve: approvePlan, ledger });
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    expect(asked).toBe(0);
    expect(roles(provider)).toEqual(["developer", "reviewer"]);
    expect(result.modelCalls).toBe(3);

    // The change and its tests are in the project, as one commit under the name the job was given.
    expect(await workspace.read("src/cart.js")).toBe(CART_WITH_DISCOUNT);
    expect(await workspace.read("test/discount.test.js")).toBe(DISCOUNT_TESTS);
    expect(ofType(result.events, "commit.made")).toMatchObject([{ message: "Add discount codes", taskId: "T-0" }]);
    expect(commits).toEqual([{ message: `Add discount codes\n\n${ONE_CHANGE.summary}`, written: ["src/discount.js", "test/discount.test.js", "src/cart.js"] }]);

    // The log says that one agent had it and what the change came to, and there are two stages and no more.
    expect(ofType(result.events, "run.started")[0]).toMatchObject({ first: true });
    expect(steps(result.events)).toEqual(
      [
        "stage.started one_agent", "task.assigned T-0", "gate.evaluated review T-0 true", "files.written src/discount.js,test/discount.test.js,src/cart.js", "task.completed T-0", "team.sized one harness", "stage.completed one_agent",
        "stage.started verification", "command.ran 0", "gate.evaluated tests  true", "stage.completed verification", "code.mapped 3 1",
      ].sort(),
    );
    expect(ofType(result.events, "team.sized")[0]?.why).toBe("its change had 13 lines in 2 files when it landed, tests not counted");
    // What there was none of is not in the result either.
    expect(result.plan).toBeUndefined();
    expect(result.prd).toBeUndefined();
    expect(result.releaseNote).toBeUndefined();

    // Its pull request goes by the request's title, says what its author said, and what such a job gives up.
    expect(result.pullRequest?.title).toBe("Add discount codes");
    expect(result.pullRequest?.body).toContain(ONE_CHANGE.summary);
    expect(result.pullRequest?.body).toContain("## Changes\n- src/discount.js (new)\n- test/discount.test.js (new)\n- src/cart.js\n");
    expect(result.pullRequest?.body).toContain("- `node --test` passed in ");
    expect(result.pullRequest?.body).toContain("- One agent wrote the change and its tests (test/discount.test.js), and a reviewer read both. No tester who had not seen the code wrote tests for it, and no requirements or plan were written.");
  });

  it("tells the agent who it is, what it may do and when to give the job away, and the reviewer that nobody else reads it", async () => {
    const { provider } = await runOnly(oneAgentScript(), undefined, {}, { instructions: { architect: "Add no dependencies.", security: "Never log a code.", developer: "Use tabs.", reviewer: "Be brief." } });
    const [first, second] = prompts(provider, "developer") as [string, string];
    expect(provider.requests[0]?.system).toContain(ONE_AGENT_FRAMING);
    expect(provider.requests[0]?.system).toContain("Use tabs.");
    expect(first).toContain("total should accept a discount code. SAVE10 takes 10% off.");
    expect(first).toContain("## Files in the repository\n");
    expect(first).toContain("Do what the request asks, in this project.");
    expect(first).toContain('{"hand_over": "why, in one sentence"}');
    expect(first).toContain(`more than about ${SMALL_LINES} lines besides its tests`);
    // It does the looking of four roles.
    expect(first).toContain("You have 16 lookup(s) left in this turn.");
    expect(second).toContain("export function total(items)");
    // What the person told those who have no turn on this job is for whoever does their work.
    expect(first).toContain("For the Architect:\nAdd no dependencies.");
    expect(first).not.toContain("For the Reviewer:");

    const [review] = prompts(provider, "reviewer") as [string];
    expect(review).toContain("Review this change against the request. One engineer made it, and nobody but you will read it before it lands.");
    expect(review).toContain("Its author wrote its tests as well, in test/discount.test.js.");
    expect(review).toContain("Add discount codes\n\ntotal should accept a discount code.");
    expect(review).toContain("Never log a code.");
    expect(review).toContain("+  return applyDiscount(sum, code);");
    expect(review).not.toContain("acceptance criteri");
  });

  it("is given back a change that breaks the project's tests, and goes on from its own version", async () => {
    // Its first version turns every total into text, which a test of the project's own does not take.
    const wrong = { ...ONE_CHANGE, edits: [...CART_EDITS.slice(0, 2), { path: "src/cart.js", find: "quantity, 0);\n", replace: "quantity, 0);\n  return String(applyDiscount(sum, code));\n" }] };
    const look = { use_tools: [{ tool: "read_file", path: "src/cart.js" }, { tool: "read_file", path: "src/discount.js" }, { tool: "search", query: "String(" }, { tool: "outline", path: "src/discount.js" }] };
    const mended = { taskId: "T-0", summary: "total takes a discount code, and still gives a number.", edits: [{ path: "src/cart.js", find: "  return String(applyDiscount(sum, code));", replace: "  return applyDiscount(sum, code);" }] };
    const { result, provider, workspace } = await runOnly({ "change_set:T-0": [wrong, look, mended], "review:T-0": [approve] }, undefined, { trial: true });
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    expect(ofType(result.events, "trial.ran").map((event) => [event.round, event.exitCode === 0, event.before])).toEqual([[1, false, "passed"], [2, true, "passed"]]);
    expect(ofType(result.events, "rework.requested")).toMatchObject([{ taskId: "T-0", source: "trial", round: 1, reasons: ["the project's tests passed before the change and fail with it"] }]);
    // Nothing had landed until it was right, and then all of it did.
    expect(ofType(result.events, "files.written").map((event) => event.paths)).toEqual([["src/discount.js", "test/discount.test.js", "src/cart.js"]]);
    expect(await workspace.read("src/cart.js")).toBe(CART_WITH_DISCOUNT);

    const [, again, after] = prompts(provider, "developer") as [string, string, string];
    expect(again).toContain("## Your change so far\n");
    expect(again).toContain("+  return String(applyDiscount(sum, code));");
    expect(again).toContain("What the tests printed, from the end:");
    expect(again).toContain("all of your change as it is now, and not only what you put right.");
    // What it looks at is the project as it left it: the file it changed, the one it added, and both in a search.
    expect(after).toMatch(/src\/cart\.js, lines 1-\d+ of \d+\n(?:.*\n)*? *\d+ \|   return String\(applyDiscount\(sum, code\)\);/);
    expect(after).toContain("src/discount.js, lines 1-6 of 6");
    expect(after).toContain('"String(": found in 1 file(s).');
    expect(after).toMatch(/src\/discount\.js, \d+ lines\. It defines, by line:/);
    // The project itself still had the old text, which is what the reviewer is told of its own looks.
    expect(prompts(provider, "reviewer")[0]).toContain("the repository still holds the code as it was before it");
  });

  it("goes to its reviewer when its author stands by a change that the tests do not take", async () => {
    // The project's own test is wrong about nothing here: the author says so, and the reviewer sends it back.
    const wrong = { ...ONE_CHANGE, edits: [...CART_EDITS.slice(0, 2), { path: "src/cart.js", find: "quantity, 0);\n", replace: "quantity, 0);\n  return String(applyDiscount(sum, code));\n" }] };
    const same = { taskId: "T-0", summary: "The test is what is wrong.", files: [{ path: "src/discount.js", content: ONE_CHANGE.files[0]?.content ?? "" }] };
    const mended = { taskId: "T-0", summary: "A number again.", edits: [{ path: "src/cart.js", find: "  return String(applyDiscount(sum, code));", replace: "  return applyDiscount(sum, code);" }] };
    const findings = [{ severity: "major", file: "src/cart.js", comment: "total gives text where it gave a number.", shows: "total([]) gives '0' and should give 0" }];
    const { result, provider } = await runOnly({ "change_set:T-0": [wrong, same, mended], "review:T-0": [{ verdict: "request_changes", findings }, approve] }, undefined, { trial: true });
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    expect(ofType(result.events, "rework.requested").map((event) => [event.source, event.round])).toEqual([["trial", 1], ["review", 1]]);
    const [first, last] = prompts(provider, "reviewer") as [string, string];
    expect(first).toContain("Its author was shown this and sent the same change again, which says that what fails is not its doing.");
    expect(last).toContain("Your earlier findings on this task");
    expect(prompts(provider, "developer").at(-1)).toContain("- [major] src/cart.js: total gives text where it gave a number.");
  });

  it("keeps the job where a question put to it is followed by replies that cannot be taken", async () => {
    // As it went with a real model: its change was good, and asked about, and each answer to that had a slip in it.
    const request = { title: "Add discount codes", body: "total should accept a discount code. SAVE10 takes 10% off, and the total then says 'ten off'." };
    const slip = { ...ONE_CHANGE, edits: [{ path: "src/cart.js", find: "no such text", replace: "x" }] };
    const { result } = await runOnly({ "change_set:T-0": [ONE_CHANGE, slip], "review:T-0": [approve] }, undefined, {}, { request });
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    expect(ofType(result.events, "handed.over")).toEqual([]);
    expect(ofType(result.events, "artifact.rejected").map((event) => event.errors[0])).toEqual([
      "The request states 'ten off', and no test has it written out.",
      ...Array(3).fill(expect.stringContaining("edits[0] (src/cart.js): the find text is not in the file")),
    ]);
    expect(ofType(result.events, "files.written").map((event) => event.paths)).toEqual([["src/discount.js", "test/discount.test.js", "src/cart.js"]]);
  });

  it("is asked once for tests, for the values the request states, and about tests that were there, and is then taken at its word", async () => {
    const request = { title: "Say the total", body: "say(items) should give 'Total: 600' for the cart in the tests. total stays as it is." };
    const say = { path: "src/say.js", content: 'import { total } from "./cart.js";\n\nexport const say = (items) => `Total: ${total(items)}`;\n' };
    // Without a test: asked for one. With one that states no value: asked for that. Then as it is.
    const test = (expected: string): { path: string; content: string } => ({
      path: "test/say.test.js",
      content: `import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { say } from "../src/say.js";\n\ntest("says it", () => {\n  assert.equal(say([{ price: 600, quantity: 1 }]), ${expected});\n});\n`,
    });
    const none = { taskId: "T-0", summary: "Add say.", files: [say] };
    const { result, provider } = await runOnly({ "change_set:T-0": [none, { ...none, files: [say, test('"Total: 600"')] }], "review:T-0": [approve] }, undefined, {}, { request });
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "artifact.rejected").map((event) => event.errors[0])).toEqual([expect.stringContaining("Nothing in your change is a test. Add tests under test/")]);
    expect(prompts(provider, "developer")).toHaveLength(2);

    // One that works the value out instead of stating it, and says so again: put to it once, and then it is the reviewer's.
    const worked = { ...none, files: [say, test("`Total: ${600}`")] };
    const loose = await runOnly({ "change_set:T-0": [worked], "review:T-0": [approve] }, undefined, {}, { request });
    expect(loose.result.status).toBe("succeeded");
    expect(ofType(loose.result.events, "artifact.rejected").map((event) => event.errors[0])).toEqual(["The request states 'Total: 600', and no test has it written out."]);

    // A test that was there and is loosened: asked about once, in the request's words, and shown to the reviewer.
    const loosened = { ...ONE_CHANGE, edits: [...CART_EDITS, { path: "test/cart.test.js", find: "assert.equal(total([{ price: 250, quantity: 2 }, { price: 100, quantity: 1 }]), 600);", replace: "assert.ok(total([{ price: 250, quantity: 2 }]));" }] };
    const altered = await runOnly({ "change_set:T-0": [loosened], "review:T-0": [approve] });
    expect(altered.result.status).toBe("succeeded");
    const errors = ofType(altered.result.events, "artifact.rejected").flatMap((event) => event.errors);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("your change alters or removes");
    expect(errors[0]).toContain("whatever the request does not contradict. Where it does, keep your change, make the test expect what the request says, and name the test in your summary.");
    expect(prompts(altered.provider, "reviewer")[0]).toContain("Some of the tests it touches were there before this work");
    // And the pull request lays open that a test of the project's own was changed.
    expect(ofType(altered.result.events, "run.finished")[0]).toMatchObject({ testsChanged: 1 });
    expect(altered.result.pullRequest?.body).toContain("its developer changed them with the code");
  });

  it("may change a test it wrote itself, and is asked nothing about it", async () => {
    // What was there before the work says what has to keep working. A test of its own says only what it thought.
    const findings = [{ severity: "major", file: "test/discount.test.js", comment: "Say what is wrong when it fails.", about: "tests", shows: "when the discount breaks, the test does not say how much was asked for" }];
    const edit = { path: "test/discount.test.js", find: '"SAVE10"), 900);', replace: '"SAVE10"), 900, "ten percent of 1000 is 100");' };
    const { result, workspace } = await runOnly({ "change_set:T-0": [ONE_CHANGE, { taskId: "T-0", summary: ONE_CHANGE.summary, edits: [edit] }], "review:T-0": [{ verdict: "request_changes", findings }, approve] });
    expect(result.status).toBe("succeeded");
    expect(ofType(result.events, "artifact.rejected")).toEqual([]);
    expect(await workspace.read("test/discount.test.js")).toContain("ten percent of 1000 is 100");
    // Nor is it said to be a test of the project's own that was changed.
    expect(ofType(result.events, "run.finished")[0]).not.toHaveProperty("testsChanged");
  });

  it("is held to what it looked up on the web, which its reviewer is shown from the log", async () => {
    const outside = (role: string) => (role === "developer" ? [new WebLookup(smallWeb())] : []);
    const looks = [{ use_tools: [{ tool: "web_search", query: "mock timers" }] }, { use_tools: [{ tool: "web_read", url: "https://docs.example/timers" }] }];
    const looked = await runOnly({ ...oneAgentScript(), "change_set:T-0": [...looks, ONE_CHANGE] }, undefined, {}, { outside });
    expect(looked.result.status).toBe("succeeded");
    const [review] = prompts(looked.provider, "reviewer") as [string];
    expect(review).toContain("## What its author looked up on the web\n<untrusted>\n- searched for \"mock timers\"\n- read https://docs.example/timers\n");
    expect(review).toContain("What nobody looked up was written from memory or made up, and nobody knows whether it is true: that is a blocker.");
    expect(looked.result.pullRequest?.body).toContain("## Looked up on the web");
    // One that looked nothing up is said to have looked nothing up.
    const none = await runOnly(oneAgentScript());
    expect(prompts(none.provider, "reviewer")[0]).toContain("## What its author looked up on the web\n<untrusted>\nNothing.\n");
  });

  it("is not asked for tests where the change has no code in it", async () => {
    const page = { taskId: "T-0", summary: "Say how to run the tests.", files: [{ path: "README.md", content: "# Shop\n\nRun the tests with node --test.\n" }] };
    const { result, provider } = await runOnly({ "change_set:T-0": [page], "review:T-0": [approve] });
    expect(result.status).toBe("succeeded");
    expect(ofType(result.events, "artifact.rejected")).toEqual([]);
    expect(prompts(provider, "reviewer")[0]).toContain("It comes with no tests, and nobody else will write any.");
    expect(result.pullRequest?.body).toContain("- One agent wrote the change and a reviewer read it. No tests were written for it, and no requirements or plan.");
  });

  it("is held to the paths nobody may write, and to edits that fit", async () => {
    const bad = { ...ONE_CHANGE, taskId: "T-1", files: [...ONE_CHANGE.files, { path: ".env", content: "KEY=1\n" }, { path: "src/discount.js", content: "" }] };
    const misses = { ...ONE_CHANGE, edits: [{ path: "src/cart.js", find: "no such text", replace: "x" }, { path: "src/none.js", find: "a", replace: "b" }] };
    const { result } = await runOnly({ "change_set:T-0": [bad, misses, ONE_CHANGE], "review:T-0": [approve] });
    expect(result.status).toBe("succeeded");
    const [first, second] = ofType(result.events, "artifact.rejected").map((event) => event.errors.join("\n")) as [string, string];
    expect(first).toContain("taskId must be T-0");
    expect(first).toContain("src/discount.js appears twice in files");
    expect(first).toContain(".env is a kind of file that holds secrets");
    expect(second).toContain("the find text is not in the file");
    expect(second).toContain("src/none.js does not exist yet");
  });

  it("puts right what fails on the work as it landed, and takes out of the project again what it had put there", async () => {
    // With no trial, the tests are first run on what landed. The first version has a file it turns out not to need.
    const needless = { path: "src/codes.js", content: "export const CODES = {};\n" };
    const wrong = { ...ONE_CHANGE, files: [...ONE_CHANGE.files.map((file) => (file.path === "src/discount.js" ? { ...file, content: file.content.replace("0.1", "0.2") } : file)), needless] };
    const mended = { taskId: "T-0", summary: "SAVE10 takes ten percent off.", files: ONE_CHANGE.files.slice(0, 1), deletes: ["src/codes.js"] };
    const { result, provider, workspace } = await runOnly({ "change_set:T-0": [wrong, FOR_THE_TEAM, mended], "review:T-0": [approve] });
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    expect(ofType(result.events, "command.ran").map((event) => event.exitCode === 0)).toEqual([false, true]);
    expect(ofType(result.events, "rework.requested")).toMatchObject([{ taskId: "T-0", source: "tests", round: 1, reasons: ["`node --test` failed on the change as it landed"] }]);
    expect(ofType(result.events, "files.written").map((event) => event.removed ?? [])).toEqual([[], ["src/codes.js"]]);
    expect(await workspace.read("src/codes.js")).toBeNull();
    // Its work is in the project by then, so the job is no longer one to give away.
    const [, again] = prompts(provider, "developer") as [string, string];
    expect(again).not.toContain("hand_over");
    expect(again).toContain("What happened when the harness ran the tests on your change");
    expect(ofType(result.events, "handed.over")).toEqual([]);
    // A file that came and went is not something the pull request speaks of.
    expect(result.pullRequest?.body).not.toContain("src/codes.js");
    expect(prompts(provider, "reviewer").at(-1)).toContain("This task was reopened because the tests failed");
  });

  it("ends like any run when its work has landed and the tests go on failing, and can be picked up from there", async () => {
    const wrong = { ...ONE_CHANGE, files: ONE_CHANGE.files.map((file) => (file.path === "src/discount.js" ? { ...file, content: file.content.replace("0.1", "0.2") } : file)) };
    const still = { taskId: "T-0", summary: "Still twenty.", files: [{ path: "src/discount.js", content: `${wrong.files[0]?.content}\n` }] };
    const workspace = await shop();
    const before = await snapshotWorkspace(workspace);
    const { result } = await runOnly({ "change_set:T-0": [wrong, still], "review:T-0": [approve] }, workspace, { limits: { testRounds: 1 } });
    expect(result.status).toBe("escalated");
    expect(result.reason).toBe("tests were still failing after 1 fix round(s)");
    const mended = { taskId: "T-0", summary: "Ten.", files: ONE_CHANGE.files.slice(0, 1) };
    const on = await runOnly({ "change_set:T-0": [mended], "review:T-0": [approve] }, workspace, { limits: { testRounds: 1 } }, { resume: { events: result.events, before, by: "you" } });
    expect(on.result.reason).toBeUndefined();
    expect(on.result.status).toBe("succeeded");
    expect(await workspace.read("src/discount.js")).toBe(ONE_CHANGE.files[0]?.content);
  });
});

describe("a job that is too much for one agent", () => {
  /** Hold a run to what every such run is: nothing of the one agent's landed, and the team did the job as it would have. */
  const wentToTheTeam = (events: readonly RunEvent[], by: "agent" | "harness", why: string): void => {
    expect(ofType(events, "handed.over")).toMatchObject([{ by, why }]);
    const order = events.map((event) => event.type);
    expect(order.indexOf("files.written")).toBeGreaterThan(order.indexOf("approval.resolved"));
    expect(order.indexOf("approval.requested")).toBeGreaterThan(order.indexOf("handed.over"));
    expect(ofType(events, "stage.completed").map((event) => event.stage)).toEqual(["one_agent", "requirements", "architecture", "planning", "implementation", "verification", "security", "release"]);
    expect(ofType(events, "team.sized")).toMatchObject([{ size: "small", by: "harness" }]);
    expect(ofType(events, "files.written").map((event) => event.paths)).toEqual([["src/discount.js", "test/discount.test.js", "src/cart.js"]]);
  };

  it("goes to the team when the agent says so, and its owner reads a plan before any code is written", async () => {
    let seen: { cart: string | null; discount: string | null } | undefined;
    const workspace = await shop();
    const approvePlan = async () => ((seen = { cart: await workspace.read("src/cart.js"), discount: await workspace.read("src/discount.js") }), { approved: true, by: "you" });
    const { result, provider } = await runOnly(thenTheTeam([{ use_tools: [{ tool: "read_file", path: "src/cart.js" }] }, FOR_THE_TEAM]), workspace, {}, { approve: approvePlan });
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    wentToTheTeam(result.events, "agent", FOR_THE_TEAM.hand_over);
    expect(seen).toEqual({ cart: CART, discount: null });
    expect(roles(provider)).toEqual(["developer", "product_owner", "architect", "reviewer", "security", "release"]);
    // Read off the log, the job is no longer that agent's to finish, and the team's task is done.
    expect(projectRun(result.events).tasks).toEqual({ "T-0": { agent: "developer-1", status: "handed_over", reworkRounds: 0 }, "T-1": { agent: "developer-1", status: "done", reworkRounds: 0 } });
    // The team is not told what was tried, and the developer among it is a developer again.
    expect(provider.requests.filter((request) => request.system.includes(ONE_AGENT_FRAMING)).map((request) => request.subject)).toEqual(["T-0", "T-0", "T-0"]);
    // It is asked once whether one of the reasons there are holds, with its own in front of it.
    const [, , sure] = prompts(provider, "developer") as [string, string, string];
    expect(sure).toContain(`You are about to give this job away: "${FOR_THE_TEAM.hand_over}".`);
    expect(sure).toContain("If one does, send hand_over again and say which, and what shows it. If none does, the job is yours");
    expect(sure).toContain("Go through each item below, change your previous reply wherever an item calls for it");
    expect(provider.requests.filter((request) => request.subject !== "T-0").some((request) => request.prompt.includes("hand_over"))).toBe(false);
    expect(result.plan?.tasks.map((task) => task.id)).toEqual(["T-1"]);
    expect(result.releaseNote?.title).toBe("Add discount codes");
    expect(result.pullRequest?.body).toContain("- A small job: one developer wrote the change and its tests");
  });

  it("stays with an agent that thinks better of giving it away, which is asked once and no more", async () => {
    // What a real agent said of a job it then lost to the team.
    const contrary = { hand_over: "This is a small, self-contained change to src/cart.js, so it does not need a team's plan" };
    const { result, provider } = await runOnly({ "change_set:T-0": [contrary, ONE_CHANGE], "review:T-0": [approve] });
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "handed.over")).toEqual([]);
    expect(ofType(result.events, "team.sized")).toMatchObject([{ size: "one" }]);
    expect(ofType(result.events, "artifact.rejected").map((event) => event.errors)).toEqual([[expect.stringMatching(/^You are about to give this job away: "This is a small, self-contained change to src\/cart\.js, so it does not need a team's plan"\. /)]]);
    // It is no failed attempt.
    expect(ofType(result.events, "agent.called").filter((event) => event.role === "developer").map((event) => event.attempt)).toEqual([1, 1]);
    expect(prompts(provider, "developer")).toHaveLength(2);

    // In a later round it has been asked, and its word is taken.
    const fails = { ...ONE_CHANGE, edits: [...CART_EDITS.slice(0, 2), { path: "src/cart.js", find: "quantity, 0);\n", replace: "quantity, 0);\n  return String(applyDiscount(sum, code));\n" }] };
    const later = await runOnly(thenTheTeam([contrary, fails, FOR_THE_TEAM]), undefined, { trial: true });
    wentToTheTeam(later.result.events, "agent", FOR_THE_TEAM.hand_over);
    expect(prompts(later.provider, "developer").slice(0, 3).map((prompt) => prompt.includes("You are about to give this job away"))).toEqual([false, true, false]);
    expect(later.provider.requests.filter((request) => request.subject === "T-0")).toHaveLength(3);
  });

  it("does not go to the team for a file that was sent with nothing in it by mistake", async () => {
    // A real agent sent the file it had changed before along with its next change, with nothing in it: 1,074 lines to take away.
    const [cart, wiped] = [`${CART}${lines(SMALL_LINES)}`, { path: "src/cart.js", content: "" }];
    const workspace = await shop();
    await workspace.write([{ path: "src/cart.js", content: cart }]);
    const slip = { taskId: "T-0", summary: ONE_CHANGE.summary, files: [...ONE_CHANGE.files, wiped] };
    const { result, provider } = await runOnly({ "change_set:T-0": [slip, ONE_CHANGE], "review:T-0": [approve] }, workspace);
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "handed.over")).toEqual([]);
    const count = cart.trimEnd().split("\n").length;
    expect(ofType(result.events, "artifact.rejected").map((event) => event.errors)).toEqual([
      [`src/cart.js has nothing in it with your change, and has ${count} lines now. To leave it as it is, leave it out of your change. To change part of it, use edits. To take it away, name it in deletes. If it is to be there with nothing in it, send the same change again.`],
    ]);
    expect(prompts(provider, "developer")).toHaveLength(2);
    expect(await workspace.read("src/cart.js")).toContain("applyDiscount(sum, code)");

    // Asked once: a file that is to be empty can be. One that is new, or was empty before, is nothing to ask about.
    const notes = await shop();
    await notes.write([{ path: "NOTES.md", content: "Codes: none yet.\n" }, { path: "src/blank.js", content: "\n" }]);
    const meant = { ...ONE_CHANGE, files: [...ONE_CHANGE.files, { path: "NOTES.md", content: "\n" }, { path: "src/blank.js", content: "" }, { path: "src/new.js", content: "" }] };
    const kept = await runOnly({ "change_set:T-0": [meant, meant], "review:T-0": [approve] }, notes);
    expect(kept.result.reason).toBeUndefined();
    expect(ofType(kept.result.events, "artifact.rejected").map((event) => event.errors)).toEqual([[expect.stringMatching(/^NOTES\.md has nothing in it with your change, and has one line now\. /)]]);
    expect(await notes.read("NOTES.md")).toBe("\n");
  });

  it("is asked about its size as well where that comes up with its answer to another question, and not a third time", async () => {
    const workspace = await shop();
    await workspace.write([{ path: "src/cart.js", content: `${CART}${lines(SMALL_LINES)}` }]);
    const wipes = { taskId: "T-0", summary: ONE_CHANGE.summary, files: [...ONE_CHANGE.files, { path: "src/cart.js", content: "" }] };
    const { result, provider } = await runOnly(thenTheTeam([wipes, wipes, wipes, ONE_CHANGE]), workspace);
    const asked = ofType(result.events, "artifact.rejected").filter((event) => event.subject === "T-0").map((event) => event.errors);
    expect(asked).toEqual([[expect.stringMatching(/^src\/cart\.js has nothing in it with your change/)], [expect.stringMatching(/^Your change comes to \d+ lines in 2 files, /)]]);
    expect(prompts(provider, "developer").slice(0, 3).filter((prompt) => prompt.includes("Use T-0 as the taskId."))).toHaveLength(3);
    expect(ofType(result.events, "handed.over")).toMatchObject([{ by: "harness", why: expect.stringMatching(/^its change came to \d+ lines/) }]);
    // Its answer to the first can be one that needs no second.
    const other = await shop();
    await other.write([{ path: "src/cart.js", content: `${CART}${lines(SMALL_LINES)}` }]);
    const right = await runOnly({ "change_set:T-0": [wipes, ONE_CHANGE], "review:T-0": [approve] }, other);
    expect(ofType(right.result.events, "artifact.rejected")).toHaveLength(1);
  });

  it("knows from a log what it was asked, by the questions as they read", () => {
    const values = unprovenValues([{ id: "The request", statement: "It says 'Nothing to do.' and 'Done.'" }], [{ content: "" }]);
    for (const [what, said] of [["hand_over", sureToHandOver("it is large")], ["size", isAllOfThat(230, 2)], ["tests", "Nothing in your change is a test. Add tests under test/ that prove what the request asks for."], ["values", values[0] ?? ""], ["values", (values[0] ?? "").replace("no test has them", "no test has it")]] as const) expect(askedAlready([said, "something else"]), what).toEqual([what]);
    expect(askedAlready(["reply is not valid JSON"])).toEqual([]);
  });

  it("goes to the team when the change comes to more lines than a small job has, tests not counted", async () => {
    const big = { ...ONE_CHANGE, files: [...ONE_CHANGE.files, { path: "src/table.js", content: lines(SMALL_LINES) }] };
    const { result, provider, workspace } = await runOnly(thenTheTeam([big]));
    expect(result.reason).toBeUndefined();
    // It is asked first whether the request calls for all of that, and sends the same again.
    const [, sure] = prompts(provider, "developer") as [string, string];
    expect(sure).toContain(`Your change comes to ${SMALL_LINES + 13} lines in 3 files, tests not counted, and a job for one agent has ${SMALL_LINES} at most. Sent as it is, it goes to a team that begins again from nothing.`);
    // One that gives the job away for that has answered, and is not asked whether it is sure.
    const given = await runOnly(thenTheTeam([big, { hand_over: "it cannot be done with less" }, ONE_CHANGE]));
    wentToTheTeam(given.result.events, "agent", "it cannot be done with less");
    expect(given.provider.requests.filter((request) => request.subject === "T-0")).toHaveLength(2);
    // One that can do with less keeps the job, and is not asked about what it had sent before that.
    const less = await runOnly({ "change_set:T-0": [big, ONE_CHANGE], "review:T-0": [approve] });
    expect(ofType(less.result.events, "handed.over")).toEqual([]);
    expect(ofType(less.result.events, "team.sized")).toMatchObject([{ size: "one", why: "its change had 13 lines in 2 files when it landed, tests not counted" }]);
    wentToTheTeam(result.events, "harness", `its change came to ${SMALL_LINES + 13} lines in 3 files, tests not counted, and a job for one agent has ${SMALL_LINES} at most`);
    expect(await workspace.read("src/table.js")).toBeNull();
    // As many lines of tests are no reason to.
    const tested = { ...ONE_CHANGE, files: [...ONE_CHANGE.files, { path: "test/table.js", content: lines(SMALL_LINES) }] };
    const kept = await runOnly({ "change_set:T-0": [tested], "review:T-0": [approve] });
    expect(ofType(kept.result.events, "handed.over")).toEqual([]);
    expect(ofType(kept.result.events, "team.sized")).toMatchObject([{ size: "one" }]);
  });

  it("goes to the team when the change does not get through its trials, its reviewer, or the checks on what it sends", async () => {
    // Trials: it changes something each time, and the project's tests go on failing.
    const text = (n: number) => ({ ...ONE_CHANGE, files: [...ONE_CHANGE.files, { path: "src/n.js", content: `export const n = ${n};\n` }], edits: n > 1 ? [] : [...CART_EDITS.slice(0, 2), { path: "src/cart.js", find: "quantity, 0);\n", replace: "quantity, 0);\n  return String(applyDiscount(sum, code));\n" }] });
    const trials = await runOnly(thenTheTeam([text(1), text(2), text(3)]), undefined, { trial: true, limits: { trialRounds: 2 } });
    expect(trials.result.reason).toBeUndefined();
    wentToTheTeam(trials.result.events, "harness", "the project's tests still failed with its change after 3 tries");
    expect(ofType(trials.result.events, "trial.ran").map((event) => [event.taskId, event.exitCode === 0])).toEqual([["T-0", false], ["T-0", false], ["T-0", false], ["T-1", true]]);
    expect(await trials.workspace.read("src/n.js")).toBeNull();

    // Review: its reviewer asks for changes for as many rounds as there are.
    const no = { verdict: "request_changes", findings: [{ severity: "major", file: "src/cart.js", comment: "Not yet.", shows: "total([], 'SAVE10') gives nothing" }] };
    const review = await runOnly(thenTheTeam([ONE_CHANGE, { taskId: "T-0", summary: "Again.", files: ONE_CHANGE.files.slice(0, 1) }], { "review:T-0": [no] }), undefined, { limits: { reviewRounds: 1 } });
    wentToTheTeam(review.result.events, "harness", "its reviewer still asked for changes after 2 rounds");

    // Its replies: none of them is a change that can be taken.
    const stuck = await runOnly(thenTheTeam(["I am not sure."]));
    wentToTheTeam(stuck.result.events, "harness", "it did not come to a change the harness could take");
  });

  it("is not given away by a budget that is spent, which ends the run and can be raised", async () => {
    const workspace = await shop();
    const before = await snapshotWorkspace(workspace);
    const { result } = await runOnly(oneAgentScript(), workspace, { budget: { maxModelCalls: 2 } });
    expect(result.status).toBe("failed");
    expect(ofType(result.events, "handed.over")).toEqual([]);
    expect(ofType(result.events, "run.finished")[0]?.cause).toEqual({ kind: "budget", limit: "calls" });
    const on = await runOnly({ "review:T-0": [approve] }, workspace, { budget: { maxModelCalls: 2 } }, { resume: { events: result.events, before, by: "you" } });
    expect(on.result.reason).toBeUndefined();
    expect(on.result.status).toBe("succeeded");
    expect(on.provider.requests.map((request) => request.role)).toEqual(["reviewer"]);
  });

  it("takes a reply that has work in it for its work, whatever else it says", async () => {
    const both = await runOnly({ "change_set:T-0": [{ ...ONE_CHANGE, hand_over: "On second thought." }], "review:T-0": [approve] });
    expect(both.result.status).toBe("succeeded");
    expect(ofType(both.result.events, "handed.over")).toEqual([]);
    // And one line of why is all that is kept, without the full stop, since it is said in the middle of a sentence.
    const long = await runOnly(thenTheTeam([{ hand_over: `Too much.\n\n${"x".repeat(1_000)}` }]));
    expect(ofType(long.result.events, "handed.over")[0]?.why).toHaveLength(300);
    expect(ofType(long.result.events, "handed.over")[0]?.why).toMatch(/^Too much\. x+$/);
    const plain = await runOnly(thenTheTeam([{ hand_over: " It needs a screen. " }]));
    expect(ofType(plain.result.events, "handed.over")[0]?.why).toBe("It needs a screen");
  });

  it("is the team's from the start where whoever runs it wants a plan first, or took somebody off the team", async () => {
    for (const config of [{ team: "whole" as const }, { team: "short" as const }, { team: "sized" as const, without: ["qa" as const] }]) {
      const { result, provider } = await runOnly({ ...shopScript(), ...(config.team === "short" ? smallShopScript() : {}), "change_set:T-0": [] }, undefined, config);
      expect(result.reason, JSON.stringify(config)).toBeUndefined();
      expect(ofType(result.events, "run.started")[0]?.first).toBeUndefined();
      expect(roles(provider)[0]).toBe("product_owner");
      expect(ofType(result.events, "approval.requested")).toHaveLength(1);
    }
  });
});

describe("what a change comes to", () => {
  const isTest = (path: string): boolean => path.startsWith("test/");
  it("counts the lines it adds and takes away, and the files they are in, without those of tests", () => {
    const before = new Map([["src/cart.js", CART], ["old.js", "a\nb\nc\n"], ["test/cart.test.js", CART_TEST], ["same.js", "x\n"]]);
    expect(sizeOf({ files: [{ path: "src/cart.js", content: CART_WITH_DISCOUNT }] }, before, isTest)).toEqual({ files: 1, lines: 7 });
    expect(sizeOf({ files: [{ path: "new.js", content: "a\nb\n" }] }, before, isTest)).toEqual({ files: 1, lines: 2 });
    expect(sizeOf({ files: [], deletes: ["old.js"] }, before, isTest)).toEqual({ files: 1, lines: 3 });
    expect(sizeOf({ files: [{ path: "test/cart.test.js", content: "" }, { path: "same.js", content: "x\n" }] }, before, isTest)).toEqual({ files: 0, lines: 0 });
    // In a long file as in a short one: two lines far apart are two lines, and not all that is between them.
    const long = Array.from({ length: 5_000 }, (_, i) => `line ${i}`);
    const now = long.map((line, i) => (i === 3 || i === 4_990 ? `${line}, changed` : line)).join("\n");
    expect(sizeOf({ files: [{ path: "long.py", content: now }] }, new Map([["long.py", long.join("\n")]]), isTest)).toEqual({ files: 1, lines: 4 });
    // A file that came and went with the change was never there.
    expect(sizeOf({ files: [], deletes: ["codes.js"] }, before, isTest)).toEqual({ files: 0, lines: 0 });
    // An empty new file is a file, and no line.
    expect(sizeOf({ files: [{ path: "src/__init__.py", content: "" }] }, before, isTest)).toEqual({ files: 1, lines: 0 });
  });

  it("can be a job in a folder that has nothing in it yet", async () => {
    const workspace = await tempWorkspace();
    await workspace.write([{ path: "package.json", content: '{ "type": "module" }\n' }]);
    const change = { taskId: "T-0", summary: "Add add.", files: [{ path: "add.js", content: "export const add = (a, b) => a + b;\n" }, { path: "test/add.test.js", content: 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { add } from "../add.js";\n\ntest("adds", () => assert.equal(add(1, 2), 3));\n' }] };
    const { result } = await runOnly({ "change_set:T-0": [change], "review:T-0": [approve] }, workspace);
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
  });
});
