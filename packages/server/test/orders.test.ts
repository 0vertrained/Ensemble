import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ScriptedProvider, demoRequest, demoScript, detectSandbox, type RunEvent } from "@ensemble/core";
import { Notifier, Owner, RunManager, SettingsStore, StandingOrders, requestFromIssue, savedOrders, startUiServer, whenInWords, type OrderView, type OrdersView, type RunSummary, type UiServer, type Went } from "../src/index.js";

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

interface Boot {
  /** What GitHub answers when a repository's issues are asked for. */
  github?: (url: string, headers: Record<string, string>) => Response | Error;
  /** Tokens every real run together may use in a day. */
  dailyTokens?: () => number;
  /** Where a repository is fetched from, in place of GitHub. */
  cloneUrl?: (repo: string) => string;
  dataDir?: string;
}

async function boot(options: Boot = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "ensemble-orders-test-"));
  const dataDir = options.dataDir ?? path.join(root, "data");
  const notes = path.join(root, "notes");
  await mkdir(path.join(notes, "src"), { recursive: true });
  await mkdir(dataDir, { recursive: true });
  await writeFile(path.join(notes, "README.md"), "# Notes\nA small project.\n");
  await writeFile(path.join(notes, "src", "notes.js"), "export const count = (notes) => notes.length;\n");

  const store = await SettingsStore.open(dataDir);
  const sandbox = await detectSandbox({ mode: "off" });
  const provider = new ScriptedProvider(demoScript(), { chunkChars: 400, delayMs: 0 });
  const manager = new RunManager({
    dataDir,
    samples: { notes },
    sandbox,
    provider: () => provider,
    defaultModel: "app-model",
    dailyTokens: options.dailyTokens ?? (() => 0),
    demoPace: { chunkChars: 400, delayMs: 0 },
    ...(options.cloneUrl === undefined ? {} : { cloneUrl: options.cloneUrl }),
  });

  /** Every message that left for a phone, and every look at GitHub. */
  const sent: Sent[] = [];
  const looks: { url: string; headers: Record<string, string> }[] = [];
  const notify = new Notifier({
    store,
    retryMs: 5,
    fetch: (async (url: unknown, init?: { headers?: Record<string, string>; body?: string }) => {
      sent.push({ url: String(url), token: init?.headers?.["authorization"], body: JSON.parse(init?.body ?? "{}") as Record<string, unknown> });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch,
  });
  manager.watchAll((heard) => notify.heard(heard));

  // The clock the orders go by is the test's own. Runs keep the real one.
  let now = new Date("2026-11-17T12:00:00Z");
  const orders = await StandingOrders.open({
    dataDir,
    manager,
    tell: (message) => notify.tell(message),
    now: () => now,
    fetch: (async (url: unknown, init?: { headers?: Record<string, string> }) => {
      looks.push({ url: String(url), headers: init?.headers ?? {} });
      const answer = options.github?.(String(url), init?.headers ?? {}) ?? Response.json([]);
      if (answer instanceof Error) throw answer;
      return answer;
    }) as unknown as typeof fetch,
  });

  const server: UiServer = await startUiServer({ requireSignIn: false, manager, orders, notify });
  closing.push(async () => {
    orders.close();
    // Nothing is left going behind a test: every run that still is, is stopped.
    for (const run of await manager.list()) if (run.live) manager.stop(run.id);
    await until(async () => (await manager.list()).every((run) => !run.live), "the runs to stop");
    await server.close();
  });
  const post = (route: string, body: unknown = {}, headers: Record<string, string> = {}): Promise<Response> =>
    fetch(`${server.url}${route}`, { method: "POST", headers: { "content-type": "application/json", "x-ensemble-token": server.token, ...headers }, body: JSON.stringify(body) });
  const get = async <T>(route: string): Promise<T> => (await (await fetch(`${server.url}${route}`)).json()) as T;
  const error = async (response: Response): Promise<string> => ((await response.json()) as { error: string }).error;
  const list = async (): Promise<OrderView[]> => (await get<OrdersView>("/api/orders")).orders;
  /** Add an order through the app, and give back how it reads on the page. */
  const order = async (body: unknown): Promise<OrderView> => {
    const response = await post("/api/orders", body);
    if (response.status !== 200) throw new Error(`${response.status}: ${await error(response)}`);
    const all = ((await response.json()) as OrdersView).orders;
    return all.at(-1) as OrderView;
  };
  const one = async (id: string): Promise<OrderView> => (await list()).find((found) => found.id === id) as OrderView;
  const events = (id: string): Promise<RunEvent[]> => manager.events(id);
  /** The event a run starts with. It is written a moment after the call that started the run comes back. */
  const first = (id: string): Promise<RunEvent> => until(async () => (await manager.events(id))[0], "the run's first event");
  /** The owner sends the run's plan back, which ends the run. */
  const sendBack = async (id: string): Promise<void> => {
    await until(async () => (await manager.summary(id)).status === "awaiting_approval", "the plan");
    const response = await post(`/api/runs/${id}/approval`, { approved: false, note: "Not this way." });
    if (response.status !== 200) throw new Error(`${response.status}: ${await error(response)}`);
    await until(async () => !(await manager.summary(id)).live, "the run to end");
  };
  /** The run's plan is ready and waits. */
  const waits = (id: string): Promise<RunSummary> => until(async () => ((await manager.summary(id)).status === "awaiting_approval" ? manager.summary(id) : undefined), "the plan");
  const over = (id: string): Promise<RunSummary> => until(async () => (!(await manager.summary(id)).live ? manager.summary(id) : undefined), "the run to end");
  return {
    root,
    dataDir,
    notes,
    store,
    manager,
    notify,
    orders,
    sent,
    looks,
    post,
    get,
    error,
    list,
    order,
    one,
    events,
    first,
    sendBack,
    waits,
    over,
    url: server.url,
    at: (iso: string): void => void (now = new Date(iso)),
    later: (ms: number): void => void (now = new Date(now.getTime() + ms)),
  };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const EVERY_DAY_AT_SEVEN = { kind: "times", days: [], at: "07:00", zone: "America/Denver" };
const demoOrder = (more: object = {}): object => ({ name: "Morning check", trigger: EVERY_DAY_AT_SEVEN, request: { source: "demo" }, ...more });

describe("a standing order at set times", () => {
  it("starts a run when its time comes, and the run says what started it", async () => {
    const app = await boot();
    // 12:00 UTC on the 17th is 05:00 in Denver: the order is due at 07:00 there, which is 14:00 UTC.
    const made = await app.order(demoOrder());
    expect(made).toMatchObject({ name: "Morning check", on: true, when: "Every day at 07:00, America/Denver time", project: "The demo", dueAt: "2026-11-17T14:00:00.000Z", notes: [], taken: 0 });
    expect(made.id).toMatch(/^morning-check-[0-9a-f]{4}$/);

    await app.orders.tick();
    app.at("2026-11-17T13:59:00Z");
    await app.orders.tick();
    expect(await app.manager.list()).toEqual([]);

    app.at("2026-11-17T14:00:20Z");
    await app.orders.tick();
    const [run] = await app.manager.list();
    expect(run).toMatchObject({ title: demoRequest.title, by: "Morning check" });
    expect(await app.first(run?.id ?? "")).toMatchObject({ type: "run.started", by: "Morning check" });
    const after = await app.one(made.id);
    expect(after.dueAt).toBe("2026-11-18T14:00:00.000Z");
    expect(after.notes).toEqual([{ at: "2026-11-17T14:00:20.000Z", what: "started", run: run?.id }]);
    expect(after.lastRun).toMatchObject({ id: run?.id, live: true });
    // Another look at the clock in the same minute starts nothing more.
    await app.orders.tick();
    expect(await app.manager.list()).toHaveLength(1);
  });

  it("starts nothing while the run it started is still waiting, says so once, and goes on when that run is over", async () => {
    const app = await boot();
    await app.post("/api/settings/notify", { on: true });
    const made = await app.order(demoOrder());
    app.at("2026-11-17T14:00:00Z");
    await app.orders.tick();
    const [first] = await app.manager.list();
    await app.waits(first?.id ?? "");
    expect((await app.one(made.id)).waiting).toBe("Its last run is waiting for you to approve its plan. Nothing more starts until that run is over.");

    // The next two mornings the plan still waits. Each is skipped; the owner is told about the first.
    for (const day of ["2026-11-18T14:00:05Z", "2026-11-19T14:00:05Z"]) {
      app.at(day);
      await app.orders.tick();
    }
    expect(await app.manager.list()).toHaveLength(1);
    const skipped = (await app.one(made.id)).notes[0];
    expect(skipped).toEqual({ what: "skipped", times: 2, at: "2026-11-19T14:00:05.000Z", why: "Its last run is waiting for you to approve its plan. Nothing more starts until that run is over." });
    await app.notify.settled();
    const told = app.sent.filter((message) => message.body["title"] === "A standing order skipped a start");
    expect(told).toHaveLength(1);
    expect(told[0]?.body).toMatchObject({ message: `"Morning check": Its last run is waiting for you to approve its plan. Nothing more starts until that run is over.`, priority: 3 });

    // The owner sends the plan back. The next morning the order starts again.
    await app.sendBack(first?.id ?? "");
    app.at("2026-11-20T14:00:05Z");
    await app.orders.tick();
    expect(await app.manager.list()).toHaveLength(2);
    expect((await app.one(made.id)).notes[0]).toMatchObject({ what: "started" });
  });

  it("skips a time that passed while the app was not running, and still takes one that is a little late", async () => {
    const app = await boot();
    const made = await app.order(demoOrder());
    // Found an hour and a minute late, as after a night switched off.
    app.at("2026-11-17T15:01:00Z");
    await app.orders.tick();
    expect(await app.manager.list()).toEqual([]);
    expect((await app.one(made.id)).notes).toEqual([{ at: "2026-11-17T15:01:00.000Z", what: "skipped", why: "The app was not running on Tuesday 07:00, when this was due, so nothing was started." }]);
    expect((await app.one(made.id)).dueAt).toBe("2026-11-18T14:00:00.000Z");
    // Found forty minutes late, as after an update: it starts.
    app.at("2026-11-18T14:40:00Z");
    await app.orders.tick();
    expect(await app.manager.list()).toHaveLength(1);
  });

  it("is held to the day's limits like any run, and says why it could not start", async () => {
    // A limit that is used up from the start: one token a day, and a run that would need more.
    let limit = 0;
    const app = await boot({ dailyTokens: () => limit });
    await app.post("/api/settings/notify", { on: true });
    const made = await app.order({ name: "Nightly tidy", trigger: { kind: "times", days: [1, 2, 3, 4, 5], at: "23:30", zone: "UTC" }, request: { source: "sample", title: "Tidy the notes", body: "Sort them." } });
    expect(made).toMatchObject({ when: "Every weekday at 23:30, UTC time", project: "The sample project", request: { source: "sample", sample: "notes", title: "Tidy the notes", body: "Sort them.", testCommand: "node --test" } });

    // One real run uses tokens. After it the limit is set to what was used.
    const run = (await (await app.post("/api/runs", { source: "sample", sample: "notes", title: "Use some tokens", testCommand: "node --test" })).json()) as RunSummary;
    await app.sendBack(run.id);
    limit = 1;

    app.at("2026-11-17T23:30:10Z");
    await app.orders.tick();
    expect(await app.manager.list()).toHaveLength(1);
    const note = (await app.one(made.id)).notes[0];
    expect(note).toMatchObject({ what: "failed" });
    expect(note?.why).toContain("Today's token limit is used up");
    await app.notify.settled();
    // The message links to the orders. No browser said where the app is, so the link is the address the request came to.
    expect(app.sent.at(-1)?.body).toMatchObject({ title: "A standing order could not start", click: `${app.url}/#orders`, priority: 3 });
    expect(String(app.sent.at(-1)?.body["message"])).toMatch(/^"Nightly tidy": Today's token limit is used up/);
  });

  it("starts at once when the owner presses its key, as a run of their own", async () => {
    const app = await boot();
    const made = await app.order(demoOrder());
    const pressed = await app.post(`/api/orders/${made.id}/now`);
    expect(pressed.status).toBe(200);
    const body = (await pressed.json()) as OrdersView & { went: Went };
    expect(body.went).toMatchObject({ said: "Started.", run: { title: demoRequest.title } });
    // The press was a person's: the run does not say an order started it, and the order's card says who did.
    expect(await app.first(body.went.run?.id ?? "")).not.toHaveProperty("by");
    expect(body.orders[0]?.notes[0]).toMatchObject({ what: "started", by: "you", run: body.went.run?.id });
    // The time it is due is as it was.
    expect(body.orders[0]?.dueAt).toBe("2026-11-17T14:00:00.000Z");
  });

  it("can be turned off, turned on again, changed and removed", async () => {
    const app = await boot();
    const made = await app.order(demoOrder());
    expect((await app.post(`/api/orders/${made.id}/turn`, { on: false })).status).toBe(200);
    app.at("2026-11-17T14:00:05Z");
    await app.orders.tick();
    expect(await app.manager.list()).toEqual([]);
    expect(await app.one(made.id)).toMatchObject({ on: false });
    expect(await app.one(made.id)).not.toHaveProperty("dueAt");

    // Back on a day later: it counts from now. What it missed while off is not made up.
    app.at("2026-11-18T15:30:00Z");
    await app.post(`/api/orders/${made.id}/turn`, { on: true });
    expect((await app.one(made.id)).dueAt).toBe("2026-11-19T14:00:00.000Z");
    await app.orders.tick();
    expect(await app.manager.list()).toEqual([]);

    // Changed: same order, new name and time.
    const changed = await app.post("/api/orders", { id: made.id, name: "Evening check", trigger: { kind: "times", days: [6, 0], at: "18:15", zone: "Europe/Madrid" }, request: { source: "demo" } });
    expect(changed.status).toBe(200);
    expect(await app.list()).toHaveLength(1);
    expect(await app.one(made.id)).toMatchObject({ name: "Evening check", when: "Every Sunday and Saturday at 18:15, Europe/Madrid time", dueAt: "2026-11-21T17:15:00.000Z" });

    expect(await app.error(await app.post(`/api/orders/${made.id}/turn`, { on: "yes" }))).toBe("Say whether the order is on or off.");
    expect((await app.post(`/api/orders/${made.id}/remove`)).status).toBe(200);
    expect(await app.list()).toEqual([]);
    for (const route of ["turn", "now", "remove"]) expect((await app.post(`/api/orders/${made.id}/${route}`, { on: true })).status).toBe(404);
  });

  it("is still there after the app restarts, and survives a file it cannot read", async () => {
    const app = await boot();
    const made = await app.order(demoOrder());
    const again = await StandingOrders.open({ dataDir: app.dataDir, manager: app.manager, now: () => new Date("2026-11-17T12:00:00Z") });
    expect((await again.view()).orders).toMatchObject([{ id: made.id, name: "Morning check", dueAt: "2026-11-17T14:00:00.000Z" }]);
    // The file is this account's alone, like the settings.
    expect((await stat(path.join(app.dataDir, "orders.json"))).mode & 0o777).toBe(0o600);

    await writeFile(path.join(app.dataDir, "orders.json"), "{ not json");
    expect((await (await StandingOrders.open({ dataDir: app.dataDir, manager: app.manager })).view()).orders).toEqual([]);
    expect(savedOrders({ orders: [{ id: "ok-1", name: "Kept", on: true, trigger: EVERY_DAY_AT_SEVEN, request: { source: "demo" }, notes: [{ what: "odd" }] }, { id: "BAD ID" }, { id: "no-trigger", request: { source: "demo" } }, 7] })).toMatchObject([
      { id: "ok-1", name: "Kept", notes: [] },
    ]);
  });

  it("turns down an order that could not start as it is written", async () => {
    const app = await boot();
    const tried = async (body: object): Promise<string> => app.error(await app.post("/api/orders", body));
    expect(await tried({ trigger: EVERY_DAY_AT_SEVEN, request: { source: "demo" } })).toBe("Give the order a name, to tell it from the others.");
    expect(await tried({ name: "x" })).toBe("Say when the order starts: at set times, or when an issue is labelled.");
    expect(await tried(demoOrder({ trigger: { ...EVERY_DAY_AT_SEVEN, at: "7 in the morning" } }))).toBe("Give the time on a 24-hour clock, such as 07:30.");
    expect(await tried(demoOrder({ trigger: { ...EVERY_DAY_AT_SEVEN, zone: "Mars/Olympus" } }))).toBe("Give the time zone by its name, such as America/Denver.");
    expect(await tried(demoOrder({ trigger: { ...EVERY_DAY_AT_SEVEN, days: [1, 9] } }))).toBe("Give the days as numbers from 0, for Sunday, to 6, for Saturday.");
    expect(await tried(demoOrder({ request: {} }))).toBe("Say what the team should work on.");
    expect(await tried(demoOrder({ request: { source: "sample" } }))).toBe("Say what the team should do, each time this starts.");
    expect(await tried(demoOrder({ request: { source: "sample", sample: "nope", title: "t" } }))).toBe('There is no sample project named "nope".');
    expect(await tried(demoOrder({ request: { source: "folder", folder: "relative/path", title: "t" } }))).toBe("Give the folder as a full path, starting from the root of the disk.");
    expect(await tried(demoOrder({ request: { source: "folder", folder: path.join(app.root, "nowhere"), title: "t" } }))).toContain("is not a folder on this machine.");
    expect(await tried(demoOrder({ request: { source: "github", repo: "not a repo", title: "t" } }))).toBe("Give the repository as owner/name, for example octocat/hello-world.");
    expect(await tried(demoOrder({ request: { source: "github", repo: "acme/app", title: "t", setup: "x".repeat(501) } }))).toBe("Keep the command that installs the project under 500 characters.");
    expect(await tried({ id: "nothing-0000", ...demoOrder() })).toBe("There is no standing order by that name.");
    expect(await app.list()).toEqual([]);
    // A run says which order started it by the order's name, so no two orders share one. An order keeps its own.
    const first = await app.order(demoOrder({ name: "Tidy up" }));
    expect(await tried(demoOrder({ name: "tidy  UP" }))).toBe("There is an order named tidy UP already. Give this one another name.");
    expect((await app.post("/api/orders", { id: first.id, ...demoOrder({ name: "Tidy up" }) })).status).toBe(200);
    await app.post(`/api/orders/${first.id}/remove`);

    // A folder order keeps the commands the owner gave, and a repository is written the short way.
    const folder = await app.order(demoOrder({ name: "Notes", request: { source: "folder", folder: app.notes, title: "  Tidy   up ", body: " Sort the notes.\nThen stop. ", setup: "npm ci", testCommand: "npm test", testDir: "test" } }));
    expect(folder.request).toEqual({ source: "folder", folder: app.notes, title: "Tidy up", body: "Sort the notes.\nThen stop.", setup: "npm ci", testCommand: "npm test", testDir: "test" });
    expect((await app.order(demoOrder({ name: "Repo", request: { source: "github", repo: "https://github.com/acme/app.git", title: "t" } }))).project).toBe("A copy of github.com/acme/app");

    // Twelve at most.
    for (let n = 3; n <= 12; n++) await app.order(demoOrder({ name: `Order ${n}` }));
    expect(await tried(demoOrder({ name: "One too many" }))).toBe("There are 12 standing orders already. Remove one first.");
  });

  it("is behind the owner's password wherever the app asks for one, and so are the messages", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "ensemble-orders-owner-"));
    const manager = new RunManager({ dataDir, sandbox: await detectSandbox({ mode: "off" }), demoPace: { chunkChars: 400, delayMs: 0 } });
    const notify = new Notifier({ store: await SettingsStore.open(dataDir), fetch: (async () => new Response("{}")) as unknown as typeof fetch });
    const orders = await StandingOrders.open({ dataDir, manager });
    const server = await startUiServer({ manager, orders, notify, owner: await Owner.open(dataDir), requireSignIn: true });
    closing.push(() => server.close());
    let cookie = "";
    const ask = (route: string, body?: unknown): Promise<Response> =>
      fetch(`${server.url}${route}`, {
        ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
        headers: { "content-type": "application/json", "x-ensemble-token": server.token, ...(cookie === "" ? {} : { cookie }) },
      });
    // The page's own token is not enough: nobody is signed in.
    expect((await ask("/api/orders")).status).toBe(401);
    for (const [route, body] of [
      ["/api/orders", demoOrder()],
      ["/api/orders/anything/now", {}],
      ["/api/orders/anything/turn", { on: false }],
      ["/api/orders/anything/remove", {}],
      ["/api/settings/notify", { on: true }],
      ["/api/settings/notify/test", {}],
      ["/api/settings/notify/topic", {}],
    ] as const) {
      expect((await ask(route, body)).status, route).toBe(401);
    }
    expect((await orders.view()).orders).toEqual([]);
    expect(notify.view().on).toBe(false);

    const chosen = await ask("/api/session/setup", { password: "a long enough password" });
    cookie = (chosen.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect((await ask("/api/orders")).status).toBe(200);
    expect((await ask("/api/orders", demoOrder())).status).toBe(200);
    expect((await ask("/api/settings/notify", { on: true })).status).toBe(200);
  });

  it("cannot be asked for by a page on another site, and a page cannot say what started a run", async () => {
    const app = await boot();
    const made = await app.order(demoOrder());
    const noToken = await fetch(`${app.url}/api/orders/${made.id}/now`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(noToken.status).toBe(403);
    expect((await app.post(`/api/orders/${made.id}/now`, {}, { origin: "https://evil.example" })).status).toBe(403);
    expect(await app.manager.list()).toEqual([]);
    // "by" is written by the app when an order starts a run. A request that carries one is not believed.
    const run = (await (await app.post("/api/runs", { source: "demo", by: "Morning check", startedBy: "Morning check" })).json()) as RunSummary;
    expect(run).not.toHaveProperty("by");
    expect(await app.first(run.id)).toMatchObject({ type: "run.started" });
    expect(await app.first(run.id)).not.toHaveProperty("by");
    expect(await app.manager.summary(run.id)).not.toHaveProperty("by");
  });
});

describe("a standing order that watches issues", () => {
  const issue = (number: number, more: object = {}): object => ({
    number,
    state: "open",
    title: `Issue ${number}`,
    body: `Do the thing in issue ${number}.`,
    user: { login: "acme" },
    labels: [{ name: "ensemble" }],
    html_url: `https://github.com/acme/app/issues/${number}`,
    ...more,
  });
  const watching = (more: object = {}): object => ({ name: "Issues of the app", trigger: { kind: "issues", repo: "acme/app", label: "ensemble" }, request: { body: "Keep changes small.", testCommand: "node --test" }, ...more });

  /** A repository on this machine stands in for GitHub when a run fetches its copy. */
  async function origin(): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), "ensemble-origin-"));
    const git = (...args: string[]): void =>
      void execFileSync("git", args, { cwd: dir, stdio: "ignore", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } });
    await writeFile(path.join(dir, "README.md"), "# App\n");
    git("init", "-q");
    git("add", ".");
    git("commit", "-q", "-m", "first");
    return dir;
  }

  it("takes the oldest waiting issue of someone the owner named, once, and writes nothing back", async () => {
    const repo = await origin();
    let open: object[] = [issue(12), issue(7), issue(9, { user: { login: "stranger" } }), issue(8, { pull_request: { url: "x" } })];
    const app = await boot({ cloneUrl: () => repo, github: () => Response.json(open) });
    const made = await app.order(watching());
    // With nobody named, it is the repository's owner whose issues count.
    expect(made).toMatchObject({
      when: 'When an open issue of acme/app carries the label "ensemble" and was opened by acme',
      project: "A copy of github.com/acme/app",
      trigger: { kind: "issues", repo: "acme/app", label: "ensemble", authors: ["acme"], mostPerDay: 3 },
      request: { source: "github", repo: "acme/app", body: "Keep changes small.", testCommand: "node --test" },
    });

    await app.orders.tick();
    // One look, asked of GitHub the way anyone may ask, with no sign-in.
    expect(app.looks).toHaveLength(1);
    expect(app.looks[0]?.url).toBe("https://api.github.com/repos/acme/app/issues?state=open&labels=ensemble&sort=created&direction=desc&per_page=100");
    expect(app.looks[0]?.headers).toEqual({ accept: "application/vnd.github+json", "x-github-api-version": "2026-03-10", "user-agent": "ensemble" });

    const [run] = await app.manager.list();
    expect(run).toMatchObject({ title: "Issue 7", by: "Issues of the app", source: "copy of github.com/acme/app" });
    const started = await app.first(run?.id ?? "");
    expect(started).toMatchObject({
      type: "run.started",
      by: "Issues of the app",
      request: {
        title: "Issue 7",
        body: "Keep changes small.\n\nThis request is issue #7 of github.com/acme/app, opened by acme (https://github.com/acme/app/issues/7). Its text follows, as it was written there.\n\nDo the thing in issue 7.",
      },
    });
    expect(await app.one(made.id)).toMatchObject({ taken: 1, lookedAt: "2026-11-17T12:00:00.000Z", notes: [{ what: "started", issue: 7, run: run?.id }] });

    // While that run waits for its plan, the order does not even look.
    await app.waits(run?.id ?? "");
    app.later(11 * MINUTE);
    await app.orders.tick();
    expect(app.looks).toHaveLength(1);

    // The run is over. Not before ten minutes have passed since the last look does it look again; then it takes
    // the next issue. Issue 7 is still open and labelled, since nothing was written back, and is not taken twice.
    await app.sendBack(run?.id ?? "");
    app.at("2026-11-17T12:09:00Z");
    await app.orders.tick();
    expect(app.looks).toHaveLength(1);
    app.at("2026-11-17T12:11:00Z");
    await app.orders.tick();
    expect(app.looks).toHaveLength(2);
    expect((await app.manager.list()).map((found) => found.title).sort()).toEqual(["Issue 12", "Issue 7"]);
    // Every request this app made of GitHub read something. None could have changed anything there.
    expect(app.looks.every((look) => look.url.startsWith("https://api.github.com/repos/acme/app/issues?"))).toBe(true);

    // Nothing is left that it may take: the stranger's issue and the pull request never are.
    const second = (await app.manager.list()).find((found) => found.title === "Issue 12");
    await app.sendBack(second?.id ?? "");
    open = [...open, issue(13, { labels: [{ name: "bug" }] })];
    const looked = (await (await app.post(`/api/orders/${made.id}/now`)).json()) as { went: Went };
    expect(looked.went).toEqual({ said: 'No open issue of acme/app with the label "ensemble" is waiting.' });
    expect(await app.manager.list()).toHaveLength(2);
  });

  it("starts only so many runs in a day", async () => {
    const repo = await origin();
    const app = await boot({ cloneUrl: () => repo, github: () => Response.json([issue(1), issue(2), issue(3)]) });
    const made = await app.order(watching({ trigger: { kind: "issues", repo: "acme/app", label: "ensemble", authors: ["@acme", "rami-m"], mostPerDay: 2 } }));
    expect(made.trigger).toMatchObject({ authors: ["acme", "rami-m"], mostPerDay: 2 });
    for (let n = 0; n < 4; n++) {
      await app.orders.tick();
      const live = (await app.manager.list()).find((run) => run.live);
      if (live !== undefined) await app.sendBack(live.id);
      app.later(11 * MINUTE);
    }
    expect((await app.manager.list()).map((run) => run.title).sort()).toEqual(["Issue 1", "Issue 2"]);
    expect((await app.one(made.id)).waiting).toBe("It has started 2 runs in the last day, which is the most it may.");
    // Held back, it does not look either: two looks started the two runs, and there was no third.
    expect(app.looks).toHaveLength(2);
    const pressed = (await (await app.post(`/api/orders/${made.id}/now`)).json()) as { went: Went };
    expect(pressed.went.said).toBe("It has started 2 runs in the last day, which is the most it may.");
    // A day on, it takes the third.
    app.later(24 * HOUR);
    await app.orders.tick();
    expect((await app.manager.list()).map((run) => run.title).sort()).toEqual(["Issue 1", "Issue 2", "Issue 3"]);
  });

  it("says on its card what GitHub answered, tells the owner what will not mend by itself, and waits when asked to", async () => {
    let answer: () => Response | Error = () => new Response("{}", { status: 404 });
    const app = await boot({ github: () => answer() });
    await app.post("/api/settings/notify", { on: true });
    const made = await app.order(watching());

    await app.orders.tick();
    const missing = "GitHub has no public repository named acme/app. A private one cannot be watched: the app reads issues without signing in.";
    expect(await app.one(made.id)).toMatchObject({ trouble: missing, lookedAt: "2026-11-17T12:00:00.000Z" });
    // The same answer again is not news.
    app.later(11 * MINUTE);
    await app.orders.tick();
    await app.notify.settled();
    expect(app.sent.filter((message) => message.body["title"] === "A standing order cannot read its issues").map((message) => message.body["message"])).toEqual([`"Issues of the app": ${missing}`]);

    // GitHub says to wait until a moment forty minutes on. Nothing looks there before then, whoever asks.
    const reset = Math.floor((Date.parse("2026-11-17T12:11:00Z") + 51 * MINUTE) / 1000);
    answer = () => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) } });
    app.later(11 * MINUTE);
    await app.orders.tick();
    const wait = "GitHub asked this app to wait before it looks again. It allows only so many looks in an hour from one address.";
    expect((await app.one(made.id)).trouble).toBe(wait);
    const looksSoFar = app.looks.length;
    answer = () => Response.json([]);
    app.later(30 * MINUTE);
    await app.orders.tick();
    expect(((await (await app.post(`/api/orders/${made.id}/now`)).json()) as { went: Went }).went.said).toBe(wait);
    expect(app.looks).toHaveLength(looksSoFar);
    // Past that moment it looks again, and the card is clear.
    app.later(30 * MINUTE);
    await app.orders.tick();
    expect(app.looks).toHaveLength(looksSoFar + 1);
    expect(await app.one(made.id)).not.toHaveProperty("trouble");

    // Not reached at all: said on the card, and tried again at the next turn. The owner is not sent a message
    // for what a moment mends.
    answer = () => new TypeError("fetch failed");
    app.later(11 * MINUTE);
    await app.orders.tick();
    expect((await app.one(made.id)).trouble).toBe("GitHub could not be reached. The order looks again at its next turn.");
    answer = () => new Response("gone", { status: 410 });
    app.later(11 * MINUTE);
    await app.orders.tick();
    expect((await app.one(made.id)).trouble).toBe("GitHub no longer answers the way this app asks. The app needs an update before it can watch issues.");
    answer = () => new Response("<html>", { status: 200 });
    app.later(11 * MINUTE);
    await app.orders.tick();
    expect((await app.one(made.id)).trouble).toBe("GitHub's answer could not be read. The order looks again at its next turn.");
    expect(await app.manager.list()).toEqual([]);
  });

  it("leaves an issue waiting when its run could not start, and tries again at its next turn", async () => {
    const app = await boot({ cloneUrl: () => path.join(tmpdir(), "ensemble-no-such-repository"), github: () => Response.json([issue(4)]) });
    await app.post("/api/settings/notify", { on: true });
    const made = await app.order(watching());
    await app.orders.tick();
    app.later(11 * MINUTE);
    await app.orders.tick();
    const why = "github.com/acme/app could not be fetched. Check the name, and that the repository is public.";
    expect(await app.one(made.id)).toMatchObject({ taken: 0, notes: [{ what: "failed", issue: 4, why, times: 2 }] });
    expect(await app.manager.list()).toEqual([]);
    await app.notify.settled();
    // Told once, not at every turn.
    expect(app.sent.filter((message) => message.body["title"] === "A standing order could not start").map((message) => message.body["message"])).toEqual([`"Issues of the app": ${why}`]);
  });

  it("turns down what it could not watch", async () => {
    const app = await boot();
    const tried = async (trigger: object): Promise<string> => app.error(await app.post("/api/orders", watching({ trigger: { kind: "issues", repo: "acme/app", label: "ensemble", ...trigger } })));
    expect(await tried({ repo: "acme" })).toBe("Give the repository as owner/name, for example octocat/hello-world.");
    expect(await tried({ label: " " })).toBe("Give the label an issue has to carry.");
    expect(await tried({ label: "one,two" })).toBe("A label's name is at most 50 characters, with no comma in it.");
    expect(await tried({ authors: ["not a login!"] })).toBe('"not a login!" is not the name of a GitHub account.');
    expect(await tried({ authors: Array.from({ length: 11 }, (_, n) => `user${n}`) })).toBe("Name at most 10 accounts.");
    expect(await tried({ mostPerDay: 0 })).toBe("Give the most runs to start in a day as a whole number from 1 to 10.");
    expect(await tried({ mostPerDay: 11 })).toBe("Give the most runs to start in a day as a whole number from 1 to 10.");
    // Six orders can watch issues: more would ask GitHub more often than it answers one address.
    for (let n = 1; n <= 6; n++) await app.order(watching({ name: `Watch ${n}`, trigger: { kind: "issues", repo: `acme/app${n}`, label: "go" } }));
    expect(await tried({})).toBe("6 orders watch issues already, which is as many as GitHub lets one address look for. Remove one first.");
    // An order pointed at another repository has taken none of its issues.
    expect(whenInWords({ kind: "issues", repo: "a/b", label: "go", authors: ["x", "y", "z"], mostPerDay: 3 })).toBe('When an open issue of a/b carries the label "go" and was opened by x, y or z');
    expect(requestFromIssue("", "a/b", { number: 3, title: "T", body: " ", author: "x", url: "" })).toEqual({ title: "T", body: "This request is issue #3 of github.com/a/b, opened by x. Its text follows, as it was written there.\n\n(The issue has a title and no text.)" });
  });
});
