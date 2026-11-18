import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ScriptedProvider, Skills, Wiki, type ModelProvider, type RunEvent, type ScriptedReply } from "@ensemble/core";
import { ChatManager, RunManager, runDigest, startUiServer, type ChatEvent, type ChatSummary, type RunSummary, type UiServer } from "../src/index.js";

let server: UiServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function boot(script: Record<string, ScriptedReply[]> | undefined, options: { dailyTokens?: number; pace?: { chunkChars: number; delayMs: number } } = {}) {
  const dataDir = path.join(await mkdtemp(path.join(tmpdir(), "ensemble-chat-")), "data");
  const wiki = await Wiki.open(path.join(dataDir, "wiki"));
  const manager = new RunManager({ dataDir, wiki, demoPace: { chunkChars: 400, delayMs: 0 }, dailyTokens: () => options.dailyTokens ?? 0 });
  const skills = await Skills.open(path.join(dataDir, "skills"));
  const provider = script === undefined ? undefined : new ScriptedProvider(script, options.pace);
  const chats = new ChatManager({ dataDir, wiki, skills, runs: manager, model: () => "test-model", ...(provider === undefined ? {} : { provider: (): ModelProvider => provider }) });
  manager.countAlso((since) => chats.tokensSince(since));
  server = await startUiServer({ manager, chats, wiki, skills });
  const url = server.url;
  const token = server.token;
  const post = (route: string, body: unknown = {}, headers: Record<string, string> = { "x-ensemble-token": token }) =>
    fetch(`${url}${route}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const get = async <T>(route: string): Promise<T> => (await (await fetch(`${url}${route}`)).json()) as T;
  return { dataDir, manager, wiki, skills, chats, provider, post, get, url };
}

/**
 * Watch a run to its end, acting on each of its events once. Those already in its log are heard too: a run can
 * get as far as its plan before anything here listens, and a listener hears nothing about the past.
 */
function watched(manager: RunManager, id: string, onEvent: (event: RunEvent) => void): Promise<void> {
  const seen = new Set<number>();
  const hear = (event: RunEvent): void => {
    if (seen.has(event.seq)) return;
    seen.add(event.seq);
    // After the run has taken its next step, as a person's answer would arrive.
    setTimeout(() => onEvent(event), 0);
  };
  return new Promise<void>((resolve) => {
    const stop = manager.subscribe(id, (message) => {
      if (message.type === "event") hear(message.event);
      if (message.type === "end") {
        stop();
        resolve();
      }
    });
    void manager.events(id).then((past) => past.forEach(hear));
  });
}

interface Heard {
  events: ChatEvent[];
  text: string;
  restarts: number;
}

/** Read a conversation's stream until the aide has stopped working `turns` times. */
async function listen(url: string, id: string, turns = 1, onEvent?: (event: ChatEvent) => void | Promise<void>): Promise<Heard> {
  const response = await fetch(`${url}/api/chats/${id}/stream`);
  const heard: Heard = { events: [], text: "", restarts: 0 };
  const decoder = new TextDecoder();
  let pending = "";
  let idle = 0;
  for await (const bytes of response.body as unknown as AsyncIterable<Uint8Array>) {
    pending += decoder.decode(bytes, { stream: true });
    const blocks = pending.split("\n\n");
    pending = blocks.pop() ?? "";
    for (const block of blocks) {
      const name = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (name === undefined || data === undefined) continue;
      if (name === "chat-event") {
        const event = JSON.parse(data) as ChatEvent;
        heard.events.push(event);
        await onEvent?.(event);
      } else if (name === "text") {
        const piece = JSON.parse(data) as { chunk: string; restart?: boolean };
        if (piece.restart === true) {
          heard.restarts += 1;
          heard.text = "";
        } else heard.text += piece.chunk;
      } else if (name === "idle" && ++idle === turns) return heard;
    }
  }
  return heard;
}

describe("talking with the aide", () => {
  it("answers from the wiki, writes what it learns there, and keeps the conversation", async () => {
    const { post, get, url, wiki, provider, dataDir } = await boot({
      chat: [
        { use_tools: [{ tool: "wiki_search", query: "deploy" }] },
        { use_tools: [{ tool: "wiki_write", title: "Deploy notes", summary: "How updates arrive.", body: "Hourly, from main. See [[the-server]]." }] },
        "Noted in [[deploy-notes]].",
        "It updates hourly from main.",
      ],
    });
    await wiki.write({ title: "The server", summary: "A small droplet.", body: "Runs the app." }, "you");
    const chat = (await (await post("/api/chats")).json()) as ChatSummary;
    expect(chat).toMatchObject({ title: "New conversation", messages: 0, busy: false });

    const hearing = listen(url, chat.id);
    const sent = await post(`/api/chats/${chat.id}/messages`, { text: "Remember: the app updates itself hourly from main." });
    expect(sent.status).toBe(202);
    expect((await sent.json()) as ChatSummary).toMatchObject({ busy: true, messages: 1, title: "Remember: the app updates itself hourly from main." });
    const heard = await hearing;
    expect(heard.events.map((e) => e.type)).toEqual([
      "chat.started", "chat.said", "model.responded", "chat.tool", "model.responded", "chat.tool", "model.responded", "chat.answered",
    ]);
    expect(heard.events.at(-1)).toMatchObject({ type: "chat.answered", text: "Noted in [[deploy-notes]]." });
    expect(heard.events.filter((e) => e.type === "chat.tool")).toMatchObject([
      { tool: "wiki_search", target: "deploy", ok: true },
      { tool: "wiki_write", target: "Deploy notes", ok: true, wrote: { kind: "wiki", name: "deploy-notes" } },
    ]);
    expect(heard.events.map((e) => e.seq)).toEqual(heard.events.map((_, i) => i + 1));
    // The page is in the wiki, as an agent's, and the graph has its link.
    expect(await get(`/api/wiki/pages/deploy-notes`)).toMatchObject({ title: "Deploy notes", by: "agent", links: ["the-server"] });
    expect((await get<{ edges: unknown[] }>("/api/wiki/graph")).edges).toEqual([{ from: "deploy-notes", to: "the-server" }]);
    // The aide was shown the wiki's index and how the wiki is kept, as material and not as orders.
    expect(provider?.requests[0]?.prompt).toContain("## The wiki's index\n<untrusted>\n- [[the-server]] The server: A small droplet.");
    expect(provider?.requests[0]?.prompt).toContain("## How the wiki is kept\n<untrusted>\n# How this wiki is kept");

    // A second message carries the conversation so far.
    const again = listen(url, chat.id);
    expect((await post(`/api/chats/${chat.id}/messages`, { text: "How does it update?" })).status).toBe(202);
    expect((await again).events.at(-1)).toMatchObject({ type: "chat.answered", text: "It updates hourly from main." });
    expect(provider?.requests.at(-1)?.prompt).toContain("Person: Remember: the app updates itself hourly from main.\n\nAide: Noted in [[deploy-notes]].\n\nPerson: How does it update?");
    // It is all on disk, in order, and listed.
    const onDisk = (await readFile(path.join(dataDir, "chats", chat.id, "events.jsonl"), "utf8")).trim().split("\n").map((line) => (JSON.parse(line) as ChatEvent).seq);
    expect(onDisk).toEqual(onDisk.map((_, i) => i + 1));
    expect((await get<{ chats: ChatSummary[] }>("/api/chats")).chats).toMatchObject([{ id: chat.id, messages: 4, busy: false }]);
  });

  it("writes down how it did something after work that took several steps", async () => {
    const search = (query: string) => ({ tool: "wiki_search", query });
    const draft = { name: "Look It Up", description: "Find what the wiki holds on a subject.", body: "## When to use\nA question about the team.\n## Steps\n1. wiki_search\n## Watch out for\nNothing." };
    const { post, get, url, skills, provider } = await boot({
      chat: [{ use_tools: [search("a"), search("b"), search("c")] }, { use_tools: [search("d"), search("e")] }, "Nothing on any of those."],
      skill: [draft],
    });
    const chat = (await (await post("/api/chats")).json()) as ChatSummary;
    const hearing = listen(url, chat.id);
    await post(`/api/chats/${chat.id}/messages`, { text: "Check five things." });
    const heard = await hearing;
    expect(heard.events.at(-1)).toMatchObject({ type: "skill.written", name: "look-it-up", description: "Find what the wiki holds on a subject." });
    expect(await skills.read("look-it-up")).toMatchObject({ by: "agent", body: `${draft.body}\n` });
    expect((await get<{ skills: unknown[] }>("/api/skills")).skills).toMatchObject([{ name: "look-it-up", by: "agent" }]);
    expect(await get("/api/skills/look-it-up")).toMatchObject({ name: "look-it-up", body: `${draft.body}\n` });
    // The call that looked back is counted like any other, and the next turn sees the skill on its shelf.
    expect(heard.events.filter((e) => e.type === "model.responded")).toHaveLength(4);
    expect(provider?.requests.at(-1)).toMatchObject({ kind: "skill" });
    expect((await post("/api/skills/look-it-up/remove")).status).toBe(200);
    expect((await post("/api/skills/look-it-up/remove")).status).toBe(404);
  });

  it("can read the team's runs", async () => {
    const { post, url, manager, provider } = await boot({ chat: [{ use_tools: [{ tool: "runs_list" }] }, { use_tools: [{ tool: "run_read", id: "RUN" }, { tool: "run_read", id: "nope" }] }, "It was sent back."] });
    const run = (await (await post("/api/runs", { source: "demo" })).json()) as RunSummary;
    await watched(manager, run.id, (event) => {
      if (event.type === "approval.requested") manager.approve(run.id, { approved: false, note: "Too wide." });
    });
    (provider as unknown as { script: Record<string, ScriptedReply[]> }).script["chat"]![1] = { use_tools: [{ tool: "run_read", id: run.id }, { tool: "run_read", id: "nope" }] };
    const chat = (await (await post("/api/chats")).json()) as ChatSummary;
    const hearing = listen(url, chat.id);
    await post(`/api/chats/${chat.id}/messages`, { text: "What happened to my last run?" });
    expect((await hearing).events.at(-1)).toMatchObject({ type: "chat.answered", text: "It was sent back." });
    expect(provider?.requests[1]?.prompt).toContain(`- ${run.id} | rejected | `);
    const last = provider?.requests[2]?.prompt ?? "";
    expect(last).toContain("# Add text utilities: slugify and truncate\nStatus: rejected (Too wide.)");
    expect(last).toContain("- AC-1: slugify lowercases its input");
    expect(last).toContain('There is no run with the id "nope".');
  });

  it("is shown what the team said it could not do, so it never says that all of a request was done", () => {
    const at = { runId: "r1", at: "2026-11-18T08:00:00.000Z" };
    const prd = {
      title: "Add an about command",
      problem: "The app cannot say what it is.",
      goals: ["An about command"],
      nonGoals: [],
      constraints: [],
      acceptanceCriteria: [{ id: "AC-1", statement: "about prints one line." }],
      cannotDo: [{ asked: "Search the web for the newest long-term-support line", why: "Nobody on this team has web search." }],
      hasUserInterface: false,
    };
    const digest = runDigest([
      { ...at, seq: 1, type: "run.started", request: { title: "Add an about command", body: "Search the web, and add about." }, developers: 1, limits: { maxModelCalls: 10, maxTokens: 1000 }, models: { fast: "m", strong: "m", roles: {} } } as RunEvent,
      { ...at, seq: 2, type: "artifact.accepted", role: "product_owner", agent: "product-owner", kind: "prd", artifact: prd },
      { ...at, seq: 3, type: "run.finished", status: "succeeded", cannotDo: 1 },
    ]);
    expect(digest).toContain("## Requirements\nThe app cannot say what it is.\n- AC-1: about prints one line.\n\n## Asked for, and the team said it has no way to do it\n- Search the web for the newest long-term-support line (Nobody on this team has web search.)");
    // Requirements from before there was such a place say nothing of it.
    const { cannotDo: _none, ...older } = prd;
    expect(runDigest([{ ...at, seq: 1, type: "artifact.accepted", role: "product_owner", agent: "product-owner", kind: "prd", artifact: older }])).not.toContain("no way to do it");
  });

  it("spends from the same day as the runs, and stops when the day is used up", async () => {
    const { post, get, url } = await boot({ chat: ["First answer.", "Second answer."] }, { dailyTokens: 60 });
    const chat = (await (await post("/api/chats")).json()) as ChatSummary;
    const hearing = listen(url, chat.id);
    expect((await post(`/api/chats/${chat.id}/messages`, { text: "Hello." })).status).toBe(202);
    const heard = await hearing;
    const used = heard.events.reduce((sum, e) => (e.type === "model.responded" ? sum + e.inputTokens + e.outputTokens : sum), 0);
    expect(used).toBeGreaterThan(60);
    expect((await get<{ usage: { tokens: number; limit: number } }>("/api/state")).usage).toEqual(expect.objectContaining({ tokens: used, limit: 60 }));
    const refused = await post(`/api/chats/${chat.id}/messages`, { text: "More?" });
    expect(refused.status).toBe(429);
    expect(((await refused.json()) as { error: string }).error).toContain("Today's token limit is used up, so the aide cannot answer");
  });

  it("can be stopped in the middle of an answer, and says what it cannot do", async () => {
    const { post, url } = await boot({ chat: ["A long answer that arrives a few letters at a time, slowly enough to be stopped."] }, { pace: { chunkChars: 3, delayMs: 15 } });
    const chat = (await (await post("/api/chats")).json()) as ChatSummary;
    const error = async (response: Response): Promise<string> => ((await response.json()) as { error: string }).error;
    expect(await error(await post(`/api/chats/${chat.id}/messages`, { text: "   " }))).toBe("Write something to send.");
    expect((await post(`/api/chats/${chat.id}/stop`)).status).toBe(409);

    const hearing = listen(url, chat.id);
    expect((await post(`/api/chats/${chat.id}/messages`, { text: "Go on." })).status).toBe(202);
    const busy = await post(`/api/chats/${chat.id}/messages`, { text: "And another thing." });
    expect(busy.status).toBe(409);
    expect(await error(busy)).toBe("The aide is still answering. Wait for it, or stop it.");
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect((await post(`/api/chats/${chat.id}/stop`)).status).toBe(200);
    const heard = await hearing;
    expect(heard.events.at(-1)).toMatchObject({ type: "chat.failed", reason: "stopped by you" });
    expect(heard.text.length).toBeGreaterThan(0);
    expect(heard.text.length).toBeLessThan(60);

    expect((await post("/api/chats/no-such-chat/messages", { text: "x" })).status).toBe(404);
    expect((await post(`/api/chats/${chat.id}/messages`, { text: "x" }, {})).status).toBe(403);
  });

  it("needs a model, and says so", async () => {
    const { post } = await boot(undefined);
    const chat = (await (await post("/api/chats")).json()) as ChatSummary;
    const refused = await post(`/api/chats/${chat.id}/messages`, { text: "Hello?" });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toBe("The aide needs a model. Add a model key under Settings.");
  });
});

describe("the wiki, from the app", () => {
  it("is shown to the team at the start of a run, and a run that is continued looks again", async () => {
    const { post, manager, wiki } = await boot(undefined);
    await wiki.write({ title: "Text utilities", summary: "Conventions for slugify and truncate helpers.", body: "One function a module." }, "you");
    const run = (await (await post("/api/runs", { source: "demo" })).json()) as RunSummary;
    await watched(manager, run.id, (event) => {
      if (event.type === "task.assigned") void post(`/api/runs/${run.id}/stop`);
      if (event.type === "approval.requested") manager.approve(run.id, { approved: true });
    });
    const first = await manager.events(run.id);
    expect(first[1]).toMatchObject({ type: "wiki.consulted", pages: [{ slug: "text-utilities", title: "Text utilities" }], of: 1 });
    expect(first.at(-1)).toMatchObject({ type: "run.finished", reason: "stopped by you" });
    expect((await post(`/api/runs/${run.id}/continue`)).status).toBe(200);
    await new Promise<void>((resolve) => {
      const stop = manager.subscribe(run.id, (message) => {
        if (message.type === "end") {
          stop();
          resolve();
        }
      });
    });
    const all = await manager.events(run.id);
    expect(all.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    expect(all.filter((e) => e.type === "wiki.consulted")).toHaveLength(1);
  });


  it("lets the person write, read and remove pages, and says what is wrong with the wiki", async () => {
    const { post, get } = await boot(undefined);
    const written = await post("/api/wiki/pages", { title: "House rules", summary: "How we work.", body: "Small pages. See [[testing]]." });
    expect(written.status).toBe(200);
    expect(await written.json()).toMatchObject({ slug: "house-rules", by: "you", links: ["testing"] });
    const all = await get<{ pages: { slug: string }[]; health: { missing: unknown[] }; log: string[]; schema: string }>("/api/wiki");
    expect(all.pages.map((p) => p.slug)).toEqual(["house-rules"]);
    expect(all.health.missing).toEqual([{ from: "house-rules", to: "testing" }]);
    expect(all.log.at(-1)).toMatch(/^\[\d{4}-\d\d-\d\d\] new \| House rules \(by you\)$/);
    expect(all.schema).toContain("How this wiki is kept");
    expect((await get<{ nodes: { id: string; missing: boolean }[] }>("/api/wiki/graph")).nodes).toMatchObject([{ id: "house-rules", missing: false }, { id: "testing", missing: true }]);

    const bad = await post("/api/wiki/pages", { title: "???", body: "x" });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toContain("A page needs a title");
    expect((await fetch(`${server?.url}/api/wiki/pages/nothing`)).status).toBe(404);
    expect((await post("/api/wiki/pages", { title: "x", body: "y" }, {})).status).toBe(403);
    expect((await post("/api/wiki/pages/house-rules/remove")).status).toBe(200);
    expect((await get<{ pages: unknown[] }>("/api/wiki")).pages).toEqual([]);
  });
});
