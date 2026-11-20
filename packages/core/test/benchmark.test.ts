import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  MemoryEventStore,
  ScriptedProvider,
  loadBenchmark,
  runBenchmark,
  summarizeBenchmark,
  type BenchmarkTaskResult,
  type ScriptedReply,
  type TeamConfigInput,
} from "../src/index.js";
import { CART, CART_TEST, shopScript, smallShopScript } from "./shop.js";

/** The whole change in one change set, its tests included, as one agent alone sends it. */
const alone = (): ScriptedReply => structuredClone(smallShopScript()["change_set:T-1"]?.[0]) as ScriptedReply;

const HIDDEN = `import assert from "node:assert/strict";
import { test } from "node:test";
import { total } from "../src/cart.js";

test("SAVE10 takes exactly ten percent off", () => {
  assert.equal(total([{ price: 1000, quantity: 1 }], "SAVE10"), 900);
});
`;

async function put(file: string, content: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, "utf8");
}

/** A repository with one starting project and one benchmark task on it. */
async function fixture(task: object = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "ensemble-bench-test-"));
  await put(path.join(root, "shop/package.json"), '{ "name": "shop", "type": "module" }\n');
  await put(path.join(root, "shop/src/cart.js"), CART);
  await put(path.join(root, "shop/test/cart.test.js"), CART_TEST);
  await put(path.join(root, "shop/node_modules/dep/index.js"), "not copied\n");
  await put(
    path.join(root, "bench/discount/task.json"),
    JSON.stringify({
      id: "discount",
      kind: "feature",
      title: "Add discount codes",
      body: "total should accept a discount code. SAVE10 takes 10% off.",
      base: "shop",
      testCommand: "node --test",
      testDir: "test/",
      checks: [
        { name: "The original tests still pass", command: "node --test test/cart.test.js" },
        { name: "SAVE10 takes ten percent off", command: "node --test checks/discount.test.js" },
      ],
      ...task,
    }),
  );
  await put(path.join(root, "bench/discount/hidden/checks/discount.test.js"), HIDDEN);
  return { root, tasks: await loadBenchmark(path.join(root, "bench"), root) };
}

async function run(script: Record<string, ScriptedReply[]> = {}, config: TeamConfigInput = {}, task: object = {}) {
  const { tasks } = await fixture(task);
  const results: { result: BenchmarkTaskResult; diff: string }[] = [];
  const report = await runBenchmark({
    tasks,
    provider: new ScriptedProvider({ ...shopScript(), ...script }),
    config: { models: { fast: "small", strong: "large" }, ...config },
    onResult: (result, diff) => void results.push({ result, diff }),
  });
  return { report, result: report.tasks[0] as BenchmarkTaskResult, diff: results[0]?.diff ?? "" };
}

/** The team builds a 20% discount and its own QA writes tests that agree with it. */
const wrongButSelfConsistent = (): Record<string, ScriptedReply[]> => {
  const base = shopScript();
  const change = structuredClone(base["change_set:T-1"]?.[0]) as { files: { content: string }[] };
  change.files[0]!.content = change.files[0]!.content.replace("0.1", "0.2");
  const suite = structuredClone(base["test_suite"]?.[1]) as { files: { content: string }[] };
  suite.files[0]!.content = suite.files[0]!.content.replace("900", "800");
  return { "change_set:T-1": [change], test_suite: [base["test_suite"]?.[0] as ScriptedReply, suite] };
};

describe("the benchmark", () => {
  it("says what desks did, and says so when it was run without them", async () => {
    const off = await run();
    expect(off.report.desks).toEqual({ trial: false, commands: false });
    expect(off.result).toMatchObject({ trials: { made: 0, failed: 0 }, commands: 0 });
    expect(summarizeBenchmark(off.report)).toContain("Desks     off: no change was tried before review, and developers ran no commands");

    const on = await run({}, { trial: true });
    expect(on.report.desks).toEqual({ trial: true, commands: false });
    // Two tasks, each tried once, and the shop's own test passes with both.
    expect(on.result.trials).toEqual({ made: 2, failed: 0 });
    expect(on.report.summary).toMatchObject({ trials: 2, trialsFailed: 0, commands: 0, solved: 1 });
    expect(summarizeBenchmark(on.report)).toContain("Desks     2 change(s) tried before review, 0 of them failing the project's tests; no commands for developers");
  });

  it("counts a task as solved when every hidden check passes", async () => {
    const { report, result, diff } = await run();
    expect(result.status).toBe("succeeded");
    expect(result.checks).toEqual([
      { name: "The original tests still pass", passed: true },
      { name: "SAVE10 takes ten percent off", passed: true },
    ]);
    expect(result).toMatchObject({ solved: true, overclaimed: false, models: ["large", "small"] });
    expect(result.filesChanged).toEqual(["src/cart.js", "src/discount.js"]);
    expect(diff).toContain("### src/cart.js\n@@");
    expect(diff).toContain("+export function total(items, code) {");
    expect(report.summary).toMatchObject({ scored: 1, solved: 1, reportedSuccess: 1, overclaimed: 0, checksPassed: 2, checksTotal: 2 });
    expect(result.modelCalls).toBeGreaterThan(8);
  });

  it("catches a run that passed its own tests and is still wrong", async () => {
    const { report, result } = await run(wrongButSelfConsistent());
    // The team's QA agreed with the team's code, so the run called itself a success.
    expect(result.status).toBe("succeeded");
    expect(result.checks.map((c) => c.passed)).toEqual([true, false]);
    expect(result.checks[1]?.output).toContain("800");
    expect(result).toMatchObject({ solved: false, overclaimed: true });
    expect(report.summary).toMatchObject({ solved: 0, reportedSuccess: 1, overclaimed: 1 });
    expect(summarizeBenchmark(report)).toContain("WRONG   discount: 1/2 checks, run succeeded");
    expect(summarizeBenchmark(report)).toContain("failed: SAVE10 takes ten percent off");
  });

  it("scores against the original tests, not the team's", async () => {
    const { tasks } = await fixture();
    let seen: string[] = [];
    const report = await runBenchmark({
      tasks,
      provider: new ScriptedProvider(shopScript()),
      // Look at the workspace through the last event of the run, before scoring changes it.
      onEvent: (_, event) => {
        if (event.type === "files.written") seen = [...seen, ...event.paths];
      },
    });
    expect(seen).toContain("test/discount.test.js");
    expect(report.tasks[0]?.filesChanged).not.toContain("test/discount.test.js");
    expect(report.tasks[0]?.solved).toBe(true);
  });

  it("leaves out a task whose starting project is missing, and says why", async () => {
    const { report, result } = await run({}, {}, { base: "not-checked-out" });
    expect(result).toMatchObject({ status: "skipped", solved: false, checks: [] });
    expect(result.reason).toContain("not-checked-out is not here");
    expect(report.summary).toMatchObject({ scored: 0, solved: 0, modelCalls: 0 });
    expect(summarizeBenchmark(report)).toContain("discount: skipped");
  });

  it("stops before the team starts when the project cannot be set up", async () => {
    const { result } = await run({}, {}, { setup: "echo no network >&2; exit 3" });
    expect(result).toMatchObject({ status: "setup_failed", modelCalls: 0 });
    expect(result.reason).toContain("no network");
  });

  it("gives each task to the team and to one agent alone, on copies of their own, and says how each did side by side", async () => {
    const { tasks } = await fixture();
    const stores: string[] = [];
    const finished: string[] = [];
    const report = await runBenchmark({
      tasks,
      crews: ["team", "alone"],
      // The team's developers are scripted by task; the one agent's change sets have no task to be scripted by.
      provider: new ScriptedProvider({ ...shopScript(), change_set: [alone()] }),
      config: { models: { fast: "small", strong: "large" } },
      storeFor: (task, crew) => {
        stores.push(`${crew}/${task.id}`);
        return new MemoryEventStore();
      },
      onResult: (result) => void finished.push(`${result.crew}/${result.id}`),
    });
    expect(report.crews).toEqual(["team", "alone"]);
    expect(report.tasks.map((task) => [task.crew, task.id, task.solved, task.status])).toEqual([
      ["team", "discount", true, "succeeded"],
      ["alone", "discount", true, "succeeded"],
    ]);
    expect(stores).toEqual(["team/discount", "alone/discount"]);
    expect(finished).toEqual(["team/discount", "alone/discount"]);
    // Each was scored by the same checks, on what it changed, and counted apart.
    expect(report.tasks[1]).toMatchObject({ checks: [{ passed: true }, { passed: true }], modelCalls: 1, testRuns: 1, filesChanged: ["src/cart.js", "src/discount.js"] });
    expect(report.by.alone).toMatchObject({ scored: 1, solved: 1, reportedSuccess: 1, overclaimed: 0, modelCalls: 1 });
    expect(report.by.team?.modelCalls).toBeGreaterThan(8);
    expect(report.summary).toEqual(report.by.team);

    const said = summarizeBenchmark(report);
    expect(said).toContain("Who       the team, then one agent alone, each on a fresh copy of each task, with the same model, tools and budget");
    expect(said).toMatch(/\nthe team         solved 1 of 1, 2 of 2 checks passed, 0 called a success and wrong, \d+ model calls/);
    expect(said).toContain("\none agent alone  solved 1 of 1, 2 of 2 checks passed, 0 called a success and wrong, 1 model calls");
    expect(said).toMatch(/\n  discount\n    the team         SOLVED  2\/2 checks, run succeeded, \d+ calls/);
    expect(said).toContain("\n    one agent alone  SOLVED  2/2 checks, run succeeded, 1 calls");
  });

  it("reads the project before each task as the app does, and tells whoever does it the same", async () => {
    const { root, tasks } = await fixture();
    await put(path.join(root, "shop/AGENTS.md"), "Keep every price in cents.\n");
    const logs = new Map<string, MemoryEventStore>();
    const provider = new ScriptedProvider({ ...shopScript(), change_set: [alone()] });
    await runBenchmark({
      tasks,
      crews: ["team", "alone"],
      provider,
      storeFor: (task, crew) => {
        const store = new MemoryEventStore();
        logs.set(crew, store);
        return store;
      },
    });
    for (const crew of ["team", "alone"]) {
      const read = logs.get(crew)?.read().find((event) => event.type === "project.read");
      expect(read, crew).toMatchObject({ test: { command: "node --test", from: "you" }, tests: { dir: "test/" }, rules: { path: "AGENTS.md" } });
    }
    // The one agent and the team's developers alike are shown the project's own instructions.
    const shown = provider.requests.filter((request) => request.kind === "change_set").map((request) => request.prompt);
    expect(shown.length).toBeGreaterThanOrEqual(3);
    for (const prompt of shown) expect(prompt).toContain("Keep every price in cents.");
  });

  it("catches one agent alone that passed its own tests and is still wrong", async () => {
    const change = alone() as { files: { path: string; content: string }[] };
    for (const file of change.files) file.content = file.content.replace("0.1", "0.2").replace("900", "800");
    const { tasks } = await fixture();
    const report = await runBenchmark({ tasks, crews: ["alone"], provider: new ScriptedProvider({ change_set: [change as ScriptedReply] }) });
    expect(report.tasks[0]).toMatchObject({ crew: "alone", status: "succeeded", solved: false, overclaimed: true });
    const said = summarizeBenchmark(report);
    expect(said).toContain("Who       one agent alone, with the same model, tools and budget a team would have");
    expect(said).toContain("Reported  one agent alone called 1 of 1 runs a success; 1 of those failed a hidden check");
    expect(said).toContain("WRONG   discount: 1/2 checks, run succeeded, 1 calls");
    expect(said).not.toContain("Desks");
  });

  it("refuses a task file that does not fit", async () => {
    const { root } = await fixture();
    await put(path.join(root, "bench/broken/task.json"), JSON.stringify({ id: "other", title: "x" }));
    await expect(loadBenchmark(path.join(root, "bench"), root)).rejects.toThrow(/broken.*not a valid benchmark task/);
  });
});
