import { describe, expect, it } from "vitest";
import { OllamaEmbedder } from "../src/index.js";

interface Sent {
  url: string;
  headers: Headers;
  body: { model: string; input: string[] };
}

/** A model service that answers every embedding request the same way, and keeps what it was sent. */
function service(reply: (sent: Sent) => Response | Promise<Response>): { fetch: typeof fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  const fake: typeof fetch = async (input, init) => {
    const request = { url: String(input), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) as Sent["body"] };
    sent.push(request);
    return reply(request);
  };
  return { fetch: fake, sent };
}
const vectorsFor = (sent: Sent, extra: object = {}): Response => new Response(JSON.stringify({ model: sent.body.model, embeddings: sent.body.input.map((_, i) => [i + 1, 0.5]), ...extra }));

describe("embeddings from Ollama", () => {
  it("asks for every text in one request, with the key, and returns a vector for each", async () => {
    const { fetch, sent } = service((request) => vectorsFor(request, { prompt_eval_count: 11 }));
    const used: number[] = [];
    const embedder = new OllamaEmbedder({ model: "all-minilm", baseUrl: "https://ollama.com/", apiKey: "sk-1", fetch, onUsage: (tokens) => used.push(tokens) });
    expect(await embedder.embed(["one", "two"], "passage")).toEqual([[1, 0.5], [2, 0.5]]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe("https://ollama.com/api/embed");
    expect(sent[0]?.headers.get("authorization")).toBe("Bearer sk-1");
    expect(sent[0]?.body).toEqual({ model: "all-minilm", input: ["one", "two"] });
    // What the service counted is what is reported, for whoever keeps a limit.
    expect(used).toEqual([11]);
    expect(await embedder.embed([], "passage")).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  it("sends no key to a server that needs none, and estimates the tokens where the server does not count them", async () => {
    const { fetch, sent } = service((request) => vectorsFor(request));
    const used: number[] = [];
    await new OllamaEmbedder({ model: "all-minilm", baseUrl: "http://127.0.0.1:11434", fetch, onUsage: (tokens) => used.push(tokens) }).embed(["twelve chars"], "question");
    expect(sent[0]?.headers.has("authorization")).toBe(false);
    expect(used).toEqual([3]);
  });

  it("says first what a text is, to the models that were trained to be told", async () => {
    const { fetch, sent } = service((request) => vectorsFor(request));
    const ask = async (model: string, as: "question" | "passage"): Promise<string | undefined> => {
      await new OllamaEmbedder({ model, baseUrl: "http://h", fetch }).embed(["the text"], as);
      return sent.at(-1)?.body.input[0];
    };
    expect(await ask("nomic-embed-text:latest", "question")).toBe("search_query: the text");
    expect(await ask("nomic-embed-text:latest", "passage")).toBe("search_document: the text");
    expect(await ask("embeddinggemma", "question")).toBe("task: search result | query: the text");
    expect(await ask("embeddinggemma:300m", "passage")).toBe("title: none | text: the text");
    expect(await ask("mxbai-embed-large", "question")).toBe("Represent this sentence for searching relevant passages: the text");
    expect(await ask("mxbai-embed-large", "passage")).toBe("the text");
    // A model that is not known to want anything gets the text alone.
    expect(await ask("all-minilm", "question")).toBe("the text");
    expect(await ask("bge-m3", "passage")).toBe("the text");
  });

  it("says in plain words why no embedding was made", async () => {
    const failing = (status: number, body: string, apiKey: string | undefined = "sk-1"): OllamaEmbedder =>
      new OllamaEmbedder({ model: "embeddinggemma", baseUrl: "http://h", fetch: service(() => new Response(body, { status })).fetch, ...(apiKey === undefined ? {} : { apiKey }) });
    // The service's own words are passed on, without the JSON around them.
    await expect(failing(403, '{"error":"forbidden"}').embed(["x"], "passage")).rejects.toThrow(/^The model service does not let this key make embeddings\. It answered 403: forbidden$/);
    await expect(failing(401, "").embed(["x"], "passage")).rejects.toThrow(/^The model service does not let this key make embeddings\. It answered 401$/);
    // Where no key was sent, it is not the key that was turned away.
    await expect(new OllamaEmbedder({ model: "m", baseUrl: "http://h", fetch: service(() => new Response("no", { status: 403 })).fetch }).embed(["x"], "passage")).rejects.toThrow(
      "The model service turned the request for an embedding away. It answered 403: no",
    );
    await expect(failing(404, '{"error":"model \\"embeddinggemma\\" not found, try pulling it first"}').embed(["x"], "passage")).rejects.toThrow(
      'The model service has no embedding model called embeddinggemma. It answered 404: model "embeddinggemma" not found, try pulling it first',
    );
    await expect(failing(500, "boom").embed(["x"], "passage")).rejects.toThrow("The model service did not make an embedding with embeddinggemma. It answered 500: boom");

    const unreachable = new OllamaEmbedder({ model: "m", baseUrl: "http://h", fetch: async () => Promise.reject(new TypeError("fetch failed")) });
    await expect(unreachable.embed(["x"], "passage")).rejects.toThrow("The model service could not be reached to make an embedding.");

    const slow = new OllamaEmbedder({ model: "m", baseUrl: "http://h", timeoutMs: 20, fetch: (_input, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted")))) });
    await expect(slow.embed(["x"], "passage")).rejects.toThrow("The model service took too long to make an embedding.");
  });

  it("turns down a reply that is not one vector of numbers for each text", async () => {
    const replying = (body: unknown): OllamaEmbedder => new OllamaEmbedder({ model: "m", baseUrl: "http://h", fetch: service(() => new Response(JSON.stringify(body))).fetch });
    const wrong = "The model service did not return an embedding for each text with m.";
    await expect(replying({ embeddings: [[1, 2]] }).embed(["a", "b"], "passage")).rejects.toThrow(wrong);
    await expect(replying({ embeddings: [[]] }).embed(["a"], "passage")).rejects.toThrow(wrong);
    await expect(replying({ embeddings: [[1, "2"]] }).embed(["a"], "passage")).rejects.toThrow(wrong);
    await expect(replying({ embedding: [1, 2] }).embed(["a"], "passage")).rejects.toThrow(wrong);
    await expect(new OllamaEmbedder({ model: "m", baseUrl: "http://h", fetch: service(() => new Response("<html>")).fetch }).embed(["a"], "passage")).rejects.toThrow(wrong);
  });

  it("stops when it is told to", async () => {
    const stop = new AbortController();
    const waiting = new OllamaEmbedder({ model: "m", baseUrl: "http://h", fetch: (_input, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("stopped", "AbortError")))) });
    const asked = waiting.embed(["x"], "passage", stop.signal);
    stop.abort();
    await expect(asked).rejects.toThrow("stopped");
  });
});
