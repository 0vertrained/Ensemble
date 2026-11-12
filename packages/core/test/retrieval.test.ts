import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  Retriever,
  UNRELATED,
  Wiki,
  fingerprint,
  fuse,
  passagesOf,
  rankByMeaning,
  rankByWords,
  stem,
  terms,
  type Embedder,
  type KeptVectors,
  type Passage,
} from "../src/index.js";

const page = (title: string, body: string, summary = ""): { slug: string; title: string; summary: string; body: string } => ({
  slug: title.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
  title,
  summary,
  body,
});
const passage = (title: string, text: string, summary = ""): Passage => ({ slug: title.toLowerCase().replace(/[^a-z0-9]+/g, "-"), title, summary, text });

describe("the words of a text", () => {
  it("folds the endings of a word, so that its forms match", () => {
    expect(["tests", "tested", "testing", "test"].map(stem)).toEqual(["test", "test", "test", "test"]);
    expect(stem("releases")).toBe(stem("release"));
    expect(stem("class")).toBe("class");
    expect(terms("How are the tests run, and what is being tested?")).toEqual(["test", "run", "test"]);
  });

  it("leaves out the words every sentence has", () => {
    expect(terms("The people who can see it should always look through it again")).toEqual([]);
    expect(terms("Stop writing customer passwords")).toEqual(["stop", "writ", "customer", "password"]);
  });
});

describe("cutting a page into passages", () => {
  it("starts a passage at a heading, and keeps a short section with what follows", () => {
    const long = "Words about the first matter, enough of them to stand alone as a passage of the page. ".repeat(4).trim();
    const cut = passagesOf(page("Handbook", `${long}\n\n## Slugs\n\nA slug is lower case.\n\n## Truncating\n\nCut at a word boundary.`));
    expect(cut.map((p) => p.text)).toEqual([long, "## Slugs\n\nA slug is lower case.\n\n## Truncating\n\nCut at a word boundary."]);
    expect(cut.every((p) => p.slug === "handbook" && p.title === "Handbook")).toBe(true);
  });

  it("says which heading a passage sits under when a long section is cut in two", () => {
    const paragraph = (n: number): string => `Paragraph ${n} of the section. ${"It goes on for a while about the same thing. ".repeat(8)}`.trim();
    const cut = passagesOf(page("Notes", `## Deploying\n\n${paragraph(1)}\n\n${paragraph(2)}\n\n${paragraph(3)}`));
    expect(cut.length).toBeGreaterThan(1);
    expect(cut[0]?.under).toBeUndefined();
    expect(cut.slice(1).every((p) => p.under === "Deploying")).toBe(true);
  });

  it("keeps a code block whole, and does not take a comment in it for a heading", () => {
    const filler = "Something to say before the code, long enough that a heading after it would start a new passage. ".repeat(3).trim();
    const code = "```sh\n# install first\n\nnpm install\n\n# then test\n\nnpm test\n```";
    const cut = passagesOf(page("Setup", `${filler}\n\n${code}\n\nAfter the code.`));
    expect(cut.filter((p) => p.text.includes("```")).length).toBe(1);
    expect(cut.find((p) => p.text.includes("```"))?.text).toContain(code);
  });

  it("gives a page with no text one passage, to be found by its title", () => {
    expect(passagesOf(page("Empty", ""))).toEqual([{ slug: "empty", title: "Empty", summary: "", text: "" }]);
  });
});

describe("ranking by words", () => {
  const passages = [
    passage("Text utilities", "Helpers are ES modules. A slug is lower case with hyphens.", "Conventions for the slugify and truncate helpers."),
    passage("Testing", "node --test runs every test file. Tests never touch the network.", "How tests are run."),
    passage("Logging", "Keys, tokens and passwords are never logged, not even shortened.", "What is written to the log."),
    passage("Lunch", "We also add salt, and the long table is by the window.", "Where the team eats."),
    passage("API pagination", "List endpoints return a cursor.", "How list endpoints hand out long results."),
  ];
  const found = (question: string): string[] => rankByWords(passages, question).map((hit) => (passages[hit.index] as Passage).title);

  it("puts the passage that shares the most telling words first", () => {
    expect(found("Add a slugify function to the text utilities")).toEqual(["Text utilities"]);
    expect(found("How are the tests run?")).toEqual(["Testing"]);
  });

  it("does not count a passage that shares one stray word with a long question", () => {
    // "long" is in two pages, and "add" and "text" are words any request has.
    expect(found("Shorten long product names on the card so they fit")).toEqual(["Logging"]);
    expect(found("Add more text to the long description of the card")).toEqual([]);
  });

  it("lets one long word find a passage when the word names the page or hardly any passage holds it", () => {
    expect(found("Stop writing customer passwords into the server output")).toEqual(["Logging"]);
    expect(found("The orders screen needs pagination")).toEqual(["API pagination"]);
  });

  it("finds by a single word when a single word is all that was asked", () => {
    expect(found("cursor")).toEqual(["API pagination"]);
    expect(found("salt")).toEqual(["Lunch"]);
  });

  it("finds nothing for a question of common words, or for none", () => {
    expect(found("and the with for what about it")).toEqual([]);
    expect(found("")).toEqual([]);
    expect(rankByWords([], "slugify")).toEqual([]);
  });
});

/** A vector of unit length that is `close` to the first axis and otherwise points along an axis of its own. */
const at = (close: number, own: number, size = 40): Float32Array => {
  const v = new Float32Array(size);
  v[0] = close;
  v[own] = Math.sqrt(1 - close * close);
  return v;
};
const asked = at(1, 1);

describe("ranking by meaning", () => {
  const ranked = (scores: number[], unrelated: number[] = []): number[] =>
    rankByMeaning(scores.map((s, i) => at(s, i + 1)), asked, unrelated.map((s, i) => at(s, scores.length + i + 1))).map((hit) => hit.index);

  it("finds the passage that stands out from the rest, whatever the model's scale", () => {
    // One model puts unrelated texts near 0.05, another near 0.55. The passage that answers stands out in both.
    expect(ranked([0.03, 0.42, 0.06, 0.01, 0.08, 0.04, 0.05, 0.02])).toEqual([1]);
    expect(ranked([0.53, 0.74, 0.56, 0.51, 0.58, 0.54, 0.55, 0.52])).toEqual([1]);
  });

  it("finds nothing when no passage stands out, however close they all are", () => {
    expect(ranked([0.53, 0.58, 0.56, 0.51, 0.57, 0.54, 0.55, 0.52])).toEqual([]);
    expect(ranked([0.03, 0.09, 0.06, 0.01, 0.08, 0.04, 0.05, 0.02])).toEqual([]);
  });

  it("keeps the passages near the best one, best first, and drops the tail", () => {
    expect(ranked([0.5, 0.8, 0.74, 0.5, 0.62, 0.5, 0.5, 0.5, 0.5, 0.5])).toEqual([1, 2]);
  });

  it("leans on texts about nothing when the wiki is too small to show what unrelated is", () => {
    const nothing = [0.5, 0.52, 0.48, 0.51, 0.49, 0.5, 0.53, 0.47];
    expect(ranked([0.8], nothing)).toEqual([0]);
    expect(ranked([0.55], nothing)).toEqual([]);
    // With neither enough passages nor those texts, there is nothing to stand out from.
    expect(ranked([0.8, 0.5])).toEqual([]);
  });

  it("skips a passage that has no vector yet", () => {
    const vectors = [undefined, at(0.8, 2), ...[3, 4, 5, 6, 7, 8].map((own) => at(0.5, own))];
    expect(rankByMeaning(vectors, asked).map((hit) => hit.index)).toEqual([1]);
  });
});

describe("merging the two rankings", () => {
  it("puts a passage both found above one that only one found, and says how each was found", () => {
    const words = [{ index: 4, score: 9 }, { index: 2, score: 5 }];
    const meaning = [{ index: 7, score: 0.9 }, { index: 2, score: 0.8 }];
    expect(fuse(words, meaning)).toEqual([{ index: 2, by: "both" }, { index: 4, by: "words" }, { index: 7, by: "meaning" }]);
    expect(fuse(words, [])).toEqual([{ index: 4, by: "words" }, { index: 2, by: "words" }]);
    expect(fuse([], [])).toEqual([]);
  });
});

/**
 * An embedder that knows a few subjects by more than one name, which is what an embedding model adds to a search:
 * "web address" and "slug" land on the same axis. Every text also gets an axis of its own, so two texts with no
 * subject in common are unrelated.
 */
class SubjectEmbedder implements Embedder {
  calls: { texts: string[]; as: string }[] = [];
  fail: string | undefined;
  constructor(readonly model = "subjects-1") {}
  private static readonly SUBJECTS = [
    ["slug", "web address", "headline"],
    ["test", "check our work"],
    ["release", "ship"],
    ["lunch", "noodle", "hungry"],
  ];
  async embed(texts: string[], as: "question" | "passage"): Promise<number[][]> {
    this.calls.push({ texts: [...texts], as });
    if (this.fail !== undefined) throw new Error(this.fail);
    return texts.map((text) => {
      const v = new Array<number>(4 + 512).fill(0);
      SubjectEmbedder.SUBJECTS.forEach((names, i) => {
        if (names.some((name) => text.toLowerCase().includes(name))) v[i] = 1;
      });
      v[4 + (Number.parseInt(fingerprint(text).slice(0, 6), 16) % 512)] = 0.7;
      return v;
    });
  }
  embedded(as: "question" | "passage"): string[] {
    return this.calls.filter((call) => call.as === as).flatMap((call) => call.texts);
  }
}

const pages = [
  page("Text utilities", "A slug is lower case, words joined by single hyphens.", "Conventions for helpers."),
  page("Testing", "node --test runs every test file.", "How tests are run."),
  page("Release checklist", "The changelog has an entry before a release is tagged.", "Before a version goes out."),
  page("Lunch", "The noodle place on the corner.", "Where the team eats."),
];
const titles = (hits: { title: string; by: string }[]): string[] => hits.map((hit) => `${hit.title} (${hit.by})`);

describe("searching a wiki", () => {
  it("finds by words alone when there is no embedding model, and says so", async () => {
    const search = new Retriever();
    expect(titles(await search.search(pages, "Where does a slug get its hyphens?"))).toEqual(["Text utilities (words)"]);
    expect(await search.search(pages, "Turn a headline into a web address")).toEqual([]);
    expect(search.status()).toEqual({ meaning: false, reason: "No embedding model is set.", passages: 4, embedded: 0 });
  });

  it("finds a page that says the right thing in other words, once there are embeddings", async () => {
    const embedder = new SubjectEmbedder();
    const search = new Retriever({ embedder });
    expect(titles(await search.search(pages, "Turn a headline into a web address"))).toEqual(["Text utilities (meaning)"]);
    expect(titles(await search.search(pages, "What do we do before we ship?"))).toEqual(["Release checklist (meaning)"]);
    // Words and meaning agreeing put a passage first.
    expect(titles(await search.search(pages, "Which test runs for a slug?"))[0]).toMatch(/\(both\)$/);
    // A question about nothing the wiki holds finds nothing: being embedded is not being relevant.
    expect(await search.search(pages, "What is the capital of Australia?")).toEqual([]);
    expect(search.status()).toEqual({ meaning: true, model: "subjects-1", passages: 4, embedded: 4 });
  });

  it("embeds a passage once, and again only when its text changes", async () => {
    const embedder = new SubjectEmbedder();
    const search = new Retriever({ embedder });
    await search.search(pages, "slug");
    // The pages' passages, and the texts about nothing that steady a small wiki.
    expect(embedder.embedded("passage")).toHaveLength(pages.length + UNRELATED.length);
    await search.search(pages, "release");
    expect(embedder.embedded("passage")).toHaveLength(pages.length + UNRELATED.length);
    expect(embedder.embedded("question")).toEqual(["slug", "release"]);

    const changed = [...pages.slice(0, 3), page("Lunch", "Fridays someone cooks.", "Where the team eats.")];
    await search.search(changed, "lunch");
    expect(embedder.embedded("passage").slice(-1)).toEqual(["Lunch\nWhere the team eats.\n\nFridays someone cooks."]);
    expect(embedder.embedded("passage")).toHaveLength(pages.length + UNRELATED.length + 1);
  });

  it("keeps its vectors between starts, and drops those of passages that are gone", async () => {
    let kept: KeptVectors | undefined;
    const store = { load: async () => kept, save: async (vectors: KeptVectors) => void (kept = vectors) };
    const first = new SubjectEmbedder();
    await new Retriever({ embedder: first, ...store }).index(pages);
    expect(kept?.model).toBe("subjects-1");
    expect(Object.keys(kept?.vectors ?? {})).toHaveLength(pages.length + UNRELATED.length);

    // Another start: nothing is embedded again but the question.
    const second = new SubjectEmbedder();
    const search = new Retriever({ embedder: second, ...store });
    expect(titles(await search.search(pages, "Turn a headline into a web address"))).toEqual(["Text utilities (meaning)"]);
    expect(second.embedded("passage")).toEqual([]);

    await search.index(pages.slice(0, 2));
    expect(Object.keys(kept?.vectors ?? {})).toHaveLength(2 + UNRELATED.length);
  });

  it("does not compare the vectors of one model with another's", async () => {
    let kept: KeptVectors | undefined;
    const store = { load: async () => kept, save: async (vectors: KeptVectors) => void (kept = vectors) };
    await new Retriever({ embedder: new SubjectEmbedder("subjects-1"), ...store }).index(pages);
    const other = new SubjectEmbedder("subjects-2");
    const search = new Retriever({ embedder: other, ...store });
    await search.search(pages, "slug");
    expect(other.embedded("passage")).toHaveLength(pages.length + UNRELATED.length);
    expect(kept?.model).toBe("subjects-2");
  });

  it("goes on by words when the model service will not embed, says why, and tries again later", async () => {
    let now = 1_000_000;
    const embedder = new SubjectEmbedder();
    embedder.fail = "The model service does not let this key make embeddings. It answered 403";
    const search = new Retriever({ embedder, now: () => now });

    expect(titles(await search.search(pages, "Where does a slug get its hyphens?"))).toEqual(["Text utilities (words)"]);
    expect(search.status()).toMatchObject({ meaning: false, model: "subjects-1", reason: "The model service does not let this key make embeddings. It answered 403" });
    const tried = embedder.calls.length;

    // Not asked again for a while: a search does not pay for a refusal every time.
    now += 9 * 60_000;
    await search.search(pages, "slug");
    expect(embedder.calls.length).toBe(tried);

    // Later it is, and if the service has come round, search by meaning is back.
    now += 2 * 60_000;
    embedder.fail = undefined;
    expect(titles(await search.search(pages, "Turn a headline into a web address"))).toEqual(["Text utilities (meaning)"]);
    expect(search.status()).toMatchObject({ meaning: true, embedded: 4 });
  });

  it("does not hold it against the model service when whoever asked gives up", async () => {
    const hanging: Embedder = {
      model: "slow-1",
      // Like a request that never comes back: it ends only when it is called off.
      embed: (_texts, _as, signal) =>
        new Promise((_resolve, reject) => {
          const off = (): void => reject(new DOMException("stopped", "AbortError"));
          if (signal?.aborted) off();
          else signal?.addEventListener("abort", off);
        }),
    };
    const search = new Retriever({ embedder: hanging });
    const stop = new AbortController();
    const asked = search.search(pages, "slug", 6, stop.signal);
    setTimeout(() => stop.abort(), 20);
    await expect(asked).rejects.toThrow("stopped");
    // Search by meaning was not switched off for ten minutes by a run that was stopped.
    expect(search.status()).toMatchObject({ meaning: false, reason: "The model service has not been asked for an embedding yet." });
  });

  it("learns whether embeddings can be had by asking for one", async () => {
    const embedder = new SubjectEmbedder();
    const search = new Retriever({ embedder });
    expect(search.status()).toMatchObject({ meaning: false, reason: "The model service has not been asked for an embedding yet." });
    expect(await search.check()).toMatchObject({ meaning: true, model: "subjects-1" });
    embedder.fail = "The model service has no embedding model called subjects-1. It answered 404";
    expect(await search.check()).toMatchObject({ meaning: false, reason: "The model service has no embedding model called subjects-1. It answered 404" });
  });

  it("embeds a new page without making the write wait, once embeddings are known to work", async () => {
    const embedder = new SubjectEmbedder();
    const wiki = await Wiki.open(await mkdtemp(path.join(tmpdir(), "ensemble-retrieval-wiki-")), { embedder });
    await wiki.write({ title: "Text utilities", summary: "Conventions for helpers.", body: "A slug is lower case." }, "agent");
    // Nothing has been asked of the model service yet, so nothing is embedded by a write.
    expect(embedder.calls).toEqual([]);
    expect(await wiki.prepareSearch()).toMatchObject({ meaning: true });
    expect(await wiki.reindex()).toMatchObject({ meaning: true, passages: 1, embedded: 1 });
    expect((await wiki.passages("Turn a headline into a web address")).map((hit) => `${hit.slug} ${hit.by}`)).toEqual(["text-utilities meaning"]);
    expect((await wiki.related("Turn a headline into a web address")).map((found) => found.slug)).toEqual(["text-utilities"]);
    // The vectors are kept beside the pages.
    expect(await readdir(wiki.dir)).toContain("vectors.json");
  });
});

interface Recorded {
  model: string;
  source: string;
  vectors: Record<string, string>;
}
interface TestWiki {
  pages: { title: string; summary: string; body: string }[];
  requests: { ask: string; want: string[]; kind: string; hard?: boolean }[];
}
const fixture = async <T>(name: string): Promise<T> => JSON.parse(await readFile(path.join(import.meta.dirname, "fixtures", name), "utf8")) as T;

/** What a real embedding model made of the test wiki, played back. See scripts/record-embeddings.mjs. */
class RecordedEmbedder implements Embedder {
  readonly model: string;
  constructor(private readonly recorded: Recorded) {
    this.model = recorded.model;
  }
  async embed(texts: string[], as: "question" | "passage"): Promise<number[][]> {
    return texts.map((text) => {
      const packed = this.recorded.vectors[`${as}:${fingerprint(text)}`];
      if (packed === undefined) throw new Error(`No ${this.model} vector was recorded for this ${as}. Record again with scripts/record-embeddings.mjs: ${text.slice(0, 60)}`);
      return [...new Int8Array(Buffer.from(packed, "base64"))];
    });
  }
}

/** For each request, the pages a run would be handed: those of the best passages, three at the most. */
async function handedOver(wiki: Wiki, requests: TestWiki["requests"]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const request of requests) out.set(request.ask, (await wiki.related(request.ask, 3)).map((found) => found.slug));
  return out;
}

describe("the right pages for a request, with real embedding models", () => {
  const openWith = async (embedder?: Embedder): Promise<{ wiki: Wiki; data: TestWiki }> => {
    const data = await fixture<TestWiki>("retrieval-wiki.json");
    const wiki = await Wiki.open(await mkdtemp(path.join(tmpdir(), "ensemble-recorded-wiki-")), embedder === undefined ? {} : { embedder });
    for (const written of data.pages) await wiki.write(written, "agent");
    return { wiki, data };
  };
  const answered = (data: TestWiki, found: Map<string, string[]>): number =>
    data.requests.filter((request) => request.want.length > 0 && request.want.some((slug) => found.get(request.ask)?.includes(slug))).length;

  it("finds five of the eight by words alone, because the others are asked for in other words", async () => {
    const { wiki, data } = await openWith();
    const found = await handedOver(wiki, data.requests);
    expect(data.requests.filter((request) => request.want.length > 0)).toHaveLength(8);
    expect(answered(data, found)).toBe(5);
    expect(found.get("What do we have to check before we ship?")).toEqual([]);
    for (const request of data.requests.filter((r) => r.want.length === 0)) expect(found.get(request.ask), request.ask).toEqual([]);
  });

  // Three models that put unrelated texts at very different distances: about 0.05, 0.55 and 0.45.
  for (const model of ["all-minilm", "nomic-embed-text", "embeddinggemma"]) {
    it(`finds seven of the eight with ${model}, and nothing for a request the wiki has nothing on`, async () => {
      const { wiki, data } = await openWith(new RecordedEmbedder(await fixture<Recorded>(`embeddings-${model}.json`)));
      expect(await wiki.reindex()).toMatchObject({ meaning: true, model, passages: 14, embedded: 14 });
      const found = await handedOver(wiki, data.requests);
      for (const request of data.requests) {
        const pagesFound = found.get(request.ask) ?? [];
        if (request.want.length === 0) expect(pagesFound, request.ask).toEqual([]);
        else if (request.hard !== true) expect(pagesFound.some((slug) => request.want.includes(slug)), `${request.ask} found ${pagesFound.join(", ") || "nothing"}`).toBe(true);
      }
      expect(answered(data, found)).toBe(7);
      // A page asked for in words the page does not use is found by its meaning.
      const inOtherWords = await wiki.passages("What do we have to check before we ship?", 3);
      expect(inOtherWords.map((hit) => `${hit.slug} ${hit.by}`)).toEqual(["release-checklist meaning"]);
    });
  }
});
