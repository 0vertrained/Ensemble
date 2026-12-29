/**
 * Telling the owner that something needs them, when they are not looking at the app.
 *
 * A run waits for a person in two places: when its plan is ready, and when an agent asks to use a tool that
 * changes something outside the project. With work that starts by itself, nobody is watching when that happens.
 * This sends a short message to the owner's phone when it does, and, if they want it, when a run ends or a
 * standing order could not start.
 *
 * Messages go to one of two places, whichever the owner chooses. A channel of theirs on Discord, through the
 * channel's webhook: an address that anyone who holds it can post to. Or ntfy, a small service that carries a
 * message to whoever follows a topic, where the topic's name is all that keeps the messages to the owner, so the
 * app makes one that cannot be guessed. Either way someone else's service carries the message, so it says only
 * which run it is about and why. Nothing of the code, the plan or what an agent wrote is ever sent. A second
 * address of the owner's own can be given, and is sent the same few words.
 *
 * A run's title can come from an issue, so in a Discord message it is written so that Discord reads it as
 * letters and nothing else: it cannot mention anyone, format itself, or pass a link off under other words.
 *
 * Everything here is off until the owner turns it on, and turning it on sends one message first: where that
 * cannot be delivered, nothing is switched on.
 */
import { randomBytes } from "node:crypto";
import { PROJECT_TESTS, stillInShort, unrunSaid } from "@ensemble/core";
import { RunError, type Heard } from "./runs.js";
import type { SettingsStore } from "./settings.js";

/** The public ntfy server, used unless the owner runs one of their own. */
export const NTFY_STANDARD = "https://ntfy.sh";

/** What the owner can be told about, in the order a page lists them. */
export const NOTIFY_KINDS = ["plan", "tool", "ended", "orders"] as const;
export type NotifyKind = (typeof NOTIFY_KINDS)[number];

export interface SavedNotify {
  on: boolean;
  /** Which of the two the messages go to. */
  to: "ntfy" | "discord";
  /** The webhook of a Discord channel. Whoever has this address can post to the channel, so it is never sent to a page. */
  discord?: string;
  /** Where ntfy messages go. The token, when the server asks for one, is kept here and never sent to a page. */
  ntfy?: { server: string; topic: string; token?: string };
  /** A second address that is sent the same message as JSON. It can hold a secret, so it is never sent to a page. */
  webhook?: string;
  about: Record<NotifyKind, boolean>;
  /** Whether a message names the run it is about. */
  names: boolean;
  /** The app's own address, as the page that saved this knew it. A message links back to it. */
  link?: string;
}

/** What a page may know. The topic is in it, because the owner has to enter it on their phone; a token never is. */
export interface NotifyView {
  on: boolean;
  to: "ntfy" | "discord";
  /** Whether a Discord webhook is saved. The address itself is not shown again. */
  discord: boolean;
  ntfy: { server: string; topic: string; hasToken: boolean } | null;
  /** Only the host of the second address: the rest of it can be a secret. */
  webhook: string | null;
  about: Record<NotifyKind, boolean>;
  names: boolean;
  link: string;
  /** How the last message fared, since the app started. */
  last: { at: string; ok: boolean; error?: string } | null;
  standard: string;
}

/** A message on its way out. `path` is the part of the app it links to. */
export interface Outgoing {
  kind: NotifyKind | "test";
  title: string;
  text: string;
  /** The standing order the message is about. Put before the text, unless the owner asked for no names. */
  order?: string;
  path?: string;
  /** Something is waiting on the owner, as against something they may like to know. */
  urgent?: boolean;
}

export interface NotifierOptions {
  store: SettingsStore;
  fetch?: typeof fetch;
  now?: () => Date;
  /** How long after a message did not go it is tried once more. */
  retryMs?: number;
}

const TOPIC = /^[-_A-Za-z0-9]{1,64}$/;
/** Shorter than this, and with no token, a topic's name is one somebody could come across. */
const TOPIC_LEAST = 16;
const ALL_ON: Record<NotifyKind, boolean> = { plan: true, tool: true, ended: true, orders: true };
const SEND_MS = 15_000;

const text = (value: unknown): string => (typeof value === "string" ? value : "");
/** One line of plain words, kept to a length: what comes from a run's title or a tool's name goes into a message as it is. */
const clip = (value: string, most: number): string => {
  const line = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return line.length > most ? `${line.slice(0, most - 1)}…` : line;
};

/** An address as the owner typed it, without what follows the last slash. Undefined when it is not one. */
function address(given: string): string | undefined {
  try {
    const url = new URL(given.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    if (url.username !== "" || url.password !== "") return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

/** The address of a ntfy server: its root, since that is where a message is posted. */
function serverAddress(given: string): string | undefined {
  const whole = address(given);
  if (whole === undefined) return undefined;
  const url = new URL(whole);
  if (url.search !== "" || url.hash !== "") return undefined;
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** The hosts a Discord app copies a webhook's address with. All of them are the one service. */
const DISCORD_HOSTS = ["discord.com", "discordapp.com", "canary.discord.com", "ptb.discord.com", "canary.discordapp.com", "ptb.discordapp.com"];

/**
 * A Discord webhook's address as it was pasted, written the one standard way. Undefined when it is not one.
 * The number of a thread in the channel is kept when the address names one.
 */
export function discordAddress(given: string): string | undefined {
  try {
    const url = new URL(given.trim());
    if (url.protocol !== "https:" || !DISCORD_HOSTS.includes(url.hostname) || url.port !== "" || url.username !== "" || url.password !== "") return undefined;
    const found = /^\/api(?:\/v\d{1,2})?\/webhooks\/(\d{5,25})\/([A-Za-z0-9_-]{20,200})\/?$/.exec(url.pathname);
    if (found === null) return undefined;
    const thread = url.searchParams.get("thread_id") ?? "";
    return `https://discord.com/api/webhooks/${found[1]}/${found[2]}${/^\d{5,25}$/.test(thread) ? `?thread_id=${thread}` : ""}`;
  } catch {
    return undefined;
  }
}

/**
 * One line of text made into its own letters for Discord. A backslash before a character Discord would read as
 * formatting, as a mention or as the start of a link makes it that character and nothing more. Only those
 * characters are touched, so an ordinary title reads the same in a notification that shows the text as it was
 * sent.
 */
function asLetters(words: string): string {
  return (
    words
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[\\*_~`|[\]<@]/g, "\\$&")
      // An address written out is broken up, so that Discord does not make a link of it.
      .replace(/:\/\//g, ":\\//")
      // At the start of a line a few more mean something: a quotation, a heading, a list.
      .replace(/^[>#-]/, "\\$&")
      .replace(/^(\d+)\./, "$1\\.")
  );
}

/** What Discord's webhook is sent. */
export interface DiscordMessage {
  username: string;
  content: string;
  allowed_mentions: { parse: never[] };
  flags: number;
}

/** The most characters Discord takes in a message. */
const DISCORD_MOST = 2000;

/**
 * A message as Discord's webhook takes it: its title, what it says, and the link back to the app, a line each.
 * Nothing in it can mention anyone, whatever a title holds. Discord is asked not to fetch the link to draw a
 * preview of it: the link is the app's own address, which is private.
 */
export function discordMessage(message: Outgoing, link?: string): DiscordMessage {
  const words = `${asLetters(message.title)}\n${asLetters(message.text)}`;
  // The words are cut to leave room for the link, which is never cut.
  const room = DISCORD_MOST - (link === undefined ? 0 : link.length + 1);
  const cut = words.length > room ? `${words.slice(0, Math.max(0, room - 1)).replace(/\\+$/, "")}…` : words;
  return { username: "Ensemble", content: link === undefined ? cut : `${cut}\n${link}`, allowed_mentions: { parse: [] }, flags: 4 };
}

/** The app's own address, from where a page was served: scheme, host and port, and nothing after. */
function origin(given: unknown): string | undefined {
  const whole = address(text(given));
  if (whole === undefined) return undefined;
  const url = new URL(whole);
  return url.pathname === "/" && url.search === "" && url.hash === "" ? url.origin : undefined;
}

/** A name for a topic that nobody could guess. */
export function newTopic(): string {
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  // Bytes past the last whole run of the alphabet are thrown away, so every letter is as likely as any other.
  let name = "";
  while (name.length < 24) {
    for (const byte of randomBytes(32)) {
      if (byte < 248 && name.length < 24) name += letters[byte % letters.length];
    }
  }
  return `ensemble-${name}`;
}

/** What was kept, whatever a file edited by hand holds. */
export function savedNotify(kept: unknown): SavedNotify {
  const raw = typeof kept === "object" && kept !== null ? (kept as Record<string, unknown>) : {};
  const ntfy = typeof raw["ntfy"] === "object" && raw["ntfy"] !== null ? (raw["ntfy"] as Record<string, unknown>) : undefined;
  const server = ntfy === undefined ? undefined : serverAddress(text(ntfy["server"]));
  const topic = ntfy === undefined ? "" : text(ntfy["topic"]);
  const about = typeof raw["about"] === "object" && raw["about"] !== null ? (raw["about"] as Record<string, unknown>) : {};
  const webhook = address(text(raw["webhook"]));
  const link = origin(raw["link"]);
  const whole = server !== undefined && TOPIC.test(topic);
  const discord = discordAddress(text(raw["discord"]));
  const chose = raw["to"] === "discord" ? "discord" : "ntfy";
  return {
    // Without somewhere to send, it is off whatever the file says. That holds for the place the owner chose:
    // messages never start going to the other one because a line of the file went missing.
    on: raw["on"] === true && (chose === "discord" ? discord !== undefined : whole),
    to: chose === "discord" && discord !== undefined ? "discord" : "ntfy",
    ...(discord === undefined ? {} : { discord }),
    ...(whole ? { ntfy: { server, topic, ...(text(ntfy?.["token"]) === "" ? {} : { token: text(ntfy?.["token"]) }) } } : {}),
    ...(webhook === undefined ? {} : { webhook }),
    about: Object.fromEntries(NOTIFY_KINDS.map((kind) => [kind, about[kind] !== false])) as Record<NotifyKind, boolean>,
    names: raw["names"] !== false,
    ...(link === undefined ? {} : { link }),
  };
}

const ROLE_WORDS: Record<string, string> = { product_owner: "product owner", tech_lead: "tech lead", qa: "QA" };

/**
 * What an event of a run is worth telling the owner, or undefined when it is not. Only the kind of thing that
 * happened is put into words here. The reason a run gives for ending can hold what a command printed, so it is
 * not passed on: the cause is worded from its kind.
 */
export function messageFor(heard: Heard, names: boolean): Outgoing | undefined {
  const run = names && heard.title.trim() !== "" ? `"${clip(heard.title, 80)}"` : "A run";
  const path = `#run-${heard.id}`;
  const event = heard.event;
  switch (event.type) {
    case "approval.requested":
      // That the team said it cannot do part of the request is told. What the part is stays in the app: it is the team's own words.
      return {
        kind: "plan",
        title: "A plan is waiting for you",
        text: `${run}: the team has a plan${(event.outdated ?? 0) > 0 ? " that changes tests you already have" : ""}${(event.cannotDo ?? 0) > 0 ? ", and says it cannot do part of what was asked" : ""}. No code is written until you approve it.`,
        path,
        urgent: true,
      };
    case "tool.asked": {
      const who = ROLE_WORDS[event.role] ?? event.role.replaceAll("_", " ");
      return {
        kind: "tool",
        title: "An agent is asking to use a tool",
        text: `${run}: the ${who} asks to use ${clip(event.tool, 60)} on ${clip(event.server, 40)}. Its work waits for your answer.`,
        path,
        urgent: true,
      };
    }
    case "run.finished": {
      if (event.status === "succeeded") {
        const short = (event.cannotDo ?? 0) > 0;
        const changed = event.testsChanged ?? 0;
        const tests = changed === 0 ? "" : ` It changed ${changed === 1 ? "one test file" : `${changed} test files`} you already had.`;
        const left = event.remarks ?? 0;
        const remarks = left === 0 ? "" : ` The reviewer left ${left === 1 ? "one remark" : `${left} remarks`} for you to judge.`;
        // Names of files are the project's business, and stay on the page.
        const start = event.start === undefined ? "" : ` ${event.start.altered.length === 0 ? "Not all of your tests count with it" : `It has your tests started another way than before${event.start.before === "failed" ? ", and started as before some of them fail" : ""}`}${event.start.still === undefined ? ": check" : `. ${stillInShort(event.start.still, "you had")} Check`} that none you count on is left out.`;
        const unrun = event.unrun === undefined ? "" : ` ${unrunSaid(event.unrun, false)}`;
        return { kind: "ended", title: "A run finished", text: `${run}: the work is done and ready for you to read${short ? ". Part of what was asked was not done, as the team said before you approved the plan" : ""}.${tests}${start}${unrun}${remarks}`, path };
      }
      const cause = event.cause;
      // What the owner did themselves is not news to them.
      if (cause?.kind === "plan" || (cause?.kind === "stopped" && (event.reason ?? "stopped by you") === "stopped by you")) return undefined;
      const why =
        cause === undefined
          ? "it could not go on"
          : cause.kind === "budget"
            ? `it reached its limit on ${cause.limit === "calls" ? "model calls" : cause.limit === "cost" ? "spending" : "tokens"}`
            : cause.kind === "attempts"
              ? "an agent ran out of attempts"
              : cause.kind === "review"
                ? cause.failing === true
                  ? "the tests still failed for a change's own test files when its rounds ran out"
                  : `${cause.taskId === PROJECT_TESTS ? "the change to tests you already had" : "a task"} was still not approved when its rounds ran out`
                : cause.kind === "tests"
                  ? "the tests still failed when the rounds for fixing them ran out"
                  : cause.kind === "security"
                    ? "the security review blocked the change"
                    : cause.kind === "provider"
                      ? "the model service did not answer"
                      : cause.kind === "stopped"
                        ? // A stop that was not the owner's is the app's own, in the app's own words.
                          clip((event.reason ?? "").replace(/^stopped:\s*/, "") || "the app stopped it", 120)
                        : "the harness itself could not go on";
      return { kind: "ended", title: "A run stopped", text: `${run} stopped before it finished: ${why}.`, path };
    }
    default:
      return undefined;
  }
}

export class Notifier {
  private readonly fetchImpl: typeof fetch;
  private last: { at: string; ok: boolean; error?: string } | undefined;
  /** Messages go out one at a time, in the order things happened. */
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly options: NotifierOptions) {
    this.fetchImpl = options.fetch ?? fetch;
  }

  private now(): string {
    return (this.options.now ?? (() => new Date()))().toISOString();
  }

  view(): NotifyView {
    const saved = this.options.store.notify;
    return {
      on: saved.on,
      to: saved.to,
      discord: saved.discord !== undefined,
      ntfy: saved.ntfy === undefined ? null : { server: saved.ntfy.server, topic: saved.ntfy.topic, hasToken: saved.ntfy.token !== undefined },
      webhook: saved.webhook === undefined ? null : new URL(saved.webhook).host,
      about: saved.about,
      names: saved.names,
      link: saved.link ?? "",
      last: this.last ?? null,
      standard: NTFY_STANDARD,
    };
  }

  /**
   * Turn the messages on or off, and say where they go and what they are about. Anything left out stays as it
   * was. Turned on, or pointed somewhere new, one message is sent first: where that does not arrive at the
   * server, nothing changes. `from.origin` is the address the owner's page was served from, which a message
   * links back to. The answer says whether a message was sent to try the place, so that a page can say so
   * without guessing.
   */
  async set(given: unknown, from: { origin?: string } = {}): Promise<{ tried: boolean }> {
    const body = typeof given === "object" && given !== null ? (given as Record<string, unknown>) : {};
    const was = this.options.store.notify;
    if (typeof body["on"] !== "boolean") throw new RunError(400, "Say whether the messages are on or off.");

    const about = { ...was.about };
    if (body["about"] !== undefined) {
      if (typeof body["about"] !== "object" || body["about"] === null) throw new RunError(400, "Say what to send a message about.");
      for (const kind of NOTIFY_KINDS) {
        const wanted = (body["about"] as Record<string, unknown>)[kind];
        if (wanted !== undefined && typeof wanted !== "boolean") throw new RunError(400, "Say what to send a message about.");
        if (typeof wanted === "boolean") about[kind] = wanted;
      }
    }
    if (body["names"] !== undefined && typeof body["names"] !== "boolean") throw new RunError(400, "Say whether a message names the run.");
    const names = typeof body["names"] === "boolean" ? body["names"] : was.names;
    const link = origin(from.origin) ?? was.link;

    if (body["to"] !== undefined && body["to"] !== "ntfy" && body["to"] !== "discord") throw new RunError(400, "Say where the messages go: Discord, or the ntfy app.");
    const typedDiscord = text(body["discord"]).trim();
    const pasted = typedDiscord === "" ? undefined : discordAddress(typedDiscord);
    if (typedDiscord !== "" && pasted === undefined) {
      throw new RunError(400, "That is not the address of a Discord webhook. It starts with https://discord.com/api/webhooks/ and is what Discord copies when you copy a webhook's URL.");
    }
    // Pasting a webhook's address says where the messages go, unless the same request says otherwise.
    const to: "ntfy" | "discord" = body["to"] === "ntfy" || body["to"] === "discord" ? body["to"] : pasted !== undefined ? "discord" : was.to;
    const forget = body["removeDiscord"] === true;

    if (!body["on"]) {
      // Where the messages went is kept, so that turning them on again is one press.
      const { discord: _held, ...rest } = was;
      await this.options.store.update((saved) => {
        saved.notify = { ...(forget ? { ...rest, to: "ntfy" as const } : was), on: false, about, names, ...(link === undefined ? {} : { link }) };
      });
      return { tried: false };
    }

    const typedHook = text(body["webhook"]).trim();
    const hook = typedHook === "" ? undefined : address(typedHook);
    if (typedHook !== "" && hook === undefined) throw new RunError(400, "Give the second address in full, such as https://example.com/hooks/ensemble.");
    const webhook = body["removeWebhook"] === true ? undefined : (hook ?? was.webhook);

    if (to === "discord" && forget) throw new RunError(400, "The messages go to that Discord channel. Send them somewhere else first, or turn them off.");
    const discord = forget ? undefined : (pasted ?? was.discord);
    if (to === "discord" && discord === undefined) throw new RunError(400, "Paste the address of a webhook from Discord, so the messages have a channel to go to.");

    // What is kept for ntfy is left as it is unless ntfy is where the messages go: no topic is made up for
    // someone who chose Discord.
    let ntfy = was.ntfy;
    if (to === "ntfy") {
      const typedServer = text(body["server"]).trim();
      const server = typedServer === "" ? (was.ntfy?.server ?? NTFY_STANDARD) : serverAddress(typedServer);
      if (server === undefined) throw new RunError(400, `Give the ntfy server's address in full, such as ${NTFY_STANDARD}.`);
      const sameServer = was.ntfy?.server === server;

      const typedToken = text(body["token"]).trim();
      if (typedToken.length > 500 || /\s/.test(typedToken)) throw new RunError(400, "That does not look like an access token: it has spaces in it, or it is far too long.");
      // A token belongs to the server it was made on. It is not carried to another one.
      const token = body["removeToken"] === true ? undefined : typedToken || (sameServer ? was.ntfy?.token : undefined);

      const typedTopic = text(body["topic"]).trim();
      if (typedTopic !== "" && !TOPIC.test(typedTopic)) throw new RunError(400, "A topic's name is letters, digits, dashes and underscores, 64 at most.");
      const topic = typedTopic || (sameServer ? was.ntfy?.topic : undefined) || newTopic();
      if (token === undefined && topic.length < TOPIC_LEAST) {
        throw new RunError(400, `Without an access token, anyone who comes across the topic's name can read these messages. Use a name of ${TOPIC_LEAST} characters or more, or leave it empty and the app makes one.`);
      }
      ntfy = { server, topic, ...(token === undefined ? {} : { token }) };
    }

    const next: SavedNotify = {
      on: true,
      to,
      ...(discord === undefined ? {} : { discord }),
      ...(ntfy === undefined ? {} : { ntfy }),
      ...(webhook === undefined ? {} : { webhook }),
      about,
      names,
      ...(link === undefined ? {} : { link }),
    };
    const sameNtfy = was.ntfy?.server === ntfy?.server && was.ntfy?.topic === ntfy?.topic && was.ntfy?.token === ntfy?.token;
    const moved = !was.on || was.to !== to || (to === "discord" ? was.discord !== discord : !sameNtfy) || was.webhook !== webhook;
    if (moved) {
      const problem = await this.deliver(next, { kind: "test", title: "Ensemble can reach you", text: "Messages like this one tell you when a run needs you." });
      if (problem !== undefined) throw new RunError(502, `The messages were not switched on. One was tried first, and it did not go: ${problem}`);
    }
    await this.options.store.update((saved) => {
      saved.notify = next;
    });
    return { tried: moved };
  }

  /** Move to a topic with a new name. Whoever followed the old one hears nothing more. */
  async rename(): Promise<void> {
    const was = this.options.store.notify;
    if (was.to === "discord") throw new RunError(409, "The messages go to Discord, which has no topic. To move them, make a new webhook there and paste its address.");
    if (was.ntfy === undefined) throw new RunError(409, "The messages have not been set up yet.");
    const next: SavedNotify = { ...was, ntfy: { ...was.ntfy, topic: newTopic() } };
    if (was.on) {
      const problem = await this.deliver(next, { kind: "test", title: "Ensemble can reach you", text: "This is the new topic. Messages come here from now on." });
      if (problem !== undefined) throw new RunError(502, `The topic was not changed. A message was tried on the new one first, and it did not go: ${problem}`);
    }
    await this.options.store.update((saved) => {
      saved.notify = next;
    });
  }

  /** Send one message now, so the owner can see it arrive. */
  async test(): Promise<void> {
    const saved = this.options.store.notify;
    if (!saved.on) throw new RunError(409, "The messages are off. Turn them on first.");
    const problem = await this.deliver(saved, { kind: "test", title: "Ensemble can reach you", text: "This is a test. Messages like this one tell you when a run needs you." });
    if (problem !== undefined) throw new RunError(502, `The message did not go: ${problem}`);
  }

  /** An event of a run, as it happens. What is worth a message is sent; the rest is let go. */
  heard(heard: Heard): void {
    const saved = this.options.store.notify;
    if (!saved.on) return;
    const message = messageFor(heard, saved.names);
    if (message !== undefined) this.tell(message);
  }

  /** Send a message, if the owner wants to hear about its kind. Returns at once: the sending happens behind. */
  tell(message: Outgoing): void {
    const send = async (): Promise<void> => {
      // Read when the message's turn comes, so that turning the messages off stops what was still waiting.
      const saved = this.options.store.notify;
      if (!saved.on || (message.kind !== "test" && !saved.about[message.kind])) return;
      const { order, ...rest } = message;
      const whole: Outgoing = order === undefined ? rest : { ...rest, text: `${saved.names ? `"${clip(order, 80)}"` : "A standing order"}: ${message.text}` };
      if ((await this.deliver(saved, whole)) === undefined) return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.options.retryMs ?? 20_000);
        timer.unref();
      });
      const later = this.options.store.notify;
      if (later.on) await this.deliver(later, whole);
    };
    // One message that cannot be sent never stands in the way of the next.
    this.queue = this.queue.then(send).catch(() => undefined);
  }

  /** Everything that was on its way has been sent, or given up on. For tests, and for stopping cleanly. */
  settled(): Promise<void> {
    return this.queue;
  }

  /** Send a message everywhere it goes. Returns what went wrong, in words, or undefined when it all went. */
  private async deliver(saved: SavedNotify, message: Outgoing): Promise<string | undefined> {
    const link = saved.link === undefined ? undefined : `${saved.link}/${message.path ?? ""}`;
    const problems: string[] = [];
    if (saved.to === "discord" && saved.discord !== undefined) {
      // Asked to wait, Discord answers once the message is in the channel, and not merely once it has the request.
      const hook = new URL(saved.discord);
      hook.searchParams.set("wait", "true");
      const failed = await this.post(hook.toString(), discordMessage(message, link));
      if (failed !== undefined) problems.push(`discord.com ${trouble("discord", failed)}`);
    } else if (saved.to === "ntfy" && saved.ntfy !== undefined) {
      const { server, topic, token } = saved.ntfy;
      const failed = await this.post(
        `${server}/`,
        { topic, title: message.title, message: message.text, priority: message.urgent === true ? 4 : 3, ...(link === undefined ? {} : { click: link }) },
        token,
      );
      if (failed !== undefined) problems.push(`${new URL(server).host} ${trouble("ntfy", failed)}`);
    }
    if (saved.webhook !== undefined) {
      const failed = await this.post(saved.webhook, { kind: message.kind, title: message.title, text: message.text, ...(link === undefined ? {} : { link }) });
      if (failed !== undefined) problems.push(`${new URL(saved.webhook).host} ${trouble("other", failed)}`);
    }
    const problem = problems.length === 0 ? undefined : problems.join("; ");
    this.last = { at: this.now(), ok: problem === undefined, ...(problem === undefined ? {} : { error: problem }) };
    return problem;
  }

  /** Post JSON to an address. Returns how it failed, holding nothing of the address but its answer, or undefined when it went. */
  private async post(url: string, body: unknown, token?: string): Promise<Failed | undefined> {
    try {
      const response = await this.fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(SEND_MS),
      });
      if (response.ok) {
        await response.arrayBuffer().catch(() => undefined);
        return undefined;
      }
      // A server that turns a message down usually says why, as JSON: ntfy under "error", Discord under "message".
      const answered = await response.text().catch(() => "");
      let said = "";
      try {
        const parsed: unknown = JSON.parse(answered);
        const words = typeof parsed === "object" && parsed !== null ? ((parsed as { error?: unknown }).error ?? (parsed as { message?: unknown }).message) : undefined;
        if (typeof words === "string") said = words;
      } catch {
        // Not JSON: the status says enough.
      }
      return { how: "refused", status: response.status, said };
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      return { how: timedOut ? "slow" : "unreachable", status: 0, said: "" };
    }
  }
}

/** How a message failed to go. */
interface Failed {
  how: "refused" | "slow" | "unreachable";
  status: number;
  said: string;
}

/** A failure in words, for the place the message was going to. */
function trouble(where: "ntfy" | "discord" | "other", failed: Failed): string {
  if (failed.how === "slow") return "did not answer in time";
  if (failed.how === "unreachable") return "could not be reached";
  const answer = `(HTTP ${failed.status}${failed.said === "" ? "" : `: ${clip(failed.said, 120)}`})`;
  if (failed.status === 429) return `has had too many messages for now ${answer}`;
  if (where === "ntfy" && (failed.status === 401 || failed.status === 403)) return `would not take it: it asks for an access token, or the one it was given is not allowed this topic ${answer}`;
  if (where === "discord" && (failed.status === 401 || failed.status === 404)) return `does not know that webhook ${answer}: it may have been removed in Discord, so make a new one there and paste its address`;
  return `turned it down ${answer}`;
}
