import { describe, expect, it } from "vitest";
import { RoutedProvider, joinModel, splitModel, type ModelProvider, type ModelRequest, type ModelResponse } from "../src/index.js";

const request: ModelRequest = { role: "developer", agent: "developer-1", model: "first", kind: "change_set", system: "s", prompt: "p" };

/** A model service that answers with the name of the model it was asked for, or fails for the models it is told to. */
function service(name: string, failing: Record<string, string> = {}) {
  const asked: string[] = [];
  const provider: ModelProvider = {
    name,
    complete(given: ModelRequest): Promise<ModelResponse> {
      asked.push(given.model);
      const failure = failing[given.model];
      if (failure !== undefined) {
        given.onText?.("half a re");
        return Promise.reject(new Error(failure));
      }
      given.onText?.(`from ${given.model}`);
      return Promise.resolve({ text: `from ${given.model} on ${name}`, inputTokens: 10, outputTokens: 5 });
    },
  };
  return { provider, asked, failing };
}

describe("a model's name", () => {
  const services = ["ollama", "anthropic", "openrouter"];

  it("says which service it is on, in front", () => {
    expect(splitModel("anthropic/claude-large", services, "ollama")).toEqual({ service: "anthropic", model: "claude-large" });
    // What follows the service is the service's own name for the model, slashes and all.
    expect(splitModel("openrouter/qwen/qwen3-coder", services, "ollama")).toEqual({ service: "openrouter", model: "qwen/qwen3-coder" });
    expect(splitModel("ollama/glm-5.3", services, "ollama")).toEqual({ service: "ollama", model: "glm-5.3" });
  });

  it("belongs to the standard service when it names none, as every name did before there was a choice", () => {
    expect(splitModel("qwen3-coder:480b", services, "ollama")).toEqual({ service: "ollama", model: "qwen3-coder:480b" });
    // A slash in a name is not a service unless a service goes by what is in front of it.
    expect(splitModel("someone/their-model:7b", services, "ollama")).toEqual({ service: "ollama", model: "someone/their-model:7b" });
    expect(splitModel("/odd", services, "ollama")).toEqual({ service: "ollama", model: "/odd" });
  });

  it("is written with its service in front, except on the standard one", () => {
    expect(joinModel("anthropic", "claude-large", "ollama")).toBe("anthropic/claude-large");
    expect(joinModel("ollama", "glm-5.3", "ollama")).toBe("glm-5.3");
  });
});

describe("RoutedProvider", () => {
  it("sends each call to the service its model names, by the service's own name for the model", async () => {
    const ollama = service("ollama");
    const anthropic = service("anthropic");
    const routed = new RoutedProvider(new Map([["ollama", ollama.provider], ["anthropic", anthropic.provider]]), "ollama");

    expect((await routed.complete({ ...request, model: "anthropic/claude-large" })).text).toBe("from claude-large on anthropic");
    expect((await routed.complete({ ...request, model: "glm-5.3" })).text).toBe("from glm-5.3 on ollama");
    expect(anthropic.asked).toEqual(["claude-large"]);
    expect(ollama.asked).toEqual(["glm-5.3"]);
  });

  it("says how to name a model when the standard service is not set up", async () => {
    const routed = new RoutedProvider(new Map([["anthropic", service("anthropic").provider]]), "ollama");
    await expect(routed.complete({ ...request, model: "glm-5.3" })).rejects.toThrow(
      'The model "glm-5.3" names no model service, and ollama is not set up. Write it with its service in front, such as anthropic/glm-5.3.',
    );
    await expect(new RoutedProvider(new Map(), "ollama").complete(request)).rejects.toThrow("No model service is set up. Add a key in Settings.");
  });
});
