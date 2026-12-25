import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const SCRIPT = path.join(ROOT, "scripts", "switchyard.mjs");

/**
 * What stands in for the interpreter Switchyard runs with. Asked to read the routing config, it says the one it is
 * given; asked to run the gateway, it answers the few calls the script makes, keeps what it was started with, and
 * tells of three sessions on two days. The real gateway is in scripts/proof/rehearse-runs.mjs.
 */
const PYTHON = `
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
const [mode] = process.argv.slice(2);
const routing = ${JSON.stringify({
  providers: { anthropic: { api_key_env: "ANTHROPIC_API_KEY" }, "ollama-cloud": { api_key_env: "OLLAMA_API_KEY" }, "home-gpu": { base_url_env: "HOME_GPU_URL", api_key_env: "HOME_GPU_API_KEY" } },
  routes: { ensemble: { targets: [{ provider: "anthropic", model: "claude-haiku-5-5" }, { provider: "ollama-cloud", model: "deepseek-v4.1-flash" }] } },
})};
if (mode === "-c") { console.log(JSON.stringify(routing)); process.exit(0); }
const dir = process.cwd();
writeFileSync(dir + "/started.json", JSON.stringify({ env: process.env, args: process.argv.slice(2), pid: process.pid }));
const { PLAN = "ok" } = JSON.parse(process.env.FAKE_PLAN || "{}");
const row = (requests, input_tokens, output_tokens, cost_usd, more = {}) => ({ requests, errors: 0, cache_hits: 0, fell_back: 0, input_tokens, output_tokens, cost_usd, ...more });
const HAIKU = { provider: "anthropic", model: "claude-haiku-5-5" };
const FLASH = { provider: "ollama-cloud", model: "deepseek-v4.1-flash" };
const SESSIONS = {
  start: { totals: row(1, 9, 1, 0.000002), by_task: [{ task: "ensemble.start.try", ...row(1, 9, 1, 0.000002) }], by_model: [{ ...HAIKU, ...row(1, 9, 1, 0.000002) }] },
  "bench:20261225235900:cents": {
    totals: row(5, 40000, 3000, 0.0061, { errors: 1, fell_back: 1 }),
    by_task: [{ task: "ensemble.tech_lead.task_plan", ...row(1, 9000, 500, 0.0011) }, { task: "ensemble.developer.change_set", ...row(4, 31000, 2500, 0.005, { errors: 1, fell_back: 1 }) }],
    by_model: [{ ...HAIKU, ...row(3, 30000, 2000, 0.004) }, { ...FLASH, ...row(1, 10000, 1000, 0.0021, { fell_back: 1 }) }, { ...HAIKU, model: "never-answered", ...row(1, 0, 0, 0, { errors: 1 }) }],
  },
  "bench:20261225235900:cents-aider": { totals: row(2, 5000, 400, 0.0007), by_task: [{ task: "aider.developer.change_set", ...row(2, 5000, 400, 0.0007) }], by_model: [{ ...HAIKU, ...row(2, 5000, 400, 0.0007) }] },
};
createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    const say = (status, value, headers = {}) => res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(value));
    const url = new URL(req.url, "http://gateway");
    const admin = req.headers.authorization === "Bearer " + process.env.SWITCHYARD_ADMIN_TOKEN;
    if (url.pathname === "/readyz") return say(200, {});
    if (url.pathname.startsWith("/admin") && !admin) return say(401, { error: { message: "admin token required" } });
    if (url.pathname === "/admin/keys") { writeFileSync(dir + "/key.json", body); return say(201, { api_key: "sk-sy-0a1b2c3d4e5f.made-for-this-run" }); }
    if (url.pathname === "/admin/flush") return say(200, {});
    if (url.pathname === "/admin/ledger/sessions") {
      if (PLAN === "unreadable") return say(503, { error: { message: "the store is unavailable" } });
      const today = new Date().toISOString().slice(0, 10);
      return say(200, { data: (url.searchParams.get("day") === today ? ["bench:20261225235900:cents", "bench:20261225235900:cents-aider"] : ["start", "bench:20261225235900:cents"]).map((session) => ({ session })) });
    }
    const session = /^\\/admin\\/ledger\\/sessions\\/(.+)$/.exec(url.pathname)?.[1];
    if (session !== undefined) return say(200, { session: decodeURIComponent(session), ...SESSIONS[decodeURIComponent(session)] });
    if (url.pathname === "/v1/chat/completions") {
      writeFileSync(dir + "/tried.json", JSON.stringify({ key: req.headers.authorization, session: req.headers["x-switchyard-session"], task: req.headers["x-switchyard-task"], ...JSON.parse(body) }));
      if (PLAN === "nobody") return say(502, { error: { message: "every target failed (anthropic: upstream_misconfigured; ollama-cloud: upstream_rate_limited)" } });
      const by = PLAN === "backup" ? ["ollama-cloud", "deepseek-v4.1-flash", "1"] : ["anthropic", "claude-haiku-5-5", "0"];
      return say(200, { choices: [{ message: { content: "Ready." } }] }, { "X-Switchyard-Provider": by[0], "X-Switchyard-Model": by[1], "X-Switchyard-Fallbacks": by[2] });
    }
    say(404, { error: { message: "nothing here" } });
  });
}).listen(Number(process.env.SWITCHYARD_PORT), process.env.SWITCHYARD_HOST);
`;

const running = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function job() {
  const dir = await mkdtemp(path.join(tmpdir(), "ensemble-switchyard-script-"));
  const source = path.join(dir, "source");
  await mkdir(source);
  await writeFile(path.join(dir, "python.mjs"), PYTHON);
  const python = path.join(dir, "python");
  // The plan is a file's content and not in the job's environment, which the gateway is not given.
  await writeFile(python, `#!/bin/sh\nFAKE_PLAN="$(cat "${dir}/plan" 2>/dev/null)" exec "${process.execPath}" "${dir}/python.mjs" "$@"\n`);
  await chmod(python, 0o755);
  const read = (name: string): Promise<string> => readFile(path.join(dir, name), "utf8").catch(() => "");
  const json = async (name: string): Promise<Record<string, any>> => JSON.parse((await read(name)) || "{}");
  const run = (args: string[], env: Record<string, string>): Promise<{ code: number | null; out: string }> =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [SCRIPT, ...args], {
        cwd: ROOT,
        env: { PATH: process.env["PATH"] ?? "", HOME: dir, GITHUB_ACTIONS: "true", GITHUB_OUTPUT: path.join(dir, "output"), GITHUB_STEP_SUMMARY: path.join(dir, "summary.md"), ...env },
      });
      let out = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (out += chunk));
      child.on("close", (code) => resolve({ code, out }));
    });
  return {
    dir,
    read,
    json,
    plan: (name: string) => writeFile(path.join(dir, "plan"), JSON.stringify({ PLAN: name })),
    start: (env: Record<string, string>, ...args: string[]) => run(["start", "--source", source, "--python", python, "--config", "", "--dir", path.join(dir, "switchyard"), "--version", "3eb3d0b", "--model", "switchyard/ensemble", ...args], env),
    account: () => run(["account", "--dir", path.join(dir, "switchyard"), "--out", path.join(dir, "results", "switchyard.json")], {}),
  };
}

const KEYS = { ANTHROPIC_API_KEY: "sk-ant-the-owners", OLLAMA_API_KEY: "the-owners-ollama-key" };

describe("a Switchyard of a job's own", () => {
  it("is given the keys its routes name and nothing else, and leaves the run an address and a key with a limit", async () => {
    const one = await job();
    const started = await one.start({ ...KEYS, GITHUB_TOKEN: "a-token-of-the-job", HOME_GPU_URL: "" }, "--dollars", "2.5");
    expect([started.code, started.out]).toEqual([0, expect.stringContaining("Switchyard is up at http://127.0.0.1:")]);
    const state = await one.json("switchyard/switchyard.json");
    const { env, args } = await one.json("source/started.json");
    expect(args).toEqual(["-m", "switchyard_gateway"]);
    expect(env).toMatchObject({ ...KEYS, SWITCHYARD_HOST: "127.0.0.1", SWITCHYARD_CONFIG_PATH: path.join(one.dir, "source", "config", "ensemble.yaml"), SWITCHYARD_RESPONSE_CACHE_ENTRIES: "0", PYTHONPATH: path.join(one.dir, "source", "gateway", "src") });
    expect(Object.keys(env).filter((name) => /TOKEN|HOME_GPU|GITHUB|DATABASE/.test(name))).toEqual(["SWITCHYARD_ADMIN_TOKEN"]);

    expect(await one.json("source/key.json")).toEqual({ name: "ensemble-run", team: "ensemble", daily_budget_usd: 2.5 });
    expect(await one.json("source/tried.json")).toMatchObject({ key: `Bearer ${state["key"]}`, session: "start", task: "ensemble.start.try", model: "ensemble" });
    expect(await one.read("output")).toBe(`url=${state["url"]}\nkey=sk-sy-0a1b2c3d4e5f.made-for-this-run\n`);
    expect(started.out).toContain("switchyard/ensemble is answered by anthropic/claude-haiku-5-5, and the run may spend $2.50.");
    // GitHub is told to hide both before anything else could say them, and the owner's keys are kept nowhere.
    for (const secret of [state["key"], state["admin"]]) expect(started.out.split(secret).length - 1).toBe(1);
    expect(started.out).toContain(`::add-mask::${state["admin"]}\n`);
    for (const key of Object.values(KEYS)) expect(started.out + (await one.read("switchyard/switchyard.json")) + (await one.read("output"))).not.toContain(key);
    await one.account();
  });

  it("says which key is missing and who answers instead, and is not started where no model has one", async () => {
    const one = await job();
    await one.plan("backup");
    const started = await one.start({ OLLAMA_API_KEY: KEYS.OLLAMA_API_KEY });
    expect(started.code).toBe(0);
    expect(started.out).toContain(
      "::warning::anthropic/claude-haiku-5-5, the first choice of switchyard/ensemble, did not answer: ANTHROPIC_API_KEY is not in this repository's secrets. ollama-cloud/deepseek-v4.1-flash answers in its place, and the account of the run will say so.",
    );
    await one.account();

    // A key that is there and does not work is told apart from none.
    const wrong = await job();
    await wrong.plan("backup");
    expect((await wrong.start(KEYS)).out).toContain("did not answer: ANTHROPIC_API_KEY may be wrong, or its service down.");
    await wrong.account();

    const none = await job();
    const refused = await none.start({ HOME_GPU_API_KEY: "for-another-route" });
    expect([refused.code, refused.out]).toEqual([1, "::error::None of the models behind switchyard/ensemble has a key: ANTHROPIC_API_KEY and OLLAMA_API_KEY are not in this repository's secrets.\n"]);
    expect(await none.read("source/started.json")).toBe("");
  });

  it("ends the job before a run where nobody answers, and leaves nothing running", async () => {
    const one = await job();
    await one.plan("nobody");
    const started = await one.start(KEYS);
    expect(started.code).toBe(1);
    expect(started.out).toContain("::error::No model answered for switchyard/ensemble (HTTP 502: every target failed (anthropic: upstream_misconfigured; ollama-cloud: upstream_rate_limited)).\n");
    expect(running((await one.json("source/started.json"))["pid"])).toBe(false);
    expect(await one.read("output")).toBe("");
    const { code, out } = await one.account();
    expect([code, out]).toEqual([0, "Switchyard was not started here, so there is no account to read.\n"]);
  });

  it("turns down a model that would go past Switchyard, and a limit that is none", async () => {
    const one = await job();
    for (const model of ["gemma4:31b", "ensemble", "switchyard/", ""]) expect((await one.start(KEYS, "--model", model)).out).toMatch(/^::error::Every model of a run here is asked through Switchyard/);
    for (const dollars of ["0", "-1", "two", ""]) expect((await one.start(KEYS, `--dollars=${dollars}`)).out).toMatch(/^::error::The most a run may spend is an amount in dollars/);
    expect(await one.read("source/started.json")).toBe("");
  });

  it("gives an account of every session, also of a run that went on past midnight, and is then stopped", async () => {
    const one = await job();
    await one.start(KEYS, "--dollars", "2");
    const file = path.join(one.dir, "switchyard", "switchyard.json");
    const state = await one.json("switchyard/switchyard.json");
    await writeFile(file, JSON.stringify({ ...state, startedAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString() }));

    const { code, out } = await one.account();
    expect([code, out]).toEqual([0, expect.not.stringContaining("::warning::")]);
    const made = await one.json("results/switchyard.json");
    // The session both days list is counted once.
    expect(made["total"]).toEqual({ calls: 7, failed: 1, fellBack: 1, inputTokens: 45009, outputTokens: 3401, costUsd: 0.006802 });
    expect(made).toMatchObject({ model: "switchyard/ensemble", switchyard: "3eb3d0b", config: "ensemble.yaml", limitUsd: 2 });
    expect(made["models"].map((row: any) => [row.model, row.calls])).toEqual([["anthropic/claude-haiku-5-5", 6], ["ollama-cloud/deepseek-v4.1-flash", 1]]);
    expect(made["roles"].map((row: any) => [row.role, row.calls, row.costUsd])).toEqual([["developer", 3, 0.005], ["tech lead", 1, 0.0011], ["Aider", 2, 0.0007], ["the first question", 1, 0.000002]]);
    expect(made["sessions"].map((row: any) => [row.session, row.models])).toEqual([
      ["bench:20261225235900:cents", ["anthropic/claude-haiku-5-5", "ollama-cloud/deepseek-v4.1-flash"]],
      ["bench:20261225235900:cents-aider", ["anthropic/claude-haiku-5-5"]],
      ["start", ["anthropic/claude-haiku-5-5"]],
    ]);
    const summary = await one.read("summary.md");
    expect(summary).toContain("**$0.0068** of the $2.00 it might spend, at the prices in Switchyard's config, in 7 calls and 1 more that got no answer.");
    expect(summary).toContain("switchyard/ensemble was answered by anthropic/claude-haiku-5-5 (6 calls) and ollama-cloud/deepseek-v4.1-flash (1 call).");
    expect(summary).toContain("| tech lead | 1 | 9,000 | 500 | $0.0011 |");
    expect(summary).toContain("| cents-aider | 2 | 5,000 | 400 | $0.0007 |");
    expect(JSON.stringify(made) + summary).not.toMatch(/sk-|the-owners|admin/);
    expect(running(state["pid"])).toBe(false);
  });

  it("does not cost a run its results when the account cannot be read", async () => {
    const one = await job();
    await one.plan("unreadable");
    await one.start(KEYS);
    const { pid } = await one.json("switchyard/switchyard.json");
    const { code, out } = await one.account();
    expect([code, out]).toEqual([0, expect.stringMatching(/^::warning::Switchyard's account could not be read: Switchyard answered \/ledger\/sessions\?day=\S+ with HTTP 503: the store is unavailable\n$/)]);
    expect(running(pid)).toBe(false);
  });
});
