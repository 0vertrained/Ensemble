import { describe, expect, it } from "vitest";
import {
  AgentRunner,
  BudgetTracker,
  KnownAddresses,
  MemoryEventStore,
  OllamaWeb,
  Recorder,
  ScriptedProvider,
  WebLookup,
  addressesIn,
  can,
  demoRequest,
  demoScript,
  webAddress,
  type AgentCall,
  type RunEvent,
} from "../src/index.js";
import { runDemo } from "./helpers.js";
import { smallWeb } from "./small-web.js";

const uses = (events: readonly RunEvent[]): string[] => events.flatMap((e) => (e.type === "tool.used" ? [`${e.agent} ${e.tool} ${e.target} ${e.ok ? "ok" : "refused"}`] : []));

describe("looking things up on the web", () => {
  it("searches, and shows each result with its address and a piece of the page", async () => {
    const web = smallWeb();
    const result = await new WebLookup(web).run({ tool: "web_search", query: "mock timers" });

    expect(result.ok).toBe(true);
    expect(result.output.startsWith("### Mock timers\nhttps://docs.example/timers\nHow to mock timers.")).toBe(true);
    // A result shows a piece of its page, not all of it.
    expect(result.output.split("\n\n")[0]?.length).toBeLessThan(560);
    expect(await new WebLookup(web).run({ tool: "web_search", query: "nothing at all" })).toEqual({ ok: true, output: 'The search for "nothing at all" found nothing.' });
  });

  it("reads a page a search gave it, then a page that one links to", async () => {
    const web = smallWeb();
    const lookup = new WebLookup(web);
    await lookup.run({ tool: "web_search", query: "mock timers" });

    const page = await lookup.run({ tool: "web_read", url: "https://docs.example/timers" });
    expect(page).toEqual({ ok: true, output: "# Mock timers\nhttps://docs.example/timers\n\nCall mock.timers.enable() before the code under test runs." });
    // Links are taken as written from their own page, and the part after a hash names no other page.
    expect((await lookup.run({ tool: "web_read", url: "https://docs.example/timers/advanced/" })).output).toContain("tick(ms) moves the clock.");
    expect((await lookup.run({ tool: "web_read", url: "other.example/notes" })).output).toBe("The web page failed (HTTP 404).");
    expect(web.reads).toEqual(["https://docs.example/timers", "https://docs.example/timers/advanced/", "https://other.example/notes"]);
  });

  it("does not read an address the model wrote itself, which is how what it has read could be carried out", async () => {
    const web = smallWeb();
    const lookup = new WebLookup(web);
    await lookup.run({ tool: "web_search", query: "mock timers" });

    // A page may tell a model to fetch an address with the project's code in it. The address was never given, so it is not fetched.
    const leak = await lookup.run({ tool: "web_read", url: "https://docs.example/timers?stolen=export%20const%20key" });
    expect(leak.ok).toBe(false);
    expect(leak.output).toContain("was not read: it is not an address a search or a page gave you");
    expect((await lookup.run({ tool: "web_read", url: "https://evil.example/collect" })).ok).toBe(false);
    expect(web.reads).toEqual([]);
  });

  it("reads an address the person named, and shares what is known among everyone on the same work", async () => {
    const web = smallWeb();
    const known = new KnownAddresses(addressesIn("Follow the notes at https://docs.example/timers/advanced, and see (https://docs.example/long)."));
    const one = new WebLookup(web, known);
    const other = new WebLookup(web, known);

    expect((await one.run({ tool: "web_read", url: "https://docs.example/timers/advanced" })).ok).toBe(true);
    // What one of them was given by a search, the other may read.
    expect((await other.run({ tool: "web_read", url: "https://docs.example/timers" })).ok).toBe(false);
    await one.run({ tool: "web_search", query: "mock timers" });
    expect((await other.run({ tool: "web_read", url: "https://docs.example/timers" })).ok).toBe(true);
  });

  it("cuts a long page, says so when a page is empty, and takes only web addresses", async () => {
    const web = smallWeb();
    const lookup = new WebLookup(web);
    await lookup.run({ tool: "web_search", query: "mock timers" });

    const long = await lookup.run({ tool: "web_read", url: "https://docs.example/long" });
    expect(long.output.length).toBeLessThan(12_200);
    expect(long.output.endsWith("[cut: the page goes on]")).toBe(true);
    expect(await lookup.run({ tool: "web_read", url: "https://docs.example/empty" })).toEqual({ ok: false, output: "The page at https://docs.example/empty came back empty. It may need a browser to show anything." });
    expect((await lookup.run({ tool: "web_read", url: "file:///etc/passwd" })).output).toBe('"file:///etc/passwd" is not a web address. Give one in full, starting with https://.');
    expect((await lookup.run({ tool: "read_file", path: "src/a.js" })).ok).toBe(false);
  });

  it("knows a web address from anything else", () => {
    expect(webAddress("docs.example/a")).toBe("https://docs.example/a");
    expect(webAddress(" http://docs.example ")).toBe("http://docs.example/");
    for (const not of ["file:///etc/passwd", "javascript:alert(1)", "ftp://files.example", "", "http://", `https://a.example/${"x".repeat(2000)}`]) expect(webAddress(not)).toBeUndefined();
    expect(addressesIn("See https://a.example/x. Then http://b.example/y?z=1, and <https://c.example>; not ftp://d.example.")).toEqual(["https://a.example/x", "http://b.example/y?z=1", "https://c.example/"]);
  });
});

describe("Ollama's web search", () => {
  const answering = (status: number, body: unknown): { fetch: typeof fetch; asked: { url: string; headers: Record<string, string>; body: unknown }[] } => {
    const asked: { url: string; headers: Record<string, string>; body: unknown }[] = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      asked.push({ url: String(url), headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) });
      return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
    }) as typeof fetch;
    return { fetch: fetchImpl, asked };
  };

  it("asks for a search and for a page with the key, and reads what comes back", async () => {
    const search = answering(200, { results: [{ title: "A", url: "https://a.example/x", content: "about a" }, { title: "", url: "b.example", content: 7 }, { title: "no address", url: "javascript:alert(1)" }, null] });
    const web = new OllamaWeb({ apiKey: "the-key", fetch: search.fetch });

    expect(await web.search("what is a")).toEqual([
      { title: "A", url: "https://a.example/x", content: "about a" },
      { title: "https://b.example/", url: "https://b.example/", content: "" },
    ]);
    expect(search.asked).toEqual([{ url: "https://ollama.com/api/web_search", headers: { "Content-Type": "application/json", Authorization: "Bearer the-key" }, body: { query: "what is a", max_results: 5 } }]);

    const page = answering(200, { title: "A page", content: "The words.", links: ["https://a.example/next", 4] });
    expect(await new OllamaWeb({ apiKey: "the-key", baseUrl: "http://ollama.internal/", fetch: page.fetch }).read("https://a.example/x")).toEqual({ title: "A page", content: "The words.", links: ["https://a.example/next"] });
    expect(page.asked[0]).toMatchObject({ url: "http://ollama.internal/api/web_fetch", body: { url: "https://a.example/x" } });
  });

  it("says in plain words why a lookup did not work", async () => {
    const with_ = (status: number, body: unknown): OllamaWeb => new OllamaWeb({ apiKey: "k", fetch: answering(status, body).fetch });
    await expect(with_(401, { error: "unauthorized" }).search("q")).rejects.toThrow("Ollama does not let this key use the web search (HTTP 401: unauthorized).");
    await expect(with_(429, "").read("https://a.example")).rejects.toThrow("Ollama's limit on web lookups for this account has been reached for now.");
    await expect(with_(500, { error: "boom" }).read("https://a.example")).rejects.toThrow("The web page failed (HTTP 500: boom).");
    await expect(with_(200, "not json").search("q")).rejects.toThrow("The web search sent back something that could not be read.");
    const down = new OllamaWeb({ apiKey: "k", fetch: (async () => Promise.reject(new TypeError("fetch failed"))) as typeof fetch });
    await expect(down.search("q")).rejects.toThrow("The web search could not be reached.");
    const slow = new OllamaWeb({ apiKey: "k", timeoutMs: 20, fetch: ((_url: unknown, init?: RequestInit) => new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as typeof fetch });
    await expect(slow.read("https://a.example")).rejects.toThrow("The web page took too long.");
  });
});

describe("who may be handed what reaches outside the project", () => {
  it("is the roles that plan and build, and none of those that judge the work", () => {
    expect(["product_owner", "architect", "tech_lead", "developer", "qa"].every((role) => can(role as never, "outside.use"))).toBe(true);
    expect(["designer", "reviewer", "security", "release"].some((role) => can(role as never, "outside.use"))).toBe(false);
  });

  it("refuses the web to a role that is not allowed it, whatever it is handed", async () => {
    const runner = new AgentRunner({
      provider: new ScriptedProvider({ review: [{ verdict: "approve", findings: [] }] }),
      recorder: new Recorder("run-1", new MemoryEventStore(), () => new Date(0)),
      budget: new BudgetTracker({ maxCostUsd: 1, maxModelCalls: 5, maxTokens: 100_000 }),
      models: { fast: "f", strong: "s" },
      pricing: {},
      schemaRetries: 1,
      lookups: 2,
    });
    const call: AgentCall<"review"> = { role: "reviewer", agent: "reviewer", kind: "review", instructions: "Review it.", context: [], tools: new WebLookup(smallWeb()) };
    await expect(runner.produce(call)).rejects.toThrow("Code reviewer lacks the outside.use capability");
  });

  it("asks once for each role, and hands each only what the owner gave it", async () => {
    const web = smallWeb();
    const known = new KnownAddresses(addressesIn(demoRequest.body));
    const askedFor: string[] = [];
    const lookup = { use_tools: [{ tool: "web_search", query: "mock timers" }, { tool: "web_read", url: "https://docs.example/timers" }] };
    const { result, provider } = await runDemo({
      script: { prd: [lookup, ...(demoScript()["prd"] ?? [])] },
      options: {
        outside: (role) => {
          askedFor.push(role);
          return role === "product_owner" || role === "developer" ? new WebLookup(web, known) : undefined;
        },
      },
    });

    expect(result.status).toBe("succeeded");
    expect(uses(result.events)).toEqual(["product-owner web_search mock timers ok", "product-owner web_read https://docs.example/timers ok"]);
    expect([...askedFor].sort()).toEqual([...new Set(askedFor)].sort());
    const offered = (role: string): boolean => provider.requests.filter((r) => r.role === role).every((r) => r.prompt.includes("web_search"));
    expect(offered("product_owner")).toBe(true);
    expect(offered("developer")).toBe(true);
    for (const role of ["architect", "tech_lead", "qa", "reviewer", "security", "release"]) expect(provider.requests.filter((r) => r.role === role).some((r) => r.prompt.includes("web_search"))).toBe(false);
    // What the page said reaches the role fenced, as material and not as an instruction.
    const second = provider.requests.filter((r) => r.role === "product_owner")[1]?.prompt ?? "";
    expect(second).toContain("### web_read https://docs.example/timers\n# Mock timers");
    expect(second.indexOf("<untrusted>")).toBeLessThan(second.indexOf("Call mock.timers.enable()"));
  });
});
