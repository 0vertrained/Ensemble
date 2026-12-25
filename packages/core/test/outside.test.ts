import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { aiderArgs, loadBenchmark, runBenchmark, ScriptedProvider, summarizeBenchmark, type Crew, type OutsideHarness, type RunEvent, type TeamConfigInput } from "../src/index.js";
import { CART, CART_TEST, CART_WITH_DISCOUNT } from "./shop.js";

const DISCOUNT = `const CODES = { SAVE10: 0.1 };

export function applyDiscount(cents, code) {
  return Math.round(cents * (1 - (CODES[code] ?? 0)));
}
`;
const HIDDEN = `import assert from "node:assert/strict";
import { test } from "node:test";
import { total } from "../src/cart.js";

test("SAVE10 takes ten percent off", () => assert.equal(total([{ price: 1000, quantity: 1 }], "SAVE10"), 900));
`;

/**
 * A stand-in for Aider, the way the benchmark starts it: it reads its one message, asks the model through the
 * address it is given, writes what each reply says to write, runs its test command, keeps its chat where it is
 * told to, and leaves. A reply can ask it to ask again, or to wait. A call that is not answered it makes once more.
 */
const STAND_IN = `import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execSync } from "node:child_process";
import path from "node:path";
const args = readFileSync(process.argv[2], "utf8").split("\\0").slice(0, -1);
const flag = (name) => args[args.indexOf(name) + 1];
const message = readFileSync(flag("--message-file"), "utf8");
// What git shows it of the project is what it finds its way round by, and what it is given to read beside it.
const read = args.flatMap((arg, i) => (arg === "--read" ? ["read: " + args[i + 1] + "\\n" + readFileSync(args[i + 1], "utf8")] : []));
// A call without the key it was given goes nowhere.
const unkeyed = await fetch(flag("--openai-api-base") + "/chat/completions", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
writeFileSync(flag("--chat-history-file"), "# aider chat\\n" + message + "\\n" + execSync("git ls-files").toString() + read.join("") + "unkeyed: " + unkeyed.status + "\\n");
for (let missed = 0; ; ) {
  const res = await fetch(flag("--openai-api-base") + "/chat/completions", {
    method: "POST",
    headers: { authorization: "Bearer " + flag("--openai-api-key"), "content-type": "application/json" },
    body: JSON.stringify({ model: flag("--model").replace(/^openai\\//, ""), messages: [{ role: "user", content: message }], seenKey: process.env.OLLAMA_API_KEY ?? "none", argsKey: flag("--openai-api-key") }),
  });
  if (!res.ok) { console.error(await res.text()); if (missed++ === 0) continue; process.exit(1); }
  const plan = JSON.parse((await res.json()).choices[0].message.content);
  for (const file of plan.files ?? []) { mkdirSync(path.dirname(file.path), { recursive: true }); writeFileSync(file.path, file.content); }
  if (plan.wait) await new Promise((resolve) => setTimeout(resolve, plan.wait));
  if (!plan.again) break;
}
mkdirSync(".aider.tags.cache.v4", { recursive: true });
writeFileSync(".aider.tags.cache.v4/cache.db", "x");
try { execSync(flag("--test-cmd"), { stdio: "inherit" }); } catch { process.exit(0); }
`;

async function put(file: string, content: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, "utf8");
}

const servers: { close: () => void }[] = [];
afterEach(() => servers.splice(0).forEach((server) => server.close()));

/** A model service that answers each call with the next of `plans`, or with the status one gives, and remembers what it was asked. */
async function service(plans: object[]) {
  const asked: { authorization: string | undefined; about: string; body: { model: string; seenKey: string; argsKey: string } }[] = [];
  const server = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => {
      asked.push({ authorization: req.headers.authorization, about: `${req.headers["x-about"] ?? ""}`, body: JSON.parse(text) });
      const plan = plans[Math.min(asked.length - 1, plans.length - 1)] as { refuse?: number };
      if (plan.refuse !== undefined) return res.writeHead(plan.refuse).end(JSON.stringify({ error: { message: "not this time" } }));
      res.writeHead(200, { "content-type": "application/json", "x-answered": "a-model-behind-it" });
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: JSON.stringify(plan) } }], usage: { prompt_tokens: 100, completion_tokens: 20 } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, asked };
}

async function bench(plans: object[], harness: Partial<OutsideHarness> | ((url: string) => Partial<OutsideHarness>) = {}, config: TeamConfigInput = {}, crews: Crew[] = ["aider"]) {
  const root = await mkdtemp(path.join(tmpdir(), "ensemble-outside-test-"));
  await put(path.join(root, "shop/package.json"), '{ "name": "shop", "type": "module" }\n');
  await put(path.join(root, "shop/src/cart.js"), CART);
  await put(path.join(root, "shop/test/cart.test.js"), CART_TEST);
  // The project's own instructions for agents.
  await put(path.join(root, "shop/AGENTS.md"), "# Shop\n\nKeep prices in cents.\n");
  // Source in a folder whose name is a build folder's elsewhere.
  await put(path.join(root, "shop/src/build/receipt.js"), "export const receipt = () => \"\";\n");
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
      // What an install leaves in a project: in the folders the tools install into, at the top and further down.
      setup: "mkdir -p node_modules/left .gopath/pkg src/vendor/node_modules/deep && echo x > node_modules/left/index.js && echo x > .gopath/pkg/mod.go && echo x > src/vendor/node_modules/deep/index.js",
      checks: [
        { name: "The original tests still pass", command: "node --test test/cart.test.js" },
        { name: "SAVE10 takes ten percent off", command: "node --test checks/discount.test.js" },
        // Scored as the copy was left: the scratch repository and Aider's own files are gone.
        { name: "Nothing of Aider's is left", command: "test ! -e .git && test ! -e .aider.tags.cache.v4" },
      ],
    }),
  );
  await put(path.join(root, "bench/discount/hidden/checks/discount.test.js"), HIDDEN);
  // Node reads an --env-file wherever it is on its command line, so the stand-in is handed its arguments in a file.
  const program = path.join(root, "aider");
  await writeFile(path.join(root, "aider.mjs"), STAND_IN, "utf8");
  await writeFile(program, `#!/bin/sh\nprintf '%s\\0' "$@" > "$HOME/args"\nexec "${process.execPath}" "${path.join(root, "aider.mjs")}" "$HOME/args"\n`, "utf8");
  await chmod(program, 0o755);
  const model = await service(plans);
  const kept: Record<string, string> = {};
  const events: RunEvent[] = [];
  // A key in this process's environment, as a server has one, which the harness must not be given.
  const had = process.env["OLLAMA_API_KEY"];
  process.env["OLLAMA_API_KEY"] = "this-machines-key";
  const report = await runBenchmark({
    tasks: await loadBenchmark(path.join(root, "bench"), root),
    provider: new ScriptedProvider({}),
    config: { models: { strong: "the-model", fast: "small" }, ...config },
    crews,
    outside: { name: "aider", program, upstream: { url: model.url, key: "the-real-key" }, model: "the-model", timeoutMs: 60_000, ...(typeof harness === "function" ? harness(model.url) : harness) },
    onEvent: (_, event) => void events.push(event),
    onKept: (_, __, ___, name, text) => void (kept[name] = text),
    // The team has no model here, which ends its run as a model service that does not answer would.
    sleep: async () => {},
  }).finally(() => {
    if (had === undefined) delete process.env["OLLAMA_API_KEY"];
    else process.env["OLLAMA_API_KEY"] = had;
  });
  return { report, result: report.tasks.find((task) => task.crew === "aider"), asked: model.asked, kept, events };
}

const RIGHT = { files: [{ path: "src/discount.js", content: DISCOUNT }, { path: "src/cart.js", content: CART_WITH_DISCOUNT }] };

describe("another harness on the benchmark's tasks", () => {
  it("does a task with the team's model, through a proxy that holds the key and counts the calls", async () => {
    const { report, result, asked, kept, events } = await bench([RIGHT]);
    expect(result).toMatchObject({ crew: "aider", status: "succeeded", solved: true, modelCalls: 1, tokens: 120, models: ["the-model"] });
    expect(result?.filesChanged).toEqual(["src/cart.js", "src/discount.js"]);
    // The model service was asked with the key; the harness had only a key for the proxy, and none in its environment.
    expect(asked).toHaveLength(1);
    expect(asked[0]?.authorization).toBe("Bearer the-real-key");
    expect(asked[0]?.body).toMatchObject({ model: "the-model", seenKey: "none" });
    expect(asked[0]?.body.argsKey).not.toBe("the-real-key");
    // Its test command ran the project's tests here, where the benchmark runs every command.
    const ran = events.filter((event): event is Extract<RunEvent, { type: "command.ran" }> => event.type === "command.ran");
    expect(ran.map((one) => [one.command, one.exitCode])).toEqual([["node --test", 0]]);
    expect(result?.testRuns).toBe(1);
    expect(events[0]).toMatchObject({ type: "run.started", harness: "aider", models: { strong: "the-model" } });
    expect(kept["aider.chat.md"]).toContain("Add discount codes");
    // It is shown the project's files, and not what was installed into it.
    expect(kept["aider.chat.md"]).toContain("src/cart.js");
    expect(kept["aider.chat.md"]).toContain("src/build/receipt.js");
    expect(kept["aider.chat.md"]).not.toMatch(/node_modules|\.gopath/);
    // Nothing reaches the model through the count without the key the harness was given.
    expect(kept["aider.chat.md"]).toContain("unkeyed: 401");
    // It is given the project's own instructions for agents to read, as the team is shown them.
    expect(kept["aider.chat.md"]).toContain("read: AGENTS.md\n# Shop\n\nKeep prices in cents.");
    expect(summarizeBenchmark(report)).toContain("Who       Aider, with the model that writes the team's code and the same budget");
    expect(summarizeBenchmark(report)).toContain("SOLVED  discount: 3/3 checks, run succeeded, 1 calls, 120 tokens, 1 test run(s)");
    expect(summarizeBenchmark(report)).toContain("Reported  Aider makes no claim that its work is right: it answers the request and stops");
  });

  it("counts no claim of success for Aider, which makes none, beside the team that does", async () => {
    // Twenty percent off where ten was asked for: Aider ends its run as it always does, and the hidden check fails.
    const wrong = { files: [{ path: "src/discount.js", content: DISCOUNT.replace("0.1", "0.2") }, { path: "src/cart.js", content: CART_WITH_DISCOUNT }] };
    const { report, result } = await bench([wrong], {}, {}, ["team", "aider"]);
    expect(result).toMatchObject({ crew: "aider", status: "succeeded", solved: false, overclaimed: false });
    expect(report.by.aider).toMatchObject({ scored: 1, solved: 0, overclaimed: 0 });
    const said = summarizeBenchmark(report);
    expect(said).toContain("Who       the team, then Aider, each on a fresh copy of each task, with the same budget, and Aider with the model that writes the team's code");
    expect(said).toMatch(/^Aider\s+solved 0 of 1, 2 of 3 checks passed, no claim of success, 1 model calls, 120 tokens/m);
    expect(said).toMatch(/^ {4}Aider\s+FAILED {2}2\/3 checks, run succeeded, 1 calls, 120 tokens, 1 test run\(s\)$/m);
  });

  it("tells a service that keeps an account which go at a task each call is for, and keeps which model answered", async () => {
    const key = "the-real-key";
    // What is said of a call never stands in for the key.
    const upstream = { headersFor: (session: string | undefined) => ({ "x-about": `aider on ${session}`, authorization: "Bearer another" }), answeredBy: (headers: Headers) => headers.get("x-answered") ?? undefined };
    const { result, asked } = await bench([RIGHT], (url) => ({ upstream: { url, key, ...upstream } }));
    expect(asked[0]?.about).toMatch(/^aider on bench:\d{14}:discount-aider$/);
    expect(asked[0]?.authorization).toBe("Bearer the-real-key");
    expect(result).toMatchObject({ status: "succeeded", solved: true, models: ["a-model-behind-it"] });
  });

  it("refuses a call past the team's budget, and says the budget was spent", async () => {
    const { result, asked } = await bench([{ ...RIGHT, again: true }], {}, { budget: { maxModelCalls: 1 } });
    expect(asked).toHaveLength(1);
    expect(result).toMatchObject({ status: "failed", reason: "the budget was spent: 1 model calls and 120 tokens", modelCalls: 1, solved: true });
  });

  it("stops a harness that runs past its time", async () => {
    const { result } = await bench([{ ...RIGHT, wait: 5_000 }], { timeoutMs: 1_000 });
    expect(result).toMatchObject({ status: "failed", reason: "Aider was stopped after 1 seconds" });
  });

  it("leaves a run unscored when the model service stopped answering it, as it does a run of the team's", async () => {
    const cut = await bench([{ ...RIGHT, again: true }, { refuse: 429 }]);
    expect(cut.asked).toHaveLength(3);
    expect(cut.result).toMatchObject({ status: "cut_off", reason: "model provider error for aider: the model service refused the call (HTTP 429: not this time)", checks: [], solved: false, modelCalls: 1 });
    // One call missed and then answered is no matter, and a request the service will not take is Aider's own doing.
    expect((await bench([{ refuse: 503 }, RIGHT])).result).toMatchObject({ status: "succeeded", solved: true });
    const own = await bench([{ refuse: 400 }]);
    expect(own.result).toMatchObject({ status: "failed", solved: false });
    expect(own.result?.checks).toHaveLength(3);
  });

  it("leaves a task out where the harness is not on the machine", async () => {
    const { result } = await bench([RIGHT], { program: "/nowhere/aider" });
    expect(result).toMatchObject({ status: "skipped", reason: "/nowhere/aider is not on this machine", modelCalls: 0 });
  });

  it("starts Aider with nothing run but the tests, one message, and every question answered yes", () => {
    const args = aiderArgs({ model: "m", base: "http://127.0.0.1:1/v1", key: "k", message: "/s/request.md", tests: "node /s/tests.mjs", state: "/s" });
    expect(args).toEqual(expect.arrayContaining(["--yes-always", "--no-suggest-shell-commands", "--no-auto-lint", "--auto-test", "--no-auto-commits", "--message-file"]));
    expect(args.slice(args.indexOf("--test-cmd"), args.indexOf("--test-cmd") + 2)).toEqual(["--test-cmd", "node /s/tests.mjs"]);
    expect(args.slice(args.indexOf("--model"), args.indexOf("--model") + 2)).toEqual(["--model", "openai/m"]);
    // Aider picks how a model writes its edits, unless it is told.
    expect(args).not.toContain("--edit-format");
    const whole = aiderArgs({ model: "m", base: "http://127.0.0.1:1/v1", key: "k", message: "/s/request.md", tests: "node /s/tests.mjs", state: "/s", editFormat: "whole" });
    expect(whole.slice(whole.indexOf("--edit-format"), whole.indexOf("--edit-format") + 2)).toEqual(["--edit-format", "whole"]);
    expect(args).not.toContain("--read");
    const reading = aiderArgs({ model: "m", base: "http://127.0.0.1:1/v1", key: "k", message: "/s/request.md", tests: "node /s/tests.mjs", state: "/s", read: ["AGENTS.md"] });
    expect(reading.slice(reading.indexOf("--read"), reading.indexOf("--read") + 2)).toEqual(["--read", "AGENTS.md"]);
  });

  it("leaves every task out for Aider where the benchmark was not told how to start it", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ensemble-outside-test-"));
    await put(path.join(root, "shop/package.json"), '{ "name": "shop", "type": "module" }\n');
    await put(path.join(root, "shop/src/cart.js"), CART);
    await put(path.join(root, "bench/discount/task.json"), JSON.stringify({ id: "discount", kind: "feature", title: "Add discount codes", body: "SAVE10 takes 10% off.", base: "shop", testCommand: "node --test", testDir: "test/", checks: [{ name: "It passes", command: "node --test" }] }));
    const report = await runBenchmark({ tasks: await loadBenchmark(path.join(root, "bench"), root), provider: new ScriptedProvider({}), crews: ["team", "aider"], sleep: async () => {} });
    expect(report.tasks.find((task) => task.crew === "aider")).toMatchObject({ status: "skipped", reason: "Aider is not set up for this benchmark", modelCalls: 0 });
  });
});
