import { chmod, mkdir, mkdtemp, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { checkUp, doctor, look, report, type Facts } from "../src/setup.js";

/** A folder that looks like the app's own once it is built. The tests do not count on this checkout being built. */
let ROOT = "";
beforeAll(async () => {
  ROOT = await mkdtemp(path.join(tmpdir(), "ensemble-built-"));
  for (const file of ["packages/server/dist/index.js", "packages/web/dist/index.html"]) {
    await mkdir(path.dirname(path.join(ROOT, file)), { recursive: true });
    await writeFile(path.join(ROOT, file), "");
  }
});
const SERVER = "http://localhost:4317";
const KEY = "a-key-that-ollama-accepts-0123456789";
const CLAUDE_KEY = "sk-ant-a-key-that-anthropic-accepts-4242";
const ISOLATED = "Commands run isolated: no network, nothing outside the run's copy can be changed, and secrets are out of sight.";

/** A machine with everything the app needs, the app running, and a model service that answers. */
const fine = (): Facts => ({
  node: "22.23.4",
  git: "2.43.0",
  platform: "linux",
  sandbox: { kind: "bubblewrap" },
  built: { app: true, web: true },
  version: "95b1d30",
  data: { dir: "/home/rami/.ensemble", exists: true, writable: true, settingsMode: 0o600, freeBytes: 40 * 1024 ** 3 },
  model: { canRun: true, services: [{ name: "Ollama", models: 12 }] },
  app: { url: SERVER, version: "95b1d30" },
  server: SERVER,
  discord: { on: false, answers: false },
  github: { on: false, repos: 0 },
});
const says = (facts: Facts): string[] => checkUp(facts).map((one) => `${one.state}: ${one.says}`);

describe("the check-up", () => {
  it("says one plain line for each thing it looked at, and that everything is here when it is", () => {
    expect(says(fine())).toEqual([
      "ok: Node 22.23.4",
      "ok: git 2.43.0",
      `ok: ${ISOLATED}`,
      "ok: The app is built, at version 95b1d30.",
      "ok: The app keeps what it knows in /home/rami/.ensemble.",
      "ok: Ollama answered, with 12 models to choose from.",
      "ok: The app is running at http://localhost:4317, at version 95b1d30.",
    ]);
    expect(report(checkUp(fine()))).toMatch(/\n\nEverything the app needs is here\.\n$/);
    expect(report(checkUp(fine())).split("\n")[0]).toBe("ok    Node 22.23.4");
    // Each line carries what it is about, for a program that reads the check-up.
    expect(checkUp(fine()).map((one) => one.about)).toEqual(["node", "git", "sandbox", "built", "data", "model", "app"]);
  });

  it("marks what has to be fixed, and says what to do about each", () => {
    expect(says({ ...fine(), node: "20.11.1" })[0]).toBe("fix: Node 22 or newer is needed, and this is 20.11.1. Get it from nodejs.org, or with your system's package manager.");
    expect(says({ ...fine(), built: { app: false, web: false } })[3]).toBe("fix: The app has not been built here. Run ./install.sh in the app's folder, or npm ci, npm run build and npm run build:web.");
    expect(says({ ...fine(), built: { app: true, web: false } })[3]).toContain("its pages are missing");
    expect(says({ ...fine(), data: { ...fine().data, writable: false } })[4]).toBe("fix: The app keeps what it knows in /home/rami/.ensemble, and this account cannot write there. Choose another place with --data, or change who may write to it.");
    // The file the keys are in has to be this account's alone.
    expect(says({ ...fine(), data: { ...fine().data, settingsMode: 0o644 } })).toContain(
      "fix: The settings file, where keys are kept, can be read by other accounts on this machine. Run: chmod 600 /home/rami/.ensemble/settings.json",
    );
    // Each service is answered for by itself: one that is fine does not hide one that is not.
    expect(says({ ...fine(), model: { canRun: true, services: [{ name: "Ollama", models: 1 }, { name: "Anthropic", models: 0 }] } }).slice(5, 7)).toEqual([
      "ok: Ollama answered, with one model to choose from.",
      "fix: Anthropic did not answer with any models. Check its key and its address in the app's Settings, and that this machine can reach it.",
    ]);
    // The sandbox says for itself why it cannot be had, and what would mend it.
    expect(says({ ...fine(), sandbox: { kind: "none", reason: "bubblewrap is not installed (on Ubuntu or Debian: apt install bubblewrap)", refuses: true } })[2]).toBe(
      "fix: Nothing can run: commands must be isolated here, and bubblewrap is not installed (on Ubuntu or Debian: apt install bubblewrap).",
    );
    // A limit the app would refuse to start over is said in the app's own words, and not also as a missing service.
    const wrong = says({ ...fine(), model: { canRun: false, services: [] }, wrong: "ENSEMBLE_DAILY_TOKENS must be a whole number of tokens; 0 means no limit" });
    expect(wrong).toContain("fix: The app would not start as things are: ENSEMBLE_DAILY_TOKENS must be a whole number of tokens; 0 means no limit.");
    expect(wrong.some((line) => line.includes("No model service"))).toBe(false);

    const broken = report(checkUp({ ...fine(), node: "18.0.0", built: { app: false, web: false } }));
    expect(broken).toContain("FIX   Node 22 or newer is needed");
    expect(broken).toMatch(/\n\n2 things have to be fixed before the app will work as it should\. They are marked FIX above\.\n$/);
    expect(report(checkUp({ ...fine(), node: "18.0.0" }))).toMatch(/One thing has to be fixed before the app will work as it should\. It is marked FIX above\.\n$/);
  });

  it("marks what works but is worth knowing, and does not call that a fault", () => {
    const facts: Facts = {
      ...fine(),
      git: undefined,
      platform: "darwin",
      sandbox: { kind: "none", reason: "isolation is turned off (ENSEMBLE_SANDBOX=off)", refuses: false },
      data: { dir: "/tmp/new", exists: false, writable: true, freeBytes: 300 * 1024 ** 2 },
      model: { canRun: false, services: [] },
      discord: { on: true, answers: false },
      github: { on: true, repos: 1 },
    };
    delete facts.app;
    delete facts.version;
    expect(says(facts)).toEqual([
      "ok: Node 22.23.4",
      "note: git is not installed. A run on a repository from GitHub cannot start without it, and no run's commits are recorded. Install git.",
      "note: Commands are not isolated: isolation is turned off (ENSEMBLE_SANDBOX=off).",
      "ok: The app is built.",
      "ok: The app will keep what it knows in /tmp/new, which is made when something is first kept.",
      "note: There is 300 MB free where the app keeps its runs. A run works on copies of its project, so a large project may not fit.",
      "note: No model service is set up, so only the demo runs. Run ensemble setup, or add a key in the app's Settings.",
      "note: The bot on Discord is on and answers nobody yet. Settings shows the code to send it.",
      "ok: Pull requests on GitHub are on, for one fork.",
      "note: The app did not answer at http://localhost:4317. Start it with: ensemble ui. If it runs somewhere else, say where with --server.",
    ]);
    expect(report(checkUp(facts))).toMatch(/\n\nNothing has to be fixed\. 6 things are worth knowing, marked note above\.\n$/);
    expect(says({ ...fine(), git: "2.25.1" })[1]).toBe("note: git 2.25.1 is older than 2.32, which the record of a run's commits needs. Runs still work, without that record.");
    // Services that were not asked are named, and not said to have answered.
    expect(says({ ...fine(), model: { canRun: true, services: [{ name: "Ollama" }] } })[5]).toBe("ok: A model service is set up: Ollama. It was not asked.");
    expect(says({ ...fine(), model: { canRun: true, services: [{ name: "Ollama" }, { name: "Anthropic" }, { name: "Local" }] } })[5]).toBe(
      "ok: Model services are set up: Ollama, Anthropic and Local. They were not asked.",
    );
    expect(says({ ...fine(), discord: { on: true, answers: true } })).toContain("ok: The bot on Discord is on, and knows whom it answers.");
    expect(says({ ...fine(), github: { on: true, repos: 3 } })).toContain("ok: Pull requests on GitHub are on, for 3 forks.");
  });

  it("folds what it says to a screen's width, and leaves it whole for a program that reads it", () => {
    const findings = checkUp({ ...fine(), built: { app: false, web: false } });
    const folded = report(findings, 60).split("\n");
    expect(folded.every((line) => line.length <= 60)).toBe(true);
    // What a finding is marked with stands to the left of everything it says.
    const fix = folded.findIndex((line) => line.startsWith("FIX   "));
    expect(folded.slice(fix, fix + 3)).toEqual(["FIX   The app has not been built here. Run ./install.sh in", "      the app's folder, or npm ci, npm run build and npm run", "      build:web."]);
    expect(folded.slice(-4)).toEqual(["", "One thing has to be fixed before the app will work as it", "should. It is marked FIX above.", ""]);
    // No screen is folded wider than a line reads well at.
    expect(Math.max(...report(findings, 400).split("\n").map((line) => line.length))).toBeLessThanOrEqual(100);
    expect(report(findings).split("\n")[3]).toBe("FIX   The app has not been built here. Run ./install.sh in the app's folder, or npm ci, npm run build and npm run build:web.");
  });

  it("says when the app that is running is older than the files beside it", () => {
    expect(says({ ...fine(), version: "8459143" }).at(-1)).toBe("note: The app is running at http://localhost:4317, at version 95b1d30. The files here are at 8459143: restart the app to take them up.");
    // An app that asks for a password says to a stranger that it is there, and not which version it runs.
    expect(says({ ...fine(), app: { url: "http://100.64.0.7:4317" }, server: "http://100.64.0.7:4317" }).at(-1)).toBe("ok: The app is running at http://100.64.0.7:4317.");
  });
});

interface World {
  /** What the app answers, when it is running: whether it asks for a password, and which version it says it runs. */
  app?: { required: boolean; version?: string };
  /** Something that is not the app answers where the app would. */
  stranger?: boolean;
}

/** What stands in for the model services and for the app's own address. */
function world(options: World = {}) {
  const asked: { url: string; key: string | undefined }[] = [];
  const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
  const answer = (async (input: unknown, init?: { headers?: Record<string, string> }) => {
    const url = String(input);
    const key = init?.headers?.["Authorization"] ?? init?.headers?.["x-api-key"];
    asked.push({ url, key });
    if (url === "https://ollama.com/api/balance") return key === `Bearer ${KEY}` ? json({ balance: 5 }) : json({ error: "unauthorized" }, 401);
    if (url === "https://ollama.com/api/tags") return key === `Bearer ${KEY}` ? json({ models: [{ name: "glm-5.3" }, { name: "gemma4:31b" }] }) : json({ error: "unauthorized" }, 401);
    if (url === "http://localhost:11434/v1/models") return json({ data: [{ id: "qwen3:8b" }, { id: "llama4:8b" }] });
    // A server that is there and has no list of its models to show.
    if (url === "http://localhost:1234/v1/models") return json({ error: "not found" }, 404);
    if (url === "https://api.anthropic.com/v1/models?limit=1000") {
      return key === CLAUDE_KEY ? json({ data: Array.from({ length: 14 }, (_, index) => ({ id: `claude-${String(index + 1).padStart(2, "0")}` })).concat([{ id: "claude-sonnet-5-5" }]) }) : json({ error: "no" }, 401);
    }
    if (url === `${SERVER}/api/session`) {
      if (options.stranger === true) return json({ hello: "from something else" });
      if (options.app === undefined) throw new TypeError("fetch failed");
      return json({ required: options.app.required, configured: true, signedIn: false });
    }
    if (url === `${SERVER}/api/state`) {
      if (options.app === undefined || options.app.required) return json({ error: "Sign in first." }, 401);
      return json({ version: { commit: options.app.version ?? null, since: "2026-11-18T10:00:00.000Z" } });
    }
    throw new TypeError(`fetch failed: nothing answers at ${url}`);
  }) as unknown as typeof fetch;
  return { asked, fetch: answer };
}

const fresh = async (): Promise<string> => path.join(await mkdtemp(path.join(tmpdir(), "ensemble-setup-test-")), "data");
const save = async (dataDir: string, settings: unknown, mode = 0o600): Promise<void> => {
  await mkdir(dataDir, { recursive: true });
  await writeFile(path.join(dataDir, "settings.json"), JSON.stringify(settings));
  await chmod(path.join(dataDir, "settings.json"), mode);
};
describe("looking at the machine", () => {
  it("changes nothing: a data folder that is not there is not made", async () => {
    const dataDir = await fresh();
    const facts = await look({ dataDir, env: {}, root: ROOT, server: SERVER, online: true, fetch: world().fetch });
    expect(facts.data).toMatchObject({ dir: dataDir, exists: false, writable: true });
    expect(facts.data.freeBytes).toBeGreaterThan(0);
    expect(facts.model).toEqual({ canRun: false, services: [] });
    expect(facts.app).toBeUndefined();
    expect(facts.node).toBe(process.versions.node);
    expect(facts.server).toBe(SERVER);
    // A key named where the app is started counts though nothing is kept, and its service is asked like any other.
    const net = world();
    expect((await look({ dataDir, env: { OLLAMA_API_KEY: KEY }, root: ROOT, server: SERVER, online: true, fetch: net.fetch })).model).toEqual({ canRun: true, services: [{ name: "Ollama", models: 2 }] });
    await expect(stat(dataDir)).rejects.toThrow();
    await expect(stat(path.dirname(dataDir))).resolves.toBeDefined();
  });

  it("reads what is kept, and counts each service's models by itself", async () => {
    const dataDir = await fresh();
    await save(dataDir, {
      ollamaApiKey: KEY,
      services: [
        { id: "anthropic", kind: "anthropic", name: "Anthropic", baseUrl: "https://api.anthropic.com", apiKey: "a-key-anthropic-turns-down" },
        { id: "local", kind: "openai", name: "Local", baseUrl: "http://localhost:11434/v1" },
      ],
      github: { on: true, token: "github_pat_x_0123456789abcdef0123", repos: ["rami/app"] },
    });
    const facts = await look({ dataDir, env: {}, root: ROOT, server: SERVER, online: true, fetch: world().fetch });
    expect(facts.model).toEqual({ canRun: true, services: [{ name: "Ollama", models: 2 }, { name: "Anthropic", models: 0 }, { name: "Local", models: 2 }] });
    expect(facts.github).toEqual({ on: true, repos: 1 });
    expect(facts.discord).toEqual({ on: false, answers: false });
    expect(facts.data).toMatchObject({ exists: true, settingsMode: 0o600 });
    // Offline, nothing is asked of any model service.
    const offline = world();
    expect((await look({ dataDir, env: {}, root: ROOT, server: SERVER, online: false, fetch: offline.fetch })).model).toEqual({
      canRun: true,
      services: [{ name: "Ollama" }, { name: "Anthropic" }, { name: "Local" }],
    });
    expect(offline.asked.map((one) => one.url)).toEqual([`${SERVER}/api/session`]);
  });

  it("knows the app by its own answer, and learns its version only where the app says it", async () => {
    const dataDir = await fresh();
    const at = (options: World): Promise<Facts> => look({ dataDir, env: {}, root: ROOT, server: SERVER, online: false, fetch: world(options).fetch });
    expect((await at({ app: { required: false, version: "95b1d30" } })).app).toEqual({ url: SERVER, version: "95b1d30" });
    expect((await at({ app: { required: true, version: "95b1d30" } })).app).toEqual({ url: SERVER });
    // Something else listening there is not taken for the app.
    expect((await at({ stranger: true })).app).toBeUndefined();
    expect((await at({})).app).toBeUndefined();
  });

  it("says what the app would refuse to start over, and goes on looking", async () => {
    const facts = await look({ dataDir: await fresh(), env: { ENSEMBLE_DAILY_TOKENS: "plenty" }, root: ROOT, server: SERVER, online: true, fetch: world().fetch });
    expect(facts.wrong).toBe("ENSEMBLE_DAILY_TOKENS must be a whole number of tokens; 0 means no limit");
    expect(facts.built).toEqual({ app: true, web: true });
  });

  it("leaves with 1 and says so when something has to be fixed, and can say it all as data", async () => {
    const dataDir = await fresh();
    await save(dataDir, { ollamaApiKey: KEY }, 0o644);
    let out = "";
    expect(await doctor({ dataDir, env: {}, root: ROOT, server: SERVER, fetch: world().fetch }, (text) => void (out += text))).toBe(1);
    expect(out).toContain(`FIX   The settings file, where keys are kept, can be read by other accounts on this machine. Run: chmod 600 ${path.join(dataDir, "settings.json")}`);
    expect(out).toContain("ok    Ollama answered, with 2 models to choose from.");
    // The check-up mends nothing itself, and the key is in nothing it says.
    expect((await stat(path.join(dataDir, "settings.json"))).mode & 0o777).toBe(0o644);
    expect(out).not.toContain(KEY);

    await chmod(path.join(dataDir, "settings.json"), 0o600);
    out = "";
    expect(await doctor({ dataDir, env: {}, root: ROOT, server: SERVER, fetch: world().fetch, json: true }, (text) => void (out += text))).toBe(0);
    const data = JSON.parse(out) as { findings: { about: string; state: string; says: string }[]; facts: Facts };
    expect(data.findings.some((one) => one.state === "fix")).toBe(false);
    expect(data.findings.find((one) => one.about === "model")).toEqual({ about: "model", state: "ok", says: "Ollama answered, with 2 models to choose from." });
    expect(data.facts.model.services).toEqual([{ name: "Ollama", models: 2 }]);
    expect(out).not.toContain(KEY);
    // Told not to ask, it asks no model service.
    const quiet = world();
    out = "";
    expect(await doctor({ dataDir, env: {}, root: ROOT, server: SERVER, fetch: quiet.fetch, online: false }, (text) => void (out += text))).toBe(0);
    expect(out).toContain("ok    A model service is set up: Ollama. It was not asked.");
    expect(quiet.asked.some((one) => one.url.startsWith("https://"))).toBe(false);
  });
});
