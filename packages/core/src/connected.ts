/**
 * The tools on servers the owner has connected, as an agent is handed them.
 *
 * An agent is shown each tool as the owner saw it when they let it be used: its name, what its server says it
 * does, and its arguments. Those words are the server's, so they are fenced as untrusted text like everything
 * else that comes from outside. An agent asks for a tool by its server and its name, and nothing here decides
 * what the tool does: the call goes to whoever holds the connections.
 *
 * A tool the owner marked as one to ask about is not run on an agent's word. The runner puts the call to the
 * owner first, with what would be sent, and runs it only on their yes.
 */
import type { ToolBox, ToolQuestion, ToolRequest, ToolResult } from "./tools.js";

/** One tool of a connected server, as the owner has seen and set it. */
export interface ConnectedTool {
  name: string;
  /** What its server says it does. Untrusted. */
  description: string;
  /** Its arguments on one line. Untrusted. */
  args: string;
  /** Whether the owner is asked each time before it runs. */
  asks: boolean;
}

export interface ConnectedServer {
  /** What it goes by in a request. */
  id: string;
  /** What the owner calls it. */
  name: string;
  tools: readonly ConnectedTool[];
}

/** Runs one tool on one server and gives back what it said. Whoever holds the connections supplies it. */
export type ToolCaller = (server: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<{ ok: boolean; text: string }>;

/** How much of a tool's answer an agent is shown. */
const ANSWER_CHARS = 12_000;
/** The most that can be sent to a tool the owner is asked about. They are shown all of it, so it has to be short enough to read. */
export const QUESTION_CHARS = 4_000;

const fence = (body: string): string => `<untrusted>\n${body.replaceAll("</untrusted>", "<\\/untrusted>")}\n</untrusted>`;
const fail = (output: string): ToolResult => ({ ok: false, output });

/** How much of one tool's description an agent is shown, and how long the whole catalogue may be in a prompt. */
const DESCRIPTION_CHARS = 280;
export const CATALOGUE_CHARS = 24_000;

/**
 * The catalogue an agent is shown: every server it was given and every tool on it, in the servers' own words.
 * It goes into every prompt of whoever holds it, so it is kept to a length: a description is cut short, and
 * once the catalogue is long the tools that are left are listed by their names and arguments alone.
 */
export function describeServers(servers: readonly ConnectedServer[], most = CATALOGUE_CHARS): string {
  let used = 0;
  let brief = 0;
  const parts = servers.map((server) => {
    const head = `Server "${server.id}"${server.name === server.id ? "" : ` (${server.name})`}:`;
    used += head.length;
    const tools = server.tools.map((tool) => {
      const says = tool.description.length > DESCRIPTION_CHARS ? `${tool.description.slice(0, DESCRIPTION_CHARS)}…` : tool.description;
      const short = `- ${tool.name} ${tool.args}${tool.asks ? " (the owner is asked first)" : ""}`;
      const full = says === "" ? short : `${short}: ${says}`;
      const line = used + full.length <= most ? full : short;
      if (line !== full) brief += 1;
      used += line.length;
      return line;
    });
    return `${head}\n${tools.join("\n")}`;
  });
  return `${parts.join("\n\n")}${brief === 0 ? "" : `\n\n(${brief} of these tools are listed without what they do, to keep this short.)`}`;
}

export class ConnectedTools implements ToolBox {
  readonly needs = ["outside.use"] as const;
  readonly about: NonNullable<ToolBox["about"]>;
  private readonly given: () => readonly ConnectedServer[];

  /**
   * `servers` may be a function, asked each time: what the owner changes while work is going on then holds from
   * that moment. A tool they switch off is gone from the next prompt, and one they want to be asked about is asked about.
   */
  constructor(
    servers: readonly ConnectedServer[] | (() => readonly ConnectedServer[]),
    private readonly call: ToolCaller,
  ) {
    this.given = typeof servers === "function" ? servers : () => servers;
    const first = this.given()[0];
    const sample = `{"tool": "mcp", "server": "${first?.id ?? "server"}", "name": "${first?.tools[0]?.name ?? "tool_name"}", "arguments": {}}`;
    this.about = {
      heading: "Using the connected tools",
      invite: "You can use the tools the owner has connected before you answer.",
      example: `{"use_tools": [${sample}]}`,
      where: "through the tools the owner has connected",
      sample,
    };
  }

  handles(tool: ToolRequest["tool"]): boolean {
    return tool === "mcp";
  }

  describe(): string {
    return (
      `- {"tool": "mcp", "server": "server-name", "name": "tool_name", "arguments": {...}} runs one tool on a server the owner has connected and returns what it said. ` +
      `Give the arguments the tool lists; one marked with a question mark may be left out. A tool marked "the owner is asked first" changes something outside the project: ` +
      `the owner sees what you would send and may say no, so ask for it only when the job needs it. The servers and their tools, in the servers' own words:\n` +
      fence(describeServers(this.servers) || "No server is connected for you at the moment.")
    );
  }

  private get servers(): readonly ConnectedServer[] {
    return this.given();
  }

  private find(request: ToolRequest): { server: ConnectedServer; tool: ConnectedTool } | string {
    if (request.tool !== "mcp") return `${request.tool} is not a connected tool`;
    const server = this.servers.find((one) => one.id === request.server);
    if (server === undefined) return `There is no connected server called "${request.server}". The servers are: ${this.servers.map((one) => one.id).join(", ") || "none"}.`;
    const tool = server.tools.find((one) => one.name === request.name);
    if (tool === undefined) return `The server "${server.id}" has no tool called "${request.name}" that you may use. Its tools are: ${server.tools.map((one) => one.name).join(", ")}.`;
    return { server, tool };
  }

  /** What the owner is asked before a request is run, for a tool they marked as one to ask about. */
  asks(request: ToolRequest): ToolQuestion | undefined {
    const found = this.find(request);
    if (typeof found === "string" || !found.tool.asks || request.tool !== "mcp") return undefined;
    const sent = JSON.stringify(request.arguments ?? {}, null, 1);
    const question = { server: found.server.id, tool: found.tool.name };
    // The owner agrees to what they are shown. What cannot be shown whole is not put to them at all.
    if (sent.length > QUESTION_CHARS) {
      return { ...question, arguments: "", refused: `${found.tool.name} was not run: the owner is asked before it runs, and what you would send is too long to show them (${sent.length} characters; at most ${QUESTION_CHARS}). Send less.` };
    }
    return { ...question, arguments: sent };
  }

  async run(request: ToolRequest, signal?: AbortSignal): Promise<ToolResult> {
    const found = this.find(request);
    if (typeof found === "string") return fail(found);
    if (request.tool !== "mcp") return fail(`${request.tool} is not a connected tool`);
    try {
      const answer = await this.call(found.server.id, found.tool.name, request.arguments ?? {}, signal);
      const text = answer.text.length > ANSWER_CHARS ? `${answer.text.slice(0, ANSWER_CHARS)}\n[cut: the answer goes on]` : answer.text;
      return { ok: answer.ok, output: text };
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
  }
}
