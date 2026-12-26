/**
 * Work that starts by itself.
 *
 * A standing order is a request the owner wrote once. At set times, or whenever an issue of a public repository
 * carries a label, the app starts a run with it. Everything else about such a run is as if the owner had pressed
 * Start: the day's limits let it in or keep it out, it works on a copy, and what is too much for one agent waits
 * for the owner with its plan. An order gives nothing more power over a project. It only saves the press.
 *
 * What keeps it in hand:
 * - An order starts nothing while a run it started is still going, or waiting for the owner. Work does not pile up.
 * - A time that passed while the app was not running is skipped, and said so, once it is more than an hour gone.
 * - An issue is acted on only when someone the owner named opened it: its words become the team's request, and
 *   anyone can open an issue on a public repository. Each issue is taken once, and an order starts only so many
 *   runs in a day.
 * - Issues are read without signing in to GitHub, so only a public repository can be watched, and nothing is
 *   ever written back to it: no comment, no label, no closing.
 */
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { clockTime, issuesToTake, knownZone, nextTime, timesInWords, type Issue, type Times } from "@ensemble/core";
import type { Outgoing } from "./notify.js";
import { RunError, type RunManager, type RunSummary, type StartRequest } from "./runs.js";

/** How many standing orders there can be, and how many of them can watch a repository's issues. */
export const MOST_ORDERS = 12;
/** GitHub answers so many unsigned requests an hour from one address. This many orders, looking this often, stay well inside it. */
export const MOST_WATCHING = 6;
const ISSUES_EVERY_MS = 10 * 60_000;
/** The version of GitHub's API the app asks for. */
const GITHUB_API_VERSION = "2026-03-10";
/** A time is still acted on when the app finds it this long gone, as after a restart. Longer, and it is skipped. */
const LATE_MS = 60 * 60_000;
const TICK_MS = 30_000;
const DAY_MS = 86_400_000;
const NOTES_KEPT = 20;
const TAKEN_KEPT = 500;
const MOST_AUTHORS = 10;
const MOST_A_DAY = 10;
const REPO = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/;
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;

export type OrderTrigger =
  | ({ kind: "times" } & Times)
  | {
      kind: "issues";
      /** owner/name of a public GitHub repository. The run works on a copy of the same repository. */
      repo: string;
      label: string;
      /** Whose issues are acted on. */
      authors: string[];
      /** The most runs the order starts in a day. */
      mostPerDay: number;
    };

/** One thing an order did, or did not do. */
export interface OrderNote {
  at: string;
  what: "started" | "skipped" | "failed";
  run?: string;
  issue?: number;
  /** Why nothing was started. */
  why?: string;
  /** Set when the owner pressed the order's key, rather than the order acting by itself. */
  by?: "you";
  /** How many times in a row the same thing happened, when more than once. */
  times?: number;
}

export interface SavedOrder {
  id: string;
  name: string;
  on: boolean;
  trigger: OrderTrigger;
  /**
   * What is started: the same things a person fills in to start a run. For an order that watches issues the
   * title comes from the issue, and `body` is what the owner wants said to the team with every one of them.
   */
  request: StartRequest;
  createdAt: string;
  /** For set times: the next moment the order is due. */
  dueAt?: string;
  /** For issues: the ones already taken, when the repository was last looked at, and what went wrong there. */
  taken?: number[];
  lookedAt?: string;
  trouble?: string;
  /** The last run the order started. Nothing more starts while it is going. */
  lastRun?: string;
  /** What it did lately, newest first. */
  notes: OrderNote[];
}

export interface OrderView {
  id: string;
  name: string;
  on: boolean;
  trigger: OrderTrigger;
  /** When it starts, in words. */
  when: string;
  /** What it works on, in words. */
  project: string;
  request: StartRequest;
  dueAt?: string;
  lookedAt?: string;
  trouble?: string;
  /** Why nothing more starts for now, when something holds it back. */
  waiting?: string;
  lastRun?: { id: string; title: string; status: RunSummary["status"]; live: boolean; asks: number; startedAt: string };
  notes: OrderNote[];
  /** How many issues it has taken. */
  taken: number;
}

export interface OrdersView {
  orders: OrderView[];
  most: number;
  mostWatching: number;
  /** How often a repository's issues are looked at, in minutes. */
  looksEvery: number;
}

export interface OrdersOptions {
  dataDir: string;
  manager: Pick<RunManager, "start" | "summary" | "samples">;
  /** Told when an order could not start, or skipped a start. */
  tell?: (message: Outgoing) => void;
  fetch?: typeof fetch;
  now?: () => Date;
  /** How often the clock is looked at. */
  tickMs?: number;
  /** How often a repository's issues are looked at. */
  issuesEveryMs?: number;
  /** Where GitHub's API is. Replaced in tests. */
  githubApi?: string;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const oneLine = (value: unknown): string => text(value).replace(/\s+/g, " ").trim();
const listed = (items: readonly string[]): string => (items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`);

function validTrigger(raw: unknown): OrderTrigger | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const given = raw as Record<string, unknown>;
  if (given["kind"] === "times") {
    const days = Array.isArray(given["days"]) ? [...new Set(given["days"].filter((day): day is number => Number.isInteger(day) && (day as number) >= 0 && (day as number) <= 6))].sort((a, b) => a - b) : [];
    const clock = clockTime(text(given["at"]));
    if (clock === undefined || !knownZone(text(given["zone"]))) return undefined;
    return { kind: "times", days, at: `${String(clock.hour).padStart(2, "0")}:${String(clock.minute).padStart(2, "0")}`, zone: text(given["zone"]) };
  }
  if (given["kind"] === "issues") {
    const repo = text(given["repo"]);
    const label = oneLine(given["label"]);
    const authors = Array.isArray(given["authors"]) ? [...new Set(given["authors"].filter((author): author is string => typeof author === "string" && LOGIN.test(author)))].slice(0, MOST_AUTHORS) : [];
    const most = given["mostPerDay"];
    if (!REPO.test(repo) || label === "" || label.length > 50 || label.includes(",") || authors.length === 0) return undefined;
    return { kind: "issues", repo, label, authors, mostPerDay: typeof most === "number" && Number.isInteger(most) && most >= 1 && most <= MOST_A_DAY ? most : 3 };
  }
  return undefined;
}

/** The orders as they were kept. One a file edited by hand has broken is left out. */
export function savedOrders(kept: unknown): SavedOrder[] {
  const list = typeof kept === "object" && kept !== null && Array.isArray((kept as { orders?: unknown }).orders) ? (kept as { orders: unknown[] }).orders : [];
  const orders: SavedOrder[] = [];
  for (const raw of list) {
    if (typeof raw !== "object" || raw === null) continue;
    const one = raw as Record<string, unknown>;
    const id = text(one["id"]);
    const trigger = validTrigger(one["trigger"]);
    const request = one["request"];
    if (!/^[a-z0-9-]{1,60}$/.test(id) || orders.some((order) => order.id === id) || trigger === undefined || typeof request !== "object" || request === null) continue;
    const source = (request as { source?: unknown }).source;
    if (source !== "demo" && source !== "sample" && source !== "folder" && source !== "github") continue;
    const notes: OrderNote[] = [];
    for (const note of Array.isArray(one["notes"]) ? (one["notes"] as Record<string, unknown>[]) : []) {
      if (typeof note !== "object" || note === null || (note["what"] !== "started" && note["what"] !== "skipped" && note["what"] !== "failed") || text(note["at"]) === "") continue;
      notes.push({
        at: text(note["at"]),
        what: note["what"],
        ...(text(note["run"]) === "" ? {} : { run: text(note["run"]) }),
        ...(typeof note["issue"] === "number" ? { issue: note["issue"] } : {}),
        ...(text(note["why"]) === "" ? {} : { why: text(note["why"]) }),
        ...(note["by"] === "you" ? { by: "you" as const } : {}),
        ...(typeof note["times"] === "number" && note["times"] > 1 ? { times: note["times"] } : {}),
      });
    }
    orders.push({
      id,
      name: oneLine(one["name"]).slice(0, 60) || id,
      on: one["on"] === true,
      trigger,
      request: request as StartRequest,
      createdAt: text(one["createdAt"]),
      ...(text(one["dueAt"]) === "" ? {} : { dueAt: text(one["dueAt"]) }),
      ...(Array.isArray(one["taken"]) ? { taken: one["taken"].filter((n): n is number => Number.isInteger(n)).slice(-TAKEN_KEPT) } : {}),
      ...(text(one["lookedAt"]) === "" ? {} : { lookedAt: text(one["lookedAt"]) }),
      ...(text(one["trouble"]) === "" ? {} : { trouble: text(one["trouble"]) }),
      ...(/^[a-z0-9-]+$/.test(text(one["lastRun"])) ? { lastRun: text(one["lastRun"]) } : {}),
      notes: notes.slice(0, NOTES_KEPT),
    });
  }
  return orders.slice(0, MOST_ORDERS);
}

/** When an order starts, in words. */
export function whenInWords(trigger: OrderTrigger): string {
  if (trigger.kind === "times") return timesInWords(trigger);
  return `When an open issue of ${trigger.repo} carries the label "${trigger.label}" and was opened by ${listed(trigger.authors)}`;
}

const projectInWords = (request: StartRequest): string =>
  request.source === "demo" ? "The demo" : request.source === "sample" ? `The sample project` : request.source === "github" ? `A copy of github.com/${request.repo ?? ""}` : `A copy of ${request.folder ?? ""}`;

/** What a run is asked to do when an issue starts it: the owner's standing words, then the issue as it was written. */
export function requestFromIssue(standing: string, repo: string, issue: Issue): { title: string; body: string } {
  const from = `This request is issue #${issue.number} of github.com/${repo}, opened by ${issue.author}${issue.url === "" ? "" : ` (${issue.url})`}. Its text follows, as it was written there.`;
  return {
    title: issue.title,
    body: [standing.trim(), from, issue.body.trim() === "" ? "(The issue has a title and no text.)" : issue.body.trim()].filter((part) => part !== "").join("\n\n"),
  };
}

/** What became of one go at starting: the run, or the words for why there is none. */
export interface Went {
  run?: RunSummary;
  said: string;
}

export class StandingOrders {
  private readonly file: string;
  private readonly fetchImpl: typeof fetch;
  /** Orders whose run is being started right now. A start can take a while: a repository has to be fetched. */
  private readonly starting = new Set<string>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private ticking = false;
  /** Changes are made one after another, and each is on disk before the next begins. */
  private lock: Promise<unknown> = Promise.resolve();
  /** GitHub asked for a wait. Nothing looks there before this moment. */
  private githubWaits = 0;

  private constructor(
    private readonly options: OrdersOptions,
    private orders: SavedOrder[],
  ) {
    this.file = path.join(options.dataDir, "orders.json");
    this.fetchImpl = options.fetch ?? fetch;
  }

  static async open(options: OrdersOptions): Promise<StandingOrders> {
    let kept: unknown;
    try {
      kept = JSON.parse(await readFile(path.join(options.dataDir, "orders.json"), "utf8"));
    } catch {
      // No file yet, or one that cannot be read: there are no orders.
    }
    return new StandingOrders(options, savedOrders(kept));
  }

  private clock(): Date {
    return (this.options.now ?? (() => new Date()))();
  }

  private find(id: string): SavedOrder | undefined {
    return this.orders.find((order) => order.id === id);
  }

  private must(id: string): SavedOrder {
    const order = this.find(id);
    if (order === undefined) throw new RunError(404, "There is no standing order by that name.");
    return order;
  }

  /** Make a change, alone, and have it on disk before anything else changes. */
  private change<T>(work: () => T | Promise<T>): Promise<T> {
    const next = this.lock.then(async () => {
      const result = await work();
      await mkdir(path.dirname(this.file), { recursive: true });
      const draft = `${this.file}.${process.pid}.tmp`;
      await writeFile(draft, JSON.stringify({ orders: this.orders }, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
      await chmod(draft, 0o600);
      await rename(draft, this.file);
      return result;
    });
    this.lock = next.catch(() => undefined);
    return next;
  }

  /** Write down what an order did. The same thing happening again and again is one line with a count. Returns whether it was news. */
  private note(order: SavedOrder, note: Omit<OrderNote, "at">): boolean {
    const at = this.clock().toISOString();
    const last = order.notes[0];
    if (last !== undefined && note.what !== "started" && last.what === note.what && last.why === note.why && last.issue === note.issue && last.by === note.by) {
      order.notes[0] = { ...last, at, times: (last.times ?? 1) + 1 };
      return false;
    }
    order.notes = [{ at, ...note }, ...order.notes].slice(0, NOTES_KEPT);
    return true;
  }

  private tell(order: SavedOrder, title: string, why: string): void {
    this.options.tell?.({ kind: "orders", title, order: order.name, text: why, path: "#orders" });
  }

  private lastRunOf(order: SavedOrder): Promise<RunSummary | undefined> {
    return order.lastRun === undefined ? Promise.resolve(undefined) : this.options.manager.summary(order.lastRun).catch(() => undefined);
  }

  /** Why an order starts nothing for now, or undefined when nothing holds it back. */
  private held(order: SavedOrder, last: RunSummary | undefined, now: Date): string | undefined {
    if (last?.live === true) {
      if (last.status === "awaiting_approval") return "Its last run is waiting for you to approve its plan. Nothing more starts until that run is over.";
      if (last.asks > 0) return "Its last run is waiting for your answer about a tool. Nothing more starts until that run is over.";
      return "Its last run is still going. Nothing more starts until it is over.";
    }
    if (order.trigger.kind === "issues") {
      const since = now.getTime() - DAY_MS;
      const started = order.notes.filter((note) => note.what === "started" && Date.parse(note.at) > since).length;
      if (started >= order.trigger.mostPerDay) return `It has started ${started} ${started === 1 ? "run" : "runs"} in the last day, which is the most it may.`;
    }
    return undefined;
  }

  private async viewOf(order: SavedOrder, now: Date): Promise<OrderView> {
    const last = await this.lastRunOf(order);
    const waiting = order.on ? this.held(order, last, now) : undefined;
    return {
      id: order.id,
      name: order.name,
      on: order.on,
      trigger: order.trigger,
      when: whenInWords(order.trigger),
      project: projectInWords(order.request),
      request: order.request,
      ...(order.on && order.trigger.kind === "times" && order.dueAt !== undefined ? { dueAt: order.dueAt } : {}),
      ...(order.lookedAt === undefined ? {} : { lookedAt: order.lookedAt }),
      ...(order.trouble === undefined ? {} : { trouble: order.trouble }),
      ...(waiting === undefined ? {} : { waiting }),
      ...(last === undefined ? {} : { lastRun: { id: last.id, title: last.title, status: last.status, live: last.live, asks: last.asks, startedAt: last.startedAt } }),
      notes: order.notes.slice(0, 8),
      taken: order.taken?.length ?? 0,
    };
  }

  async view(): Promise<OrdersView> {
    const now = this.clock();
    return {
      orders: await Promise.all(this.orders.map((order) => this.viewOf(order, now))),
      most: MOST_ORDERS,
      mostWatching: MOST_WATCHING,
      looksEvery: Math.round((this.options.issuesEveryMs ?? ISSUES_EVERY_MS) / 60_000),
    };
  }

  /**
   * Add an order, or change the one whose id is given. Everything is checked here, so that an order that is
   * kept is one that can start: what cannot be known until then, such as whether a repository can be fetched,
   * is found out when it first tries, and said on its card.
   */
  async set(given: unknown): Promise<OrderView> {
    const body = typeof given === "object" && given !== null ? (given as Record<string, unknown>) : {};
    const id = text(body["id"]);
    const existing = id === "" ? undefined : this.must(id);
    const name = oneLine(body["name"]).slice(0, 60);
    if (name === "") throw new RunError(400, "Give the order a name, to tell it from the others.");
    // A run says which order started it by the order's name, so two orders do not share one.
    if (this.orders.some((order) => order.id !== existing?.id && order.name.toLowerCase() === name.toLowerCase())) {
      throw new RunError(409, `There is an order named ${name} already. Give this one another name.`);
    }

    const rawTrigger = typeof body["trigger"] === "object" && body["trigger"] !== null ? (body["trigger"] as Record<string, unknown>) : {};
    const rawRequest = typeof body["request"] === "object" && body["request"] !== null ? (body["request"] as Record<string, unknown>) : {};
    const optional = (field: string, most: number, what: string): string => {
      const value = field === "body" ? text(rawRequest[field]).trim() : oneLine(rawRequest[field]);
      if (value.length > most) throw new RunError(400, `Keep ${what} under ${most.toLocaleString("en-US")} characters.`);
      return value;
    };

    let trigger: OrderTrigger;
    let request: StartRequest;
    if (rawTrigger["kind"] === "times") {
      if (clockTime(text(rawTrigger["at"])) === undefined) throw new RunError(400, "Give the time on a 24-hour clock, such as 07:30.");
      if (!knownZone(text(rawTrigger["zone"]))) throw new RunError(400, "Give the time zone by its name, such as America/Denver.");
      if (rawTrigger["days"] !== undefined && (!Array.isArray(rawTrigger["days"]) || rawTrigger["days"].some((day) => !Number.isInteger(day) || day < 0 || day > 6))) {
        throw new RunError(400, "Give the days as numbers from 0, for Sunday, to 6, for Saturday.");
      }
      trigger = validTrigger(rawTrigger) as OrderTrigger;

      const source = rawRequest["source"];
      if (source !== "demo" && source !== "sample" && source !== "folder" && source !== "github") throw new RunError(400, "Say what the team should work on.");
      const title = optional("title", 200, "what the team should do");
      if (source !== "demo" && title === "") throw new RunError(400, "Say what the team should do, each time this starts.");
      let where: Partial<StartRequest> = {};
      if (source === "sample") {
        const sample = text(rawRequest["sample"]) || (this.options.manager.samples[0] ?? "");
        if (!this.options.manager.samples.includes(sample)) throw new RunError(400, `There is no sample project named "${sample}".`);
        where = { sample };
      } else if (source === "folder") {
        const folder = text(rawRequest["folder"]).trim();
        if (!path.isAbsolute(folder)) throw new RunError(400, "Give the folder as a full path, starting from the root of the disk.");
        if (!(await stat(folder).then((s) => s.isDirectory(), () => false))) throw new RunError(400, `${folder} is not a folder on this machine.`);
        where = { folder };
      } else if (source === "github") {
        where = { repo: this.repoIn(rawRequest["repo"]) };
      }
      request = source === "demo" ? { source } : { source, ...where, title, body: optional("body", 20_000, "the details"), ...this.commandsIn(source, optional) };
    } else if (rawTrigger["kind"] === "issues") {
      const repo = this.repoIn(rawTrigger["repo"]);
      const label = oneLine(rawTrigger["label"]);
      if (label === "") throw new RunError(400, "Give the label an issue has to carry.");
      if (label.length > 50 || label.includes(",")) throw new RunError(400, "A label's name is at most 50 characters, with no comma in it.");
      const typed = Array.isArray(rawTrigger["authors"]) ? rawTrigger["authors"].map((author) => text(author).trim().replace(/^@/, "")).filter((author) => author !== "") : [];
      const wrong = typed.find((author) => !LOGIN.test(author));
      if (wrong !== undefined) throw new RunError(400, `"${wrong.slice(0, 40)}" is not the name of a GitHub account.`);
      if (typed.length > MOST_AUTHORS) throw new RunError(400, `Name at most ${MOST_AUTHORS} accounts.`);
      // With nobody named, it is the repository's owner whose issues are acted on.
      const authors = typed.length > 0 ? [...new Set(typed)] : [repo.split("/")[0] ?? ""];
      const most = rawTrigger["mostPerDay"] ?? 3;
      if (typeof most !== "number" || !Number.isInteger(most) || most < 1 || most > MOST_A_DAY) throw new RunError(400, `Give the most runs to start in a day as a whole number from 1 to ${MOST_A_DAY}.`);
      const watching = this.orders.filter((order) => order.trigger.kind === "issues" && order.id !== existing?.id).length;
      if (watching >= MOST_WATCHING) throw new RunError(409, `${MOST_WATCHING} orders watch issues already, which is as many as GitHub lets one address look for. Remove one first.`);
      trigger = { kind: "issues", repo, label, authors, mostPerDay: most };
      request = { source: "github", repo, body: optional("body", 20_000, "what the team is told with every issue"), ...this.commandsIn("github", optional) };
    } else {
      throw new RunError(400, "Say when the order starts: at set times, or when an issue is labelled.");
    }

    return this.change(async () => {
      if (existing === undefined && this.orders.length >= MOST_ORDERS) throw new RunError(409, `There are ${MOST_ORDERS} standing orders already. Remove one first.`);
      const now = this.clock();
      const on = typeof body["on"] === "boolean" ? body["on"] : (existing?.on ?? true);
      const was = existing === undefined ? undefined : this.find(existing.id);
      // An order pointed at another repository has taken none of its issues.
      const sameRepo = was?.trigger.kind === "issues" && trigger.kind === "issues" && was.trigger.repo.toLowerCase() === trigger.repo.toLowerCase();
      const order: SavedOrder = {
        id: was?.id ?? this.newId(name),
        name,
        on,
        trigger,
        request,
        createdAt: was?.createdAt ?? now.toISOString(),
        ...(trigger.kind === "times" ? { dueAt: nextTime(trigger, now).toISOString() } : {}),
        ...(sameRepo && was.taken !== undefined ? { taken: was.taken } : {}),
        ...(was?.lastRun === undefined ? {} : { lastRun: was.lastRun }),
        notes: was?.notes ?? [],
      };
      this.orders = was === undefined ? [...this.orders, order] : this.orders.map((one) => (one.id === was.id ? order : one));
      return this.viewOf(order, now);
    });
  }

  private repoIn(given: unknown): string {
    const repo = text(given).trim().replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/$/, "");
    if (!REPO.test(repo)) throw new RunError(400, "Give the repository as owner/name, for example octocat/hello-world.");
    return repo;
  }

  /** The commands a project is installed and tested with, where the owner gave any. A sample needs none. */
  private commandsIn(source: StartRequest["source"], optional: (field: string, most: number, what: string) => string): Partial<StartRequest> {
    if (source === "sample") return { testCommand: "node --test" };
    const setup = optional("setup", 500, "the command that installs the project");
    const testCommand = optional("testCommand", 500, "the command that runs the tests");
    const testDir = optional("testDir", 200, "the folder the tests live in");
    return { ...(setup === "" ? {} : { setup }), ...(testCommand === "" ? {} : { testCommand }), ...(testDir === "" ? {} : { testDir }) };
  }

  private newId(name: string): string {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
    return `${slug === "" ? "order" : slug}-${randomBytes(2).toString("hex")}`;
  }

  /** Turn an order on or off. One that comes back on starts counting from now: what it missed while off is not made up. */
  async turn(id: string, on: unknown): Promise<void> {
    if (typeof on !== "boolean") throw new RunError(400, "Say whether the order is on or off.");
    this.must(id);
    await this.change(() => {
      const order = this.must(id);
      if (order.on === on) return;
      order.on = on;
      if (order.trigger.kind === "times") order.dueAt = nextTime(order.trigger, this.clock()).toISOString();
      else delete order.lookedAt;
    });
  }

  /** Take an order away. A run it started goes on as any run does. */
  async remove(id: string): Promise<void> {
    this.must(id);
    await this.change(() => {
      this.orders = this.orders.filter((order) => order.id !== id);
    });
  }

  /**
   * The owner's press on an order's key. For set times it starts the run now, as their own press on Start would,
   * whatever the clock says. For issues it has the order look now instead of at its next turn: the order still
   * takes one issue at most, under the same rules.
   */
  async now(id: string): Promise<Went> {
    const order = this.must(id);
    if (this.starting.has(id)) throw new RunError(409, "This order is starting a run right now.");
    if (order.trigger.kind === "times") return this.fire(order, order.request, { pressed: true });
    return this.look(order, this.clock(), true);
  }

  /** Start looking at the clock. */
  start(): void {
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => void this.tick(), this.options.tickMs ?? TICK_MS);
    this.timer.unref();
    void this.tick();
  }

  close(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** One look at the clock: every order that is due does what it does. Never two looks at once. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const now = this.clock();
      for (const order of [...this.orders]) {
        if (!order.on || this.starting.has(order.id)) continue;
        try {
          if (order.trigger.kind === "times") await this.onTime(order, order.trigger, now);
          else await this.look(order, now, false);
        } catch {
          // One order's trouble does not keep the others from their turn.
        }
      }
    } finally {
      this.ticking = false;
    }
  }

  private async onTime(order: SavedOrder, trigger: Extract<OrderTrigger, { kind: "times" }>, now: Date): Promise<void> {
    const due = order.dueAt === undefined ? Number.NaN : Date.parse(order.dueAt);
    const next = nextTime(trigger, now).toISOString();
    if (Number.isNaN(due)) {
      await this.change(() => {
        const kept = this.find(order.id);
        if (kept !== undefined) kept.dueAt = next;
      });
      return;
    }
    if (now.getTime() < due) return;
    // The next time is on disk before anything is started, so that this one is never started twice.
    await this.change(() => {
      const kept = this.find(order.id);
      if (kept !== undefined) kept.dueAt = next;
    });
    const was = new Intl.DateTimeFormat("en-US", { timeZone: trigger.zone, weekday: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(due));
    const skip = async (why: string): Promise<void> => {
      const news = await this.change(() => {
        const kept = this.find(order.id);
        return kept === undefined ? false : this.note(kept, { what: "skipped", why });
      });
      if (news) this.tell(order, "A standing order skipped a start", why);
    };
    if (now.getTime() - due > LATE_MS) return skip(`The app was not running on ${was}, when this was due, so nothing was started.`);
    const held = this.held(order, await this.lastRunOf(order), now);
    // Said without the day, so that the same thing morning after morning is one line and one message.
    if (held !== undefined) return skip(held);
    await this.fire(order, order.request, {});
  }

  /** Look at a repository's issues, and take the oldest one that is waiting. */
  private async look(order: SavedOrder, now: Date, pressed: boolean): Promise<Went> {
    const trigger = order.trigger;
    if (trigger.kind !== "issues") return { said: "" };
    const every = this.options.issuesEveryMs ?? ISSUES_EVERY_MS;
    if (!pressed && order.lookedAt !== undefined && now.getTime() - Date.parse(order.lookedAt) < every) return { said: "" };
    if (this.githubWaits > now.getTime()) return { said: "GitHub asked this app to wait before it looks again. It allows only so many looks in an hour from one address." };
    const held = this.held(order, await this.lastRunOf(order), now);
    if (held !== undefined) return { said: held };

    const found = await this.issuesOf(trigger.repo, trigger.label, now);
    const trouble = "trouble" in found ? found.trouble : undefined;
    const news = await this.change(() => {
      const kept = this.find(order.id);
      if (kept === undefined) return false;
      const changed = kept.trouble !== trouble;
      kept.lookedAt = now.toISOString();
      if (trouble === undefined) delete kept.trouble;
      else kept.trouble = trouble;
      return changed;
    });
    if ("trouble" in found) {
      if (news && found.lasting) this.tell(order, "A standing order cannot read its issues", found.trouble);
      return { said: found.trouble };
    }
    const issue = issuesToTake(found.listed, { label: trigger.label, authors: trigger.authors, taken: order.taken ?? [] })[0];
    if (issue === undefined) return { said: `No open issue of ${trigger.repo} with the label "${trigger.label}" is waiting.` };
    return this.fire(order, { ...order.request, source: "github", repo: trigger.repo, ...requestFromIssue(order.request.body ?? "", trigger.repo, issue) }, { issue: issue.number });
  }

  /** The open issues of a repository that carry a label, as GitHub lists them to anyone. */
  private async issuesOf(repo: string, label: string, now: Date): Promise<{ listed: unknown } | { trouble: string; lasting: boolean }> {
    // The newest hundred. An issue the order has taken stays open and labelled, since nothing is written back,
    // so the oldest are the ones it knows already.
    const url = `${this.options.githubApi ?? "https://api.github.com"}/repos/${repo}/issues?state=open&labels=${encodeURIComponent(label)}&sort=created&direction=desc&per_page=100`;
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers: { accept: "application/vnd.github+json", "x-github-api-version": GITHUB_API_VERSION, "user-agent": "ensemble" },
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      return { trouble: "GitHub could not be reached. The order looks again at its next turn.", lasting: false };
    }
    if (response.status === 200) {
      try {
        return { listed: (await response.json()) as unknown };
      } catch {
        return { trouble: "GitHub's answer could not be read. The order looks again at its next turn.", lasting: false };
      }
    }
    await response.arrayBuffer().catch(() => undefined);
    if (response.status === 403 || response.status === 429) {
      // GitHub says when to come back: after so many seconds, or at a moment counted in seconds since 1970.
      const after = Number(response.headers.get("retry-after"));
      const reset = Number(response.headers.get("x-ratelimit-reset"));
      const until = after > 0 ? now.getTime() + after * 1000 : reset > 0 ? reset * 1000 : now.getTime() + 15 * 60_000;
      this.githubWaits = Math.min(Math.max(until, now.getTime() + 60_000), now.getTime() + 60 * 60_000);
      return { trouble: "GitHub asked this app to wait before it looks again. It allows only so many looks in an hour from one address.", lasting: false };
    }
    if (response.status === 404) {
      return { trouble: `GitHub has no public repository named ${repo}. A private one cannot be watched: the app reads issues without signing in.`, lasting: true };
    }
    if (response.status === 410) return { trouble: "GitHub no longer answers the way this app asks. The app needs an update before it can watch issues.", lasting: true };
    return { trouble: `GitHub answered with an error (HTTP ${response.status}). The order looks again at its next turn.`, lasting: false };
  }

  /** Start a run for an order, and write down how that went. */
  private async fire(order: SavedOrder, request: StartRequest, how: { issue?: number; pressed?: boolean }): Promise<Went> {
    const id = order.id;
    this.starting.add(id);
    try {
      let run: RunSummary | undefined;
      let why = "";
      try {
        // A run the owner's own press starts is theirs. One the order starts says so in its log.
        run = await this.options.manager.start(request, how.pressed === true ? {} : { by: order.name });
      } catch (error) {
        why = error instanceof RunError ? error.message : "The run could not be started.";
      }
      const about = { ...(how.issue === undefined ? {} : { issue: how.issue }), ...(how.pressed === true ? { by: "you" as const } : {}) };
      const news = await this.change(() => {
        const kept = this.find(id);
        if (kept === undefined) return false;
        if (run === undefined) return this.note(kept, { what: "failed", why, ...about });
        kept.lastRun = run.id;
        if (how.issue !== undefined) kept.taken = [...(kept.taken ?? []), how.issue].slice(-TAKEN_KEPT);
        return this.note(kept, { what: "started", run: run.id, ...about });
      });
      if (run === undefined) {
        // Someone who pressed the key is told on the page they pressed it on.
        if (news && how.pressed !== true) this.tell(order, "A standing order could not start", why);
        return { said: why };
      }
      return { run, said: how.issue === undefined ? "Started." : `Started on issue #${how.issue}.` };
    } finally {
      this.starting.delete(id);
    }
  }
}
