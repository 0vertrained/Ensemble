import { describe, expect, it } from "vitest";
import { AnthropicProvider, type ModelRequest } from "../src/index.js";

const request: ModelRequest = { role: "developer", agent: "developer-1", model: "claude-large", kind: "change_set", system: "You are the Developer.", prompt: "Implement T-1." };

type Call = { url: string; init: RequestInit };

function fakeFetch(...replies: (() => Response)[]) {
  const calls: Call[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return (replies[Math.min(calls.length - 1, replies.length - 1)] as () => Response)();
  }) as typeof fetch;
  return { impl, calls };
}

const noSleep = async () => {};
/** One event as the service sends it: its name on one line, its data on the next. */
const event = (data: { type: string } & Record<string, unknown>): string => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`;
const text = (piece: string): string => event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: piece } });
const start = (usage: object): string => event({ type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", content: [], model: "claude-large", usage } });
const end = (usage: object): string => event({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage }) + event({ type: "message_stop" });

function stream(pieces: string[]): () => Response {
  return () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const piece of pieces) controller.enqueue(encoder.encode(piece));
        controller.close();
      },
    });
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
}

const said = (status: number, body: object): (() => Response) => () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const bodyOf = (call: Call | undefined): Record<string, unknown> => JSON.parse(String(call?.init.body)) as Record<string, unknown>;

describe("AnthropicProvider", () => {
  it("posts a message with the key and the API's date, and reads the reply and its counts from the events", async () => {
    const whole =
      start({ input_tokens: 25, cache_read_input_tokens: 100, output_tokens: 1 }) +
      event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }) +
      event({ type: "ping" }) +
      text('{"a"') +
      // A kind of event added after this was written is passed over.
      event({ type: "something_new", detail: 1 }) +
      text(":1}") +
      event({ type: "content_block_stop", index: 0 }) +
      end({ output_tokens: 15 });
    const { impl, calls } = fakeFetch(stream([whole.slice(0, 200), whole.slice(200, 333), whole.slice(333)]));
    const heard: string[] = [];

    const response = await new AnthropicProvider({ apiKey: "secret-key", fetch: impl }).complete({ ...request, onText: (chunk) => heard.push(chunk) });

    // What was read from the service's cache was still sent, and counts against the run's budget.
    expect(response).toEqual({ text: '{"a":1}', inputTokens: 125, outputTokens: 15 });
    expect(heard).toEqual(['{"a"', ":1}"]);
    expect(calls[0]?.url).toBe("https://api.anthropic.com/v1/messages");
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe("secret-key");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    expect(headers["Authorization"]).toBeUndefined();
    expect(bodyOf(calls[0])).toEqual({ model: "claude-large", max_tokens: 32_000, stream: true, system: "You are the Developer.", messages: [{ role: "user", content: "Implement T-1." }] });
  });

  it("tells a watcher that the model is reasoning, and keeps the reasoning out of the answer", async () => {
    const thought: number[] = [];
    const { impl } = fakeFetch(
      stream([
        start({ input_tokens: 9 }),
        event({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Let me see" } }),
        event({ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "EqQB" } }),
        text("21"),
        end({ output_tokens: 40 }),
      ]),
    );

    const response = await new AnthropicProvider({ apiKey: "k", fetch: impl }).complete({ ...request, onThinking: (chars) => thought.push(chars) });

    expect(thought).toEqual([10]);
    expect(response).toEqual({ text: "21", inputTokens: 9, outputTokens: 40 });
  });

  it("asks again when the service says inside the stream that it is overloaded", async () => {
    const { impl, calls } = fakeFetch(
      stream([start({ input_tokens: 9 }), text("half"), event({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } })]),
      stream([start({ input_tokens: 9 }), text("whole"), end({ output_tokens: 2 })]),
    );
    let restarts = 0;

    const response = await new AnthropicProvider({ apiKey: "k", fetch: impl, sleep: noSleep }).complete({ ...request, onText: () => {}, onRestart: () => restarts++ });

    expect(response.text).toBe("whole");
    expect(calls).toHaveLength(2);
    expect(restarts).toBe(1);
  });

  it("does not ask again when the service says the request itself is at fault", async () => {
    const { impl, calls } = fakeFetch(stream([event({ type: "error", error: { type: "invalid_request_error", message: "prompt is too long: 250000 tokens > 200000 maximum" } })]));

    await expect(new AnthropicProvider({ apiKey: "k", fetch: impl, sleep: noSleep }).complete(request)).rejects.toThrow("Anthropic returned an error: prompt is too long: 250000 tokens > 200000 maximum");
    expect(calls).toHaveLength(1);
  });

  it("asks again after the status this service uses for being overloaded", async () => {
    const { impl, calls } = fakeFetch(said(529, { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }), stream([start({ input_tokens: 1 }), text("ok"), end({ output_tokens: 1 })]));

    expect((await new AnthropicProvider({ apiKey: "k", fetch: impl, sleep: noSleep }).complete(request)).text).toBe("ok");
    expect(calls).toHaveLength(2);
  });

  it("asks for a shorter reply when the model allows less than was asked for", async () => {
    const tooLong = said(400, { type: "error", error: { type: "invalid_request_error", message: "max_tokens: 32000 > 8192, which is the maximum allowed number of output tokens for claude-small" } });
    const { impl, calls } = fakeFetch(tooLong, stream([start({ input_tokens: 1 }), text("ok"), end({ output_tokens: 1 })]));

    expect((await new AnthropicProvider({ apiKey: "k", fetch: impl, sleep: noSleep }).complete(request)).text).toBe("ok");
    expect(bodyOf(calls[0])["max_tokens"]).toBe(32_000);
    expect(bodyOf(calls[1])["max_tokens"]).toBe(8192);
  });

  it("passes on any other refusal in the service's own words, once", async () => {
    const { impl, calls } = fakeFetch(said(400, { type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } }));

    await expect(new AnthropicProvider({ apiKey: "k", fetch: impl, sleep: noSleep }).complete(request)).rejects.toThrow("Anthropic request failed (HTTP 400: Your credit balance is too low to access the Anthropic API.)");
    expect(calls).toHaveLength(1);
  });

  it("says in plain words that the key was turned down", async () => {
    const { impl } = fakeFetch(said(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }));
    await expect(new AnthropicProvider({ apiKey: "bad", fetch: impl }).complete(request)).rejects.toThrow("Anthropic did not accept the key (HTTP 401: invalid x-api-key).");
  });

  it("lists the models the account may use, from another address when one is given", async () => {
    const { impl, calls } = fakeFetch(said(200, { data: [{ id: "claude-b" }, { id: "claude-a" }], has_more: false }));

    expect(await new AnthropicProvider({ apiKey: "k", baseUrl: "http://localhost:9999/", fetch: impl }).listModels()).toEqual(["claude-a", "claude-b"]);
    expect(calls[0]?.url).toBe("http://localhost:9999/v1/models?limit=1000");
    expect((calls[0]?.init.headers as Record<string, string>)["x-api-key"]).toBe("k");
  });
});
