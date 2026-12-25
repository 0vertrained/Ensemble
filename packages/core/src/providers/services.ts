/**
 * More than one model service at once. A model is named with its service in front, as most harnesses write it:
 * `anthropic/claude-sonnet-5-5`, `openrouter/qwen/qwen3-coder`. A name with no service in front belongs to the
 * standard service, so every name written before there was a choice still means what it meant.
 */
import type { ModelProvider, ModelRequest, ModelResponse } from "../provider.js";

/** What a service is called in a model's name: short, lower case, and safe to put before a slash. */
export const SERVICE_ID = /^[a-z][a-z0-9-]{0,23}$/;

/**
 * Which service a model's name asks for, and what that service calls the model. The part before the first slash
 * is a service only when a service of that name exists: Ollama's own names can have a slash in them too.
 */
export function splitModel(name: string, services: Iterable<string>, standard: string): { service: string; model: string } {
  const slash = name.indexOf("/");
  if (slash > 0) {
    const first = name.slice(0, slash);
    for (const id of services) if (id === first) return { service: id, model: name.slice(slash + 1) };
  }
  return { service: standard, model: name };
}

/** A model's full name: its service in front, unless it is the standard one. */
export function joinModel(service: string, model: string, standard: string): string {
  return service === standard ? model : `${service}/${model}`;
}

export class RoutedProvider implements ModelProvider {
  readonly name = "services";

  /**
   * @param services each service by the name it goes by in a model's name
   * @param standard the service a name with no service in front belongs to, whether or not it is set up
   */
  constructor(
    private readonly services: ReadonlyMap<string, ModelProvider>,
    private readonly standard: string,
  ) {}

  complete(request: ModelRequest): Promise<ModelResponse> {
    const { service, model } = splitModel(request.model, this.services.keys(), this.standard);
    const provider = this.services.get(service);
    if (provider === undefined) {
      const others = [...this.services.keys()];
      return Promise.reject(
        new Error(
          others.length === 0
            ? "No model service is set up. Add a key in Settings."
            : `The model "${request.model}" names no model service, and ${service} is not set up. Write it with its service in front, such as ${others[0]}/${model}.`,
        ),
      );
    }
    // A service that says which of its models answered names it as it knows it. Here it has its service in front.
    return provider.complete({ ...request, model }).then((reply) => (reply.model === undefined ? reply : { ...reply, model: joinModel(service, reply.model, this.standard) }));
  }
}
