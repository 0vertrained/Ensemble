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
}

/** The thing a request points at, for the run log. */
export function toolTarget(request: ToolRequest): string {
  switch (request.tool) {
    case "list_files":
      return request.dir ?? ".";
    case "read_file":
      return request.path;
    case "search":
      return request.query;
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
