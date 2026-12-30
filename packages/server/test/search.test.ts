import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Wiki, fingerprint } from "@ensemble/core";
import { ModelAccess, RunManager, SettingsStore, WikiEmbedding, startUiServer, type UiServer } from "../src/index.js";

let server: UiServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

interface Asked {
  url: string;
  key: string | null;
  model: string;
  input: string[];
}

/**
 * A model service that makes embeddings the way a real one would be used here: texts on the same subject come
 * back close together even when they share no word. `answer` lets a test have it refuse instead.
 */
function embeddingService(answer: { status: number; error?: string } = { status: 200 }) {
  const asked: Asked[] = [];
  const subjects = [["slug", "web address", "headline"], ["release", "ship"], ["lunch", "noodle"]];
  const service = { asked, answer, tokensEach: 7 };
  const fake: typeof fetch = async (input, init) => {
    const url = String(input);
    if (!url.endsWith("/api/embed")) return new Response("{}", { status: 200 });
    const body = JSON.parse(String(init?.body)) as { model: string; input: string[] };
    asked.push({ url, key: new Headers(init?.headers).get("authorization"), model: body.model, input: body.input });
    if (service.answer.status !== 200) return new Response(JSON.stringify({ error: service.answer.error ?? "no" }), { status: service.answer.status });
    const embeddings = body.input.map((text) => {
      const v = new Array<number>(3 + 256).fill(0);
      subjects.forEach((names, i) => {
        if (names.some((name) => text.toLowerCase().includes(name))) v[i] = 1;
      });
      v[3 + (Number.parseInt(fingerprint(text).slice(0, 6), 16) % 256)] = 0.7;
      return v;
    });
    return new Response(JSON.stringify({ model: body.model, embeddings, prompt_eval_count: body.input.length * service.tokensEach }), { status: 200 });
  };
  return { ...service, fetch: fake, service };
}

async function boot(options: { service?: ReturnType<typeof embeddingService>; key?: string; embedHost?: string; dailyTokens?: number; now?: () => Date } = {}) {
  const dataDir = path.join(await mkdtemp(path.join(tmpdir(), "ensemble-search-")), "data");
  const service = options.service ?? embeddingService();
  const access = new ModelAccess({
    store: await SettingsStore.open(dataDir),
    fetch: service.fetch,
    ...(options.key === undefined ? {} : { envKey: options.key }),
    ...(options.embedHost === undefined ? {} : { embedHost: options.embedHost }),
    ...(options.dailyTokens === undefined ? {} : { envDailyTokens: options.dailyTokens }),
  });
  const embedding = new WikiEmbedding({ access, dataDir, ...(options.now ? { now: options.now } : {}) });
  const wiki = await Wiki.open(path.join(dataDir, "wiki"), { embedder: embedding, ...(options.now ? { now: options.now } : {}) });
  const manager = new RunManager({ dataDir, wiki, dailyTokens: () => access.dailyTokens, ...(options.now ? { now: options.now } : {}) });
  manager.countAlso((since) => embedding.tokensSince(since));
  embedding.limitBy(() => manager.mayEmbed());
  server = await startUiServer({ requireSignIn: false, manager, wiki, access });
  const url = server.url;
  const token = server.token;
  const post = (route: string, body: unknown = {}) =>
    fetch(`${url}${route}`, { method: "POST", headers: { "content-type": "application/json", "x-ensemble-token": token }, body: JSON.stringify(body) });
  const get = async <T>(route: string): Promise<T> => (await (await fetch(`${url}${route}`)).json()) as T;
  const find = async (question: string): Promise<Found> => (await (await post("/api/wiki/search", { question })).json()) as Found;
  await wiki.write({ title: "Text utilities", summary: "Conventions for helpers.", body: "A slug is lower case, words joined by single hyphens." }, "agent");
  await wiki.write({ title: "Release checklist", summary: "Before a version goes out.", body: "The changelog has an entry before a release is tagged." }, "agent");
  await wiki.write({ title: "Lunch", summary: "Where the team eats.", body: "The noodle place on the corner." }, "you");
  return { dataDir, access, embedding, wiki, manager, service, post, get, find, url };
}

interface Search {
  meaning: boolean;
  model?: string;
  reason?: string;
  passages: number;
  embedded: number;
}
interface Found {
  hits: { slug: string; title: string; text: string; by: string }[];
  search: Search;
}
interface State {
  search: Search & { chosen: string; standard: string; elsewhere: boolean };
  usage: { tokens: number; limit: number };
}

describe("searching the wiki from the app", () => {
  it("finds a page asked for in other words where the model service makes embeddings, and says how pages are found", async () => {
    const { get, find, service } = await boot({ key: "sk-team-key-0001" });
    // Nothing has been asked of the model service yet, and the page says so rather than claiming either way.
    expect((await get<{ search: Search }>("/api/wiki")).search).toMatchObject({ meaning: false, model: "embeddinggemma", reason: "The model service has not been asked for an embedding yet." });

    const found = await find("Turn a headline into a web address");
    expect(found.hits.map((hit) => `${hit.slug} ${hit.by}`)).toEqual(["text-utilities meaning"]);
    expect(found.hits[0]?.text).toBe("A slug is lower case, words joined by single hyphens.");
    expect(found.search).toEqual({ meaning: true, model: "embeddinggemma", passages: 3, embedded: 3 });
    expect((await get<{ search: Search }>("/api/wiki")).search).toMatchObject({ meaning: true, embedded: 3 });

    // The model service was asked with the team's key, and a question is marked as one for the model.
    expect(service.asked.every((request) => request.url === "https://ollama.com/api/embed" && request.key === "Bearer sk-team-key-0001" && request.model === "embeddinggemma")).toBe(true);
    expect(service.asked.at(-1)?.input).toEqual(["task: search result | query: Turn a headline into a web address"]);
    expect(service.asked[0]?.input[0]).toMatch(/^title: none \| text: /);

    expect((await find("slug")).hits.map((hit) => `${hit.slug} ${hit.by}`)).toEqual(["text-utilities both"]);
    expect((await find("What is the capital of Australia?")).hits).toEqual([]);
  });

  it("goes by words when the key may not make embeddings, and gives the reason", async () => {
    const { find } = await boot({ key: "sk-team-key-0001", service: embeddingService({ status: 403, error: "this key cannot use embeddings" }) });
    const found = await find("slug hyphens");
    expect(found.hits.map((hit) => `${hit.slug} ${hit.by}`)).toEqual(["text-utilities words"]);
    expect(found.search).toMatchObject({ meaning: false, model: "embeddinggemma" });
    expect(found.search.reason).toBe("The model service does not let this key make embeddings. It answered 403: this key cannot use embeddings");
    // In other words, nothing is found: that is what search by meaning would have added.
    expect((await find("Turn a headline into a web address")).hits).toEqual([]);
  });

  it("asks what to look for when nothing was asked, and answers only the page itself", async () => {
    const { url, post, service } = await boot({ key: "sk-team-key-0001" });
    const refused = await post("/api/wiki/search", { question: "  " });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toBe("Say what to look for.");

    // A search can spend on an embedding, so another site cannot set one off, with a link or a form.
    expect((await fetch(`${url}/api/wiki/search?q=slug`)).status).toBe(404);
    const noToken = await fetch(`${url}/api/wiki/search`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: "slug" }) });
    expect(noToken.status).toBe(403);
    expect(service.asked).toEqual([]);
  });

  it("says there is no key to ask with, where there is none", async () => {
    const { find } = await boot();
    const found = await find("slug");
    expect(found.hits.map((hit) => hit.by)).toEqual(["words"]);
    // Embeddings are asked of Ollama, whatever other services have a key, so the reason names it.
    expect(found.search.reason).toBe("Ollama has no key, so it cannot be asked for embeddings.");
  });
});

describe("the embedding model", () => {
  it("is chosen in the app, tried at once, and can be left empty to search by words alone", async () => {
    const { post, get, find, service, dataDir } = await boot({ key: "sk-team-key-0001" });
    expect((await get<State>("/api/state")).search).toMatchObject({ chosen: "embeddinggemma", standard: "embeddinggemma", meaning: false, elsewhere: false });

    const saved = await post("/api/settings/embedding", { model: " nomic-embed-text " });
    expect(saved.status).toBe(200);
    // Saving asked for one embedding with that model, so the answer already says whether it works.
    expect(((await saved.json()) as State).search).toMatchObject({ chosen: "nomic-embed-text", model: "nomic-embed-text", meaning: true });
    expect(service.asked.at(-1)).toMatchObject({ model: "nomic-embed-text", input: ["search_query: wiki"] });
    expect(JSON.parse(await readFile(path.join(dataDir, "settings.json"), "utf8"))).toEqual({ embedModel: "nomic-embed-text" });

    // A model the service does not have: kept, since only trying can tell, and the reason comes back with it.
    service.service.answer = { status: 404, error: 'model "typo" not found' };
    const wrong = (await (await post("/api/settings/embedding", { model: "typo" })).json()) as State;
    expect(wrong.search).toMatchObject({ chosen: "typo", meaning: false });
    expect(wrong.search.reason).toContain("The model service has no embedding model called typo.");

    const before = service.asked.length;
    const off = (await (await post("/api/settings/embedding", { model: "" })).json()) as State;
    expect(off.search).toMatchObject({ chosen: "", meaning: false, reason: "No embedding model is set." });
    await find("slug");
    expect(service.asked.length).toBe(before);

    const bad = await post("/api/settings/embedding", { model: "two words" });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toContain("Give the embedding model's name as the model service spells it");
    expect((await post("/api/settings/embedding", {})).status).toBe(400);
  });

  it("can come from a server of its own, which is never sent the team's key", async () => {
    const { get, find, service } = await boot({ key: "sk-team-key-0001", embedHost: "http://127.0.0.1:11434/" });
    await find("slug");
    expect(service.asked.length).toBeGreaterThan(0);
    expect(service.asked.every((request) => request.url === "http://127.0.0.1:11434/api/embed" && request.key === null)).toBe(true);
    // Nothing the model account is billed for, so nothing is counted toward the day, and the page is told so.
    expect(await get<State>("/api/state")).toMatchObject({ usage: { tokens: 0 }, search: { elsewhere: true, meaning: true } });
  });
});

describe("what embedding spends", () => {
  it("counts toward the day, is remembered across a restart, and stops when the day is used up", async () => {
    let now = new Date();
    const { get, find, post, service, dataDir, access } = await boot({ key: "sk-team-key-0001", now: () => now });
    await find("slug");
    // Three passages and the eight texts that steady a small wiki, then the question: seven tokens each, as the service counted.
    const used = (3 + 8 + 1) * 7;
    expect((await get<State>("/api/state")).usage.tokens).toBe(used);
    expect(await new WikiEmbedding({ access, dataDir, now: () => now }).tokensSince(now.getTime() - 60_000)).toBe(used);

    // With the day used up, no embedding is asked for: search goes by words and says why.
    expect((await post("/api/settings/limit", { dailyTokens: used })).status).toBe(200);
    now = new Date(now.getTime() + 61_000);
    const asked = service.asked.length;
    const found = await find("Turn a headline into a web address");
    expect(found.hits).toEqual([]);
    expect(found.search).toMatchObject({ meaning: false, reason: "Today's token limit is used up, so no embeddings are made until midnight." });
    expect(service.asked.length).toBe(asked);

    // The count starts again at midnight, and search by meaning comes back by itself.
    now = new Date(now.getTime() + 86_400_000);
    expect((await get<State>("/api/state")).usage.tokens).toBe(0);
    expect((await find("Turn a headline into a web address")).hits.map((hit) => hit.by)).toEqual(["meaning"]);
  });
});
