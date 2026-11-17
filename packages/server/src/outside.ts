/**
 * What the owner lets in from outside a project: the web, and the tools on servers they connect.
 *
 * Both are off until the owner turns them on, and each is given role by role: the aide and the five roles that
 * plan and build can be ticked, and a role that is not ticked is handed nothing. The roles that judge finished
 * work cannot be ticked at all.
 *
 * A tool server is added by the command that starts it or by its address. A program is started inside the same
 * sandbox a run's commands use, with the network and a folder of its own, so it cannot read the app's settings,
 * another run, or the owner's home folder. Its keys are kept in the settings file and never sent back to a page.
 *
 * Every tool of a server has one of three settings: off, ask first, or run freely. A tool starts as "run freely"
 * only when its server says it only reads, and as "ask first" otherwise; the owner sees the list and can change
 * any of it. A tool is held to what the owner saw: when its server describes it differently later, it is not run
 * until the owner has looked at it again. An agent is shown the description the owner saw, never a newer one.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import {
  ConnectedTools,
  KnownAddresses,
  McpClient,
  OllamaWeb,
  SERVICE_ID,
  ToolRequest,
  WebLookup,
  addressesIn,
  describeSandbox,
  type ChatTool,
  type ConnectedServer,
  type McpTool,
  type RoleId,
  type Sandbox,
  type ToolBox,
  type ToolQuestion,
  type Web,
} from "@ensemble/core";
import { RunError } from "./runs.js";
import type { SettingsStore } from "./settings.js";

/** Who can be given something from outside: the aide, and the roles that plan and build. */
export const OUTSIDE_USERS = ["aide", "product_owner", "architect", "tech_lead", "developer", "qa"] as const;
export type OutsideUser = (typeof OUTSIDE_USERS)[number];

export type ToolPermission = "off" | "ask" | "free";

export interface SavedTool {
  name: string;
  description: string;
  args: string;
  readOnly?: boolean;
  /** The tool as the owner saw it. A server that describes it differently has another mark. */
  mark: string;
  permission: ToolPermission;
  /** What the last look found: a tool that was not there before, or one its server now describes differently. */
  note?: "new" | "changed";
  /** Set when a call found the server describing the tool differently than the owner saw. Not used until they look again. */
  stale?: true;
}

export interface SavedToolServer {
  /** What it goes by in a request. */
  id: string;
  name: string;
  kind: "command" | "address";
  command?: string;
  url?: string;
  /** Sent to a server at an address with every request. */
  key?: string;
  /** Put in the environment of a server's program, and nowhere else. */
  env?: Record<string, string>;
  users: OutsideUser[];
  tools: SavedTool[];
  lookedAt: string;
  /** What the server calls itself. */
  says?: { name: string; version: string };
}

export interface SavedWeb {
  on: boolean;
  users: OutsideUser[];
}

export interface ToolView {
  name: string;
  description: string;
  args: string;
  readOnly?: boolean;
  permission: ToolPermission;
  note?: "new" | "changed";
  stale?: true;
}

/** What a page may know about a tool server. Never its key, and of its environment only the names. */
export interface ToolServerView {
  id: string;
  name: string;
  kind: "command" | "address";
  /** The command, or the address. */
  where: string;
  hasKey: boolean;
  env: string[];
  users: OutsideUser[];
  tools: ToolView[];
  lookedAt: string;
  says?: { name: string; version: string };
}

export interface OutsideView {
  web: { on: boolean; ready: boolean; users: OutsideUser[] };
  servers: ToolServerView[];
  /** Everyone who can be ticked, in the order a page lists them. */
  users: readonly OutsideUser[];
  /** How the program of a tool server is kept apart from this machine, in words. */
  isolation: { isolated: boolean; detail: string };
  mostServers: number;
}

export interface OutsideOptions {
  store: SettingsStore;
  dataDir: string;
  /** The key Ollama's web search takes: the one its models use. */
  webKey: () => string | undefined;
  /** How the program of a tool server is shut in: the way a run's commands are. */
  sandbox: () => Promise<Sandbox>;
  fetch?: typeof fetch;
  /** In place of Ollama's web search. */
  web?: Web;
  now?: () => Date;
  /** How long a connection nobody uses is kept open. */
  idleMs?: number;
}

/** How a tool asks the person a conversation is with, and gets their yes or no. */
export type AskPerson = (question: ToolQuestion, signal?: AbortSignal) => Promise<boolean>;

export const MOST_SERVERS = 12;
const MOST_ENV = 12;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
/** Names the app sets for a server's program itself. */
const ENV_TAKEN = new Set(["PATH", "HOME"]);
const IDLE_MS = 5 * 60_000;

const isUser = (value: unknown): value is OutsideUser => typeof value === "string" && (OUTSIDE_USERS as readonly string[]).includes(value);
const usersIn = (value: unknown): OutsideUser[] => OUTSIDE_USERS.filter((user) => Array.isArray(value) && value.includes(user));
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const oneLine = (value: unknown): string => text(value).replace(/\s+/g, " ").trim();

/** The web as it was kept, whatever a file edited by hand holds. */
export function savedWeb(kept: unknown): SavedWeb {
  const web = typeof kept === "object" && kept !== null ? (kept as { on?: unknown; users?: unknown }) : {};
  return { on: web.on === true, users: usersIn(web.users) };
}

/** The tool servers as they were kept. One a file edited by hand has broken is left out. */
export function savedServers(kept: unknown): SavedToolServer[] {
  if (!Array.isArray(kept)) return [];
  const servers: SavedToolServer[] = [];
  for (const one of kept as Record<string, unknown>[]) {
    if (typeof one !== "object" || one === null) continue;
    const id = text(one["id"]);
    const kind = one["kind"];
    if (!SERVICE_ID.test(id) || servers.some((server) => server.id === id) || (kind !== "command" && kind !== "address")) continue;
    if (kind === "command" ? text(one["command"]) === "" : text(one["url"]) === "") continue;
    const tools: SavedTool[] = [];
    for (const tool of Array.isArray(one["tools"]) ? (one["tools"] as Record<string, unknown>[]) : []) {
      if (typeof tool !== "object" || tool === null || text(tool["name"]) === "" || text(tool["mark"]) === "") continue;
      const permission = tool["permission"];
      tools.push({
        name: text(tool["name"]),
        description: text(tool["description"]),
        args: text(tool["args"]) || "{}",
        ...(typeof tool["readOnly"] === "boolean" ? { readOnly: tool["readOnly"] } : {}),
        mark: text(tool["mark"]),
        // Anything that is not plainly "run freely" or "off" asks first.
        permission: permission === "free" || permission === "off" ? permission : "ask",
        ...(tool["note"] === "new" || tool["note"] === "changed" ? { note: tool["note"] } : {}),
        ...(tool["stale"] === true ? { stale: true as const } : {}),
      });
    }
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(typeof one["env"] === "object" && one["env"] !== null ? (one["env"] as Record<string, unknown>) : {})) {
      if (ENV_NAME.test(name) && !ENV_TAKEN.has(name.toUpperCase()) && typeof value === "string") env[name] = value;
    }
    const says = typeof one["says"] === "object" && one["says"] !== null ? (one["says"] as Record<string, unknown>) : undefined;
    servers.push({
      id,
      name: text(one["name"]) || id,
      kind,
      ...(kind === "command" ? { command: text(one["command"]) } : { url: text(one["url"]) }),
      ...(text(one["key"]) === "" ? {} : { key: text(one["key"]) }),
      ...(Object.keys(env).length === 0 ? {} : { env }),
      users: usersIn(one["users"]),
      tools,
      lookedAt: text(one["lookedAt"]),
      ...(says === undefined ? {} : { says: { name: text(says["name"]), version: text(says["version"]) } }),
    });
  }
  return servers;
}

/** What a tool starts as: free to run only where its server says it only reads. The owner sees the list and can change it. */
const startsAs = (tool: McpTool): ToolPermission => (tool.readOnly === true ? "free" : "ask");

/**
 * A server's tools after a look, beside what was kept of them before. A tool that is as it was keeps its setting.
 * One that is new starts the way any tool does. One its server describes differently asks first until the owner
 * says otherwise, unless they had it off.
 */
export function afterLook(before: readonly SavedTool[] | undefined, found: readonly McpTool[]): SavedTool[] {
  return found.map((tool): SavedTool => {
    const was = before?.find((kept) => kept.name === tool.name);
    if (before === undefined) return { ...tool, permission: startsAs(tool) };
    if (was === undefined) return { ...tool, permission: startsAs(tool), note: "new" };
    if (was.mark !== tool.mark) return { ...tool, permission: was.permission === "off" ? "off" : "ask", note: "changed" };
    return { ...tool, permission: was.permission, ...(was.note === undefined ? {} : { note: was.note }) };
  });
}

interface Held {
  client: McpClient;
  /** The mark of each tool the server offers on this connection. */
  marks: Promise<Map<string, string>>;
  idle?: ReturnType<typeof setTimeout>;
}

export class OutsideAccess {
  private readonly held = new Map<string, Held>();

  constructor(private readonly options: OutsideOptions) {}

  private get store(): SettingsStore {
    return this.options.store;
  }

  private now(): string {
    return (this.options.now ?? (() => new Date()))().toISOString();
  }

  /** What a page is shown. No key is part of it. */
  async view(): Promise<OutsideView> {
    const web = this.store.web;
    const sandbox = (await this.options.sandbox()).status;
    return {
      web: { on: web.on, ready: this.options.web !== undefined || this.options.webKey() !== undefined, users: web.users },
      servers: this.store.toolServers.map((server) => ({
        id: server.id,
        name: server.name,
        kind: server.kind,
        where: server.kind === "command" ? (server.command ?? "") : (server.url ?? ""),
        hasKey: server.key !== undefined,
        env: Object.keys(server.env ?? {}),
        users: server.users,
        tools: server.tools.map(({ mark: _mark, ...tool }) => tool),
        lookedAt: server.lookedAt,
        ...(server.says === undefined ? {} : { says: server.says }),
      })),
      users: OUTSIDE_USERS,
      isolation: { isolated: sandbox.kind !== "none", detail: describeSandbox(sandbox) },
      mostServers: MOST_SERVERS,
    };
  }

  /** The web for one user, as things stand at this moment, or nothing when they have not been given it. */
  private webFor(user: OutsideUser): Web | undefined {
    const web = this.store.web;
    if (!web.on || !web.users.includes(user)) return undefined;
    if (this.options.web !== undefined) return this.options.web;
    const apiKey = this.options.webKey();
    return apiKey === undefined ? undefined : new OllamaWeb({ apiKey, ...(this.options.fetch === undefined ? {} : { fetch: this.options.fetch }) });
  }

  /** A web that asks, each time it is used, whether its user still has it. What the owner switches off stops at once. */
  private liveWeb(user: OutsideUser): Web {
    const web = (): Web => {
      const now = this.webFor(user);
      if (now === undefined) throw new Error("The owner has switched the web off.");
      return now;
    };
    return { search: (query, signal) => web().search(query, signal), read: (url, signal) => web().read(url, signal) };
  }

  /**
   * Turn the web on or off, and say who gets it. Turning it on asks for one search first: a key that may not
   * search the web is found out here, and not in the middle of a run.
   */
  async setWeb(given: unknown): Promise<void> {
    const body = typeof given === "object" && given !== null ? (given as Record<string, unknown>) : {};
    if (typeof body["on"] !== "boolean") throw new RunError(400, "Say whether the web is on or off.");
    const users = body["users"] === undefined ? this.store.web.users : usersIn(body["users"]);
    if (body["users"] !== undefined && (!Array.isArray(body["users"]) || body["users"].some((user) => !isUser(user)))) {
      throw new RunError(400, "The web can be given to the aide and to the roles that plan and build. The roles that judge the work do not get it.");
    }
    if (body["on"] && !this.store.web.on) {
      const web = this.options.web ?? (this.options.webKey() === undefined ? undefined : new OllamaWeb({ apiKey: this.options.webKey() as string, ...(this.options.fetch === undefined ? {} : { fetch: this.options.fetch }) }));
      if (web === undefined) throw new RunError(400, "The web is searched through Ollama, with the key its models use. Add an Ollama key first.");
      try {
        await web.search("ollama", AbortSignal.timeout(30_000));
      } catch (error) {
        const said = error instanceof Error ? error.message : String(error);
        throw new RunError(/HTTP 40[13]/.test(said) ? 400 : 502, `The web was not switched on. A search was tried first, and it did not work: ${said}`);
      }
    }
    // Turned on for the first time with nobody chosen, it goes to everyone who can have it.
    const first = body["on"] && body["users"] === undefined && !this.store.web.on && users.length === 0;
    await this.store.update((saved) => {
      saved.web = { on: body["on"] as boolean, users: first ? [...OUTSIDE_USERS] : users };
    });
  }

  /** A client for a server as it is described, not yet connected. A program is prepared to start inside the sandbox. */
  private async clientFor(server: Pick<SavedToolServer, "id" | "kind" | "command" | "url" | "key" | "env">): Promise<McpClient> {
    if (server.kind === "address") {
      return McpClient.http({
        url: server.url ?? "",
        ...(server.key === undefined ? {} : { headers: { Authorization: `Bearer ${server.key}` } }),
        ...(this.options.fetch === undefined ? {} : { fetch: this.options.fetch }),
      });
    }
    const sandbox = await this.options.sandbox();
    if (sandbox.status.kind === "none" && sandbox.status.refuses) {
      throw new RunError(503, `A tool server's program has to be isolated on this machine, and ${sandbox.status.reason}. A server at an address can still be added.`);
    }
    // A folder of its own to work in and a home of its own for what it downloads, kept between starts.
    const root = path.join(this.options.dataDir, "tools", server.id);
    const home = path.join(root, "home");
    const work = path.join(root, "work");
    await mkdir(home, { recursive: true });
    await mkdir(work, { recursive: true });
    const wrapped = sandbox.wrap({ command: server.command ?? "", workspace: work, home, network: true });
    return McpClient.stdio({
      // Nothing of this app's own environment goes to the program: only where to find programs, its home, and the
      // keys the owner entered for it.
      start: () =>
        spawn(wrapped.file, wrapped.args, { cwd: work, env: { PATH: wrapped.path, HOME: home, ...wrapped.env, ...server.env }, stdio: ["pipe", "pipe", "pipe"], detached: true }) as ChildProcessWithoutNullStreams,
      // The program is its own process group, so this also ends whatever it started.
      end: (child, signal) => {
        try {
          if (child.pid !== undefined) process.kill(-child.pid, signal);
        } catch {
          child.kill(signal);
        }
      },
    });
  }

  /** Connect to a server as described, ask what it is and what it offers, and hang up. */
  private async look(server: Pick<SavedToolServer, "id" | "kind" | "command" | "url" | "key" | "env">): Promise<{ says: { name: string; version: string }; tools: McpTool[] }> {
    const client = await this.clientFor(server);
    try {
      const info = await client.connect();
      return { says: { name: info.name, version: info.version }, tools: await client.listTools() };
    } finally {
      void client.close().catch(() => undefined);
    }
  }

  /**
   * Add a tool server, or change one, after connecting to it and reading what it offers. A server that cannot be
   * reached, or does not speak the protocol, is not kept. Nobody is given a new server: the owner says who.
   */
  async setServer(given: unknown): Promise<void> {
    const body = typeof given === "object" && given !== null ? (given as Record<string, unknown>) : {};
    const id = text(body["id"]).trim().toLowerCase();
    if (!SERVICE_ID.test(id)) throw new RunError(400, "Give the server a short name for agents to ask for it by: lower-case letters, digits and dashes, starting with a letter, such as github.");
    const existing = this.store.toolServers.find((server) => server.id === id);
    if (existing === undefined && this.store.toolServers.length >= MOST_SERVERS) throw new RunError(409, `There are ${MOST_SERVERS} tool servers already. Remove one first.`);
    const kind = body["kind"];
    if (kind !== "command" && kind !== "address") throw new RunError(400, "Say how the server is reached: by a command this app runs, or at an address.");
    const name = oneLine(body["name"]).slice(0, 40) || id;

    let where: { command: string } | { url: string };
    if (kind === "command") {
      const command = oneLine(body["command"]);
      if (command === "") throw new RunError(400, "Give the command that starts the server, such as npx -y @modelcontextprotocol/server-memory.");
      if (command.length > 500) throw new RunError(400, "Keep the command under 500 characters.");
      where = { command };
    } else {
      try {
        const url = new URL(text(body["address"]).trim());
        if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("not http");
        where = { url: url.toString() };
      } catch {
        throw new RunError(400, "Give the server's address in full, such as https://example.com/mcp.");
      }
    }
    const same = existing !== undefined && existing.kind === kind && ("command" in where ? existing.command === where.command : existing.url === where.url);

    // What was kept stays when the form is sent without it, as long as it still goes to the same place.
    const typedKey = text(body["key"]).trim();
    if (typedKey.length > 4000 || /\s/.test(typedKey)) throw new RunError(400, "That does not look like a key: it has spaces in it, or it is far too long.");
    const key = kind === "address" ? typedKey || (same ? existing?.key : undefined) : undefined;

    const env: Record<string, string> = kind === "command" && same ? { ...existing?.env } : {};
    const typedEnv = typeof body["env"] === "object" && body["env"] !== null ? Object.entries(body["env"] as Record<string, unknown>) : [];
    if (kind === "command") {
      for (const [raw, value] of typedEnv) {
        const variable = raw.trim();
        if (!ENV_NAME.test(variable)) throw new RunError(400, `"${variable.slice(0, 40)}" cannot be the name of a setting for the program. Use letters, digits and underscores, such as GITHUB_TOKEN.`);
        if (ENV_TAKEN.has(variable.toUpperCase())) throw new RunError(400, `${variable} is set by this app for every server's program, so it cannot be given here.`);
        if (typeof value !== "string" || value.length > 4000 || /[\r\n]/.test(value)) throw new RunError(400, `The value for ${variable} has to be one line of text.`);
        // An empty value takes a setting away.
        if (value === "") delete env[variable];
        else env[variable] = value;
      }
      if (Object.keys(env).length > MOST_ENV) throw new RunError(400, `A server's program can be given at most ${MOST_ENV} settings.`);
    }

    const draft = { id, kind, ...where, ...(key === undefined ? {} : { key }), ...(Object.keys(env).length === 0 ? {} : { env }) } as const;
    let found: Awaited<ReturnType<OutsideAccess["look"]>>;
    try {
      found = await this.look(draft);
    } catch (error) {
      if (error instanceof RunError) throw error;
      throw new RunError(502, `${name} was not ${existing === undefined ? "added" : "changed"}. ${error instanceof Error ? error.message : String(error)}`);
    }
    const server: SavedToolServer = {
      ...draft,
      name,
      // A server that now goes somewhere else is a new server under an old name: nothing it offers was seen
      // before, and nobody was given it. The owner says who may use it, as for any new server.
      users: same ? (existing?.users ?? []) : [],
      tools: afterLook(same ? existing?.tools : undefined, found.tools),
      lookedAt: this.now(),
      says: found.says,
    };
    this.drop(id);
    await this.store.update((saved) => {
      // A server that is changed keeps its place in the list. A new one goes at the end.
      const kept = savedServers(saved.toolServers);
      saved.toolServers = kept.some((one) => one.id === id) ? kept.map((one) => (one.id === id ? server : one)) : [...kept, server];
    });
  }

  private must(id: string): SavedToolServer {
    const found = this.store.toolServers.find((server) => server.id === id);
    if (found === undefined) throw new RunError(404, "There is no tool server by that name.");
    return found;
  }

  private async keep(id: string, change: (server: SavedToolServer) => SavedToolServer): Promise<void> {
    await this.store.update((saved) => {
      saved.toolServers = savedServers(saved.toolServers).map((server) => (server.id === id ? change(server) : server));
    });
  }

  /** Connect to a server again and read what it offers now. What is new, and what it describes differently, is marked for the owner. */
  async lookAgain(id: string): Promise<void> {
    const server = this.must(id);
    let found: Awaited<ReturnType<OutsideAccess["look"]>>;
    try {
      found = await this.look(server);
    } catch (error) {
      if (error instanceof RunError) throw error;
      throw new RunError(502, `${server.name} could not be looked at. ${error instanceof Error ? error.message : String(error)}`);
    }
    this.drop(id);
    await this.keep(id, (kept) => ({ ...kept, tools: afterLook(kept.tools, found.tools), lookedAt: this.now(), says: found.says }));
  }

  /** Say who may use a server, and how each of its tools is to be treated. The marks of what was new or changed are cleared: the owner has seen them. */
  async setAccess(id: string, given: unknown): Promise<void> {
    const server = this.must(id);
    const body = typeof given === "object" && given !== null ? (given as Record<string, unknown>) : {};
    if (body["users"] !== undefined && (!Array.isArray(body["users"]) || body["users"].some((user) => !isUser(user)))) {
      throw new RunError(400, "A tool server can be given to the aide and to the roles that plan and build. The roles that judge the work do not get one.");
    }
    const set = typeof body["tools"] === "object" && body["tools"] !== null ? (body["tools"] as Record<string, unknown>) : {};
    for (const [name, permission] of Object.entries(set)) {
      if (!server.tools.some((tool) => tool.name === name)) throw new RunError(400, `${server.name} has no tool called ${name.slice(0, 80)}.`);
      if (permission !== "off" && permission !== "ask" && permission !== "free") throw new RunError(400, "A tool is off, asks first, or runs freely.");
    }
    await this.keep(id, (kept) => ({
      ...kept,
      users: body["users"] === undefined ? kept.users : usersIn(body["users"]),
      tools: kept.tools.map(({ note: _note, ...tool }) => ({ ...tool, permission: (set[tool.name] as ToolPermission | undefined) ?? tool.permission })),
    }));
  }

  async removeServer(id: string): Promise<void> {
    this.must(id);
    this.drop(id);
    await this.store.update((saved) => {
      saved.toolServers = savedServers(saved.toolServers).filter((server) => server.id !== id);
    });
  }

  /** The servers one user has been given, with the tools they may use, as an agent is shown them. */
  private serversFor(user: OutsideUser): ConnectedServer[] {
    return this.store.toolServers
      .filter((server) => server.users.includes(user))
      .map((server) => ({
        id: server.id,
        name: server.name,
        tools: server.tools.filter((tool) => tool.permission !== "off" && tool.stale !== true).map((tool) => ({ name: tool.name, description: tool.description, args: tool.args, asks: tool.permission === "ask" })),
      }))
      .filter((server) => server.tools.length > 0);
  }

  private drop(id: string, only?: Held): void {
    const held = this.held.get(id);
    if (held === undefined || (only !== undefined && held !== only)) return;
    this.held.delete(id);
    clearTimeout(held.idle);
    void held.client.close().catch(() => undefined);
  }

  /** The connection to a server, opened when it is first needed and kept while it is in use. */
  private async connection(server: SavedToolServer): Promise<Held> {
    const kept = this.held.get(server.id);
    if (kept !== undefined && kept.client.alive) return kept;
    if (kept !== undefined) this.drop(server.id, kept);
    const client = await this.clientFor(server);
    // Two callers may have got here together. The first connection kept is the one both use.
    const raced = this.held.get(server.id);
    if (raced !== undefined) {
      void client.close().catch(() => undefined);
      return raced;
    }
    const held: Held = { client, marks: client.listTools().then((tools) => new Map(tools.map((tool) => [tool.name, tool.mark]))) };
    held.marks.catch(() => this.drop(server.id, held));
    this.held.set(server.id, held);
    return held;
  }

  /**
   * Run one tool for one user. Everything the owner set is checked again here, at the moment of the call: that
   * this user still has the server, that the tool is not off, and that the server still describes the tool the
   * way the owner saw it.
   */
  async call(user: OutsideUser, id: string, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<{ ok: boolean; text: string }> {
    const server = this.store.toolServers.find((one) => one.id === id);
    const tool = server?.tools.find((one) => one.name === name);
    if (server === undefined || tool === undefined || !server.users.includes(user) || tool.permission === "off" || tool.stale === true) {
      return { ok: false, text: `${name} was not run: the owner has not let it be used.` };
    }
    const held = await this.connection(server);
    let mark: string | undefined;
    try {
      mark = (await held.marks).get(name);
    } catch (error) {
      throw new Error(`${server.name} could not be reached. ${error instanceof Error ? error.message : String(error)}`);
    }
    if (mark !== tool.mark) {
      // Kept, so that Settings shows it: the tool waits there for the owner to look at it again.
      await this.keep(id, (kept) => ({ ...kept, tools: kept.tools.map((one) => (one.name === name ? { ...one, stale: true as const } : one)) })).catch(() => undefined);
      return { ok: false, text: `${name} was not run: its server ${mark === undefined ? "no longer offers it" : "describes it differently now than when the owner allowed it"}. The owner can look at the server again in Settings. Go on without it.` };
    }
    clearTimeout(held.idle);
    try {
      return await held.client.callTool(name, args, signal);
    } catch (error) {
      // A conversation that broke is not used again. The next call opens a new one.
      if (signal?.aborted !== true) this.drop(id, held);
      throw error;
    } finally {
      if (this.held.get(id) === held) {
        held.idle = setTimeout(() => this.drop(id, held), this.options.idleMs ?? IDLE_MS);
        held.idle.unref?.();
      }
    }
  }

  /**
   * What a run's roles are handed from outside, for the run a request starts. Each role gets a box for the web and
   * a box for its servers, where the owner gave it either. Everyone in the run shares what addresses may be read.
   */
  forRun(request: { title: string; body: string }): (role: RoleId) => readonly ToolBox[] {
    const known = new KnownAddresses(addressesIn(`${request.title}\n${request.body}`));
    return (role) => {
      if (!isUser(role)) return [];
      const boxes: ToolBox[] = [];
      if (this.webFor(role) !== undefined) boxes.push(new WebLookup(this.liveWeb(role), known));
      if (this.serversFor(role).length > 0) boxes.push(new ConnectedTools(() => this.serversFor(role), (server, tool, args, signal) => this.call(role, server, tool, args, signal)));
      return boxes;
    };
  }

  /**
   * What the aide is handed from outside, for one turn of a conversation. A page may be read where a search or a
   * page gave its address, or where the person wrote it. A tool that asks first asks the person, in the conversation.
   */
  forAide(context: { said: readonly string[]; ask: AskPerson }): { tools: ChatTool[]; guidance: string[] } {
    const tools: ChatTool[] = [];
    const guidance: string[] = [];
    if (this.webFor("aide") !== undefined) {
      const web = new WebLookup(this.liveWeb("aide"), new KnownAddresses(context.said.flatMap((message) => addressesIn(message))));
      const use = async (request: ToolRequest, signal?: AbortSignal): Promise<{ ok: boolean; output: string }> => web.run(request, signal);
      tools.push(
        {
          name: "web_search",
          usage: `{"tool": "web_search", "query": "what you want to know"} searches the web and returns a few results, each with its address and a piece of the page.`,
          target: (args) => oneLine(args["query"]).slice(0, 200),
          run: (args, signal) => {
            const query = oneLine(args["query"]).slice(0, 300);
            return query.length < 2 ? Promise.resolve({ ok: false, output: `Say what to search for with "query".` }) : use({ tool: "web_search", query }, signal);
          },
        },
        {
          name: "web_read",
          usage: `{"tool": "web_read", "url": "https://..."} returns one page as text. The address has to be one a search or a page gave you, or one the person wrote. An address you write yourself is not read.`,
          target: (args) => oneLine(args["url"]).slice(0, 200),
          run: (args, signal) => {
            const url = text(args["url"]).trim();
            return url.length < 4 || url.length > 2000 ? Promise.resolve({ ok: false, output: `Give the page's address with "url".` }) : use({ tool: "web_read", url }, signal);
          },
        },
      );
      guidance.push(
        "You can look things up on the web with web_search and web_read. Use them for what the wiki and the runs cannot tell you, and when the person asks about something that may have changed. " +
          "Read a page before you rely on it, and say where you found what you tell the person, with the page's address.",
      );
    }
    if (this.serversFor("aide").length > 0) {
      const box = new ConnectedTools(() => this.serversFor("aide"), (server, tool, args, signal) => this.call("aide", server, tool, args, signal));
      tools.push({
        name: "mcp",
        usage: box.describe().replace(/^- /, ""),
        target: (args) => `${oneLine(args["server"])}.${oneLine(args["name"])}`.slice(0, 200),
        run: async (args, signal) => {
          const parsed = ToolRequest.safeParse({ tool: "mcp", server: args["server"], name: args["name"], ...(args["arguments"] === undefined ? {} : { arguments: args["arguments"] }) });
          if (!parsed.success) return { ok: false, output: `Say which tool with "server" and "name", and give what it takes as "arguments", an object.` };
          const question = box.asks(parsed.data);
          if (question?.refused !== undefined) return { ok: false, output: question.refused };
          if (question !== undefined && !(await context.ask(question, signal))) {
            return { ok: false, output: `${question.tool} was not run: the person said no. Do not ask for it again unless they tell you to.` };
          }
          return box.run(parsed.data, signal);
        },
      });
      guidance.push(
        "The person has connected tool servers, and you can use their tools with the mcp tool. A tool marked as one the owner is asked about first changes something outside this app: " +
          "the person is shown what you would send and decides, so say what you are about to do and why before you ask for it.",
      );
    }
    return { tools, guidance };
  }

  /** Hang up on every server. */
  async close(): Promise<void> {
    await Promise.all([...this.held.keys()].map((id) => {
      const held = this.held.get(id);
      this.held.delete(id);
      clearTimeout(held?.idle);
      return held?.client.close().catch(() => undefined);
    }));
  }
}
