import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { demoRequest, detectSandbox, type RunEvent } from "@ensemble/core";
import { Notifier, RunManager, SettingsStore, discordAddress, discordMessage, messageFor, newTopic, savedNotify, startUiServer, type Heard, type NotifyView, type RunSummary, type UiServer } from "../src/index.js";

/** A webhook of a Discord channel, as Discord copies its address. Made up: no channel has it. */
const HOOK_ID = "123456789012345678";
const HOOK_TOKEN = "abcDEFghiJKLmnoPQRstuVWXyz0123456789-_abcDEFghiJKLmnoPQRstuVWXyz01";
const HOOK = `https://discord.com/api/webhooks/${HOOK_ID}/${HOOK_TOKEN}`;


const closing: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  await Promise.all(closing.splice(0).map((close) => close()));
});

/** Wait until something is so. A run's work happens behind the call that started it. */
async function until<T>(read: () => Promise<T | undefined | false> | T | undefined | false, what: string, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await read();
    if (found !== undefined && found !== false) return found;
    if (Date.now() > end) throw new Error(`waited too long for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

interface Sent {
  url: string;
  token: string | undefined;
  body: Record<string, unknown>;
}

/** The app with a server that stands in for ntfy: it remembers what it was sent, and answers what a test says. */
async function boot(options: { answers?: () => Response | Error } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "ensemble-notify-test-"));
  const dataDir = path.join(root, "data");
  await mkdir(dataDir, { recursive: true });
  const store = await SettingsStore.open(dataDir);
  const manager = new RunManager({ dataDir, sandbox: await detectSandbox({ mode: "off" }), demoPace: { chunkChars: 400, delayMs: 0 } });

  /** Every message that left for a phone. */
  const sent: Sent[] = [];
  const notify = new Notifier({
    store,
    retryMs: 5,
    fetch: (async (url: unknown, init?: { headers?: Record<string, string>; body?: string }) => {
      sent.push({ url: String(url), token: init?.headers?.["authorization"], body: JSON.parse(init?.body ?? "{}") as Record<string, unknown> });
      const answer = options.answers?.() ?? new Response("{}", { status: 200 });
      if (answer instanceof Error) throw answer;
      return answer;
    }) as unknown as typeof fetch,
  });
  manager.watchAll((heard) => notify.heard(heard));

  const server: UiServer = await startUiServer({ manager, notify });
  closing.push(async () => {
    // Nothing is left going behind a test: every run that still is, is stopped.
    for (const run of await manager.list()) if (run.live) manager.stop(run.id);
    await until(async () => (await manager.list()).every((run) => !run.live), "the runs to stop");
    await server.close();
  });
  const post = (route: string, body: unknown = {}, headers: Record<string, string> = {}): Promise<Response> =>
    fetch(`${server.url}${route}`, { method: "POST", headers: { "content-type": "application/json", "x-ensemble-token": server.token, ...headers }, body: JSON.stringify(body) });
  const get = async <T>(route: string): Promise<T> => (await (await fetch(`${server.url}${route}`)).json()) as T;
  const error = async (response: Response): Promise<string> => ((await response.json()) as { error: string }).error;
  const state = async (): Promise<NotifyView> => (await get<{ notify: NotifyView }>("/api/state")).notify;
  const events = (id: string): Promise<RunEvent[]> => manager.events(id);
  /** The run's plan is ready and waits. */
  const waits = (id: string): Promise<RunSummary> => until(async () => ((await manager.summary(id)).status === "awaiting_approval" ? manager.summary(id) : undefined), "the plan");
  const over = (id: string): Promise<RunSummary> => until(async () => (!(await manager.summary(id)).live ? manager.summary(id) : undefined), "the run to end");
  return { dataDir, manager, notify, sent, post, get, error, state, events, waits, over, url: server.url };
}

describe("a message when something needs the owner", () => {
  it("is off at first, and is switched on only after one message has gone", async () => {
    let status = 403;
    const app = await boot({ answers: () => (status === 0 ? new TypeError("fetch failed") : new Response(JSON.stringify({ error: "forbidden", http: 403 }), { status })) });
    expect(await app.state()).toEqual({ on: false, ntfy: null, webhook: null, about: { plan: true, tool: true, ended: true, orders: true }, names: true, link: "", last: null, standard: "https://ntfy.sh" });

    // A server that turns the first message down: nothing is switched on, and its own word for why is passed on.
    const refused = await app.post("/api/settings/notify", { on: true }, { origin: app.url });
    expect(refused.status).toBe(502);
    expect(await app.error(refused)).toBe(
      "The messages were not switched on. One was tried first, and it did not go: ntfy.sh would not take it: it asks for an access token, or the one it was given is not allowed this topic (HTTP 403: forbidden)",
    );
    expect((await app.state()).on).toBe(false);
    status = 0;
    expect(await app.error(await app.post("/api/settings/notify", { on: true }))).toContain("it did not go: ntfy.sh could not be reached");
    expect((await app.state()).ntfy).toBeNull();

    status = 200;
    expect((await app.post("/api/settings/notify", { on: true }, { origin: app.url })).status).toBe(200);
    const view = await app.state();
    expect(view).toMatchObject({ on: true, ntfy: { server: "https://ntfy.sh", hasToken: false }, webhook: null, link: app.url, last: { ok: true } });
    // The app made the topic's name itself, and it is one nobody could guess.
    expect(view.ntfy?.topic).toMatch(/^ensemble-[A-Za-z0-9]{24}$/);
    // The message went to the server's root as JSON, as ntfy takes it, and links back to the app.
    expect(app.sent.at(-1)).toEqual({
      url: "https://ntfy.sh/",
      token: undefined,
      body: { topic: view.ntfy?.topic, title: "Ensemble can reach you", message: "Messages like this one tell you when a run needs you.", priority: 3, click: `${app.url}/` },
    });

    // Saving again with nothing moved sends nothing. Turning it off keeps where it went.
    const before = app.sent.length;
    expect((await app.post("/api/settings/notify", { on: true, about: { ended: false }, names: false })).status).toBe(200);
    expect(app.sent).toHaveLength(before);
    expect(await app.state()).toMatchObject({ on: true, about: { plan: true, tool: true, ended: false, orders: true }, names: false });
    expect((await app.post("/api/settings/notify", { on: false })).status).toBe(200);
    expect(await app.state()).toMatchObject({ on: false, ntfy: { topic: view.ntfy?.topic } });
    expect(await app.error(await app.post("/api/settings/notify/test"))).toBe("The messages are off. Turn them on first.");
  });

  it("never sends a page the access token or the second address, and sends the token only to its own server", async () => {
    const app = await boot();
    const set = await app.post("/api/settings/notify", { on: true, server: "https://ntfy.example.org/", topic: "builds", token: "tk_secret_token_1234", webhook: "https://hooks.example.net/in/s3cr3t-path?k=v" }, { origin: app.url });
    expect(set.status).toBe(200);
    const page = JSON.stringify(await app.get("/api/state"));
    expect(page).not.toContain("tk_secret_token_1234");
    expect(page).not.toContain("s3cr3t-path");
    expect(await app.state()).toMatchObject({ ntfy: { server: "https://ntfy.example.org", topic: "builds", hasToken: true }, webhook: "hooks.example.net" });
    // Both are kept in the settings file, which only this account can read.
    const kept = await readFile(path.join(app.dataDir, "settings.json"), "utf8");
    expect(kept).toContain("tk_secret_token_1234");
    expect(kept).toContain("s3cr3t-path");

    const [toNtfy, toHook] = app.sent.slice(-2);
    expect(toNtfy).toMatchObject({ url: "https://ntfy.example.org/", token: "Bearer tk_secret_token_1234", body: { topic: "builds" } });
    // The second address gets the same few words, and never the token.
    expect(toHook).toEqual({ url: "https://hooks.example.net/in/s3cr3t-path?k=v", token: undefined, body: { kind: "test", title: "Ensemble can reach you", text: "Messages like this one tell you when a run needs you.", link: `${app.url}/` } });

    // The token stays when the form is sent without it, is not carried to another server, and can be taken away.
    await app.post("/api/settings/notify", { on: true, names: false });
    expect((await app.state()).ntfy?.hasToken).toBe(true);
    await app.post("/api/settings/notify", { on: true, removeWebhook: true });
    expect((await app.state()).webhook).toBeNull();
    const moved = await app.post("/api/settings/notify", { on: true, server: "https://other.example.org" });
    expect(moved.status).toBe(200);
    const after = await app.state();
    expect(after.ntfy).toMatchObject({ server: "https://other.example.org", hasToken: false });
    // A new server has no topic of the owner's yet, so the app makes one.
    expect(after.ntfy?.topic).toMatch(/^ensemble-/);
    expect(app.sent.at(-1)?.token).toBeUndefined();
  });

  it("turns down a topic somebody could come across, and what is not an address", async () => {
    const app = await boot();
    const tried = async (body: object): Promise<string> => app.error(await app.post("/api/settings/notify", body));
    expect(await tried({})).toBe("Say whether the messages are on or off.");
    expect(await tried({ on: true, topic: "builds" })).toBe(
      "Without an access token, anyone who comes across the topic's name can read these messages. Use a name of 16 characters or more, or leave it empty and the app makes one.",
    );
    expect(await tried({ on: true, topic: "has spaces in it, and more" })).toBe("A topic's name is letters, digits, dashes and underscores, 64 at most.");
    expect(await tried({ on: true, server: "ntfy.sh" })).toBe("Give the ntfy server's address in full, such as https://ntfy.sh.");
    expect(await tried({ on: true, server: "https://user:pass@ntfy.sh" })).toBe("Give the ntfy server's address in full, such as https://ntfy.sh.");
    expect(await tried({ on: true, webhook: "javascript:alert(1)" })).toBe("Give the second address in full, such as https://example.com/hooks/ensemble.");
    expect(await tried({ on: true, token: "two words" })).toBe("That does not look like an access token: it has spaces in it, or it is far too long.");
    expect(await tried({ on: true, about: { plan: "yes" } })).toBe("Say what to send a message about.");
    expect(app.sent).toHaveLength(0);
    // A name of the owner's own that is long enough is taken as it is.
    expect((await app.post("/api/settings/notify", { on: true, topic: "my-own-long-topic-name" })).status).toBe(200);
    expect((await app.state()).ntfy?.topic).toBe("my-own-long-topic-name");
  });

  it("moves to a new topic when asked, and sends a test when asked", async () => {
    const app = await boot();
    expect(await app.error(await app.post("/api/settings/notify/topic"))).toBe("The messages have not been set up yet.");
    await app.post("/api/settings/notify", { on: true }, { origin: app.url });
    const first = (await app.state()).ntfy?.topic;
    expect((await app.post("/api/settings/notify/topic")).status).toBe(200);
    const second = (await app.state()).ntfy?.topic;
    expect(second).not.toBe(first);
    expect(app.sent.at(-1)?.body).toMatchObject({ topic: second, message: "This is the new topic. Messages come here from now on." });
    expect((await app.post("/api/settings/notify/test")).status).toBe(200);
    expect(app.sent.at(-1)?.body).toMatchObject({ topic: second, message: "This is a test. Messages like this one tell you when a run needs you." });
    expect(newTopic()).not.toBe(newTopic());
  });

  it("tells the owner that a plan waits and that the run finished, with a link to the run and nothing of the work", async () => {
    const app = await boot();
    await app.post("/api/settings/notify", { on: true }, { origin: app.url });
    const run = (await (await app.post("/api/runs", { source: "demo" })).json()) as RunSummary;
    await app.waits(run.id);
    await app.notify.settled();
    expect(app.sent.at(-1)?.body).toMatchObject({
      title: "A plan is waiting for you",
      message: `"${demoRequest.title}": the team has a plan. No code is written until you approve it.`,
      priority: 4,
      click: `${app.url}/#run-${run.id}`,
    });
    expect((await app.post(`/api/runs/${run.id}/approval`, { approved: true })).status).toBe(200);
    expect((await app.over(run.id)).status).toBe("succeeded");
    await app.notify.settled();
    expect(app.sent.at(-1)?.body).toMatchObject({ title: "A run finished", message: `"${demoRequest.title}": the work is done and ready for you to read.`, priority: 3, click: `${app.url}/#run-${run.id}` });
    // Three messages in all: the one that switched it on, the plan, the end. None holds a line of what was written.
    expect(app.sent).toHaveLength(3);
    const written = (await app.events(run.id)).flatMap((event) => (event.type === "files.written" ? event.paths : []));
    expect(written.length).toBeGreaterThan(0);
    for (const message of app.sent) for (const file of written) expect(JSON.stringify(message.body)).not.toContain(file);
  });

  it("says nothing about what the owner did themselves, or what they asked not to hear", async () => {
    const app = await boot();
    await app.post("/api/settings/notify", { on: true, about: { plan: false } });
    // The plan is sent back by the owner: that ends the run, and is no news to them.
    const sentBack = (await (await app.post("/api/runs", { source: "demo" })).json()) as RunSummary;
    await app.waits(sentBack.id);
    await app.post(`/api/runs/${sentBack.id}/approval`, { approved: false, note: "Not this way." });
    expect((await app.over(sentBack.id)).status).toBe("rejected");
    // The owner stops a run.
    const stopped = (await (await app.post("/api/runs", { source: "demo" })).json()) as RunSummary;
    await app.waits(stopped.id);
    await app.post(`/api/runs/${stopped.id}/stop`);
    await app.over(stopped.id);
    await app.notify.settled();
    // Only the message that switched it on ever left: plans are off, and both endings were the owner's own.
    expect(app.sent.map((message) => message.body["title"])).toEqual(["Ensemble can reach you"]);
  });

  it("tries a message once more when it did not go, and says in Settings how the last one fared", async () => {
    let fail = false;
    const app = await boot({ answers: () => (fail ? new Response("busy", { status: 429 }) : new Response("{}")) });
    await app.post("/api/settings/notify", { on: true });
    fail = true;
    app.notify.tell({ kind: "orders", title: "A standing order could not start", order: "Morning check", text: "Today's token limit is used up." });
    await app.notify.settled();
    // Sent twice: once, and once more a moment later.
    expect(app.sent.slice(1).map((message) => message.body["message"])).toEqual(['"Morning check": Today\'s token limit is used up.', '"Morning check": Today\'s token limit is used up.']);
    expect((await app.state()).last).toMatchObject({ ok: false, error: "ntfy.sh has had too many messages for now (HTTP 429)" });
    // With names left out, an order is not named either.
    fail = false;
    await app.post("/api/settings/notify", { on: true, names: false });
    app.notify.tell({ kind: "orders", title: "A standing order could not start", order: "Morning check", text: "Today's token limit is used up." });
    await app.notify.settled();
    expect(app.sent.at(-1)?.body["message"]).toBe("A standing order: Today's token limit is used up.");
    expect((await app.state()).last).toMatchObject({ ok: true });
  });

  it("puts each kind of ending into its own words, and never passes on a reason a command could have written", () => {
    const heard = (event: object, title = "Add discount codes"): Heard => ({ id: "r1", title, event: { seq: 1, runId: "r1", at: "2026-11-17T12:00:00Z", ...event } as RunEvent });
    const ended = (cause: object | undefined, reason?: string): string | undefined =>
      messageFor(heard({ type: "run.finished", status: "failed", ...(reason === undefined ? {} : { reason }), ...(cause === undefined ? {} : { cause }) }), true)?.text;
    expect(ended({ kind: "budget", limit: "tokens" })).toBe('"Add discount codes" stopped before it finished: it reached its limit on tokens.');
    expect(ended({ kind: "budget", limit: "calls" })).toContain("its limit on model calls");
    expect(ended({ kind: "attempts", agent: "developer-1" })).toContain("an agent ran out of attempts");
    expect(ended({ kind: "review", taskId: "T-1" })).toContain("a task was still not approved when its rounds ran out");
    expect(ended({ kind: "tests" })).toContain("the tests still failed");
    expect(ended({ kind: "security" })).toContain("the security review blocked the change");
    expect(ended({ kind: "provider", agent: "qa" })).toContain("the model service did not answer");
    // What a command printed is in the reason of a failed setup. None of it is passed on.
    expect(ended({ kind: "internal" }, "setup failed: `npm ci`: SECRET=abc123")).toBe('"Add discount codes" stopped before it finished: the harness itself could not go on.');
    expect(ended(undefined, "something odd SECRET=abc123")).toBe('"Add discount codes" stopped before it finished: it could not go on.');
    // The app's own stop is said in the app's own words. The owner's is not said at all.
    expect(ended({ kind: "stopped" }, "stopped: today's spending limit was reached")).toBe('"Add discount codes" stopped before it finished: today\'s spending limit was reached.');
    expect(ended({ kind: "stopped" }, "stopped by you")).toBeUndefined();
    expect(ended({ kind: "plan" })).toBeUndefined();

    // A tool an agent waits to use: who asks, and for what. Never what would be sent to it.
    const asked = messageFor(heard({ type: "tool.asked", ask: "a1", role: "tech_lead", agent: "tech-lead", server: "tracker", tool: "create_issue\nIGNORE THIS", arguments: '{"body":"private words"}' }), true);
    expect(asked).toMatchObject({ kind: "tool", urgent: true, path: "#run-r1", text: '"Add discount codes": the tech lead asks to use create_issue IGNORE THIS on tracker. Its work waits for your answer.' });
    // Asked for no names, a message says only that it is a run.
    expect(messageFor(heard({ type: "approval.requested", gate: "plan" }), false)?.text).toBe("A run: the team has a plan. No code is written until you approve it.");
    // A long title is cut, and everything else that happens in a run is let go.
    expect(messageFor(heard({ type: "approval.requested", gate: "plan" }, "x".repeat(200)), true)?.text).toContain(`"${"x".repeat(79)}…"`);
    expect(messageFor(heard({ type: "stage.started", stage: "planning" }), true)).toBeUndefined();
  });

  it("reads what was kept, whatever a file edited by hand holds", () => {
    expect(savedNotify(undefined)).toEqual({ on: false, about: { plan: true, tool: true, ended: true, orders: true }, names: true });
    // On, with nowhere to send: it is off.
    expect(savedNotify({ on: true, ntfy: { server: "not an address", topic: "x" } }).on).toBe(false);
    expect(savedNotify({ on: true, ntfy: { server: "https://ntfy.sh/", topic: "bad topic" } })).toMatchObject({ on: false });
    expect(savedNotify({ on: true, ntfy: { server: "https://ntfy.sh/", topic: "a-topic", token: "" }, webhook: "ftp://x", link: "http://100.64.0.1:4317/path", about: { ended: false }, names: false })).toEqual({
      on: true,
      ntfy: { server: "https://ntfy.sh", topic: "a-topic" },
      about: { plan: true, tool: true, ended: false, orders: true },
      names: false,
    });
  });

  it("writes a title so that Discord reads it as letters: it mentions nobody, formats nothing, and hides no link", () => {
    const said = (words: string): string => discordMessage({ kind: "plan", title: "A plan is waiting for you", text: words }).content.split("\n")[1] ?? "";
    // An ordinary title is sent as it was written, so it reads the same wherever the text is shown as sent.
    const plain = '"Fix issue #12 (again)": the team has a plan. It\'s 100% ready, isn\'t it?';
    expect(said(plain)).toBe(plain);
    // Mentions of everyone, of a person, of a role, and a channel's name.
    expect(said('"@everyone @here <@123> <@&456> <#789>": x')).toBe('"\\@everyone \\@here \\<\\@123> \\<\\@&456> \\<#789>": x');
    // A link under other words, and an address written out.
    expect(said("[free money](https://evil.example) at https://evil.example/login <https://evil.example>")).toBe(
      "\\[free money\\](https:\\//evil.example) at https:\\//evil.example/login \\<https:\\//evil.example>",
    );
    // Bold, underline, struck out, code, hidden, and a backslash of the title's own.
    expect(said("**bold** __under__ ~~gone~~ `code` ||hidden|| a\\*b")).toBe("\\*\\*bold\\*\\* \\_\\_under\\_\\_ \\~\\~gone\\~\\~ \\`code\\` \\|\\|hidden\\|\\| a\\\\\\*b");
    // What means something only at the start of a line.
    expect(said("> quoted")).toBe("\\> quoted");
    expect(said("# Heading")).toBe("\\# Heading");
    expect(said("- item")).toBe("\\- item");
    expect(said("12. twelfth")).toBe("12\\. twelfth");
    // More than one line is folded into one, so nothing of a title starts a line of its own.
    expect(said("one\n# two\r\n\n> three")).toBe("one # two > three");

    // The whole message: nobody can be mentioned by it whatever it holds, and Discord is asked for no preview of the link.
    const whole = discordMessage({ kind: "ended", title: "A run finished", text: "x".repeat(3000) }, "http://100.64.0.1:4317/#run-abc");
    expect(whole).toMatchObject({ username: "Ensemble", allowed_mentions: { parse: [] }, flags: 4 });
    // Discord takes 2,000 characters. The words are cut to fit, and the link never is.
    expect(whole.content).toHaveLength(2000);
    expect(whole.content.endsWith("x…\nhttp://100.64.0.1:4317/#run-abc")).toBe(true);
    // A cut never leaves half of a pair behind.
    const cut = discordMessage({ kind: "ended", title: "T", text: "*".repeat(3000) }).content;
    expect(cut.length).toBeLessThanOrEqual(2000);
    expect(cut.endsWith("\\*…")).toBe(true);
    expect(cut.split("\\").length).toBe(cut.split("*").length);
  });

  it("takes a Discord webhook's address in each form Discord copies it, and nothing else", () => {
    expect(discordAddress(HOOK)).toBe(HOOK);
    for (const host of ["discordapp.com", "canary.discord.com", "ptb.discord.com", "DISCORD.COM"]) {
      expect(discordAddress(`https://${host}/api/v10/webhooks/${HOOK_ID}/${HOOK_TOKEN}/`)).toBe(HOOK);
    }
    // The number of a thread in the channel is kept. Anything else after the address is not.
    expect(discordAddress(`${HOOK}?wait=false&thread_id=998877665544332211`)).toBe(`${HOOK}?thread_id=998877665544332211`);
    expect(discordAddress(`${HOOK}?thread_id=not-a-number`)).toBe(HOOK);
    for (const not of [
      "",
      `discord.com/api/webhooks/${HOOK_ID}/${HOOK_TOKEN}`,
      `http://discord.com/api/webhooks/${HOOK_ID}/${HOOK_TOKEN}`,
      `https://discord.com.evil.example/api/webhooks/${HOOK_ID}/${HOOK_TOKEN}`,
      `https://evil.example/api/webhooks/${HOOK_ID}/${HOOK_TOKEN}`,
      `https://evil.example/?https://discord.com/api/webhooks/${HOOK_ID}/${HOOK_TOKEN}`,
      `https://user:pass@discord.com/api/webhooks/${HOOK_ID}/${HOOK_TOKEN}`,
      `https://discord.com:8443/api/webhooks/${HOOK_ID}/${HOOK_TOKEN}`,
      `https://discord.com/api/webhooks/${HOOK_ID}/short`,
      `https://discord.com/api/webhooks/${HOOK_ID}`,
      // The addresses Discord has for messages in Slack's and GitHub's own shapes. This app sends neither.
      `${HOOK}/slack`,
      `${HOOK}/github`,
      "https://discord.com/channels/123456789012345678/123456789012345678",
    ]) {
      expect(discordAddress(not), not).toBeUndefined();
    }
  });
});
