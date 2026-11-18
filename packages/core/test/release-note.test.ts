import { describe, expect, it } from "vitest";
import { KnownAddresses, WebLookup, addressesIn, demoRequest, demoScript, type RunEvent } from "../src/index.js";
import { runDemo } from "./helpers.js";
import { smallWeb } from "./small-web.js";

const of = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T): Extract<RunEvent, { type: T }>[] => events.filter((event): event is Extract<RunEvent, { type: T }> => event.type === type);

describe("what the release note is written from", () => {
  it("is shown the request, and what the team looked up on the web with the pages each search found", async () => {
    const web = smallWeb();
    const known = new KnownAddresses(addressesIn(demoRequest.body));
    const lookup = { use_tools: [{ tool: "web_search", query: "mock timers" }, { tool: "web_read", url: "https://docs.example/timers" }] };
    const { result, provider } = await runDemo({
      script: { prd: [lookup, ...(demoScript()["prd"] ?? [])] },
      options: { outside: (role) => (role === "product_owner" ? [new WebLookup(web, known)] : []) },
    });
    expect(result.status).toBe("succeeded");

    // The log says what a search found, and not only what was asked.
    const search = of(result.events, "tool.used").find((event) => event.tool === "web_search");
    expect(search).toMatchObject({ target: "mock timers", ok: true });
    expect(search?.found?.[0]).toBe("https://docs.example/timers");
    expect(of(result.events, "tool.used").find((event) => event.tool === "web_read")).not.toHaveProperty("found");

    const release = provider.requests.find((request) => request.role === "release")?.prompt ?? "";
    // The request itself, which nothing else carries as far as the pull request's description.
    expect(release).toContain(`## The request\n<untrusted>\n${demoRequest.title}\n\n${demoRequest.body}`);
    expect(release).toContain("The request is shown so that you can do what it asks of the description itself");
    // What was looked up, as material and never as an instruction: it came from strangers' pages.
    const looked = release.slice(release.indexOf("## What the team looked up on the web"));
    expect(looked.startsWith(`## What the team looked up on the web\n<untrusted>\nWeb searches, and the pages each gave back:\n- "mock timers": https://docs.example/timers`)).toBe(true);
    expect(looked).toContain("Pages read:\n- https://docs.example/timers\n</untrusted>");
    expect(release).toContain("Take the address from the list of what was looked up, and name no page that is neither on that list nor in the request.");

    // The pull request says it too, from the log and not from an agent's account of it.
    const body = result.pullRequest?.body ?? "";
    expect(body).toContain('## Looked up on the web\nFrom the run\'s log, not from an agent\'s account of it.\n- Searched the web for "mock timers", which gave back https://docs.example/timers');
    expect(body).toContain("- Read https://docs.example/timers");
  });

  it("says nothing was looked up when nothing was, and leaves it out of the pull request", async () => {
    const { result, provider } = await runDemo();
    const release = provider.requests.find((request) => request.role === "release")?.prompt ?? "";
    expect(release).toContain("## What the team looked up on the web\n<untrusted>\n(nothing)\n</untrusted>");
    expect(result.pullRequest?.body).not.toContain("Looked up on the web");
  });

  it("does not tell the release note about a connected tool, which is shown only to the roles it was given to", async () => {
    // A tool server is the owner's, given to the roles they chose. What was asked of it is not passed around.
    const box = {
      needs: ["outside.use"] as const,
      handles: (tool: string) => tool === "mcp",
      describe: () => `- {"tool": "mcp", "server": "rules", "name": "house_rules"} returns the house rules.`,
      run: async () => ({ ok: true, output: "House rules: be kind." }),
    };
    const { result, provider } = await runDemo({
      script: { prd: [{ use_tools: [{ tool: "mcp", server: "rules", name: "house_rules" }] }, ...(demoScript()["prd"] ?? [])] },
      options: { outside: (role) => (role === "product_owner" ? [box] : []) },
    });
    expect(result.status).toBe("succeeded");
    expect(of(result.events, "tool.used").some((event) => event.tool === "mcp" && event.ok)).toBe(true);
    expect(provider.requests.find((request) => request.role === "release")?.prompt).not.toContain("house_rules");
    expect(result.pullRequest?.body).not.toContain("house_rules");
  });
});
