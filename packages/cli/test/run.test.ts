import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const MAIN = path.join(ROOT, "packages", "cli", "dist", "main.js");

/** Run the built command line with `env` laid over this machine's, as a person would. */
function ensemble(args: string[], env: Record<string, string>): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [MAIN, ...args], { cwd: ROOT, env: { ...process.env, NO_COLOR: "1", ...env } });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (out += chunk));
    child.on("close", (code) => resolve({ code, out }));
  });
}

async function put(file: string, content: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, "utf8");
}

describe("a run on a folder", () => {
  it("installs with the command it is given, as one of the run's own commands, out of reach of the model key", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ensemble-run-cli-"));
    await put(path.join(dir, "package.json"), '{ "name": "sums", "type": "module", "scripts": { "test": "node --test" } }\n');
    await put(path.join(dir, "test/sum.test.js"), 'import { test } from "node:test";\n\ntest("nothing yet", () => {});\n');
    const setup = 'echo "key=${OLLAMA_API_KEY:-none}" > installed.txt';

    // No model answers at this address, so the run stops once the project is installed and the team is asked.
    const ran = await ensemble(["run", "--dir", dir, "--title", "Add a sum", "--setup", setup, "--max-calls", "1", "--yes"], {
      OLLAMA_HOST: "http://127.0.0.1:9",
      OLLAMA_API_KEY: "the-job-s-key",
    });

    expect(ran.out).toContain(`Install    ${setup}\n`);
    expect(await readFile(path.join(dir, "installed.txt"), "utf8")).toBe("key=none\n");
  }, 60_000);

  it("has a plan read before anything is written to the folder, unless it is told not to ask", async () => {
    // No model answers, so each run stops at its first call. Who it would have asked is in its log by then.
    const began = async (team: string, ...more: string[]): Promise<string[]> => {
      const dir = await mkdtemp(path.join(tmpdir(), "ensemble-run-cli-"));
      await put(path.join(dir, "package.json"), '{ "name": "sums", "type": "module", "scripts": { "test": "node --test" } }\n');
      await ensemble(["run", "--dir", dir, "--title", "Add a sum", "--no-install", ...more], { OLLAMA_HOST: "http://127.0.0.1:9", OLLAMA_API_KEY: "a-key", ENSEMBLE_TEAM: team });
      const log = (await readFile(path.join(dir, ".ensemble", "events.jsonl"), "utf8")).trimEnd().split("\n").map((line) => JSON.parse(line) as { type: string; first?: true; agent?: string });
      return [log[0]?.first === true ? "one agent first" : "a plan first", log.find((event) => event.type === "agent.called")?.agent ?? "nobody"];
    };
    expect(await Promise.all([began(""), began("", "--yes"), began("", "--team", "sized"), began("", "--yes", "--team", "planned"), began("sized"), began("planed")])).toEqual([
      ["a plan first", "product-owner"],
      ["one agent first", "developer-1"],
      ["one agent first", "developer-1"],
      ["a plan first", "product-owner"],
      // What the machine is set to, well or badly spelled, is no word of whoever types the command.
      ["a plan first", "product-owner"],
      ["a plan first", "product-owner"],
    ]);
  }, 60_000);
});

describe("a run through Switchyard", () => {
  it("asks nothing else, names itself by the id in its log, and keeps which model answered", async () => {
    const asked: { path: string; key: string; task: string; session: string; model: string }[] = [];
    const gateway = createServer((req, res) => {
      let text = "";
      req.on("data", (chunk) => (text += chunk));
      req.on("end", () => {
        const of = (name: string): string => String(req.headers[name] ?? "");
        asked.push({ path: req.url ?? "", key: of("authorization"), task: of("x-switchyard-task"), session: of("x-switchyard-session"), model: (JSON.parse(text) as { model: string }).model });
        // One reply that is no requirements, and then the end of what the key may spend.
        if (asked.length > 1) return res.writeHead(429, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "this key has spent its daily budget", code: "budget_exceeded" } }));
        res.writeHead(200, { "content-type": "text/event-stream", "X-Switchyard-Provider": "anthropic", "X-Switchyard-Model": "claude-haiku-5-5" });
        res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "{}" } }], usage: { prompt_tokens: 900, completion_tokens: 2 } })}\n\ndata: [DONE]\n\n`);
      });
    });
    await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(gateway.address() as { port: number }).port}/v1`;
    const dir = await mkdtemp(path.join(tmpdir(), "ensemble-run-cli-"));
    const ran = await ensemble(["run", "--dir", dir, "--title", "Add a sum", "--test", "node --test", "--yes"], {
      SWITCHYARD_URL: url,
      SWITCHYARD_API_KEY: "sk-sy-1.secret",
      ENSEMBLE_MODEL: "switchyard/ensemble",
      // Nothing may go here: nothing asked for a model of Ollama's.
      OLLAMA_HOST: "http://127.0.0.1:9",
    }).finally(() => gateway.close());

    expect(ran.out).toContain(`Provider   Switchyard at ${url}\n`);
    const log = (await readFile(path.join(dir, ".ensemble", "events.jsonl"), "utf8")).trimEnd().split("\n").map((line) => JSON.parse(line) as { type: string; runId: string; model?: string; reason?: string });
    const about = { path: "/v1/chat/completions", key: "Bearer sk-sy-1.secret", task: "ensemble.product_owner.prd", session: `run:${log[0]?.runId}`, model: "ensemble" };
    expect(asked).toEqual([about, about]);
    expect(log.filter((event) => event.type === "model.responded").map((event) => event.model)).toEqual(["switchyard/anthropic/claude-haiku-5-5"]);
    // What the key may spend is a limit like any other: it is not asked again, and the run says what stopped it.
    expect(log.at(-1)).toMatchObject({ type: "run.finished", status: "failed", reason: expect.stringContaining("Switchyard says this key has spent its daily budget") });
    expect(ran.code).toBe(1);
  }, 60_000);

  it("is not begun without the two settings Switchyard takes", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ensemble-run-cli-"));
    const ran = await ensemble(["run", "--dir", dir, "--title", "Add a sum", "--yes"], { ENSEMBLE_MODEL: "switchyard/ensemble", SWITCHYARD_URL: "", SWITCHYARD_API_KEY: "" });
    expect(ran.out).toContain("The model switchyard/ensemble is one of Switchyard's, and Switchyard is not set up here.");
    expect(ran.code).toBe(2);
    await expect(readFile(path.join(dir, ".ensemble", "events.jsonl"), "utf8")).rejects.toThrow();
  }, 60_000);
});

describe("the benchmark", () => {
  it("scores nothing, says why and leaves with 1 when no model service answers it", async () => {
    const out = await mkdtemp(path.join(tmpdir(), "ensemble-bench-cli-"));
    const ran = await ensemble(["bench", "--only", "rename", "--out", out], { OLLAMA_HOST: "http://127.0.0.1:9" });

    expect(ran.code).toBe(1);
    expect(ran.out).toContain("[rename] NOT SCORED: cut_off (model provider error for product-owner: Ollama request failed after 3 attempts");
    expect(await readFile(path.join(out, "summary.txt"), "utf8")).toContain("Cut off   1 of 1 runs, which are not scored: the model service stopped answering before they were done.");
    expect(JSON.parse(await readFile(path.join(out, "benchmark.json"), "utf8"))).toMatchObject({ summary: { scored: 0, solved: 0 }, tasks: [{ id: "rename", status: "cut_off", checks: [] }] });
  }, 60_000);
});
