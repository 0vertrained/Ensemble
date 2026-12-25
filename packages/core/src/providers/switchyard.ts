/**
 * Switchyard, an LLM gateway that keeps an account of every call. It speaks the OpenAI chat API, so its replies
 * are read as any OpenAI-style service's are. What it adds is the account: each call tells it which role made
 * it and for which artifact, and which run or conversation it belongs to. Switchyard records that beside the
 * tokens, the cost and the model that answered, so what each role and each run costs can be read off there,
 * and the gateway's own fallback, limits and budgets apply to every call the team makes.
 *
 * A call may ask for a route, which stands for several models, so a reply is said to be from the model that wrote
 * it. That model's own name can be asked for as well, and has no fallback then: ollama-cloud/gemma4:31b.
 *
 * Nothing secret goes in those headers: a role, an artifact kind and a run's id.
 */
import type { ModelRequest } from "../provider.js";
import { OpenAiProvider, type OpenAiOptions } from "./openai.js";

/** The header Switchyard groups calls by: what the call was for. */
export const SWITCHYARD_TASK = "X-Switchyard-Task";
/** The header Switchyard groups calls by: the run or conversation the call belongs to. */
export const SWITCHYARD_SESSION = "X-Switchyard-Session";

/** What a call was for, as Switchyard is told it: the app, the role, and the artifact or kind of reply. */
export function switchyardTask(request: ModelRequest): string {
  return `ensemble.${request.role}.${request.kind}`;
}

/** The headers that tell Switchyard what one call is for, and which session it belongs to when that is known. */
export function switchyardHeaders(request: ModelRequest): Record<string, string> {
  return {
    [SWITCHYARD_TASK]: switchyardTask(request),
    ...(request.session === undefined || request.session === "" ? {} : { [SWITCHYARD_SESSION]: request.session }),
  };
}

/**
 * What Switchyard means by a refusal that asking again cannot change. A rate limit is not one of them: that is
 * "not now", and the call is asked for again as it is from any service.
 */
function refusal(status: number, failure: string, request: ModelRequest): string | undefined {
  if (status === 429 && /daily budget/i.test(failure)) {
    return `Switchyard says this key has spent its daily budget (${failure}). Raise the key's budget in Switchyard, or wait for the day to turn.`;
  }
  if (status === 403) {
    return `Switchyard does not let this key call "${request.model}" (${failure}). Check the key's allowed models, and that the model has a price in Switchyard's config.`;
  }
  return undefined;
}

/** The model that answered, as Switchyard names it: its provider there, and what that provider calls it. */
export function switchyardAnswered(headers: Headers): string | undefined {
  const [provider, model] = [headers.get("X-Switchyard-Provider"), headers.get("X-Switchyard-Model")];
  return provider === null || provider === "" || model === null || model === "" ? undefined : `${provider}/${model}`.slice(0, 200);
}

export type SwitchyardOptions = Omit<OpenAiOptions, "headersFor" | "refuse" | "answeredBy">;

/** A model service reached through Switchyard: the address of its OpenAI API, such as http://switchyard:8080/v1, and a key it made. */
export function switchyardProvider(options: SwitchyardOptions): OpenAiProvider {
  return new OpenAiProvider({ label: "Switchyard", ...options, headersFor: switchyardHeaders, refuse: refusal, answeredBy: switchyardAnswered });
}
