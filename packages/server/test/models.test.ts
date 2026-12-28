import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ScriptedProvider, demoScript, type ModelRequest, type RunEvent } from "@ensemble/core";
import { ModelAccess, RunManager, SettingsStore, startUiServer, type ModelChoices, type SavedService, type ServiceView, type UiServer } from "../src/index.js";

const open: UiServer[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((server) => server.close()));
});

interface State {
  canRunModels: boolean;
  models: { services: ServiceView[]; chosen: ModelChoices; mostBackups: number };
}

interface World {
  /** Each service's key, as the service knows it. A service with none takes any request. */
  keys: Record<string, string>;
  /** The models each service lists. */
  lists: Record<string, string[]>;
  /** The services that answer every request with this status, or cannot be reached at all. */
  down: Record<string, number | "unreachable">;
}

const HOSTS: Record<string, string> = { "ollama.com": "ollama", "api.anthropic.com": "anthropic", "openrouter.ai": "openrouter", "localhost:1234": "local" };

const events = (parts: object[]): Response =>
  new Response(parts.map((part) => `data: ${JSON.stringify(part)}\n\n`).join(""), { status: 200, headers: { "content-type": "text/event-stream" } });

async function boot(options: { envKey?: string; envServices?: SavedService[]; world?: Partial<World> } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "ensemble-models-test-"));
  const dataDir = path.join(root, "data");
  const notes = path.join(root, "notes");
  await mkdir(notes, { recursive: true });
  await writeFile(path.join(notes, "README.md"), "# Notes\n");
  const world: World = { keys: { ollama: "ollama-key-1234", anthropic: "sk-ant-key-5678", openrouter: "sk-or-key-9012" }, lists: { ollama: ["glm-5.3", "small-one"], anthropic: ["claude-large", "claude-small"], openrouter: ["qwen/qwen3-coder"], local: ["local-model"] }, down: {}, ...options.world };
  /** Every request a service was sent: which service, the address, and the model it was asked for. */
  const asked: { service: string; route: string; model?: string }[] = [];
  const access = new ModelAccess({
    store: await SettingsStore.open(dataDir),
    ...(options.envKey === undefined ? {} : { envKey: options.envKey }),
    ...(options.envServices === undefined ? {} : { envServices: options.envServices }),
    accountRefreshMs: 0,
    fetch: (async (url: unknown, init?: { headers?: Record<string, string>; body?: string }) => {
      const at = new URL(String(url));
      const service = HOSTS[at.host] ?? "unknown";
      const body = init?.body === undefined ? undefined : (JSON.parse(init.body) as { model?: string });
      asked.push({ service, route: at.pathname, ...(body?.model === undefined ? {} : { model: body.model }) });
      const state = world.down[service];
      if (state === "unreachable" || service === "unknown") throw new TypeError("fetch failed");
      if (state !== undefined) return new Response(JSON.stringify({ error: { message: "overloaded" } }), { status: state });
      const key = init?.headers?.["x-api-key"] ?? (init?.headers?.["Authorization"] ?? "").replace("Bearer ", "");
      if (world.keys[service] !== undefined && key !== world.keys[service]) return new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 });
      const listed = world.lists[service] ?? [];
      if (at.pathname === "/api/tags") return Response.json({ models: listed.map((name) => ({ name })) });
      if (at.pathname.endsWith("/models")) return Response.json({ data: listed.map((id) => ({ id })) });
      if (at.pathname === "/api/balance") return Response.json({ included: { balance_usd: 1, allowance_usd: 2, period: { from: "2026-11-03T00:00:00Z", until: "2026-12-03T00:00:00Z" } }, purchased: { balance_usd: 0 } });
      if (at.pathname === "/api/usage") return Response.json({ buckets: [] });
      const text = `${body?.model} on ${service}`;
      if (at.pathname === "/api/chat") return new Response(`${JSON.stringify({ message: { content: text }, prompt_eval_count: 3, eval_count: 2 })}\n`, { status: 200 });
      if (at.pathname.endsWith("/chat/completions")) return events([{ choices: [{ delta: { content: text } }] }, { choices: [], usage: { prompt_tokens: 3, completion_tokens: 2 } }]);
      if (at.pathname === "/v1/messages") {
        return events([{ type: "message_start", message: { usage: { input_tokens: 3 } } }, { type: "content_block_delta", delta: { type: "text_delta", text } }, { type: "message_delta", usage: { output_tokens: 2 } }]);
      }
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch,
  });
  /** The team itself is scripted, so a run can be followed to its end. What it was started with is what these tests read. */
  const manager = new RunManager({ dataDir, samples: { notes }, provider: () => new ScriptedProvider(demoScript(), { chunkChars: 400, delayMs: 0 }), defaultModel: "app-model", chosen: () => access.models, dailyTokens: () => 0 });
  const server = await startUiServer({ requireSignIn: false, manager, access, defaultModel: "app-model" });
  open.push(server);
  const url = server.url;
  const post = async (route: string, body?: unknown): Promise<Response> =>
    fetch(`${url}${route}`, { method: "POST", headers: { "content-type": "application/json", "x-ensemble-token": server.token }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const state = async (): Promise<State> => (await (await fetch(`${url}/api/state`)).json()) as State;
  const error = async (response: Response): Promise<string> => ((await response.json()) as { error: string }).error;
  const service = async (id: string): Promise<ServiceView | undefined> => (await state()).models.services.find((found) => found.id === id);
  return { root, dataDir, access, manager, world, asked, post, state, error, service, url };
}

const ANTHROPIC = { kind: "anthropic", id: "anthropic", name: "Anthropic", key: "sk-ant-key-5678" };
const OPENROUTER = { kind: "openai", id: "openrouter", name: "OpenRouter", key: "sk-or-key-9012" };
const ask: ModelRequest = { role: "developer", agent: "developer-1", model: "glm-5.3", kind: "change_set", system: "s", prompt: "p" };

describe("model services", () => {
  it("lists Ollama alone at first, and says whether it can be asked", async () => {
    const app = await boot();
    expect((await app.state()).models.services).toEqual([{ id: "ollama", kind: "ollama", name: "Ollama", address: "https://ollama.com", key: "none", hint: "", ready: false, removable: false }]);
    expect((await app.state()).canRunModels).toBe(false);

    const keyed = await boot({ envKey: "ollama-key-1234" });
    expect(await keyed.service("ollama")).toMatchObject({ key: "environment", hint: "1234", ready: true });
  });

  it("adds a service after asking it whether it takes the key, and never sends the key back", async () => {
    const app = await boot();

    const added = await app.post("/api/settings/services", ANTHROPIC);

    expect(added.status).toBe(200);
    expect(await app.service("anthropic")).toEqual({ id: "anthropic", kind: "anthropic", name: "Anthropic", address: "https://api.anthropic.com", key: "saved", hint: "5678", ready: true, removable: true });
    // Asked for its list of models with the key, which is how the key was checked.
    expect(app.asked).toEqual([{ service: "anthropic", route: "/v1/models" }]);
    expect(JSON.stringify(await app.state())).not.toContain("sk-ant-key-5678");
    // A run can start now: Ollama has no key, and does not need one for a model on another service.
    expect((await app.state()).canRunModels).toBe(true);
    // Kept in the one file only this account can read.
    expect(JSON.parse(await readFile(path.join(app.dataDir, "settings.json"), "utf8")).services).toEqual([{ id: "anthropic", kind: "anthropic", name: "Anthropic", baseUrl: "https://api.anthropic.com", apiKey: "sk-ant-key-5678" }]);
  });

  it("knows where the common services are, and takes any address for one that speaks the OpenAI API", async () => {
    const app = await boot();
    await app.post("/api/settings/services", OPENROUTER);
    expect((await app.service("openrouter"))?.address).toBe("https://openrouter.ai/api/v1");

    // A server on this machine needs no key.
    expect((await app.post("/api/settings/services", { kind: "openai", id: "local", name: "LM Studio", address: "http://localhost:1234/v1/" })).status).toBe(200);
    expect(await app.service("local")).toMatchObject({ name: "LM Studio", address: "http://localhost:1234/v1", key: "none", hint: "" });
  });

  it("turns down a key the service does not accept, and saves nothing", async () => {
    const app = await boot();

    const refused = await app.post("/api/settings/services", { ...ANTHROPIC, key: "sk-ant-wrong-key" });

    expect(refused.status).toBe(400);
    expect(await app.error(refused)).toBe("Anthropic did not accept that key, so it was not saved. Check that all of it was copied.");
    expect(await app.service("anthropic")).toBeUndefined();
  });

  it("does not save a service it could not reach, and says where it looked", async () => {
    const app = await boot({ world: { down: { openrouter: "unreachable" } } });

    const refused = await app.post("/api/settings/services", OPENROUTER);

    expect(refused.status).toBe(502);
    expect(await app.error(refused)).toBe("OpenRouter could not be reached at https://openrouter.ai/api/v1, so it was not saved. Check the address, or try again in a moment.");
  });

  it("saves a service that is busy: being busy says nothing about the key", async () => {
    const app = await boot({ world: { down: { anthropic: 503 } } });
    expect((await app.post("/api/settings/services", ANTHROPIC)).status).toBe(200);
  });

  it("says what is wrong with a service that cannot be added as it was given", async () => {
    const app = await boot();
    const refusal = async (body: object): Promise<string> => app.error(await app.post("/api/settings/services", body));

    expect(await refusal({ ...ANTHROPIC, kind: "other" })).toMatch(/which kind of service/);
    expect(await refusal({ ...ANTHROPIC, id: "Has Spaces" })).toMatch(/short name to go in front of its models/);
    expect(await refusal({ ...ANTHROPIC, id: "ollama" })).toMatch(/Ollama is set up with its own key/);
    expect(await refusal({ ...ANTHROPIC, key: "" })).toBe("Paste the key first. Anthropic does not answer without one.");
    expect(await refusal({ ...OPENROUTER, key: "two words" })).toMatch(/does not look like a key/);
    expect(await refusal({ kind: "openai", id: "mine", address: "ftp://example.com" })).toMatch(/address in full/);
    expect(await refusal({ kind: "openai", id: "mine" })).toMatch(/address in full/);
    expect((await app.state()).models.services).toHaveLength(1);
  });

  it("keeps the key when a service is saved again without one, unless its address changed", async () => {
    const app = await boot();
    await app.post("/api/settings/services", OPENROUTER);

    expect((await app.post("/api/settings/services", { kind: "openai", id: "openrouter", name: "Open Router" })).status).toBe(200);
    expect(await app.service("openrouter")).toMatchObject({ name: "Open Router", key: "saved", hint: "9012" });

    // A key is never sent to an address it was not given for.
    await app.post("/api/settings/services", { kind: "openai", id: "openrouter", name: "Elsewhere", address: "http://localhost:1234/v1" });
    expect(await app.service("openrouter")).toMatchObject({ address: "http://localhost:1234/v1", key: "none" });
  });

  it("shows a service named where the app was started, and does not let the app change or remove it", async () => {
    const app = await boot({ envServices: [{ id: "anthropic", kind: "anthropic", name: "Anthropic", baseUrl: "https://api.anthropic.com", apiKey: "sk-ant-key-5678" }] });

    expect(await app.service("anthropic")).toMatchObject({ key: "environment", hint: "5678", removable: false });
    const changed = await app.post("/api/settings/services", ANTHROPIC);
    expect(changed.status).toBe(409);
    expect(await app.error(changed)).toBe("The service anthropic is set where this app was started, so it cannot be changed here.");
    expect((await app.post("/api/settings/services/anthropic/remove")).status).toBe(409);
  });

  it("removes a service, but not while a model on it is still chosen", async () => {
    const app = await boot({ envKey: "ollama-key-1234" });
    await app.post("/api/settings/services", ANTHROPIC);
    await app.post("/api/settings/models", { strong: "glm-5.3", backups: ["anthropic/claude-large"] });

    const refused = await app.post("/api/settings/services/anthropic/remove");
    expect(refused.status).toBe(409);
    expect(await app.error(refused)).toBe("anthropic/claude-large is still chosen under Models. Choose another model there first, then remove Anthropic.");

    await app.post("/api/settings/models", { strong: "glm-5.3" });
    expect((await app.post("/api/settings/services/anthropic/remove")).status).toBe(200);
    expect(await app.service("anthropic")).toBeUndefined();
    expect((await app.post("/api/settings/services/anthropic/remove")).status).toBe(404);
  });

  it("lists the models of every service by the names a run would use, and leaves out a service that cannot be asked", async () => {
    const app = await boot({ envKey: "ollama-key-1234" });
    await app.post("/api/settings/services", ANTHROPIC);
    await app.post("/api/settings/services", OPENROUTER);
    const models = async (): Promise<string[]> => ((await (await fetch(`${app.url}/api/models`)).json()) as { models: string[] }).models;

    expect(await models()).toEqual(["glm-5.3", "small-one", "anthropic/claude-large", "anthropic/claude-small", "openrouter/qwen/qwen3-coder"]);

    app.world.down["anthropic"] = 503;
    expect(await models()).toEqual(["glm-5.3", "small-one", "openrouter/qwen/qwen3-coder"]);
  });
});

describe("which model does what", () => {
  it("is kept as the owner chose it, and a name left empty is no choice", async () => {
    const app = await boot({ envKey: "ollama-key-1234" });
    await app.post("/api/settings/services", ANTHROPIC);

    const saved = await app.post("/api/settings/models", { strong: " anthropic/claude-large ", fast: "small-one", aide: "", roles: { reviewer: "glm-5.3", qa: "" }, backups: ["glm-5.3", "", "glm-5.3"] });

    expect(saved.status).toBe(200);
    expect((await app.state()).models).toEqual({
      services: expect.any(Array),
      chosen: { strong: "anthropic/claude-large", fast: "small-one", roles: { reviewer: "glm-5.3" }, backups: ["glm-5.3"] },
      mostBackups: 3,
    });
    // Sent again with less, it holds less: what is saved is the form as it stands.
    await app.post("/api/settings/models", { fast: "small-one" });
    expect((await app.state()).models.chosen).toEqual({ fast: "small-one", roles: {}, backups: [] });
  });

  it("turns down a model its service does not list, and names the service", async () => {
    const app = await boot({ envKey: "ollama-key-1234" });
    await app.post("/api/settings/services", ANTHROPIC);
    const refusal = async (body: object): Promise<string> => app.error(await app.post("/api/settings/models", body));

    expect(await refusal({ strong: "anthropic/claude-huge" })).toBe("Anthropic does not list a model called claude-huge.");
    expect(await refusal({ backups: ["no-such-model"] })).toBe("Ollama does not list a model called no-such-model.");
    expect(await refusal({ roles: { janitor: "glm-5.3" } })).toBe("There is no role called janitor.");
    expect(await refusal({ backups: ["glm-5.3", "small-one", "anthropic/claude-large", "anthropic/claude-small"] })).toMatch(/Name 3 backup models at most/);
    expect(await refusal({ strong: "two words" })).toMatch(/as its service spells it/);
    expect((await app.state()).models.chosen).toEqual({});
  });

  it("keeps a name it cannot check, because the service's list could not be read", async () => {
    const app = await boot({ envKey: "ollama-key-1234" });
    await app.post("/api/settings/services", ANTHROPIC);
    app.world.down["anthropic"] = 503;

    expect((await app.post("/api/settings/models", { strong: "anthropic/claude-unlisted" })).status).toBe(200);
  });

  it("says how to name a model when Ollama has no key", async () => {
    const app = await boot();
    expect(await app.error(await app.post("/api/settings/models", { strong: "glm-5.3" }))).toBe("Add a model key before choosing models.");

    await app.post("/api/settings/services", ANTHROPIC);
    expect(await app.error(await app.post("/api/settings/models", { strong: "claude-large" }))).toBe('"claude-large" names no model service, and Ollama has no key. Write it with its service in front, such as anthropic/claude-large.');
    expect((await app.post("/api/settings/models", { strong: "anthropic/claude-large" })).status).toBe(200);
  });

  it("is what a run is started with, unless the run names its own models", async () => {
    const app = await boot({ envKey: "ollama-key-1234" });
    await app.post("/api/settings/services", ANTHROPIC);
    const started = async (models?: object): Promise<Extract<RunEvent, { type: "run.started" }>["models"]> => {
      const run = (await (await app.post("/api/runs", { source: "sample", sample: "notes", title: "Add a helper", body: "A helper.", testCommand: "node --test", ...(models === undefined ? {} : { models }) })).json()) as { id: string };
      // The plan is sent back as soon as it waits: what the run was started with is in its log by then. It looks at
      // where the run stands and does not wait to be told, so a run that got ahead of this is not missed.
      for (let at = await app.manager.summary(run.id); at.live; at = await app.manager.summary(run.id)) {
        if (at.status === "awaiting_approval") {
          try {
            app.manager.approve(run.id, { approved: false, note: "Only what it was started with is being read." });
          } catch {
            // The log says the plan is waiting a moment before the run can take an answer. The next look finds it.
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const first = (await app.manager.events(run.id)).find((event) => event.type === "run.started");
      return first?.type === "run.started" ? first.models : undefined;
    };

    // Nothing chosen: the model the app was started with, for every role.
    expect(await started()).toEqual({ strong: "app-model", fast: "app-model", roles: {} });

    await app.post("/api/settings/models", { strong: "anthropic/claude-large", fast: "small-one", roles: { reviewer: "glm-5.3" } });
    expect(await started()).toEqual({ strong: "anthropic/claude-large", fast: "small-one", roles: { reviewer: "glm-5.3" } });

    // A run that names its models keeps them. A role chosen in Settings still has its own, unless the run names that too.
    expect(await started({ strong: "glm-5.3", fast: "glm-5.3" })).toEqual({ strong: "glm-5.3", fast: "glm-5.3", roles: { reviewer: "glm-5.3" } });
    expect(await started({ strong: "glm-5.3", roles: { reviewer: "small-one" } })).toEqual({ strong: "glm-5.3", fast: "glm-5.3", roles: { reviewer: "small-one" } });
  });
});

describe("what a run asks its models through", () => {
  it("sends each call to the service its model names, with that service's key", async () => {
    const app = await boot({ envKey: "ollama-key-1234" });
    await app.post("/api/settings/services", ANTHROPIC);
    await app.post("/api/settings/services", OPENROUTER);
    app.asked.length = 0;
    const provider = app.access.provider();

    expect(await provider.complete(ask)).toEqual({ text: "glm-5.3 on ollama", inputTokens: 3, outputTokens: 2 });
    expect((await provider.complete({ ...ask, model: "anthropic/claude-large" })).text).toBe("claude-large on anthropic");
    expect((await provider.complete({ ...ask, model: "openrouter/qwen/qwen3-coder" })).text).toBe("qwen/qwen3-coder on openrouter");
    expect(app.asked).toEqual([
      { service: "ollama", route: "/api/chat", model: "glm-5.3" },
      { service: "anthropic", route: "/v1/messages", model: "claude-large" },
      { service: "openrouter", route: "/api/v1/chat/completions", model: "qwen/qwen3-coder" },
    ]);
  });

  it("turns to the backup on another service when the first does not answer", async () => {
    const app = await boot({ envKey: "ollama-key-1234" });
    await app.post("/api/settings/services", ANTHROPIC);
    await app.post("/api/settings/models", { backups: ["anthropic/claude-large"] });
    app.world.down["ollama"] = 503;
    app.asked.length = 0;
    const switches: string[] = [];

    const reply = await app.access.provider().complete({ ...ask, onSwitch: (change) => switches.push(`${change.from} > ${change.to}: ${change.why}`) });

    expect(reply).toEqual({ text: "claude-large on anthropic", inputTokens: 3, outputTokens: 2, model: "anthropic/claude-large" });
    expect(switches).toEqual(["glm-5.3 > anthropic/claude-large: Ollama request failed after 3 attempts (HTTP 503: overloaded)"]);
    // Ollama was asked three times before it was given up on, and the backup once.
    expect(app.asked.map((call) => call.service)).toEqual(["ollama", "ollama", "ollama", "anthropic"]);
  }, 20_000);

  it("works with no Ollama key at all, once another service is there", async () => {
    const app = await boot();
    await expect(async () => app.access.provider()).rejects.toThrow("No model key is set. Add one in Settings.");

    await app.post("/api/settings/services", ANTHROPIC);
    expect((await app.access.provider().complete({ ...ask, model: "anthropic/claude-small" })).text).toBe("claude-small on anthropic");
    await expect(app.access.provider().complete(ask)).rejects.toThrow(/names no model service, and ollama is not set up/);
  });
});
