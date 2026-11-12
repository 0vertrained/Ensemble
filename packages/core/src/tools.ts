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
]);
export type ToolRequest = z.infer<typeof ToolRequest>;

/** The reply an agent sends when it wants to look before it answers. */
export const Lookup = z.object({ use_tools: z.array(ToolRequest).min(1).max(MAX_REQUESTS_PER_LOOKUP) });

export interface ToolResult {
  ok: boolean;
  output: string;
}

export interface ToolBox {
  /** How to ask for each tool, written for the model. */
  describe(): string;
  run(request: ToolRequest): Promise<ToolResult>;
  /** Whether this box is the one a request is for. Left out, it takes every request. */
  handles?(tool: ToolRequest["tool"]): boolean;
  /** How the prompt introduces these tools. Left out, they are introduced as a look at the repository. */
  about?: { heading: string; invite: string; example: string } | undefined;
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
      return request.query;
    case "wiki_read":
      return request.page;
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

/** Several boxes of tools as one: each request goes to the box it is for. */
export class Toolkit implements ToolBox {
  readonly about: NonNullable<ToolBox["about"]> | undefined;
  readonly needs: readonly Capability[];

  constructor(private readonly boxes: readonly ToolBox[]) {
    this.needs = [...new Set(boxes.flatMap((box) => box.needs ?? (["repo.read"] as const)))];
    // One box is introduced as itself. Two are a look at the repository and at the wiki together.
    this.about =
      boxes.length === 1
        ? boxes[0]?.about
        : {
            heading: "Looking at the repository and the team's wiki",
            invite: "You can look at the repository and in the team's wiki before you answer.",
            example: `{"use_tools": [{"tool": "read_file", "path": "src/app.js"}, {"tool": "wiki_search", "query": "how the tests are run"}]}`,
          };
  }

  describe(): string {
    return this.boxes.map((box) => box.describe()).join("\n");
  }

  run(request: ToolRequest): Promise<ToolResult> {
    const box = this.boxes.find((candidate) => candidate.handles?.(request.tool) ?? true);
    return box === undefined ? Promise.resolve(fail(`${request.tool} is not something this agent can use here`)) : box.run(request);
  }
}
