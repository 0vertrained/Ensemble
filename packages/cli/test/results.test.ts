import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildResults, collectRuns, escapeHtml, groupRuns, resultsPage, took, type ResultCrew, type ResultRun, type ResultTask } from "../src/results.js";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const MAIN = path.join(ROOT, "packages", "cli", "dist", "main.js");

async function put(file: string, content: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, typeof content === "string" ? content : JSON.stringify(content), "utf8");
}

const check = (passed: boolean) => ({ name: "a check", passed });
const task = (id: string, title: string, more: Record<string, unknown> = {}) => ({ id, kind: "feature", title, status: "succeeded", checks: [check(true), check(true)], solved: true, overclaimed: false, modelCalls: 10, tokens: 1000, durationSec: 60, models: ["the-model"], ...more });

/** A task as it is reported when this model answered every call of it. */
const by = (...models: string[]) => (done: ReturnType<typeof task>) => ({ ...done, models });

/**
 * A runs folder as the live-runs branch keeps it: a report from before crews and repeats, one from after with
 * the team and Aider each doing each task twice, a run that stopped before its report, one that left nothing to
 * read, and runs of other kinds.
 */
async function runsFolder(): Promise<string> {
  const runs = path.join(await mkdtemp(path.join(tmpdir(), "ensemble-results-test-")), "runs");
  await put(path.join(runs, "20261110-210322-benchmark1", "benchmark.json"), {
    startedAt: "2026-11-10T20:55:00.000Z",
    models: { strong: "gemma4:31b", fast: "gemma4:31b", roles: {} },
    summary: { scored: 2, solved: 1 },
    tasks: [
      task("cents", "Show prices in cents"),
      task("undo", 'Add an undo <script>alert("x")</script> command', { status: "escalated", checks: [check(true), check(false)], solved: false, modelCalls: 14, tokens: 3000, durationSec: 180 }),
      // Left out: no checks ran, so it says nothing of how the team does, whatever it says of itself.
      task("rust-only", "Needs Rust", { status: "skipped", checks: [], solved: true, modelCalls: 0, tokens: 0, durationSec: 0 }),
    ].map(by("gemma4:31b")),
  });
  await put(path.join(runs, "20261121-120000-benchmark7", "benchmark.json"), {
    startedAt: "2026-11-21T12:00:00.000Z",
    models: { strong: "glm-5.3", fast: "small-one", roles: { developer: "coder-x" } },
    crews: ["team", "aider"],
    repeats: 2,
    tasks: [
      task("cents", "Show prices in cents", { crew: "team", round: 1, source: { repo: "shop/cart", link: "https://github.com/shop/cart/pull/12" } }),
      task("cents", "Show prices in cents", { crew: "aider", round: 1, checks: [check(true), check(false)], solved: false, source: { repo: "shop/cart", link: "https://github.com/shop/cart/pull/12" } }),
      task("cents", "Show prices in cents", { crew: "team", round: 2, modelCalls: 20, tokens: 3000, durationSec: 120, source: { repo: "shop/cart", link: "https://github.com/shop/cart/pull/12" } }),
      task("cents", "Show prices in cents", { crew: "aider", round: 2, source: { repo: "shop/cart", link: "https://github.com/shop/cart/pull/12" } }),
      task("undo", "Add an undo command", { crew: "team", round: 1, source: { repo: "evil", link: "javascript:alert(1)" } }),
      task("undo", "Add an undo command", { crew: "aider", round: 1, checks: [check(false)], solved: false }),
      task("undo", "Add an undo command", { crew: "team", round: 2, checks: [check(false)], solved: false }),
      task("undo", "Add an undo command", { crew: "aider", round: 2, checks: [check(false)], solved: false }),
    ].map(by("coder-x", "glm-5.3", "small-one")),
  });
  // Stopped before its report: what each task it finished wrote beside its log is what there is.
  await put(path.join(runs, "20261121-130000-benchmark8", "cents", "result.json"), task("cents", "Show prices in cents", { crew: "team" }));
  await put(path.join(runs, "20261121-130000-benchmark8", "undo", "result.json"), task("undo", "Add an undo command", { crew: "team", checks: [check(false)], solved: false }));
  await put(path.join(runs, "20261121-130000-benchmark8", "console.log"), "BENCHMARK  2 task(s)\n");
  // Nothing to read at all.
  await put(path.join(runs, "20261122-000000-benchmark9", "benchmark.json"), "{ not json");
  await put(path.join(runs, "20261110-051857-run3", "events.jsonl"), "{}\n");
  await put(path.join(runs, "20261110-054303-reviewer-check1", "report.json"), {});
  return runs;
}

/** How a report from before such runs were told apart has one the model service ended: scored, as a failure of the crew's. */
const ended = (agent: string, more: Record<string, unknown> = {}) => ({
  status: "failed",
  reason: `model provider error for ${agent}: Ollama request failed after 3 attempts (HTTP 429: you (someone) have reached your session usage limit)`,
  checks: [check(true), check(false)],
  solved: false,
  ...more,
});

/** A finished run, and after it one of the team and one agent alone that the end of a usage limit cut short. */
async function cutShort(): Promise<string> {
  const runs = path.join(await mkdtemp(path.join(tmpdir(), "ensemble-results-test-")), "runs");
  const models = { strong: "the-model", fast: "the-model", roles: {} };
  await put(path.join(runs, "20261111-072720-benchmark2", "benchmark.json"), { startedAt: "2026-11-11T06:46:00.000Z", models, tasks: [task("cents", "Show prices in cents")] });
  await put(path.join(runs, "20261125-044506-benchmark3", "benchmark.json"), {
    startedAt: "2026-11-25T03:19:00.000Z",
    models,
    crews: ["team", "alone"],
    tasks: [
      task("cents", "Show prices in cents", { crew: "team" }),
      task("cents", "Show prices in cents", { crew: "alone", ...ended("engineer", { modelCalls: 15, tokens: 9000 }) }),
      // Its work was done, and only its closing words were missing.
      task("undo", "Add an undo command", { crew: "team", ...ended("release", { checks: [check(true), check(true)] }) }),
      task("undo", "Add an undo command", { crew: "alone", ...ended("engineer", { modelCalls: 0, tokens: 0 }) }),
    ],
  });
  return runs;
}

describe("the benchmark's results, from what its runs kept", () => {
  it("reads every run of the benchmark, newest first, and nothing else", async () => {
    const runs = await collectRuns(await runsFolder());
    expect(runs.map((run) => [run.name, run.number, run.finished])).toEqual([
      ["20261122-000000-benchmark9", 9, false],
      ["20261121-130000-benchmark8", 8, false],
      ["20261121-120000-benchmark7", 7, true],
      ["20261110-210322-benchmark1", 1, true],
    ]);
    // A run with no report says when it started by its folder's name, which is when it was kept.
    expect(runs[0]?.startedAt).toBe("2026-11-22T00:00:00.000Z");
    expect(runs[0]?.tasks).toEqual([]);
  });

  it("counts a report from before crews and repeats as the team's, and leaves out what was not scored", async () => {
    const run = (await collectRuns(await runsFolder())).find((one) => one.number === 1);
    expect(run?.crews).toEqual([expect.objectContaining({ crew: "team", scored: 2, solved: 1, tasks: 2, checksPassed: 3, checksTotal: 4, modelCalls: 24, tokens: 4000, durationSec: 240 })]);
    expect(run?.tasks.find((one) => one.id === "rust-only")).toMatchObject({ scored: 0, solved: 0, status: "skipped" });
    expect(run?.repeats).toBe(1);
  });

  it("puts each crew's times at a task on one line, and works out how steady the share is over tasks", async () => {
    const run = (await collectRuns(await runsFolder())).find((one) => one.number === 7);
    expect(run?.models).toEqual({ strong: "glm-5.3", fast: "small-one", roles: { developer: "coder-x" } });
    expect(run?.crews.map((crew) => [crew.crew, crew.scored, crew.solved, crew.tasks])).toEqual([
      ["team", 4, 3, 2],
      ["aider", 4, 1, 2],
    ]);
    // The team solved one task both times and the other once: shares of 1 and 0.5.
    const team = run?.crews[0];
    expect(team?.rate).toBeCloseTo(0.75);
    expect(team?.margin).toBeCloseTo(1.96 * Math.sqrt(0.125 / 2));
    const cents = run?.tasks.find((one) => one.id === "cents" && one.crew === "team");
    expect(cents).toMatchObject({ runs: 2, scored: 2, solved: 2, modelCalls: 15, tokens: 2000, durationSec: 90, source: { repo: "shop/cart", link: "https://github.com/shop/cart/pull/12" } });
    // A link that is not to a page on the web is not kept.
    expect(run?.tasks.find((one) => one.id === "undo" && one.crew === "team")).not.toHaveProperty("source");
  });

  it("tells a run that stopped short from the tasks it had finished", async () => {
    const run = (await collectRuns(await runsFolder())).find((one) => one.number === 8);
    expect(run).toMatchObject({ finished: false, models: { strong: "the-model" } });
    expect(run?.crews).toEqual([expect.objectContaining({ crew: "team", scored: 2, solved: 1 })]);
  });

  it("does not score what the model service cut off, though its report did, and takes the run as one that stopped short", async () => {
    const { runs, groups } = await buildResults(await cutShort());
    expect(runs[0]).toMatchObject({ number: 3, finished: false, cutOff: 2 });
    expect(runs[0]?.crews).toEqual([
      expect.objectContaining({ crew: "team", scored: 2, solved: 2, checksPassed: 4, checksTotal: 4, modelCalls: 20, tokens: 2000 }),
      expect.objectContaining({ crew: "alone", scored: 0, solved: 0, checksPassed: 0, checksTotal: 0, modelCalls: 0, tokens: 0 }),
    ]);
    expect(groups.map((group) => group.runs)).toEqual([[2]]);
  });

  it("counts the rest of a run that went on after a task was cut off", async () => {
    const runs = path.join(await mkdtemp(path.join(tmpdir(), "ensemble-results-test-")), "runs");
    await put(path.join(runs, "20261201-120000-benchmark4", "benchmark.json"), {
      startedAt: "2026-12-01T12:00:00.000Z",
      models: { strong: "the-model", fast: "the-model", roles: {} },
      crews: ["team"],
      repeats: 2,
      tasks: [
        task("cents", "Show prices in cents", { round: 1, status: "cut_off", reason: "model provider error for qa: it went away", checks: [], solved: false, modelCalls: 4, tokens: 400 }),
        task("cents", "Show prices in cents", { round: 2 }),
        task("undo", "Add an undo command", { round: 1 }),
        task("undo", "Add an undo command", { round: 2, checks: [check(false)], solved: false }),
      ],
    });
    const built = await buildResults(runs);
    expect(built.runs[0]).toMatchObject({ finished: true, cutOff: 1, crews: [{ scored: 3, solved: 2, tasks: 2, modelCalls: 30, tokens: 3000 }] });
    // What a time at the task costs is told from the times that were scored.
    expect(built.runs[0]?.tasks[0]).toMatchObject({ runs: 2, scored: 1, solved: 1, modelCalls: 10, tokens: 1000 });
    const text = resultsPage(built).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    // Said beside the headline as well as where the run is told in full.
    expect(text.split("1 of its 4 tries at a task is not counted: the model service stopped answering before it was done.")).toHaveLength(3);
    expect(text).not.toContain("This run stopped");
  });

  it("puts side by side only the finished runs that gave the same tasks, the most solved first", async () => {
    const runs = await collectRuns(await runsFolder());
    // Another finished run of the same two tasks, with another model.
    const seven = runs.find((one) => one.number === 7) as ResultRun;
    const again: ResultRun = { ...seven, number: 10, models: { strong: "qwen3", fast: "qwen3", roles: {} }, crews: [{ ...(seven.crews[0] as ResultCrew), solved: 4, tokens: 9000 }] };
    const groups = groupRuns([again, ...runs]);
    expect(groups.map((group) => [group.tasks.map((one) => one.id), group.runs])).toEqual([
      [["cents", "undo"], [10, 7]],
      [["cents", "rust-only", "undo"], [1]],
    ]);
    expect(groups[0]?.models.map((line) => [line.model, line.crew, line.solved, line.scored, line.runs])).toEqual([
      ["qwen3", "team", 4, 4, 1],
      ["glm-5.3", "team", 3, 4, 1],
      ["glm-5.3", "aider", 1, 4, 1],
    ]);
  });
});

describe("runs through a route, whose name says nothing of the model behind it", () => {
  const HAIKU = "switchyard/anthropic/claude-haiku-5-5";
  const GEMMA = "switchyard/ollama-cloud/gemma4:31b";
  const route = { strong: "switchyard/ensemble", fast: "switchyard/ensemble", roles: {} };
  const kept = (day: string, ...tasks: object[]) => ({ startedAt: `2026-12-${day}T12:00:00.000Z`, models: route, crews: ["team"], repeats: 1, tasks });

  it("say which models answered, and stand together only where the same ones did", async () => {
    const runs = path.join(await mkdtemp(path.join(tmpdir(), "ensemble-results-test-")), "runs");
    const done = task("cents", "Show prices in cents");
    await put(path.join(runs, "20261219-120000-benchmark4", "benchmark.json"), kept("19", by(GEMMA)({ ...done, checks: [check(false)] })));
    await put(path.join(runs, "20261225-120000-benchmark5", "benchmark.json"), kept("25", by(HAIKU)(done)));
    await put(path.join(runs, "20261226-120000-benchmark6", "benchmark.json"), kept("26", by(HAIKU)(done)));
    // The model alone, by its own name: nothing is behind it.
    await put(path.join(runs, "20261227-120000-benchmark7", "benchmark.json"), { ...kept("27", by(HAIKU)(done)), models: { strong: HAIKU, fast: HAIKU, roles: {} } });

    const results = await buildResults(runs);
    expect(results.runs.map((run) => [run.number, run.answered])).toEqual([[7, []], [6, [HAIKU]], [5, [HAIKU]], [4, [GEMMA]]]);
    expect(results.groups[0]?.models.map((line) => [line.model, line.runs, line.solved])).toEqual([
      [HAIKU, 1, 1],
      ["switchyard/ensemble (anthropic/claude-haiku-5-5)", 2, 2],
      ["switchyard/ensemble (ollama-cloud/gemma4:31b)", 1, 0],
    ]);
    const text = resultsPage(results).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("switchyard/ensemble, answered by anthropic/claude-haiku-5-5");
    expect(text).toContain("switchyard/ensemble (ollama-cloud/gemma4:31b), the team");
  });

  it("name every model that answered where a backup took some of the calls, and none where the report never said", async () => {
    const runs = path.join(await mkdtemp(path.join(tmpdir(), "ensemble-results-test-")), "runs");
    await put(path.join(runs, "20261225-120000-benchmark5", "benchmark.json"), kept("25", by(HAIKU, GEMMA)(task("cents", "Show prices in cents"))));
    await put(path.join(runs, "20261226-120000-benchmark6", "cents", "result.json"), by(HAIKU)(task("cents", "Show prices in cents")));
    const [stopped, whole] = await collectRuns(runs);
    expect(whole?.answered).toEqual([HAIKU, GEMMA]);
    expect(resultsPage(await buildResults(runs))).toContain("answered by anthropic/claude-haiku-5-5 and ollama-cloud/gemma4:31b");
    // It stopped before its report, so nothing says what was asked for: its models are the ones that answered.
    expect([stopped?.models.strong, stopped?.answered]).toEqual([HAIKU, []]);
  });
});

describe("the page of results", () => {
  it("writes everything a run kept as text, and runs nothing", async () => {
    const page = resultsPage(await buildResults(await runsFolder(), new Date("2026-11-22T10:00:00Z")));
    expect(page).toContain("Add an undo &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; command");
    expect(page).not.toMatch(/<script/i);
    expect(page).not.toMatch(/ on[a-z]+=/i);
    expect(page).not.toContain("javascript:");
  });

  it("writes model names, crews and links from a report as text too", async () => {
    const results = await buildResults(await runsFolder());
    const hostile = '<img src=x onerror="alert(1)">';
    const run = results.runs.find((one) => one.number === 7) as ResultRun;
    run.models = { strong: hostile, fast: hostile, roles: { [hostile]: hostile } };
    (run.crews[1] as ResultCrew).crew = hostile;
    (run.tasks[0] as ResultTask).source = { repo: hostile, link: "https://github.com/shop/cart/pull/12?tab=files&view=all" };
    const page = resultsPage({ ...results, groups: groupRuns(results.runs) });
    expect(page).not.toContain("<img");
    expect(page).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(page).toContain('href="https://github.com/shop/cart/pull/12?tab=files&amp;view=all"');
  });

  it("asks no other site for anything: its only links are to pages a reader may open", async () => {
    const page = resultsPage(await buildResults(await runsFolder()), { font: new Uint8Array([119, 79, 70, 50]) });
    expect(page).not.toMatch(/\bsrc=/i);
    expect(page).not.toMatch(/@import|url\((?!data:)/i);
    expect(page).not.toMatch(/<link\b/i);
    const links = [...page.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);
    expect(links.filter((link) => link?.startsWith("http"))).toEqual(["https://github.com/shop/cart/pull/12"]);
    // The typeface is written into the page, with its licence named beside it.
    expect(page).toContain(`url(data:font/woff2;base64,${Buffer.from([119, 79, 70, 50]).toString("base64")})`);
    expect(page).toContain('<a href="OFL.txt">SIL Open Font License</a>');
  });

  it("says what each run did, newest first, and what each model did over the same tasks", async () => {
    const page = resultsPage(await buildResults(await runsFolder(), new Date("2026-11-22T10:00:00Z")));
    const text = page.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    const every = text.slice(text.indexOf("Every run"));
    const at = ["Benchmark 9 Nov 22", "Benchmark 8 Nov 21", "Benchmark 7 Nov 21", "Benchmark 1 Nov 10"].map((run) => every.indexOf(run));
    expect(at.every((one) => one >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(text).toContain("This run stopped before it had done any task.");
    expect(text).toContain("This run stopped before it finished. What is here is what it had done of 2 tasks by then.");
    expect(text).toContain("The team, then Aider. Each task 2 times, each time on a fresh copy.");
    expect(text).toContain("the team 3 of 4 runs solved, 75% give or take 49 points");
    expect(text).toContain("glm-5.3, fast small-one, developer coder-x");
    // A task's title once, with a line for each crew under it.
    expect(text).toContain("Show prices in cents The real change in shop/cart 2 of 2 The team. 4 of 4 checks passed. 15 model calls, 2,000 tokens, 2 min each time, on average. 1 of 2 Aider. 3 of 4 checks passed.");
    expect(text).toContain("Needs Rust not done");
    expect(text).not.toContain("Needs Rust 0 model calls");
    // The newest result is the newest run that scored anything, and a run that scored nothing says only that.
    expect(text).toContain("Latest result Benchmark 7, Nov 21, 2026. glm-5.3, fast small-one, developer coder-x 3 of 4 runs solved by the team");
    expect(text).toContain("Benchmark 9 Nov 22, 2026, 00:00 UTC. No model was recorded This run stopped before it had done any task. Benchmark 8");
    expect(text).toContain("2 tasks Benchmark 7 glm-5.3, the team 3 of 4 solved");
    expect(text).toContain("glm-5.3, Aider 1 of 4 solved");
    expect(text).toContain("glm-5.3, Aider 1 of 4 solved Over 1 run: 25% solved, 1,000 tokens and 1 min a task");
    expect(text).toContain("Built Nov 22, 2026 at 10:00 UTC from the reports the Benchmark workflow keeps, 4 runs in all.");
    // The graph is read out whole, in words: a column a run, oldest first.
    expect(page).toContain('aria-label="Share of tasks solved by the team, run by run, oldest first: Benchmark 1, 1 of 2; Benchmark 7, 3 of 4; Benchmark 8, 1 of 2, stopped short; Benchmark 9, nothing scored, stopped short."');
  });

  it("says which tasks a run the model service cut short never did, without repeating what the service said", async () => {
    const page = resultsPage(await buildResults(await cutShort()));
    const text = page.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("Latest result Benchmark 2, Nov 11, 2026.");
    expect(text).toContain("This run stopped before it finished. 2 of its 4 tries at a task are not counted: the model service stopped answering before they were done.");
    expect(text).toContain("the team 2 of 2 tasks solved");
    expect(text).toContain("one agent alone nothing scored");
    expect(text).toContain("Show prices in cents solved The team. 2 of 2 checks passed. 10 model calls, 1,000 tokens, 1 min. cut off One agent alone. Add an undo command solved The team.");
    expect(text).toContain("not run One agent alone.");
    expect(page).toContain("Benchmark 2, 1 of 1; Benchmark 3, 2 of 2, stopped short.");
    // The service's own words can name an account.
    expect(page).not.toMatch(/429|someone|usage limit/);
  });

  it("says so where no run has been kept", () => {
    const page = resultsPage({ builtAt: "2026-11-22T10:00:00.000Z", runs: [], groups: [] });
    expect(page).toContain("No run of the benchmark has been kept yet.");
    expect(page).not.toContain("@font-face");
    expect(page).not.toContain("OFL.txt");
  });

  it("says how long in the words a person would", () => {
    expect([took(45), took(60), took(840), took(3600), took(4619)]).toEqual(["45 s", "1 min", "14 min", "1 h", "1 h 17 min"]);
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  });
});

describe("ensemble results", () => {
  it("writes the page, the numbers and the typeface's licence", async () => {
    const runs = await runsFolder();
    const out = path.join(path.dirname(runs), "site");
    const said = await new Promise<{ code: number | null; out: string }>((resolve) => {
      const child = spawn(process.execPath, [MAIN, "results", "--runs", runs, "--out", out], { env: { ...process.env, NO_COLOR: "1" } });
      let text = "";
      child.stdout.on("data", (chunk) => (text += chunk));
      child.stderr.on("data", (chunk) => (text += chunk));
      child.on("close", (code) => resolve({ code, out: text }));
    });
    expect(said.code).toBe(0);
    expect(said.out).toContain("RESULTS  4 run(s) of the benchmark, 2 of them finished, in 2 set(s) of tasks");
    const page = await readFile(path.join(out, "index.html"), "utf8");
    expect(page).toContain("url(data:font/woff2;base64,");
    expect(JSON.parse(await readFile(path.join(out, "results.json"), "utf8"))).toMatchObject({ runs: [{ number: 9 }, { number: 8 }, { number: 7 }, { number: 1 }] });
    expect(await readFile(path.join(out, "OFL.txt"), "utf8")).toContain("SIL OPEN FONT LICENSE");
  });
});
