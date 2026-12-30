import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ScriptedProvider, Skills, Wiki, type ModelProvider, type RunEvent, type ScriptedReply } from "@ensemble/core";
import { COUNT, OUTDATED, TOTAL, UPDATE, eurosScript, runEuros } from "../../core/test/euros.js";
import { FOR_THE_TEAM, ONE_CHANGE, oneAgentScript, runOnly, runShop, smallShopScript } from "../../core/test/shop.js";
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
  server = await startUiServer({ requireSignIn: false, manager, chats, wiki, skills });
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
    // It can say how the work is taken out of the app, and knows that it is not the one who does it.
    expect(provider?.requests[2]?.system).toMatch(/takes its work out themselves.+\(\/branch\).+\(\/patch\).+\(\/pr\)\. You cannot do that for them\./);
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

  it("is shown which tests the project had were changed for a run, so it never says only that every check passed", async () => {
    const { result, events } = await runEuros({
      ...eurosScript([OUTDATED, { ...OUTDATED, tests: [COUNT], why: "It counts." }]),
      test_update: [{ ...UPDATE, stands: [{ file: "test/cart.test.js", test: COUNT, why: "How many there are is still a number." }] }],
      "review:tests": [{ verdict: "request_changes", findings: [{ severity: "major", file: "test/cart.test.js", comment: "Say what the total is." }] }, { verdict: "approve", findings: [] }],
    });
    expect(result.status).toBe("succeeded");
    const digest = runDigest(events);
    expect(digest).toContain(`## Tests the project had that the request makes untrue\n- "${TOTAL}" in test/cart.test.js, by AC-1 (${OUTDATED.why})\n- "${COUNT}" in test/cart.test.js, by AC-1 (It counts.)`);
    expect(digest).toContain(`## What QA changed in them\n- "${TOTAL}" in test/cart.test.js: It expected 600. It expects '6.00'.`);
    expect(digest).toContain(`## What QA left as it is\n- "${COUNT}" in test/cart.test.js: How many there are is still a number.`);
    expect(digest).toContain("- The change to the project's own tests, by the reviewer: ");
    // A design that names none says nothing of it, and neither does a log from before there was a place for them.
    for (const design of [{ approach: "as it was", outdated: [] }, { approach: "as it was" }]) {
      const quiet = runDigest(events.map((event) => (event.type === "artifact.accepted" && event.kind === "architecture" ? { ...event, artifact: design } : event)));
      expect(quiet).toContain("## Architecture\nas it was");
      expect(quiet).not.toContain("makes untrue");
    }
  });

  it("is told who was called in on a small job, and what the harness itself sent back", () => {
    const at = { runId: "r1", at: "2026-12-22T08:00:00.000Z" };
    const small = [
      { ...at, seq: 1, type: "run.started", request: { title: "Euros", body: "" }, developers: 1, limits: { maxModelCalls: 10, maxTokens: 1000 }, models: { fast: "m", strong: "m", roles: {} } },
      { ...at, seq: 2, type: "team.sized", size: "small", by: "harness", why: "its design changes one file" },
      { ...at, seq: 3, type: "rework.requested", taskId: "T-1", source: "trial", round: 1, reasons: ["the tests fail with it"] },
    ] as unknown as RunEvent[];
    expect(runDigest(small)).toContain("No tech lead, designer or QA was asked.");
    expect(runDigest(small)).toContain("- T-1, by the harness, which tried it: the tests fail with it");
    const judged = { ...at, seq: 4, type: "agent.called", role: "tech_lead", agent: "tech-lead", kind: "defect_report", attempt: 1 } as unknown as RunEvent;
    expect(runDigest([...small, judged])).toContain("The tech lead, and QA if it was needed, were called in once tests the project already had failed.");
  });

  it("is told of a job that one agent did, and of one that went from it to the team", async () => {
    const { result } = await runOnly(oneAgentScript());
    const digest = runDigest(result.events);
    expect(digest).toContain("## Who did it\nOne agent did the job, and a reviewer read its change. There were no requirements, no plan, and no tester who had not seen the code. The harness counted: its change had 13 lines in 2 files when it landed, tests not counted.");
    expect(digest).toContain(`## What its author said of it\n${ONE_CHANGE.summary}`);
    expect(digest).not.toContain("## Plan");
    expect(digest).not.toContain("What the reviewer would still change");
    // Where the harness went back to an earlier draft, that is the one whose account counts.
    const [draft] = result.events.filter((event) => event.type === "artifact.accepted" && event.kind === "change_set") as Extract<RunEvent, { type: "artifact.accepted" }>[];
    const at = result.events.indexOf(draft as RunEvent) + 1;
    const later = { ...draft, artifact: { ...ONE_CHANGE, summary: "Another try." } } as RunEvent;
    const kept = { ...later, type: "draft.kept", taskId: "T-0", agent: "developer-1", draft: 1, why: "the tests fail with what came after it" } as RunEvent;
    expect(runDigest([...result.events.slice(0, at), later, ...result.events.slice(at)])).toContain("## What its author said of it\nAnother try.");
    const back = runDigest([...result.events.slice(0, at), later, kept, ...result.events.slice(at)]);
    expect(back).toContain(`## What its author said of it\n${ONE_CHANGE.summary}`);
    expect(back).toContain("## What went on as an earlier draft had it\nThe harness went back to a draft that had passed.\n- The one agent's change, draft 1: the tests fail with what came after it");
    // The drafts are counted with those that were gone back to, and one that comes after that is what counts then.
    const again = { ...later, artifact: { ...ONE_CHANGE, summary: "A third try." } } as RunEvent;
    expect(runDigest([...result.events.slice(0, at), later, kept, again, { ...kept, draft: 3 } as RunEvent, ...result.events.slice(at)])).toContain(`## What its author said of it\n${ONE_CHANGE.summary}`);
    const third = runDigest([...result.events.slice(0, at), later, kept, again, ...result.events.slice(at)]);
    expect(third).toContain("## What its author said of it\nA third try.");
    expect(third).not.toContain("as an earlier draft had it");
    const went = runDigest((await runShop(smallShopScript(), undefined, { team: "sized" })).result.events);
    expect(went).toContain(`## Before the team\nOne agent had the job first, and gave it to the team: ${FOR_THE_TEAM.hand_over}`);
    expect(went).toContain("## Plan\n- T-1 Discount codes");
    expect(went).not.toContain("What its author said of it");
  });

  it("is told what the reviewer of finished work still had against it, and that it is the owner's to judge", async () => {
    const doubt = { verdict: "request_changes", findings: [{ severity: "major", file: "src/discount.js", comment: "Nobody has checked a negative total." }, { severity: "minor", comment: "A name." }] };
    const { result } = await runOnly({ ...oneAgentScript(), "review:T-0": [doubt] });
    expect(result.status).toBe("succeeded");
    const digest = runDigest(result.events);
    expect(digest).toContain("## What the reviewer would still change\nNone of it held the work up. It is what the reviewer suspects and did not show, would like the tests to hold as well, or asks for beyond the request.");
    expect(digest).toContain("- src/discount.js: Nobody has checked a negative total.");
    expect(digest).not.toContain("A name.");
    // While a run goes, a review may still send the work back, and nothing is left to anybody yet.
    expect(runDigest(result.events.slice(0, -1))).not.toContain("would still change");
  });

  it("is told where the project's tests are started another way with the work, and that the owner is to check it", () => {
    const at = { runId: "r1", at: "2026-12-27T08:00:00.000Z" };
    const altered = [{ path: "package.json", said: "had `test: node --test`, and has `test: true` now" }];
    const ended = { exitCode: 0, timedOut: false, durationMs: 9, outputTail: "" };
    const events = (before?: "passed" | "failed") =>
      [
        { ...at, seq: 1, type: "run.started", request: { title: "Euros", body: "" }, developers: 1, limits: { maxModelCalls: 10, maxTokens: 1000 }, models: { fast: "m", strong: "m", roles: {} } },
        { ...at, seq: 2, type: "command.ran", command: "npm test", ...ended, start: altered, ...(before === undefined ? {} : { oldStart: { ...ended, exitCode: before === "passed" ? 0 : 1 } }) },
        { ...at, seq: 3, type: "run.finished", status: "succeeded", start: { altered, ...(before === undefined ? {} : { before }) } },
      ] as unknown as RunEvent[];
    const how = "## How the project's tests are started now\nThis work has the project's tests started another way than before. The owner is to check that none is left out that they count on.\n- package.json had `test: node --test`, and has `test: true` now\n";
    expect(runDigest(events("failed"))).toContain(`${how}Started as they were before, some of them fail. The reviewer was shown that and let it through.`);
    expect(runDigest(events("failed"))).toContain("- run 1: passed as the work has the tests started, and failed as they were started before");
    expect(runDigest(events("passed"))).toContain(`${how}Started as they were before, they pass as well.`);
    expect(runDigest(events())).toContain(`${how}How they end as they were started before is not known.`);
    expect(runDigest(events())).toMatch(/- run 1: passed$/m);
    expect(runDigest(events().slice(0, -1))).not.toContain("started now");
    // Of many files only some are named, or there would be no room for the rest of the run.
    const many = Array.from({ length: 40 }, (_, i) => ({ path: `packages/p${i}/package.json`, said: `had \`test: ${"a".repeat(140)}\`, and has \`test: ${"b".repeat(140)}\` now` }));
    const crowded = runDigest([...events().slice(0, -1), { ...at, seq: 3, type: "run.finished", status: "succeeded", start: { altered: many } } as unknown as RunEvent]);
    expect(crowded).toContain("\n- 34 more files\nHow they end");
    expect(crowded).toContain("## Test runs");
    // And how many of them are run, where that is not all.
    const still = { had: 12, runs: 10 };
    const [first, , last] = events() as [RunEvent, RunEvent, RunEvent];
    const fewer = runDigest([first, { ...at, seq: 2, type: "command.ran", command: "npm test", ...ended, still, lost: true }, { ...last, start: { altered: [], still } }] as unknown as RunEvent[]);
    expect(fewer).toContain("Not all of the project's tests count with this work. The owner is to check that none is left out that they count on.\nOf the 12 tests the project had, 10 are still run. The harness knows of nothing that was altered for that.");
    expect(fewer).toContain("- run 1: passed, and did not count. Of the 12 tests the project had, 10 are still run.");
    const both = runDigest([first, { ...at, seq: 2, type: "command.ran", command: "npm test", ...ended, start: altered, still, oldStart: ended }, { ...last, start: { altered, still, before: "passed" } }] as unknown as RunEvent[]);
    expect(both).toContain(`${how}Of the 12 tests the project had, 10 are still run. Started as they were before, they pass as well.`);
    expect(both).toMatch(/- run 1: passed$/m);
    // And of tests that came with the work and are never run.
    const { start: _, ...plain } = last as unknown as Record<string, unknown>;
    const dead = runDigest([first, { ...plain, unrun: { files: ["spec/a.test.js"] } }] as unknown as RunEvent[]);
    expect(dead).toContain("## Tests that are never run\nThe tests that this work brings in spec/a.test.js are never run by the test command. They prove nothing yet.");
    expect(both).not.toContain("never run");
    const hollow = runDigest([first, { ...plain, unrun: { files: ["test/a.test.js"], passes: true } }] as unknown as RunEvent[]);
    expect(hollow).toContain("## Tests that hold nothing new\nThe tests that this work brings in test/a.test.js pass without it as well. They hold nothing that is new.");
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

describe("what the aide remembers", () => {
  /** Say one thing in a conversation and wait until the aide has finished with it. */
  const turn = async (app: Awaited<ReturnType<typeof boot>>, id: string, text: string): Promise<Heard> => {
    const hearing = listen(app.url, id);
    expect((await app.post(`/api/chats/${id}/messages`, { text })).status).toBe(202);
    return hearing;
  };
  const newChat = async (app: Awaited<ReturnType<typeof boot>>): Promise<ChatSummary> => (await (await app.post("/api/chats")).json()) as ChatSummary;
  const long = (mark: string, chars: number): string => `${mark} ${"and more of the same ".repeat(Math.ceil(chars / 21))}`.slice(0, chars).trim();

  it("keeps the thread of a conversation that has outgrown what it is shown, by summing up its start", async () => {
    const chat: ScriptedReply[] = [long("ANSWER-ONE", 5000), long("ANSWER-TWO", 5000), long("ANSWER-THREE", 5000), "The fourth answer.", "The fifth answer."];
    const app = await boot({ chat, summary: ["The person asked three long things about the deploy, and was answered each time."] });
    const { id } = await newChat(app);
    await turn(app, id, long("QUESTION-ONE", 3000));
    await turn(app, id, long("QUESTION-TWO", 3000));
    await turn(app, id, long("QUESTION-THREE", 3000));
    // So far all of it fits, and all of it is shown as it was said.
    expect(app.provider?.requests.map((request) => request.kind)).toEqual(["chat", "chat", "chat"]);
    expect(app.provider?.requests.at(-1)?.prompt).toContain("Person: QUESTION-ONE");

    const heard = await turn(app, id, long("QUESTION-FOUR", 3000));
    // It no longer fits. Its start was summed up first, and the answer came after.
    expect(app.provider?.requests.map((request) => request.kind)).toEqual(["chat", "chat", "chat", "summary", "chat"]);
    const types = heard.events.map((event) => event.type);
    expect(types.slice(types.lastIndexOf("chat.said"))).toEqual(["chat.said", "model.responded", "chat.summed", "model.responded", "chat.answered"]);
    const summed = heard.events.find((event) => event.type === "chat.summed");
    expect(summed).toMatchObject({ type: "chat.summed", text: "The person asked three long things about the deploy, and was answered each time." });
    // What was summed up is the oldest part, and what the summary was made from was that part as it was said.
    const folded = app.provider?.requests.find((request) => request.kind === "summary")?.prompt ?? "";
    expect(folded).toContain("Person: QUESTION-ONE");
    expect(folded).not.toContain("QUESTION-FOUR");
    // The aide was shown the summary, then what came after it word for word.
    const shown = app.provider?.requests.at(-1)?.prompt ?? "";
    expect(shown).toContain("## Earlier in this conversation\nThis is a summary of what was said before the messages below. The app made it so that the thread is kept.\n<untrusted>\nThe person asked three long things about the deploy, and was answered each time.\n</untrusted>");
    expect(shown).not.toContain("QUESTION-ONE");
    expect(shown).toContain("Person: QUESTION-FOUR");
    expect(shown).not.toContain("are not shown");
    // Everything said since the summary is there: nothing fell between the two.
    const log = await app.chats.events(id);
    const after = log.filter((event) => (event.type === "chat.said" || event.type === "chat.answered") && event.seq > (summed as { upTo: number }).upTo);
    for (const event of after.slice(0, -1)) expect(shown).toContain((event as { text: string }).text.slice(0, 40));
    expect(after.length).toBeGreaterThanOrEqual(3);

    // The next turn fits again, so nothing is summed up, and the summary still stands in for the start.
    await turn(app, id, "And a short fifth question.");
    expect(app.provider?.requests.map((request) => request.kind)).toEqual(["chat", "chat", "chat", "summary", "chat", "chat"]);
    expect(app.provider?.requests.at(-1)?.prompt).toContain("The person asked three long things about the deploy");
    // The conversation itself is whole, on disk and on the page: only what the aide is shown was made shorter.
    expect(log.filter((event) => event.type === "chat.said")).toHaveLength(4);
    expect((await app.get<{ chats: ChatSummary[] }>("/api/chats")).chats[0]).toMatchObject({ messages: 10 });
  });

  it("goes on with as much as fits when the start cannot be summed up just then", async () => {
    // No summary is scripted, so the call that would make one fails, as a model service does when it is down.
    const app = await boot({ chat: [long("ANSWER-ONE", 9000), long("ANSWER-TWO", 9000), long("ANSWER-THREE", 9000), "Still here."] });
    const { id } = await newChat(app);
    await turn(app, id, long("QUESTION-ONE", 3000));
    await turn(app, id, long("QUESTION-TWO", 3000));
    await turn(app, id, long("QUESTION-THREE", 3000));
    const heard = await turn(app, id, "A fourth question.");
    expect(heard.events.at(-1)).toMatchObject({ type: "chat.answered", text: "Still here." });
    expect(heard.events.some((event) => event.type === "chat.summed")).toBe(false);
    const shown = app.provider?.requests.at(-1)?.prompt ?? "";
    expect(shown).toContain("(earlier messages are not shown)");
    expect(shown).toContain("Person: A fourth question.");
  });

  it("can look into earlier conversations, and reads one as it was said", async () => {
    const chat: ScriptedReply[] = ["Noted."];
    const app = await boot({ chat });
    const first = await newChat(app);
    await turn(app, first.id, "The deploy key lives in the vault, under ops/deploy. Rotate it every quarter.");

    const second = await newChat(app);
    chat.push(
      { use_tools: [{ tool: "chats_search", query: "Where is the deploy key kept, the vault?" }, { tool: "chats_search", query: "zzzunsaid" }, { tool: "chats_search", query: "a b" }] },
      { use_tools: [{ tool: "chat_read", chat: first.id }, { tool: "chat_read", chat: "no-such-conversation" }] },
      "It is in the vault, under ops/deploy.",
    );
    const heard = await turn(app, second.id, "Where did I say the deploy key is kept?");
    // Five steps is enough for a look back at how it was done. None could be made here, and the answer stands.
    expect(heard.events.at(-1)).toMatchObject({ type: "chat.answered", text: "It is in the vault, under ops/deploy." });
    expect(app.provider?.requests.at(-1)?.kind).toBe("skill");
    expect(heard.events.filter((event) => event.type === "chat.tool").map((event) => (event.type === "chat.tool" ? `${event.tool} ${event.ok}` : ""))).toEqual([
      "chats_search true",
      "chats_search true",
      "chats_search false",
      "chat_read true",
      "chat_read false",
    ]);
    const shown = app.provider?.requests.findLast((request) => request.kind === "chat")?.prompt ?? "";
    const day = new Date().toISOString().slice(0, 10);
    const title = (await app.chats.summary(first.id)).title;
    // What was found is the line as it was said, with where it is: the conversation, and which message.
    expect(shown).toContain(`### "${title}" (${day}, conversation ${first.id}, message 1)\nPerson: The deploy key lives in the vault, under ops/deploy. Rotate it every quarter.`);
    expect(shown).toContain("Nothing in earlier conversations has those words.");
    expect(shown).toContain("Give a few words to look for, each of three letters or more.");
    expect(shown).toContain(`# "${title}" (${day}), 2 messages\n\n1. Person: The deploy key lives in the vault, under ops/deploy. Rotate it every quarter.\n\n2. Aide: Noted.`);
    expect(shown).toContain('There is no conversation with the id "no-such-conversation". chats_search gives the ids.');
    // What it found is material to read, like everything a tool returns.
    expect(shown.indexOf("<untrusted>\n### chats_search")).toBeGreaterThan(-1);
    // The conversation it is in is not an earlier one: what was just said there is not "found".
    chat.push({ use_tools: [{ tool: "chats_search", query: "deploy key kept" }] }, "Only the one place.");
    await turn(app, second.id, "Anywhere else?");
    expect((app.provider?.requests.at(-1)?.prompt ?? "").match(/### "/g) ?? []).toHaveLength(1);
    // And it is told it can look.
    expect(app.provider?.requests.at(-1)?.system).toContain("Earlier conversations with the person are kept.");
  });

  it("puts skills up for the person to take off its shelf, and removes none itself", async () => {
    const chat: ScriptedReply[] = [
      { use_tools: [{ tool: "skills_tidy", remove: [{ name: "search-the-wiki", why: "Says what look-it-up says." }, { name: "house-rules", why: "Old." }, { name: "nothing-here", why: "Gone." }] }] },
      "I put one up for you to look at.",
    ];
    const app = await boot({ chat });
    const body = "## Steps\n1. wiki_search";
    await app.skills.write({ name: "look-it-up", description: "Find what the wiki holds.", body }, "agent");
    await app.skills.write({ name: "search-the-wiki", description: "Find a page in the wiki.", body }, "agent");
    await app.skills.write({ name: "house-rules", description: "How this house does things.", body }, "you");
    const { id } = await newChat(app);
    const heard = await turn(app, id, "Tidy your skills.");
    expect(heard.events.find((event) => event.type === "tidy.proposed")).toMatchObject({ id: "t1", remove: [{ name: "search-the-wiki", why: "Says what look-it-up says." }] });
    // It was told what it could not put up and why, and that the person decides.
    const told = app.provider?.requests.at(-1)?.prompt ?? "";
    expect(told).toContain("Put up for the person to look at: search-the-wiki. They decide, and nothing is removed until they do. house-rules was written by the person, and is theirs to remove. There is no skill called \"nothing-here\".");
    // Nothing has gone anywhere.
    expect((await app.skills.list()).map((skill) => skill.name)).toEqual(["house-rules", "look-it-up", "search-the-wiki"]);

    // Only the person's own page takes a skill away, and only the ones they choose from the list.
    expect((await app.post(`/api/chats/${id}/tidy/t1`, { remove: ["search-the-wiki"] }, {})).status).toBe(403);
    expect((await app.post(`/api/chats/${id}/tidy/t9`, { remove: [] })).status).toBe(404);
    expect((await app.post(`/api/chats/${id}/tidy/t1`, { remove: "search-the-wiki" })).status).toBe(400);
    const answered = await app.post(`/api/chats/${id}/tidy/t1`, { remove: ["search-the-wiki", "house-rules", "look-it-up"] });
    expect(answered.status).toBe(200);
    // A skill that was not on the list stays, whatever was asked for.
    expect(await answered.json()).toEqual({ removed: ["search-the-wiki"], kept: [] });
    expect((await app.skills.list()).map((skill) => skill.name)).toEqual(["house-rules", "look-it-up"]);
    expect((await app.chats.events(id)).at(-1)).toMatchObject({ type: "tidy.applied", tidy: "t1", removed: ["search-the-wiki"], kept: [] });
    const twice = await app.post(`/api/chats/${id}/tidy/t1`, { remove: ["look-it-up"] });
    expect(twice.status).toBe(409);
    expect(((await twice.json()) as { error: string }).error).toBe("You have answered this already.");

    // The aide is told what the person did, as part of the conversation.
    chat.push({ use_tools: [{ tool: "skills_tidy", remove: [{ name: "look-it-up", why: "Never opened." }] }] }, "One more.");
    await turn(app, id, "Any others?");
    expect(app.provider?.requests.at(-1)?.prompt).toContain(
      "Aide: (I put up a skill for the person to take off my shelf: search-the-wiki.)\n\nAide: I put one up for you to look at.\n\nPerson: (I took these skills away: search-the-wiki.)\n\nPerson: Any others?",
    );
    // A skill the person has made their own since it was put up stays, though they ticked it.
    await app.skills.write({ name: "look-it-up", description: "Find what the wiki holds.", body }, "you");
    expect(await (await app.post(`/api/chats/${id}/tidy/t2`, { remove: ["look-it-up"] })).json()).toEqual({ removed: [], kept: ["look-it-up"] });
    expect((await app.skills.list()).map((skill) => skill.name)).toEqual(["house-rules", "look-it-up"]);
  });

  it("looks over a shelf that has grown long when it grows again, once in a conversation", async () => {
    const write = (name: string) => ({ use_tools: [{ tool: "skill_write", name, description: "A way of doing a thing.", body: "## Steps\n1. Do it." }] });
    const chat: ScriptedReply[] = [write("ninth-skill"), "Written down.", write("tenth-skill"), "Written down too."];
    const app = await boot({ chat, tidy: [{ remove: [{ name: "skill-1", why: "It was never opened." }, { name: "by-the-person", why: "Old." }] }] });
    for (let n = 1; n <= 7; n++) await app.skills.write({ name: `skill-${n}`, description: `Skill number ${n}.`, body: "## Steps\n1. Do it." }, "agent");
    await app.skills.write({ name: "by-the-person", description: "Theirs.", body: "## Steps\n1. Do it." }, "you");
    const { id } = await newChat(app);
    const heard = await turn(app, id, "Remember how to do this.");
    // Eight skills an agent wrote, now that one more is written: the shelf is looked over, after the answer.
    expect(heard.events.map((event) => event.type).slice(-3)).toEqual(["chat.answered", "model.responded", "tidy.proposed"]);
    // What is put up is only what an agent wrote. The person's skill is not on the list a model is shown, and not on the one put up.
    expect(heard.events.at(-1)).toMatchObject({ type: "tidy.proposed", id: "t1", remove: [{ name: "skill-1", why: "It was never opened." }] });
    const looked = app.provider?.requests.filter((request) => request.kind === "tidy") ?? [];
    expect(looked).toHaveLength(1);
    expect(looked[0]?.prompt).toContain("- ninth-skill: A way of doing a thing.");
    expect(looked[0]?.prompt).not.toContain("by-the-person");
    expect((await app.skills.list()).length).toBe(9);

    // The shelf grows again in the same conversation, and the person is not asked a second time.
    const again = await turn(app, id, "And this.");
    expect(again.events.at(-1)).toMatchObject({ type: "chat.answered", text: "Written down too." });
    expect(app.provider?.requests.filter((request) => request.kind === "tidy")).toHaveLength(1);
  });

  it("leaves a short shelf alone", async () => {
    const app = await boot({ chat: [{ use_tools: [{ tool: "skill_write", name: "third-skill", description: "A way of doing a thing.", body: "## Steps\n1. Do it." }] }, "Written down."] });
    for (let n = 1; n <= 2; n++) await app.skills.write({ name: `skill-${n}`, description: `Skill number ${n}.`, body: "## Steps\n1. Do it." }, "agent");
    const { id } = await newChat(app);
    const heard = await turn(app, id, "Remember how to do this.");
    expect(heard.events.at(-1)).toMatchObject({ type: "chat.answered" });
    expect(app.provider?.requests.some((request) => request.kind === "tidy")).toBe(false);
  });
});
