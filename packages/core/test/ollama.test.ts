import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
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
const line = (part: object): string => `${JSON.stringify(part)}\n`;

/**
 * A reply that arrives one piece at a time with a pause between pieces. After the last piece it ends, or says
 * nothing more and never ends, the way a dead connection does, or breaks.
 */
function slowBody(pieces: string[], everyMs: number, then: "end" | "hang" | "break" = "end"): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let at = 0;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const next = (): void => {
        const piece = pieces[at++];
        if (piece !== undefined) {
          controller.enqueue(encoder.encode(piece));
          timer = setTimeout(next, everyMs);
        } else if (then === "end") controller.close();
        else if (then === "break") controller.error(new Error("socket hang up"));
      };
      next();
    },
    cancel() {
      clearTimeout(timer);
    },
  });
}

describe("OllamaProvider", () => {
  it("posts a chat request with the key as a bearer token, and asks for the reply as a stream", async () => {
    const { impl, calls } = fakeFetch(ok({ message: { content: '{"a":1}' }, prompt_eval_count: 120, eval_count: 30 }));
    const provider = new OllamaProvider({ apiKey: "secret-key", fetch: impl });

    const response = await provider.complete(request);

    expect(response).toEqual({ text: '{"a":1}', inputTokens: 120, outputTokens: 30 });
    expect(calls[0]?.url).toBe("https://ollama.com/api/chat");
    expect((calls[0]?.init.headers as Record<string, string>)["Authorization"]).toBe("Bearer secret-key");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      model: "gemma4:31b",
      // Watched or not: a stream is what tells a model that is still writing from a connection that has died.
      stream: true,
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

  it("asks again when an error of the service's own ends a reply part-way, and withdraws what it had shown of it", async () => {
    const { impl, calls } = fakeFetch(
      new Response(line({ message: { content: "par" } }) + line({ error: "Internal Server Error" }), { status: 200 }),
      ok({ message: { content: "whole" }, prompt_eval_count: 3, eval_count: 2 }),
    );
    const provider = new OllamaProvider({ apiKey: "k", fetch: impl, sleep: noSleep });
    const seen: string[] = [];

    const response = await provider.complete({ ...request, onText: (chunk) => seen.push(chunk), onRestart: () => seen.push("<again>") });

    expect(response).toEqual({ text: "whole", inputTokens: 3, outputTokens: 2 });
    expect(seen).toEqual(["par", "<again>", "whole"]);
    expect(calls).toHaveLength(2);
  });

  it("gives up on an error that ends the reply every time, in the service's own words", async () => {
    const { impl, calls } = fakeFetch(new Response(line({ message: { content: "par" } }) + line({ error: "model overloaded" }), { status: 200 }));
    const provider = new OllamaProvider({ apiKey: "k", fetch: impl, sleep: noSleep });
    await expect(provider.complete(request)).rejects.toThrow(/failed after 3 attempts \(Ollama returned an error: model overloaded\)/);
    expect(calls).toHaveLength(3);
  });

  it("lets a reply take as long as it likes while it keeps arriving", async () => {
    const pieces = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => line({ message: { content: String(n) } }));
    pieces.push(line({ message: { content: "" }, done: true, prompt_eval_count: 9, eval_count: 8 }));
    const { impl, calls } = fakeFetch(new Response(slowBody(pieces, 30), { status: 200 }));
    // Nine pieces 30 ms apart take well over the 150 ms of silence that would end the attempt.
    const provider = new OllamaProvider({ apiKey: "k", fetch: impl, silenceMs: 150 });

    expect(await provider.complete(request)).toEqual({ text: "01234567", inputTokens: 9, outputTokens: 8 });
    expect(calls).toHaveLength(1);
  });

  it("counts a model's reasoning as a sign of life, though it is no part of the answer", async () => {
    const pieces = [0, 1, 2, 3, 4, 5, 6, 7].map(() => line({ message: { content: "", thinking: "hm " } }));
    pieces.push(line({ message: { content: "42" }, done: true }));
    const { impl } = fakeFetch(new Response(slowBody(pieces, 30), { status: 200 }));
    const provider = new OllamaProvider({ apiKey: "k", fetch: impl, silenceMs: 150 });
    const seen: string[] = [];
    let thought = 0;

    expect((await provider.complete({ ...request, onText: (chunk) => seen.push(chunk), onThinking: (chars) => (thought += chars) })).text).toBe("42");
    expect(seen).toEqual(["42"]);
    // Whoever is watching is told how much reasoning arrived, without being shown it.
    expect(thought).toBe(8 * "hm ".length);
  });

  it("asks again when a reply goes quiet, and withdraws what it had shown of it", async () => {
    const { impl, calls } = fakeFetch(
      new Response(slowBody([line({ message: { content: "par" } })], 1, "hang"), { status: 200 }),
      ok({ message: { content: "whole" }, prompt_eval_count: 3, eval_count: 2 }),
    );
    const provider = new OllamaProvider({ apiKey: "k", fetch: impl, sleep: noSleep, silenceMs: 40 });
    const seen: string[] = [];

    const response = await provider.complete({ ...request, onText: (chunk) => seen.push(chunk), onRestart: () => seen.push("<again>") });

    expect(response).toEqual({ text: "whole", inputTokens: 3, outputTokens: 2 });
    expect(seen).toEqual(["par", "<again>", "whole"]);
    expect(calls).toHaveLength(2);
  });

  it("asks again when the connection breaks in the middle of a reply", async () => {
    const { impl, calls } = fakeFetch(
      new Response(slowBody([line({ message: { content: "par" } })], 1, "break"), { status: 200 }),
      ok({ message: { content: "whole" } }),
    );
    const provider = new OllamaProvider({ apiKey: "k", fetch: impl, sleep: noSleep });

    expect((await provider.complete(request)).text).toBe("whole");
    expect(calls).toHaveLength(2);
  });

  it("gives up on a model that stays quiet every time, and says how long it waited", async () => {
    const { impl, calls } = fakeFetch(new Response(slowBody([], 1, "hang"), { status: 200 }));
    const provider = new OllamaProvider({ apiKey: "k", fetch: impl, sleep: noSleep, silenceMs: 30, maxRetries: 1 });

    await expect(provider.complete(request)).rejects.toThrow(/after 2 attempts \(nothing arrived for 30 ms\)/);
    expect(calls).toHaveLength(2);
  });

  it("does not wait for ever on a server that never answers", async () => {
    // It ignores the signal as well, which a real connection would not: the wait has to end all the same.
    const never = (() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    const provider = new OllamaProvider({ apiKey: "k", fetch: never, sleep: noSleep, silenceMs: 30, maxRetries: 0 });

    await expect(provider.complete(request)).rejects.toThrow(/nothing arrived for 30 ms/);
  });

  it("ends a reply that keeps arriving but is never finished", async () => {
    const encoder = new TextEncoder();
    let sent = 0;
    const endless = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          async pull(controller) {
            await new Promise((resolve) => setTimeout(resolve, 5));
            sent += 1;
            controller.enqueue(encoder.encode(line({ message: { content: "x" } })));
          },
        }),
        { status: 200 },
      )) as unknown as typeof fetch;
    const provider = new OllamaProvider({ apiKey: "k", fetch: endless, sleep: noSleep, timeoutMs: 80, silenceMs: 1000, maxRetries: 0 });

    await expect(provider.complete(request)).rejects.toThrow(/still not finished after 80 ms/);
    // The connection is let go of, so the server is not left writing to nobody.
    const then = sent;
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(sent - then).toBeLessThanOrEqual(2);
  });

  it("drops the call at once when the run is over, and does not ask again", async () => {
    const controller = new AbortController();
    const { impl, calls } = fakeFetch(new Response(slowBody([line({ message: { content: "par" } })], 1, "hang"), { status: 200 }));
    const provider = new OllamaProvider({ apiKey: "k", fetch: impl, sleep: noSleep });
    const seen: string[] = [];

    const waiting = provider.complete({
      ...request,
      signal: controller.signal,
      onText: (chunk) => {
        seen.push(chunk);
        controller.abort();
      },
      onRestart: () => seen.push("<again>"),
    });

    await expect(waiting).rejects.toThrow(/the run ended/);
    expect(seen).toEqual(["par"]);
    expect(calls).toHaveLength(1);
  });

  it("holds to all of this over a real connection", async () => {
    let asked = 0;
    // The first reply says a few words and then nothing more, the second breaks off, and the third is slow
    // but alive: it reasons for a while before it answers.
    const server = createServer((req, res) => {
      req.resume();
      asked += 1;
      res.writeHead(200, { "Content-Type": "application/x-ndjson" });
      res.write(line({ message: { content: "par" } }));
      if (asked === 1) return;
      if (asked === 2) return void setTimeout(() => res.destroy(), 20);
      let sent = 0;
      const timer = setInterval(() => {
        sent += 1;
        if (sent <= 10) return void res.write(line({ message: { content: "", thinking: "hm " } }));
        clearInterval(timer);
        res.end(line({ message: { content: "tial" }, done: true, prompt_eval_count: 5, eval_count: 7 }));
      }, 30);
      res.on("close", () => clearInterval(timer));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const provider = new OllamaProvider({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, sleep: noSleep, silenceMs: 150 });
      const seen: string[] = [];

      const response = await provider.complete({ ...request, onText: (chunk) => seen.push(chunk), onRestart: () => seen.push("<again>") });

      expect(response).toEqual({ text: "partial", inputTokens: 5, outputTokens: 7 });
      expect(seen).toEqual(["par", "<again>", "par", "<again>", "par", "tial"]);
      expect(asked).toBe(3);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("makes no request for a run that is already over", async () => {
    const controller = new AbortController();
    controller.abort();
    const { impl, calls } = fakeFetch(ok({ message: { content: "late" } }));
    const provider = new OllamaProvider({ apiKey: "k", fetch: impl });

    await expect(provider.complete({ ...request, signal: controller.signal })).rejects.toThrow(/the run ended/);
    expect(calls).toHaveLength(0);
  });
});
