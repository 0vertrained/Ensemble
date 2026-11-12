/**
 * Finding the right pages of the wiki for a question.
 *
 * This is retrieval in two ways at once. Each page is cut into passages.
 * By words: every passage is scored against the question with BM25, the
 * ranking search engines have used for decades, after folding word endings
 * so that "tests", "tested" and "testing" count as one word. By meaning:
 * where the model service can turn text into vectors, each passage and the
 * question become one, and passages are ranked by how close their vectors
 * are, which finds a page that says the right thing in other words. The two
 * rankings are merged by rank, so neither has to be on the other's scale.
 *
 * Search by meaning is an addition, never a requirement. Not every model
 * service offers embeddings, and one that does can fail; search by words
 * always works, and says so when it is working alone.
 */
import { createHash } from "node:crypto";

/** Turns texts into vectors. The same text always gives the same vector for one model. */
export interface Embedder {
  /** The model the vectors come from. Vectors of different models cannot be compared. */
  readonly model: string;
  /** `as` says what the texts are: some models embed a question and the passage that answers it differently. */
  embed(texts: string[], as: "question" | "passage", signal?: AbortSignal): Promise<number[][]>;
}

export interface Passage {
  slug: string;
  title: string;
  summary: string;
  /** The passage's own text. */
  text: string;
  /** The heading the passage sits under, when the passage does not start with it. */
  under?: string;
}

export interface Hit extends Passage {
  /** How this passage was found. */
  by: "words" | "meaning" | "both";
}

/**
 * Words too common to say what a text is about: the small words of English, and the verbs and nouns that turn up
 * in a sentence on any subject. A question and a page that share only these have nothing in common.
 */
const COMMON = new Set(
  ("the and for are but not you all any can had her his him she he was one our out has have this that with from they will would there " +
    "their what about which when who whom whose why how make makes made making like time times just know knows take takes taken into " +
    "your some could them than then now only its over also back after before use uses used using two three how work works first well " +
    "way ways even new want wants because these those give gives given most add adds added need needs should must each both more less " +
    "where while does done did doing being been were shall may might such via per same other others another every many much very too " +
    "yet still so if or as at by in is it of on to up we an be do no a i me my us am off again once here own few between through " +
    "during above below under until against further cannot can't dont don't isn't aren't won't without within upon onto " +
    "see sees seen saw look looks looked find finds found get gets got put puts let lets say says said tell tells told go goes went " +
    "gone come comes came keep keeps kept try tries tried turn turns turned thing things something anything nothing everything " +
    "someone anyone everyone people person always never ever often sometimes instead already almost rather quite really " +
    "able long short big small good bad right wrong whole part side kind sort lot bit").split(" "),
);

/** One word with its ending folded, so that forms of the same word match: tests, tested and testing all become test. */
export function stem(word: string): string {
  let w = word;
  if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
  else if (w.length > 4 && w.endsWith("es")) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
  if (w.length > 4 && w.endsWith("e")) w = w.slice(0, -1);
  return w;
}

/** The words of a text that say what it is about, folded, in order, with repeats. */
export function terms(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (raw.length < 2 || COMMON.has(raw)) continue;
    out.push(stem(raw));
  }
  return out;
}

/** How long a passage may grow before the next paragraph starts a new one, and how short one may be left at a heading. */
const PASSAGE_CHARS = 700;
const PASSAGE_LEAST = 200;

/**
 * Cut a page into passages: paragraphs gathered until they are long enough to say something on their own. A
 * heading starts a new passage, so that a passage is a section or part of one, and a code block is kept whole.
 */
export function passagesOf(page: { slug: string; title: string; summary: string; body: string }): Passage[] {
  const out: Passage[] = [];
  const base = { slug: page.slug, title: page.title, summary: page.summary };
  let current = "";
  let heading = "";
  let under = "";
  let inCode = false;
  const close = (): void => {
    if (current.trim() !== "") out.push({ ...base, text: current.trim(), ...(under === "" ? {} : { under }) });
    current = "";
  };
  for (const paragraph of page.body.split(/\n\s*\n/)) {
    const opens = !inCode && /^#{1,6}\s+\S/.test(paragraph.trimStart());
    if (opens && current.length >= PASSAGE_LEAST) close();
    if (!inCode && current !== "" && current.length + paragraph.length > PASSAGE_CHARS) close();
    if (current === "") under = opens ? "" : heading;
    if (opens) heading = (paragraph.trimStart().split("\n")[0] ?? "").replace(/^#+\s+/, "").trim();
    current += `${current === "" ? "" : "\n\n"}${paragraph}`;
    if ((paragraph.match(/^\s*```/gm) ?? []).length % 2 === 1) inCode = !inCode;
    // Text far longer than a passage is cut where it stands; it is rare in a wiki of small pages.
    while (current.length > PASSAGE_CHARS * 3) {
      out.push({ ...base, text: current.slice(0, PASSAGE_CHARS * 2), ...(under === "" ? {} : { under }) });
      current = current.slice(PASSAGE_CHARS * 2);
    }
  }
  close();
  // A page with no text of its own still has a title and a summary to be found by.
  if (out.length === 0) out.push({ ...base, text: "" });
  return out;
}

/** What a passage is embedded as: its page's name and summary, and its heading, give a short passage its subject. */
const embedText = (p: Passage): string => `${p.title}\n${p.summary}${p.under === undefined ? "" : `\n${p.under}`}\n\n${p.text}`.trim().slice(0, 2_000);
export const fingerprint = (text: string): string => createHash("sha1").update(text).digest("hex").slice(0, 16);

/** A vector at unit length, so that how close two of them are is one sum of products. */
function unit(vector: readonly number[]): Float32Array {
  let size = 0;
  for (const x of vector) size += x * x;
  size = Math.sqrt(size) || 1;
  return Float32Array.from(vector, (x) => x / size);
}

/** How close two vectors of unit length are: 1 is the same direction, 0 is nothing in common. */
export function closeness(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) dot += (a[i] as number) * (b[i] as number);
  return dot;
}

interface Scored {
  index: number;
  score: number;
}

/** A word this long can stand for a subject by itself: "pagination" or "password", where "long" or "list" cannot. */
const NAMING_CHARS = 6;

/**
 * Rank passages by words. A word in the page's title or summary counts twice. Where the question has more than
 * one word, a passage has to share two of them to count at all, or one long word that names it: a word in its
 * page's title or summary, or one that hardly any other passage holds. And it has to score at least a third of
 * the best one. A long question always shares a stray word with something.
 */
export function rankByWords(passages: readonly Passage[], question: string): Scored[] {
  const wanted = [...new Set(terms(question))].slice(0, 80);
  if (wanted.length === 0 || passages.length === 0) return [];
  const docs = passages.map((p) => {
    const head = terms(`${p.title} ${p.summary} ${p.slug.replaceAll("-", " ")}`);
    const body = terms(`${p.under ?? ""} ${p.text}`);
    const counts = new Map<string, number>();
    for (const term of [...head, ...head, ...body]) counts.set(term, (counts.get(term) ?? 0) + 1);
    return { counts, length: head.length * 2 + body.length, head: new Set(head) };
  });
  const mean = docs.reduce((sum, d) => sum + d.length, 0) / docs.length || 1;
  // How rare each of the question's words is across the passages: a word in every passage says little.
  const weight = new Map<string, number>();
  const rare = new Set<string>();
  const few = Math.max(1, Math.min(3, Math.floor(docs.length / 20)));
  for (const term of wanted) {
    const holding = docs.reduce((n, d) => n + (d.counts.has(term) ? 1 : 0), 0);
    weight.set(term, Math.log(1 + (docs.length - holding + 0.5) / (holding + 0.5)));
    if (holding <= few) rare.add(term);
  }
  const least = Math.min(2, wanted.length);
  const found: Scored[] = [];
  const K1 = 1.4;
  const B = 0.75;
  for (const [index, doc] of docs.entries()) {
    let score = 0;
    let shared = 0;
    let named = false;
    for (const term of wanted) {
      const tf = doc.counts.get(term) ?? 0;
      if (tf === 0) continue;
      shared += 1;
      named ||= term.length >= NAMING_CHARS && (doc.head.has(term) || rare.has(term));
      score += ((weight.get(term) as number) * tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * doc.length) / mean));
    }
    if (shared >= least || named) found.push({ index, score });
  }
  found.sort((a, b) => b.score - a.score || a.index - b.index);
  const best = found[0]?.score ?? 0;
  return found.filter((f) => f.score >= best / 3);
}

/**
 * Texts about nothing a team's wiki is likely to hold. Embedded once for a model, they show how close that model
 * puts a question to a text that has nothing to do with it, when the wiki is too small to show that by itself.
 */
export const UNRELATED: readonly string[] = [
  "The ferry to the island leaves twice a day and takes forty minutes.",
  "Simmer the onions in butter until they are soft, then add the stock.",
  "The second movement of the symphony opens with a slow melody in the cellos.",
  "Glaciers carved this valley during the last ice age.",
  "She scored twice in the second half and the home side won the cup.",
  "Tomato plants want six hours of sun and a deep watering twice a week.",
  "The museum is closed on Mondays and free on the first Sunday of the month.",
  "The novel follows three sisters through one winter in a mountain village.",
];
/** A wiki with this many passages shows by itself what "unrelated" is. */
const ENOUGH_PASSAGES = 16;
/** How far from unrelated toward identical a passage must stand to answer a question, and how near the best one it must be. */
const STANDS_OUT = 0.2;
const NEAR_BEST = 0.6;

const middle = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) / 2;
  return ((sorted[Math.floor(at)] as number) + (sorted[Math.ceil(at)] as number)) / 2;
};

/**
 * Rank passages by meaning, and leave out the ones that do not stand out.
 *
 * Embedding models differ in what "close" is: one puts unrelated texts at 0.05 and another at 0.55, so no fixed
 * number can be the bar. What holds across them is where a passage stands between unrelated and identical. Most
 * passages have nothing to do with any one question, so the middle of the question's own scores is "unrelated"
 * for this model and this question; in a small wiki the texts in `unrelated` are scored too, to steady it. A
 * passage is found when it stands a fifth of the way from there to identical, and near the best one. The fifth
 * was set by trying requests against a wiki with four embedding models; it leaves out a page on another subject
 * and keeps one that answers in other words.
 */
export function rankByMeaning(vectors: readonly (Float32Array | undefined)[], question: Float32Array, unrelated: readonly Float32Array[] = []): Scored[] {
  const found: Scored[] = [];
  for (const [index, vector] of vectors.entries()) {
    if (vector !== undefined) found.push({ index, score: closeness(vector, question) });
  }
  if (found.length === 0) return [];
  const others = found.length >= ENOUGH_PASSAGES ? [] : unrelated.map((vector) => closeness(vector, question));
  // A wiki of a few passages with nothing to steady it has no "unrelated" to stand out from.
  if (found.length + others.length < 6) return [];
  const base = middle([...found.map((f) => f.score), ...others]);
  const standing = found.map((f) => ({ index: f.index, score: (f.score - base) / Math.max(1e-6, 1 - base) }));
  standing.sort((a, b) => b.score - a.score || a.index - b.index);
  const best = standing[0]?.score ?? 0;
  return standing.filter((f) => f.score >= Math.max(STANDS_OUT, NEAR_BEST * best));
}

/**
 * Merge two rankings by rank alone, so that a BM25 score and a closeness never have to be compared: each passage
 * gets the sum of 1 / (60 + its place) over the rankings it is in, the usual reciprocal rank fusion.
 */
export function fuse(byWords: readonly Scored[], byMeaning: readonly Scored[]): { index: number; by: Hit["by"] }[] {
  const score = new Map<number, number>();
  const how = new Map<number, Hit["by"]>();
  for (const [ranking, name] of [[byWords, "words"], [byMeaning, "meaning"]] as const) {
    for (const [place, item] of ranking.entries()) {
      score.set(item.index, (score.get(item.index) ?? 0) + 1 / (60 + place));
      how.set(item.index, how.has(item.index) ? "both" : name);
    }
  }
  return [...score].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([index]) => ({ index, by: how.get(index) as Hit["by"] }));
}

/** How pages are being found, and why not by meaning when they are not. */
export interface SearchStatus {
  /** Whether pages are found by meaning as well as by words. True only once the model service has made an embedding. */
  meaning: boolean;
  /** The embedding model, when one is set. */
  model?: string;
  /** Why search by meaning is off, in words for the person. */
  reason?: string;
  /** Passages the wiki's pages were cut into at the last look, and how many of them have been embedded. */
  passages: number;
  embedded: number;
}

/** The vectors as they are kept between starts: the model they came from, and each one as base64 of 32-bit floats. */
export interface KeptVectors {
  model: string;
  vectors: Record<string, string>;
}

/** How long search by meaning is left alone after the model service refused or failed to embed. */
const RETRY_AFTER_MS = 10 * 60_000;
/** Passages embedded in one request, the most a search embeds before it answers, and the most one indexing embeds. */
const EMBED_BATCH = 32;
const EMBED_PER_INDEX = 4_096;

type Pages = readonly { slug: string; title: string; summary: string; body: string }[];

/**
 * The search over one wiki. It keeps the vectors it has been given, by the text they were made from, so a
 * passage is embedded once and again only when it changes. `load` and `save` keep them between starts.
 */
export class Retriever {
  private model = "";
  private vectors = new Map<string, Float32Array>();
  private offUntil = 0;
  private tried = false;
  private reason: string | undefined;
  private count = 0;
  private embedded = 0;
  /** Embedding is done one piece at a time, so two searches at once do not embed the same passages twice. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly options: {
      embedder?: Embedder | undefined;
      load?: () => Promise<KeptVectors | undefined>;
      save?: (kept: KeptVectors) => Promise<void>;
      now?: () => number;
    } = {},
  ) {}

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  status(): SearchStatus {
    const embedder = this.options.embedder;
    const counts = { passages: this.count, embedded: this.embedded };
    if (embedder === undefined || embedder.model === "") return { meaning: false, reason: "No embedding model is set.", ...counts, embedded: 0 };
    if (this.reason !== undefined) return { meaning: false, model: embedder.model, reason: this.reason, ...counts };
    if (!this.tried) return { meaning: false, model: embedder.model, reason: "The model service has not been asked for an embedding yet.", ...counts };
    return { meaning: true, model: embedder.model, ...counts };
  }

  private failed(error: unknown): void {
    // Search by words goes on. This is tried again later, in case the service was only briefly unwell.
    this.offUntil = this.now() + RETRY_AFTER_MS;
    this.tried = true;
    this.reason = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim().slice(0, 240) || "The model service did not make an embedding.";
  }

  private worked(): void {
    this.tried = true;
    this.reason = undefined;
    this.offUntil = 0;
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.queue.then(work, work);
    this.queue = turn.catch(() => undefined);
    return turn;
  }

  /** The embedder, when search by meaning is to be tried now. The vectors in hand are the ones of its model. */
  private async ready(force = false): Promise<Embedder | undefined> {
    const embedder = this.options.embedder;
    if (embedder === undefined || embedder.model === "") return undefined;
    if (embedder.model !== this.model) {
      // Another model: its vectors cannot be compared with the ones in hand, and what was learnt about the old one is void.
      this.model = embedder.model;
      this.vectors = new Map();
      this.tried = false;
      this.reason = undefined;
      this.offUntil = 0;
      const kept = await this.options.load?.().catch(() => undefined);
      if (kept !== undefined && kept.model === embedder.model && typeof kept.vectors === "object" && kept.vectors !== null) {
        for (const [key, packed] of Object.entries(kept.vectors)) {
          const bytes = Buffer.from(String(packed), "base64");
          if (bytes.length >= 4 && bytes.length % 4 === 0) this.vectors.set(key, new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length)));
        }
      }
    }
    return !force && this.now() < this.offUntil ? undefined : embedder;
  }

  private async keep(): Promise<void> {
    const vectors: Record<string, string> = {};
    for (const [key, vector] of this.vectors) vectors[key] = Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength).toString("base64");
    await this.options.save?.({ model: this.model, vectors }).catch(() => undefined);
  }

  /** Embed the passages that have no vector yet, at most `most` of them. Returns false when the model service would not. */
  private embedMissing(embedder: Embedder, passages: readonly Passage[], most: number, signal?: AbortSignal): Promise<boolean> {
    return this.inTurn(async () => {
      if (embedder.model !== this.model) return false;
      // The unrelated texts first: they are few, and every search by meaning leans on them.
      const texts = new Map([...UNRELATED.map((text) => [fingerprint(text), text] as const), ...passages.map((p) => [fingerprint(embedText(p)), embedText(p)] as const)]);
      const missing = [...texts.keys()].filter((key) => !this.vectors.has(key)).slice(0, most + UNRELATED.length);
      // Vectors of passages that are gone are dropped, so what is kept does not grow for ever.
      let dropped = 0;
      for (const key of [...this.vectors.keys()]) {
        if (!texts.has(key)) {
          this.vectors.delete(key);
          dropped += 1;
        }
      }
      try {
        for (let at = 0; at < missing.length; at += EMBED_BATCH) {
          const batch = missing.slice(at, at + EMBED_BATCH);
          const made = await embedder.embed(batch.map((key) => texts.get(key) as string), "passage", signal);
          if (embedder.model !== this.model) return false;
          if (made.length !== batch.length || made.some((v) => !Array.isArray(v) || v.length === 0)) throw new Error("The model service returned something other than one embedding for each text.");
          batch.forEach((key, i) => this.vectors.set(key, unit(made[i] as number[])));
          this.worked();
        }
      } catch (error) {
        // The caller giving up says nothing about the model service.
        if (signal?.aborted) throw error;
        this.failed(error);
        return false;
      } finally {
        this.embedded = passages.filter((p) => this.vectors.has(fingerprint(embedText(p)))).length;
        if (missing.length > 0 || dropped > 0) await this.keep();
      }
      return true;
    });
  }

  /** Ask the model service for one embedding, to learn whether search by meaning can be had at all. */
  async check(signal?: AbortSignal): Promise<SearchStatus> {
    const embedder = await this.ready(true);
    if (embedder === undefined) return this.status();
    try {
      const [made] = await embedder.embed(["wiki"], "question", signal);
      if (!Array.isArray(made) || made.length === 0) throw new Error("The model service returned no embedding.");
      if (embedder.model === this.model) this.worked();
    } catch (error) {
      if (signal?.aborted) throw error;
      if (embedder.model === this.model) this.failed(error);
    }
    return this.status();
  }

  /** Embed every passage that is not embedded yet, so that a search finds them ready. */
  async index(pages: Pages, signal?: AbortSignal): Promise<SearchStatus> {
    const passages = pages.flatMap(passagesOf);
    this.count = passages.length;
    const embedder = await this.ready();
    if (embedder !== undefined) await this.embedMissing(embedder, passages, EMBED_PER_INDEX, signal);
    else this.embedded = passages.filter((p) => this.vectors.has(fingerprint(embedText(p)))).length;
    return this.status();
  }

  /** The passages that answer a question, best first, found by words and, where it can be had, by meaning. */
  async search(pages: Pages, question: string, most = 6, signal?: AbortSignal): Promise<Hit[]> {
    const passages = pages.flatMap(passagesOf);
    this.count = passages.length;
    if (question.trim() === "" || passages.length === 0) return [];
    const byWords = rankByWords(passages, question);
    let byMeaning: Scored[] = [];
    const embedder = await this.ready();
    // A search embeds one batch of what is missing and answers; the rest is left to indexing.
    if (embedder !== undefined && (await this.embedMissing(embedder, passages, EMBED_BATCH, signal))) {
      try {
        const [asked] = await embedder.embed([question.slice(0, 2_000)], "question", signal);
        if (!Array.isArray(asked) || asked.length === 0) throw new Error("The model service returned no embedding.");
        if (embedder.model === this.model) {
          this.worked();
          const unrelated = UNRELATED.map((text) => this.vectors.get(fingerprint(text))).filter((v): v is Float32Array => v !== undefined);
          byMeaning = rankByMeaning(passages.map((p) => this.vectors.get(fingerprint(embedText(p)))), unit(asked), unrelated);
        }
      } catch (error) {
        if (signal?.aborted) throw error;
        if (embedder.model === this.model) this.failed(error);
      }
    }
    return fuse(byWords, byMeaning).slice(0, most).map(({ index, by }) => ({ ...(passages[index] as Passage), by }));
  }
}
