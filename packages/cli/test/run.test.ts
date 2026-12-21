import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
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
