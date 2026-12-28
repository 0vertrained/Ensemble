import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ScriptedProvider, detectSandbox, type RunEvent, type Sandbox } from "@ensemble/core";
import { CART, CART_TEST, shopScript } from "../../core/test/shop.js";
import { ModelAccess, OllamaAccount, Owner, RunManager, SettingsStore, isPrivateListenAddress, readCommit, startUiServer, type RunSummary, type UiServer } from "../src/index.js";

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
  /** OLLAMA_API_KEY and what the model account then reports about itself. */
  envDailyUsd?: number;
  usage?: () => unknown;
  balance?: () => unknown;
  /** The least time between reads of the account. Reads are never held back when left out. */
  accountRefreshMs?: number;
  accountNow?: () => Date;
  watchMs?: number;
  /** The commit the app was built from, as the command that starts it reads it. */
  commit?: string;
  /** The models the account lists. */
  models?: string[];
}

interface Spend {
  limitUsd: number;
  todayUsd?: number;
  included?: { leftUsd: number; ofUsd: number; until: string };
  purchasedUsd?: number;
  legacy?: { sessionLeftPercent: number; weeklyLeftPercent: number };
  problem?: string;
}

interface State {
  spend: Spend | null;
  canRunModels: boolean;
  key: { source: string; hint: string; canChange: boolean };
  sandbox: { isolated: boolean; refuses: boolean; detail: string };
  usage: { tokens: number; limit: number; resetsAt: string };
  version: { commit: string | null; since: string };
  boostModel: string | null;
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
  /** Every address the model service was asked for, in order. */
  const asked: string[] = [];
  const access = new ModelAccess({
    store: await SettingsStore.open(dataDir),
    ...(options.envKey === undefined ? {} : { envKey: options.envKey }),
    ...(options.envDailyTokens === undefined ? {} : { envDailyTokens: options.envDailyTokens }),
    ...(options.envDailyUsd === undefined ? {} : { envDailyUsd: options.envDailyUsd }),
    accountRefreshMs: options.accountRefreshMs ?? 0,
    ...(options.accountNow === undefined ? {} : { now: options.accountNow }),
    fetch: (async (url: unknown, init?: { headers?: Record<string, string> }) => {
      const key = (init?.headers?.["Authorization"] ?? "").replace("Bearer ", "");
      const route = new URL(String(url)).pathname;
      asked.push(route);
      const reply = (body: unknown): Response => (body instanceof Error ? Promise.reject(body) : typeof body === "number" ? new Response("{}", { status: body }) : Response.json(body)) as Response;
      if (route === "/api/usage") return reply(options.usage?.() ?? { buckets: [] });
      if (route === "/api/tags") return reply({ models: (options.models ?? []).map((name) => ({ name })) });
      // The balance is both the key check and half of the account's figures.
      checked.push(key);
      const answer = (options.keyCheck ?? (() => 200))(key);
      if (answer instanceof Error) throw answer;
      if (answer !== 200) return new Response("{}", { status: answer });
      return reply(options.balance?.() ?? { included: { balance_usd: 58.1, allowance_usd: 60, period: { from: "2026-11-03T00:00:00Z", until: "2026-12-03T00:00:00Z" } }, purchased: { balance_usd: 0 } });
    }) as unknown as typeof fetch,
  });
  const provider = options.provider;
  const manager = new RunManager({
    dataDir,
    samples: { shop },
    demoPace: { chunkChars: 400, delayMs: 0 },
    dailyTokens: () => access.dailyTokens,
    dailyUsd: () => access.dailyUsd,
    boostModel: () => access.boostModel,
    account: access.account,
    ...(options.watchMs === undefined ? {} : { watchMs: options.watchMs }),
    // Scripted replies stand in for the model, but only once a key is known, as with the real one.
    ...(provider === undefined ? {} : { provider: () => (options.keyCheck === undefined ? provider() : (access.provider(), provider())) }),
    ...(options.sandbox === undefined ? {} : { sandbox: options.sandbox }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.cloneFails === true ? { cloneUrl: () => path.join(root, "no-such-repository") } : {}),
  });
  const owner = options.signIn === true ? await Owner.open(dataDir, options.ownerNow === undefined ? {} : { now: options.ownerNow }) : undefined;
  server = await startUiServer({
    manager,
    access,
    ...(options.web === true ? { webRoot } : {}),
    ...(owner === undefined ? { requireSignIn: false } : { owner }),
    ...(options.commit === undefined ? {} : { commit: options.commit }),
  });
  const post = (route: string, body: unknown, headers: Record<string, string> = { "x-ensemble-token": server?.token ?? "" }) =>
    fetch(`${server?.url}${route}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const get = (route: string) => fetch(`${server?.url}${route}`);
  const state = async (): Promise<State> => (await (await get("/api/state")).json()) as State;
  return { root, shop, manager, post, get, state, checked, asked, dataDir, url: server.url };
}

interface Heard {
  events: RunEvent[];
  /** The writing as a page would be showing it at the end. */
  text: string;
  /** Every piece of writing that was sent, in order, with "<again>" where a reply started over. */
  pieces: string[];
  caughtUpAfter: number;
}

/** Read a run's stream until it ends. `onEvent` can act on the run while it is going. */
async function listen(url: string, id: string, onEvent?: (event: RunEvent) => void | Promise<void>): Promise<Heard> {
  const response = await fetch(`${url}/api/runs/${id}/stream`);
  const heard: Heard = { events: [], text: "", pieces: [], caughtUpAfter: -1 };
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
      } else if (name === "text") {
        const piece = JSON.parse(data) as { chunk: string; restart?: boolean };
        heard.pieces.push(piece.restart === true ? "<again>" : piece.chunk);
        heard.text = piece.restart === true ? "" : heard.text + piece.chunk;
      }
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
    // The scripted team can do everything it is asked, and the summary says so with a nought.
    expect(after).toMatchObject({ status: "succeeded", live: false, cannotDo: 0 });
    // A viewer that arrives late gets the whole run, then the end.
    const late = await listen(url, run.id);
    expect(late.events).toHaveLength(heard.events.length);
    expect(late.caughtUpAfter).toBe(heard.events.length);
    const list = (await (await get("/api/runs")).json()) as { runs: RunSummary[] };
    expect(list.runs.map((r) => r.id)).toEqual([run.id]);
  });

  it("tells an open page when a reply starts over", async () => {
    // The first reply breaks off after a few words and is asked for again, as a lost connection would have it.
    class BreaksOffOnce extends ScriptedProvider {
      private brokeOff = false;
      override async complete(request: Parameters<ScriptedProvider["complete"]>[0]): ReturnType<ScriptedProvider["complete"]> {
        if (!this.brokeOff) {
          this.brokeOff = true;
          request.onText?.("half a re");
          request.onRestart?.();
          request.onText?.("the whole reply");
        }
        return super.complete(request);
      }
    }
    const { post, url, shop } = await boot({ provider: () => new BreaksOffOnce(shopScript()) });
    const run = (await (await post("/api/runs", { source: "folder", folder: shop, title: "Add discount codes", body: "SAVE10 takes 10% off.", testCommand: "node --test" })).json()) as RunSummary;
    const heard = await listen(url, run.id, async (event) => {
      if (event.type === "approval.requested") await post(`/api/runs/${run.id}/approval`, { approved: true });
    });

    expect(heard.events.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    expect(heard.pieces).toEqual(["half a re", "<again>", "the whole reply"]);
    expect(heard.text).toBe("the whole reply");
    // Like the writing itself, it is for watching: none of it is in the run's record.
    expect(heard.events.some((e) => JSON.stringify(e).includes("half a re"))).toBe(false);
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

  it("stops a run that is waiting for an answer to its plan", async () => {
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
    server = await startUiServer({ requireSignIn: false, manager });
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
    // Such a name is how other devices reach the app, so the password stays on.
    const allowHosts = ["Ensemble.tail1234.ts.net"];
    await expect(startUiServer({ manager, allowHosts, requireSignIn: false })).rejects.toThrow(/cannot be switched off/);
    const owner = await Owner.open(path.join(root, "data"));
    const cookie = `ensemble_session=${await owner.choose("a long enough password")}`;
    server = await startUiServer({ manager, allowHosts, owner });
    const port = Number(new URL(server.url).port);
    const ask = (host: string, method = "GET", headers: Record<string, string> = {}) =>
      new Promise<number>((resolve) => {
        httpRequest({ host: "127.0.0.1", port, path: "/api/runs", method, headers: { host, cookie, ...headers } }, (res) => resolve(res.statusCode ?? 0)).end(method === "POST" ? "{}" : undefined);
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
    // Checked once, with the key that was pasted, before it was kept.
    expect(checked[0]).toBe(KEY);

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
    const again = new ModelAccess({ store: await SettingsStore.open(first.dataDir) });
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
    // A system with no sandbox at all, told to run nothing it cannot isolate.
    const sandbox = await detectSandbox({ mode: "required", platform: "win32" });
    const { post, state } = await boot({ sandbox });
    expect((await state()).sandbox).toMatchObject({ isolated: false, refuses: true });
    const refused = await post("/api/runs", { source: "demo" });
    expect(refused.status).toBe(503);
    expect(((await refused.json()) as { error: string }).error).toContain("must be isolated");
  });

  it("runs the demo and nothing else where commands cannot be isolated and nobody has said what then", async () => {
    const sandbox = await detectSandbox({ mode: "required", platform: "win32", unasked: true });
    const { post, state, shop } = await boot({ sandbox, provider: () => new ScriptedProvider(shopScript()), keyCheck: () => 200 });
    await post("/api/settings/key", { key: KEY });
    expect((await state()).sandbox).toMatchObject({ isolated: false, refuses: true, detail: expect.stringContaining("Only the demo can run") });
    // A project's commands were written by a model. Running them as this account is something to ask for.
    const refused = await post("/api/runs", { source: "folder", folder: shop, title: "Add discount codes" });
    expect(refused.status).toBe(503);
    expect(((await refused.json()) as { error: string }).error).toContain("ENSEMBLE_SANDBOX=auto");
    expect((await post("/api/runs", { source: "demo" })).status).toBe(201);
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
    const kind = (await manager.sandbox()).status.kind;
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
      expect(event.sandbox).toBe(kind);
      expect(event.outputTail).not.toContain(KEY);
      expect(event.outputTail).not.toContain(earlier.id);
      // On Linux the runs folder shows only this run. On macOS it cannot be listed at all.
      if (process.platform === "linux") expect(event.outputTail).toContain(run.id);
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

  it("is asked for on this computer too, unless it is switched off here", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ensemble-here-"));
    const manager = new RunManager({ dataDir: dir });
    // What a project runs to install itself has the network, so it can reach whatever listens on this computer.
    server = await startUiServer({ manager, owner: await Owner.open(dir) });
    const installer = browser(server.url, server.token);
    expect(await whoami(installer)).toEqual({ required: true, configured: false, signedIn: false });
    expect((await installer.get("/api/state")).status).toBe(401);
    expect((await installer.post("/api/runs", { source: "demo" })).status).toBe(401);

    await server.close();
    const { get, post } = await boot();
    expect(await (await get("/api/session")).json()).toEqual({ required: false, configured: false, signedIn: true });
    expect((await get("/api/state")).status).toBe(200);
    expect((await post("/api/session/setup", { password: PASSWORD })).status).toBe(404);
  });

  it("can be waited for, so that nothing starts by itself before it is chosen", async () => {
    const owner = await Owner.open(await mkdtemp(path.join(tmpdir(), "ensemble-first-")));
    let started = 0;
    const waiting = owner.whenChosen().then(() => (started += 1));
    await expect(owner.choose("too short")).rejects.toThrow(/at least/);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(started).toBe(0);
    await owner.choose(PASSWORD);
    await waiting;
    expect(started).toBe(1);
    // Where there is one already, there is nothing to wait for.
    await owner.whenChosen();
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
    await expect(startUiServer({ manager, listen: "100.64.0.1" })).rejects.toThrow(/without a place to keep one/);
    await expect(startUiServer({ manager, listen: "100.64.0.1", owner: await Owner.open(dir) })).rejects.not.toThrow(/without a place to keep one/);
    await expect(startUiServer({ manager, listen: "100.64.0.1", owner: await Owner.open(dir), requireSignIn: false })).rejects.toThrow(/cannot be switched off/);
  });
});

describe("what the model account has spent", () => {
  // Noon, so that "today" does not depend on when the tests happen to run.
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  const hour = (offset: number, usd: number) => ({
    from: new Date(noon.getTime() + offset * 3_600_000).toISOString(),
    until: new Date(noon.getTime() + (offset + 1) * 3_600_000).toISOString(),
    request_count: 3,
    usage_usd: usd,
    input_tokens: 1000,
    cached_input_tokens: 0,
    output_tokens: 100,
  });
  // Two hours of this morning and one of last night: only this morning's count as today.
  const usage = (today: number) => ({ range: "24h", granularity: "hour", totals: {}, buckets: [hour(-20, 4), hour(-3, today / 2), hour(-1, today / 2)] });
  const request = (shop: string) => ({ source: "folder", folder: shop, title: "Add discount codes", testCommand: "node --test" });

  it("is read from the model service, in dollars, and shown beside what is left", async () => {
    const { state, asked } = await boot({ envKey: "sk-from-the-environment", envDailyUsd: 5, usage: () => usage(1.5), accountNow: () => noon });
    expect((await state()).spend).toMatchObject({
      limitUsd: 5,
      todayUsd: 1.5,
      included: { leftUsd: 58.1, ofUsd: 60, until: "2026-12-03T00:00:00Z" },
      purchasedUsd: 0,
    });
    expect(asked).toEqual(expect.arrayContaining(["/api/usage", "/api/balance"]));
  });

  it("is asked for at most once a minute, however often the page is opened", async () => {
    let now = noon.getTime();
    const { state, asked } = await boot({ envKey: "sk-from-the-environment", usage: () => usage(1), accountNow: () => new Date(now), accountRefreshMs: 60_000 });
    for (let i = 0; i < 8; i += 1) await state();
    expect(asked).toEqual(expect.arrayContaining(["/api/usage", "/api/balance"]));
    expect(asked).toHaveLength(2);
    now += 61_000;
    await state();
    // The page gets the kept figures at once; the new ones are fetched behind it.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asked).toHaveLength(4);
  });

  it("is asked once and then left alone where the model service keeps no accounts, such as Ollama on this machine", async () => {
    const { post, state, asked, shop } = await boot({ provider: () => new ScriptedProvider(shopScript()), envKey: "sk-for-a-local-server", envDailyUsd: 5, usage: () => 404, keyCheck: () => 404 });
    expect((await state()).spend).toBeNull();
    const calls = asked.length;
    for (let i = 0; i < 5; i += 1) await state();
    expect(asked).toHaveLength(calls);
    // A dollar limit means nothing there, and does not get in the way.
    expect((await post("/api/runs", request(shop))).status).toBe(201);
  });

  it("reads today's spending again for a limit check after fifteen seconds, and what is left only every minute", async () => {
    let now = noon.getTime();
    const asked: string[] = [];
    let spent = 1;
    const account = new OllamaAccount({
      base: () => "https://ollama.test",
      key: () => "sk-a-key",
      now: () => new Date(now),
      fetch: (async (url: unknown) => {
        const route = new URL(String(url)).pathname;
        asked.push(route);
        return Response.json(route === "/api/usage" ? usage(spent) : { included: { balance_usd: 50, allowance_usd: 60, period: { until: "2026-12-03T00:00:00Z" } }, purchased: { balance_usd: 0 } });
      }) as unknown as typeof fetch,
    });
    expect((await account.read({ fresh: true }))?.view).toMatchObject({ todayUsd: 1, included: { leftUsd: 50 } });
    expect(asked.sort()).toEqual(["/api/balance", "/api/usage"]);

    // Five seconds on, the kept figure is new enough even for a limit check.
    spent = 2;
    now += 5_000;
    expect((await account.read({ fresh: true }))?.view?.todayUsd).toBe(1);
    expect(asked).toHaveLength(2);

    // Sixteen seconds on, a limit check reads it again; a page would not have.
    now += 11_000;
    expect((await account.read())?.view?.todayUsd).toBe(1);
    expect(asked).toHaveLength(2);
    expect((await account.read({ fresh: true }))?.view?.todayUsd).toBe(2);
    expect(asked).toEqual(["/api/balance", "/api/usage", "/api/usage"].sort());

    // In the worst minute that is four reads of one and one of the other: half of what the service allows.
    for (let i = 0; i < 40; i += 1) {
      now += 1_500;
      await account.read({ fresh: true });
    }
    expect(asked.filter((route) => route === "/api/usage").length).toBeLessThanOrEqual(2 + 5);
    expect(asked.filter((route) => route === "/api/balance").length).toBeLessThanOrEqual(1 + 2);
  });

  it("is not asked for without a key", async () => {
    const { state, asked } = await boot();
    expect((await state()).spend).toBeNull();
    expect(asked).toEqual([]);
  });

  it("refuses a new run once the day's dollars are used, and lets the demo through", async () => {
    let spent = 4.2;
    const { post, state, shop } = await boot({ provider: () => new ScriptedProvider(shopScript()), envKey: "sk-from-the-environment", envDailyUsd: 5, usage: () => usage(spent), accountNow: () => noon });
    const first = await post("/api/runs", request(shop));
    expect(first.status).toBe(201);
    await post(`/api/runs/${((await first.json()) as RunSummary).id}/stop`, {});

    spent = 5.01;
    const refused = await post("/api/runs", request(shop));
    expect(refused.status).toBe(429);
    expect(((await refused.json()) as { error: string }).error).toContain("Ollama reports $5.01 used today, and the limit is $5.00");
    expect((await post("/api/runs", { source: "demo" })).status).toBe(201);

    // Raising the limit in Settings lets runs start again.
    expect((await post("/api/settings/limit", { dailyUsd: 10 })).status).toBe(200);
    expect((await state()).spend?.limitUsd).toBe(10);
    expect((await post("/api/runs", request(shop))).status).toBe(201);
  });

  it("stops the runs that are going when the limit is reached", async () => {
    let spent = 1;
    const { post, url, shop } = await boot({
      // Replies arrive a little at a time, as a real model's do, so the run is still going when the limit is passed.
      provider: () => new ScriptedProvider(shopScript(), { chunkChars: 40, delayMs: 4 }),
      envKey: "sk-from-the-environment",
      envDailyUsd: 5,
      usage: () => usage(spent),
      accountNow: () => noon,
      watchMs: 40,
    });
    // One run is waiting for its plan to be signed when the account passes the limit, spent from anywhere.
    const waiting = (await (await post("/api/runs", request(shop))).json()) as RunSummary;
    // Another has its plan signed and is at work.
    const working = (await (await post("/api/runs", request(shop))).json()) as RunSummary;
    const [atThePlan, atWork] = await Promise.all([
      listen(url, waiting.id, () => undefined),
      listen(url, working.id, async (event) => {
        if (event.type === "approval.requested") await post(`/api/runs/${working.id}/approval`, { approved: true });
        if (event.type === "approval.resolved") spent = 6;
      }),
    ]);
    // Stopping is not an answer to the plan: both runs end stopped, and either can be continued another day.
    expect(atThePlan.events.at(-1)).toMatchObject({ type: "run.finished", status: "failed", reason: "stopped: today's spending limit was reached" });
    expect(atThePlan.events.some((e) => e.type === "approval.resolved")).toBe(false);
    expect(atWork.events.at(-1)).toMatchObject({ type: "run.finished", status: "failed", reason: "stopped: today's spending limit was reached" });
    // And nothing new starts.
    expect((await post("/api/runs", request(shop))).status).toBe(429);
  }, 30_000);

  it("starts nothing while a limit is set and the figures cannot be read", async () => {
    const { post, state, shop } = await boot({ provider: () => new ScriptedProvider(shopScript()), envKey: "sk-from-the-environment", envDailyUsd: 5, usage: () => 503 });
    const refused = await post("/api/runs", request(shop));
    expect(refused.status).toBe(503);
    expect(((await refused.json()) as { error: string }).error).toContain("Today's spending cannot be checked");
    expect((await state()).spend).toMatchObject({ limitUsd: 5, problem: expect.stringContaining("could not be read") });
    // With no dollar limit there is nothing to check, so the same account can run.
    expect((await post("/api/settings/limit", { dailyUsd: 0 })).status).toBe(200);
    expect((await post("/api/runs", request(shop))).status).toBe(201);
  });

  it("leaves an older plan, which is not billed in dollars, to that plan's own limits", async () => {
    const legacy = { included: { session: { remaining_percent: 75, resets_at: "2026-11-11T07:00:00Z" }, weekly: { remaining_percent: 40, resets_at: "2026-11-15T00:00:00Z" } }, purchased: { balance_usd: 0 } };
    const { post, state, shop } = await boot({ provider: () => new ScriptedProvider(shopScript()), envKey: "sk-from-the-environment", envDailyUsd: 0.01, usage: () => usage(0), balance: () => legacy, accountNow: () => noon });
    expect((await state()).spend).toMatchObject({ legacy: { sessionLeftPercent: 75, weeklyLeftPercent: 40 } });
    expect((await state()).spend?.included).toBeUndefined();
    expect((await post("/api/runs", request(shop))).status).toBe(201);
  });

  it("takes dollars and tokens together, and changes neither when one is wrong", async () => {
    const { post, state } = await boot({ envKey: "sk-from-the-environment", envDailyTokens: 1000, envDailyUsd: 3 });
    for (const bad of [{ dailyUsd: -1 }, { dailyUsd: "five" }, { dailyUsd: 7, dailyTokens: 1.5 }, { dailyUsd: Number.NaN, dailyTokens: 5000 }, {}]) {
      expect((await post("/api/settings/limit", bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect(await state()).toMatchObject({ spend: { limitUsd: 3 }, usage: { limit: 1000 } });
    expect((await post("/api/settings/limit", { dailyUsd: 2.499, dailyTokens: 5000 })).status).toBe(200);
    expect(await state()).toMatchObject({ spend: { limitUsd: 2.5 }, usage: { limit: 5000 } });
  });
});

describe("which version is running", () => {
  const first = "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const second = "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

  /** A folder with the files git would keep in it, and nothing else. */
  async function checkout(files: Record<string, string>): Promise<string> {
    const root = await mkdtemp(path.join(tmpdir(), "ensemble-version-"));
    for (const [file, text] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(root, ".git", file)), { recursive: true });
      await writeFile(path.join(root, ".git", file), text, "utf8");
    }
    return root;
  }

  it("reads the commit of the branch that is checked out, without running git", async () => {
    const root = await checkout({ HEAD: "ref: refs/heads/main\n", "refs/heads/main": `${first}\n` });
    expect(await readCommit(root)).toBe("1111111");
    // An update moves the branch on, and the next start reads the new commit.
    await writeFile(path.join(root, ".git/refs/heads/main"), `${second}\n`, "utf8");
    expect(await readCommit(root)).toBe("2222222");
  });

  it("finds the commit where git has gathered its branches into one file", async () => {
    const root = await checkout({ HEAD: "ref: refs/heads/main\n", "packed-refs": `# pack-refs with: peeled fully-peeled sorted\n${second} refs/heads/other\n${first} refs/heads/main\n` });
    expect(await readCommit(root)).toBe("1111111");
  });

  it("reads a checkout of one commit rather than of a branch", async () => {
    expect(await readCommit(await checkout({ HEAD: `${second}\n` }))).toBe("2222222");
  });

  it("gives nothing where there is no checkout, or one it cannot make sense of", async () => {
    expect(await readCommit(await mkdtemp(path.join(tmpdir(), "ensemble-version-")))).toBeUndefined();
    expect(await readCommit(await checkout({ HEAD: "ref: refs/heads/main\n" }))).toBeUndefined();
    expect(await readCommit(await checkout({ HEAD: "ref: refs/heads/../../../etc/hostname\n" }))).toBeUndefined();
    expect(await readCommit(await checkout({ HEAD: "ref: refs/heads/main\n", "refs/heads/main": "not a commit\n" }))).toBeUndefined();
  });

  it("tells a page the version and when the server started", async () => {
    const before = Date.now();
    const { state } = await boot({ commit: "1111111" });
    const { version } = await state();
    expect(version.commit).toBe("1111111");
    expect(Date.parse(version.since)).toBeGreaterThanOrEqual(before - 1000);
    expect(Date.parse(version.since)).toBeLessThanOrEqual(Date.now());
  });

  it("says so plainly when the version is not known", async () => {
    const { state } = await boot();
    expect((await state()).version.commit).toBeNull();
  });
});

describe("reaching into a run from the monitor", () => {
  /** Starts a real run on the shop and holds it at the plan, where it waits for as long as the test needs. */
  async function atThePlan(options: BootOptions = {}) {
    const booted = await boot({ provider: () => new ScriptedProvider(shopScript()), ...options });
    const run = (await (await booted.post("/api/runs", { source: "folder", folder: booted.shop, title: "Add discount codes", body: "SAVE10 takes 10% off.", testCommand: "node --test" })).json()) as RunSummary;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let reached: () => void = () => {};
    const waiting = new Promise<void>((resolve) => (reached = resolve));
    const heard = listen(booted.url, run.id, async (event) => {
      if (event.type !== "approval.requested") return;
      reached();
      await held;
      await booted.post(`/api/runs/${run.id}/approval`, { approved: true });
    });
    await waiting;
    const to = (agent: string, action: string, body: unknown = {}) => booted.post(`/api/runs/${run.id}/agents/${agent}/${action}`, body);
    return { ...booted, run, to, finish: async () => (release(), heard) };
  }

  it("pauses, nudges, messages and resumes an agent, and the run's log shows each", async () => {
    const { to, finish } = await atThePlan();

    expect((await to("qa", "pause")).status).toBe(200);
    const nudged = (await (await to("qa", "nudge")).json()) as { report: string };
    expect(nudged.report).toBe("paused, idle: nothing is being asked of it");
    const told = (await (await to("developer-1", "message", { text: "  keep the old\nfunction <b>names</b> " })).json()) as { note: string };
    expect(told.note).toBe("keep the old function b names /b");
    expect((await to("qa", "resume")).status).toBe(200);

    const heard = await finish();
    expect(heard.events.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    expect(heard.events.filter((e) => e.type.startsWith("operator.")).map((e) => `${e.type} ${(e as { agent: string }).agent}`)).toEqual([
      "operator.paused qa",
      "operator.nudged qa",
      "operator.message developer-1",
      "operator.resumed qa",
    ]);
    // The log is the record: when it was done is on each line.
    expect(heard.events.filter((e) => e.type.startsWith("operator.")).every((e) => !Number.isNaN(Date.parse(e.at)))).toBe(true);
  });

  it("boosts an agent only once a heavier model has been chosen, and to that model", async () => {
    const { to, post, state, finish } = await atThePlan();

    const refused = await to("developer-1", "boost");
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toMatch(/No heavier model has been chosen/);

    expect((await post("/api/settings/boost", { model: " kimi-k3.1-pro " })).status).toBe(200);
    expect((await state()).boostModel).toBe("kimi-k3.1-pro");
    expect(await (await to("developer-1", "boost")).json()).toEqual({ ok: true, model: "kimi-k3.1-pro" });
    // QA is boosted and put back before it has been asked for anything.
    expect((await to("qa", "boost")).status).toBe(200);
    expect((await to("qa", "unboost")).status).toBe(200);

    const heard = await finish();
    expect(heard.events.filter((e) => e.type === "operator.boosted")).toMatchObject([
      { agent: "developer-1", model: "kimi-k3.1-pro" },
      { agent: "qa", model: "kimi-k3.1-pro" },
    ]);
    expect(heard.events.filter((e) => e.type === "operator.unboosted")).toMatchObject([{ agent: "qa" }]);
    // The replies of the agent that stayed boosted came from the heavier model, and the log says so.
    const modelsOf = (agent: string) => [...new Set(heard.events.flatMap((e) => (e.type === "model.responded" && e.agent === agent ? [e.model] : [])))];
    expect(modelsOf("developer-1")).toEqual(["kimi-k3.1-pro"]);
    expect(modelsOf("qa")).toHaveLength(1);
    expect(modelsOf("qa")).not.toContain("kimi-k3.1-pro");
    expect(modelsOf("reviewer")).not.toContain("kimi-k3.1-pro");

    // Emptying the setting takes the choice away again.
    expect((await post("/api/settings/boost", { model: "" })).status).toBe(200);
    expect((await state()).boostModel).toBeNull();
  });

  it("turns down a boost model the account does not list, and a name that is not one", async () => {
    const { post, state } = await boot({ keyCheck: () => 200, models: ["gemma4:31b", "glm-5.3"] });
    expect((await post("/api/settings/key", { key: "sk-good-key-0123456789ABCD" })).status).toBe(200);

    const wrong = await post("/api/settings/boost", { model: "glm-9" });
    expect(wrong.status).toBe(400);
    expect(((await wrong.json()) as { error: string }).error).toBe("The model service does not list a model called glm-9.");
    expect((await post("/api/settings/boost", { model: "two words" })).status).toBe(400);
    expect((await post("/api/settings/boost", { model: 7 })).status).toBe(400);
    expect((await state()).boostModel).toBeNull();

    expect((await post("/api/settings/boost", { model: "glm-5.3" })).status).toBe(200);
    expect((await state()).boostModel).toBe("glm-5.3");
  });

  it("refuses an agent the run does not have, a command it does not know, and a run that is over", async () => {
    const { to, post, run, finish } = await atThePlan();

    const nobody = await to("developer-9", "pause");
    expect(nobody.status).toBe(400);
    expect(((await nobody.json()) as { error: string }).error).toBe("This run has no agent called developer-9.");
    expect((await to("qa", "promote")).status).toBe(404);
    expect((await to("qa", "message", { text: "   " })).status).toBe(400);
    expect((await to("qa", "message", {})).status).toBe(400);

    const heard = await finish();
    expect(heard.events.some((e) => e.type.startsWith("operator."))).toBe(false);
    expect((await to("qa", "pause")).status).toBe(409);
    // A run that is not there is, like one that has finished, not a run to reach into.
    expect((await post(`/api/runs/${run.id.replace(/.$/, "0")}x/agents/qa/pause`, {})).status).toBeGreaterThanOrEqual(404);
  });

  it("keeps the commands behind the owner's password where the server asks for one", async () => {
    const { post, url } = await boot({ signIn: true });
    // Nobody has signed in: the command is not even looked at.
    const response = await post("/api/runs/any/agents/qa/pause", {});
    expect(response.status).toBe(401);
    expect(url).toMatch(/^http/);
  });
});
