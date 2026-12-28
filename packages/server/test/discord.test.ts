import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ScriptedProvider, Skills, Wiki, demoScript, detectSandbox, type ModelProvider, type ModelRequest, type RunEvent, type ScriptedReply } from "@ensemble/core";
import { ChatManager, DiscordBot, OutsideAccess, RunManager, SettingsStore, discordParts, discordText, planSays, startUiServer, type DiscordView, type RunSummary } from "../src/index.js";
import { discordStandIn, type DiscordStandIn, type Person, type Posted } from "./fixtures/discord-stand-in.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL_SERVER = path.join(HERE, "fixtures", "tool-server.mjs");
const OWNER: Person = { id: "100000000000000001", username: "rami", global_name: "Rami" };
const STRANGER: Person = { id: "100000000000000002", username: "someone" };
/** A token of the right shape that Discord does not know. */
const UNKNOWN = "OTk5OTk5OTk5OTk5OTk5OTk5.Gzzzzz.a-token-discord-has-never-heard-of-0000";

const closing: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

async function until<T>(read: () => Promise<T | undefined | false> | T | undefined | false, what: string, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await read();
    if (found !== undefined && found !== false) return found;
    if (Date.now() > end) throw new Error(`waited too long for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
/** Long enough for something to have happened if it was going to. */
const aWhile = (ms = 150): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface Boot {
  chat?: ScriptedReply[];
  script?: Record<string, ScriptedReply[]>;
  heartbeatMs?: number;
  dataDir?: string;
  discord?: DiscordStandIn;
  /** Make a call to the aide's model wait, to stand where a model would be taking its time. */
  hold?: (request: ModelRequest) => Promise<void>;
}

/** Something that waits until it is opened. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open = (): void => {};
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

/** The app beside a stand-in for Discord, with the bot's line a real one. */
async function boot(options: Boot = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "ensemble-discord-test-"));
  const dataDir = options.dataDir ?? path.join(root, "data");
  const notes = path.join(root, "notes");
  await mkdir(path.join(notes, "src"), { recursive: true });
  await mkdir(dataDir, { recursive: true });
  await writeFile(path.join(notes, "README.md"), "# Notes\nA small project.\n");
  await writeFile(path.join(notes, "src", "notes.js"), "export const count = (notes) => notes.length;\n");
  const discord = options.discord ?? (await discordStandIn(options.heartbeatMs === undefined ? {} : { heartbeatMs: options.heartbeatMs }));
  if (options.discord === undefined) closing.push(() => discord.close());

  const store = await SettingsStore.open(dataDir);
  const sandbox = await detectSandbox({ mode: "off" });
  const provider = new ScriptedProvider({ ...demoScript(), ...(options.chat === undefined ? {} : { chat: options.chat }), ...options.script }, { chunkChars: 400, delayMs: 0 });
  const wiki = await Wiki.open(path.join(dataDir, "wiki"));
  const skills = await Skills.open(path.join(dataDir, "skills"));
  const outside = new OutsideAccess({ store, dataDir, webKey: () => undefined, sandbox: async () => sandbox });
  const manager = new RunManager({ dataDir, wiki, samples: { notes }, sandbox, provider: () => provider, defaultModel: "app-model", dailyTokens: () => 0, demoPace: { chunkChars: 400, delayMs: 0 }, outside: (request) => outside.forRun(request) });
  const { hold } = options;
  const aide: ModelProvider =
    hold === undefined
      ? provider
      : {
          name: provider.name,
          complete: async (request) => {
            await hold(request);
            return provider.complete(request);
          },
        };
  const chats = new ChatManager({ dataDir, wiki, skills, runs: manager, outside, model: () => "test-model", provider: () => aide });
  const bot = new DiscordBot({ store, runs: manager, chats, api: discord.api, retryMs: 20, random: () => 0.1 });
  manager.watchAll((heard) => bot.heard(heard));
  const server = await startUiServer({ requireSignIn: false, manager, chats, wiki, skills, outside, discord: bot });
  closing.push(async () => {
    bot.close();
    for (const run of await manager.list()) if (run.live) manager.stop(run.id);
    await until(async () => (await manager.list()).every((run) => !run.live), "the runs to stop");
    await outside.close();
    await server.close();
  });

  const post = (route: string, body: unknown = {}): Promise<Response> =>
    fetch(`${server.url}${route}`, { method: "POST", headers: { "content-type": "application/json", "x-ensemble-token": server.token, origin: server.url }, body: JSON.stringify(body) });
  const error = async (response: Response): Promise<string> => ((await response.json()) as { error: string }).error;
  const state = async (): Promise<DiscordView> => ((await (await fetch(`${server.url}/api/state`)).json()) as { discord: DiscordView }).discord;
  /** The messages the bot has posted to the owner that hold some words. */
  const said = (words: string): Posted[] => discord.posted.filter((message) => message.content.includes(words));
  const told = (words: string): Promise<Posted> => until(() => said(words).at(-1), `the bot to say "${words}"`);
  /** Turn the bot on with its token, and wait for its line to be up. */
  const turnOn = async (): Promise<void> => {
    expect((await post("/api/settings/discord", { on: true, token: discord.token })).status).toBe(200);
    await until(async () => (await state()).line === "connected", "the line to be up");
  };
  /** Turn it on, and have the owner send it the code. */
  const paired = async (): Promise<void> => {
    await turnOn();
    const code = (await state()).code?.text ?? "";
    discord.dm(OWNER, code);
    await told("That is the code.");
  };
  const waits = (id: string): Promise<RunSummary> => until(async () => ((await manager.summary(id)).status === "awaiting_approval" ? manager.summary(id) : undefined), "the plan");
  const over = (id: string): Promise<RunSummary> => until(async () => (!(await manager.summary(id)).live ? manager.summary(id) : undefined), "the run to end");
  const events = (id: string): Promise<RunEvent[]> => manager.events(id);
  return { root, dataDir, discord, store, manager, chats, bot, url: server.url, post, error, state, said, told, turnOn, paired, waits, over, events };
}

describe("the bot on Discord", () => {
  it("is off until it is given a token Discord knows, and the token never comes back to a page", async () => {
    const app = await boot();
    expect(await app.state()).toEqual({ on: false, token: false, bot: null, owner: null, code: null, line: "off", last: null });
    const refused = async (body: unknown): Promise<string> => {
      const response = await app.post("/api/settings/discord", body);
      expect(response.status).toBe(400);
      return app.error(response);
    };
    expect(await refused({ on: true })).toBe("The bot needs its token. Paste it here first.");
    expect(await refused({ on: true, token: "nonsense" })).toBe("That does not look like a bot's token. In Discord's developer pages it is under Bot, and it has two dots in it. Paste it with nothing before or after it.");
    expect(await refused({ on: true, token: UNKNOWN })).toBe("Discord does not accept this token.");
    expect(await app.state()).toMatchObject({ on: false, token: false, line: "off" });
    expect(app.discord.lines).toEqual([]);

    const saved = await app.post("/api/settings/discord", { on: true, token: `  ${app.discord.token}\n` });
    expect(saved.status).toBe(200);
    const answer = await saved.text();
    expect(answer).not.toContain(app.discord.token);
    await until(async () => (await app.state()).line === "connected", "the line to be up");
    const now = await app.state();
    // It knows what Discord calls the bot, answers nobody yet, and shows the code that will tell it whom to answer.
    expect(now).toMatchObject({ on: true, token: true, bot: "Ensemble", owner: null, line: "connected", last: null });
    expect(now.code?.text).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(Date.parse(now.code?.until ?? "")).toBeGreaterThan(Date.now());
    // It asked Discord for direct messages and for nothing else.
    expect(app.discord.lines).toEqual([{ kind: "identify", intents: 4096 }]);
    // The token went one way: it is kept where only this account can read it, and no page is sent it.
    const kept = path.join(app.dataDir, "settings.json");
    expect(JSON.parse(await readFile(kept, "utf8"))).toMatchObject({ discord: { on: true, token: app.discord.token, bot: { id: app.discord.bot.id, name: "Ensemble" } } });
    expect((await stat(kept)).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(await (await fetch(`${app.url}/api/state`)).json())).not.toContain(app.discord.token);
  });

  it("answers nobody until someone sends it the code, and after that only them", async () => {
    const app = await boot();
    await app.turnOn();
    const code = (await app.state()).code?.text ?? "";

    // Before the code: a stranger, a wrong guess, and the right code said in a server's channel. Not a word back.
    app.discord.dm(STRANGER, "hello?");
    app.discord.dm(STRANGER, "AAAA-AAAA");
    app.discord.dm(OWNER, code, { guild: "500000000000000001" });
    await aWhile();
    expect(app.discord.posted).toEqual([]);
    expect(await app.state()).toMatchObject({ owner: null });

    // The code, typed as a person types it.
    app.discord.dm(OWNER, ` ${code.toLowerCase().replace("-", " ")} `);
    const welcome = await app.told("That is the code. From now on I answer you, and nobody else.");
    expect(welcome.channel).toBe(app.discord.channelOf(OWNER));
    expect(welcome.content).toContain("`runs` lists the runs");
    expect(await app.state()).toMatchObject({ owner: "Rami", code: null });

    // Anyone else is not answered: not their words, and not the code said again.
    const before = app.discord.posted.length;
    app.discord.dm(STRANGER, "help");
    app.discord.dm(STRANGER, code);
    app.discord.dm(OWNER, "help", { guild: "500000000000000001" });
    await aWhile();
    expect(app.discord.posted).toHaveLength(before);
    // The owner is.
    app.discord.dm(OWNER, "help");
    await until(() => app.discord.posted.length === before + 1, "the answer to help");
    expect(app.discord.posted.at(-1)?.content).toContain("Say anything and it is said to the aide");
    // Nobody is ever notified by name, and no address is unfolded into a preview.
    for (const message of app.discord.posted) expect(message).toMatchObject({ allowedMentions: { parse: [] }, flags: 4 });

    // Forgetting whom it answers makes a new code, and the old one opens nothing.
    expect((await app.post("/api/settings/discord", { unpair: true })).status).toBe(200);
    const again = await app.state();
    expect(again.owner).toBeNull();
    expect(again.code?.text).not.toBe(code);
    const quiet = app.discord.posted.length;
    app.discord.dm(OWNER, code);
    app.discord.dm(OWNER, "help");
    await aWhile();
    expect(app.discord.posted).toHaveLength(quiet);
  });

  it("gives up a code that is being guessed at", async () => {
    const app = await boot();
    await app.turnOn();
    const code = (await app.state()).code?.text ?? "";
    for (let n = 0; n < 5; n++) app.discord.dm(STRANGER, `GUES-S${n}AA`);
    await until(async () => (await app.state()).code === null, "the code to be given up");
    app.discord.dm(OWNER, code);
    await aWhile();
    expect(app.discord.posted).toEqual([]);
    expect(await app.state()).toMatchObject({ owner: null, code: null });
    // The owner asks for another, in the app.
    expect((await app.post("/api/settings/discord", { pair: true })).status).toBe(200);
    const fresh = (await app.state()).code?.text ?? "";
    expect(fresh).not.toBe(code);
    app.discord.dm(OWNER, fresh);
    await app.told("That is the code.");
  });

  it("says what the owner says to the aide, and brings back the answer", async () => {
    const long = Array.from({ length: 60 }, (_, n) => `Paragraph ${n + 1}. ${"It says a little more than the last one did. ".repeat(2).trim()}`).join("\n\n");
    const app = await boot({
      chat: [
        { use_tools: [{ tool: "project_read", project: "notes", path: "src/notes.js" }] },
        "It is one function, `count`. See [the docs](https://example.com/elsewhere) and ask @everyone.",
        long,
      ],
    });
    await app.paired();

    app.discord.dm(OWNER, "What is in the notes project?");
    const answer = await app.told("It is one function");
    // What the aide used is said in a line above its answer, and a link is written out with where it leads.
    expect(answer.content).toBe("-# The aide used: project_read\nIt is one function, `count`. See the docs (https://example.com/elsewhere) and ask @everyone.");
    expect(answer).toMatchObject({ allowedMentions: { parse: [] }, keys: [] });
    expect(app.discord.typing).toBeGreaterThanOrEqual(1);
    // It is a conversation like any other in the app, and its log says where the words were said.
    const [chat] = await app.chats.list();
    expect(chat?.title).toBe("What is in the notes project?");
    const log = await app.chats.events(chat?.id ?? "");
    expect(log.find((event) => event.type === "chat.said")).toMatchObject({ text: "What is in the notes project?", via: "discord" });

    // An answer too long for one message comes in several, each within what Discord takes, and nothing is lost.
    const before = app.discord.posted.length;
    app.discord.dm(OWNER, "Tell me everything.");
    await until(() => app.discord.posted.at(-1)?.content.includes("Paragraph 60."), "the long answer");
    const pieces = app.discord.posted.slice(before);
    expect(pieces.length).toBeGreaterThan(2);
    for (const piece of pieces) expect(piece.content.length).toBeLessThanOrEqual(2000);
    expect(pieces.map((piece) => piece.content).join("\n\n")).toBe(long);
    expect((await app.chats.list()).length).toBe(1);

    // A new conversation, on the owner's word.
    app.discord.dm(OWNER, "New");
    await app.told("A new conversation. What you say next begins it.");
    expect((await app.chats.list()).length).toBe(2);
  });

  it("turns away what is said while the aide is still answering, and keeps what is said while it finishes its turn", async () => {
    const search = (query: string) => ({ tool: "wiki_search", query });
    const first = gate();
    const lookBack = gate();
    let calls = 0;
    const app = await boot({
      chat: [{ use_tools: [search("a"), search("b"), search("c")] }, { use_tools: [search("d"), search("e")] }, "Nothing on any of those.", "Now that is answered too."],
      // Work of five steps is looked back on, which is one more call to the model after the answer is out.
      script: { skill: [{ name: "Look It Up", description: "Find what the wiki holds on a subject.", body: "## When to use\nA question about the team.\n## Steps\n1. wiki_search\n## Watch out for\nNothing." }] },
      hold: async (request) => {
        if (request.kind === "chat" && calls++ === 0) await first.wait;
        if (request.kind === "skill") await lookBack.wait;
      },
    });
    await app.paired();

    // The aide has not answered yet. A second thing said is turned away, with how to stop the first.
    app.discord.dm(OWNER, "Check five things.");
    await until(() => app.discord.typing >= 1, "the aide to be at work");
    app.discord.dm(OWNER, "Are you there?");
    await app.told("The aide is still answering. Wait for it, or say `stop`.");
    first.open();

    // Its answer is out, and it is writing down how it did the work. What is said now is kept for it, and not turned away.
    await app.told("Nothing on any of those.");
    app.discord.dm(OWNER, "And one more thing.");
    app.discord.dm(OWNER, "And another.");
    await aWhile();
    expect(app.said("The aide is still answering")).toHaveLength(1);
    const [chat] = await app.chats.list();
    const id = chat?.id ?? "";
    const of = async (type: string) => (await app.chats.events(id)).filter((event) => event.type === type);
    expect(await of("chat.said")).toHaveLength(1);
    expect(chat?.busy).toBe(true);

    // When the turn is over, each thing is said to the aide in the order it was said, and answered.
    lookBack.open();
    await until(async () => (await of("chat.answered")).length === 3, "all three answers");
    expect((await of("chat.said")).map((event) => (event.type === "chat.said" ? [event.text, event.via] : []))).toEqual([
      ["Check five things.", "discord"],
      ["And one more thing.", "discord"],
      ["And another.", "discord"],
    ]);
    expect(await of("skill.written")).toHaveLength(1);
    await until(() => app.said("Now that is answered too.").length === 2, "both answers to reach Discord");
    expect(app.said("The aide is still answering")).toHaveLength(1);
  });

  it("drops what was waiting to be said when the owner begins a new conversation", async () => {
    const search = (query: string) => ({ tool: "wiki_search", query });
    const lookBack = gate();
    const app = await boot({
      chat: [{ use_tools: [search("a"), search("b"), search("c")] }, { use_tools: [search("d"), search("e")] }, "Nothing on any of those.", "A fresh start."],
      script: { skill: [{ name: "Look It Up", description: "Find what the wiki holds on a subject.", body: "## When to use\nA question.\n## Steps\n1. wiki_search\n## Watch out for\nNothing." }] },
      hold: async (request) => {
        if (request.kind === "skill") await lookBack.wait;
      },
    });
    await app.paired();
    app.discord.dm(OWNER, "Check five things.");
    await app.told("Nothing on any of those.");
    app.discord.dm(OWNER, "This is for the old conversation.");
    app.discord.dm(OWNER, "new");
    await app.told("A new conversation. What you say next begins it.");
    // The aide was still at its look back all the while, so what was said was waiting, and not said.
    expect((await app.chats.list()).some((one) => one.busy)).toBe(true);
    lookBack.open();
    const [fresh, old] = await app.chats.list();
    await until(async () => (await app.chats.list()).every((one) => !one.busy), "the aide to be done");
    await aWhile();
    // Neither conversation was told what was waiting: it belonged to the one that was left.
    for (const one of [fresh, old]) {
      expect((await app.chats.events(one?.id ?? "")).filter((event) => event.type === "chat.said").map((event) => (event.type === "chat.said" ? event.text : ""))).not.toContain("This is for the old conversation.");
    }
    app.discord.dm(OWNER, "Hello again.");
    await app.told("A fresh start.");
  });

  it("drops what was waiting to be said when the owner stops the aide", async () => {
    const search = (query: string) => ({ tool: "wiki_search", query });
    const lookBack = gate();
    const app = await boot({
      chat: [{ use_tools: [search("a"), search("b"), search("c")] }, { use_tools: [search("d"), search("e")] }, "Nothing on any of those.", "Here again."],
      script: { skill: [{ name: "Look It Up", description: "Find what the wiki holds on a subject.", body: "## When to use\nA question.\n## Steps\n1. wiki_search\n## Watch out for\nNothing." }] },
      hold: async (request) => {
        if (request.kind === "skill") await lookBack.wait;
      },
    });
    await app.paired();
    app.discord.dm(OWNER, "Check five things.");
    await app.told("Nothing on any of those.");
    app.discord.dm(OWNER, "Never mind this.");
    app.discord.dm(OWNER, "stop");
    await app.told("Stopped.");
    lookBack.open();
    const [chat] = await app.chats.list();
    await until(async () => (await app.chats.list()).every((one) => !one.busy), "the aide to be done");
    await aWhile();
    const said = async (): Promise<string[]> => (await app.chats.events(chat?.id ?? "")).flatMap((event) => (event.type === "chat.said" ? [event.text] : []));
    expect(await said()).toEqual(["Check five things."]);
    // The conversation goes on from there with whatever is said next.
    app.discord.dm(OWNER, "Are you back?");
    await app.told("Here again.");
    expect(await said()).toEqual(["Check five things.", "Are you back?"]);
  });

  it("puts up a run the aide proposed, starts it only on the owner's press, and takes their answer to its plan", async () => {
    const REQUEST = "slugify turns a title into a URL slug. A user sees it pass its tests.";
    const app = await boot({
      chat: [{ use_tools: [{ tool: "run_propose", title: "Add slugify", request: REQUEST, project: "sample", testCommand: "node --test" }] }, "I put up a run for it."],
    });
    await app.paired();
    app.discord.dm(OWNER, "Add slugify to the notes.");
    const card = await app.told("**The aide put up a run**");
    expect(card.content).toContain("**Add slugify**\nIt would work on the sample project.");
    expect(card.content).toContain(REQUEST);
    expect(card.content).toContain("Nothing starts until you press. If it makes a plan, that waits for you before any code is written. A small job may need none, and comes back finished.");
    expect(card.keys.map((key) => key.label)).toEqual(["Start this run"]);
    await app.told("I put up a run for it.");
    expect(await app.manager.list()).toEqual([]);

    // Someone else's press is not a press.
    const start = card.keys[0]?.id ?? "";
    const theirs = app.discord.press(STRANGER, card, start);
    await until(() => app.discord.answers.find((answer) => answer.interaction === theirs), "the stranger to be answered");
    expect(app.discord.answers.find((answer) => answer.interaction === theirs)).toEqual({ interaction: theirs, type: 4, data: { content: "This bot answers its owner only.", flags: 64 } });
    await aWhile();
    expect(await app.manager.list()).toEqual([]);
    expect(card.keys).toHaveLength(1);

    // The owner's press starts it, the way their own page would.
    const mine = app.discord.press(OWNER, card, start);
    const run = await until(async () => (await app.manager.list())[0], "the run to start");
    expect(run).toMatchObject({ title: "Add slugify", source: "sample: notes" });
    expect(app.discord.answers.find((answer) => answer.interaction === mine)).toEqual({ interaction: mine, type: 6 });
    await until(() => card.content.includes("You started it. It comes back finished, or waits for you with its plan first."), "the card to say it was started");
    expect(card.keys).toEqual([]);
    const [chat] = await app.chats.list();
    expect((await app.chats.events(chat?.id ?? "")).find((event) => event.type === "proposal.started")).toMatchObject({ run: run.id, via: "discord" });

    // Its plan comes to the owner with its tasks and two keys.
    const plan = await app.told("**A plan is waiting for you**");
    expect(plan.content).toContain('"Add slugify": the team has a plan of 3 tasks. No code is written until you approve it.');
    expect(plan.content).toContain("`T-1` ");
    expect(plan.keys.map((key) => key.label)).toEqual(["Approve the plan", "Send it back"]);
    expect((await app.manager.summary(run.id)).status).toBe("awaiting_approval");

    // A stranger cannot approve it.
    app.discord.press(STRANGER, plan, plan.keys[0]?.id ?? "");
    await aWhile();
    expect((await app.manager.summary(run.id)).status).toBe("awaiting_approval");

    app.discord.press(OWNER, plan, plan.keys[0]?.id ?? "");
    await until(() => plan.content.includes("You approved the plan. The team is writing the code."), "the plan to say it was approved");
    expect(plan.keys).toEqual([]);
    expect((await app.over(run.id)).status).toBe("succeeded");
    // The log says it was the owner, and that the answer came by way of Discord.
    expect((await app.events(run.id)).find((event) => event.type === "approval.resolved")).toMatchObject({ approved: true, by: "you", via: "discord" });
    const done = await app.told("**A run finished**");
    expect(done.content).toContain('"Add slugify": the work is done and ready for you to read');

    // A key pressed twice, from a screen that had not caught up, changes nothing and says so.
    app.discord.press(OWNER, plan, `plan:${run.id}:yes`);
    await until(() => plan.content.includes("This run is not waiting for an answer to its plan."), "the second press to be told");
  });

  it("sends a plan back with the reason said in the next message, and leaves it waiting on cancel", async () => {
    const app = await boot();
    await app.paired();
    const { id } = await app.manager.start({ source: "sample", sample: "notes", title: "Count the notes", body: "Show how many.", testCommand: "node --test" });
    await app.waits(id);
    const plan = await app.told("**A plan is waiting for you**");
    const back = plan.keys[1]?.id ?? "";
    expect(back).toBe(`plan:${id}:no`);

    app.discord.press(OWNER, plan, back);
    await app.told("Say why in your next message, and the plan is sent back with it. That ends the run. Say `cancel` to leave the plan waiting.");
    // Nothing has been decided: the plan waits, and its keys are still there.
    expect((await app.manager.summary(id)).status).toBe("awaiting_approval");
    expect(plan.keys).toHaveLength(2);
    app.discord.dm(OWNER, "Cancel");
    await app.told("Left as it was. The plan still waits for you.");
    expect((await app.manager.summary(id)).status).toBe("awaiting_approval");

    app.discord.press(OWNER, plan, back);
    await until(() => app.said("Say why in your next message").length === 2, "the question to be asked again");
    app.discord.dm(OWNER, "Split the first task in two.");
    await app.told("The plan is sent back with what you said, and the run has ended.");
    expect((await app.over(id)).status).toBe("rejected");
    expect((await app.events(id)).find((event) => event.type === "approval.resolved")).toMatchObject({ approved: false, by: "you", note: "Split the first task in two.", via: "discord" });
    // What was said as the reason was not also said to the aide.
    expect(await app.chats.list()).toEqual([]);

    // `runs` lists them, and brings back a plan that still waits with its keys.
    const second = await app.manager.start({ source: "sample", sample: "notes", title: "Count them again", body: "Show how many.", testCommand: "node --test" });
    await app.waits(second.id);
    await until(() => app.said("**A plan is waiting for you**").length === 2, "the second plan");
    app.discord.dm(OWNER, "runs");
    const list = await app.told("- Count them again: its plan waits for you");
    expect(list.content).toBe("- Count them again: its plan waits for you\n- Count the notes: plan sent back");
    await until(() => app.said("**A plan is waiting for you**").length === 3, "the plan to be brought back");
    expect(app.said("**A plan is waiting for you**").at(-1)?.keys.map((key) => key.id)).toEqual([`plan:${second.id}:yes`, `plan:${second.id}:no`]);
  });

  it("shows what the team said it cannot do before the keys that answer the plan", async () => {
    const prd = { ...(demoScript()["prd"]?.at(-1) as object), cannotDo: [{ asked: "Search the web for [the newest line](https://example.com/x)", why: "Nobody on this team has web search." }] };
    const app = await boot({ script: { prd: [prd] } });
    await app.paired();
    const { id } = await app.manager.start({ source: "sample", sample: "notes", title: "Count the notes", body: "Search the web, then show how many.", testCommand: "node --test" });
    await app.waits(id);
    const plan = await app.told("**A plan is waiting for you**");
    expect(plan.content).toContain("**The team says it cannot do one thing you asked for.** The plan goes ahead without it:\n- Search the web for the newest line (https://example.com/x) (Nobody on this team has web search.)");
    expect(plan.keys.map((key) => key.label)).toEqual(["Approve the plan", "Send it back"]);
  });

  it("brings a tool that waits with exactly what it would be sent, and takes the owner's answer", async () => {
    const note = { use_tools: [{ tool: "mcp", server: "notes", name: "create_note", arguments: { text: "The team is starting. ``` @everyone" } }] };
    const app = await boot({ script: { prd: [note, note, ...(demoScript()["prd"] ?? [])] } });
    await app.paired();
    await app.post("/api/settings/tools", { id: "notes", name: "Notes", kind: "command", command: `node ${TOOL_SERVER} ${path.join(app.root, "changes.json")}` });
    await app.post("/api/settings/tools/notes/access", { users: ["product_owner"] });
    const { id } = await app.manager.start({ source: "sample", sample: "notes", title: "Count the notes", body: "Show how many.", testCommand: "node --test" });

    const first = await app.told("**An agent is asking to use a tool**");
    expect(first.content).toContain('"Count the notes": the product owner asks to use create_note on notes. Its work waits for your answer. This is what it would send:');
    // What would be sent is shown as it is, in a block it cannot break out of.
    expect(first.content).toContain("```\n{\n \"text\": \"The team is starting. ''' @everyone\"\n}\n```");
    expect(first.keys.map((key) => key.label)).toEqual(["Allow this once", "Do not allow"]);
    app.discord.press(OWNER, first, first.keys[1]?.id ?? "");
    await until(() => first.content.includes("You said no, and it was not used."), "the no to be written under it");
    expect(first.keys).toEqual([]);

    const second = await until(() => (app.said("**An agent is asking to use a tool**").length === 2 ? app.said("**An agent is asking to use a tool**").at(-1) : undefined), "the tool to be asked for again");
    app.discord.press(OWNER, second, second.keys[0]?.id ?? "");
    await until(() => second.content.includes("You allowed it this once."), "the yes to be written under it");
    await app.waits(id);
    const answers = (await app.events(id)).flatMap((event) => (event.type === "tool.answered" ? [{ allowed: event.allowed, by: event.by, via: event.via }] : []));
    expect(answers).toEqual([
      { allowed: false, by: "you", via: "discord" },
      { allowed: true, by: "you", via: "discord" },
    ]);
  });

  it("takes its line up again when it drops, and keeps the session Discord gave it", async () => {
    const app = await boot({ heartbeatMs: 40 });
    await app.paired();
    await until(() => app.discord.beats >= 2, "heartbeats");
    expect(app.discord.lines).toHaveLength(1);

    // The line is cut. The bot comes back and asks for the session it had, from where it had heard to.
    app.discord.drop(1006);
    await until(() => app.discord.lines.length === 2 && app.discord.ready(), "the line to come back");
    expect(app.discord.lines[1]).toMatchObject({ kind: "resume", session: expect.stringMatching(/^session-/), seq: expect.any(Number) });
    app.discord.dm(OWNER, "help");
    await until(() => app.said("Say anything and it is said to the aide").length === 2, "an answer over the new line");

    // Discord asks for the line to be taken up again.
    app.discord.order(7);
    await until(() => app.discord.lines.length === 3 && app.discord.ready(), "the line to come back when asked");
    expect(app.discord.lines[2]?.kind).toBe("resume");

    // Discord says the session is no good: the next line starts a new one.
    app.discord.order(9, false);
    await until(() => app.discord.lines.length === 4 && app.discord.ready(), "a new session");
    expect(app.discord.lines[3]).toEqual({ kind: "identify", intents: 4096 });

    // A line that stops answering heartbeats is dropped by the bot itself.
    app.discord.mute(true);
    await until(() => app.discord.lines.length >= 5, "the dead line to be dropped");
    app.discord.mute(false);
    await until(() => app.discord.ready(), "the line to be up again");
    expect(await app.state()).toMatchObject({ line: "connected", owner: "Rami" });
  });

  it("stops for good, and says why, when Discord no longer accepts the token", async () => {
    const app = await boot();
    await app.paired();
    app.discord.drop(4004);
    await until(async () => (await app.state()).line === "stopped", "the line to stop");
    expect(await app.state()).toMatchObject({ on: true, line: "stopped", why: "Discord does not accept this token." });
    await aWhile(200);
    expect(app.discord.lines).toHaveLength(1);
    // Saving again tries again.
    expect((await app.post("/api/settings/discord", { on: true })).status).toBe(200);
    await until(async () => (await app.state()).line === "connected", "the line to be up again");
  });

  it("waits when Discord asks it to, and says in Settings when a message did not go", async () => {
    const app = await boot();
    await app.paired();
    app.discord.failing(/^POST \/channels\/\d+\/messages$/, 429, { message: "You are being rate limited.", retry_after: 0.05 });
    app.discord.dm(OWNER, "help");
    await until(() => app.said("Say anything and it is said to the aide").length === 2, "the message after the wait");
    expect((await app.state()).last).toMatchObject({ ok: true });

    app.discord.failing(/^POST \/channels\/\d+\/messages$/, 403, { message: "Cannot send messages to this user", code: 50007 });
    app.discord.dm(OWNER, "help");
    await until(async () => (await app.state()).last?.ok === false, "the failure to be noted");
    expect((await app.state()).last).toMatchObject({ ok: false, error: "Cannot send messages to this user (403)" });
  });

  it("says nothing once it is turned off, and forgets whom it answered with its token", async () => {
    const app = await boot();
    await app.paired();
    expect((await app.post("/api/settings/discord", { on: false })).status).toBe(200);
    await until(() => !app.discord.ready(), "the line to close");
    expect(await app.state()).toMatchObject({ on: false, token: true, owner: "Rami", line: "off" });
    const before = app.discord.posted.length;
    const { id } = await app.manager.start({ source: "sample", sample: "notes", title: "Count the notes", body: "Show how many.", testCommand: "node --test" });
    await app.waits(id);
    await aWhile();
    expect(app.discord.posted).toHaveLength(before);

    expect((await app.post("/api/settings/discord", { removeToken: true })).status).toBe(200);
    expect(await app.state()).toEqual({ on: false, token: false, bot: null, owner: null, code: null, line: "off", last: expect.anything() });
    expect(await readFile(path.join(app.dataDir, "settings.json"), "utf8")).not.toContain(app.discord.token);
  });

  it("opens its line again when the app starts, and still knows whom it answers", async () => {
    const app = await boot();
    await app.paired();
    app.bot.close();
    await until(() => !app.discord.ready(), "the first app's line to close");

    // The app starts again on the same settings.
    const again = await boot({ dataDir: app.dataDir, discord: app.discord });
    again.bot.start();
    await until(async () => (await again.state()).line === "connected", "the line to be up again");
    expect(await again.state()).toMatchObject({ on: true, owner: "Rami", code: null });
    const before = app.discord.posted.length;
    app.discord.dm(OWNER, "help");
    await until(() => app.discord.posted.length === before + 1, "an answer from the app that started again");
  });
});

describe("words on their way to Discord", () => {
  it("writes out where a link leads beside what it says", () => {
    expect(discordText("See [the docs](https://example.com/a) and [more](http://example.org).")).toBe("See the docs (https://example.com/a) and more (http://example.org).");
    expect(discordText("No link [here] (at all).")).toBe("No link [here] (at all).");
  });

  it("says with the plan of a small job who will work on it, since that is what a yes agrees to", () => {
    const at = { runId: "r", at: "2026-11-19T00:00:00.000Z" };
    const sized = { type: "team.sized", size: "small", by: "harness", why: "its design changes one file and names one test file to prove it", seq: 7, ...at } as RunEvent;
    const made = { type: "plan.made", plan: { tasks: [{ id: "T-1", title: "Add the slug function", description: "One module.", files: ["src/slug.js", "test/slug.test.js"], dependsOn: [], criteria: ["AC-1"] }] }, seq: 8, ...at } as RunEvent;
    expect(planSays("Add slugs", [sized, made])).toBe(
      '**A plan is waiting for you**\n"Add slugs": the team has a plan of one task. No code is written until you approve it.\n\n`T-1` Add the slug function\n\n' +
        "A small job: one developer writes the change and its tests, and a reviewer reads both. The tech lead, the designer and QA sit this one out.",
    );
    // A job the harness gave to the whole team is said as any plan is.
    const whole = { ...sized, size: "whole", why: "its design changes 7 files" } as RunEvent;
    const plan = { type: "artifact.accepted", role: "tech_lead", agent: "tech-lead", kind: "task_plan", artifact: { tasks: [{ id: "T-1", title: "Add the slug function" }] }, seq: 9, ...at } as RunEvent;
    expect(planSays("Add slugs", [whole, plan])).not.toContain("A small job");
  });

  it("lists with a plan the tests the project has that it changes, before the yes that lets it", () => {
    const at = { runId: "r", at: "2026-12-22T00:00:00.000Z" };
    const design = (outdated: unknown) => ({ type: "artifact.accepted", role: "architect", agent: "architect", kind: "architecture", artifact: { outdated }, seq: 5, ...at }) as RunEvent;
    const plan = { type: "artifact.accepted", role: "tech_lead", agent: "tech-lead", kind: "task_plan", artifact: { tasks: [{ id: "T-1", title: "Use euros" }] }, seq: 9, ...at } as RunEvent;
    const one = { file: "test/cart.test.js", tests: ["total adds up"], criterion: "AC-1", why: "It expects cents." };
    const said = (events: RunEvent[]): string[] => planSays("Euros", events).split("\n").slice(5);
    expect(said([design([one]), plan])).toEqual([
      "**What you asked for contradicts one test the project has.** QA brings it up to date before the code is written, and the reviewer reads the change:",
      '- "total adds up" in `test/cart.test.js` (It expects cents.)',
    ]);
    // Its developer does it on a small job.
    const small = { type: "team.sized", size: "small", by: "harness", why: "w", seq: 6, ...at } as RunEvent;
    expect(said([design([{ ...one, tests: ["a", "b"] }]), small, plan])).toContain("**What you asked for contradicts 2 tests the project has.** The developer changes them with the code, and the reviewer reads the change:");
    // The words are a model's: a name can hold a link, and a path a backtick.
    expect(said([design([{ file: "test/`x`.js", tests: ["[a](https://example.com)\n@everyone"], why: "" }]), plan])[1]).toBe(`- "a (https://example.com) @everyone" in \`test/'x'.js\``);
    // No more than fit, and nothing where a log holds something else or nobody would change them.
    const many = said([design([{ ...one, tests: Array.from({ length: 9 }, (_, n) => `test ${n}`) }]), plan]);
    expect(many).toHaveLength(8);
    expect(many.at(-1)).toBe("And 3 more, in the app.");
    for (const odd of [undefined, null, "all", [null, 3, {}]]) expect(said([design(odd), plan])).toEqual([]);
    const without = (roles: string[]) => ({ type: "run.started", request: { title: "Euros", body: "" }, developers: 1, without: roles, seq: 1, ...at }) as unknown as RunEvent;
    expect(said([without(["qa"]), design([one]), plan])).toEqual([]);
    expect(said([without(["reviewer"]), design([one]), plan])[0]).toBe("**What you asked for contradicts one test the project has.** QA brings it up to date before the code is written:");
  });

  it("says with a plan what its work will be checked with, where the run's project was read", () => {
    const at = { runId: "r", at: "2026-11-19T00:00:00.000Z" };
    const plan = { type: "artifact.accepted", role: "tech_lead", agent: "tech-lead", kind: "task_plan", artifact: { tasks: [{ id: "T-1", title: "Add the slug function" }] }, seq: 9, ...at } as RunEvent;
    const tests = { dir: "", files: ["*_test.go"], from: "stack" as const };
    // A run on a sample has no reading, and its plan is said as it always was.
    expect(planSays("Add slugs", [plan])).toBe('**A plan is waiting for you**\n"Add slugs": the team has a plan of one task. No code is written until you approve it.\n\n`T-1` Add the slug function');
    const usual = { type: "project.read", stack: "Go", test: { command: "go test ./...", from: "stack" }, tests, seq: 2, ...at } as RunEvent;
    expect(planSays("Add slugs", [usual, plan]).split("\n").at(-1)).toBe("The work will be checked with `go test ./...`, the usual command for Go.");
    const named = { ...usual, test: { command: "make test", from: "rules" }, rules: { path: "AGENTS.md", chars: 400, cut: false, more: 0 } } as RunEvent;
    expect(planSays("Add slugs", [named, plan]).split("\n").at(-1)).toBe("The work will be checked with `make test`, which the project's AGENTS.md names.");
    // What a person typed is theirs, and is shown as text whatever is in it.
    const typed = { ...usual, test: { command: "sh check.sh `whoami` [x](https://example.com)\n@everyone", from: "you" } } as RunEvent;
    expect(planSays("Add slugs", [typed, plan]).split("\n").at(-1)).toBe("The work will be checked with `sh check.sh 'whoami' [x](https://example.com) @everyone`, which you typed.");
    const unknown = { type: "project.read", test: { command: "npm test", from: "default" }, tests: { dir: "test/", files: [], from: "default" }, seq: 2, ...at } as RunEvent;
    expect(planSays("Add slugs", [unknown, plan]).split("\n").at(-1)).toBe("The work will be checked with `npm test`, the app's own command, since nothing in the project says what it is built with.");
    // What the team cannot do still comes last, before the keys.
    const prd = { type: "artifact.accepted", role: "product_owner", agent: "product-owner", kind: "prd", artifact: { cannotDo: [{ asked: "Send an email", why: "no way to send one" }] }, seq: 5, ...at } as RunEvent;
    expect(planSays("Add slugs", [usual, prd, plan]).split("\n").slice(-4)).toEqual([
      "The work will be checked with `go test ./...`, the usual command for Go.",
      "",
      "**The team says it cannot do one thing you asked for.** The plan goes ahead without it:",
      "- Send an email (no way to send one)",
    ]);
  });

  it("cuts a long text at the end of a paragraph or a line, and keeps a block of code whole in each part", () => {
    expect(discordParts("short")).toEqual(["short"]);
    const text = `${"a".repeat(60)}\n\n${"b".repeat(60)}\n\n${"c".repeat(60)}`;
    expect(discordParts(text, 130)).toEqual([`${"a".repeat(60)}\n\n${"b".repeat(60)}`, "c".repeat(60)]);
    const code = `Here:\n\`\`\`\n${Array.from({ length: 30 }, (_, n) => `line ${n}`).join("\n")}\n\`\`\`\nDone.`;
    const cut = discordParts(code, 120);
    expect(cut.length).toBeGreaterThan(1);
    // Every part that has code in it opens and closes its own block.
    for (const part of cut) expect((part.match(/```/g) ?? []).length % 2).toBe(0);
    expect(cut.join("\n").replace(/```\n```\n/g, "").replace(/\n```\n```/g, "")).toContain("line 29");
    for (const part of discordParts("x".repeat(5000))) expect(part.length).toBeLessThanOrEqual(1900);
  });
});
