/**
 * A client for the Model Context Protocol, the way most tools are offered to agents: a server lists what it can
 * do, and the client asks it to do one of those things. This is the part of the protocol a harness needs to give
 * its agents tools: connect, list the tools, call one. Prompts, resources and the requests a server may make of
 * a client (to write text for it, to ask the person something) are left out, and a server that makes one is told
 * so in the protocol's own terms.
 *
 * Two ways to reach a server are standard, and both are here. A server on this machine is a program the client
 * starts and talks to over its standard streams, one JSON message a line. A server somewhere else is an address
 * that takes each message as an HTTP POST and answers with JSON or with a stream of events.
 *
 * The client speaks the versions of the protocol that open with a handshake (2025-11-25 and the three before
 * it), which is what the servers in use speak. A server that offers only a later version is refused with a
 * sentence that says so.
 *
 * Nothing a server sends is trusted. Its tool descriptions and its answers go to a model as untrusted text, its
 * word on whether a tool only reads is a hint for the owner and decides nothing, and every reply is cut to a
 * length before it is used.
 */
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";

/** The version asked for, and the ones a server may answer with instead. */
export const MCP_VERSION = "2025-11-25";
export const MCP_VERSIONS: readonly string[] = [MCP_VERSION, "2025-06-18", "2025-03-26", "2024-11-05"];

/** How long a server has to answer the handshake, list its tools, and answer one call. */
const CONNECT_MS = 60_000;
const CALL_MS = 120_000;
/** The longest line or reply taken from a server, and how much of what it prints on the side is kept for an error. */
const MESSAGE_CHARS = 2_000_000;
const STDERR_CHARS = 600;
/** How many tools one server may offer, and how long a description may be. A server is not trusted to be brief. */
export const MOST_TOOLS = 100;
const DESCRIPTION_CHARS = 600;
/** How many of a tool's arguments are shown, and how long the line that shows them may be. */
const MOST_ARGS = 20;
const ARGS_CHARS = 500;

export interface McpTool {
  name: string;
  /** What the server says the tool does, on one line. Untrusted. */
  description: string;
  /** Its arguments on one line: each name, a question mark where it may be left out, and its kind. Untrusted. */
  args: string;
  /** What the server says about the tool's effect, where it says anything. A hint for the owner, never a permission. */
  readOnly?: boolean;
  /**
   * A mark that changes when the server describes the tool differently: other words, other arguments, or another
   * claim about what it does. Whoever let the tool be used can hold the server to the tool they saw.
   */
  mark: string;
}

export interface McpServerInfo {
  name: string;
  version: string;
  protocol: string;
}

export interface McpAnswer {
  ok: boolean;
  text: string;
}

interface Message {
  jsonrpc: "2.0";
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: unknown; message?: unknown };
}

/** What went wrong with a server, in words for the person who added it. */
export class McpError extends Error {}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

function failure(message: Message, what: string): McpError {
  const said = text(message.error?.message).slice(0, 300);
  return new McpError(`The server refused to ${what}${said ? `: ${said}` : "."}`);
}

/** A way of getting one message to a server and its answer back. */
interface Transport {
  /** Send a request and wait for its answer. */
  ask(message: Message, signal: AbortSignal): Promise<Message>;
  /** Send a message that has no answer. */
  tell(message: Message): Promise<void>;
  /** Called once the handshake has settled the version, for a transport that has to say it on every message. */
  agreed?(protocol: string): void;
  /** False once the way to the server is known to be gone, as when its program has stopped. */
  readonly alive: boolean;
  close(): Promise<void>;
}

export interface StdioServer {
  /** Start the server's program. Called once, when the client connects. */
  start: () => ChildProcessWithoutNullStreams;
  /**
   * End a program that did not leave when its input was closed. Left out, the program alone is signalled; whoever
   * started it in a group of its own ends the whole group here, so that nothing it started is left behind.
   */
  end?: (child: ChildProcessWithoutNullStreams, signal: "SIGTERM" | "SIGKILL") => void;
}

class StdioTransport implements Transport {
  private child: ChildProcessWithoutNullStreams | undefined;
  private readonly waiting = new Map<number | string, (message: Message) => void>();
  private pending = "";
  private stderr = "";
  private gone: string | undefined;

  constructor(private readonly server: StdioServer) {}

  get alive(): boolean {
    return this.gone === undefined;
  }

  private begin(): ChildProcessWithoutNullStreams {
    if (this.child !== undefined) return this.child;
    const child = this.server.start();
    this.child = child;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.read(chunk));
    child.stderr.on("data", (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-STDERR_CHARS);
    });
    // Writing to a program that has gone is an error on the stream, and must not become one for the whole app.
    child.stdin.on("error", () => {});
    const ended = (why: string): void => {
      if (this.gone !== undefined) return;
      const printed = this.stderr.trim();
      this.gone = `${why}${printed ? ` It printed: ${printed.split("\n").slice(-3).join(" / ")}` : ""}`;
      for (const answer of this.waiting.values()) answer({ jsonrpc: "2.0", error: { message: this.gone } });
      this.waiting.clear();
    };
    child.on("error", (error) => ended(`The server's program could not be started (${error.message}).`));
    // A program's last words can still be on their way when it is known to have stopped. They are waited for: until
    // its streams close, or a moment longer where something it started is holding them open.
    let stopped: string | undefined;
    child.on("exit", (code) => {
      stopped = `The server's program stopped${code === null ? "" : ` with code ${code}`}.`;
      setTimeout(() => ended(stopped as string), 250).unref();
    });
    child.on("close", () => ended(stopped ?? "The server's program stopped."));
    return child;
  }

  private read(chunk: string): void {
    this.pending += chunk;
    if (this.pending.length > MESSAGE_CHARS) {
      // A line with no end is not a message. What there is of it is dropped, and the server's answer never comes.
      this.pending = "";
      return;
    }
    const lines = this.pending.split("\n");
    this.pending = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim() === "") continue;
      let message: Message;
      try {
        message = JSON.parse(line) as Message;
      } catch {
        // Some programs print a banner before they speak the protocol. A line that is not a message is passed over.
        continue;
      }
      if (typeof message !== "object" || message === null) continue;
      if (message.method !== undefined && message.id !== undefined && message.id !== null) {
        // The server is asking the client for something. A ping is answered; anything else is not offered here.
        this.write(message.method === "ping" ? { jsonrpc: "2.0", id: message.id, result: {} } : { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
        continue;
      }
      if (message.id === undefined || message.id === null) continue;
      const answer = this.waiting.get(message.id);
      if (answer !== undefined) {
        this.waiting.delete(message.id);
        answer(message);
      }
    }
  }

  private write(message: Message): void {
    this.begin().stdin.write(`${JSON.stringify(message)}\n`);
  }

  ask(message: Message, signal: AbortSignal): Promise<Message> {
    return new Promise<Message>((resolve, reject) => {
      this.begin();
      if (this.gone !== undefined) return reject(new McpError(this.gone));
      const id = message.id as number;
      const abandon = (): void => {
        this.waiting.delete(id);
        // Tell the server the answer is no longer wanted, so it can stop working on it.
        if (this.gone === undefined) this.write({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason: "no longer needed" } });
        reject(signal.reason instanceof Error ? signal.reason : new McpError("The call was given up on."));
      };
      if (signal.aborted) return abandon();
      signal.addEventListener("abort", abandon, { once: true });
      this.waiting.set(id, (answer) => {
        signal.removeEventListener("abort", abandon);
        if (answer.id === undefined && answer.error !== undefined) reject(new McpError(text(answer.error.message)));
        else resolve(answer);
      });
      this.write(message);
    });
  }

  tell(message: Message): Promise<void> {
    this.write(message);
    return Promise.resolve();
  }

  async close(): Promise<void> {
    const child = this.child;
    if (child === undefined || this.gone !== undefined) return;
    // Asked to stop the polite way first: its input is closed. A program that stays is ended.
    const left = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    child.stdin.end();
    const end = this.server.end ?? ((program, signal) => void program.kill(signal));
    const patience = setTimeout(() => end(child, "SIGTERM"), 1500);
    const last = setTimeout(() => end(child, "SIGKILL"), 4000);
    await left;
    clearTimeout(patience);
    clearTimeout(last);
  }
}

export interface HttpServer {
  url: string;
  /** Sent with every request: a key the server wants, as a header. Never shown to a model or put in a log. */
  headers?: Record<string, string>;
  fetch?: typeof fetch;
}

class HttpTransport implements Transport {
  private session: string | undefined;
  private protocol: string | undefined;
  private readonly fetch: typeof fetch;
  /** A server at an address is asked anew each time, so there is no connection here that could have gone. */
  readonly alive = true;

  constructor(private readonly server: HttpServer) {
    this.fetch = server.fetch ?? fetch;
  }

  agreed(protocol: string): void {
    this.protocol = protocol;
  }

  private async post(message: Message, signal?: AbortSignal): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetch(this.server.url, {
        method: "POST",
        headers: {
          ...this.server.headers,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          ...(this.protocol === undefined ? {} : { "MCP-Protocol-Version": this.protocol }),
          ...(this.session === undefined ? {} : { "Mcp-Session-Id": this.session }),
        },
        body: JSON.stringify(message),
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (error) {
      if (signal?.aborted === true) throw signal.reason instanceof Error ? signal.reason : error;
      throw new McpError(`The server at ${this.server.url} could not be reached.`);
    }
    const session = response.headers.get("mcp-session-id");
    if (session !== null && session !== "") this.session = session;
    return response;
  }

  async ask(message: Message, signal: AbortSignal): Promise<Message> {
    // Closing the connection does not tell a server to stop: it has to be told that the answer is no longer wanted.
    const cancel = (): void => {
      if (message.method === "initialize") return;
      void this.post({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: message.id, reason: "no longer needed" } }).then(
        (response) => response.body?.cancel(),
        () => {},
      );
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      return await this.answerTo(message, signal);
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }

  private async answerTo(message: Message, signal: AbortSignal): Promise<Message> {
    const response = await this.post(message, signal);
    if (!response.ok) {
      const body = (await response.text().catch(() => "")).slice(0, 300);
      if (response.status === 401 || response.status === 403) throw new McpError(`The server did not accept the key it was given (HTTP ${response.status}).`);
      if (response.status === 404 || response.status === 405) throw new McpError(`Nothing at ${this.server.url} speaks this protocol (HTTP ${response.status}). Check the address: it is often the server's address with /mcp at the end.`);
      throw new McpError(`The server answered HTTP ${response.status}${body ? `: ${body}` : "."}`);
    }
    const kind = response.headers.get("content-type") ?? "";
    if (kind.includes("text/event-stream")) return this.fromEvents(response, message.id as number, signal);
    const body = await response.text();
    if (body.length > MESSAGE_CHARS) throw new McpError("The server's answer was too long to take.");
    let answer: unknown;
    try {
      answer = JSON.parse(body);
    } catch {
      throw new McpError(`What ${this.server.url} sent back is not this protocol. Check the address.`);
    }
    // Answers may come one at a time or several in a list.
    const found = (Array.isArray(answer) ? answer : [answer]).find((one) => typeof one === "object" && one !== null && (one as Message).id === message.id);
    if (found === undefined) throw new McpError("The server answered, but not the question it was asked.");
    return found as Message;
  }

  /** Read a stream of events until the answer to this question arrives. Anything else the server sends on it is passed over. */
  private async fromEvents(response: Response, id: number, signal: AbortSignal): Promise<Message> {
    if (response.body === null) throw new McpError("The server sent an empty answer.");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    let data: string[] = [];
    let taken = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new McpError("The call was given up on.");
        pending += part.done ? "\n\n" : decoder.decode(part.value, { stream: true });
        taken += part.value?.length ?? 0;
        if (taken > MESSAGE_CHARS) throw new McpError("The server's answer was too long to take.");
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const raw of lines) {
          const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
          if (line.startsWith("data:")) {
            data.push(line.slice(line.startsWith("data: ") ? 6 : 5));
            continue;
          }
          if (line !== "" || data.length === 0) continue;
          const whole = data.join("\n");
          data = [];
          try {
            const message = JSON.parse(whole) as Message;
            if (message.id === id && message.method === undefined) return message;
          } catch {
            // Not a message: passed over.
          }
        }
        if (part.done) throw new McpError("The server closed the connection before it answered.");
      }
    } finally {
      void reader.cancel().catch(() => {});
    }
  }

  async tell(message: Message): Promise<void> {
    const response = await this.post(message);
    await response.body?.cancel().catch(() => {});
  }

  async close(): Promise<void> {
    if (this.session === undefined) return;
    // A session is ended when the client is done with it. A server that keeps none says so, and that is fine.
    await this.fetch(this.server.url, { method: "DELETE", headers: { ...this.server.headers, "Mcp-Session-Id": this.session }, signal: AbortSignal.timeout(5000) }).then(
      (response) => response.body?.cancel(),
      () => {},
    );
  }
}

/** The text of an answer: what a model can read of it. Pictures and sounds are named and not shown. */
function answerText(result: unknown): McpAnswer {
  const body = typeof result === "object" && result !== null ? (result as { content?: unknown; structuredContent?: unknown; isError?: unknown }) : {};
  const parts: string[] = [];
  for (const item of Array.isArray(body.content) ? (body.content as Record<string, unknown>[]) : []) {
    if (typeof item !== "object" || item === null) continue;
    if (item["type"] === "text") parts.push(text(item["text"]));
    else if (item["type"] === "resource" && typeof item["resource"] === "object" && item["resource"] !== null) {
      const resource = item["resource"] as Record<string, unknown>;
      parts.push(text(resource["text"]) || `[a file at ${text(resource["uri"]).slice(0, 200)}, not shown]`);
    } else if (item["type"] === "resource_link") parts.push(`[a link to ${text(item["uri"]).slice(0, 200)}${text(item["name"]) ? `: ${text(item["name"]).slice(0, 100)}` : ""}]`);
    else if (typeof item["type"] === "string") parts.push(`[${item["type"] === "image" ? "a picture" : item["type"] === "audio" ? "a sound" : `something of the kind "${item["type"].slice(0, 30)}"`}, not shown]`);
  }
  // Some tools answer only with data in a shape of their own. It is given as it is.
  if (parts.length === 0 && body.structuredContent !== undefined) parts.push(JSON.stringify(body.structuredContent));
  return { ok: body.isError !== true, text: parts.join("\n").trim() || (body.isError === true ? "The tool failed and did not say why." : "The tool finished and returned nothing.") };
}

/** The kind of one argument, from its JSON Schema: a type, a list of a type, or the few values it may take. */
function kindOf(raw: unknown, depth = 0): string {
  if (typeof raw !== "object" || raw === null) return "any";
  const schema = raw as Record<string, unknown>;
  const choices = schema["enum"];
  if (Array.isArray(choices) && choices.length > 0 && choices.length <= 8 && choices.every((choice) => typeof choice === "string" || typeof choice === "number")) {
    return choices.map((choice) => JSON.stringify(choice).slice(0, 30)).join("|");
  }
  const type = Array.isArray(schema["type"]) ? schema["type"].find((one) => one !== "null") : schema["type"];
  if (type === "array") return `${depth < 2 ? kindOf(schema["items"], depth + 1) : "any"}[]`;
  return typeof type === "string" && /^[a-z]{1,10}$/.test(type) ? type : "any";
}

/** A tool's arguments on one line, read from the JSON Schema its server gives: {"query": string, "limit"?: integer}. */
export function argsOf(schema: unknown): string {
  const given = typeof schema === "object" && schema !== null ? (schema as { properties?: unknown; required?: unknown }) : {};
  const all = typeof given.properties === "object" && given.properties !== null ? Object.entries(given.properties as Record<string, unknown>) : [];
  const required = new Set(Array.isArray(given.required) ? given.required : []);
  const shown = all.filter(([name]) => /^[A-Za-z0-9_.-]{1,60}$/.test(name)).slice(0, MOST_ARGS);
  const parts = shown.map(([name, raw]) => `"${name}"${required.has(name) ? "" : "?"}: ${kindOf(raw)}`);
  if (all.length > shown.length) parts.push("…");
  const line = `{${parts.join(", ")}}`;
  return line.length > ARGS_CHARS ? `${line.slice(0, ARGS_CHARS)}…` : line;
}

/** A value written out the same way whatever order its keys came in, so that the same tool always gets the same mark. */
function canonical(value: unknown, depth = 0): string {
  if (depth > 12 || typeof value !== "object" || value === null) return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item, depth + 1)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item, depth + 1)}`).join(",")}}`;
}

const markOf = (parts: unknown): string => createHash("sha256").update(canonical(parts)).digest("hex").slice(0, 16);

export class McpClient {
  private nextId = 1;
  private info: McpServerInfo | undefined;
  private connecting: Promise<McpServerInfo> | undefined;

  private constructor(private readonly transport: Transport) {}

  /** A server that is a program on this machine, spoken to over its standard streams. */
  static stdio(server: StdioServer): McpClient {
    return new McpClient(new StdioTransport(server));
  }

  /** A server at an address, spoken to over HTTP. */
  static http(server: HttpServer): McpClient {
    return new McpClient(new HttpTransport(server));
  }

  private async ask(method: string, params: unknown, ms: number, signal?: AbortSignal): Promise<Message> {
    const limit = AbortSignal.timeout(ms);
    const both = signal === undefined ? limit : AbortSignal.any([signal, limit]);
    try {
      return await this.transport.ask({ jsonrpc: "2.0", id: this.nextId++, method, ...(params === undefined ? {} : { params }) }, both);
    } catch (error) {
      if (limit.aborted && signal?.aborted !== true) throw new McpError(`The server took more than ${Math.round(ms / 1000)} seconds to answer.`);
      throw error;
    }
  }

  /** Open the conversation: agree on a version, and learn who the server is. Done once, however often it is asked. */
  connect(signal?: AbortSignal): Promise<McpServerInfo> {
    if (this.info !== undefined) return Promise.resolve(this.info);
    this.connecting ??= this.handshake(signal).catch((error: unknown) => {
      this.connecting = undefined;
      throw error;
    });
    return this.connecting;
  }

  private async handshake(signal?: AbortSignal): Promise<McpServerInfo> {
    const answer = await this.ask("initialize", { protocolVersion: MCP_VERSION, capabilities: {}, clientInfo: { name: "ensemble", version: "1" } }, CONNECT_MS, signal);
    if (answer.error !== undefined) throw failure(answer, "start a conversation");
    const result = (answer.result ?? {}) as { protocolVersion?: unknown; serverInfo?: { name?: unknown; version?: unknown } };
    const protocol = text(result.protocolVersion);
    if (!MCP_VERSIONS.includes(protocol)) {
      throw new McpError(`The server speaks version ${protocol.slice(0, 20) || "unknown"} of the protocol, which this app does not. It speaks ${MCP_VERSIONS.join(", ")}.`);
    }
    this.transport.agreed?.(protocol);
    await this.transport.tell({ jsonrpc: "2.0", method: "notifications/initialized" });
    this.info = { name: text(result.serverInfo?.name).slice(0, 80) || "unnamed", version: text(result.serverInfo?.version).slice(0, 40), protocol };
    return this.info;
  }

  /** Every tool the server offers, up to a limit, each cut to a length. */
  async listTools(signal?: AbortSignal): Promise<McpTool[]> {
    await this.connect(signal);
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20 && tools.length < MOST_TOOLS; page++) {
      const answer = await this.ask("tools/list", cursor === undefined ? {} : { cursor }, CONNECT_MS, signal);
      if (answer.error !== undefined) throw failure(answer, "list its tools");
      const result = (answer.result ?? {}) as { tools?: unknown; nextCursor?: unknown };
      for (const tool of Array.isArray(result.tools) ? (result.tools as Record<string, unknown>[]) : []) {
        const name = text(tool?.["name"]);
        // A name is used as it is in a request, so one that could not be written plainly is left out.
        if (!/^[A-Za-z0-9_.\-/]{1,120}$/.test(name) || tools.some((kept) => kept.name === name)) continue;
        const hints = typeof tool["annotations"] === "object" && tool["annotations"] !== null ? (tool["annotations"] as Record<string, unknown>) : {};
        const readOnly = typeof hints["readOnlyHint"] === "boolean" ? hints["readOnlyHint"] : undefined;
        tools.push({
          name,
          description: text(tool["description"]).replace(/\s+/g, " ").trim().slice(0, DESCRIPTION_CHARS),
          args: argsOf(tool["inputSchema"]),
          ...(readOnly === undefined ? {} : { readOnly }),
          // The mark is of everything the server said, not of the shortened form kept here.
          mark: markOf([name, tool["description"] ?? null, tool["inputSchema"] ?? null, readOnly ?? null]),
        });
        if (tools.length >= MOST_TOOLS) break;
      }
      cursor = typeof result.nextCursor === "string" && result.nextCursor !== "" ? result.nextCursor : undefined;
      if (cursor === undefined) break;
    }
    return tools;
  }

  /** Ask the server to run one of its tools. A tool that fails gives an answer that says so; only a broken conversation throws. */
  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpAnswer> {
    await this.connect(signal);
    const answer = await this.ask("tools/call", { name, arguments: args }, CALL_MS, signal);
    if (answer.error !== undefined) return { ok: false, text: `The server refused the call: ${text(answer.error.message).slice(0, 300) || "it did not say why"}` };
    return answerText(answer.result);
  }

  /** False once the server is known to be gone. A client that is not alive is of no further use: make another. */
  get alive(): boolean {
    return this.transport.alive;
  }

  close(): Promise<void> {
    return this.transport.close();
  }
}
