import { describe, expect, it } from "vitest";
import { OllamaProvider, type ModelRequest } from "../src/index.js";

const request: ModelRequest = {
  role: "developer",
  agent: "developer-1",
  model: "gemma4:31b",
  kind: "change_set",
  system: "You are the Developer.",
  prompt: "Implement T-1.",
};

type Call = { url: string; init: RequestInit };

/** A fetch stand-in that replays canned responses and records what was sent. */
function fakeFetch(...replies: (Response | Error)[]) {
  const calls: Call[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
    if (reply instanceof Error) throw reply;
    return (reply as Response).clone();
  }) as typeof fetch;
  return { impl, calls };
}

const ok = (body: object) => new Response(JSON.stringify(body), { status: 200 });
const noSleep = async () => {};

describe("OllamaProvider", () => {
  it("posts a non-streaming chat request with the key as a bearer token", async () => {
    const { impl, calls } = fakeFetch(ok({ message: { content: '{"a":1}' }, prompt_eval_count: 120, eval_count: 30 }));
    const provider = new OllamaProvider({ apiKey: "secret-key", fetch: impl });

    const response = await provider.complete(request);

    expect(response).toEqual({ text: '{"a":1}', inputTokens: 120, outputTokens: 30 });
    expect(calls[0]?.url).toBe("https://ollama.com/api/chat");
    expect((calls[0]?.init.headers as Record<string, string>)["Authorization"]).toBe("Bearer secret-key");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      model: "gemma4:31b",
      stream: false,
      messages: [
        { role: "system", content: "You are the Developer." },
        { role: "user", content: "Implement T-1." },
      ],
    });
  });

  it("talks to a local server without a key", async () => {
    const { impl, calls } = fakeFetch(ok({ message: { content: "hi" } }));
    const provider = new OllamaProvider({ baseUrl: "http://localhost:11434/", fetch: impl });

    const response = await provider.complete(request);

    expect(calls[0]?.url).toBe("http://localhost:11434/api/chat");
    expect((calls[0]?.init.headers as Record<string, string>)["Authorization"]).toBeUndefined();
    // No counts in the reply, so both sides are estimated rather than reported as zero.
    expect(response.inputTokens).toBeGreaterThan(0);
    expect(response.outputTokens).toBeGreaterThan(0);
  });

  it("refuses to target the cloud without a key", () => {
    expect(() => new OllamaProvider()).toThrow(/OLLAMA_API_KEY/);
  });

  it("retries a rate limit and a dropped connection, then succeeds", async () => {
    const { impl, calls } = fakeFetch(
      new Response("slow down", { status: 429 }),
      new Error("socket hang up"),
      ok({ message: { content: "done" }, prompt_eval_count: 1, eval_count: 1 }),
    );
    const provider = new OllamaProvider({ apiKey: "k", fetch: impl, sleep: noSleep });

    expect((await provider.complete(request)).text).toBe("done");
    expect(calls).toHaveLength(3);
  });

  it("gives up after its retries with the last failure in the message", async () => {
    const { impl, calls } = fakeFetch(new Response("overloaded", { status: 503 }));
    const provider = new OllamaProvider({ apiKey: "k", fetch: impl, sleep: noSleep, maxRetries: 1 });

    await expect(provider.complete(request)).rejects.toThrow(/failed after 2 attempts \(HTTP 503: overloaded\)/);
    expect(calls).toHaveLength(2);
  });

  it("does not retry a rejected key, and never echoes the key", async () => {
    const { impl, calls } = fakeFetch(new Response("unauthorized", { status: 401 }));
    const provider = new OllamaProvider({ apiKey: "secret-key", fetch: impl, sleep: noSleep });

    const error = await provider.complete(request).catch((e: Error) => e);
    expect((error as Error).message).toMatch(/rejected the API key/);
    expect((error as Error).message).not.toContain("secret-key");
    expect(calls).toHaveLength(1);
  });

  it("names the model when the server does not have it", async () => {
    const { impl } = fakeFetch(new Response("model not found", { status: 404 }));
    const provider = new OllamaProvider({ apiKey: "k", fetch: impl });
    await expect(provider.complete(request)).rejects.toThrow(/does not know the model "gemma4:31b"/);
  });

  it("lists the models the account can use", async () => {
    const { impl, calls } = fakeFetch(ok({ models: [{ name: "kimi-k2.6:cloud" }, { model: "gemma4:31b" }, { name: "gemma4:31b" }, {}] }));
    const provider = new OllamaProvider({ apiKey: "secret-key", fetch: impl });

    expect(await provider.listModels()).toEqual(["gemma4:31b", "kimi-k2.6:cloud"]);
    expect(calls[0]?.url).toBe("https://ollama.com/api/tags");
    expect((calls[0]?.init.headers as Record<string, string>)["Authorization"]).toBe("Bearer secret-key");
  });

  it("says so when the models cannot be listed", async () => {
    const { impl } = fakeFetch(new Response("nope", { status: 401 }));
    await expect(new OllamaProvider({ apiKey: "k", fetch: impl }).listModels()).rejects.toThrow(/could not list models \(HTTP 401\)/);
  });

  it("streams a reply piece by piece when someone is watching", async () => {
    const lines = [
      { message: { content: '{"a"' } },
      { message: { content: ":1}" } },
      { message: { content: "" }, done: true, prompt_eval_count: 40, eval_count: 6 },
    ].map((l) => JSON.stringify(l));
    // Split mid-line, the way a network does.
    const raw = lines.join("\n") + "\n";
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const bytes = new TextEncoder().encode(raw);
        controller.enqueue(bytes.slice(0, 17));
        controller.enqueue(bytes.slice(17));
        controller.close();
      },
    });
    const { impl, calls } = fakeFetch(new Response(body, { status: 200 }));
    const provider = new OllamaProvider({ apiKey: "k", fetch: impl });
    const seen: string[] = [];

    const response = await provider.complete({ ...request, onText: (chunk) => seen.push(chunk) });

    expect(seen).toEqual(['{"a"', ":1}"]);
    expect(response).toEqual({ text: '{"a":1}', inputTokens: 40, outputTokens: 6 });
    expect(JSON.parse(String(calls[0]?.init.body)).stream).toBe(true);
  });

  it("reports an error that arrives in the middle of a stream", async () => {
    const raw = JSON.stringify({ message: { content: "par" } }) + "\n" + JSON.stringify({ error: "model overloaded" }) + "\n";
    const { impl } = fakeFetch(new Response(raw, { status: 200 }));
    const provider = new OllamaProvider({ apiKey: "k", fetch: impl });
    await expect(provider.complete({ ...request, onText: () => {} })).rejects.toThrow(/model overloaded/);
  });
});
