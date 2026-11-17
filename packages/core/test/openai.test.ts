import { describe, expect, it } from "vitest";
import { OpenAiProvider, type ModelRequest } from "../src/index.js";

const request: ModelRequest = { role: "developer", agent: "developer-1", model: "gpt-large", kind: "change_set", system: "You are the Developer.", prompt: "Implement T-1." };

type Call = { url: string; init: RequestInit };

/** A fetch stand-in that replays canned responses and records what was sent. */
function fakeFetch(...replies: (() => Response)[]) {
  const calls: Call[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return (replies[Math.min(calls.length - 1, replies.length - 1)] as () => Response)();
  }) as typeof fetch;
  return { impl, calls };
}

const noSleep = async () => {};
const event = (data: object | string): string => `data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`;
const delta = (content: string): string => event({ choices: [{ delta: { content } }], usage: null });

/** A stream of server-sent events, cut into network pieces wherever the test says. */
function stream(pieces: string[], status = 200): () => Response {
  return () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const piece of pieces) controller.enqueue(encoder.encode(piece));
        controller.close();
      },
    });
    return new Response(body, { status, headers: { "content-type": "text/event-stream" } });
  };
}

const said = (status: number, body: object): (() => Response) => () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const bodyOf = (call: Call | undefined): Record<string, unknown> => JSON.parse(String(call?.init.body)) as Record<string, unknown>;

describe("OpenAiProvider", () => {
  it("posts a chat request with the key as a bearer token, and reads the reply and its counts from the stream", async () => {
    const whole = delta('{"a"') + ": keep-alive\n\n" + delta(":1}") + event({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 30 } }) + event("[DONE]");
    // The bytes arrive cut in the middle of an event, as they do on a real connection.
    const { impl, calls } = fakeFetch(stream([whole.slice(0, 31), whole.slice(31, 70), whole.slice(70)]));
    const heard: string[] = [];
    const provider = new OpenAiProvider({ baseUrl: "https://api.example.com/v1/", apiKey: "secret-key", fetch: impl });

    const response = await provider.complete({ ...request, onText: (chunk) => heard.push(chunk) });

    expect(response).toEqual({ text: '{"a":1}', inputTokens: 120, outputTokens: 30 });
    expect(heard).toEqual(['{"a"', ":1}"]);
    expect(calls[0]?.url).toBe("https://api.example.com/v1/chat/completions");
    expect((calls[0]?.init.headers as Record<string, string>)["Authorization"]).toBe("Bearer secret-key");
    expect(bodyOf(calls[0])).toEqual({
      model: "gpt-large",
      stream: true,
      stream_options: { include_usage: true },
      messages: [
        { role: "system", content: "You are the Developer." },
        { role: "user", content: "Implement T-1." },
      ],
    });
  });

  it("reads a stream whose lines end the way Windows ends them", async () => {
    const { impl } = fakeFetch(stream([`data: ${JSON.stringify({ choices: [{ delta: { content: "hi" } }] })}\r\n\r\ndata: [DONE]\r\n\r\n`]));
    expect((await new OpenAiProvider({ baseUrl: "http://localhost:1234/v1", fetch: impl }).complete(request)).text).toBe("hi");
  });

  it("talks to a server on this machine without a key, and estimates the counts it does not send", async () => {
    const { impl, calls } = fakeFetch(stream([delta("hi"), event("[DONE]")]));

    const response = await new OpenAiProvider({ baseUrl: "http://localhost:1234/v1", fetch: impl }).complete(request);

    expect((calls[0]?.init.headers as Record<string, string>)["Authorization"]).toBeUndefined();
    expect(response.text).toBe("hi");
    expect(response.inputTokens).toBeGreaterThan(0);
    expect(response.outputTokens).toBeGreaterThan(0);
  });

  it("tells a watcher that the model is reasoning, however the service spells it", async () => {
    const thought: number[] = [];
    const { impl } = fakeFetch(
      stream([event({ choices: [{ delta: { reasoning_content: "hmm" } }] }), event({ choices: [{ delta: { reasoning: "well.." } }] }), delta("42"), event("[DONE]")]),
    );

    const response = await new OpenAiProvider({ baseUrl: "http://x/v1", fetch: impl }).complete({ ...request, onThinking: (chars) => thought.push(chars) });

    expect(thought).toEqual([3, 6]);
    // The reasoning is not part of the answer.
    expect(response.text).toBe("42");
  });

  it("takes a reply that was sent whole when a stream was asked for", async () => {
    const { impl } = fakeFetch(said(200, { choices: [{ message: { content: "all at once" } }], usage: { prompt_tokens: 7, completion_tokens: 3 } }));
    expect(await new OpenAiProvider({ baseUrl: "http://x/v1", fetch: impl }).complete(request)).toEqual({ text: "all at once", inputTokens: 7, outputTokens: 3 });
  });

  it("asks again without the counts when a server does not know that option", async () => {
    const { impl, calls } = fakeFetch(said(400, { error: { message: "Unrecognized request argument supplied: stream_options" } }), stream([delta("ok"), event("[DONE]")]));

    const response = await new OpenAiProvider({ baseUrl: "http://x/v1", fetch: impl, sleep: noSleep }).complete(request);

    expect(response.text).toBe("ok");
    expect(bodyOf(calls[0])["stream_options"]).toEqual({ include_usage: true });
    expect(bodyOf(calls[1])["stream_options"]).toBeUndefined();
  });

  it("says in plain words that the key was turned down, by the service's own name, and does not ask again", async () => {
    const { impl, calls } = fakeFetch(said(401, { error: { message: "Incorrect API key provided." } }));

    await expect(new OpenAiProvider({ baseUrl: "http://x/v1", apiKey: "k", label: "OpenRouter", fetch: impl, sleep: noSleep }).complete(request)).rejects.toThrow(
      "OpenRouter did not accept the key (HTTP 401: Incorrect API key provided.).",
    );
    expect(calls).toHaveLength(1);
  });

  it("names the model a service does not have", async () => {
    const { impl } = fakeFetch(said(404, { error: { message: "The model `gpt-large` does not exist" } }));
    await expect(new OpenAiProvider({ baseUrl: "http://x/v1", fetch: impl }).complete(request)).rejects.toThrow(/The model service has no model called "gpt-large" \(HTTP 404: The model `gpt-large` does not exist\)/);
  });

  it("asks again after a rate limit, and gives up after the attempts it was allowed", async () => {
    const busy = fakeFetch(said(429, { error: { message: "Rate limit reached" } }), stream([delta("later"), event("[DONE]")]));
    expect((await new OpenAiProvider({ baseUrl: "http://x/v1", fetch: busy.impl, sleep: noSleep }).complete(request)).text).toBe("later");
    expect(busy.calls).toHaveLength(2);

    const down = fakeFetch(said(503, { error: "overloaded" }));
    await expect(new OpenAiProvider({ baseUrl: "http://x/v1", label: "LM Studio", fetch: down.impl, sleep: noSleep, maxRetries: 1 }).complete(request)).rejects.toThrow(
      "LM Studio request failed after 2 attempts (HTTP 503: overloaded)",
    );
  });

  it("asks again when the service breaks the reply off part-way, and withdraws what had been shown", async () => {
    const broken = stream([delta("half a re"), event({ error: { code: 502, message: "Provider disconnected" }, choices: [{ delta: {}, finish_reason: "error" }] })]);
    const { impl, calls } = fakeFetch(broken, stream([delta("a whole reply"), event("[DONE]")]));
    let restarts = 0;
    const heard: string[] = [];

    const response = await new OpenAiProvider({ baseUrl: "http://x/v1", fetch: impl, sleep: noSleep }).complete({ ...request, onText: (chunk) => heard.push(chunk), onRestart: () => restarts++ });

    expect(response.text).toBe("a whole reply");
    expect(calls).toHaveLength(2);
    expect(restarts).toBe(1);
    expect(heard).toEqual(["half a re", "a whole reply"]);
  });

  it("says what broke a reply off when it keeps happening", async () => {
    const { impl } = fakeFetch(stream([event({ error: { message: "Provider disconnected" } })]));
    await expect(new OpenAiProvider({ baseUrl: "http://x/v1", label: "OpenRouter", fetch: impl, sleep: noSleep, maxRetries: 1 }).complete(request)).rejects.toThrow(
      "OpenRouter request failed after 2 attempts (OpenRouter broke the reply off: Provider disconnected)",
    );
  });

  it("lists the models the account may use", async () => {
    const { impl, calls } = fakeFetch(said(200, { data: [{ id: "b-model" }, { id: "a-model" }, { id: "b-model" }, { name: "no id" }] }));

    expect(await new OpenAiProvider({ baseUrl: "http://x/v1", apiKey: "k", fetch: impl }).listModels()).toEqual(["a-model", "b-model"]);
    expect(calls[0]?.url).toBe("http://x/v1/models");
    expect((calls[0]?.init.headers as Record<string, string>)["Authorization"]).toBe("Bearer k");
  });
});
