/**
 * The model services a command asks: Ollama, and every other one the environment sets up, found there the way the
 * app finds them. Each model goes to the service its name says, so `switchyard/ensemble` goes through Switchyard
 * and `gemma4:31b` to Ollama. A command says at once when a model's service is not set up, before it has read a
 * project or spent a call.
 */
import {
  OLLAMA_CLOUD_URL,
  OllamaProvider,
  RoutedProvider,
  SWITCHYARD_SESSION,
  SWITCHYARD_TASK,
  joinModel,
  splitModel,
  switchyardAnswered,
  type ModelProvider,
  type OutsideHarness,
} from "@ensemble/core";
import { STANDARD_SERVICE, adapterFor, type SavedService } from "@ensemble/server";
import { servicesIn } from "./setup.js";

/** One service, as the lines a command prints speak of it. */
interface Service {
  id: string;
  name: string;
  address: string;
  provider: ModelProvider & { listModels(): Promise<string[]> };
  /** How it was set up, for a service beside Ollama. */
  saved?: SavedService;
}

export interface CommandServices {
  /** Asks each model at the service its name says. */
  provider: ModelProvider;
  /** Where these models are asked, for a line that says so: "Switchyard at http://127.0.0.1:8080/v1". */
  at(models: Iterable<string>): string;
  /** The models each service offers, by the names a run would use for them, or why one could not be asked. */
  list(): Promise<{ name: string; address: string; models?: string[]; failed?: string }[]>;
  /** The OpenAI-style API a model is reached through, for another harness that is to use the same model. */
  upstream(model: string): Pick<OutsideHarness, "upstream" | "model">;
}

/** What a call of another harness is for, as Switchyard is told it: not one of the team's roles. */
const outsideTask = (harness: string): string => `${harness}.developer.change_set`;

/** Whatever keeps a model from being asked, said before anything is asked: its service is not set up. */
function notSetUp(model: string, services: readonly Service[]): string {
  if (model.startsWith("switchyard/")) return `The model ${model} is one of Switchyard's, and Switchyard is not set up here. Set SWITCHYARD_URL to where its API is, such as http://127.0.0.1:8080/v1, and SWITCHYARD_API_KEY to a key it made.`;
  const others = services.map((service) => (service.id === "switchyard" ? "switchyard/ in front, as switchyard/ensemble is" : `${service.id}/ in front`));
  return (
    `The model ${model} is one of Ollama's, as every name with no service in front is, and OLLAMA_API_KEY is not set (make a key at ollama.com/settings/keys). ` +
    `A model of ${services.map((service) => service.name).join(" or ")} is written with ${others.join(" or ")}. Name it with --model or ENSEMBLE_MODEL.`
  );
}

/**
 * The services the environment sets up, for a command that will ask these models. A command that asks none, such as
 * the one that lists them, names none.
 */
export function commandServices(env: NodeJS.ProcessEnv, models: Iterable<string> = [], fetchImpl?: typeof fetch): CommandServices {
  const more = fetchImpl === undefined ? {} : { fetch: fetchImpl };
  const services: Service[] = servicesIn(env).map((saved) => ({ id: saved.id, name: saved.name, address: saved.baseUrl, provider: adapterFor(saved, fetchImpl), saved }));
  const others = [...services];
  const asked = [...models];
  const missed = asked.find((model) => model.startsWith("switchyard/") && !others.some((service) => service.id === "switchyard"));
  if (missed !== undefined) throw new Error(notSetUp(missed, others));
  // A name that is set and empty names no server: it is the same as no name.
  const host = env["OLLAMA_HOST"]?.trim();
  const key = env["OLLAMA_API_KEY"]?.trim();
  // Without any other service it is Ollama that is meant, and Ollama says itself what it lacks.
  if (key || host || services.length === 0) {
    const address = host || OLLAMA_CLOUD_URL;
    services.unshift({ id: STANDARD_SERVICE, name: "Ollama", address, provider: new OllamaProvider({ baseUrl: address, ...(key ? { apiKey: key } : {}), ...more }) });
  }

  const find = (name: string): { service: Service; model: string } => {
    const { service: id, model } = splitModel(name, services.map((service) => service.id), STANDARD_SERVICE);
    const service = services.find((one) => one.id === id);
    if (service === undefined) throw new Error(notSetUp(name, others));
    return { service, model };
  };
  asked.forEach(find);

  return {
    provider: new RoutedProvider(new Map(services.map((service) => [service.id, service.provider])), STANDARD_SERVICE),
    at: (names) => [...new Set([...names].map((name) => find(name).service))].map((service) => `${service.name} at ${service.address}`).join(", "),
    list: () =>
      Promise.all(
        services.map(async ({ id, name, address, provider }) => {
          try {
            return { name, address, models: (await provider.listModels()).map((model) => joinModel(id, model, STANDARD_SERVICE)) };
          } catch (error) {
            return { name, address, failed: error instanceof Error ? error.message : String(error) };
          }
        }),
      ),
    upstream: (name) => {
      const { service, model } = find(name);
      const { saved } = service;
      if (saved === undefined) return { model, upstream: { url: `${service.address.replace(/\/+$/, "")}/v1`, ...(key ? { key } : {}) } };
      if (saved.kind === "anthropic") throw new Error(`Aider is given its model through an OpenAI-style API here, and ${service.name} is not asked through one. Name a model of another service.`);
      return {
        model,
        upstream: {
          url: saved.baseUrl,
          ...(saved.apiKey === undefined ? {} : { key: saved.apiKey }),
          ...(saved.kind !== "switchyard"
            ? {}
            : {
                headersFor: (session: string | undefined) => ({ [SWITCHYARD_TASK]: outsideTask("aider"), ...(session === undefined ? {} : { [SWITCHYARD_SESSION]: session }) }),
                answeredBy: (headers: Headers) => {
                  const by = switchyardAnswered(headers);
                  return by === undefined ? undefined : joinModel(saved.id, by, STANDARD_SERVICE);
                },
              }),
        },
      };
    },
  };
}
