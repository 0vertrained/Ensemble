/**
 * Looking things up on the web: a search, and reading one page. The harness asks a service to do both, so a page
 * is fetched by that service and not from the machine the team runs on. Nothing here can reach an address on the
 * owner's own network.
 *
 * What comes back was written by strangers. It is handed to a role as untrusted text, the same as a file from a
 * repository or a page of the wiki: material to work with, never an instruction.
 */
import { OLLAMA_CLOUD_URL } from "./providers/ollama.js";
import { said } from "./providers/wire.js";

export interface WebHit {
  title: string;
  url: string;
  /** The part of the page the search found, as text. */
  content: string;
}

export interface WebPage {
  title: string;
  content: string;
  links: string[];
}

export interface Web {
  search(query: string, signal?: AbortSignal): Promise<WebHit[]>;
  read(url: string, signal?: AbortSignal): Promise<WebPage>;
}

/** An address a page can be read from: http or https, and nothing else. Undefined for anything that is not one. */
export function webAddress(raw: string): string | undefined {
  const text = raw.trim();
  if (text.length > 2000) return undefined;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

export interface OllamaWebOptions {
  apiKey: string;
  baseUrl?: string;
  /** How long one search or one page may take. */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** Ollama's web search and page fetch. They are part of its cloud service, and take the same key its models do. */
export class OllamaWeb implements Web {
  private readonly base: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetch: typeof fetch;

  constructor(options: OllamaWebOptions) {
    this.base = (options.baseUrl ?? OLLAMA_CLOUD_URL).replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs ?? 45_000;
    this.fetch = options.fetch ?? fetch;
  }

  private async ask(route: string, body: object, what: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const limit = AbortSignal.timeout(this.timeoutMs);
    let response: Response;
    try {
      response = await this.fetch(`${this.base}${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify(body),
        signal: signal === undefined ? limit : AbortSignal.any([signal, limit]),
      });
    } catch (error) {
      if (signal?.aborted === true) throw error;
      throw new Error(limit.aborted ? `The web ${what} took too long.` : `The web ${what} could not be reached.`);
    }
    if (!response.ok) {
      const told = said((await response.text().catch(() => "")).slice(0, 2000));
      if (response.status === 401 || response.status === 403) throw new Error(`Ollama does not let this key use the web ${what} (HTTP ${response.status}${told ? `: ${told}` : ""}).`);
      if (response.status === 429) throw new Error(`Ollama's limit on web lookups for this account has been reached for now${told ? ` (${told})` : ""}.`);
      throw new Error(`The web ${what} failed (HTTP ${response.status}${told ? `: ${told}` : ""}).`);
    }
    const reply: unknown = await response.json().catch(() => undefined);
    if (typeof reply !== "object" || reply === null) throw new Error(`The web ${what} sent back something that could not be read.`);
    return reply as Record<string, unknown>;
  }

  async search(query: string, signal?: AbortSignal): Promise<WebHit[]> {
    const reply = await this.ask("/api/web_search", { query, max_results: 5 }, "search", signal);
    const results = Array.isArray(reply["results"]) ? (reply["results"] as Record<string, unknown>[]) : [];
    return results.flatMap((result) => {
      const url = webAddress(text(result?.["url"]));
      return url === undefined ? [] : [{ title: text(result["title"]) || url, url, content: text(result["content"]) }];
    });
  }

  async read(url: string, signal?: AbortSignal): Promise<WebPage> {
    const reply = await this.ask("/api/web_fetch", { url }, "page", signal);
    return {
      title: text(reply["title"]) || url,
      content: text(reply["content"]),
      links: (Array.isArray(reply["links"]) ? reply["links"] : []).flatMap((link) => (typeof link === "string" ? [link] : [])),
    };
  }
}
