/**
 * A stand-in for Discord, over real connections: the few routes of its API that the bot uses, and the gateway a
 * bot holds a line open to. It speaks the gateway's own protocol on a real WebSocket: hello, identify, ready,
 * heartbeats, resume, and the close codes Discord ends a line with. A test says what a person does there, and
 * reads what the bot did.
 */
import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";

export interface Person {
  id: string;
  username: string;
  global_name?: string;
  bot?: boolean;
}

/** A message as the stand-in holds it. */
export interface Posted {
  id: string;
  channel: string;
  content: string;
  /** The keys under it, each with what it says and what pressing it sends back, or the address it opens. */
  keys: { label: string; id?: string; url?: string; style: number }[];
  allowedMentions: unknown;
  flags: unknown;
  /** What it said each time it was changed, oldest first. */
  edits: string[];
}

export interface DiscordStandIn {
  /** Where the bot is pointed for the API. */
  api: string;
  /** The token of the bot this stand-in knows. */
  token: string;
  bot: Person;
  /** Every message the bot posted, oldest first, as it stands now. */
  posted: Posted[];
  /** Every request to the API, with the authorization it carried. */
  requests: { method: string; route: string; authorization: string | undefined }[];
  /** What the bot answered each press with: the kind of answer Discord's protocol names by number, and what it held. */
  answers: { interaction: string; type: number; data?: { content?: string; flags?: number } }[];
  /** How many times the bot was shown as typing. */
  typing: number;
  /** What each line the bot opened began with, oldest first. */
  lines: { kind: "identify" | "resume"; intents?: number; session?: string; seq?: number | null }[];
  /** How many heartbeats arrived. */
  beats: number;
  /** Whether a line is open and has been told it is ready. */
  ready(): boolean;
  /** Someone sends the bot a direct message. With `guild`, it is a message in a server's channel instead. */
  dm(from: Person, text: string, where?: { guild?: string }): void;
  /** Someone presses a key under a message. */
  press(from: Person, message: Posted, key: string): string;
  /** The direct message channel the bot has with someone. */
  channelOf(person: Person): string;
  /** End the line the way Discord does, with a close code. */
  drop(code: number): void;
  /** Tell the bot to take the line up again, or that its session is no good. */
  order(op: 7 | 9, resumable?: boolean): void;
  /** Stop answering heartbeats, as a line that has gone dead does. */
  mute(on: boolean): void;
  /** Answer the next requests to a route some other way, for as many times as said. */
  failing(route: RegExp, status: number, body: unknown, times?: number): void;
  close(): Promise<void>;
}

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function frame(opcode: number, payload: Buffer): Buffer {
  const head = payload.length < 126 ? Buffer.from([0x80 | opcode, payload.length]) : payload.length < 65_536 ? Buffer.from([0x80 | opcode, 126, payload.length >> 8, payload.length & 0xff]) : Buffer.concat([Buffer.from([0x80 | opcode, 127]), big(payload.length)]);
  return Buffer.concat([head, payload]);
}
function big(length: number): Buffer {
  const out = Buffer.alloc(8);
  out.writeBigUInt64BE(BigInt(length));
  return out;
}

export async function discordStandIn(options: { heartbeatMs?: number } = {}): Promise<DiscordStandIn> {
  const token = "MTIzNDU2Nzg5MDEyMzQ1Njc4.GabcDE.stand-in-token-that-opens-nothing-000";
  const bot: Person = { id: "900000000000000001", username: "Ensemble", bot: true };
  const posted: Posted[] = [];
  const requests: DiscordStandIn["requests"] = [];
  const answers: DiscordStandIn["answers"] = [];
  const lines: DiscordStandIn["lines"] = [];
  const failures: { route: RegExp; status: number; body: unknown; times: number }[] = [];
  let typing = 0;
  let beats = 0;
  let muted = false;
  let seq = 0;
  let next = 1000;
  let session: string | undefined;
  let isReady = false;
  let line: Duplex | undefined;
  const id = (): string => String(700000000000000000n + BigInt(next++));
  const channelOf = (person: Person): string => `8${person.id.slice(1)}`;

  const send = (socket: Duplex, payload: unknown): void => void socket.write(frame(1, Buffer.from(JSON.stringify(payload))));
  const dispatch = (type: string, data: unknown): void => {
    if (line === undefined) throw new Error("the bot has no line open");
    send(line, { op: 0, t: type, s: ++seq, d: data });
  };
  const end = (socket: Duplex, code: number): void => {
    const body = Buffer.alloc(2);
    body.writeUInt16BE(code);
    socket.write(frame(8, body));
    socket.end();
    if (socket === line) {
      line = undefined;
      isReady = false;
    }
  };

  const server = http.createServer((req, res) => {
    const route = (req.url ?? "").replace(/^\/api\/v10/, "");
    const authorization = req.headers.authorization;
    requests.push({ method: req.method ?? "", route, authorization });
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = chunks.length > 0 ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>) : {};
      const answer = (status: number, value?: unknown): void => {
        res.writeHead(status, value === undefined ? {} : { "content-type": "application/json" });
        res.end(value === undefined ? undefined : JSON.stringify(value));
      };
      const failure = failures.find((one) => one.times > 0 && one.route.test(`${req.method} ${route}`));
      if (failure !== undefined) {
        failure.times -= 1;
        return answer(failure.status, failure.body);
      }
      // An answer to a press carries its own token in its address, and nothing else.
      const pressed = /^\/interactions\/(\d+)\/[^/]+\/callback$/.exec(route);
      if (req.method === "POST" && pressed !== null) {
        answers.push({ interaction: pressed[1] ?? "", type: Number(body["type"]), ...(body["data"] === undefined ? {} : { data: body["data"] as { content?: string; flags?: number } }) });
        return answer(204);
      }
      if (authorization !== `Bot ${token}`) return answer(401, { message: "401: Unauthorized", code: 0 });
      if (req.method === "GET" && route === "/users/@me") return answer(200, bot);
      if (req.method === "GET" && route === "/gateway/bot") return answer(200, { url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/gateway`, shards: 1 });
      const inChannel = /^\/channels\/(\d+)\/(messages|typing)(?:\/(\d+))?$/.exec(route);
      if (inChannel !== null && inChannel[2] === "typing" && req.method === "POST") {
        typing += 1;
        return answer(204);
      }
      const keysOf = (components: unknown): Posted["keys"] =>
        (Array.isArray(components) ? components : []).flatMap((row: { components?: unknown[] }) =>
          (row.components ?? []).map((key) => {
            const one = key as { label?: string; custom_id?: string; url?: string; style?: number };
            return { label: one.label ?? "", style: one.style ?? 0, ...(one.custom_id === undefined ? {} : { id: one.custom_id }), ...(one.url === undefined ? {} : { url: one.url }) };
          }),
        );
      if (inChannel !== null && inChannel[2] === "messages" && inChannel[3] === undefined && req.method === "POST") {
        const content = String(body["content"] ?? "");
        // As Discord does: a message over its length is turned down, whoever sends it.
        if (content.length > 2000 || content.length === 0) return answer(400, { message: "Invalid Form Body", code: 50035 });
        const made: Posted = { id: id(), channel: inChannel[1] ?? "", content, keys: keysOf(body["components"]), allowedMentions: body["allowed_mentions"], flags: body["flags"], edits: [] };
        posted.push(made);
        return answer(200, { id: made.id, channel_id: made.channel, content });
      }
      if (inChannel !== null && inChannel[2] === "messages" && inChannel[3] !== undefined && req.method === "PATCH") {
        const found = posted.find((one) => one.id === inChannel[3]);
        if (found === undefined) return answer(404, { message: "Unknown Message", code: 10008 });
        found.edits.push(found.content);
        if (typeof body["content"] === "string") found.content = body["content"];
        if (body["components"] !== undefined) found.keys = keysOf(body["components"]);
        return answer(200, { id: found.id, channel_id: found.channel, content: found.content });
      }
      return answer(404, { message: "404: Not Found", code: 0 });
    });
  });

  server.on("upgrade", (req, socket: Duplex) => {
    const key = req.headers["sec-websocket-key"];
    if (typeof key !== "string" || !(req.url ?? "").startsWith("/gateway/")) return void socket.destroy();
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash("sha1").update(key + GUID).digest("base64")}\r\n\r\n`);
    socket.on("error", () => undefined);
    // A new line takes the place of the old one, as it does at Discord.
    line = socket;
    isReady = false;
    send(socket, { op: 10, d: { heartbeat_interval: options.heartbeatMs ?? 45_000 } });
    let held = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      held = Buffer.concat([held, chunk]);
      for (;;) {
        if (held.length < 2) return;
        const opcode = (held[0] ?? 0) & 0x0f;
        const masked = ((held[1] ?? 0) & 0x80) !== 0;
        let length = (held[1] ?? 0) & 0x7f;
        let at = 2;
        if (length === 126) {
          if (held.length < 4) return;
          length = held.readUInt16BE(2);
          at = 4;
        } else if (length === 127) {
          if (held.length < 10) return;
          length = Number(held.readBigUInt64BE(2));
          at = 10;
        }
        const mask = masked ? held.subarray(at, at + 4) : undefined;
        if (masked) at += 4;
        if (held.length < at + length) return;
        const payload = Buffer.from(held.subarray(at, at + length));
        if (mask !== undefined) for (let i = 0; i < payload.length; i++) payload[i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
        held = held.subarray(at + length);
        if (opcode === 8) {
          // The bot hung up. The line is closed in answer.
          socket.write(frame(8, payload.subarray(0, 2)));
          socket.end();
          if (socket === line) {
            line = undefined;
            isReady = false;
          }
          return;
        }
        if (opcode === 9) socket.write(frame(10, payload));
        if (opcode !== 1) continue;
        const said = JSON.parse(payload.toString("utf8")) as { op: number; d: unknown };
        if (said.op === 1) {
          beats += 1;
          if (!muted) send(socket, { op: 11 });
        } else if (said.op === 2) {
          const given = said.d as { token?: string; intents?: number };
          lines.push({ kind: "identify", ...(given.intents === undefined ? {} : { intents: given.intents }) });
          if (given.token !== token) {
            end(socket, 4004);
            return;
          }
          session = `session-${next++}`;
          seq = 0;
          isReady = true;
          send(socket, { op: 0, t: "READY", s: ++seq, d: { v: 10, session_id: session, resume_gateway_url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/gateway`, user: bot, application: { id: bot.id } } });
        } else if (said.op === 6) {
          const given = said.d as { token?: string; session_id?: string; seq?: number | null };
          lines.push({ kind: "resume", ...(given.session_id === undefined ? {} : { session: given.session_id }), seq: given.seq ?? null });
          if (given.token !== token || given.session_id !== session) send(socket, { op: 9, d: false });
          else {
            isReady = true;
            send(socket, { op: 0, t: "RESUMED", s: ++seq, d: {} });
          }
        }
      }
    });
    socket.on("close", () => {
      if (socket === line) {
        line = undefined;
        isReady = false;
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    api: `http://127.0.0.1:${port}/api/v10`,
    token,
    bot,
    posted,
    requests,
    answers,
    lines,
    get typing() {
      return typing;
    },
    get beats() {
      return beats;
    },
    ready: () => isReady,
    channelOf,
    dm(from, text, where = {}) {
      dispatch("MESSAGE_CREATE", { id: id(), channel_id: where.guild === undefined ? channelOf(from) : "600000000000000001", author: from, content: text, ...(where.guild === undefined ? {} : { guild_id: where.guild }) });
    },
    press(from, message, key) {
      const made = id();
      dispatch("INTERACTION_CREATE", { id: made, application_id: bot.id, type: 3, token: `press-token-${made}`, channel_id: message.channel, user: from, message: { id: message.id, content: message.content }, data: { custom_id: key, component_type: 2 } });
      return made;
    },
    drop(code) {
      if (line !== undefined) end(line, code);
    },
    order(op, resumable = false) {
      if (line === undefined) throw new Error("the bot has no line open");
      send(line, op === 7 ? { op: 7, d: null } : { op: 9, d: resumable });
    },
    mute(on) {
      muted = on;
    },
    failing(route, status, body, times = 1) {
      failures.push({ route, status, body, times });
    },
    close: () =>
      new Promise<void>((resolve) => {
        line?.destroy();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
