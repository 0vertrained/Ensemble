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
import { isMapped, outlineOf, symbolLine, type CodeMap } from "./codemap.js";
import type { Capability } from "./roles.js";
import { webAddress, type Web } from "./web.js";
import type { Wiki } from "./wiki.js";
import { isSensitivePath, type TextRead, type Workspace } from "./workspace.js";

/** Most requests one reply may carry. */
export const MAX_REQUESTS_PER_LOOKUP = 4;

const LIST_LIMIT = 300;
const READ_LINE_LIMIT = 400;
const READ_CHAR_LIMIT = 24_000;
const LINE_CHAR_LIMIT = 1_000;
/** Whether read_file shows a file of this text all at once. */
export const readAtOnce = (content: string): boolean => content.length <= READ_CHAR_LIMIT && content.split("\n").length <= READ_LINE_LIMIT;
const SEARCH_MATCH_LIMIT = 60;
const SEARCH_PER_FILE_LIMIT = 10;
const SEARCH_LINE_CHARS = 200;
/** How many passages a question about the code is answered with, how many lines of each are shown, and how much in all. */
const FOUND_PASSAGES = 8;
const FOUND_LINES = 12;
const FOUND_CHARS = 7_000;
const OUTLINE_SYMBOLS = 200;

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
  /** The map of the code: what a file defines, where a name is defined and used, and the passages that answer a question. */
  z.object({ tool: z.literal("outline"), path: z.string() }),
  z.object({ tool: z.literal("find_symbol"), name: z.string().min(1).max(120) }),
  z.object({ tool: z.literal("find_code"), query: z.string().min(2).max(300) }),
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
/** What the tools are called. */
export const TOOL_NAMES: ReadonlySet<string> = new Set(ToolRequest.options.map((one) => one.shape.tool.value));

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
    case "outline":
      return request.path;
    case "find_symbol":
      return request.name;
    case "search":
    case "find_code":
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
  /**
   * The map of the code. With it an agent can also ask what a file defines, where a name is defined and used,
   * and which passages answer a question. Whatever it is told comes only from files it may read.
   */
  map?: CodeMap | undefined;
  /**
   * What this agent has changed and has not landed: each such file as it left it, or null for one it took away. It
   * is shown these as they are, or it would change its own work without seeing it.
   */
  own?: ReadonlyMap<string, string | null>;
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
    return tool === "list_files" || tool === "read_file" || tool === "search" || tool === "outline" || tool === "find_symbol" || tool === "find_code";
  }

  describe(): string {
    return [
      `- {"tool": "list_files", "dir": "src"} lists the files under a directory. Leave dir out for the whole repository.`,
      `- {"tool": "read_file", "path": "src/app.js", "startLine": 1, "endLine": 200} returns a file with line ` +
        `numbers. Leave the line numbers out to start from the top; at most ${READ_LINE_LIMIT} lines come back at a time.`,
      `- {"tool": "search", "query": "exact text", "dir": "src"} finds the lines that contain the text. It is not a ` +
        `pattern; dir is optional.`,
      ...(this.options.map === undefined
        ? []
        : [
            `- {"tool": "find_code", "query": "where a pace is turned into text"} finds the passages of code that answer a ` +
              `question, best first. Ask in plain words: a name is taken apart, so formatPace is found by "format" and by "pace".`,
            `- {"tool": "find_symbol", "name": "formatPace"} says where a function, class or type is defined, and which lines use it.`,
            `- {"tool": "outline", "path": "src/app.js"} lists what a file defines, each with its line, without the bodies. ` +
              `Use it on a long file, then read the lines you need.`,
          ]),
    ].join("\n");
  }

  async run(request: ToolRequest, signal?: AbortSignal): Promise<ToolResult> {
    try {
      switch (request.tool) {
        case "list_files":
          return await this.listFiles(request.dir);
        case "read_file":
          return await this.readFile(request.path, request.startLine, request.endLine);
        case "search":
          return await this.search(request.query, request.dir, request.caseSensitive ?? false);
        case "outline":
          return await this.outline(request.path);
        case "find_symbol":
          return await this.findSymbol(request.name);
        case "find_code":
          return await this.findCode(request.query, signal);
        default:
          return fail(`${request.tool} is not a way of looking at the repository`);
      }
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
  }

  /** Why this agent may not read the file, or undefined when it may. */
  private blocked(path: string): string | undefined {
    if (this.workspace.ignores(path)) return `${path} is not part of the source tree`;
    if (isSensitivePath(path)) return `${path} may hold secrets, so no agent is shown it`;
    return this.options.hidden?.(path);
  }

  /** A file as this agent has it. */
  private async text(path: string): Promise<TextRead> {
    const own = this.options.own?.get(path);
    return own === undefined ? this.workspace.readText(path) : own === null ? { skipped: "missing" } : { text: own };
  }

  private async under(dir: string | undefined): Promise<string[]> {
    const { own } = this.options;
    const there = await this.workspace.list(20_000);
    const all = own === undefined || own.size === 0 ? there : [...new Set([...there, ...own.keys()])].filter((path) => own.get(path) !== null).sort();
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
    const read = await this.text(path);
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
      const read = await this.text(path);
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

  /** What a file defines, each with its line. */
  private async outline(rawPath: string): Promise<ToolResult> {
    const map = this.options.map;
    if (map === undefined) return fail("There is no map of the code in this run. Use read_file.");
    const path = normalize(rawPath);
    if (path === undefined || path === null) return fail(`${rawPath} is not a path inside the repository`);
    const blocked = this.blocked(path);
    if (blocked !== undefined) return fail(blocked);
    const own = this.options.own?.get(path);
    if (own === null) return fail(`${path} does not exist. Use list_files to see what does.`);
    const found = own === undefined ? await map.outline(path) : { symbols: outlineOf(path, own), lines: own.split("\n").length };
    if (found === undefined) {
      const there = await this.workspace.stat(path);
      if (there === undefined) return fail(`${path} does not exist. Use list_files to see what does.`);
      return fail(map.status().partial && isMapped(path) ? `${path} is not on the map of the code: the project is larger than the map holds. Use read_file.` : `${path} is not a file the map of the code reads. Use read_file.`);
    }
    if (found.symbols.length === 0) return { ok: true, output: `${path}, ${found.lines} lines. Nothing in it has the shape of a definition. Use read_file to see it.` };
    const width = String(found.symbols.at(-1)?.line ?? 1).length;
    const lines = found.symbols.slice(0, OUTLINE_SYMBOLS).map((symbol) => `${String(symbol.line).padStart(width)}  ${symbolLine(symbol)}`);
    const more = found.symbols.length > lines.length ? `\n(and ${found.symbols.length - lines.length} more)` : "";
    return { ok: true, output: `${path}, ${found.lines} lines. It defines, by line:\n${lines.join("\n")}${more}` };
  }

  /** Where a name is defined and which lines use it, in the files this agent may read. */
  private async findSymbol(name: string): Promise<ToolResult> {
    const map = this.options.map;
    if (map === undefined) return fail("There is no map of the code in this run. Use search.");
    const { defined, used, more, unread } = await map.lookUp(name, (path) => this.blocked(path) === undefined);
    const asked = name.trim();
    if (defined.length === 0 && used.length === 0) return { ok: true, output: `Nothing the map of the code reads defines or uses "${asked}". It goes by whole names: try search for part of one.${this.partly()}` };
    const out: string[] = [];
    if (defined.length === 0) out.push(`No file defines "${asked}" in a way the map can tell. It may come from a package, or be defined in an unusual way.`);
    else out.push(`"${asked}" is defined in:`, ...defined.slice(0, 20).map(({ path, symbol }) => `  ${path}:${symbol.line}  ${symbol.signature}`), ...(defined.length > 20 ? [`  and in ${defined.length - 20} more places`] : []));
    const beyond = [...(more > 0 ? [`${more} more`] : []), ...(unread > 0 ? [`more in ${unread === 1 ? "one other file" : `${unread} other files`} that ${unread === 1 ? "holds" : "hold"} the name`] : [])].join(", and ");
    if (used.length > 0) out.push(`It is used on these lines${beyond === "" ? "" : `, and ${beyond}`}:`, ...used.map((use) => `  ${use.path}:${use.line}: ${use.text}`));
    else if (defined.length > 0) out.push("No other line uses it.");
    return { ok: true, output: `${out.join("\n")}${this.partly()}` };
  }

  /** The passages of code that answer a question, from the files this agent may read. */
  private async findCode(query: string, signal?: AbortSignal): Promise<ToolResult> {
    const map = this.options.map;
    if (map === undefined) return fail("There is no map of the code in this run. Use search.");
    const hits = await map.find(query, FOUND_PASSAGES, (path) => this.blocked(path) === undefined, signal);
    if (hits.length === 0) return { ok: true, output: `No passage of the code shares a word with "${query}". Ask with other words, or use search for an exact text.${this.partly()}` };
    const how = { words: "its words", meaning: "its meaning", both: "its words and its meaning" } as const;
    const out: string[] = [];
    let chars = 0;
    for (const hit of hits) {
      const lines = hit.text.split("\n");
      const width = String(hit.from + lines.length).length;
      const shown = lines.slice(0, FOUND_LINES).map((line, offset) => `${String(hit.from + offset).padStart(width)} | ${line.length > SEARCH_LINE_CHARS ? `${line.slice(0, SEARCH_LINE_CHARS)} [line cut]` : line}`);
      const block = [`${hit.path}, lines ${hit.from}-${hit.to}${hit.symbol === undefined ? "" : `: ${hit.continues === true ? "more of " : ""}${hit.symbol}`} (found by ${how[hit.by]})`, ...shown, ...(lines.length > shown.length ? [`${" ".repeat(width)} | (it goes on to line ${hit.to})`] : [])].join("\n");
      if (chars + block.length > FOUND_CHARS && out.length > 0) break;
      out.push(block);
      chars += block.length;
    }
    return { ok: true, output: `"${query}": ${out.length === 1 ? "one passage" : `${out.length} passages`}, best first. Read more of one with read_file.\n\n${out.join("\n\n")}${this.partly()}` };
  }

  /** Said with an answer from a map that holds part of the project, so that what was not found is not taken to be absent. */
  private partly(): string {
    return this.options.map?.status().partial === true ? "\n\nThe map of the code holds part of this project, which is larger than it reads. search looks through every file." : "";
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

/** A desk, as a command finds it. */
export interface DeskAt extends Pick<Workspace, "run" | "isolated"> {
  /** Whether it is a git repository that holds the project as it was before the change. */
  remembers?: boolean;
  /** The files of the change that are not on it as the change has them, and whether something is put aside there. */
  strayed?: () => Promise<{ files: readonly string[]; aside: boolean }>;
}

/** Where an agent's commands run, and how long one may take. */
export interface CommandToolsOptions {
  /** The desk to run at. Asked for each time, so that a desk made after the last change is the one used. */
  desk: () => Promise<DeskAt>;
  timeoutMs: number;
  /** Set for a reviewer, whose desk has somebody else's change on it: the one it reads. */
  reviews?: true;
  /** Whether a desk is to be such a repository, as far as anybody knows before it is asked for. */
  remembers?: () => boolean;
}

/** What is said beside the output of a command at a desk that was to be a git repository and could not be made one. What git is asked there fails, and with its output thrown away nobody sees it. */
const NO_GIT = "[there is no git repository at this desk after all: git shows and puts aside nothing here]";
/** How many files are named that are not as the change has them. */
const STRAYED_SAID = 5;

/**
 * Running a command, for an agent that has a desk: a copy of the project that holds its own latest change, or for a
 * reviewer the change it reads.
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

  /** Whether anything was run. What was refused, or could not be started, was not. */
  ran = false;
  /** Whether its agent has been told that the desk is a repository. */
  private promised = false;

  constructor(private readonly options: CommandToolsOptions) {}

  handles(tool: ToolRequest["tool"]): boolean {
    return tool === "run";
  }

  describe(): string {
    const says = `- {"tool": "run", "command": "node --test test/"} runs a shell command at your desk and returns what it printed and its exit code. `;
    this.promised = this.options.remembers?.() === true;
    const old = (change: string, how: string): string => (this.promised ? `It is a git repository whose last commit is the project as it was before ${change}: ${how} \`git stash pop\` brings it back. New files stay where they are, tests added to a file that was there are put aside with the rest, and what was built has to be built again. ` : "");
    if (this.options.reviews === true) {
      return (
        `${says}Your desk is a copy of the project with the change under review on it, shut in a sandbox with no network. ` +
        `${old("this change", "to see what the code did before, put the change aside with `git stash`, run the same thing, and")}` +
        `Use it to try what you would say of the change: one input, with a short script, or one test. ` +
        `What a command writes is thrown away with the desk.`
      );
    }
    return (
      `${says}Your desk is a copy of the project that holds your own latest change, shut in a sandbox with no network. ` +
      `${old("your change", "`git diff` shows what you changed, `git stash` puts it aside, and")}` +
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
      this.ran = true;
      const said = result.outputTail.trimEnd().slice(-COMMAND_OUTPUT_CHARS);
      const how = result.stoppedFor === "disk" ? "stopped by the harness: the disk was nearly full" : result.timedOut ? `stopped after ${Math.round(this.options.timeoutMs / 1000)} seconds` : `exit code ${result.exitCode}`;
      const beside = [`[${how}]`, ...(this.promised && desk.remembers !== true ? [NO_GIT] : []), ...(await this.strayed(desk))];
      return { ok: result.exitCode === 0 && !result.timedOut, output: `${said === "" ? "(it printed nothing)" : said}\n${beside.join("\n")}` };
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
  }

  /** What is said where the change is not all there any more, as while it is put aside. Whoever goes on without knowing takes what the old code does for what the change does. */
  private async strayed(desk: DeskAt): Promise<string[]> {
    const { files, aside } = (await desk.strayed?.().catch(() => undefined)) ?? { files: [], aside: false };
    if (files.length === 0) return [];
    const named = `${files.slice(0, STRAYED_SAID).join(", ")}${files.length > STRAYED_SAID ? ` and ${files.length - STRAYED_SAID} more` : ""}`;
    return [`[not as ${this.options.reviews === true ? "the" : "your"} change has ${files.length === 1 ? "it" : "them"} at this desk now: ${named}. What you run here goes by what is here${aside ? ", and \`git stash pop\` brings back what is put aside, or says which files are in its way" : ""}]`];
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
