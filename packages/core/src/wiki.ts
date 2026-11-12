/**
 * The knowledge base: a folder of small Markdown pages that link to each
 * other, kept by the agents and by the person they work for.
 *
 * It follows the pattern Andrej Karpathy described as an "LLM wiki". Instead
 * of searching raw material again for every question, a model reads a source
 * once and writes what it learned into pages, and the pages are what is read
 * afterwards. Three things make that workable: the sources are kept as they
 * arrived, the pages are small and linked with [[double brackets]], and two
 * files are kept by this code and never by a model: `index.md`, a catalogue
 * of every page with one line each, and `log.md`, a line for every change.
 *
 * Everything a model sends here is checked in code: a page's name becomes a
 * safe file name, sizes are bounded, and nothing can be written outside the
 * wiki's own folder.
 */
import { appendFile, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Retriever, type Embedder, type Hit, type KeptVectors, type SearchStatus } from "./retrieval.js";

export const WIKI_LIMITS = { title: 80, summary: 200, body: 20_000, pages: 2_000 } as const;

export type WikiAuthor = "you" | "agent";

export interface WikiEntry {
  slug: string;
  title: string;
  /** One line saying what the page holds, for the index. */
  summary: string;
  updated: string;
  by: WikiAuthor;
  /** The pages this one links to, by slug, in the order they first appear. */
  links: string[];
}

export interface WikiPage extends WikiEntry {
  body: string;
  /** The pages that link here. */
  backlinks: string[];
}

export interface WikiGraph {
  /** A node is a page, or a name that pages link to and nobody has written yet. */
  nodes: { id: string; title: string; missing: boolean; degree: number }[];
  edges: { from: string; to: string }[];
}

export interface WikiHealth {
  /** Links to pages that do not exist. */
  missing: { from: string; to: string }[];
  /** Pages nothing links to, and that link to nothing. */
  alone: string[];
  /** Pages with no summary line. */
  unsummarised: string[];
}

export class WikiError extends Error {}

/** The file name a title becomes: lower case letters, digits and hyphens. */
export function slugOf(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
}

/** The pages a text links to. `[[Name]]` and `[[name|shown text]]` both count. */
export function linksIn(body: string): string[] {
  const found: string[] = [];
  for (const match of body.matchAll(/\[\[([^\]|\n]{1,120})(?:\|[^\]\n]{0,120})?\]\]/g)) {
    const slug = slugOf(match[1] ?? "");
    if (slug !== "" && !found.includes(slug)) found.push(slug);
  }
  return found;
}

const oneLine = (text: string, most: number): string => text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, most).trim();

function parse(slug: string, text: string): WikiEntry & { body: string } {
  const head = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  const fields = new Map<string, string>();
  for (const line of (head?.[1] ?? "").split("\n")) {
    const at = line.indexOf(":");
    if (at > 0) fields.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  const body = head === null ? text : text.slice(head[0].length);
  return {
    slug,
    title: fields.get("title") || slug,
    summary: fields.get("summary") ?? "",
    updated: fields.get("updated") ?? "",
    by: fields.get("by") === "you" ? "you" : "agent",
    links: linksIn(body),
    body,
  };
}

const STARTER_SCHEMA = `# How this wiki is kept

This is the team's knowledge base. Agents write it, and so can you.

- One page holds one thing: a project, a decision, a convention, a person's preference, a lesson from a run.
- A page starts with a one-line summary. The index is built from those lines, so write them to be found.
- Link every other page a page mentions with double brackets, like [[page-name]]. Links are what make this a wiki.
- Prefer changing a page that exists to writing a second one about the same thing.
- Say where a claim came from: a run, a file, or something the person said.
- When two pages disagree, say so on both, and say which is newer.
`;

export class Wiki {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly retriever: Retriever;

  private constructor(
    readonly dir: string,
    private readonly now: () => Date,
    embedder: Embedder | undefined,
  ) {
    // The vectors are kept beside the pages, so a passage is embedded once and again only when it changes.
    const kept = path.join(dir, "vectors.json");
    this.retriever = new Retriever({
      embedder,
      now: () => now().getTime(),
      load: async () => JSON.parse(await readFile(kept, "utf8")) as KeptVectors,
      save: async (vectors) => {
        await writeFile(`${kept}.tmp`, JSON.stringify(vectors), "utf8");
        await rename(`${kept}.tmp`, kept);
      },
    });
  }

  /** `embedder` turns search by meaning on, where the model service can make embeddings. Without it pages are found by their words. */
  static async open(dir: string, options: { now?: () => Date; embedder?: Embedder } = {}): Promise<Wiki> {
    await mkdir(path.join(dir, "pages"), { recursive: true });
    await mkdir(path.join(dir, "raw"), { recursive: true });
    const schema = path.join(dir, "SCHEMA.md");
    await readFile(schema, "utf8").catch(() => writeFile(schema, STARTER_SCHEMA, "utf8"));
    return new Wiki(dir, options.now ?? (() => new Date()), options.embedder);
  }

  private file(slug: string): string {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > 60) throw new WikiError(`"${slug}" is not a page name. Use lower case letters, digits and hyphens.`);
    return path.join(this.dir, "pages", `${slug}.md`);
  }

  /** One change at a time, so that two writers cannot leave the index out of step with the pages. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.queue.then(work, work);
    this.queue = turn.catch(() => undefined);
    return turn;
  }

  private async load(): Promise<(WikiEntry & { body: string })[]> {
    const names = (await readdir(path.join(this.dir, "pages"))).filter((name) => name.endsWith(".md")).sort();
    const pages: (WikiEntry & { body: string })[] = [];
    for (const name of names) {
      const slug = name.slice(0, -3);
      const text = await readFile(path.join(this.dir, "pages", name), "utf8").catch(() => null);
      if (text !== null) pages.push(parse(slug, text));
    }
    return pages;
  }

  /** The conventions pages are written to. A person may change them; a model is shown them. */
  async schema(): Promise<string> {
    return readFile(path.join(this.dir, "SCHEMA.md"), "utf8").catch(() => STARTER_SCHEMA);
  }

  /** Every page, without its text. */
  async list(): Promise<WikiEntry[]> {
    return (await this.load()).map(({ body: _body, ...entry }) => entry);
  }

  async read(name: string): Promise<WikiPage | undefined> {
    const slug = slugOf(name);
    if (slug === "") return undefined;
    const pages = await this.load();
    const page = pages.find((p) => p.slug === slug);
    if (page === undefined) return undefined;
    return { ...page, backlinks: pages.filter((p) => p.links.includes(slug)).map((p) => p.slug) };
  }

  /**
   * Write a page, new or in place of the one with the same name. The index is rebuilt and the change goes in
   * the log, both by this code: a model writes pages and nothing else.
   */
  write(input: { title: string; summary?: string; body: string }, by: WikiAuthor): Promise<WikiPage> {
    return this.inTurn(async () => {
      const title = oneLine(input.title, WIKI_LIMITS.title);
      const slug = slugOf(title);
      if (slug === "") throw new WikiError("A page needs a title with at least one letter or digit in it.");
      const body = input.body.replace(/\r\n/g, "\n").trim();
      if (body === "") throw new WikiError("A page needs some text.");
      if (body.length > WIKI_LIMITS.body) throw new WikiError(`A page holds at most ${WIKI_LIMITS.body} characters. Split this one into smaller pages that link to each other.`);
      const file = this.file(slug);
      const existing = await this.load();
      const isNew = !existing.some((p) => p.slug === slug);
      if (isNew && existing.length >= WIKI_LIMITS.pages) throw new WikiError(`The wiki holds at most ${WIKI_LIMITS.pages} pages.`);
      const summary = oneLine(input.summary ?? "", WIKI_LIMITS.summary);
      const updated = this.now().toISOString();
      const text = `---\ntitle: ${title}\nsummary: ${summary}\nupdated: ${updated}\nby: ${by}\n---\n${body}\n`;
      // Written beside the page and moved into place, so a page is never left half written.
      await writeFile(`${file}.tmp`, text, "utf8");
      await rename(`${file}.tmp`, file);
      await this.afterChange(`${isNew ? "new" : "update"} | ${title} (by ${by})`);
      this.indexSoon();
      return (await this.read(slug)) as WikiPage;
    });
  }

  /** Take a page away. Only a person does this; no tool an agent has reaches it. */
  remove(name: string): Promise<boolean> {
    return this.inTurn(async () => {
      const slug = slugOf(name);
      const page = (await this.load()).find((p) => p.slug === slug);
      if (page === undefined) return false;
      await rm(this.file(slug), { force: true });
      await this.afterChange(`remove | ${page.title}`);
      this.indexSoon();
      return true;
    });
  }

  /** Keep a source as it arrived, for the pages written from it to point back to. Returns its name. */
  keep(title: string, text: string): Promise<string> {
    return this.inTurn(async () => {
      const name = `${this.now().toISOString().slice(0, 10)}-${slugOf(title) || "source"}`;
      const taken = new Set(await readdir(path.join(this.dir, "raw")));
      let file = `${name}.md`;
      for (let n = 2; taken.has(file); n++) file = `${name}-${n}.md`;
      await writeFile(path.join(this.dir, "raw", file), text, "utf8");
      await appendFile(path.join(this.dir, "log.md"), `## [${this.now().toISOString().slice(0, 10)}] source | ${oneLine(title, WIKI_LIMITS.title)}\n`, "utf8");
      return file.slice(0, -3);
    });
  }

  private async afterChange(entry: string): Promise<void> {
    const pages = await this.load();
    const lines = pages.map((p) => `- [[${p.slug}]] ${p.title}${p.summary === "" ? "" : `: ${p.summary}`}`);
    await writeFile(path.join(this.dir, "index.md"), `# Index\n\n${lines.join("\n")}\n`, "utf8");
    await appendFile(path.join(this.dir, "log.md"), `## [${this.now().toISOString().slice(0, 10)}] ${entry}\n`, "utf8");
  }

  /** The catalogue as a model is shown it: one line a page. */
  async index(most = 400): Promise<string> {
    const pages = await this.list();
    if (pages.length === 0) return "(the wiki has no pages yet)";
    const lines = pages.slice(0, most).map((p) => `- [[${p.slug}]] ${p.title}${p.summary === "" ? "" : `: ${p.summary}`}`);
    if (pages.length > most) lines.push(`(and ${pages.length - most} more; search to find them)`);
    return lines.join("\n");
  }

  /** The newest lines of the log, newest last. */
  async log(most = 50): Promise<string[]> {
    const text = await readFile(path.join(this.dir, "log.md"), "utf8").catch(() => "");
    return text.split("\n").filter((line) => line.startsWith("## ")).slice(-most).map((line) => line.slice(3));
  }

  /** Pages that hold every word of the query, best first: a word in the title counts for more than one in the text. */
  async search(query: string, most = 8): Promise<{ slug: string; title: string; summary: string; line: string }[]> {
    const words = query.toLowerCase().split(/\s+/).filter((word) => word.length > 1).slice(0, 8);
    if (words.length === 0) return [];
    const hits: { slug: string; title: string; summary: string; line: string; score: number }[] = [];
    for (const page of await this.load()) {
      const head = `${page.title} ${page.summary} ${page.slug}`.toLowerCase();
      const text = page.body.toLowerCase();
      if (!words.every((word) => head.includes(word) || text.includes(word))) continue;
      const score = words.reduce((sum, word) => sum + (head.includes(word) ? 3 : 0) + Math.min(3, text.split(word).length - 1), 0);
      const line = page.body.split("\n").find((l) => words.some((word) => l.toLowerCase().includes(word))) ?? "";
      hits.push({ slug: page.slug, title: page.title, summary: page.summary, line: line.trim().slice(0, 200), score });
    }
    return hits.sort((a, b) => b.score - a.score || a.slug.localeCompare(b.slug)).slice(0, most).map(({ score: _score, ...hit }) => hit);
  }

  /**
   * The passages that answer a question, best first: found by their words and, where the model service makes
   * embeddings, by their meaning as well. Unlike `search`, not every word has to be there, so a whole request can
   * be handed in, and with search by meaning a page that says the right thing in other words is found too.
   */
  async passages(question: string, most = 6, signal?: AbortSignal): Promise<Hit[]> {
    return this.retriever.search(await this.load(), question, most, signal);
  }

  /** The pages a piece of text is about, best first: the pages of its best passages. */
  async related(text: string, most = 3, signal?: AbortSignal): Promise<{ slug: string; title: string; summary: string; by: Hit["by"] }[]> {
    const pages: { slug: string; title: string; summary: string; by: Hit["by"] }[] = [];
    for (const hit of await this.passages(text, most * 4, signal)) {
      if (pages.length < most && !pages.some((page) => page.slug === hit.slug)) pages.push({ slug: hit.slug, title: hit.title, summary: hit.summary, by: hit.by });
    }
    return pages;
  }

  /** Whether pages are being found by meaning as well as by words, and why not when they are not. */
  searchStatus(): SearchStatus {
    return this.retriever.status();
  }

  /**
   * Ask the model service for one embedding, to learn whether search by meaning can be had. Where it can, the
   * pages not embedded yet are embedded afterwards, without this waiting for them. Done when the app starts and
   * when the key or the embedding model changes.
   */
  async prepareSearch(signal?: AbortSignal): Promise<SearchStatus> {
    const status = await this.retriever.check(signal);
    this.indexSoon();
    return status;
  }

  /** Embed every passage that is not embedded yet, and say where search stands once that is done. */
  async reindex(signal?: AbortSignal): Promise<SearchStatus> {
    return this.retriever.index(await this.load(), signal);
  }

  /** Embed what a change left unembedded, without making the change wait for it. */
  private indexSoon(): void {
    if (!this.retriever.status().meaning) return;
    void this.reindex().catch(() => undefined);
  }

  /** The pages and the links between them, for drawing. A link to a page nobody has written is a node too. */
  async graph(): Promise<WikiGraph> {
    const pages = await this.list();
    const known = new Map(pages.map((p) => [p.slug, p.title]));
    const degree = new Map<string, number>();
    const edges: WikiGraph["edges"] = [];
    for (const page of pages) {
      for (const to of page.links) {
        if (to === page.slug) continue;
        edges.push({ from: page.slug, to });
        degree.set(page.slug, (degree.get(page.slug) ?? 0) + 1);
        degree.set(to, (degree.get(to) ?? 0) + 1);
      }
    }
    const missing = [...new Set(edges.map((e) => e.to))].filter((slug) => !known.has(slug)).sort();
    return {
      nodes: [
        ...pages.map((p) => ({ id: p.slug, title: p.title, missing: false, degree: degree.get(p.slug) ?? 0 })),
        ...missing.map((slug) => ({ id: slug, title: slug, missing: true, degree: degree.get(slug) ?? 0 })),
      ],
      edges,
    };
  }

  /** What is wrong with the wiki that code can see. */
  async health(): Promise<WikiHealth> {
    const pages = await this.list();
    const known = new Set(pages.map((p) => p.slug));
    const linkedTo = new Set(pages.flatMap((p) => p.links));
    return {
      missing: pages.flatMap((p) => p.links.filter((to) => !known.has(to)).map((to) => ({ from: p.slug, to }))),
      alone: pages.filter((p) => p.links.length === 0 && !linkedTo.has(p.slug)).map((p) => p.slug),
      unsummarised: pages.filter((p) => p.summary === "").map((p) => p.slug),
    };
  }
}
