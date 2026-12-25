import { describe, expect, it } from "vitest";
import type { ModelRequest } from "@ensemble/core";
import { commandServices } from "../src/services.js";

const KEY = "sk-sy-0a1b2c3d4e5f.a-secret-switchyard-made";
const SWITCHYARD = { SWITCHYARD_URL: "http://127.0.0.1:8080/v1/", SWITCHYARD_API_KEY: KEY };
const ask = (model: string): ModelRequest => ({ role: "developer", agent: "developer-1", model, kind: "change_set", system: "s", prompt: "p", session: "run:1" });

/** Every service at once: each answers for its own address, and Switchyard says which model it went to. */
function web() {
  const sent: { url: string; headers: Record<string, string>; model?: string }[] = [];
  const impl = (async (url: unknown, init?: { headers?: Record<string, string>; body?: string }) => {
    const at = String(url);
    const body = init?.body === undefined ? undefined : (JSON.parse(init.body) as { model?: string });
    sent.push({ url: at, headers: init?.headers ?? {}, ...(body?.model === undefined ? {} : { model: body.model }) });
    if (at === "http://127.0.0.1:8080/v1/models") return Response.json({ data: [{ id: "ensemble" }, { id: "ollama-cloud/gemma4:31b" }] });
    if (at === "https://ollama.com/api/tags") return new Response("not now", { status: 503 });
    if (at.endsWith("/api/chat")) return new Response(`${JSON.stringify({ message: { content: "from Ollama" }, done: true, prompt_eval_count: 1, eval_count: 1 })}\n`);
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "from Switchyard" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } })}\n\ndata: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream", "X-Switchyard-Provider": "anthropic", "X-Switchyard-Model": "claude-haiku-5-5" },
    });
  }) as unknown as typeof fetch;
  return { sent, impl };
}

describe("the services a command asks", () => {
  it("are Ollama and every other the environment sets up, and each model goes to the one its name says", async () => {
    const { sent, impl } = web();
    const services = commandServices({ ...SWITCHYARD, OLLAMA_API_KEY: "an-ollama-key" }, ["switchyard/ensemble", "gemma4:31b"], impl);

    expect(services.at(["switchyard/ensemble", "switchyard/ensemble"])).toBe("Switchyard at http://127.0.0.1:8080/v1");
    expect(services.at(["switchyard/ensemble", "gemma4:31b"])).toBe("Switchyard at http://127.0.0.1:8080/v1, Ollama at https://ollama.com");

    expect(await services.provider.complete(ask("switchyard/ensemble"))).toMatchObject({ text: "from Switchyard", model: "switchyard/anthropic/claude-haiku-5-5" });
    expect((await services.provider.complete(ask("gemma4:31b"))).text).toBe("from Ollama");
    expect(sent.map(({ url, model }) => `${url} ${model}`)).toEqual(["http://127.0.0.1:8080/v1/chat/completions ensemble", "https://ollama.com/api/chat gemma4:31b"]);
    expect(sent[0]?.headers).toMatchObject({ Authorization: `Bearer ${KEY}`, "X-Switchyard-Task": "ensemble.developer.change_set", "X-Switchyard-Session": "run:1" });
  });

  it("are asked for only by a model of theirs, so nothing goes to a service that was not named", () => {
    // With Switchyard alone set up there is no way round it: a name of Ollama's is turned down before anything is asked.
    expect(() => commandServices(SWITCHYARD, ["gemma4:31b"])).toThrow(
      "The model gemma4:31b is one of Ollama's, as every name with no service in front is, and OLLAMA_API_KEY is not set (make a key at ollama.com/settings/keys). " +
        "A model of Switchyard is written with switchyard/ in front, as switchyard/ensemble is. Name it with --model or ENSEMBLE_MODEL.",
    );
    expect(commandServices(SWITCHYARD, ["switchyard/ensemble"]).at(["switchyard/ensemble"])).toBe("Switchyard at http://127.0.0.1:8080/v1");
  });

  it("say what is missing for a model of Switchyard's, and not that Ollama's key is", () => {
    for (const env of [{}, { OLLAMA_API_KEY: "an-ollama-key" }]) {
      expect(() => commandServices(env, ["switchyard/ensemble"])).toThrow(/^The model switchyard\/ensemble is one of Switchyard's, and Switchyard is not set up here\. Set SWITCHYARD_URL .* and SWITCHYARD_API_KEY to a key it made\.$/);
    }
    // Half of what it takes is told apart from none.
    expect(() => commandServices({ SWITCHYARD_URL: "http://127.0.0.1:8080/v1" }, ["switchyard/ensemble"])).toThrow(/without SWITCHYARD_API_KEY/);
    expect(() => commandServices({}, ["gemma4:31b"])).toThrow(/Ollama Cloud needs an API key/);
    // A server of one's own needs no key, and an empty name is none.
    expect(commandServices({ OLLAMA_HOST: "http://localhost:11434" }, ["gemma4:31b"]).at(["gemma4:31b"])).toBe("Ollama at http://localhost:11434");
    expect(() => commandServices({ OLLAMA_HOST: " ", OLLAMA_API_KEY: "" }, ["gemma4:31b"])).toThrow(/Ollama Cloud needs an API key/);
  });

  it("are listed by the names a run would use, each with what it offers or why it could not be asked", async () => {
    const { impl } = web();
    expect(await commandServices({ ...SWITCHYARD, OLLAMA_API_KEY: "an-ollama-key" }, [], impl).list()).toEqual([
      { name: "Ollama", address: "https://ollama.com", failed: "Ollama could not list models (HTTP 503)" },
      { name: "Switchyard", address: "http://127.0.0.1:8080/v1", models: ["switchyard/ensemble", "switchyard/ollama-cloud/gemma4:31b"] },
    ]);
  });

  it("give another harness the same model, told to Switchyard as its own and not as one of the team's roles", () => {
    const env = { ...SWITCHYARD, OLLAMA_API_KEY: "an-ollama-key", ANTHROPIC_API_KEY: "sk-ant-1" };
    const services = commandServices(env);

    expect(services.upstream("gemma4:31b")).toEqual({ model: "gemma4:31b", upstream: { url: "https://ollama.com/v1", key: "an-ollama-key" } });
    const { model, upstream } = services.upstream("switchyard/ensemble");
    expect({ model, url: upstream.url, key: upstream.key }).toEqual({ model: "ensemble", url: "http://127.0.0.1:8080/v1", key: KEY });
    expect(upstream.headersFor?.("bench:1:rename-aider")).toEqual({ "X-Switchyard-Task": "aider.developer.change_set", "X-Switchyard-Session": "bench:1:rename-aider" });
    expect(upstream.headersFor?.(undefined)).toEqual({ "X-Switchyard-Task": "aider.developer.change_set" });
    expect(upstream.answeredBy?.(new Headers({ "X-Switchyard-Provider": "ollama-cloud", "X-Switchyard-Model": "gemma4:31b" }))).toBe("switchyard/ollama-cloud/gemma4:31b");
    expect(upstream.answeredBy?.(new Headers())).toBeUndefined();
    expect(() => services.upstream("anthropic/claude-haiku-5-5")).toThrow(/Aider is given its model through an OpenAI-style API here, and Anthropic is not asked through one/);
  });
});
