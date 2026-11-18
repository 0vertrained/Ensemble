/**
 * What an agent can do to look at an existing repository: list files, read
 * one, and search for text. All three are read-only and go through the
 * workspace, so a path from a model cannot leave it.
 *
 * Requests are plain JSON in the model's reply, not a vendor's tool-calling
 * API, so the same protocol works with any model that can write JSON.
 */
import { z } from "zod";
import { isSafeRelativePath } from "./artifacts.js";
import type { Capability } from "./roles.js";
import { webAddress, type Web } from "./web.js";
import type { Wiki } from "./wiki.js";
import { isIgnoredPath, isSensitivePath, type Workspace } from "./workspace.js";

/** Most requests one reply may carry. */
export const MAX_REQUESTS_PER_LOOKUP = 4;

const LIST_LIMIT = 300;
const READ_LINE_LIMIT = 400;
const READ_CHAR_LIMIT = 24_000;
const LINE_CHAR_LIMIT = 1_000;
const SEARCH_MATCH_LIMIT = 60;
const SEARCH_PER_FILE_LIMIT = 10;
const SEARCH_LINE_CHARS = 200;

export const ToolRequest = z.discriminatedUnion("tool", [
  z.object({ tool: z.literal("list_files"), dir: z.string().optional() }),
  z.object({
    tool: z.literal("read_file"),
    path: z.string(),
    startLine: z.int().min(1).optional(),
    endLine: z.int().min(1).optional(),
  }),
  z.object({
    tool: z.literal("search"),
    query: z.string().min(2).max(200),
    dir: z.string().optional(),
    caseSensitive: z.boolean().optional(),
  }),
  /** The team's wiki: find the passages that answer a question, or open a page by name. */
  z.object({ tool: z.literal("wiki_search"), query: z.string().min(2).max(300) }),
  z.object({ tool: z.literal("wiki_read"), page: z.string().min(1).max(120) }),
  /** The web, where the owner has let the team use it: a search, and one page read as text. */
  z.object({ tool: z.literal("web_search"), query: z.string().min(2).max(300) }),
  z.object({ tool: z.literal("web_read"), url: z.string().min(4).max(2000) }),
  /** A command, run at the agent's desk: a copy of the project, shut in the sandbox. */
  z.object({ tool: z.literal("run"), command: z.string().min(1).max(2000) }),
  /** A tool on a server the owner has connected: which server, which of its tools, and what to give it. */
  z.object({ tool: z.literal("mcp"), server: z.string().min(1).max(40), name: z.string().min(1).max(120), arguments: z.record(z.string(), z.unknown()).optional() }),
]);
export type ToolRequest = z.infer<typeof ToolRequest>;

/** The reply an agent sends when it wants to look before it answers. */
export const Lookup = z.object({ use_tools: z.array(ToolRequest).min(1).max(MAX_REQUESTS_PER_LOOKUP) });

export interface ToolResult {
  ok: boolean;
  output: string;
  /** The addresses of the pages a search gave back. Kept in the run's log, so that it says what was found and not only what was asked. */
  found?: readonly string[];
}

/**
 * What the owner is asked before a request is run: which tool, on which server, and exactly what would be sent
 * to it. With `refused`, the request cannot be put to them at all, and that is what its author is told.
 */
export interface ToolQuestion {
  server: string;
  tool: string;
  arguments: string;
  refused?: string;
}

export interface ToolBox {
  /** How to ask for each tool, written for the model. */
  describe(): string;
  /** Run one request. The signal ends when the run does, for a tool that can be a long time answering. */
  run(request: ToolRequest, signal?: AbortSignal): Promise<ToolResult>;
  /**
   * What the owner has to be asked before this request is run, for a tool that changes something outside the
   * project. Undefined for a request that may simply be run. Whoever runs requests asks, and runs it on a yes.
   */
  asks?(request: ToolRequest): ToolQuestion | undefined;
  /** Whether this box is the one a request is for. Left out, it takes every request. */
  handles?(tool: ToolRequest["tool"]): boolean;
  /**
   * How the prompt introduces these tools. Left out, they are introduced as a look at the repository. `where`
   * and `sample` are what several boxes handed over together are introduced with: where this one looks, as it
   * follows "You can look", and one request to it.
   */
  about?: { heading: string; invite: string; example: string; where?: string; sample?: string } | undefined;
  /** What a role must be allowed to do to be handed these tools. Left out, it must be allowed to read the repository. */
  needs?: readonly Capability[];
}

/** The thing a request points at, for the run log. */
export function toolTarget(request: ToolRequest): string {
  switch (request.tool) {
    case "list_files":
      return request.dir ?? ".";
    case "read_file":
      return request.path;
    case "search":
    case "wiki_search":
    case "web_search":
      return request.query;
    case "wiki_read":
      return request.page;
    case "web_read":
      return request.url;
    case "run":
      return request.command;
    case "mcp":
      return `${request.server}.${request.name}`;
  }
}

export interface RepoToolsOptions {
  /**
   * Returns why a file is off limits to this agent, or undefined when it may
   * be read. QA uses this to stay blind to the code it is testing.
   */
  hidden?: (path: string) => string | undefined;
}

const fail = (output: string): ToolResult => ({ ok: false, output });

/**
 * Models write "./src/" as often as "src". Accept both; reject anything that
 * could leave the workspace. Undefined means the repository root, null means
 * the path is not allowed.
 */
export function normalizeRepoPath(raw: string | undefined): string | undefined | null {
  return normalize(raw);
}

function normalize(raw: string | undefined): string | undefined | null {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim().replace(/^(\.\/)+/, "").replace(/\/+$/, "");
  if (trimmed === "" || trimmed === ".") return undefined;
  return isSafeRelativePath(trimmed) ? trimmed : null;
}

export class RepoTools implements ToolBox {
  constructor(
    private readonly workspace: Workspace,
    private readonly options: RepoToolsOptions = {},
  ) {}

  readonly needs = ["repo.read"] as const;

  handles(tool: ToolRequest["tool"]): boolean {
    return tool === "list_files" || tool === "read_file" || tool === "search";
  }

  describe(): string {
    return [
      `- {"tool": "list_files", "dir": "src"} lists the files under a directory. Leave dir out for the whole repository.`,
      `- {"tool": "read_file", "path": "src/app.js", "startLine": 1, "endLine": 200} returns a file with line ` +
        `numbers. Leave the line numbers out to start from the top; at most ${READ_LINE_LIMIT} lines come back at a time.`,
      `- {"tool": "search", "query": "exact text", "dir": "src"} finds the lines that contain the text. It is not a ` +
        `pattern; dir is optional.`,
    ].join("\n");
  }

  async run(request: ToolRequest): Promise<ToolResult> {
    try {
      switch (request.tool) {
        case "list_files":
          return await this.listFiles(request.dir);
        case "read_file":
          return await this.readFile(request.path, request.startLine, request.endLine);
        case "search":
          return await this.search(request.query, request.dir, request.caseSensitive ?? false);
        default:
          return fail(`${request.tool} is not a way of looking at the repository`);
      }
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
  }

  /** Why this agent may not read the file, or undefined when it may. */
  private blocked(path: string): string | undefined {
    if (isIgnoredPath(path)) return `${path} is not part of the source tree`;
    if (isSensitivePath(path)) return `${path} may hold secrets, so no agent is shown it`;
    return this.options.hidden?.(path);
  }

  private async under(dir: string | undefined): Promise<string[]> {
    const all = await this.workspace.list(20_000);
    return dir === undefined ? all : all.filter((p) => p.startsWith(`${dir}/`));
  }

  private async listFiles(rawDir: string | undefined): Promise<ToolResult> {
    const dir = normalize(rawDir);
    if (dir === null) return fail(`${rawDir} is not a path inside the repository`);
    const files = await this.under(dir);
    const where = dir ?? "the repository";
    if (files.length === 0) return fail(`no files under ${where}`);
    if (files.length <= LIST_LIMIT) return { ok: true, output: `${files.length} file(s) under ${where}:\n${files.join("\n")}` };

    // Too many to list: show one level, with a count for each directory, so the next request can narrow down.
    const prefix = dir === undefined ? "" : `${dir}/`;
    const here: string[] = [];
    const below = new Map<string, number>();
    for (const file of files) {
      const rest = file.slice(prefix.length);
      const slash = rest.indexOf("/");
      if (slash === -1) here.push(file);
      else {
        const child = `${prefix}${rest.slice(0, slash)}/`;
        below.set(child, (below.get(child) ?? 0) + 1);
      }
    }
    const lines = [...[...below].map(([child, count]) => `${child} (${count} files)`), ...here.slice(0, LIST_LIMIT)];
    return {
      ok: true,
      output: `${files.length} files under ${where}, too many to list. Directories and the files directly in it:\n${lines.join("\n")}`,
    };
  }

  private async readFile(rawPath: string, startLine?: number, endLine?: number): Promise<ToolResult> {
    const path = normalize(rawPath);
    if (path === undefined || path === null) return fail(`${rawPath} is not a path inside the repository`);
    const blocked = this.blocked(path);
    if (blocked !== undefined) return fail(blocked);
    const read = await this.workspace.readText(path);
    if ("skipped" in read) {
      if (read.skipped === "missing") return fail(`${path} does not exist. Use list_files to see what does.`);
      return fail(read.skipped === "binary" ? `${path} is a binary file` : `${path} is too large to show`);
    }

    const lines = read.text.split("\n");
    if (lines.at(-1) === "") lines.pop();
    if (lines.length === 0) return { ok: true, output: `${path} is empty` };
    const first = Math.min(startLine ?? 1, Math.max(lines.length, 1));
    const wanted = Math.min(endLine ?? lines.length, lines.length, first + READ_LINE_LIMIT - 1);
    const width = String(wanted).length;
    const shown: string[] = [];
    let chars = 0;
    let last = first - 1;
    for (let n = first; n <= wanted; n++) {
      const raw = lines[n - 1] ?? "";
      const text = raw.length > LINE_CHAR_LIMIT ? `${raw.slice(0, LINE_CHAR_LIMIT)} [line cut]` : raw;
      if (chars + text.length > READ_CHAR_LIMIT && shown.length > 0) break;
      shown.push(`${String(n).padStart(width)} | ${text}`);
      chars += text.length;
      last = n;
    }
    const header = `${path}, lines ${first}-${last} of ${lines.length}`;
    const more = last < lines.length ? `\n(${lines.length - last} more lines. Ask again with startLine ${last + 1} to see them.)` : "";
    return { ok: true, output: `${header}\n${shown.join("\n")}${more}` };
  }

  /**
   * Plain text search. A model-written regular expression would run inside
   * this process, where one bad pattern can stall the whole run, so patterns
   * are not offered.
   */
  private async search(query: string, rawDir: string | undefined, caseSensitive: boolean): Promise<ToolResult> {
    const dir = normalize(rawDir);
    if (dir === null) return fail(`${rawDir} is not a path inside the repository`);
    const needle = caseSensitive ? query : query.toLowerCase();
    const matches: string[] = [];
    let filesWithMatches = 0;
    let capped = false;

    for (const path of await this.under(dir)) {
      if (this.blocked(path) !== undefined) continue;
      const read = await this.workspace.readText(path);
      if ("skipped" in read) continue;
      if (!(caseSensitive ? read.text : read.text.toLowerCase()).includes(needle)) continue;
      filesWithMatches += 1;
      let inFile = 0;
      for (const [index, line] of read.text.split("\n").entries()) {
        if (!(caseSensitive ? line : line.toLowerCase()).includes(needle)) continue;
        if (inFile === SEARCH_PER_FILE_LIMIT) {
          matches.push(`${path}: more matches in this file`);
          break;
        }
        matches.push(`${path}:${index + 1}: ${line.trim().slice(0, SEARCH_LINE_CHARS)}`);
        inFile += 1;
      }
      if (matches.length >= SEARCH_MATCH_LIMIT) {
        capped = true;
        break;
      }
    }

    const where = dir === undefined ? "" : ` under ${dir}`;
    if (matches.length === 0) return { ok: true, output: `No line contains "${query}"${where}.` };
    const note = capped ? " Stopped at the limit; narrow the search with dir or a longer query." : "";
    return { ok: true, output: `"${query}"${where}: found in ${filesWithMatches} file(s).${note}\n${matches.join("\n")}` };
  }
}

const WIKI_PAGE_CHARS = 6_000;

/**
 * What an agent of the team can do to look in the wiki: find the passages that answer a question, and open a
 * page. Both only read. A role is handed the pages the harness found for the request; these are for the ones
 * it did not think to hand over.
 */
export class WikiLookup implements ToolBox {
  readonly needs = ["wiki.read"] as const;
  readonly about = {
    heading: "Looking in the team's wiki",
    invite: "You can look in the team's wiki before you answer.",
    example: `{"use_tools": [{"tool": "wiki_search", "query": "how the tests are run"}, {"tool": "wiki_read", "page": "page-name"}]}`,
    where: "in the team's wiki",
    sample: `{"tool": "wiki_search", "query": "how the tests are run"}`,
  };

  constructor(private readonly wiki: Pick<Wiki, "passages" | "read">) {}

  handles(tool: ToolRequest["tool"]): boolean {
    return tool === "wiki_search" || tool === "wiki_read";
  }

  describe(): string {
    return [
      `- {"tool": "wiki_search", "query": "what you want to know"} finds the passages of the team's wiki that answer a question. Ask in plain words; it need not use the page's own.`,
      `- {"tool": "wiki_read", "page": "page-name"} returns a wiki page whole. The name is the one in double brackets in the wiki's index.`,
    ].join("\n");
  }

  async run(request: ToolRequest): Promise<ToolResult> {
    try {
      if (request.tool === "wiki_search") {
        const hits = await this.wiki.passages(request.query, 5);
        if (hits.length === 0) return { ok: true, output: `Nothing in the wiki answers "${request.query}".` };
        return { ok: true, output: hits.map((hit) => `### [[${hit.slug}]] ${hit.title}\n${hit.summary}\n${hit.text.slice(0, 700)}`).join("\n\n") };
      }
      if (request.tool === "wiki_read") {
        const page = await this.wiki.read(request.page);
        if (page === undefined) return fail(`There is no wiki page called "${request.page}". Search the wiki to find the name.`);
        const text = page.body.length > WIKI_PAGE_CHARS ? `${page.body.slice(0, WIKI_PAGE_CHARS)}\n[cut: the page goes on]` : page.body;
        return { ok: true, output: `# ${page.title} ([[${page.slug}]])\n${page.summary}\n\n${text}` };
      }
      return fail(`${request.tool} is not a way of looking in the wiki`);
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
  }
}

/** How long a page read from the web may be when it is handed to a role, and how much of each search result is shown. */
const WEB_PAGE_CHARS = 12_000;
const WEB_HIT_CHARS = 500;
/** How many of a page's links are remembered as addresses that may be read next. */
const WEB_LINKS_KEPT = 400;

/** An address as it is compared: without the part after a hash, and without a slash at its end. */
function sameAddress(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}${parsed.search}`;
  } catch {
    return url;
  }
}

/** The web addresses written in a piece of text, such as the request a run was started with. */
export function addressesIn(text: string): string[] {
  return (text.match(/https?:\/\/[^\s<>"'`)\]}]+/g) ?? []).flatMap((found) => webAddress(found.replace(/[.,;:!?]+$/, "")) ?? []);
}

/**
 * The addresses a page may be read from. A model is not let to make an address up: one that a page talked it
 * into could carry what the model has read, a piece of the project's code say, out to whoever wrote that page.
 * So a page can be read only where its address was given: by a search, by a link on a page already read, or by
 * the person, in what they asked for. One of these is shared by everyone who looks things up for the same work.
 */
export class KnownAddresses {
  private readonly known = new Set<string>();

  constructor(given: Iterable<string> = []) {
    for (const url of given) this.add(url);
  }

  add(url: string): void {
    const address = webAddress(url);
    if (address !== undefined) this.known.add(sameAddress(address));
  }

  has(url: string): boolean {
    return this.known.has(sameAddress(url));
  }
}

/**
 * What an agent can do on the web: search it, and read a page. Both only read. What comes back is whatever a
 * stranger put on a page, so the runner fences it as untrusted text like everything else an agent looks at.
 */
export class WebLookup implements ToolBox {
  readonly needs = ["outside.use"] as const;
  readonly about = {
    heading: "Looking on the web",
    invite: "You can look things up on the web before you answer.",
    example: `{"use_tools": [{"tool": "web_search", "query": "node test runner mock timers"}]}`,
    where: "on the web",
    sample: `{"tool": "web_search", "query": "node test runner mock timers"}`,
  };

  constructor(
    private readonly web: Web,
    /** Where pages may be read from. Left out, this box keeps its own, starting empty. */
    private readonly known: KnownAddresses = new KnownAddresses(),
  ) {}

  handles(tool: ToolRequest["tool"]): boolean {
    return tool === "web_search" || tool === "web_read";
  }

  describe(): string {
    return [
      `- {"tool": "web_search", "query": "what you want to know"} searches the web and returns a few results, each with its address and the part of the page that was found. Use it for what the project and the wiki cannot tell you: how a library is used, what an error means, what has changed in a new version.`,
      `- {"tool": "web_read", "url": "https://..."} returns one page as text. Read a page before you rely on it: a search result shows only a piece. The address has to be one a search or a page you read gave you, or one the request names. An address you write yourself is not read.`,
    ].join("\n");
  }

  async run(request: ToolRequest, signal?: AbortSignal): Promise<ToolResult> {
    try {
      if (request.tool === "web_search") {
        const hits = await this.web.search(request.query, signal);
        if (hits.length === 0) return { ok: true, output: `The search for "${request.query}" found nothing.` };
        for (const hit of hits) this.known.add(hit.url);
        return { ok: true, output: hits.map((hit) => `### ${hit.title}\n${hit.url}\n${hit.content.slice(0, WEB_HIT_CHARS)}`).join("\n\n"), found: hits.map((hit) => hit.url) };
      }
      if (request.tool === "web_read") {
        const url = webAddress(request.url);
        if (url === undefined) return fail(`"${request.url.slice(0, 200)}" is not a web address. Give one in full, starting with https://.`);
        if (!this.known.has(url)) {
          return fail(`${url.slice(0, 300)} was not read: it is not an address a search or a page gave you, and the request does not name it. Search for what you want, then read one of the results.`);
        }
        const page = await this.web.read(url, signal);
        // Where this page points may be read next. A link is taken as written from its own page.
        for (const link of page.links.slice(0, WEB_LINKS_KEPT)) {
          try {
            this.known.add(new URL(link, url).toString());
          } catch {
            // Not an address: passed over.
          }
        }
        if (page.content.trim() === "") return fail(`The page at ${url} came back empty. It may need a browser to show anything.`);
        const body = page.content.length > WEB_PAGE_CHARS ? `${page.content.slice(0, WEB_PAGE_CHARS)}\n[cut: the page goes on]` : page.content;
        return { ok: true, output: `# ${page.title}\n${url}\n\n${body}` };
      }
      return fail(`${request.tool} is not a way of looking on the web`);
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
  }
}

/** How much of what a command printed is handed back. The end is kept: that is where a failure says why. */
const COMMAND_OUTPUT_CHARS = 8_000;

/** Where an agent's commands run, and how long one may take. */
export interface CommandToolsOptions {
  /** The desk to run at. Asked for each time, so that a desk made after the last change is the one used. */
  desk: () => Promise<Pick<Workspace, "run" | "isolated">>;
  timeoutMs: number;
}

/**
 * Running a command, for an agent that has a desk: a copy of the project that holds its own latest change.
 *
 * Until this, every command a run executed came from configuration, and a model chose none of them. A model's
 * own command is a different thing, so it runs under two rules. It runs only shut in the sandbox, with no
 * network: on a machine that has no sandbox it is refused, and the agent is told why. And it runs at a desk,
 * never in the workspace, so nothing it writes reaches the project. A change still gets there one way, as a
 * change set that a reviewer has read.
 */
export class CommandTools implements ToolBox {
  readonly needs = ["commands.run"] as const;
  readonly about = {
    heading: "Running a command",
    invite: "You can run a command at your desk before you answer.",
    example: `{"use_tools": [{"tool": "run", "command": "node --test test/"}]}`,
    where: "at what a command prints",
    sample: `{"tool": "run", "command": "node --test test/"}`,
  };

  constructor(private readonly options: CommandToolsOptions) {}

  handles(tool: ToolRequest["tool"]): boolean {
    return tool === "run";
  }

  describe(): string {
    return (
      `- {"tool": "run", "command": "node --test test/"} runs a shell command at your desk and returns what it printed and its exit code. ` +
      `Your desk is a copy of the project that holds your own latest change, shut in a sandbox with no network. ` +
      `Use it to run the tests, to try the code, or to look around. What a command writes is thrown away with the desk: ` +
      `to change a file, put it in your change.`
    );
  }

  async run(request: ToolRequest): Promise<ToolResult> {
    if (request.tool !== "run") return fail(`${request.tool} is not a command`);
    try {
      const desk = await this.options.desk();
      // A model wrote this command. It runs shut in, or not at all.
      if (!desk.isolated) return fail("Not run: a command from an agent runs only inside a sandbox, and this machine has none. Answer from the files.");
      const result = await desk.run(request.command, this.options.timeoutMs);
      const said = result.outputTail.trimEnd().slice(-COMMAND_OUTPUT_CHARS);
      const how = result.stoppedFor === "disk" ? "stopped by the harness: the disk was nearly full" : result.timedOut ? `stopped after ${Math.round(this.options.timeoutMs / 1000)} seconds` : `exit code ${result.exitCode}`;
      return { ok: result.exitCode === 0 && !result.timedOut, output: `${said === "" ? "(it printed nothing)" : said}\n[${how}]` };
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
  }
}

const listed = (items: readonly string[]): string => (items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/** Several boxes of tools as one: each request goes to the box it is for. */
export class Toolkit implements ToolBox {
  readonly about: NonNullable<ToolBox["about"]> | undefined;
  readonly needs: readonly Capability[];

  constructor(private readonly boxes: readonly ToolBox[]) {
    this.needs = [...new Set(boxes.flatMap((box) => box.needs ?? (["repo.read"] as const)))];
    // One box is introduced as itself. Several are introduced together, by where each one looks.
    const wheres = boxes.map((box) => box.about?.where ?? "at the repository");
    const samples = boxes.map((box) => box.about?.sample ?? `{"tool": "read_file", "path": "src/app.js"}`);
    this.about =
      boxes.length === 1
        ? boxes[0]?.about
        : {
            heading: `Looking ${listed(wheres)}`,
            invite: `You can look ${listed(wheres)} before you answer.`,
            example: `{"use_tools": [${samples.slice(0, 2).join(", ")}]}`,
          };
  }

  describe(): string {
    return this.boxes.map((box) => box.describe()).join("\n");
  }

  private boxFor(request: ToolRequest): ToolBox | undefined {
    return this.boxes.find((candidate) => candidate.handles?.(request.tool) ?? true);
  }

  asks(request: ToolRequest): ToolQuestion | undefined {
    return this.boxFor(request)?.asks?.(request);
  }

  run(request: ToolRequest, signal?: AbortSignal): Promise<ToolResult> {
    const box = this.boxFor(request);
    return box === undefined ? Promise.resolve(fail(`${request.tool} is not something this agent can use here`)) : box.run(request, signal);
  }
}
