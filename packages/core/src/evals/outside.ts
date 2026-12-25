/**
 * Another harness given the benchmark's tasks: Aider, the open-source pair programmer, with the same model, the
 * same budget and the same hidden checks as the team. That is the comparison that says how the team does
 * against something people already use, and not only against one agent built from its own parts.
 *
 * Aider runs as a program of its own, outside the sandbox: it only edits the files of the task's copy and talks
 * to the model. Anything that runs the project's code goes through the sandbox. Its test command is a small
 * script that asks this process to run the project's tests in the task's copy, inside the sandbox, as a team's
 * test run is. It reaches the model through a proxy here, which holds the key, counts every call and its tokens
 * into the run's log, and refuses a call once the budget is spent, so it is held to what the team is held to and
 * never sees the key. Shell commands it would suggest, and the linters it would run, are turned off.
 */
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { resolveConfig, type RunResult, type TeamConfigInput } from "../engine.js";
import { MemoryEventStore, Recorder, type EventStore, type RunEvent, type RunStatus } from "../events.js";
import { TOOL_FOLDERS } from "../project.js";
import { projectRun } from "../projection.js";
import { said } from "../providers/wire.js";
import type { Workspace } from "../workspace.js";

export interface OutsideHarness {
  /** Which harness. Aider is the only one so far. */
  name: "aider";
  /** The program that runs it. */
  program: string;
  /**
   * The model service's OpenAI-style API, and its key. The harness is shown neither. A service that keeps an
   * account of its calls is told in each call's headers which session it belongs to, and may say in a reply's
   * which model answered.
   */
  upstream: { url: string; key?: string; headersFor?: (session: string | undefined) => Record<string, string>; answeredBy?: (headers: Headers) => string | undefined };
  /** The model it works with, as the service names it. */
  model: string;
  /** The longest it may work on one task. */
  timeoutMs: number;
  /** How the model is asked to write its edits, where it is not Aider's own choice for the model: "whole", "diff". */
  editFormat?: string;
}

export interface OutsideOptions {
  request: { title: string; body: string };
  workspace: Workspace;
  harness: OutsideHarness;
  /** The budget and the project's test command, as a team's run is given them. */
  config?: TeamConfigInput;
  /**
   * The project's own instructions for agents, by their path in the copy, which the team is shown. Aider is given
   * the file to read, which is how it is told a project's conventions.
   */
  rules?: string;
  store?: EventStore;
  onEvent?: (event: RunEvent) => void;
  /** What the harness wrote down about its work, such as Aider's chat, for whoever keeps the run's files. */
  keep?: (name: string, text: string) => void | Promise<void>;
  now?: () => Date;
  runId?: string;
  /** What this go at a task is called where the model service keeps an account of its calls. */
  session?: string;
}

/** Why another harness did not run: it is not on this machine. Its task is then left out, not scored. */
export class HarnessMissing extends Error {}

/** The name the harness goes by in its log. */
export const OUTSIDE_AGENT = "aider";

/**
 * The folders a project's tools install into, kept out of the repository Aider is shown. Aider finds its way
 * round a project by what git lists, and thousands of installed files would bury the project's own. The project's
 * own `.gitignore` is read as well. A folder that may be source somewhere, such as one named `build`, is left to it,
 * and the rest are matched at the top of the project only, where the tools put them.
 */
const NOT_THE_PROJECT = ["node_modules/", "__pycache__/", ".pytest_cache/", "*.egg-info/", "/.venv/", "/venv/", "/target/", "/.gradle/", ...TOOL_FOLDERS.map((folder) => `/${folder}/`)];
/** How much of what a command or a harness printed is kept. */
const OUTPUT_CHARS = 6_000;

/** The command line Aider is started with: one message, every question answered yes, nothing run but the tests. */
export function aiderArgs(o: { model: string; base: string; key: string; message: string; tests: string; state: string; editFormat?: string; read?: readonly string[] }): string[] {
  return [
    "--model",
    `openai/${o.model}`,
    ...(o.editFormat === undefined ? [] : ["--edit-format", o.editFormat]),
    // Files it is shown and may not change: the project's own instructions for agents.
    ...(o.read ?? []).flatMap((file) => ["--read", file]),
    "--openai-api-base",
    o.base,
    "--openai-api-key",
    o.key,
    "--message-file",
    o.message,
    "--yes-always",
    // The repository is a scratch one made for the task, so nothing is committed to it.
    "--no-auto-commits",
    "--no-dirty-commits",
    "--no-gitignore",
    // Nothing runs outside the sandbox: no shell command the model suggests, and no linter.
    "--no-suggest-shell-commands",
    "--no-auto-lint",
    "--auto-test",
    "--test-cmd",
    o.tests,
    "--no-stream",
    "--no-pretty",
    "--no-fancy-input",
    "--no-detect-urls",
    "--no-check-update",
    "--no-show-release-notes",
    "--no-show-model-warnings",
    "--no-check-model-accepts-settings",
    "--analytics-disable",
    "--timeout",
    "600",
    "--chat-history-file",
    path.join(o.state, "chat.md"),
    "--input-history-file",
    path.join(o.state, "input.history"),
    "--llm-history-file",
    path.join(o.state, "llm.history"),
    "--env-file",
    path.join(o.state, "none.env"),
  ];
}

/** The script Aider runs as its test command: it asks this process to run the project's tests, in the sandbox. */
const testsScript = (url: string, key: string): string => `// Written by Ensemble for one benchmark task. It asks the benchmark to run the project's tests in the sandbox.
const res = await fetch(${JSON.stringify(url)}, { method: "POST", headers: { authorization: ${JSON.stringify(`Bearer ${key}`)} } });
const ran = await res.json();
process.stdout.write(ran.output ?? "");
process.exit(typeof ran.exitCode === "number" ? ran.exitCode : 1);
`;

const body = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });

const send = (res: ServerResponse, status: number, payload: unknown): void => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
};

function git(args: readonly string[], cwd: string): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn("git", ["-c", "user.name=Ensemble", "-c", "user.email=ensemble@localhost", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.on("error", () => resolve({ code: null, out }));
    child.on("close", (code) => resolve({ code, out }));
  });
}

/** Run one task with another harness, as runTeam and runSolo run one, and give back what happened in the same log. */
export async function runOutside(options: OutsideOptions): Promise<RunResult> {
  const config = resolveConfig(options.config);
  const store = options.store ?? new MemoryEventStore();
  const recorder = new Recorder(options.runId ?? randomUUID(), store, options.now ?? (() => new Date()), options.onEvent);
  const { workspace, harness } = options;
  recorder.emit({
    type: "run.started",
    request: options.request,
    developers: 1,
    limits: { maxModelCalls: config.budget.maxModelCalls, maxTokens: config.budget.maxTokens },
    models: { strong: harness.model, fast: harness.model, roles: {} },
    harness: harness.name,
  });

  const state = await mkdtemp(path.join(tmpdir(), "ensemble-aider-"));
  const key = randomBytes(24).toString("hex");
  let calls = 0;
  let tokens = 0;
  let refused = false;
  /** What became of the last call to the model, where the model service did not answer it. */
  let unanswered: string | undefined;

  // What the harness can reach: the model, through the count, and the project's tests, through the sandbox.
  const server = createServer((req, res) => {
    void (async () => {
      if (req.headers.authorization !== `Bearer ${key}`) return send(res, 401, { error: { message: "not this run's key", type: "invalid_request_error" } });
      if (req.method === "POST" && req.url === "/tests") {
        const ran = await workspace.run(config.testCommand, config.testTimeoutMs);
        recorder.emit({ type: "command.ran", command: config.testCommand, ...ran, outputTail: ran.outputTail.slice(-OUTPUT_CHARS) });
        return send(res, 200, { exitCode: ran.timedOut ? 1 : ran.exitCode, output: ran.outputTail.slice(-OUTPUT_CHARS) });
      }
      if (!(req.url ?? "").startsWith("/v1/")) return send(res, 404, { error: { message: "nothing here", type: "invalid_request_error" } });
      const text = req.method === "POST" ? await body(req) : undefined;
      const asking = req.method === "POST" && req.url === "/v1/chat/completions";
      if (asking && (calls >= config.budget.maxModelCalls || tokens >= config.budget.maxTokens)) {
        refused = true;
        return send(res, 400, { error: { message: `This task's budget is spent: ${calls} model calls and ${tokens} tokens of ${config.budget.maxModelCalls} calls and ${config.budget.maxTokens} tokens.`, type: "invalid_request_error", code: "budget_spent" } });
      }
      if (asking) {
        calls += 1;
        recorder.emit({ type: "agent.called", role: "developer", agent: OUTSIDE_AGENT, kind: "change_set", attempt: calls });
      }
      const target = `${harness.upstream.url.replace(/\/+$/, "")}${(req.url ?? "").slice("/v1".length)}`;
      const answer = await fetch(target, {
        method: req.method ?? "GET",
        headers: { ...harness.upstream.headersFor?.(options.session), "content-type": "application/json", ...(harness.upstream.key === undefined ? {} : { authorization: `Bearer ${harness.upstream.key}` }) },
        ...(text === undefined ? {} : { body: text }),
      }).catch((error: unknown) => error as Error);
      if (answer instanceof Error) {
        const message = `the model service could not be reached: ${answer.message}`;
        if (asking) unanswered = message;
        return send(res, 502, { error: { message, type: "api_error" } });
      }
      // Until it has been read to its end it is no answer.
      if (asking) unanswered = "the model service broke its reply off";
      const reply = await answer.text();
      if (asking) unanswered = answer.ok ? undefined : `the model service refused the call (HTTP ${answer.status}: ${said(reply)})`;
      if (asking && answer.ok) {
        const usage = (() => {
          try {
            return (JSON.parse(reply) as { usage?: { prompt_tokens?: number; completion_tokens?: number } }).usage;
          } catch {
            return undefined;
          }
        })();
        const inputTokens = usage?.prompt_tokens ?? Math.ceil((text ?? "").length / 4);
        const outputTokens = usage?.completion_tokens ?? Math.ceil(reply.length / 4);
        tokens += inputTokens + outputTokens;
        recorder.emit({ type: "model.responded", role: "developer", agent: OUTSIDE_AGENT, kind: "change_set", model: harness.upstream.answeredBy?.(answer.headers) ?? harness.model, inputTokens, outputTokens, costUsd: 0 });
      }
      res.writeHead(answer.status, { "content-type": answer.headers.get("content-type") ?? "application/json" });
      res.end(reply);
    })().catch((error: unknown) => send(res, 500, { error: { message: error instanceof Error ? error.message : String(error), type: "api_error" } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;

  let status: RunStatus = "succeeded";
  let reason: string | undefined;
  try {
    // A scratch repository of the copy as it starts, so that Aider can find its way round the project.
    if ((await git(["init", "-q"], workspace.root)).code !== 0) throw new Error("git could not make a scratch repository of the copy");
    await writeFile(path.join(workspace.root, ".git", "info", "exclude"), `${NOT_THE_PROJECT.join("\n")}\n`, "utf8");
    await git(["add", "-A"], workspace.root);
    await git(["commit", "-q", "-m", "The task as it starts", "--allow-empty"], workspace.root);

    const message = path.join(state, "request.md");
    await writeFile(message, `${options.request.title}\n\n${options.request.body}\n`, "utf8");
    const tests = path.join(state, "tests.mjs");
    await writeFile(tests, testsScript(`http://127.0.0.1:${port}/tests`, key), "utf8");
    const home = path.join(state, "home");
    await mkdir(home, { recursive: true });
    await writeFile(path.join(state, "none.env"), "", "utf8");
    const args = aiderArgs({ model: harness.model, base: `http://127.0.0.1:${port}/v1`, key, message, tests: `"${process.execPath}" "${tests}"`, state, ...(harness.editFormat === undefined ? {} : { editFormat: harness.editFormat }), ...(options.rules === undefined ? {} : { read: [options.rules] }) });

    const ended = await new Promise<{ code: number | null; timedOut: boolean; output: string }>((resolve, reject) => {
      // Nothing of this process's environment goes with it but where programs are: no key, no token.
      const child = spawn(harness.program, args, {
        cwd: workspace.root,
        env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: home, LANG: "C.UTF-8", TERM: "dumb", NO_COLOR: "1", PYTHONUNBUFFERED: "1", OPENAI_API_KEY: key },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      const take = (chunk: Buffer): void => {
        output = (output + chunk.toString("utf8")).slice(-OUTPUT_CHARS * 2);
      };
      child.stdout.on("data", take);
      child.stderr.on("data", take);
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
        setTimeout(() => child.kill("SIGKILL"), 5_000).unref();
      }, harness.timeoutMs);
      child.on("error", (error: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        reject(error.code === "ENOENT" ? new HarnessMissing(`${harness.program} is not on this machine`) : error);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ code, timedOut, output });
      });
    });

    // What it changed, by its scratch repository, before that and its own files are taken away again.
    const changed = await git(["status", "--porcelain", "--untracked-files=all", "-z"], workspace.root);
    const paths = changed.out
      .split("\0")
      .filter((entry) => entry.length > 3)
      .map((entry) => entry.slice(3))
      .filter((file) => !file.startsWith(".aider"));
    if (paths.length > 0) recorder.emit({ type: "files.written", agent: OUTSIDE_AGENT, paths });
    const chat = await readFile(path.join(state, "chat.md"), "utf8").catch(() => "");
    if (chat !== "") await options.keep?.("aider.chat.md", chat);

    if (ended.timedOut) {
      status = "failed";
      reason = `Aider was stopped after ${harness.timeoutMs >= 60_000 ? `${Math.round(harness.timeoutMs / 60_000)} minutes` : `${Math.round(harness.timeoutMs / 1000)} seconds`}`;
    } else if (refused) {
      status = "failed";
      reason = `the budget was spent: ${calls} model calls and ${tokens} tokens`;
    } else if (unanswered !== undefined) {
      // Aider gives up after asking a few times, and leaves with what it had. A run of the team's that ends on a
      // failed call says so in the same words, and the benchmark goes by them.
      status = "failed";
      reason = `model provider error for ${OUTSIDE_AGENT}: ${unanswered}`;
    } else if (ended.code !== 0) {
      status = "failed";
      reason = `Aider stopped with exit code ${ended.code ?? "none"}: ${ended.output.trim().split("\n").slice(-6).join(" ").slice(-600)}`;
    }
  } catch (error) {
    if (error instanceof HarnessMissing) throw error;
    status = "failed";
    reason = error instanceof Error ? error.message : String(error);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(path.join(workspace.root, ".git"), { recursive: true, force: true });
    for (const name of [".aider.tags.cache.v4", ".aider.tags.cache.v3", ".aider.chat.history.md", ".aider.input.history"]) {
      await rm(path.join(workspace.root, name), { recursive: true, force: true });
    }
    await rm(state, { recursive: true, force: true });
  }

  recorder.emit({ type: "run.finished", status, ...(reason === undefined ? {} : { reason }) });
  const events = store.read();
  const view = projectRun(events);
  return { runId: recorder.runId, status, ...(reason === undefined ? {} : { reason }), costUsd: 0, modelCalls: view.modelCalls, tokens: view.tokens, events };
}
