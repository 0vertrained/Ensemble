/**
 * A bot on Discord that the owner talks to.
 *
 * What the owner says to it in a direct message is said to the aide, and the aide's answer comes back there.
 * What needs the owner comes to them the same way, with keys under it: a plan to approve or send back, a tool
 * to allow or not, a run the aide put up to start.
 *
 * The app reaches out to Discord and Discord never reaches in. The bot holds one connection open from this
 * machine, so nothing here listens for the internet.
 *
 *  - It answers one person. The owner shows who they are once, by sending the bot a code the app shows in
 *    Settings. After that only that account's messages and presses are acted on, and only in a direct message.
 *    Anyone and anything else is ignored without a word.
 *  - It can do what the owner's own page can, and less: say something to the aide, answer a plan, answer a
 *    tool, start a run the aide put up. Each goes through the function the page calls, and the log says the
 *    answer came by way of Discord. It changes no setting and opens no pull request.
 *  - The aide is no freer here than in the app: it puts a run up, and a person's press starts it.
 *  - What passes through Discord is Discord's to carry: what the owner says, what the aide answers, and the
 *    plan they are asked about. The panel that turns this on says so.
 *  - The token is kept on this server, readable by this account only, and is never sent to a page.
 */
import { randomInt } from "node:crypto";
import { commandFrom, type RunEvent } from "@ensemble/core";
import { whereOf, type ChatManager, type ChatSignal } from "./chats.js";
import { messageFor, type Outgoing } from "./notify.js";
import { RunError, type Heard, type RunManager } from "./runs.js";
import type { SettingsStore } from "./settings.js";

/** What is kept. The token is in here, so this is never sent to a page as it is. */
export interface SavedDiscord {
  on: boolean;
  token?: string;
  /** The bot, as Discord named it when the token was saved. */
  bot?: { id: string; name: string };
  /** The one account it answers, and the direct message it has with them. */
  owner?: { id: string; name: string; channel: string };
  /** The conversation with the aide that what is said there goes to. */
  chat?: string;
  /** The address of the app, for a message to link back to. */
  link?: string;
}

/** What a page is shown: whether there is a token, never the token. */
export interface DiscordView {
  on: boolean;
  token: boolean;
  /** The bot's name on Discord. */
  bot: string | null;
  /** The account it answers. */
  owner: string | null;
  /** The code to send the bot, while it waits to learn whom it answers. */
  code: { text: string; until: string } | null;
  /** Whether the line to Discord is up. */
  line: "off" | "connecting" | "connected" | "stopped";
  /** Why the line is down, when it is down for good. */
  why?: string;
  /** How the last message to the owner fared, since the app started. */
  last: { at: string; ok: boolean; error?: string } | null;
}

/** As much of a socket as the line to Discord uses. Node's own WebSocket is one. */
export interface GatewaySocket {
  send(data: string): void;
  close(code?: number): void;
  addEventListener(type: "open" | "message" | "close" | "error", listener: (event: { data?: unknown; code?: number }) => void): void;
}

export interface DiscordOptions {
  store: SettingsStore;
  runs: RunManager;
  /** The conversations with the aide. Left out, the bot only brings what needs the owner. */
  chats?: ChatManager;
  /** Asks Discord. Replaced in tests. */
  fetch?: typeof fetch;
  /** Opens the line to Discord. Replaced in tests. */
  socket?: (url: string) => GatewaySocket;
  /** Where Discord's API is. For tests. */
  api?: string;
  now?: () => Date;
  /** A number from 0 up to 1, for when the first heartbeat goes. */
  random?: () => number;
  /** How long to wait before the line is tried again, the first time. */
  retryMs?: number;
}

class DiscordError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface Button {
  label: string;
  id?: string;
  url?: string;
  kind?: "go" | "plain";
}

/** Only direct messages are asked for. What is said in one reaches a bot without any wider permission. */
const INTENTS = 1 << 12;
/** Close codes after which trying again cannot help: the token, the version or the permissions are wrong. */
const FOR_GOOD: Record<number, string> = {
  4004: "Discord does not accept this token.",
  4010: "Discord turned the connection down (4010).",
  4011: "Discord turned the connection down (4011).",
  4012: "Discord no longer speaks the version this app uses.",
  4013: "Discord turned the connection down (4013).",
  4014: "Discord turned the connection down: the bot asked for a permission it was not given.",
};
/** The most Discord takes in one message is 2000 characters. */
const MOST = 1900;
const CODE_MINUTES = 10;
const CODE_TRIES = 5;
/** Letters and digits that are not taken for one another when read off a screen. */
const CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const TOKEN = /^[A-Za-z0-9_-]{18,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{20,}$/;
const STANDING: Record<string, string> = {
  running: "working",
  awaiting_approval: "its plan waits for you",
  succeeded: "finished",
  failed: "stopped short",
  escalated: "stopped short",
  rejected: "plan sent back",
  interrupted: "interrupted",
};
const HELP = [
  "Say anything and it is said to the aide, which answers here.",
  "A few words are taken as commands when they are the whole message:",
  "`runs` lists the runs, and brings back a plan that waits for you.",
  "`new` begins a new conversation with the aide.",
  "`stop` stops an answer the aide is writing.",
  "`help` says this again.",
  "A plan, a tool that waits, and a run the aide put up each come with keys to press.",
].join("\n");

const clip = (text: string, most: number): string => (text.length > most ? `${text.slice(0, Math.max(0, most - 1)).trimEnd()}…` : text);
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/**
 * Text someone else wrote, made fit to show in a message. A link that shows one address and leads to another
 * is written out as both, and three backticks cannot close the block the text is shown in.
 */
export function discordText(text: string): string {
  return text.replace(/\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]+)\)/g, "$1 ($2)");
}
const inBlock = (text: string, most: number): string => `\`\`\`\n${clip(text, most).replaceAll("```", "'''")}\n\`\`\``;

/** Cut a long text into messages Discord takes, at the end of a paragraph or a line where one is near. */
export function discordParts(text: string, most = MOST): string[] {
  const out: string[] = [];
  let rest = text.trim();
  let open = false;
  while (rest.length > 0) {
    let piece = rest;
    if (piece.length > most) {
      const cut = Math.max(rest.lastIndexOf("\n\n", most), rest.lastIndexOf("\n", most));
      const at = cut > most / 2 ? cut : Math.max(rest.lastIndexOf(" ", most), 0) > most / 2 ? rest.lastIndexOf(" ", most) : most;
      piece = rest.slice(0, at);
    }
    rest = rest.slice(piece.length).replace(/^\s+/, "");
    // A block of code that runs over the cut is closed in this message and opened again in the next.
    const fences = (piece.match(/```/g) ?? []).length;
    const body = `${open ? "```\n" : ""}${piece.trimEnd()}`;
    open = open ? fences % 2 === 0 : fences % 2 === 1;
    out.push(open && rest.length > 0 ? `${body}\n\`\`\`` : body);
  }
  return out;
}

/** The plan of a run, what the team said it cannot do, and the tests the project has that it changes, read out of the run's log. */
function planOf(events: readonly RunEvent[]): { tasks: { id: string; title: string }[]; cannotDo: { asked: string; why: string }[]; outdated: { test: string; file: string; why: string }[]; small: boolean; read: boolean } {
  let tasks: { id: string; title: string }[] = [];
  let cannotDo: { asked: string; why: string }[] = [];
  let outdated: { test: string; file: string; why: string }[] = [];
  let small = false;
  /** Roles left off the team, which only a benchmark does. */
  let without: readonly string[] = [];
  for (const event of events) {
    if (event.type === "run.started") without = event.without ?? [];
    // A small job's plan is made by the harness, and is in the log as that.
    if (event.type === "plan.made") tasks = event.plan.tasks.map((task) => ({ id: task.id, title: task.title }));
    if (event.type === "team.sized") small = event.size === "small";
    if (event.type !== "artifact.accepted") continue;
    const made = event.artifact as { tasks?: unknown; cannotDo?: unknown; outdated?: unknown } | null;
    if (event.kind === "task_plan" && Array.isArray(made?.tasks)) {
      tasks = made.tasks.flatMap((task) => (typeof task === "object" && task !== null ? [{ id: String((task as { id?: unknown }).id ?? ""), title: String((task as { title?: unknown }).title ?? "") }] : []));
    }
    if (event.kind === "prd" && Array.isArray(made?.cannotDo)) {
      cannotDo = made.cannotDo.flatMap((one) => (typeof one === "object" && one !== null ? [{ asked: String((one as { asked?: unknown }).asked ?? ""), why: String((one as { why?: unknown }).why ?? "") }] : []));
    }
    if (event.kind === "architecture") {
      outdated = !Array.isArray(made?.outdated)
        ? []
        : made.outdated.flatMap((one: unknown) => {
            const { file, tests, why } = (one ?? {}) as Record<string, unknown>;
            return Array.isArray(tests) ? tests.map((test) => ({ test: String(test), file: String(file ?? ""), why: String(why ?? "") })) : [];
          });
    }
  }
  // On a team without QA nobody changes them, unless the job is small and its developer does.
  return { tasks, cannotDo, outdated: without.includes("qa") && !small ? [] : outdated, small, read: !without.includes("reviewer") };
}

/**
 * What the owner is told of a plan that waits: its tasks, what the finished work will be checked with when the
 * run is on a project that was read, which tests the project has it changes, and what the team said it cannot
 * do. The command is the project's own text or a person's, so it goes in a code span, where Discord reads
 * nothing into it.
 */
export function planSays(title: string, events: readonly RunEvent[]): string {
  const { tasks, cannotDo, outdated, small, read: reviewed } = planOf(events);
  const read = events.find((event) => event.type === "project.read");
  const lines = [
    "**A plan is waiting for you**",
    `"${clip(oneLine(discordText(title)), 80)}": the team has a plan of ${tasks.length === 1 ? "one task" : `${tasks.length} tasks`}. No code is written until you approve it.`,
    "",
    ...tasks.slice(0, 12).map((task) => `\`${clip(oneLine(task.id), 12).replaceAll("`", "'")}\` ${clip(oneLine(discordText(task.title)), 100)}`),
    ...(tasks.length > 12 ? [`And ${tasks.length - 12} more, in the app.`] : []),
    // What a yes agrees to on a small job, said where the yes is given.
    ...(small ? ["", "A small job: one developer writes the change and its tests, and a reviewer reads both. The tech lead, the designer and QA sit this one out."] : []),
  ];
  if (read?.type === "project.read") {
    lines.push("", `The work will be checked with \`${clip(oneLine(read.test.command), 120).replaceAll("`", "'")}\`, ${discordText(commandFrom(read.test.from, read))}.`);
  }
  if (outdated.length > 0) {
    // A test that is changed holds the work to something else than it did, so which ones is said where the yes is given.
    const it = outdated.length === 1 ? "it" : "them";
    lines.push("", `**What you asked for contradicts ${outdated.length === 1 ? "one test" : `${outdated.length} tests`} the project has.** ${small ? `The developer changes ${it} with the code` : `QA brings ${it} up to date before the code is written`}${reviewed ? ", and the reviewer reads the change" : ""}:`);
    for (const one of outdated.slice(0, 6)) lines.push(`- "${clip(oneLine(discordText(one.test)), 120)}" in \`${clip(oneLine(one.file), 100).replaceAll("`", "'")}\`${one.why.trim() === "" ? "" : ` (${clip(oneLine(discordText(one.why)), 200)})`}`);
    if (outdated.length > 6) lines.push(`And ${outdated.length - 6} more, in the app.`);
  }
  if (cannotDo.length > 0) {
    lines.push("", `**The team says it cannot do ${cannotDo.length === 1 ? "one thing" : `${cannotDo.length} things`} you asked for.** The plan goes ahead without ${cannotDo.length === 1 ? "it" : "them"}:`);
    for (const one of cannotDo.slice(0, 6)) lines.push(`- ${clip(oneLine(discordText(one.asked)), 200)}${one.why.trim() === "" ? "" : ` (${clip(oneLine(discordText(one.why)), 200)})`}`);
    if (cannotDo.length > 6) lines.push(`And ${cannotDo.length - 6} more, in the app.`);
  }
  return lines.join("\n");
}

export function savedDiscord(value: unknown): SavedDiscord {
  const given = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const text = (from: unknown, key: string): string | undefined => {
    const found = typeof from === "object" && from !== null ? (from as Record<string, unknown>)[key] : undefined;
    return typeof found === "string" && found !== "" ? found : undefined;
  };
  const token = text(given, "token");
  const botId = text(given["bot"], "id");
  const ownerId = text(given["owner"], "id");
  const channel = text(given["owner"], "channel");
  const chat = text(given, "chat");
  const link = text(given, "link");
  return {
    on: given["on"] === true && token !== undefined,
    ...(token === undefined ? {} : { token }),
    ...(botId === undefined ? {} : { bot: { id: botId, name: text(given["bot"], "name") ?? "the bot" } }),
    ...(ownerId === undefined || channel === undefined ? {} : { owner: { id: ownerId, name: text(given["owner"], "name") ?? "you", channel } }),
    ...(chat === undefined ? {} : { chat }),
    ...(link === undefined ? {} : { link }),
  };
}

export class DiscordBot {
  private readonly ask: typeof fetch;
  private readonly api: string;
  private readonly now: () => Date;

  // ---- the line to Discord
  private socket: GatewaySocket | undefined;
  private line: DiscordView["line"] = "off";
  private why: string | undefined;
  private seq: number | null = null;
  private session: { id: string; url: string } | undefined;
  private gateway: string | undefined;
  private beat: ReturnType<typeof setTimeout> | undefined;
  private again: ReturnType<typeof setTimeout> | undefined;
  private acked = true;
  private tries = 0;
  /** Counts the lines opened, so that what an old one says is not taken for the new one's. */
  private life = 0;

  // ---- whom it answers, and what it is in the middle of
  private code: { text: string; until: number; wrong: number } | undefined;
  /** A plan the owner said they would send back, waiting for the reason in their next message. */
  private reason: { run: string; until: number } | undefined;
  private last: DiscordView["last"] = null;
  /** What is in hand, one thing after another, so that messages arrive in the order they were made. */
  private work: Promise<unknown> = Promise.resolve();
  /** The turns of the aide that were begun here, each with how to stop listening to it. */
  private readonly turns = new Map<string, () => void>();
  /** The turns whose answer the owner already has, while the aide finishes what it does after one. */
  private readonly answered = new Set<string>();
  /** What the owner said in that time, in the order it was said. It is said to the aide when the turn is over. */
  private readonly held = new Map<string, string[]>();

  constructor(private readonly options: DiscordOptions) {
    this.ask = options.fetch ?? fetch;
    this.api = (options.api ?? "https://discord.com/api/v10").replace(/\/+$/, "");
    this.now = options.now ?? (() => new Date());
  }

  private get saved(): SavedDiscord {
    return this.options.store.discord;
  }

  private keep(change: (saved: SavedDiscord) => SavedDiscord): Promise<void> {
    return this.options.store.update((all) => {
      all.discord = change(savedDiscord(all.discord));
    });
  }

  view(): DiscordView {
    const { on, token, bot, owner } = this.saved;
    const code = this.code !== undefined && this.code.until > this.now().getTime() && owner === undefined ? this.code : undefined;
    return {
      on,
      token: token !== undefined,
      bot: bot?.name ?? null,
      owner: owner?.name ?? null,
      code: code === undefined ? null : { text: code.text, until: new Date(code.until).toISOString() },
      line: on ? this.line : "off",
      ...(on && this.why !== undefined ? { why: this.why } : {}),
      last: this.last,
    };
  }

  /** Open the line if the owner had it on when the app last stopped. */
  start(): void {
    if (this.saved.on) this.open();
  }

  /** Close the line for good, as when the app stops. */
  close(): void {
    this.hangUp();
    for (const stop of this.turns.values()) stop();
    this.turns.clear();
    this.answered.clear();
    this.held.clear();
  }

  // ------------------------------------------------------------------ settings

  /**
   * Change the settings. A token is kept when one is given, and left as it is when the field is empty. A new
   * token is put to Discord before it is kept, and the bot it belongs to has to be told again whom it answers.
   */
  async set(given: unknown, from: { origin?: string } = {}): Promise<void> {
    const want = typeof given === "object" && given !== null ? (given as Record<string, unknown>) : {};
    const now = this.saved;
    if (want["removeToken"] === true) {
      this.hangUp();
      this.code = undefined;
      await this.keep((saved) => ({ on: false, ...(saved.chat === undefined ? {} : { chat: saved.chat }) }));
      return;
    }
    const typed = typeof want["token"] === "string" ? want["token"].trim() : "";
    if (typed !== "" && !TOKEN.test(typed)) throw new RunError(400, "That does not look like a bot's token. In Discord's developer pages it is under Bot, and it has two dots in it. Paste it with nothing before or after it.");
    const token = typed !== "" ? typed : now.token;
    const on = want["on"] === undefined ? now.on : want["on"] === true;
    if (on && token === undefined) throw new RunError(400, "The bot needs its token. Paste it here first.");

    let bot = now.bot;
    let owner = now.owner;
    if (typed !== "" && typed !== now.token) {
      // The token is put to Discord before it is kept, and what Discord calls the bot is what the page shows.
      const me = await this.rest<{ id?: unknown; username?: unknown; bot?: unknown }>(typed, "GET", "/users/@me").catch((error: unknown) => {
        throw new RunError(400, error instanceof DiscordError && error.status === 401 ? "Discord does not accept this token." : `Discord could not be asked about this token: ${error instanceof Error ? error.message : String(error)}`);
      });
      if (typeof me.id !== "string" || me.bot !== true) throw new RunError(400, "That token is not a bot's. Make an application in Discord's developer pages, add a bot to it, and paste the bot's token.");
      bot = { id: me.id, name: typeof me.username === "string" ? me.username : "the bot" };
      // Another bot is another line in Discord: whoever it answered has to say so to this one.
      owner = undefined;
    }
    if (want["unpair"] === true) owner = undefined;
    const link = (from.origin ?? "").replace(/\/+$/, "");
    await this.keep((saved) => ({
      on,
      ...(token === undefined ? {} : { token }),
      ...(bot === undefined ? {} : { bot }),
      ...(owner === undefined ? {} : { owner }),
      ...(saved.chat === undefined ? {} : { chat: saved.chat }),
      ...(/^https?:\/\//.test(link) ? { link } : saved.link === undefined ? {} : { link: saved.link }),
    }));
    if (!on) {
      this.hangUp();
      this.code = undefined;
      return;
    }
    // A bot that answers nobody yet waits for the code. A new one is made when the owner asks, when the old one
    // has run out, and when whom it answers was just forgotten.
    if (owner === undefined && (want["pair"] === true || want["unpair"] === true || this.code === undefined || this.code.until <= this.now().getTime())) this.newCode();
    if (owner !== undefined) this.code = undefined;
    if (this.line === "off" || this.line === "stopped" || (typed !== "" && typed !== now.token)) this.open();
  }

  private newCode(): void {
    const letters = Array.from({ length: 8 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join("");
    this.code = { text: `${letters.slice(0, 4)}-${letters.slice(4)}`, until: this.now().getTime() + CODE_MINUTES * 60_000, wrong: 0 };
  }

  // ------------------------------------------------------------------ Discord's API

  private async rest<T>(token: string, method: string, route: string, body?: unknown): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const response = await this.ask(`${this.api}${route}`, {
        method,
        headers: { authorization: `Bot ${token}`, "user-agent": "DiscordBot (https://github.com/0vertrained/Ensemble, 1)", ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(20_000),
      });
      if (response.status === 204) return undefined as T;
      const answer = (await response.json().catch(() => ({}))) as { message?: unknown; retry_after?: unknown };
      // Discord asks for a wait, and says how long. It is waited once or twice, and not for long.
      if (response.status === 429 && attempt < 2) {
        const wait = typeof answer.retry_after === "number" ? Math.min(10_000, Math.max(0, answer.retry_after * 1000)) : 1000;
        await new Promise((resolve) => setTimeout(resolve, wait));
        continue;
      }
      if (!response.ok) throw new DiscordError(response.status, `${typeof answer.message === "string" ? clip(answer.message.replaceAll(token, "[token]"), 200) : "Discord answered with an error"} (${response.status})`);
      return answer as T;
    }
  }

  /** Send the owner a message, in as many parts as it takes. The keys go under the last part. */
  private async send(content: string, buttons: Button[] = []): Promise<void> {
    const { token, owner } = this.saved;
    if (token === undefined || owner === undefined) return;
    await this.sendTo(token, owner.channel, content, buttons);
  }

  private async sendTo(token: string, channel: string, content: string, buttons: Button[] = []): Promise<void> {
    const pieces = discordParts(content);
    try {
      for (const [index, piece] of pieces.entries()) {
        await this.rest(token, "POST", `/channels/${channel}/messages`, {
          content: piece,
          // Nobody is ever notified by name, and no address is unfolded into a preview.
          allowed_mentions: { parse: [] },
          flags: 4,
          ...(index === pieces.length - 1 && buttons.length > 0 ? { components: keys(buttons) } : {}),
        });
      }
      this.last = { at: this.now().toISOString(), ok: true };
    } catch (error) {
      this.last = { at: this.now().toISOString(), ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  // ------------------------------------------------------------------ the line

  private state(line: DiscordView["line"], why?: string): void {
    this.line = line;
    this.why = why;
  }

  private hangUp(): void {
    this.life += 1;
    clearTimeout(this.beat);
    clearTimeout(this.again);
    const socket = this.socket;
    this.socket = undefined;
    this.session = undefined;
    this.seq = null;
    this.tries = 0;
    this.state("off");
    try {
      socket?.close(1000);
    } catch {
      // Closed already.
    }
  }

  /** Open the line from nothing: a new session with Discord. */
  private open(): void {
    this.hangUp();
    this.state("connecting");
    void this.connect(this.life);
  }

  private async connect(life: number): Promise<void> {
    const token = this.saved.token;
    if (life !== this.life || token === undefined) return;
    this.state("connecting");
    let address: string;
    try {
      address = this.session?.url ?? (this.gateway ??= (await this.rest<{ url: string }>(token, "GET", "/gateway/bot")).url);
    } catch (error) {
      if (life !== this.life) return;
      if (error instanceof DiscordError && error.status === 401) return this.state("stopped", "Discord does not accept this token.");
      return this.later(life);
    }
    if (life !== this.life) return;
    let socket: GatewaySocket;
    try {
      socket = (this.options.socket ?? ((url: string) => new WebSocket(url) as unknown as GatewaySocket))(`${address.replace(/\/+$/, "")}/?v=10&encoding=json`);
    } catch {
      return this.later(life);
    }
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      if (socket === this.socket && life === this.life) this.onPayload(socket, life, token, String(event.data ?? ""));
    });
    socket.addEventListener("close", (event) => {
      if (socket !== this.socket || life !== this.life) return;
      clearTimeout(this.beat);
      this.socket = undefined;
      const code = event.code ?? 0;
      const forGood = FOR_GOOD[code];
      if (forGood !== undefined) return this.state("stopped", forGood);
      // A session Discord has let go of cannot be taken up again.
      if (code === 4007 || code === 4009) this.session = undefined;
      this.later(life);
    });
    socket.addEventListener("error", () => undefined);
  }

  /** Try the line again after a wait that grows, to a minute at most. */
  private later(life: number): void {
    if (life !== this.life) return;
    this.state("connecting");
    const first = this.options.retryMs ?? 1000;
    const wait = Math.min(60_000, first * 2 ** Math.min(this.tries, 6));
    this.tries += 1;
    clearTimeout(this.again);
    this.again = setTimeout(() => void this.connect(life), wait);
    this.again.unref?.();
  }

  /**
   * Let go of a line and take it up again. It is not waited for to say that it closed: a line that has gone
   * quiet may never say so.
   */
  private drop(socket: GatewaySocket, life: number): void {
    if (socket !== this.socket || life !== this.life) return;
    clearTimeout(this.beat);
    this.socket = undefined;
    try {
      socket.close(4000);
    } catch {
      // Closed already.
    }
    this.later(life);
  }

  private say(socket: GatewaySocket, payload: unknown): void {
    try {
      socket.send(JSON.stringify(payload));
    } catch {
      // The line went down under it. Its closing is what is acted on.
    }
  }

  private onPayload(socket: GatewaySocket, life: number, token: string, text: string): void {
    let payload: { op?: unknown; d?: unknown; s?: unknown; t?: unknown };
    try {
      payload = JSON.parse(text) as typeof payload;
    } catch {
      return;
    }
    if (typeof payload.s === "number") this.seq = payload.s;
    switch (payload.op) {
      case 10: {
        // Hello. A heartbeat goes at the pace Discord names, the first one after a part of it chosen by chance.
        const every = Number((payload.d as { heartbeat_interval?: unknown } | null)?.heartbeat_interval) || 41_250;
        this.acked = true;
        const tick = (): void => {
          if (socket !== this.socket) return;
          // An unanswered heartbeat means nobody is at the other end. The line is dropped and taken up again.
          if (!this.acked) return this.drop(socket, life);
          this.acked = false;
          this.say(socket, { op: 1, d: this.seq });
          this.beat = setTimeout(tick, every);
          this.beat.unref?.();
        };
        clearTimeout(this.beat);
        this.beat = setTimeout(tick, Math.floor(every * (this.options.random ?? Math.random)()));
        this.beat.unref?.();
        if (this.session !== undefined) this.say(socket, { op: 6, d: { token, session_id: this.session.id, seq: this.seq } });
        else this.say(socket, { op: 2, d: { token, intents: INTENTS, properties: { os: process.platform, browser: "ensemble", device: "ensemble" } } });
        return;
      }
      case 11:
        this.acked = true;
        return;
      case 1:
        this.say(socket, { op: 1, d: this.seq });
        return;
      case 7:
        // Discord asks for the line to be taken up again.
        this.drop(socket, life);
        return;
      case 9:
        // The session is no good. Unless Discord says it can be resumed, the next line starts a new one.
        if (payload.d !== true) {
          this.session = undefined;
          this.seq = null;
        }
        this.drop(socket, life);
        return;
      case 0:
        break;
      default:
        return;
    }
    const data = (payload.d ?? {}) as Record<string, unknown>;
    if (payload.t === "READY") {
      const url = typeof data["resume_gateway_url"] === "string" ? data["resume_gateway_url"] : undefined;
      if (typeof data["session_id"] === "string" && url !== undefined) this.session = { id: data["session_id"], url };
      this.tries = 0;
      this.state("connected");
    } else if (payload.t === "RESUMED") {
      this.tries = 0;
      this.state("connected");
    } else if (payload.t === "MESSAGE_CREATE") {
      this.next(() => this.onMessage(token, data));
    } else if (payload.t === "INTERACTION_CREATE") {
      // A press is answered within three seconds or Discord shows it as failed, so it does not wait its turn.
      void this.onPress(token, data).catch(() => undefined);
    }
  }

  /** Do one thing after whatever is in hand. Nothing that goes wrong in one stops the next. */
  private next(work: () => Promise<void>): void {
    this.work = this.work.then(work).catch(() => undefined);
  }

  // ------------------------------------------------------------------ what the owner says

  private async onMessage(token: string, message: Record<string, unknown>): Promise<void> {
    const author = (message["author"] ?? {}) as { id?: unknown; username?: unknown; global_name?: unknown; bot?: unknown };
    const channel = message["channel_id"];
    const saved = this.saved;
    // A direct message from a person, and nothing else: not a server's channel, not a bot, not the bot itself.
    if (typeof author.id !== "string" || typeof channel !== "string" || author.bot === true || author.id === saved.bot?.id) return;
    if (message["guild_id"] !== undefined && message["guild_id"] !== null) return;
    const text = typeof message["content"] === "string" ? message["content"].trim() : "";

    if (saved.owner === undefined) {
      // It answers nobody yet. The one thing it listens for is the code the app is showing.
      const code = this.code;
      if (code === undefined || code.until <= this.now().getTime()) return;
      const plain = (value: string): string => value.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
      if (plain(text) !== plain(code.text)) {
        // A code that is guessed at is no code. The owner makes a new one.
        if (++code.wrong >= CODE_TRIES) this.code = undefined;
        return;
      }
      this.code = undefined;
      const name = typeof author.global_name === "string" && author.global_name !== "" ? author.global_name : typeof author.username === "string" ? author.username : "you";
      const owner = { id: author.id, name: clip(oneLine(name), 60), channel };
      await this.keep((kept) => ({ ...kept, owner }));
      await this.sendTo(token, channel, `That is the code. From now on I answer you, and nobody else.\n\n${HELP}`);
      return;
    }
    if (author.id !== saved.owner.id) return;
    if (channel !== saved.owner.channel) await this.keep((kept) => (kept.owner === undefined ? kept : { ...kept, owner: { ...kept.owner, channel } }));
    if (text === "") return void (await this.send("I can only read words. Say it in a message."));

    const word = text.toLowerCase();
    const reason = this.reason;
    if (reason !== undefined) {
      this.reason = undefined;
      if (reason.until > this.now().getTime()) {
        if (word === "cancel") return void (await this.send("Left as it was. The plan still waits for you."));
        return void (await this.send(this.tried(() => this.options.runs.approve(reason.run, { approved: false, note: text }, "discord"), "The plan is sent back with what you said, and the run has ended.")));
      }
    }
    if (word === "help") return void (await this.send(HELP));
    if (word === "runs") return this.listRuns();
    if (word === "new") return this.newChat();
    if (word === "stop") return this.stopAide();
    await this.talk(text);
  }

  /** Do something that can be refused, and give back what to say about it. */
  private tried(act: () => void, done: string): string {
    try {
      act();
      return done;
    } catch (error) {
      return error instanceof RunError ? error.message : "That did not go through.";
    }
  }

  private async listRuns(): Promise<void> {
    const runs = (await this.options.runs.list()).slice(0, 8);
    if (runs.length === 0) return void (await this.send("There are no runs yet."));
    await this.send(runs.map((run) => `- ${clip(oneLine(discordText(run.title)), 80)}: ${run.live && run.status === "running" ? "working" : (STANDING[run.status] ?? run.status)}`).join("\n"));
    // A plan that waits is brought back with its keys, for when the message that carried them is far up the screen.
    for (const run of runs) if (run.live && run.status === "awaiting_approval") await this.plan(run.id, run.title);
  }

  private async newChat(): Promise<void> {
    const chats = this.options.chats;
    if (chats === undefined) return void (await this.send("This app has no aide to talk to."));
    const chat = await chats.create();
    // What was waiting to be said belonged to the conversation that is being left.
    this.held.clear();
    await this.keep((saved) => ({ ...saved, chat: chat.id }));
    await this.send("A new conversation. What you say next begins it.");
  }

  private async stopAide(): Promise<void> {
    const chat = this.saved.chat;
    if (this.options.chats === undefined || chat === undefined) return void (await this.send("The aide is not answering anything."));
    // Stopping the aide stops what was waiting to be said to it too.
    this.held.delete(chat);
    await this.options.chats.stop(chat).then(
      () => this.send("Stopped."),
      (error: unknown) => this.send(error instanceof RunError ? error.message : "That did not go through."),
    );
  }

  /** Say something to the aide, and bring back what comes of it as it comes. */
  private async talk(text: string): Promise<void> {
    const chats = this.options.chats;
    if (chats === undefined) return void (await this.send("This app has no aide to talk to. What needs you still comes here."));
    let chat = this.saved.chat;
    if (chat === undefined || (await chats.summary(chat).then(() => false, () => true))) {
      chat = (await chats.create()).id;
      const id = chat;
      await this.keep((saved) => ({ ...saved, chat: id }));
    }
    const id = chat;
    if (this.turns.has(id)) {
      // The answer is with the owner already, and the aide is only finishing what it does after one, such as
      // writing down how it did the work. What is said in that time is not turned away: it is said when the turn is over.
      if (this.answered.has(id)) return void this.held.set(id, [...(this.held.get(id) ?? []), text]);
      return void (await this.send("The aide is still answering. Wait for it, or say `stop`."));
    }
    const used: string[] = [];
    // The bot shows as typing for as long as the aide is at work.
    const typing = setInterval(() => void this.typing(), 8000);
    typing.unref?.();
    void this.typing();
    const stop = await chats.subscribe(id, (signal) => this.next(() => this.onSignal(id, signal, used)));
    this.turns.set(id, () => {
      clearInterval(typing);
      stop();
    });
    try {
      await chats.say(id, text, "discord");
    } catch (error) {
      this.endTurn(id);
      await this.send(error instanceof RunError ? error.message : "That did not reach the aide.");
    }
  }

  private endTurn(chat: string): void {
    this.turns.get(chat)?.();
    this.turns.delete(chat);
    this.answered.delete(chat);
    // What the owner said while the aide was finishing is said now, one thing at a time and after what is in hand.
    const waiting = this.held.get(chat);
    const text = waiting?.shift();
    if (waiting !== undefined && waiting.length === 0) this.held.delete(chat);
    if (text !== undefined) this.next(() => this.talk(text));
  }

  private async typing(): Promise<void> {
    const { token, owner } = this.saved;
    if (token === undefined || owner === undefined) return;
    await this.rest(token, "POST", `/channels/${owner.channel}/typing`).catch(() => undefined);
  }

  private async onSignal(chat: string, signal: ChatSignal, used: string[]): Promise<void> {
    if (signal.type === "idle") return this.endTurn(chat);
    if (signal.type !== "event") return;
    const event = signal.event;
    switch (event.type) {
      case "chat.tool":
        if (!used.includes(event.tool)) used.push(event.tool);
        return;
      case "tool.asked":
        return this.send(
          `**The aide asks to use a tool**\n${clip(oneLine(discordText(event.tool)), 80)} on ${clip(oneLine(discordText(event.server)), 60)}. It waits for your answer. This is what it would send:\n${inBlock(event.arguments, 900)}`,
          [
            { label: "Allow this once", id: `ask:${chat}:${event.ask}:yes`, kind: "go" },
            { label: "Do not allow", id: `ask:${chat}:${event.ask}:no` },
          ],
        );
      case "proposal.made":
        return this.send(
          [
            "**The aide put up a run**",
            `**${clip(oneLine(discordText(event.title)), 120)}**`,
            `It would work on ${discordText(whereOf(event))}.`,
            "",
            clip(discordText(event.request), 1200),
            "",
            "Nothing starts until you press. If it makes a plan, that waits for you before any code is written. A small job may need none, and comes back finished.",
          ].join("\n"),
          [{ label: "Start this run", id: `start:${chat}:${event.id}`, kind: "go" }],
        );
      case "tidy.proposed":
        return this.send(`-# The aide put ${event.remove.length === 1 ? "a skill" : `${event.remove.length} skills`} up to be taken off its shelf: ${clip(event.remove.map((one) => oneLine(discordText(one.name))).join(", "), 200)}. You decide, in the app.`);
      case "skill.written":
        return this.send(`-# The aide wrote down how it did that, as the skill ${clip(oneLine(discordText(event.name)), 80)}.`);
      case "chat.answered":
        this.answered.add(chat);
        return this.send(`${used.length > 0 ? `-# The aide used: ${clip(used.join(", "), 200)}\n` : ""}${discordText(event.text)}`);
      case "chat.failed":
        this.answered.add(chat);
        return this.send(`The aide could not answer: ${clip(oneLine(event.reason), 300)}`);
      default:
        return;
    }
  }

  // ------------------------------------------------------------------ what needs the owner

  /** Hear what happens in every run, and bring the owner what needs them. */
  heard(heard: Heard): void {
    const saved = this.saved;
    if (!saved.on || saved.owner === undefined) return;
    const message = messageFor(heard, true);
    if (message === undefined) return;
    const event = heard.event;
    this.next(async () => {
      if (event.type === "approval.requested") return this.plan(heard.id, heard.title);
      if (event.type === "tool.asked") {
        return this.send(`**${message.title}**\n${discordText(message.text)} This is what it would send:\n${inBlock(event.arguments, 900)}`, [
          { label: "Allow this once", id: `tool:${heard.id}:${event.ask}:yes`, kind: "go" },
          { label: "Do not allow", id: `tool:${heard.id}:${event.ask}:no` },
          ...this.toRun(heard.id),
        ]);
      }
      await this.send(`**${message.title}**\n${discordText(message.text)}`, this.toRun(heard.id));
    });
  }

  /** Bring the owner something a standing order has to say. */
  tell(message: Outgoing): void {
    const saved = this.saved;
    if (!saved.on || saved.owner === undefined || message.kind === "test") return;
    this.next(() => this.send(`**${message.title}**\n${message.order === undefined ? "" : `"${clip(oneLine(discordText(message.order)), 80)}": `}${discordText(message.text)}`));
  }

  /** A key that opens the run in the app, where the app's address is known and can be reached from elsewhere. */
  private toRun(id: string): Button[] {
    const link = this.saved.link;
    return link === undefined || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(link) ? [] : [{ label: "Open the run", url: `${link}/#run-${id}` }];
  }

  /**
   * Put a plan that waits in front of the owner: its tasks, and before the keys, what the team said it cannot
   * do. They are the team's own words, so that a plan is never approved here without them having been shown.
   */
  private async plan(id: string, title: string): Promise<void> {
    await this.send(planSays(title, await this.options.runs.events(id).catch(() => [])), [
      { label: "Approve the plan", id: `plan:${id}:yes`, kind: "go" },
      { label: "Send it back", id: `plan:${id}:no` },
      ...this.toRun(id),
    ]);
  }

  // ------------------------------------------------------------------ a key was pressed

  private async onPress(token: string, press: Record<string, unknown>): Promise<void> {
    const id = press["id"];
    const pressToken = press["token"];
    if (typeof id !== "string" || typeof pressToken !== "string") return;
    const answer = (body: unknown): Promise<unknown> => this.rest(token, "POST", `/interactions/${id}/${pressToken}/callback`, body);
    const by = ((press["user"] ?? (press["member"] as { user?: unknown } | undefined)?.user) ?? {}) as { id?: unknown };
    const owner = this.saved.owner;
    // Only the owner's press is a press. Anyone else is told so, in a message only they see.
    if (owner === undefined || by.id !== owner.id || (press["guild_id"] !== undefined && press["guild_id"] !== null)) {
      return void (await answer({ type: 4, data: { content: "This bot answers its owner only.", flags: 64 } }).catch(() => undefined));
    }
    if (press["type"] !== 3) return;
    const pressed = String((press["data"] as { custom_id?: unknown } | undefined)?.custom_id ?? "");
    const [kind = "", first = "", second = "", third = ""] = pressed.split(":");
    const under = (press["message"] ?? {}) as { id?: unknown; content?: unknown };
    const channel = press["channel_id"];
    // Discord is told at once that the press arrived. What came of it is written under the message afterwards.
    await answer({ type: 6 });
    let outcome: string;
    let keep = false;
    if (kind === "plan" && second === "yes") {
      outcome = this.tried(() => this.options.runs.approve(first, { approved: true }, "discord"), "You approved the plan. The team is writing the code.");
    } else if (kind === "plan" && second === "no") {
      // Sending a plan back takes a reason. It is asked for, and the plan waits as it was until it comes.
      const waits = await this.options.runs.summary(first).then((run) => run.live && run.status === "awaiting_approval", () => false);
      if (waits) {
        this.reason = { run: first, until: this.now().getTime() + CODE_MINUTES * 60_000 };
        keep = true;
        outcome = "";
        this.next(() => this.send("Say why in your next message, and the plan is sent back with it. That ends the run. Say `cancel` to leave the plan waiting."));
      } else outcome = "This run is not waiting for an answer to its plan.";
    } else if (kind === "tool") {
      outcome = this.tried(() => this.options.runs.answer(first, second, third === "yes", "discord"), third === "yes" ? "You allowed it this once." : "You said no, and it was not used.");
    } else if (kind === "ask" && this.options.chats !== undefined) {
      outcome = await this.options.chats.answerAsk(first, second, third === "yes", "discord").then(
        () => (third === "yes" ? "You allowed it this once." : "You said no, and it was not used."),
        (error: unknown) => (error instanceof RunError ? error.message : "That did not go through."),
      );
    } else if (kind === "start" && this.options.chats !== undefined) {
      outcome = await this.options.chats.start(first, second, "discord").then(
        (run) => `You started it. It comes back finished, or waits for you with its plan first.${this.toRun(run.id).length > 0 ? ` ${this.saved.link}/#run-${run.id}` : ""}`,
        (error: unknown) => (error instanceof RunError ? error.message : "That did not go through."),
      );
    } else outcome = "That key does nothing any more.";
    if (keep || typeof under.id !== "string" || typeof channel !== "string") return;
    // The keys go, so that what was answered cannot be answered twice, and the answer stays where it was asked.
    const was = typeof under.content === "string" ? under.content : "";
    await this.rest(token, "PATCH", `/channels/${channel}/messages/${under.id}`, { content: `${clip(was, MOST - outcome.length - 10)}\n\n-# ${outcome}`, components: [], allowed_mentions: { parse: [] } }).catch(() => undefined);
  }
}

/** The keys under a message, as Discord takes them: one row, a key that acts or a key that opens an address. */
function keys(buttons: Button[]): unknown[] {
  return [
    {
      type: 1,
      components: buttons.slice(0, 5).map((button) =>
        button.url !== undefined ? { type: 2, style: 5, label: clip(button.label, 80), url: button.url } : { type: 2, style: button.kind === "go" ? 3 : 2, label: clip(button.label, 80), custom_id: clip(button.id ?? "", 100) },
      ),
    },
  ];
}
