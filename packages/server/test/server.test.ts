import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ScriptedProvider, detectSandbox, type RunEvent, type Sandbox } from "@ensemble/core";
import { CART, CART_TEST, shopScript } from "../../core/test/shop.js";
import { ModelAccess, Owner, RunManager, SettingsStore, isPrivateListenAddress, startUiServer, type RunSummary, type UiServer } from "../src/index.js";

let server: UiServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

interface BootOptions {
  provider?: () => ScriptedProvider;
  web?: boolean;
  /** OLLAMA_API_KEY as the app was started with. */
  envKey?: string;
  /** What the model service answers when a key is checked. */
  keyCheck?: (key: string) => number | Error;
  envDailyTokens?: number;
  sandbox?: Sandbox;
  now?: () => Date;
  /** Where runs and settings are kept. A folder under the temporary one when left out. */
  dataDir?: string;
  /** Point repository fetches at a place that does not exist. */
  cloneFails?: boolean;
  /** Ask for the owner's password, as the app does when it listens beyond this computer. */
  signIn?: boolean;
  /** The clock the password's lockout and sessions go by. */
  ownerNow?: () => number;
}

interface State {
  canRunModels: boolean;
  key: { source: string; hint: string; canChange: boolean };
  sandbox: { isolated: boolean; refuses: boolean; detail: string };
  usage: { tokens: number; limit: number; resetsAt: string };
}

async function boot(options: BootOptions = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "ensemble-ui-test-"));
  const shop = path.join(root, "shop");
  await mkdir(path.join(shop, "src"), { recursive: true });
  await mkdir(path.join(shop, "test"), { recursive: true });
  await mkdir(path.join(shop, "node_modules/dep"), { recursive: true });
  await writeFile(path.join(shop, "package.json"), '{ "name": "shop", "type": "module" }\n');
  await writeFile(path.join(shop, "src/cart.js"), CART);
  await writeFile(path.join(shop, "test/cart.test.js"), CART_TEST);
  await writeFile(path.join(shop, "node_modules/dep/index.js"), "x");
  const webRoot = path.join(root, "web");
  if (options.web === true) {
    await mkdir(webRoot);
    await writeFile(path.join(webRoot, "index.html"), '<meta name="ensemble-token" content="__ENSEMBLE_TOKEN__"><div id="root"></div>');
    await writeFile(path.join(webRoot, "app.js"), "console.log(1)");
  }
  const dataDir = options.dataDir ?? path.join(root, "data");
  const checked: string[] = [];
  const access = new ModelAccess({
    store: await SettingsStore.open(dataDir),
    model: "test-model",
    ...(options.envKey === undefined ? {} : { envKey: options.envKey }),
    ...(options.envDailyTokens === undefined ? {} : { envDailyTokens: options.envDailyTokens }),
    fetch: (async (_url: unknown, init?: { headers?: Record<string, string> }) => {
      const key = (init?.headers?.["Authorization"] ?? "").replace("Bearer ", "");
      checked.push(key);
      const answer = (options.keyCheck ?? (() => 200))(key);
      if (answer instanceof Error) throw answer;
      return new Response("{}", { status: answer });
    }) as unknown as typeof fetch,
  });
  const provider = options.provider;
  const manager = new RunManager({
    dataDir,
    samples: { shop },
    demoPace: { chunkChars: 400, delayMs: 0 },
    dailyTokens: () => access.dailyTokens,
    // Scripted replies stand in for the model, but only once a key is known, as with the real one.
    ...(provider === undefined ? {} : { provider: () => (options.keyCheck === undefined ? provider() : (access.provider(), provider())) }),
    ...(options.sandbox === undefined ? {} : { sandbox: options.sandbox }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.cloneFails === true ? { cloneUrl: () => path.join(root, "no-such-repository") } : {}),
  });
  const owner = options.signIn === true ? await Owner.open(dataDir, options.ownerNow === undefined ? {} : { now: options.ownerNow }) : undefined;
  server = await startUiServer({ manager, access, ...(options.web === true ? { webRoot } : {}), ...(owner === undefined ? {} : { owner, requireSignIn: true }) });
  const post = (route: string, body: unknown, headers: Record<string, string> = { "x-ensemble-token": server?.token ?? "" }) =>
    fetch(`${server?.url}${route}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const get = (route: string) => fetch(`${server?.url}${route}`);
  const state = async (): Promise<State> => (await (await get("/api/state")).json()) as State;
  return { root, shop, manager, post, get, state, checked, dataDir, url: server.url };
}

interface Heard {
  events: RunEvent[];
  text: string;
  caughtUpAfter: number;
}

/** Read a run's stream until it ends. `onEvent` can act on the run while it is going. */
async function listen(url: string, id: string, onEvent?: (event: RunEvent) => void | Promise<void>): Promise<Heard> {
  const response = await fetch(`${url}/api/runs/${id}/stream`);
  const heard: Heard = { events: [], text: "", caughtUpAfter: -1 };
  const decoder = new TextDecoder();
  let pending = "";
  for await (const bytes of response.body as unknown as AsyncIterable<Uint8Array>) {
    pending += decoder.decode(bytes, { stream: true });
    const blocks = pending.split("\n\n");
    pending = blocks.pop() ?? "";
    for (const block of blocks) {
      const name = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (name === undefined || data === undefined) continue;
      if (name === "run-event") {
        const event = JSON.parse(data) as RunEvent;
        heard.events.push(event);
        await onEvent?.(event);
      } else if (name === "text") heard.text += (JSON.parse(data) as { chunk: string }).chunk;
      else if (name === "caught-up") heard.caughtUpAfter = heard.events.length;
      else if (name === "end") return heard;
    }
  }
  return heard;
}

describe("the UI server", () => {
  it("runs the demo: streams the writing, waits for a signature, and finishes", async () => {
    const { post, get, url } = await boot();
    const created = await post("/api/runs", { source: "demo" });
    expect(created.status).toBe(201);
    const run = (await created.json()) as RunSummary;
    expect(run).toMatchObject({ source: "demo", live: true });

    let asked = 0;
    const heard = await listen(url, run.id, async (event) => {
      if (event.type !== "approval.requested") return;
      asked += 1;
      const waiting = (await (await get(`/api/runs/${run.id}`)).json()) as RunSummary;
      expect(waiting.status).toBe("awaiting_approval");
      expect((await post(`/api/runs/${run.id}/approval`, { approved: true })).status).toBe(200);
    });

    expect(asked).toBe(1);
    expect(heard.events.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    expect(heard.events.map((e) => e.seq)).toEqual(heard.events.map((_, i) => i + 1));
    // Writing is passed on only while someone is listening, so what was written before this listener connected
    // is not here. The reviews come after the signature, which this listener gave, so they must be.
    expect(heard.text).toContain('"verdict"');
    const signed = heard.events.find((e) => e.type === "approval.resolved");
    expect(signed).toMatchObject({ approved: true, by: "you" });

    const after = (await (await get(`/api/runs/${run.id}`)).json()) as RunSummary;
    expect(after).toMatchObject({ status: "succeeded", live: false });
    // A viewer that arrives late gets the whole run, then the end.
    const late = await listen(url, run.id);
    expect(late.events).toHaveLength(heard.events.length);
    expect(late.caughtUpAfter).toBe(heard.events.length);
    const list = (await (await get("/api/runs")).json()) as { runs: RunSummary[] };
    expect(list.runs.map((r) => r.id)).toEqual([run.id]);
  });

  it("works on a copy and never touches the folder it was given", async () => {
    const { post, get, url, shop, root } = await boot({ provider: () => new ScriptedProvider(shopScript()) });
    const run = (await (await post("/api/runs", { source: "folder", folder: shop, title: "Add discount codes", body: "SAVE10 takes 10% off.", testCommand: "node --test" })).json()) as RunSummary;
    const heard = await listen(url, run.id, async (event) => {
      if (event.type === "approval.requested") await post(`/api/runs/${run.id}/approval`, { approved: true });
    });
    expect(heard.events.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });

    expect(await readFile(path.join(shop, "src/cart.js"), "utf8")).toBe(CART);
    const workspace = path.join(root, "data/runs", run.id, "workspace");
    expect(await readFile(path.join(workspace, "src/cart.js"), "utf8")).toContain("applyDiscount");
    await expect(readFile(path.join(workspace, "node_modules/dep/index.js"))).rejects.toThrow();

    const { changes } = (await (await get(`/api/runs/${run.id}/changes`)).json()) as { changes: { path: string; change: string; diff: string }[] };
    expect(changes.map((c) => [c.path, c.change])).toEqual([
      ["src/cart.js", "modified"],
      ["src/discount.js", "added"],
      ["test/discount.test.js", "added"],
    ]);
    expect(changes[0]?.diff).toContain("+export function total(items, code) {");
  });

  it("declines a plan only with a reason, and the run ends rejected", async () => {
    const { post, url } = await boot();
    const run = (await (await post("/api/runs", { source: "demo" })).json()) as RunSummary;
    const heard = await listen(url, run.id, async (event) => {
      if (event.type !== "approval.requested") return;
      const bare = await post(`/api/runs/${run.id}/approval`, { approved: false });
      expect(bare.status).toBe(400);
      expect(((await bare.json()) as { error: string }).error).toContain("Say what should change");
      await post(`/api/runs/${run.id}/approval`, { approved: false, note: "Split task 2." });
    });
    expect(heard.events.find((e) => e.type === "approval.resolved")).toMatchObject({ approved: false, note: "Split task 2." });
    expect(heard.events.at(-1)).toMatchObject({ type: "run.finished", status: "rejected" });
    expect((await post(`/api/runs/${run.id}/approval`, { approved: true })).status).toBe(409);
  });

  it("stops a run that is waiting for a signature", async () => {
    const { post, url } = await boot();
    const run = (await (await post("/api/runs", { source: "demo" })).json()) as RunSummary;
    const heard = await listen(url, run.id, async (event) => {
      if (event.type === "approval.requested") expect((await post(`/api/runs/${run.id}/stop`, {})).status).toBe(200);
    });
    expect(heard.events.at(-1)?.type).toBe("run.finished");
    expect(heard.events.some((e) => e.type === "files.written")).toBe(false);
    expect((await post(`/api/runs/${run.id}/stop`, {})).status).toBe(409);
  });

  it("keeps a log recorded somewhere else", async () => {
    const { post, get, url } = await boot();
    const demo = (await (await post("/api/runs", { source: "demo" })).json()) as RunSummary;
    const first = await listen(url, demo.id, async (event) => {
      if (event.type === "approval.requested") await post(`/api/runs/${demo.id}/approval`, { approved: true });
    });
    const log = first.events.map((e) => JSON.stringify(e)).join("\n");

    const kept = (await (await post("/api/import", { log, label: "GitHub run 12" })).json()) as RunSummary;
    expect(kept).toMatchObject({ source: "GitHub run 12", status: "succeeded", live: false, title: first.events[0]?.type === "run.started" ? first.events[0].request.title : "" });
    expect((await listen(url, kept.id)).events).toHaveLength(first.events.length);
    expect(((await (await get("/api/runs")).json()) as { runs: RunSummary[] }).runs).toHaveLength(2);

    const bad = await post("/api/import", { log: "not a log" });
    expect(bad.status).toBe(400);
    expect(((await (await post("/api/import", { log: '{"type":"stage.started"}' })).json()) as { error: string }).error).toContain("does not begin with the start of a run");
  });

  it("explains what is wrong with a request it cannot start", async () => {
    const { post } = await boot();
    const error = async (body: unknown) => ((await (await post("/api/runs", body)).json()) as { error: string }).error;
    expect(await error({ source: "sample", sample: "shop", title: "x" })).toContain("no model provider");
    expect(await error({ source: "sample", sample: "nope", title: "x" })).toContain('no sample project named "nope"');
    expect(await error({ source: "folder", folder: "relative/path", title: "x" })).toContain("full path");
    expect(await error({ source: "folder", folder: "/definitely/not/here", title: "x" })).toContain("is not a folder");
    expect(await error({ source: "sample", sample: "shop", title: "  " })).toContain("needs a title");
    expect((await post("/api/runs/..%2f..%2fetc/stop", {})).status).toBe(404);
  });

  it("refuses to change anything without the page's token, or for another site", async () => {
    const { post, get, url } = await boot({ web: true });
    expect((await post("/api/runs", { source: "demo" }, {})).status).toBe(403);
    expect((await post("/api/runs", { source: "demo" }, { "x-ensemble-token": "wrong" })).status).toBe(403);
    const { token } = server as UiServer;
    expect((await post("/api/runs", { source: "demo" }, { "x-ensemble-token": token, origin: "https://evil.example" })).status).toBe(403);
    expect(((await (await get("/api/runs")).json()) as { runs: unknown[] }).runs).toEqual([]);

    // A request that reaches this machine under another name is not answered at all.
    const port = Number(new URL(url).port);
    const status = await new Promise<number>((resolve) => {
      httpRequest({ host: "127.0.0.1", port, path: "/api/runs", headers: { host: "evil.example" } }, (res) => resolve(res.statusCode ?? 0)).end();
    });
    expect(status).toBe(403);
  });

  it("works on a copy of a public repository, fetched with no way to push back", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ensemble-ui-test-"));
    const origin = path.join(root, "origin");
    await mkdir(path.join(origin, "src"), { recursive: true });
    await mkdir(path.join(origin, "test"), { recursive: true });
    await writeFile(path.join(origin, "package.json"), '{ "name": "shop", "type": "module" }\n');
    await writeFile(path.join(origin, "src/cart.js"), CART);
    await writeFile(path.join(origin, "test/cart.test.js"), CART_TEST);
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", ...args], { cwd: origin });
    git("init", "--quiet");
    git("add", "-A");
    git("commit", "--quiet", "-m", "start");

    const asked: string[] = [];
    const manager = new RunManager({
      dataDir: path.join(root, "data"),
      provider: () => new ScriptedProvider(shopScript()),
      cloneUrl: (repo) => {
        asked.push(repo);
        return repo === "acme/shop" ? origin : path.join(root, "nowhere");
      },
    });
    server = await startUiServer({ manager });
    const post = (route: string, body: unknown) =>
      fetch(`${server?.url}${route}`, { method: "POST", headers: { "content-type": "application/json", "x-ensemble-token": server?.token ?? "" }, body: JSON.stringify(body) });

    const created = await post("/api/runs", { source: "github", repo: "https://github.com/acme/shop.git", title: "Add discount codes", testCommand: "node --test" });
    const run = (await created.json()) as RunSummary;
    expect(run.source).toBe("copy of github.com/acme/shop");
    const heard = await listen(server.url, run.id, async (event) => {
      if (event.type === "approval.requested") await post(`/api/runs/${run.id}/approval`, { approved: true });
    });
    expect(heard.events.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    const workspace = path.join(root, "data/runs", run.id, "workspace");
    expect(await readFile(path.join(workspace, "src/cart.js"), "utf8")).toContain("applyDiscount");
    // The copy has no history and no remote, and the original is untouched.
    await expect(readFile(path.join(workspace, ".git/config"))).rejects.toThrow();
    expect(await readFile(path.join(origin, "src/cart.js"), "utf8")).toBe(CART);

    const error = async (repo: string) => ((await (await post("/api/runs", { source: "github", repo, title: "x" })).json()) as { error: string }).error;
    expect(await error("acme/missing")).toContain("could not be fetched");
    expect(await error("not a repo")).toContain("owner/name");
    expect(await error("acme/shop; rm -rf /")).toContain("owner/name");
    expect(await error("--upload-pack=x/y")).toContain("owner/name");
    expect(asked).toEqual(["acme/shop", "acme/missing"]);
    expect(((await (await fetch(`${server.url}/api/runs`)).json()) as { runs: unknown[] }).runs).toHaveLength(1);
  });

  it("listens only on this machine or a private Tailscale address", async () => {
    const manager = new RunManager({ dataDir: await mkdtemp(path.join(tmpdir(), "ensemble-ui-test-")) });
    for (const address of ["0.0.0.0", "192.168.1.20", "10.0.0.5", "203.0.113.9", "100.63.0.1", "100.128.0.1", "::"]) {
      await expect(startUiServer({ manager, listen: address }), address).rejects.toThrow(/does not encrypt its own traffic/);
      expect(isPrivateListenAddress(address), address).toBe(false);
    }
    for (const address of ["127.0.0.1", "100.64.0.1", "100.101.102.103", "100.127.255.254"]) expect(isPrivateListenAddress(address), address).toBe(true);
  });

  it("answers to a private-network name only when it has been told that name", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ensemble-ui-test-"));
    const manager = new RunManager({ dataDir: path.join(root, "data"), demoPace: { chunkChars: 400, delayMs: 0 } });
    server = await startUiServer({ manager, allowHosts: ["Ensemble.tail1234.ts.net"] });
    const port = Number(new URL(server.url).port);
    const ask = (host: string, method = "GET", headers: Record<string, string> = {}) =>
      new Promise<number>((resolve) => {
        httpRequest({ host: "127.0.0.1", port, path: "/api/runs", method, headers: { host, ...headers } }, (res) => resolve(res.statusCode ?? 0)).end(method === "POST" ? "{}" : undefined);
      });

    expect(await ask("ensemble.tail1234.ts.net")).toBe(200);
    expect(await ask("other.tail1234.ts.net")).toBe(403);
    expect(await ask("ensemble.tail1234.ts.net.evil.example")).toBe(403);
    // A page served under the private name may change things; a page from anywhere else may not.
    const token = { "x-ensemble-token": server.token, "content-type": "application/json" };
    expect(await ask("ensemble.tail1234.ts.net", "POST", { ...token, origin: "https://ensemble.tail1234.ts.net" })).toBe(400);
    expect(await ask("ensemble.tail1234.ts.net", "POST", { ...token, origin: "https://evil.example" })).toBe(403);
  });

  it("serves the app with its token and keeps requests inside the web folder", async () => {
    const { get } = await boot({ web: true });
    const page = await get("/");
    expect(page.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(await page.text()).toContain(`content="${server?.token}"`);
    expect(await (await get("/app.js")).text()).toBe("console.log(1)");
    // A path the app routes itself, and one that tries to climb out, both get the app.
    expect(await (await get("/run/abc")).text()).toContain('id="root"');
    expect(await (await get("/..%2f..%2fdata/secret.json")).text()).toContain('id="root"');
  });
});

const KEY = "sk-test-0123456789abcdefWXYZ";

describe("the model key", () => {
  it("is entered in the app, checked, kept in a private file, and never sent back", async () => {
    const { post, state, checked, dataDir, shop, url } = await boot({ provider: () => new ScriptedProvider(shopScript()), keyCheck: () => 200 });
    expect(await state()).toMatchObject({ canRunModels: false, key: { source: "none", hint: "", canChange: true } });
    const refused = await post("/api/runs", { source: "folder", folder: shop, title: "Add discount codes", testCommand: "node --test" });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toContain("No model key is set");

    const saved = await post("/api/settings/key", { key: `  ${KEY}\n` });
    expect(saved.status).toBe(200);
    const reply = await saved.text();
    expect(reply).not.toContain(KEY);
    expect(JSON.parse(reply)).toMatchObject({ canRunModels: true, key: { source: "saved", hint: "WXYZ" } });
    expect(checked).toEqual([KEY]);

    const file = path.join(dataDir, "settings.json");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ ollamaApiKey: KEY });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await (await fetch(`${url}/api/state`)).text()).not.toContain(KEY);

    const started = await post("/api/runs", { source: "folder", folder: shop, title: "Add discount codes", testCommand: "node --test" });
    expect(started.status).toBe(201);
    await post(`/api/runs/${((await started.json()) as RunSummary).id}/stop`, {});

    expect((await post("/api/settings/key/remove", {})).status).toBe(200);
    expect(await state()).toMatchObject({ canRunModels: false, key: { source: "none" } });
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({});
  });

  it("is still there after the app restarts", async () => {
    const first = await boot({ keyCheck: () => 200 });
    await first.post("/api/settings/key", { key: KEY });
    const again = new ModelAccess({ store: await SettingsStore.open(first.dataDir), model: "test-model" });
    expect(again).toMatchObject({ keySource: "saved", keyHint: "WXYZ", canRun: true });
  });

  it("is not saved when the model service turns it down or cannot be asked", async () => {
    const wrong = await boot({ keyCheck: () => 401 });
    const turnedDown = await wrong.post("/api/settings/key", { key: KEY });
    expect(turnedDown.status).toBe(400);
    expect(((await turnedDown.json()) as { error: string }).error).toContain("did not accept that key");
    expect((await wrong.state()).key.source).toBe("none");
    await server?.close();

    const offline = await boot({ keyCheck: () => new Error("no network") });
    expect((await offline.post("/api/settings/key", { key: KEY })).status).toBe(502);
    expect((await offline.state()).key.source).toBe("none");
    for (const bad of ["", "   ", "two words"]) expect((await offline.post("/api/settings/key", { key: bad })).status, bad).toBe(400);
    expect(offline.checked).toEqual([KEY]);
  });

  it("accepts a key when the service is busy or lacks the model: neither says the key is wrong", async () => {
    for (const status of [404, 429, 503]) {
      const { post, state } = await boot({ keyCheck: () => status });
      expect((await post("/api/settings/key", { key: KEY })).status, String(status)).toBe(200);
      expect((await state()).key.source).toBe("saved");
      await server?.close();
    }
  });

  it("cannot be changed in the app when it was given where the app was started", async () => {
    const { post, state } = await boot({ envKey: "sk-from-the-environment" });
    expect(await state()).toMatchObject({ canRunModels: true, key: { source: "environment", hint: "ment", canChange: false } });
    expect((await post("/api/settings/key", { key: KEY })).status).toBe(409);
    expect((await post("/api/settings/key/remove", {})).status).toBe(409);
  });

  it("can only be set by the page itself", async () => {
    const { post, state } = await boot({ keyCheck: () => 200 });
    expect((await post("/api/settings/key", { key: KEY }, {})).status).toBe(403);
    expect((await post("/api/settings/key", { key: KEY }, { "x-ensemble-token": server?.token ?? "", origin: "https://elsewhere.example" })).status).toBe(403);
    expect((await state()).key.source).toBe("none");
  });
});

describe("the daily limit", () => {
  const finish = async (url: string, post: (route: string, body: unknown) => Promise<Response>, request: object): Promise<{ run: RunSummary; events: RunEvent[] }> => {
    const run = (await (await post("/api/runs", request)).json()) as RunSummary;
    const heard = await listen(url, run.id, async (event) => {
      if (event.type === "approval.requested") await post(`/api/runs/${run.id}/approval`, { approved: true });
    });
    return { run, events: heard.events };
  };

  it("counts what real runs use, and refuses a new run once it is used up", async () => {
    let now = new Date();
    const { post, state, url, shop } = await boot({ provider: () => new ScriptedProvider(shopScript()), now: () => now });
    const request = { source: "folder", folder: shop, title: "Add discount codes", testCommand: "node --test" };
    expect((await state()).usage).toMatchObject({ tokens: 0, limit: 0 });

    // The demo is free and is never counted.
    await finish(url, post, { source: "demo" });
    expect((await state()).usage.tokens).toBe(0);

    const first = await finish(url, post, request);
    expect(first.events.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    const used = (await state()).usage.tokens;
    expect(used).toBeGreaterThan(0);
    expect(used).toBe(first.events.reduce((sum, e) => (e.type === "model.responded" ? sum + e.inputTokens + e.outputTokens : sum), 0));

    expect((await post("/api/settings/limit", { dailyTokens: used })).status).toBe(200);
    expect((await state()).usage).toMatchObject({ tokens: used, limit: used });
    const refused = await post("/api/runs", request);
    expect(refused.status).toBe(429);
    expect(((await refused.json()) as { error: string }).error).toContain("Today's token limit is used up");
    expect((await post("/api/runs", { source: "demo" })).status).toBe(201);

    // The count starts again at midnight.
    now = new Date(Date.now() + 86_400_000);
    expect((await state()).usage.tokens).toBe(0);
    expect((await post("/api/runs", request)).status).toBe(201);
  });

  it("gives a run only what is left of the day", async () => {
    const { post, url, shop } = await boot({ provider: () => new ScriptedProvider(shopScript()), envDailyTokens: 900 });
    const { events } = await finish(url, post, { source: "folder", folder: shop, title: "Add discount codes", testCommand: "node --test" });
    expect(events[0]).toMatchObject({ type: "run.started", limits: { maxTokens: 900 } });
    // The run is stopped by its own budget before the day's limit can be passed by more than one reply.
    expect(events.at(-1)).toMatchObject({ type: "run.finished", status: "failed" });
    expect((events.at(-1) as { reason?: string }).reason).toContain("budget");
  });

  it("holds when runs go side by side: a run still going keeps what it was given", async () => {
    const { post, shop } = await boot({ provider: () => new ScriptedProvider(shopScript()), envDailyTokens: 1_000_000 });
    const request = { source: "folder", folder: shop, title: "Add discount codes", testCommand: "node --test" };
    const first = (await (await post("/api/runs", request)).json()) as RunSummary;
    // The first run was given the whole day, so there is nothing to give a second one.
    expect((await post("/api/runs", request)).status).toBe(429);
    await post(`/api/runs/${first.id}/stop`, {});
  });

  it("holds when two runs are asked for in the same instant", async () => {
    const { post, state, shop } = await boot({ provider: () => new ScriptedProvider(shopScript()), envDailyTokens: 1_000_000 });
    const request = { source: "folder", folder: shop, title: "Add discount codes", testCommand: "node --test" };
    const answers = await Promise.all([post("/api/runs", request), post("/api/runs", request), post("/api/runs", request)]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 429, 429]);
    const started = (await answers.find((answer) => answer.status === 201)?.json()) as RunSummary;
    await post(`/api/runs/${started.id}/stop`, {});
    // A run that could not start gives back what it held: a folder that is not there is refused, and the day is whole again.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await state()).usage.limit).toBe(1_000_000);
  });

  it("gives back what a run held when the run ends or never gets going", async () => {
    const { post, url, shop } = await boot({ provider: () => new ScriptedProvider(shopScript()), envDailyTokens: 1_000_000, cloneFails: true });
    // The repository cannot be fetched, so this run is turned away after it was let in.
    const failed = await post("/api/runs", { source: "github", repo: "nobody/nothing", title: "Add discount codes" });
    expect(failed.status).toBe(400);
    // What it held is free again: the next run starts, and runs to its end.
    const next = (await (await post("/api/runs", { source: "folder", folder: shop, title: "Add discount codes", testCommand: "node --test" })).json()) as RunSummary;
    const heard = await listen(url, next.id, async (event) => {
      if (event.type === "approval.requested") await post(`/api/runs/${next.id}/approval`, { approved: true });
    });
    expect(heard.events.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    // And once it has ended, another may start.
    expect((await post("/api/runs", { source: "folder", folder: shop, title: "Add discount codes", testCommand: "node --test" })).status).toBe(201);
  });

  it("is a whole number of tokens, and the app's own setting wins over the one it was started with", async () => {
    const { post, state } = await boot({ envDailyTokens: 5000 });
    expect((await state()).usage.limit).toBe(5000);
    for (const bad of [-1, 1.5, "many", null]) expect((await post("/api/settings/limit", { dailyTokens: bad })).status, String(bad)).toBe(400);
    expect((await post("/api/settings/limit", { dailyTokens: 0 })).status).toBe(200);
    expect((await state()).usage.limit).toBe(0);
  });
});

describe("isolation", () => {
  it("says how commands are run, and starts nothing where they must be isolated and cannot be", async () => {
    const saved = process.env["PATH"];
    process.env["PATH"] = await mkdtemp(path.join(tmpdir(), "ensemble-empty-path-"));
    let sandbox: Sandbox;
    try {
      sandbox = await detectSandbox({ mode: "required" });
    } finally {
      process.env["PATH"] = saved;
    }
    const { post, state } = await boot({ sandbox });
    expect((await state()).sandbox).toMatchObject({ isolated: false, refuses: true });
    const refused = await post("/api/runs", { source: "demo" });
    expect(refused.status).toBe(503);
    expect(((await refused.json()) as { error: string }).error).toContain("must be isolated");
  });

  it("never hands the app's own folder to a team", async () => {
    const { post, dataDir, root } = await boot({ provider: () => new ScriptedProvider(shopScript()), keyCheck: () => 200 });
    await post("/api/settings/key", { key: KEY });
    await mkdir(path.join(dataDir, "runs"), { recursive: true });
    // The data folder itself, a folder inside it, and a folder that contains it.
    for (const folder of [dataDir, path.join(dataDir, "runs"), root]) {
      const refused = await post("/api/runs", { source: "folder", folder, title: "Read what is here" });
      expect(refused.status, folder).toBe(400);
      expect(((await refused.json()) as { error: string }).error, folder).toContain("this app's own data");
    }
  });

  it("keeps the saved key and other runs out of reach of a run's tests", async (context) => {
    // Kept next to the code: the temporary folder is emptied inside the sandbox whatever else is hidden, and
    // this is about the data folder being hidden because it is the data folder.
    const kept = await mkdtemp(path.join(process.cwd(), ".sandbox-test-"));
    context.onTestFinished(() => rm(kept, { recursive: true, force: true }));
    const { post, state, url, shop, dataDir, manager } = await boot({ provider: () => new ScriptedProvider(shopScript()), keyCheck: () => 200, dataDir: kept });
    if (!(await state()).sandbox.isolated) return context.skip();
    await post("/api/settings/key", { key: KEY });
    const earlier = await manager.import('{"type":"run.started","request":{"title":"earlier","body":""},"developers":1,"seq":1,"runId":"x","at":"2026-01-01T00:00:00.000Z"}\n');
    // The test command stands in for tests a model wrote: it goes looking before it runs them.
    const snoop = `cat ${dataDir}/settings.json; ls ${dataDir}/runs; cat /proc/[0-9]*/environ | tr '\\0' '\\n' | grep -c PATH; node --test`;
    const run = (await (await post("/api/runs", { source: "folder", folder: shop, title: "Add discount codes", testCommand: snoop })).json()) as RunSummary;
    const heard = await listen(url, run.id, async (event) => {
      if (event.type === "approval.requested") await post(`/api/runs/${run.id}/approval`, { approved: true });
    });
    const ran = heard.events.filter((e) => e.type === "command.ran");
    expect(ran.length).toBeGreaterThan(0);
    for (const event of ran) {
      expect(event.sandbox).toBe("bubblewrap");
      expect(event.outputTail).not.toContain(KEY);
      expect(event.outputTail).not.toContain(earlier.id);
      expect(event.outputTail).toContain(run.id);
    }
    expect(heard.events.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
  });
});

describe("the owner's password", () => {
  const PASSWORD = "correct horse battery";
  /** A browser: it sends the page's token, and keeps whatever cookie it is given. */
  const browser = (url: string, token: string) => {
    let jar = "";
    const keep = (response: Response): Response => {
      const set = response.headers.get("set-cookie");
      if (set !== null) jar = set.includes("Max-Age=0") ? "" : (set.split(";")[0] ?? "");
      return response;
    };
    const headers = (): Record<string, string> => ({ "content-type": "application/json", "x-ensemble-token": token, ...(jar === "" ? {} : { cookie: jar }) });
    return {
      post: async (route: string, body: unknown) => keep(await fetch(`${url}${route}`, { method: "POST", headers: headers(), body: JSON.stringify(body) })),
      get: async (route: string) => keep(await fetch(`${url}${route}`, { headers: headers() })),
      cookie: () => jar,
    };
  };
  const whoami = async (b: ReturnType<typeof browser>) => (await (await b.get("/api/session")).json()) as { required: boolean; configured: boolean; signedIn: boolean };

  it("is not asked for on this computer, where only this computer can reach the app", async () => {
    const { get, post } = await boot();
    expect(await (await get("/api/session")).json()).toEqual({ required: false, configured: false, signedIn: true });
    expect((await get("/api/state")).status).toBe(200);
    expect((await post("/api/session/setup", { password: PASSWORD })).status).toBe(404);
  });

  it("must be chosen before anything else can be done, by the first person to open the app", async () => {
    const { url, dataDir } = await boot({ signIn: true, web: true });
    const me = browser(url, server?.token ?? "");
    expect(await whoami(me)).toEqual({ required: true, configured: false, signedIn: false });
    // The page itself loads, so there is somewhere to type the password. Nothing behind it answers.
    expect((await me.get("/")).status).toBe(200);
    for (const route of ["/api/state", "/api/runs", "/api/models", "/api/runs/anything/stream"]) expect((await me.get(route)).status, route).toBe(401);
    expect((await me.post("/api/runs", { source: "demo" })).status).toBe(401);
    expect((await me.post("/api/settings/key", { key: KEY })).status).toBe(401);

    expect((await me.post("/api/session/setup", { password: "too short" })).status).toBe(400);
    const chosen = await me.post("/api/session/setup", { password: PASSWORD });
    expect(chosen.status).toBe(200);
    const set = chosen.headers.get("set-cookie") ?? "";
    expect(set).toMatch(/^ensemble_session=[A-Za-z0-9_-]{40,}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000$/);
    expect(await whoami(me)).toEqual({ required: true, configured: true, signedIn: true });
    expect((await me.get("/api/state")).status).toBe(200);
    expect((await me.post("/api/runs", { source: "demo" })).status).toBe(201);

    // What is kept signs nobody in: not the password, and not the cookie.
    const kept = await readFile(path.join(dataDir, "owner.json"), "utf8");
    expect(kept).not.toContain(PASSWORD);
    expect(kept).not.toContain(me.cookie().split("=")[1]);
    expect((await stat(path.join(dataDir, "owner.json"))).mode & 0o777).toBe(0o600);

    // Nobody can choose it a second time.
    const other = browser(url, server?.token ?? "");
    expect((await other.post("/api/session/setup", { password: "another password entirely" })).status).toBe(409);
    expect((await other.get("/api/state")).status).toBe(401);
  });

  it("signs a browser in and out, and a made-up cookie gets nowhere", async () => {
    const { url } = await boot({ signIn: true });
    const first = browser(url, server?.token ?? "");
    await first.post("/api/session/setup", { password: PASSWORD });
    const phone = browser(url, server?.token ?? "");
    const wrong = await phone.post("/api/session", { password: "not the password" });
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get("set-cookie")).toBeNull();
    expect((await phone.post("/api/session", { password: PASSWORD })).status).toBe(200);
    expect((await phone.get("/api/state")).status).toBe(200);

    const forged = await fetch(`${url}/api/state`, { headers: { cookie: "ensemble_session=" + "A".repeat(43) } });
    expect(forged.status).toBe(401);

    expect((await phone.post("/api/session/end", {})).status).toBe(200);
    expect(phone.cookie()).toBe("");
    expect((await phone.get("/api/state")).status).toBe(401);
    // The other browser is still in.
    expect((await first.get("/api/state")).status).toBe(200);
  });

  it("cannot be tried from another site, or without the page", async () => {
    const { url } = await boot({ signIn: true });
    const noPage = await fetch(`${url}/api/session/setup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
    expect(noPage.status).toBe(403);
    const elsewhere = await fetch(`${url}/api/session/setup`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-ensemble-token": server?.token ?? "", origin: "https://elsewhere.example" },
      body: JSON.stringify({ password: PASSWORD }),
    });
    expect(elsewhere.status).toBe(403);
    expect(await whoami(browser(url, server?.token ?? ""))).toMatchObject({ configured: false });
  });

  it("locks after five wrong passwords in a row, for longer each time, and the right one does not get in early", async () => {
    let now = Date.parse("2026-11-10T12:00:00Z");
    const { url } = await boot({ signIn: true, ownerNow: () => now });
    const owner = browser(url, server?.token ?? "");
    await owner.post("/api/session/setup", { password: PASSWORD });
    const guesser = browser(url, server?.token ?? "");
    // Five at once: they are checked one after another, so the count cannot be outrun.
    const guesses = await Promise.all([1, 2, 3, 4, 5].map((n) => guesser.post("/api/session", { password: `wrong guess ${n}` })));
    expect(guesses.map((g) => g.status)).toEqual([401, 401, 401, 401, 401]);
    const locked = await guesser.post("/api/session", { password: PASSWORD });
    expect(locked.status).toBe(429);
    expect(((await locked.json()) as { error: string }).error).toContain("Try again in 30 seconds");
    now += 31_000;
    // One more miss doubles the wait.
    expect((await guesser.post("/api/session", { password: "wrong again" })).status).toBe(401);
    expect(((await (await guesser.post("/api/session", { password: PASSWORD })).json()) as { error: string }).error).toContain("Try again in 60 seconds");
    now += 61_000;
    expect((await guesser.post("/api/session", { password: PASSWORD })).status).toBe(200);
    // The browser that was already in was never put out.
    expect((await owner.get("/api/state")).status).toBe(200);
  }, 30_000);

  it("keeps a browser signed in across a restart, for thirty days", async () => {
    let now = Date.parse("2026-11-10T12:00:00Z");
    const { url, dataDir } = await boot({ signIn: true, ownerNow: () => now });
    const me = browser(url, server?.token ?? "");
    await me.post("/api/session/setup", { password: PASSWORD });
    const token = me.cookie().split("=")[1] ?? "";
    const restarted = await Owner.open(dataDir, { now: () => now });
    expect(restarted.configured).toBe(true);
    expect(restarted.check(token)).toBe(true);
    now += 29 * 86_400_000;
    expect(restarted.check(token)).toBe(true);
    expect((await me.get("/api/state")).status).toBe(200);
    now += 2 * 86_400_000;
    expect(restarted.check(token)).toBe(false);
    expect((await me.get("/api/state")).status).toBe(401);
  });

  it("can be changed by someone who knows it, which signs every other browser out", async () => {
    const { url } = await boot({ signIn: true });
    const laptop = browser(url, server?.token ?? "");
    await laptop.post("/api/session/setup", { password: PASSWORD });
    const phone = browser(url, server?.token ?? "");
    await phone.post("/api/session", { password: PASSWORD });

    expect((await laptop.post("/api/session/password", { current: "not it at all", next: "a brand new password" })).status).toBe(401);
    expect((await laptop.post("/api/session/password", { current: PASSWORD, next: "short" })).status).toBe(400);
    expect((await browser(url, server?.token ?? "").post("/api/session/password", { current: PASSWORD, next: "a brand new password" })).status).toBe(401);
    expect((await laptop.post("/api/session/password", { current: PASSWORD, next: "a brand new password" })).status).toBe(200);

    expect((await laptop.get("/api/state")).status).toBe(200);
    expect((await phone.get("/api/state")).status).toBe(401);
    expect((await phone.post("/api/session", { password: PASSWORD })).status).toBe(401);
    expect((await phone.post("/api/session", { password: "a brand new password" })).status).toBe(200);
  });

  it("can be reset on the machine itself by an owner who is locked out", async () => {
    const { url, dataDir } = await boot({ signIn: true });
    const me = browser(url, server?.token ?? "");
    await me.post("/api/session/setup", { password: PASSWORD });
    expect(await Owner.reset(dataDir)).toBe(true);
    expect(await Owner.reset(dataDir)).toBe(false);
    const fresh = await Owner.open(dataDir);
    expect(fresh.configured).toBe(false);
    expect(fresh.check(me.cookie().split("=")[1])).toBe(false);
  });

  it("is always asked for when the app listens beyond this computer", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ensemble-listen-"));
    const manager = new RunManager({ dataDir: dir });
    // 100.64.0.1 is not an address of this machine, so the server never gets as far as listening: the point is
    // that without somewhere to keep a password it refuses before it tries.
    await expect(startUiServer({ manager, listen: "100.64.0.1" })).rejects.toThrow(/needs the owner's password/);
    await expect(startUiServer({ manager, listen: "100.64.0.1", owner: await Owner.open(dir) })).rejects.not.toThrow(/needs the owner's password/);
  });
});
