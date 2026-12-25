import { describe, expect, it } from "vitest";
import {
  BackedProvider,
  RoutedProvider,
  SWITCHYARD_SESSION,
  SWITCHYARD_TASK,
  inSession,
  switchyardProvider,
  switchyardTask,
  type ModelProvider,
  type ModelRequest,
} from "../src/index.js";

const request: ModelRequest = { role: "developer", agent: "developer-1", model: "default", kind: "change_set", system: "You are the Developer.", prompt: "Implement T-1." };

type Call = { url: string; headers: Record<string, string> };

function fakeFetch(...replies: (() => Response)[]) {
  const calls: Call[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
    return (replies[Math.min(calls.length - 1, replies.length - 1)] as () => Response)();
  }) as typeof fetch;
  return { impl, calls };
}

const answered = (text: string, by: Record<string, string> = {}): (() => Response) => () =>
  new Response(
    [{ choices: [{ delta: { content: text } }] }, { choices: [], usage: { prompt_tokens: 11, completion_tokens: 4 } }].map((part) => `data: ${JSON.stringify(part)}\n\n`).join("") + "data: [DONE]\n\n",
    { status: 200, headers: { "content-type": "text/event-stream", ...by } },
  );
const refused = (status: number, message: string, code: string): (() => Response) => () =>
  new Response(JSON.stringify({ error: { message, type: "rate_limit_error", code } }), { status, headers: { "content-type": "application/json" } });

const noSleep = async (): Promise<void> => {};

describe("Switchyard", () => {
  it("tells it what each call is for and which run it belongs to, beside the key", async () => {
    const { impl, calls } = fakeFetch(answered("done"));
    const provider = switchyardProvider({ baseUrl: "http://switchyard:8080/v1/", apiKey: "sk-sy-abc.secret", fetch: impl });

    const reply = await provider.complete({ ...request, session: "run:20261218173012-a1b2c3" });

    expect(reply).toEqual({ text: "done", inputTokens: 11, outputTokens: 4 });
    expect(calls[0]?.url).toBe("http://switchyard:8080/v1/chat/completions");
    expect(calls[0]?.headers).toMatchObject({
      Authorization: "Bearer sk-sy-abc.secret",
      [SWITCHYARD_TASK]: "ensemble.developer.change_set",
      [SWITCHYARD_SESSION]: "run:20261218173012-a1b2c3",
    });
  });

  it("names the task by role and kind, and sends no session it was not given", async () => {
    expect(switchyardTask({ ...request, role: "aide", kind: "chat" })).toBe("ensemble.aide.chat");
    expect(switchyardTask({ ...request, role: "product_owner", kind: "prd" })).toBe("ensemble.product_owner.prd");
    const { impl, calls } = fakeFetch(answered("ok"));
    await switchyardProvider({ baseUrl: "http://switchyard:8080/v1", apiKey: "k", fetch: impl }).complete(request);
    expect(Object.keys(calls[0]?.headers ?? {})).not.toContain(SWITCHYARD_SESSION);
  });

  it("says which model answered where a route was asked for, and nothing where that model was", async () => {
    const by = { "X-Switchyard-Route": "ensemble", "X-Switchyard-Provider": "anthropic", "X-Switchyard-Model": "claude-haiku-5-5" };
    const { impl } = fakeFetch(answered("done", by));
    const provider = switchyardProvider({ baseUrl: "http://switchyard:8080/v1", apiKey: "k", fetch: impl });

    expect((await provider.complete({ ...request, model: "ensemble" })).model).toBe("anthropic/claude-haiku-5-5");
    expect(await provider.complete({ ...request, model: "anthropic/claude-haiku-5-5" })).toEqual({ text: "done", inputTokens: 11, outputTokens: 4 });

    // Among the services the name has Switchyard in front, which is how a run asks for that model by itself. Where
    // a backup of Ensemble's own took the call, it is still the model behind the backup's name that is said.
    const failing: ModelProvider = { name: "o", complete: () => Promise.reject(new Error("down")) };
    const services = new RoutedProvider(new Map<string, ModelProvider>([["switchyard", provider], ["ollama", failing]]), "ollama");
    expect((await services.complete({ ...request, model: "switchyard/ensemble" })).model).toBe("switchyard/anthropic/claude-haiku-5-5");
    const backed = new BackedProvider(services, { backups: () => ["switchyard/ensemble"] });
    expect((await backed.complete({ ...request, model: "gemma4:31b" })).model).toBe("switchyard/anthropic/claude-haiku-5-5");
  });

  it("does not ask again once the key's daily budget is spent, and says so plainly", async () => {
    const { impl, calls } = fakeFetch(refused(429, "this key has spent its daily budget", "budget_exceeded"));
    const provider = switchyardProvider({ baseUrl: "http://switchyard:8080/v1", apiKey: "k", fetch: impl, sleep: noSleep });

    await expect(provider.complete(request)).rejects.toThrow(/Switchyard says this key has spent its daily budget/);
    expect(calls).toHaveLength(1);
  });

  it("asks again after a rate limit, as it would any service", async () => {
    const { impl, calls } = fakeFetch(refused(429, "rate limit of 60 requests per minute reached", "rate_limit_exceeded"), answered("later"));
    const provider = switchyardProvider({ baseUrl: "http://switchyard:8080/v1", apiKey: "k", fetch: impl, sleep: noSleep });

    expect((await provider.complete(request)).text).toBe("later");
    expect(calls).toHaveLength(2);
  });

  it("says which model a key may not call, rather than blaming the key", async () => {
    const { impl } = fakeFetch(refused(403, "this key may not use 'strong'", "model_not_allowed"));
    const provider = switchyardProvider({ baseUrl: "http://switchyard:8080/v1", apiKey: "k", fetch: impl, sleep: noSleep });

    await expect(provider.complete({ ...request, model: "strong" })).rejects.toThrow(/Switchyard does not let this key call "strong"/);
  });

  it("keeps a run's session through the services and the backups", async () => {
    const seen: ModelRequest[] = [];
    const failing: ModelProvider = { name: "first", complete: () => Promise.reject(new Error("down")) };
    const recording: ModelProvider = {
      name: "second",
      complete: (call) => {
        seen.push(call);
        return Promise.resolve({ text: "ok", inputTokens: 1, outputTokens: 1 });
      },
    };
    const services = new RoutedProvider(new Map([["switchyard", { name: "s", complete: (call: ModelRequest) => (call.model === "flaky" ? failing : recording).complete(call) }]]), "ollama");
    const provider = inSession(new BackedProvider(services, { backups: () => ["switchyard/steady"] }), "run:7");

    await provider.complete({ ...request, model: "switchyard/flaky" });

    expect(seen).toHaveLength(1);
    expect(seen[0]?.session).toBe("run:7");
    expect(seen[0]?.model).toBe("steady");
  });

  it("leaves a session already named on a call as it is", async () => {
    const seen: ModelRequest[] = [];
    const provider = inSession({ name: "r", complete: (call) => (seen.push(call), Promise.resolve({ text: "", inputTokens: 0, outputTokens: 0 })) }, "run:outer");
    await provider.complete({ ...request, session: "chat:inner" });
    expect(seen[0]?.session).toBe("chat:inner");
  });
});
