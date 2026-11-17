import type { Web } from "../src/index.js";

/** A web with three pages on it, that remembers what it was asked. */
export function smallWeb(): Web & { searches: string[]; reads: string[] } {
  const pages: Record<string, { title: string; content: string; links: string[] }> = {
    "https://docs.example/timers": { title: "Mock timers", content: "Call mock.timers.enable() before the code under test runs.", links: ["/timers/advanced", "https://other.example/notes#top", "mailto:someone@example.com"] },
    "https://docs.example/timers/advanced": { title: "Advanced timers", content: "tick(ms) moves the clock.", links: [] },
    "https://docs.example/empty": { title: "Nothing", content: "  ", links: [] },
    "https://docs.example/long": { title: "Long", content: "x".repeat(20_000), links: [] },
  };
  const searches: string[] = [];
  const reads: string[] = [];
  return {
    searches,
    reads,
    search: async (query) => {
      searches.push(query);
      if (query === "nothing at all") return [];
      return [
        { title: "Mock timers", url: "https://docs.example/timers", content: "How to mock timers. ".repeat(60) },
        { title: "Empty", url: "https://docs.example/empty", content: "" },
        { title: "Long", url: "https://docs.example/long", content: "" },
      ];
    },
    read: async (url) => {
      reads.push(url);
      const page = pages[url.replace(/\/$/, "")];
      if (page === undefined) throw new Error("The web page failed (HTTP 404).");
      return page;
    },
  };
}
