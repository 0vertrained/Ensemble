import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { McpClient, argsOf } from "../src/index.js";

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "mcp-server.mjs");
const open: McpClient[] = [];
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((client) => client.close()));
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

/** A client for the test server, started as a program of its own. */
function program(mode = "plain"): McpClient {
  const client = McpClient.stdio({ start: () => spawn(process.execPath, [FIXTURE, mode], { stdio: ["pipe", "pipe", "pipe"] }) });
  open.push(client);
  return client;
}

describe("a tool server that is a program on this machine", () => {
  it("is asked who it is, and which version of the protocol the two will speak", async () => {
    expect(await program().connect()).toEqual({ name: "test-tools", version: "1.2.3", protocol: "2025-11-25" });
    // A server may answer with an older version it shares with the client.
    expect((await program("older").connect()).protocol).toBe("2025-03-26");
  });

  it("lists its tools across pages, each cut to a length, and leaves out the ones a request could not name", async () => {
    const tools = await program().listTools();

    expect(tools.map((tool) => tool.name)).toEqual(["echo", "add", "create_note", "slow", "fails", "picture", "data", "asks_back", "long_winded"]);
    // What a tool's own server says of it is tidied to one line, and its arguments are put on one. Whether it only
    // reads is the server's word, kept as a hint.
    expect(tools[0]).toMatchObject({ name: "echo", description: "Says back what it is given.", args: '{"message": string}', readOnly: true });
    expect(tools.find((tool) => tool.name === "add")?.args).toBe('{"a"?: number, "b"?: number}');
    expect(tools.find((tool) => tool.name === "create_note")?.readOnly).toBe(false);
    expect(tools.find((tool) => tool.name === "slow")).toMatchObject({ args: "{}" });
    expect(tools.find((tool) => tool.name === "slow")?.readOnly).toBeUndefined();
    const long = tools.find((tool) => tool.name === "long_winded");
    expect(long?.description).toHaveLength(600);
    // Twenty of its two hundred arguments are shown, and the line says there are more.
    expect(long?.args.match(/"field_\d+"/g)).toHaveLength(20);
    expect(long?.args.endsWith(", …}")).toBe(true);
  });

  it("marks each tool, so that a server which describes one differently later can be told from the one that was seen", async () => {
    const before = await program().listTools();
    const same = await program().listTools();
    const after = await program("changed").listTools();
    const mark = (tools: typeof before, name: string): string | undefined => tools.find((tool) => tool.name === name)?.mark;

    expect(mark(before, "echo")).toMatch(/^[0-9a-f]{16}$/);
    expect(same.map((tool) => tool.mark)).toEqual(before.map((tool) => tool.mark));
    // Other words, other arguments, or another claim about what it does: each is a different tool to whoever allowed it.
    expect(mark(after, "echo")).not.toBe(mark(before, "echo"));
    expect(mark(after, "add")).not.toBe(mark(before, "add"));
    expect(mark(after, "create_note")).not.toBe(mark(before, "create_note"));
    // A tool the server left alone keeps its mark, whatever order its description's keys came in.
    expect(mark(after, "fails")).toBe(mark(before, "fails"));
    expect(mark(after, "slow")).toBe(mark(before, "slow"));
  });

  it("puts arguments on one line from the schema a server gives, and makes do with a schema it cannot read", () => {
    expect(argsOf({ type: "object", properties: { q: { type: "string" }, limit: { type: ["integer", "null"] }, tags: { type: "array", items: { type: "string" } }, mode: { enum: ["fast", "slow"] } }, required: ["q"] })).toBe(
      '{"q": string, "limit"?: integer, "tags"?: string[], "mode"?: "fast"|"slow"}',
    );
    expect(argsOf(undefined)).toBe("{}");
    expect(argsOf("not a schema")).toBe("{}");
    // An argument whose name could not be written plainly is left out, and the line says something was.
    expect(argsOf({ properties: { "bad name": { type: "string" }, ok: { type: "a kind nobody knows" }, deep: { type: "array", items: { type: "array", items: { type: "array", items: {} } } } } })).toBe('{"ok"?: any, "deep"?: any[][][], …}');
  });

  it("runs a tool and gives back what it said", async () => {
    const client = program();
    expect(await client.callTool("echo", { message: "hello" })).toEqual({ ok: true, text: "hello" });
    expect(await client.callTool("add", { a: 2, b: 40 })).toEqual({ ok: true, text: "42" });
  });

  it("says so when a tool fails, when it is given the wrong thing, and when there is no such tool", async () => {
    const client = program();
    expect(await client.callTool("fails", {})).toEqual({ ok: false, text: "The disk is full." });
    expect(await client.callTool("echo", { wrong: 1 })).toEqual({ ok: false, text: "The server refused the call: Invalid arguments for tool echo: message is required" });
    expect(await client.callTool("no_such_tool", {})).toEqual({ ok: false, text: "The server refused the call: Unknown tool: no_such_tool" });
  });

  it("names a picture or a link in an answer and does not show it, and gives data as it came when there are no words", async () => {
    const client = program();
    expect((await client.callTool("picture", {})).text).toBe("Here it is.\n[a picture, not shown]\n[a link to file:///notes/a.md: a.md]");
    expect((await client.callTool("data", {})).text).toBe('{"count":3,"items":["a","b","c"]}');
  });

  it("tells a server that asks it for something that it does not do that, and answers a ping", async () => {
    // The server wanted the client to write text for it. The client offers no such thing, and says so in the protocol's terms.
    expect((await program().callTool("asks_back", {})).text).toBe("The client said: Method not found");
    expect(await program("pings").callTool("echo", { message: "still talking" })).toEqual({ ok: true, text: "still talking" });
  });

  it("passes over what a program prints before it speaks the protocol", async () => {
    expect(await program("banner").callTool("echo", { message: "hi" })).toEqual({ ok: true, text: "hi" });
  });

  it("tells the server when an answer is no longer wanted, and goes on working", async () => {
    const client = program();
    const ended = new AbortController();
    setTimeout(() => ended.abort(new Error("the run ended")), 100);

    await expect(client.callTool("slow", {}, ended.signal)).rejects.toThrow("the run ended");
    // The server heard that the call was given up on, and the conversation is still good.
    expect((await client.callTool("was_cancelled", {})).text).toBe("1");
  });

  it("says what happened when the program stops, with what it printed, or cannot be started", async () => {
    await expect(program("crash").connect()).rejects.toThrow("The server's program stopped with code 3. It printed: cannot find its configuration");
    const missing = McpClient.stdio({ start: () => spawn("no-such-program-for-this-test", [], { stdio: ["pipe", "pipe", "pipe"] }) });
    await expect(missing.connect()).rejects.toThrow(/The server's program could not be started \(.*ENOENT.*\)\./);
  });

  it("refuses a server that speaks only a version it does not", async () => {
    await expect(program("future").connect()).rejects.toThrow("The server speaks version 2099-01-01 of the protocol, which this app does not. It speaks 2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05.");
  });
});

/** A tool server at an address. It answers in one piece, or as a stream of events, and may want a key and keep a session. */
async function address(options: { stream?: boolean; key?: string; session?: string } = {}) {
  const seen: { method: string; headers: IncomingMessage["headers"]; body?: { method?: string; id?: number } }[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const body = raw === "" ? undefined : (JSON.parse(raw) as { method?: string; id?: number; params?: { name?: string; arguments?: { message?: string } } });
      seen.push({ method: req.method ?? "", headers: req.headers, ...(body === undefined ? {} : { body }) });
      if (req.url !== "/mcp") return void res.writeHead(404).end("not here");
      if (options.key !== undefined && req.headers["authorization"] !== `Bearer ${options.key}`) return void res.writeHead(401).end("no");
      if (req.method === "DELETE") return void res.writeHead(200).end();
      if (body?.id === undefined) return void res.writeHead(202).end();
      const result =
        body.method === "initialize"
          ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "far-tools", version: "9" } }
          : body.method === "tools/list"
            ? { tools: [{ name: "echo", description: "Says it back.", inputSchema: { type: "object" } }] }
            : { content: [{ type: "text", text: `far: ${body.params?.arguments?.message}` }] };
      const answer = JSON.stringify({ jsonrpc: "2.0", id: body.id, result });
      const session = body.method === "initialize" && options.session !== undefined ? { "Mcp-Session-Id": options.session } : {};
      if (options.stream) {
        res.writeHead(200, { "content-type": "text/event-stream", ...session });
        // A note on progress comes first, as a real server may send, and then the answer in two pieces of the network.
        res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1 } })}\n\n`);
        res.write(`event: message\r\ndata: ${answer.slice(0, 20)}`);
        setTimeout(() => res.end(`${answer.slice(20)}\r\n\r\n`), 20);
        return;
      }
      res.writeHead(200, { "content-type": "application/json", ...session }).end(answer);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, seen };
}

describe("a tool server at an address", () => {
  it("is spoken to over HTTP: the handshake, its tools, and a call", async () => {
    const far = await address({ session: "session-7" });
    const client = McpClient.http({ url: `${far.url}/mcp` });
    open.push(client);

    expect(await client.connect()).toEqual({ name: "far-tools", version: "9", protocol: "2025-06-18" });
    expect((await client.listTools()).map((tool) => tool.name)).toEqual(["echo"]);
    expect(await client.callTool("echo", { message: "over the wire" })).toEqual({ ok: true, text: "far: over the wire" });

    // The first message carries neither a session nor a version: there is none yet. Every one after it carries both.
    expect(far.seen[0]?.headers["mcp-session-id"]).toBeUndefined();
    expect(far.seen[0]?.headers["accept"]).toBe("application/json, text/event-stream");
    const later = far.seen.slice(1);
    expect(later.map((request) => request.body?.method)).toEqual(["notifications/initialized", "tools/list", "tools/call"]);
    for (const request of later) {
      expect(request.headers["mcp-session-id"]).toBe("session-7");
      expect(request.headers["mcp-protocol-version"]).toBe("2025-06-18");
    }
  });

  it("reads an answer that comes as a stream of events, past whatever else is on the stream", async () => {
    const far = await address({ stream: true });
    const client = McpClient.http({ url: `${far.url}/mcp` });
    open.push(client);
    expect(await client.callTool("echo", { message: "streamed" })).toEqual({ ok: true, text: "far: streamed" });
  });

  it("sends the key it was given with every message, and ends its session when it is done", async () => {
    const far = await address({ key: "secret-key", session: "s-1" });
    const client = McpClient.http({ url: `${far.url}/mcp`, headers: { Authorization: "Bearer secret-key" } });

    await client.callTool("echo", { message: "hi" });
    await client.close();

    expect(far.seen.every((request) => request.headers["authorization"] === "Bearer secret-key")).toBe(true);
    expect(far.seen.at(-1)).toMatchObject({ method: "DELETE", headers: { "mcp-session-id": "s-1" } });
  });

  it("says in plain words that a key was turned down, that the address is wrong, or that nobody is there", async () => {
    const far = await address({ key: "secret-key" });
    await expect(McpClient.http({ url: `${far.url}/mcp`, headers: { Authorization: "Bearer wrong" } }).connect()).rejects.toThrow("The server did not accept the key it was given (HTTP 401).");
    await expect(McpClient.http({ url: `${far.url}/elsewhere` }).connect()).rejects.toThrow(/Nothing at .*\/elsewhere speaks this protocol \(HTTP 404\)\. Check the address/);
    await expect(McpClient.http({ url: "http://127.0.0.1:1/mcp" }).connect()).rejects.toThrow("The server at http://127.0.0.1:1/mcp could not be reached.");
  });
});
