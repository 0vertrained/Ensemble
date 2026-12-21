import { chmod, mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { checkUp, doctor, look, report, setup, tokensTyped, type Desk, type Facts } from "../src/setup.js";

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

  it("says which languages a run can be made on, where that was asked of the machine", () => {
    const some = { ...fine(), languages: { has: ["Node", "Python", "Go"], lacks: ["Rust", ".NET"] } };
    expect(checkUp(some).map((one) => one.about)).toEqual(["node", "git", "sandbox", "languages", "built", "data", "model", "app"]);
    expect(says(some)[3]).toBe("ok: A run can install and test projects in Node, Python and Go. Not found where a run's commands run: Rust and .NET.");
    expect(says({ ...fine(), languages: { has: ["Node"], lacks: [] } })[3]).toBe("ok: A run can install and test projects in Node.");
    // A machine with none is worth knowing about, and stops nothing: the samples and the demo still run.
    expect(says({ ...fine(), languages: { has: [], lacks: ["Node", "Python"] } })[3]).toBe(
      "note: No language's tools were found where a run's commands run, so a run on a project of your own cannot install or test it. Not found where a run's commands run: Node and Python.",
    );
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
      "ok: Pull requests on GitHub are on, for one repository.",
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
    expect(says({ ...fine(), github: { on: true, repos: 3 } })).toContain("ok: Pull requests on GitHub are on, for 3 repositories.");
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

describe("a count of tokens, as it is typed", () => {
  it("takes digits, commas, and k or m for thousands and millions", () => {
    expect(tokensTyped("2000000")).toBe(2_000_000);
    expect(tokensTyped(" 2,000,000 ")).toBe(2_000_000);
    expect(tokensTyped("2m")).toBe(2_000_000);
    expect(tokensTyped("2.5M")).toBe(2_500_000);
    expect(tokensTyped("500k")).toBe(500_000);
    expect(tokensTyped("0")).toBe(0);
    // A part of a token, or anything that is no count, is not a number.
    for (const typed of ["", "1.5", "lots", "-3", "2 million", "1e6", "3mk"]) expect(tokensTyped(typed)).toBeNaN();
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

/** A keyboard that answers from a list, and a screen that keeps what was written. */
function desk(answers: string[], interactive = true, columns?: number) {
  const written: string[] = [];
  const asked: string[] = [];
  const secrets: string[] = [];
  const next = (question: string): string => {
    if (answers.length === 0) throw new Error(`asked more than there are answers for: ${question}`);
    return answers.shift() as string;
  };
  const io: Desk = {
    write: (text) => void written.push(text),
    ask: async (question) => {
      asked.push(question);
      return next(question);
    },
    secret: async (question) => {
      secrets.push(question);
      return next(question);
    },
    interactive,
    ...(columns === undefined ? {} : { columns }),
  };
  return { io, asked, secrets, left: answers, text: (): string => written.join("") };
}

const fresh = async (): Promise<string> => path.join(await mkdtemp(path.join(tmpdir(), "ensemble-setup-test-")), "data");
const kept = async (dataDir: string): Promise<Record<string, unknown>> => JSON.parse(await readFile(path.join(dataDir, "settings.json"), "utf8")) as Record<string, unknown>;
const save = async (dataDir: string, settings: unknown, mode = 0o600): Promise<void> => {
  await mkdir(dataDir, { recursive: true });
  await writeFile(path.join(dataDir, "settings.json"), JSON.stringify(settings));
  await chmod(path.join(dataDir, "settings.json"), mode);
};
const LIMIT = "The most tokens all runs together may use in a day: a count such as 2m, or 0 for no limit. An empty line keeps";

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

  it("asks which languages the machine has only when it is given a way to, and goes on when that fails", async () => {
    const dataDir = await fresh();
    const base = { dataDir, env: {}, root: ROOT, server: SERVER, online: false, fetch: world().fetch };
    expect((await look(base)).languages).toBeUndefined();
    expect((await look({ ...base, languages: async () => ({ has: ["Node"], lacks: ["Deno"] }) })).languages).toEqual({ has: ["Node"], lacks: ["Deno"] });
    expect(
      (
        await look({
          ...base,
          languages: async () => {
            throw new Error("no folder to ask in");
          },
        })
      ).languages,
    ).toBeUndefined();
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

describe("the setup", () => {
  it("asks for a service, its key, a model and a day's limit, and keeps them where only this account can read", async () => {
    const dataDir = await fresh();
    const net = world();
    const me = desk(["1", "a-key-that-is-wrong", KEY, "", "2m"]);
    expect(await setup({ dataDir, env: {}, root: ROOT, server: SERVER, fetch: net.fetch }, me.io)).toBe(0);

    expect(me.asked).toEqual(["Which one? [1-5] ", "Model [gemma4:31b]: ", "Tokens in a day: "]);
    // The key is asked for where nothing is shown, as often as it takes.
    expect(me.secrets).toEqual(["The key, which is not shown as you type: ", "The key, which is not shown as you type: "]);
    const said = me.text();
    expect(said).toContain(`It asks for a model service, a model and a day's limit, and keeps them in ${dataDir}. Nothing else on this machine is changed.`);
    expect(said).toContain("  1  Ollama Cloud, with a key from ollama.com/settings/keys");
    expect(said).toContain("The model service did not accept that key, so it was not saved. Check that all of it was copied.");
    expect(said).toContain("The key is kept.");
    expect(said).toContain("2 models can be used:\n  gemma4:31b\n  glm-5.3\nName the model the team and the aide should use.\n");
    expect(said).toContain(`${LIMIT} no limit.\n`);
    expect(said).toContain("The team and the aide use gemma4:31b. Settings can give single roles another.");
    expect(said).toContain("Runs stop for the day at 2,000,000 tokens.");
    // It ends with what the machine has, the service asked once more, and how to start.
    expect(said).toContain("ok    Ollama answered, with 2 models to choose from.");
    expect(said).not.toContain("The app did not answer");
    expect(said).toMatch(
      /Start the app with: ensemble ui\nThen open http:\/\/localhost:4317 in a browser\. Everything asked here can be changed in its Settings\.\nMessages on Discord and draft pull requests on GitHub are off\. Both are turned on in Settings\.\n$/,
    );
    // Neither key is ever written to the screen.
    expect(said).not.toContain(KEY);
    expect(said).not.toContain("a-key-that-is-wrong");

    expect(await kept(dataDir)).toMatchObject({ ollamaApiKey: KEY, models: { strong: "gemma4:31b", fast: "gemma4:31b", aide: "gemma4:31b" }, dailyTokens: 2_000_000 });
    expect((await stat(path.join(dataDir, "settings.json"))).mode & 0o777).toBe(0o600);
    // The key went to its own service, and nowhere else.
    const sent = net.asked.filter((one) => one.key?.includes(KEY) === true);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((one) => one.url.startsWith("https://ollama.com/"))).toBe(true);
  });

  it("keeps what is already set up when told to, and changes only what is answered", async () => {
    const dataDir = await fresh();
    await save(dataDir, { ollamaApiKey: KEY, dailyTokens: 500_000, models: { strong: "glm-5.3", fast: "gemma4:31b", roles: { reviewer: "glm-5.3" }, backups: ["gemma4:31b"] } });
    const me = desk(["", "", ""]);
    expect(await setup({ dataDir, env: {}, root: ROOT, server: SERVER, fetch: world().fetch }, me.io)).toBe(0);
    expect(me.text()).toContain("Already set up: Ollama (a key ending in 6789).");
    expect(me.text()).toContain("Chosen already: the team uses glm-5.3 and its lighter roles gemma4:31b.");
    expect(me.asked).toEqual(["Add another, or change one? [y/N] ", "Choose another? [y/N] ", "Tokens in a day: "]);
    expect(me.text()).toContain(`${LIMIT} 500,000.\n`);
    expect(me.secrets).toEqual([]);
    expect(await kept(dataDir)).toEqual({ ollamaApiKey: KEY, dailyTokens: 500_000, models: { strong: "glm-5.3", fast: "gemma4:31b", roles: { reviewer: "glm-5.3" }, backups: ["gemma4:31b"] } });

    // Told to choose again, one model goes to the team and the aide, and what single roles were given stays.
    const again = desk(["no", "maybe", "y", "no-such-model", "glm", "", "lots", "0"]);
    expect(await setup({ dataDir, env: {}, root: ROOT, server: SERVER, fetch: world().fetch }, again.io)).toBe(0);
    const said = again.text();
    expect(said).toContain("Answer y or n.");
    // A model the service does not list is turned down in the app's words, and asked for again.
    expect(said).toContain("Ollama does not list a model called no-such-model.");
    // Part of a name is answered with the names it is part of, and the first of them is offered.
    expect(said).toContain("One model has that in its name:\n  glm-5.3\n");
    expect(again.asked).toContain("Model [glm-5.3]: ");
    expect(said).toContain("Give the limit as a whole number of tokens. 0 means no limit.");
    expect(said).toContain("No limit.");
    expect(again.left).toEqual([]);
    expect(await kept(dataDir)).toMatchObject({ models: { strong: "glm-5.3", fast: "glm-5.3", aide: "glm-5.3", roles: { reviewer: "glm-5.3" }, backups: ["gemma4:31b"] }, dailyTokens: 0 });
  });

  it("sets up a model server on this machine, which needs no key", async () => {
    const dataDir = await fresh();
    const me = desk(["9", "x", "2", "", "", ""]);
    expect(await setup({ dataDir, env: {}, root: ROOT, server: SERVER, fetch: world().fetch }, me.io)).toBe(0);
    const said = me.text();
    // An answer that is no choice is asked for again.
    expect(said.match(/Answer with a number from 1 to 5\./g)).toHaveLength(2);
    expect(me.asked).toContain("Its address [http://localhost:11434/v1] ");
    expect(said).toContain('It is kept as "local", at http://localhost:11434/v1.');
    expect(said).toContain("2 models can be used:\n  local/llama4:8b\n  local/qwen3:8b\n");
    expect(me.asked).toContain("Model [local/llama4:8b]: ");
    expect(said).toContain("ok    Local answered, with 2 models to choose from.");
    expect(me.secrets).toEqual([]);
    const settings = await kept(dataDir);
    expect(settings).toMatchObject({ services: [{ id: "local", kind: "openai", baseUrl: "http://localhost:11434/v1" }], models: { strong: "local/llama4:8b" } });
    expect(settings["dailyTokens"]).toBeUndefined();
  });

  it("takes a bare name for the service just set up, where that service has no list to check it against", async () => {
    const dataDir = await fresh();
    const me = desk(["2", "http://localhost:1234/v1", "", "llama4:8b", ""]);
    expect(await setup({ dataDir, env: {}, root: ROOT, server: SERVER, fetch: world().fetch }, me.io)).toBe(1);
    const said = me.text();
    expect(said).toContain("The service did not list its models just now. Name one as the service spells it, with local/ in front.");
    // Nothing is offered, so an empty line is no answer.
    expect(me.asked.filter((question) => question === "Model: ")).toHaveLength(2);
    expect(said).toContain("Name a model, as its service spells it.");
    expect(said).toContain("The team and the aide use local/llama4:8b.");
    expect(await kept(dataDir)).toMatchObject({ models: { strong: "local/llama4:8b" } });
    // The last look says plainly that the service showed no models, and the setup leaves saying something is to be fixed.
    expect(said).toContain("FIX   Local did not answer with any models. Check its key and its address in the app's Settings, and that this machine can reach it.");
  });

  it("asks nothing when told to ask only if needed, and a service is already set up", async () => {
    const dataDir = await fresh();
    await save(dataDir, { ollamaApiKey: KEY });
    // The app may be running: nothing is to be changed, so that is no reason to stop.
    const me = desk([]);
    expect(await setup({ dataDir, env: {}, root: ROOT, server: SERVER, ifNeeded: true, fetch: world({ app: { required: false, version: "95b1d30" } }).fetch }, me.io)).toBe(0);
    const said = me.text();
    expect(said.startsWith("Ensemble setup\n\nOllama is already set up, so nothing is asked. To change that, run ensemble setup, or use the app's Settings.\n\nWhat this machine has\n")).toBe(true);
    expect(said).not.toContain("1. The model service");
    expect(said).toContain("ok    Ollama answered, with 2 models to choose from.");
    // The app is running, so how to start it is not said.
    expect(said).toMatch(/ok {4}The app is running at http:\/\/localhost:4317, at version 95b1d30\.\n\nEverything the app needs is here\.\n$/);
    expect([...me.asked, ...me.secrets]).toEqual([]);
    expect(await kept(dataDir)).toEqual({ ollamaApiKey: KEY });

    // With no service set up there is something to ask, and it is asked.
    const first = desk(["5"]);
    expect(await setup({ dataDir: await fresh(), env: {}, root: ROOT, server: SERVER, ifNeeded: true, fetch: world().fetch }, first.io)).toBe(0);
    expect(first.asked).toEqual(["Which one? [1-5] "]);
  });

  it("adds a second service beside the first, and offers that one's models", async () => {
    const dataDir = await fresh();
    await save(dataDir, { ollamaApiKey: KEY, models: { strong: "glm-5.3" } });
    const net = world();
    const me = desk(["y", "3", CLAUDE_KEY, "yes", "sonnet", "", ""]);
    expect(await setup({ dataDir, env: {}, root: ROOT, server: SERVER, fetch: net.fetch }, me.io)).toBe(0);
    const said = me.text();
    expect(said).toContain("Anthropic is set up, and its key is kept.");
    // Only the new service's models are listed, the first twelve of them, and how to find the rest is said.
    expect(said).toContain("15 models can be used. The first 12:\n  anthropic/claude-01\n");
    expect(said).toContain("  anthropic/claude-12\nType part of a name to see the ones that match.\n");
    expect(said).not.toContain("  anthropic/claude-13\n");
    expect(me.asked).toContain("Model [anthropic/claude-01]: ");
    expect(said).toContain("One model has that in its name:\n  anthropic/claude-sonnet-5-5\n");
    expect(said).toContain("The team and the aide use anthropic/claude-sonnet-5-5.");
    expect(said).toContain("ok    Ollama answered, with 2 models to choose from.\nok    Anthropic answered, with 15 models to choose from.");
    expect(said).not.toContain(CLAUDE_KEY);
    expect(await kept(dataDir)).toMatchObject({
      ollamaApiKey: KEY,
      services: [{ id: "anthropic", kind: "anthropic", name: "Anthropic", baseUrl: "https://api.anthropic.com", apiKey: CLAUDE_KEY }],
      models: { strong: "anthropic/claude-sonnet-5-5" },
    });
    // Each key went to its own service and no other.
    expect(net.asked.filter((one) => one.key === CLAUDE_KEY).every((one) => one.url.startsWith("https://api.anthropic.com/"))).toBe(true);
    expect(net.asked.filter((one) => one.key?.includes(KEY) === true).every((one) => one.url.startsWith("https://ollama.com/"))).toBe(true);
  });

  it("asks again when a service could not be set up, and goes on without one when told to", async () => {
    // Three keys that are turned down, a server that is not there, an empty line where a key goes: then none.
    const dataDir = await fresh();
    const me = desk(["1", "wrong-key-number-one", "wrong-key-number-two", "wrong-key-number-three", "2", "http://localhost:9/v1", "4", "", "5"]);
    expect(await setup({ dataDir, env: {}, root: ROOT, server: SERVER, fetch: world().fetch }, me.io)).toBe(0);
    const said = me.text();
    expect(said).toContain("That is three tries.\nNothing was kept. Choose again, or 5 to go on without.\n");
    expect(said).toContain("Local could not be reached at http://localhost:9/v1, so it was not saved. Check the address, or try again in a moment.\nNothing was kept. Choose again, or 5 to go on without.\n");
    expect(said).toContain("No key was given.\nNothing was kept. Choose again, or 5 to go on without.\n");
    expect(said).toContain("No model service. The demo still runs, and one can be added in the app's Settings.");
    expect(said).toContain("note  No model service is set up, so only the demo runs.");
    expect(said).not.toContain("2. The model");
    expect(me.left).toEqual([]);
    // Nothing was kept, so nothing was made.
    await expect(stat(dataDir)).rejects.toThrow();
  });

  it("folds what it says to the width of the screen it is on", async () => {
    const me = desk(["5"], true, 64);
    expect(await setup({ dataDir: await fresh(), env: {}, root: ROOT, server: SERVER, fetch: world().fetch }, me.io)).toBe(0);
    const lines = me.text().split("\n");
    expect(lines.every((line) => line.length <= 64)).toBe(true);
    // A choice's number stands to the left of everything the choice says.
    const second = lines.indexOf("  2  A model server on this machine or your network that speaks");
    expect(second).toBeGreaterThan(0);
    expect(lines[second + 1]).toBe("     the OpenAI API, such as Ollama or LM Studio");
    expect(me.text()).toContain("note  No model service is set up, so only the demo runs. Run\n      ensemble setup, or add a key in the app's Settings.\n");
  });

  it("uses a key that is named where the app is started, and does not ask for it", async () => {
    const dataDir = await fresh();
    const me = desk(["y", "1", "glm-5.3", ""]);
    expect(await setup({ dataDir, env: { OLLAMA_API_KEY: KEY }, root: ROOT, server: SERVER, fetch: world().fetch }, me.io)).toBe(0);
    expect(me.text()).toContain("Already set up: Ollama (a key ending in 6789).");
    expect(me.text()).toContain("Its key is named where the app is started (OLLAMA_API_KEY), and that one is used.");
    expect(me.secrets).toEqual([]);
    // The key stays where it was named: it is not copied into the settings.
    expect(await kept(dataDir)).toEqual({ models: { strong: "glm-5.3", fast: "glm-5.3", aide: "glm-5.3", roles: {}, backups: [] } });
  });

  it("puts right a settings file other accounts could read, before a key goes in", async () => {
    const dataDir = await fresh();
    await save(dataDir, { ollamaApiKey: KEY }, 0o644);
    const me = desk(["", "", ""]);
    expect(await setup({ dataDir, env: {}, root: ROOT, server: SERVER, fetch: world().fetch }, me.io)).toBe(0);
    expect(me.text()).toContain("The settings file could be read by other accounts on this machine. Only this account can read it now.");
    expect((await stat(path.join(dataDir, "settings.json"))).mode & 0o777).toBe(0o600);
  });

  it("stops over a limit the app itself would refuse to start with, and says which", async () => {
    const me = desk([]);
    expect(await setup({ dataDir: await fresh(), env: { ENSEMBLE_DAILY_USD: "a lot" }, root: ROOT, server: SERVER, fetch: world().fetch }, me.io)).toBe(1);
    expect(me.text()).toContain("FIX   The app would not start as things are: ENSEMBLE_DAILY_USD must be an amount in dollars; 0 means no limit.");
    expect(me.asked).toEqual([]);
  });

  it("asks nothing where nobody is there to answer, where the machine cannot run the app, or while the app is running", async () => {
    const dataDir = await fresh();
    const nobody = desk([], false);
    expect(await setup({ dataDir, env: {}, root: ROOT, server: SERVER, fetch: world().fetch }, nobody.io)).toBe(2);
    expect(nobody.text()).toContain("Setup asks a few questions, and nobody is here to answer them. Run it in a terminal.");

    // A folder where the app has not been built: said, and nothing asked.
    const unbuilt = desk([]);
    expect(await setup({ dataDir, env: {}, root: path.join(tmpdir(), "no-app-here"), server: SERVER, fetch: world().fetch }, unbuilt.io)).toBe(1);
    expect(unbuilt.text()).toContain("FIX   The app has not been built here. Run ./install.sh in the app's folder, or npm ci, npm run build and npm run build:web.");

    // A running app would write its own settings over what is set here.
    const running = desk([]);
    expect(await setup({ dataDir, env: {}, root: ROOT, server: SERVER, fetch: world({ app: { required: true } }).fetch }, running.io)).toBe(1);
    expect(running.text()).toContain(
      "The app is running at http://localhost:4317. It reads its settings when it starts and writes them back when one changes, so what is set here while it runs can be lost.\nChange these in the app's Settings instead, or stop the app and run setup again.\n",
    );
    for (const one of [nobody, unbuilt, running]) expect([...one.asked, ...one.secrets]).toEqual([]);
    await expect(stat(dataDir)).rejects.toThrow();
  });
});
