import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ScriptedProvider, demoScript, inSession, type ModelRequest } from "@ensemble/core";
import { ModelAccess, RunManager, SettingsStore } from "../src/index.js";

const KEY = "sk-sy-0a1b2c3d4e5f.a-secret-switchyard-made";

/** A Switchyard stand-in at http://switchyard:8080: it lists its routes and answers a chat, and records what it was sent. */
function switchyard() {
  const sent: { route: string; headers: Record<string, string>; model?: string }[] = [];
  const fetchImpl = (async (url: unknown, init?: { headers?: Record<string, string>; body?: string }) => {
    const at = new URL(String(url));
    const headers = init?.headers ?? {};
    const body = init?.body === undefined ? undefined : (JSON.parse(init.body) as { model?: string });
    sent.push({ route: at.pathname, headers, ...(body?.model === undefined ? {} : { model: body.model }) });
    if (at.host !== "switchyard:8080") throw new TypeError("fetch failed");
    if (headers["Authorization"] !== `Bearer ${KEY}`) return new Response(JSON.stringify({ error: { message: "invalid API key" } }), { status: 401 });
    if (at.pathname === "/v1/models") return Response.json({ object: "list", data: [{ id: "default" }, { id: "strong" }] });
    const parts = [{ choices: [{ delta: { content: `${body?.model} through the gateway` } }] }, { choices: [], usage: { prompt_tokens: 5, completion_tokens: 3 } }];
    return new Response(parts.map((part) => `data: ${JSON.stringify(part)}\n\n`).join("") + "data: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as unknown as typeof fetch;
  return { sent, fetchImpl };
}

async function access(fetchImpl: typeof fetch) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "ensemble-switchyard-test-"));
  return new ModelAccess({ store: await SettingsStore.open(dataDir), fetch: fetchImpl, accountRefreshMs: 0 });
}

const ask: ModelRequest = { role: "reviewer", agent: "reviewer", model: "switchyard/default", kind: "review", subject: "T-1", system: "s", prompt: "p" };

describe("Switchyard as a model service", () => {
  it("is added with its address and a key it made, and each call says what it is for and which run", async () => {
    const gateway = switchyard();
    const models = await access(gateway.fetchImpl);

    await models.setService({ kind: "switchyard", id: "switchyard", name: "Switchyard", address: "http://switchyard:8080/v1/", key: KEY });

    expect(models.services.find((service) => service.id === "switchyard")).toMatchObject({ kind: "switchyard", address: "http://switchyard:8080/v1", key: "saved", ready: true });
    expect(await models.listModels()).toEqual(["switchyard/default", "switchyard/strong"]);
    gateway.sent.length = 0;

    const reply = await inSession(models.provider(), "run:20261218173012-a1b2c3").complete(ask);

    expect(reply.text).toBe("default through the gateway");
    expect(gateway.sent).toHaveLength(1);
    expect(gateway.sent[0]).toMatchObject({ route: "/v1/chat/completions", model: "default" });
    expect(gateway.sent[0]?.headers).toMatchObject({ "X-Switchyard-Task": "ensemble.reviewer.review", "X-Switchyard-Session": "run:20261218173012-a1b2c3" });
  });

  it("is not saved without an address or without a key", async () => {
    const models = await access(switchyard().fetchImpl);
    await expect(models.setService({ kind: "switchyard", id: "switchyard", address: "http://switchyard:8080/v1" })).rejects.toThrow(/Switchyard answers only a key it made/);
    await expect(models.setService({ kind: "switchyard", id: "switchyard", key: KEY })).rejects.toThrow(/Give Switchyard's address in full/);
    await expect(models.setService({ kind: "switchyard", id: "switchyard", address: "http://switchyard:8080/v1", key: "sk-sy-wrong.key" })).rejects.toThrow(/did not accept that key/);
    expect(models.services.map((service) => service.id)).toEqual(["ollama"]);
  });

  it("can be named where the app is started, and then cannot be changed in the app", async () => {
    const gateway = switchyard();
    const dataDir = await mkdtemp(path.join(tmpdir(), "ensemble-switchyard-test-"));
    const models = new ModelAccess({
      store: await SettingsStore.open(dataDir),
      fetch: gateway.fetchImpl,
      envServices: [{ id: "switchyard", kind: "switchyard", name: "Switchyard", baseUrl: "http://switchyard:8080/v1", apiKey: KEY }],
    });
    expect(models.services.find((service) => service.id === "switchyard")).toMatchObject({ key: "environment", removable: false });
    await expect(models.setService({ kind: "switchyard", id: "switchyard", address: "http://elsewhere:8080/v1", key: KEY })).rejects.toThrow(/set where this app was started/);
  });
});

describe("a run's calls", () => {
  it("carry the run's id as their session, so a gateway can add the run up", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ensemble-session-test-"));
    const notes = path.join(root, "notes");
    await mkdir(notes, { recursive: true });
    await writeFile(path.join(notes, "README.md"), "# Notes\n");
    const scripted = new ScriptedProvider(demoScript(), { chunkChars: 400, delayMs: 0 });
    const manager = new RunManager({ dataDir: path.join(root, "data"), samples: { notes }, provider: () => scripted, defaultModel: "app-model", dailyTokens: () => 0 });

    const run = await manager.start({ source: "sample", sample: "notes", title: "Add a helper", body: "A helper.", testCommand: "node --test" });
    // The calls up to the plan are enough to read. The plan is sent back when it waits, which ends the run.
    for (let at = await manager.summary(run.id); at.live; at = await manager.summary(run.id)) {
      if (at.status === "awaiting_approval") {
        try {
          manager.approve(run.id, { approved: false, note: "Only the calls' sessions are being read." });
        } catch {
          // The plan is a moment from taking an answer. The next look finds it ready.
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    expect(scripted.requests.length).toBeGreaterThan(0);
    expect(new Set(scripted.requests.map((request) => request.session))).toEqual(new Set([`run:${run.id}`]));
  });
});
