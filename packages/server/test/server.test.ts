import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ScriptedProvider, type RunEvent } from "@ensemble/core";
import { CART, CART_TEST, shopScript } from "../../core/test/shop.js";
import { RunManager, startUiServer, type RunSummary, type UiServer } from "../src/index.js";

let server: UiServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function boot(options: { provider?: () => ScriptedProvider; web?: boolean } = {}) {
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
  const manager = new RunManager({
    dataDir: path.join(root, "data"),
    samples: { shop },
    demoPace: { chunkChars: 400, delayMs: 0 },
    ...(options.provider === undefined ? {} : { provider: options.provider }),
  });
  server = await startUiServer({ manager, ...(options.web === true ? { webRoot } : {}), canRunModels: options.provider !== undefined });
  const post = (route: string, body: unknown, headers: Record<string, string> = { "x-ensemble-token": server?.token ?? "" }) =>
    fetch(`${server?.url}${route}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const get = (route: string) => fetch(`${server?.url}${route}`);
  return { root, shop, manager, post, get, url: server.url };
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
    expect(heard.text).toContain('"acceptanceCriteria"');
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
