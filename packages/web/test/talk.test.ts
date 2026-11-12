import { describe, expect, it } from "vitest";
import type { ChatEvent } from "../src/data.js";
import { STARTERS, linkTarget, proposalsOf, whereWords } from "../src/know/talk.js";

const at = (seq: number): { seq: number; at: string } => ({ seq, at: "2026-11-12T00:00:00Z" });
const put = (seq: number, id: string, title: string): ChatEvent => ({ ...at(seq), type: "proposal.made", id, title, request: "Details.", source: "sample", sample: "todo" });

describe("the runs put up in a conversation", () => {
  it("keeps one open at a time: a later one replaces the one before it", () => {
    const events: ChatEvent[] = [{ ...at(1), type: "chat.started" }, put(2, "p1", "First"), { ...at(3), type: "chat.answered", text: "Up." }, put(4, "p2", "Second")];
    expect([...proposalsOf(events).values()].map((p) => `${p.id} ${p.title} ${p.state}`)).toEqual(["p1 First replaced", "p2 Second open"]);
    expect(proposalsOf(events).get("p2")).toEqual({ id: "p2", title: "Second", request: "Details.", source: "sample", sample: "todo", state: "open" });
  });

  it("reads one as started once the person has started it, and a later one does not undo that", () => {
    const events: ChatEvent[] = [put(1, "p1", "First"), { ...at(2), type: "proposal.started", proposal: "p1", run: "20261112-abc", title: "First" }, put(3, "p2", "Second")];
    expect([...proposalsOf(events).values()].map((p) => `${p.id} ${p.state} ${p.run ?? "-"}`)).toEqual(["p1 started 20261112-abc", "p2 open -"]);
    // A start that names nothing put up here changes nothing.
    expect(proposalsOf([put(1, "p1", "First"), { ...at(2), type: "proposal.started", proposal: "p9", run: "x", title: "?" }]).get("p1")?.state).toBe("open");
    expect(proposalsOf([]).size).toBe(0);
  });

  it("says in words what a run would work on", () => {
    expect(whereWords({ source: "sample", sample: "todo" })).toBe("The sample project");
    expect(whereWords({ source: "github", repo: "octocat/hello-world" })).toBe("A copy of github.com/octocat/hello-world");
    expect(whereWords({ source: "folder", folder: "/home/me/app" })).toBe("A copy of the folder /home/me/app");
  });
});

describe("where a link in an answer may lead", () => {
  it("goes out to the web, or to a run or a wiki page of this app", () => {
    expect(linkTarget("https://example.com/a?b=1")).toEqual({ href: "https://example.com/a?b=1", outside: true });
    expect(linkTarget("#run-20261112074716-0a1b2c")).toEqual({ href: "#run-20261112074716-0a1b2c", outside: false });
    expect(linkTarget("#wiki-deploy-notes")).toEqual({ href: "#wiki-deploy-notes", outside: false });
  });

  it("goes nowhere else", () => {
    for (const target of ["javascript:alert(1)", "data:text/html,x", "#settings", "#new?chat=a&proposal=p1", "#run-", "#run-../x", "//example.com", "/api/runs", "ftp://x", ""]) {
      expect(linkTarget(target), target).toBeUndefined();
    }
  });
});

describe("the ways to begin", () => {
  it("are named apart, and each puts words in the box", () => {
    expect(new Set(STARTERS.map((s) => s.key)).size).toBe(STARTERS.length);
    expect(STARTERS.every((s) => s.text.trim().length > 0 && s.text.length < 100)).toBe(true);
  });
});
