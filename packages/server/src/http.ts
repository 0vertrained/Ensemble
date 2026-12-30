/**
 * The local web server for the UI: a small JSON API over the run manager, a
 * live stream per run, and the built web app.
 *
 * It starts runs that execute commands, so it answers this machine only.
 * Requests must be addressed to localhost, and anything that changes state
 * must carry the token the page was served with. A page on another site
 * cannot guess that token, and cannot read it.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { SkillError, WikiError, describeSandbox, type Skills, type Wiki } from "@ensemble/core";
import type { ChatManager } from "./chats.js";
import type { DiscordBot } from "./discord.js";
import type { StandingInstructions } from "./instructions.js";
import type { Offering } from "./github.js";
import type { Notifier } from "./notify.js";
import type { StandingOrders } from "./orders.js";
import type { OutsideAccess } from "./outside.js";
import type { Owner } from "./owner.js";
import { RunError, type RunManager, type StartRequest } from "./runs.js";
import { DEFAULT_EMBED_MODEL, MOST_BACKUPS, type ModelAccess } from "./settings.js";

export interface UiServerOptions {
  manager: RunManager;
  /** Folder holding the built web app. Without it only the API is served. */
  webRoot?: string;
  /** The terminal app as one built file. Handed out at /ensemble.mjs, to run on a computer that has only Node. */
  terminalFile?: string;
  port?: number;
  /**
   * The address to listen on. Defaults to localhost. The only other kind accepted is a Tailscale address, which
   * only devices on the owner's private network can reach: the app has no sign-in, so it must never be reachable
   * from the internet or a shared network.
   */
  listen?: string;
  /** The model key and the daily limit. Without it only the demo can run and nothing can be set. */
  access?: ModelAccess;
  /** The conversations with the aide, the wiki it keeps and the skills it has written down. */
  chats?: ChatManager;
  wiki?: Wiki;
  skills?: Skills;
  /** What the owner lets in from outside: the web, and tool servers. Left out, the app has neither. */
  outside?: OutsideAccess;
  /** The requests that start by themselves. Left out, the app has none. */
  orders?: StandingOrders;
  /** What tells the owner that something needs them. Left out, nothing does. */
  notify?: Notifier;
  /** What offers a finished run back as a draft pull request. Left out, the app writes nothing to GitHub at all. */
  github?: Offering;
  /** The bot on Discord the owner talks to. Left out, the app has none. */
  discord?: DiscordBot;
  /** What the owner tells each role of the team for every run. Left out, the roles are told only what the harness tells them. */
  roles?: StandingInstructions;
  /** The owner's password. Needed wherever it is asked for. */
  owner?: Owner;
  /**
   * Ask for the owner's password. Left out, it is asked for. This computer's own address is no exception: a
   * project being installed has the network, and with it every program that listens here. It can be switched off
   * only where nothing beyond this computer can reach the app.
   */
  requireSignIn?: boolean;
  defaultModel?: string;
  /** The commit this app was built from, when that is known. Shown in Settings, so an update can be seen to have arrived. */
  commit?: string;
  /**
   * Other names this server may be addressed by, such as the name a private
   * network gives this machine. The server still listens on localhost only;
   * something on the machine, like a private-network proxy, has to carry
   * requests to it. Never put a public name here.
   */
  allowHosts?: readonly string[];
}

export interface UiServer {
  url: string;
  token: string;
  close(): Promise<void>;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".ico": "image/x-icon",
};
const BODY_LIMIT = 30_000_000;

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
  res.end(text);
}

const SESSION_COOKIE = "ensemble_session";

function cookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

/** Scripts cannot read it, other sites cannot send it, and it lasts as long as the server keeps the session. */
const sessionCookie = (token: string, seconds: number): Record<string, string> => ({
  "set-cookie": `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}`,
});

const isLoopback = (address: string): boolean => address === "127.0.0.1" || address === "::1" || address === "localhost";

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > BODY_LIMIT) throw new RunError(413, "That is too large to accept.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readJson<T>(req: IncomingMessage): Promise<T> {
  try {
    return JSON.parse(await readBody(req)) as T;
  } catch (error) {
    if (error instanceof RunError) throw error;
    throw new RunError(400, "The request was not valid JSON.");
  }
}

/** Loopback, or the address range Tailscale gives the devices on a private network (100.64.0.0/10). */
export function isPrivateListenAddress(address: string): boolean {
  if (address === "127.0.0.1" || address === "::1" || address === "localhost") return true;
  const parts = address.split(".").map(Number);
  return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) && parts[0] === 100 && (parts[1] as number) >= 64 && (parts[1] as number) <= 127;
}

export async function startUiServer(options: UiServerOptions): Promise<UiServer> {
  const { manager } = options;
  const listen = options.listen ?? "127.0.0.1";
  if (!isPrivateListenAddress(listen)) {
    throw new Error(`${listen} is not localhost or a Tailscale address. This app does not encrypt its own traffic, so it only listens where a private network does that for it.`);
  }
  const owner = options.owner;
  const requireSignIn = options.requireSignIn ?? true;
  if (!requireSignIn && (!isLoopback(listen) || (options.allowHosts ?? []).length > 0)) {
    throw new Error("The password cannot be switched off where the app can be reached from beyond this computer.");
  }
  if (requireSignIn && owner === undefined) {
    throw new Error("The app asks for the owner's password, and this server was started without a place to keep one.");
  }
  const token = randomBytes(24).toString("hex");
  let allowedHosts = new Set<string>();

  const tokenMatches = (given: string | undefined): boolean => {
    const a = Buffer.from(given ?? "");
    const b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  };

  async function serveFile(res: ServerResponse, pathname: string): Promise<void> {
    if (options.webRoot === undefined) return send(res, 404, { error: "The web app has not been built." });
    const root = path.resolve(options.webRoot);
    const wanted = path.resolve(root, `.${pathname}`);
    // Anything that is not a real file inside the web folder gets the app, which does its own routing.
    const inside = wanted === root || wanted.startsWith(root + path.sep);
    let file = inside && path.extname(wanted) !== "" ? wanted : path.join(root, "index.html");
    let bytes = await readFile(file).catch(() => null);
    if (bytes === null) {
      file = path.join(root, "index.html");
      bytes = await readFile(file).catch(() => null);
    }
    if (bytes === null) return send(res, 404, { error: "The web app has not been built." });
    const isPage = path.extname(file) === ".html";
    const body = isPage ? bytes.toString("utf8").replace("__ENSEMBLE_TOKEN__", token) : bytes;
    res.writeHead(200, {
      "content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
      "cache-control": isPage ? "no-store" : "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      ...(isPage ? { "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-ancestors 'none'" } : {}),
    });
    res.end(body);
  }

  /**
   * The terminal app, as one file to fetch and run. It is the app's own code and holds nothing secret, so it is
   * handed out like the page itself, before anyone has signed in. The commit this server runs is written into
   * it, so that a copy can tell when it has fallen behind the app it talks to.
   */
  async function serveTerminal(res: ServerResponse): Promise<void> {
    const code = options.terminalFile === undefined ? null : await readFile(options.terminalFile, "utf8").catch(() => null);
    if (code === null) return send(res, 404, { error: "This server does not hand out the terminal app." });
    res.writeHead(200, {
      "content-type": "text/javascript; charset=utf-8",
      "content-disposition": 'attachment; filename="ensemble.mjs"',
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    res.end(code.replaceAll("__ENSEMBLE_COMMIT__", options.commit ?? "__ENSEMBLE_COMMIT__").replace(/\n\/\/# sourceMappingURL=\S+\s*$/, "\n"));
  }

  async function stream(req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    const past = await manager.events(id);
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    const write = (event: string, data: unknown): void => void res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    // Subscribe before replaying, and drop anything the replay already covers, so no event is lost or doubled.
    let replayed = 0;
    const waiting: (() => void)[] = [];
    let ready = false;
    const unsubscribe = manager.subscribe(id, (message) => {
      const deliver = (): void => {
        if (message.type === "event") {
          if (message.event.seq > replayed) write("run-event", message.event);
        } else if (message.type === "text") write("text", message);
        else {
          write("end", {});
          res.end();
        }
      };
      if (ready) deliver();
      else waiting.push(deliver);
    });
    for (const event of past) {
      write("run-event", event);
      replayed = Math.max(replayed, event.seq);
    }
    write("caught-up", { events: past.length });
    ready = true;
    waiting.forEach((deliver) => deliver());
    const beat = setInterval(() => void res.write(": still here\n\n"), 20_000);
    req.on("close", () => {
      clearInterval(beat);
      unsubscribe();
    });
  }

  /** A conversation as it happens: what was said so far, then every event and every piece of the answer being written. */
  async function chatStream(req: IncomingMessage, res: ServerResponse, chats: ChatManager, id: string): Promise<void> {
    const waiting: (() => void)[] = [];
    let ready = false;
    let replayed = 0;
    let write = (_event: string, _data: unknown): void => {};
    // Subscribe before reading the past, and drop what the past already covers, so nothing is lost or doubled.
    const unsubscribe = await chats.subscribe(id, (signal) => {
      const deliver = (): void => {
        if (signal.type === "event") {
          if (signal.event.seq > replayed) write("chat-event", signal.event);
        } else write(signal.type, signal);
      };
      if (ready) deliver();
      else waiting.push(deliver);
    });
    const past = await chats.events(id);
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    write = (event, data) => void res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    for (const event of past) {
      write("chat-event", event);
      replayed = Math.max(replayed, event.seq);
    }
    write("caught-up", { busy: (await chats.summary(id)).busy });
    ready = true;
    waiting.forEach((deliver) => deliver());
    const beat = setInterval(() => void res.write(": still here\n\n"), 20_000);
    req.on("close", () => {
      clearInterval(beat);
      unsubscribe();
    });
  }

  async function spend(): Promise<unknown> {
    const access = options.access;
    const reading = (await access?.account.read().catch(() => null)) ?? null;
    if (access === undefined || reading === null) return null;
    return { limitUsd: access.dailyUsd, ...(reading.view === undefined ? {} : reading.view), ...(reading.problem === undefined ? {} : { problem: reading.problem }) };
  }

  /** When this server started, which is also when it last took up a new version. */
  const since = new Date().toISOString();

  /** What a page needs to know about this server. The key itself is never part of it. */
  async function state(): Promise<unknown> {
    const sandbox = (await manager.sandbox()).status;
    return {
      samples: manager.samples,
      canRunModels: options.access?.canRun ?? false,
      defaultModel: options.defaultModel ?? "",
      // Who works on a job where whoever starts it does not say. The start form begins with it.
      team: manager.team,
      key: { source: options.access?.keySource ?? "none", hint: options.access?.keyHint ?? "", canChange: options.access !== undefined && options.access.keySource !== "environment" },
      sandbox: { isolated: sandbox.kind !== "none", refuses: sandbox.kind === "none" && sandbox.refuses, detail: describeSandbox(sandbox) },
      usage: await manager.usage(),
      // What the model account itself reports, in dollars. Null where there is no account to ask.
      spend: await spend(),
      version: { commit: options.commit ?? null, since },
      // The model a boost moves an agent to, or null while none has been chosen.
      boostModel: options.access?.boostModel ?? null,
      // Every model service and which model does what. A key is never part of it: only where it comes from and how it ends.
      models: { services: options.access?.services ?? [], chosen: options.access?.models ?? {}, mostBackups: MOST_BACKUPS },
      // What is let in from outside: whether the web is on and for whom, and each tool server with its tools and
      // what each is allowed. Never a server's key, and of what its program is given only the names. Null where the
      // app has none of this.
      outside: options.outside === undefined ? null : await options.outside.view(),
      // Whether the owner is sent a message when something needs them, and where it goes. The topic's name is in
      // it, since they have to enter it on their phone. An access token and the second address never are.
      notify: options.notify === undefined ? null : options.notify.view(),
      // Whether a finished run may be offered as a pull request, and on which repositories. Whether there is a
      // token, and never the token.
      github: options.github === undefined ? null : options.github.view(),
      // The bot on Discord: whether it is on, what Discord calls it and whom it answers. Never its token.
      discord: options.discord === undefined ? null : options.discord.view(),
      // Each role of the team: what the harness tells it, and what the owner adds for every run. Null where the
      // app keeps none. Read from the files each time, so one changed by hand is shown as it is.
      roles: options.roles === undefined ? null : { list: await options.roles.view(), folder: options.roles.where },
      // How the wiki's pages are found, the embedding model search by meaning is set to, and whether embeddings come
      // from a server of their own rather than the one the team's key is for. Null without a wiki.
      search:
        options.wiki === undefined
          ? null
          : { ...options.wiki.searchStatus(), chosen: options.access?.embedModel ?? "", standard: DEFAULT_EMBED_MODEL, elsewhere: options.access?.embedsElsewhere ?? false },
    };
  }

  /**
   * Learn again whether search by meaning can be had, after something it depends on changed. This asks the model
   * service for one embedding and waits for the answer, so that what is sent back to the page already says it.
   */
  const lookAgain = async (): Promise<void> => {
    await options.wiki?.prepareSearch().catch(() => undefined);
  };

  async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const parts = url.pathname.split("/").filter(Boolean).slice(1);
    const method = req.method ?? "GET";
    if (method !== "GET") {
      const origin = req.headers.origin;
      if (origin !== undefined && !allowedHosts.has(origin.replace(/^https?:\/\//, "").toLowerCase())) throw new RunError(403, "This request came from another site.");
      if (!tokenMatches(req.headers["x-ensemble-token"] as string | undefined)) throw new RunError(403, "This page is out of date. Reload it and try again.");
    }

    // Who is asking. Everything below the sign-in routes needs the owner, wherever a password is asked for.
    const session = cookie(req, SESSION_COOKIE);
    const signedIn = !requireSignIn || (owner?.check(session) ?? false);
    const whoami = (): unknown => ({ required: requireSignIn, configured: owner?.configured ?? false, signedIn });
    if (parts[0] === "session") {
      if (method === "GET" && parts[1] === undefined) return send(res, 200, whoami());
      if (!requireSignIn || owner === undefined) throw new RunError(404, "This app does not ask for a password here.");
      if (method === "POST" && (parts[1] === undefined || parts[1] === "setup")) {
        const password = String((await readJson<{ password?: unknown }>(req)).password ?? "");
        const token = parts[1] === "setup" ? await owner.choose(password) : await owner.signIn(password);
        return send(res, 200, { required: true, configured: true, signedIn: true }, sessionCookie(token, 30 * 86_400));
      }
      if (method === "POST" && parts[1] === "end") {
        await owner.signOut(session);
        return send(res, 200, { required: true, configured: owner.configured, signedIn: false }, sessionCookie("", 0));
      }
      if (method === "POST" && parts[1] === "password") {
        if (!signedIn) throw new RunError(401, "Sign in to use this app.");
        const body = await readJson<{ current?: unknown; next?: unknown }>(req);
        await owner.change(String(body.current ?? ""), String(body.next ?? ""), session);
        return send(res, 200, whoami());
      }
      throw new RunError(404, "There is nothing at that address.");
    }
    if (!signedIn) throw new RunError(401, "Sign in to use this app.");

    if (parts[0] === "state" && method === "GET") return send(res, 200, await state());
    if (parts[0] === "models" && method === "GET") {
      const models = await (options.access?.listModels() ?? Promise.resolve([])).catch(() => [] as string[]);
      return send(res, 200, { models });
    }
    if (parts[0] === "settings" && method === "POST" && (parts[1] === "web" || parts[1] === "tools")) {
      const outside = options.outside;
      if (outside === undefined) throw new RunError(409, "This server has nothing from outside to set up.");
      if (parts[1] === "web" && parts[2] === undefined) await outside.setWeb(await readJson<unknown>(req));
      else if (parts[1] === "tools" && parts[2] === undefined) await outside.setServer(await readJson<unknown>(req));
      else if (parts[1] === "tools" && parts[2] !== undefined && parts[3] === "look" && parts[4] === undefined) await outside.lookAgain(parts[2]);
      else if (parts[1] === "tools" && parts[2] !== undefined && parts[3] === "access" && parts[4] === undefined) await outside.setAccess(parts[2], await readJson<unknown>(req));
      else if (parts[1] === "tools" && parts[2] !== undefined && parts[3] === "remove" && parts[4] === undefined) await outside.removeServer(parts[2]);
      else throw new RunError(404, "There is nothing at that address.");
      return send(res, 200, await state());
    }
    if (parts[0] === "settings" && parts[1] === "notify" && method === "POST") {
      const notify = options.notify;
      if (notify === undefined) throw new RunError(409, "This server has nobody to send a message to.");
      // A message links back to the app at the address this page was served from. A browser says what that is
      // with every change it asks for, and it was checked above against the names this server answers to.
      if (parts[2] === undefined) {
        const done = await notify.set(await readJson<unknown>(req), { origin: req.headers.origin ?? `http://${req.headers.host ?? ""}` });
        // Whether a message was sent to try the place goes back with the answer, and is no part of what is kept.
        return send(res, 200, { ...((await state()) as Record<string, unknown>), tried: done.tried });
      } else if (parts[2] === "test" && parts[3] === undefined) await notify.test();
      else if (parts[2] === "topic" && parts[3] === undefined) await notify.rename();
      else throw new RunError(404, "There is nothing at that address.");
      return send(res, 200, await state());
    }
    if (parts[0] === "settings" && parts[1] === "discord" && parts[2] === undefined && method === "POST") {
      const discord = options.discord;
      if (discord === undefined) throw new RunError(409, "This server has no bot on Discord.");
      // A message links back to the app at the address this page was served from, as the messages to a phone do.
      await discord.set(await readJson<unknown>(req), { origin: req.headers.origin ?? `http://${req.headers.host ?? ""}` });
      return send(res, 200, await state());
    }
    if (parts[0] === "settings" && parts[1] === "roles" && parts[2] === undefined && method === "POST") {
      const roles = options.roles;
      if (roles === undefined) throw new RunError(409, "This server keeps no instructions for the roles.");
      // A POST, so it takes the page's own token: nothing but the owner's page can change what a role is told.
      await roles.set(await readJson<unknown>(req));
      return send(res, 200, await state());
    }
    if (parts[0] === "settings" && parts[1] === "github" && parts[2] === undefined && method === "POST") {
      const github = options.github;
      if (github === undefined) throw new RunError(409, "This server opens no pull requests.");
      // What GitHub said about each repository goes back with the answer, and is no part of what is kept.
      const done = await github.set(await readJson<unknown>(req));
      return send(res, 200, { ...((await state()) as Record<string, unknown>), checked: done.checked });
    }
    if (parts[0] === "orders" && options.orders !== undefined) {
      const orders = options.orders;
      const id = parts[1];
      if (id === undefined && method === "GET") return send(res, 200, await orders.view());
      if (id === undefined && method === "POST") {
        await orders.set(await readJson<unknown>(req));
        return send(res, 200, await orders.view());
      }
      if (id !== undefined && parts[3] === undefined && method === "POST") {
        // Every one of these is a POST, so only the owner's own page can ask for it.
        if (parts[2] === "turn") await orders.turn(id, (await readJson<{ on?: unknown }>(req)).on);
        else if (parts[2] === "remove") await orders.remove(id);
        else if (parts[2] === "now") return send(res, 200, { went: await orders.now(id), ...(await orders.view()) });
        else throw new RunError(404, "There is nothing at that address.");
        return send(res, 200, await orders.view());
      }
    }
    if (parts[0] === "settings" && method === "POST") {
      const access = options.access;
      if (access === undefined) throw new RunError(409, "This server has no settings to change.");
      if (parts[1] === "key" && parts[2] === undefined) {
        await access.setKey(String((await readJson<{ key?: unknown }>(req)).key ?? ""));
        // Another key may be allowed what the last one was not.
        await lookAgain();
      } else if (parts[1] === "key" && parts[2] === "remove") {
        await access.removeKey();
        await lookAgain();
      } else if (parts[1] === "embedding") {
        // The model the wiki's search by meaning embeds with. The model service is asked at once whether it will.
        await access.setEmbedModel((await readJson<{ model?: unknown }>(req)).model);
        await lookAgain();
      } else if (parts[1] === "limit") {
        const body = await readJson<{ dailyTokens?: unknown; dailyUsd?: unknown }>(req);
        if (body.dailyTokens === undefined && body.dailyUsd === undefined) throw new RunError(400, "Give a limit to set.");
        // Both are checked before either is kept, so a form with one bad number changes nothing.
        if (body.dailyTokens !== undefined && (typeof body.dailyTokens !== "number" || !Number.isInteger(body.dailyTokens) || body.dailyTokens < 0)) {
          throw new RunError(400, "Give the limit as a whole number of tokens. 0 means no limit.");
        }
        if (body.dailyUsd !== undefined) await access.setDailyUsd(body.dailyUsd);
        if (body.dailyTokens !== undefined) await access.setDailyTokens(body.dailyTokens);
      }
      else if (parts[1] === "boost") await access.setBoostModel((await readJson<{ model?: unknown }>(req)).model);
      else if (parts[1] === "services" && parts[2] === undefined) await access.setService(await readJson<unknown>(req));
      else if (parts[1] === "services" && parts[2] !== undefined && parts[3] === "remove") await access.removeService(parts[2]);
      else if (parts[1] === "models") await access.setModels(await readJson<unknown>(req));
      else throw new RunError(404, "There is nothing at that address.");
      return send(res, 200, await state());
    }
    if (parts[0] === "chats" && options.chats !== undefined) {
      const chats = options.chats;
      const id = parts[1];
      if (id === undefined && method === "GET") return send(res, 200, { chats: await chats.list() });
      if (id === undefined && method === "POST") return send(res, 201, await chats.create());
      if (id !== undefined && parts[2] === "stream" && method === "GET") return chatStream(req, res, chats, id);
      if (id !== undefined && parts[2] === "messages" && method === "POST") return send(res, 202, await chats.say(id, (await readJson<{ text?: unknown }>(req)).text));
      if (id !== undefined && parts[2] === "stop" && method === "POST") {
        await chats.stop(id);
        return send(res, 200, { ok: true });
      }
      // A run the aide put up: read it, to fill the start form with it, or start it as it stands. Starting is a
      // POST, so it takes the page's own token: nothing but the person's page can ask for it.
      if (id !== undefined && parts[2] === "proposals" && parts[3] !== undefined && parts[4] === undefined && method === "GET") return send(res, 200, await chats.proposal(id, parts[3]));
      if (id !== undefined && parts[2] === "proposals" && parts[3] !== undefined && parts[4] === "start" && method === "POST") return send(res, 201, await chats.start(id, parts[3]));
      // The person's answer to skills the aide put up for removal: the ones named are taken away, the rest stay.
      // Taking a skill away is the person's alone to do, so it is a POST from their own page.
      if (id !== undefined && parts[2] === "tidy" && parts[3] !== undefined && parts[4] === undefined && method === "POST") {
        return send(res, 200, await chats.tidy(id, parts[3], (await readJson<{ remove?: unknown }>(req)).remove));
      }
      // The person's yes or no to a tool the aide is waiting to use. A POST, so only their own page can give it.
      if (id !== undefined && parts[2] === "asks" && parts[3] !== undefined && parts[4] === undefined && method === "POST") {
        await chats.answerAsk(id, parts[3], (await readJson<{ allowed?: unknown }>(req)).allowed);
        return send(res, 200, { ok: true });
      }
    }
    if (parts[0] === "wiki" && options.wiki !== undefined) {
      const wiki = options.wiki;
      try {
        if (parts[1] === undefined && method === "GET") {
          return send(res, 200, { pages: await wiki.list(), health: await wiki.health(), log: await wiki.log(30), schema: await wiki.schema(), search: wiki.searchStatus() });
        }
        if (parts[1] === "graph" && method === "GET") return send(res, 200, await wiki.graph());
        if (parts[1] === "search" && method === "POST") {
          // The same search the team's roles and the aide use, so a person can see what a question would find. It
          // may ask the model service for an embedding, which spends, so like everything that does it is the page's to ask.
          const question = String((await readJson<{ question?: unknown }>(req)).question ?? "").trim().slice(0, 300);
          if (question === "") throw new RunError(400, "Say what to look for.");
          const hits = await wiki.passages(question, 8);
          return send(res, 200, { hits: hits.map((hit) => ({ slug: hit.slug, title: hit.title, summary: hit.summary, text: hit.text.slice(0, 400), by: hit.by })), search: wiki.searchStatus() });
        }
        if (parts[1] === "pages" && parts[2] === undefined && method === "POST") {
          // A page written by the person. Text is kept as text: nothing in it is ever run or rendered as markup.
          const body = await readJson<{ title?: unknown; summary?: unknown; body?: unknown }>(req);
          return send(res, 200, await wiki.write({ title: String(body.title ?? ""), summary: String(body.summary ?? ""), body: String(body.body ?? "") }, "you"));
        }
        if (parts[1] === "pages" && parts[2] !== undefined && parts[3] === undefined && method === "GET") {
          const page = await wiki.read(decodeURIComponent(parts[2]));
          if (page === undefined) throw new RunError(404, "There is no page by that name.");
          return send(res, 200, page);
        }
        if (parts[1] === "pages" && parts[2] !== undefined && parts[3] === "remove" && method === "POST") {
          if (!(await wiki.remove(decodeURIComponent(parts[2])))) throw new RunError(404, "There is no page by that name.");
          return send(res, 200, { ok: true });
        }
      } catch (error) {
        if (error instanceof WikiError) throw new RunError(400, error.message);
        throw error;
      }
    }
    if (parts[0] === "skills" && options.skills !== undefined) {
      const skills = options.skills;
      try {
        if (parts[1] === undefined && method === "GET") return send(res, 200, { skills: await skills.list() });
        if (parts[1] !== undefined && parts[2] === undefined && method === "GET") {
          const skill = await skills.read(decodeURIComponent(parts[1]));
          if (skill === undefined) throw new RunError(404, "There is no skill by that name.");
          return send(res, 200, skill);
        }
        if (parts[1] !== undefined && parts[2] === "remove" && method === "POST") {
          if (!(await skills.remove(decodeURIComponent(parts[1])))) throw new RunError(404, "There is no skill by that name.");
          return send(res, 200, { ok: true });
        }
      } catch (error) {
        if (error instanceof SkillError) throw new RunError(400, error.message);
        throw error;
      }
    }
    if (parts[0] === "import" && method === "POST") {
      const body = await readJson<{ log?: string; label?: string }>(req);
      return send(res, 201, await manager.import(body.log ?? "", body.label));
    }
    if (parts[0] === "runs") {
      const id = parts[1];
      if (id === undefined) {
        if (method === "GET") return send(res, 200, { runs: await manager.list() });
        if (method === "POST") {
          // A run started from the start form may have begun as one the aide put up. The conversation is told, so
          // that the proposal there reads as started.
          const { from, ...request } = await readJson<StartRequest & { from?: { chat?: unknown; proposal?: unknown } }>(req);
          const run = await manager.start(request);
          if (typeof from?.chat === "string" && typeof from.proposal === "string") await options.chats?.started(from.chat, from.proposal, run).catch(() => undefined);
          return send(res, 201, run);
        }
      } else if (parts[2] === undefined && method === "GET") {
        return send(res, 200, await manager.summary(id));
      } else if (parts[2] === "stream" && method === "GET") {
        return stream(req, res, id);
      } else if (parts[2] === "changes" && method === "GET") {
        return send(res, 200, { changes: await manager.changes(id) });
      } else if (parts[2] === "home" && parts[3] === undefined && method === "GET") {
        // How the run's work can be taken out of the app as things stand. Nothing is changed by asking.
        return send(res, 200, await manager.taking(id));
      } else if (parts[2] === "home" && parts[3] === undefined && method === "POST") {
        // Puts the work on a new branch in the folder the project was copied from, on this press and no other way.
        return send(res, 200, await manager.takeHome(id));
      } else if (parts[2] === "patch" && parts[3] === undefined && method === "GET") {
        // The work as a file to keep. It can hold files of any kind, so it is sent as the bytes it is.
        const { name, bytes } = await manager.patch(id);
        res.writeHead(200, { "content-type": "text/x-patch", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store", "x-content-type-options": "nosniff" });
        return void res.end(bytes);
      } else if (parts[2] === "approval" && method === "POST") {
        manager.approve(id, await readJson<{ approved: boolean; note?: string }>(req));
        return send(res, 200, { ok: true });
      } else if (parts[2] === "asks" && parts[3] !== undefined && parts[4] === undefined && method === "POST") {
        // The person's yes or no to a tool an agent is waiting to use.
        manager.answer(id, parts[3], (await readJson<{ allowed?: unknown }>(req)).allowed);
        return send(res, 200, { ok: true });
      } else if (parts[2] === "stop" && method === "POST") {
        manager.stop(id);
        return send(res, 200, { ok: true });
      } else if (parts[2] === "continue" && method === "POST") {
        // Picks the run up where its log ends. A note, when one is given, goes to the whole team.
        return send(res, 200, await manager.continue(id, { note: (await readJson<{ note?: unknown }>(req)).note }));
      } else if (parts[2] === "again" && method === "POST") {
        return send(res, 201, await manager.again(id));
      } else if (parts[2] === "pull-request" && parts[3] === undefined && method === "GET") {
        // Whether a pull request can be opened for this run as things stand, and why not when it cannot.
        return send(res, 200, options.github === undefined ? { can: false, why: "This server opens no pull requests." } : await options.github.standing(id));
      } else if (parts[2] === "pull-request" && parts[3] === undefined && method === "POST") {
        // The one way a run's commits ever leave the machine, and only on this press. Every reason not to comes
        // before anything does, and what was opened goes into the run's log.
        if (options.github === undefined) throw new RunError(409, "This server opens no pull requests.");
        return send(res, 200, await options.github.openFor(id));
      } else if (parts[2] === "pull-request" && parts[3] === "read" && parts[4] === undefined && method === "GET") {
        // What came back on the run's draft as it was last read. GitHub is asked nothing.
        return send(res, 200, options.github === undefined ? { ...(await manager.draftView(id)), noRead: "This server reads no pull requests." } : await options.github.draft(id));
      } else if (parts[2] === "pull-request" && parts[3] === "read" && parts[4] === undefined && method === "POST") {
        // Read it again from GitHub, on this press. Nothing there is written to.
        if (options.github === undefined) throw new RunError(409, "This server reads no pull requests.");
        return send(res, 200, await options.github.readDraft(id));
      } else if (parts[2] === "pull-request" && parts[3] === "answer" && parts[4] === undefined && method === "POST") {
        // A new run that answers what the owner picked from what came back. Its plan waits for them like any other.
        return send(res, 201, await manager.answerDraft(id, await readJson<unknown>(req)));
      } else if (parts[2] === "agents" && parts[3] !== undefined && parts[4] !== undefined && parts[5] === undefined && method === "POST") {
        // What a person does to one agent from the monitor. Like every other change, it needs the page's token
        // and, where the server asks for one, the owner's sign-in: both were checked before this point.
        return send(res, 200, manager.operate(id, decodeURIComponent(parts[3]), parts[4], await readJson<{ text?: unknown }>(req)));
      }
    }
    throw new RunError(404, "There is nothing at that address.");
  }

  const server: Server = createServer((req, res) => {
    void (async () => {
      try {
        // A page on another site can point a name it controls at this machine. Such a request arrives with that
        // name as its Host, so only requests addressed to localhost are answered.
        if (!allowedHosts.has((req.headers.host ?? "").toLowerCase())) throw new RunError(403, "This server answers only on localhost.");
        const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
        if (url.pathname.startsWith("/api/")) await api(req, res, url);
        else if (req.method === "GET" && url.pathname === "/ensemble.mjs") await serveTerminal(res);
        else if (req.method === "GET") await serveFile(res, url.pathname);
        else throw new RunError(405, "That is not allowed here.");
      } catch (error) {
        if (res.headersSent) return void res.end();
        if (error instanceof RunError) send(res, error.status, { error: error.message });
        else send(res, 500, { error: "Something went wrong on the server." });
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, listen, resolve);
  });
  const { port } = server.address() as AddressInfo;
  allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `${listen}:${port}`, ...(options.allowHosts ?? []).map((host) => host.toLowerCase())]);
  return {
    url: `http://${listen === "127.0.0.1" ? "localhost" : listen}:${port}`,
    token,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
