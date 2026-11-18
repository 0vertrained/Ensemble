import { describe, expect, it } from "vitest";
import type { ChatEvent } from "../src/data.js";
import { STARTERS, asksOf, linkTarget, proposalsOf, refusedUses, tidiesOf, whereWords } from "../src/know/talk.js";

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

describe("the tools the aide asked the person about", () => {
  const asked = (seq: number, ask: string): ChatEvent => ({ ...at(seq), type: "tool.asked", ask, server: "tracker", tool: "create_issue", arguments: "{}" });

  it("wait while the aide is still working, and read as answered once they are", () => {
    expect([...asksOf([asked(1, "a1")], true)]).toEqual([["a1", "waiting"]]);
    expect([...asksOf([asked(1, "a1"), { ...at(2), type: "tool.answered", ask: "a1", allowed: true, by: "you" }, asked(3, "a2"), { ...at(4), type: "tool.answered", ask: "a2", allowed: false, by: "you" }], true)]).toEqual([["a1", "allowed"], ["a2", "refused"]]);
  });

  it("cannot be answered once the aide has stopped: the question is left behind", () => {
    // Stopped by the person while it waited.
    expect(asksOf([asked(1, "a1"), { ...at(2), type: "tool.answered", ask: "a1", allowed: false, by: "nobody" }], false).get("a1")).toBe("dropped");
    // The app stopped under it, so the log holds no answer at all.
    expect(asksOf([asked(1, "a1")], false).get("a1")).toBe("dropped");
    // A turn that ended leaves nothing waiting, even while a later turn is going.
    expect(asksOf([asked(1, "a1"), { ...at(2), type: "chat.failed", reason: "stopped by you" }, { ...at(3), type: "chat.said", text: "Again." }], true).get("a1")).toBe("dropped");
    expect(asksOf([], true).size).toBe(0);
  });

  it("are not also listed as uses that failed when the person said no: the tool was not used", () => {
    const used = (seq: number, ok: boolean): ChatEvent => ({ ...at(seq), type: "chat.tool", tool: "mcp", target: "tracker.create_issue", ok });
    const events: ChatEvent[] = [
      asked(1, "a1"),
      { ...at(2), type: "tool.answered", ask: "a1", allowed: false, by: "you" },
      used(3, false),
      // Allowed, and then the tool itself failed: that is a use that did not work, and is said.
      asked(4, "a2"),
      { ...at(5), type: "tool.answered", ask: "a2", allowed: true, by: "you" },
      used(6, false),
      // Nothing was asked about this one at all.
      used(7, false),
    ];
    expect([...refusedUses(events)]).toEqual([3]);
  });
});

describe("the skills put up to be taken away in a conversation", () => {
  const at = (seq: number, body: object): ChatEvent => ({ seq, at: "2026-11-18T12:00:00.000Z", ...body }) as ChatEvent;
  const first = at(1, { type: "tidy.proposed", id: "t1", remove: [{ name: "search-the-wiki", why: "Says what look-it-up says.", opened: 0 }, { name: "old-notes", why: "Never opened.", opened: 0 }] });

  it("wait for the person, with why and how each skill had been used", () => {
    expect([...tidiesOf([first]).values()]).toEqual([
      { id: "t1", state: "open", remove: [{ name: "search-the-wiki", why: "Says what look-it-up says.", opened: 0 }, { name: "old-notes", why: "Never opened.", opened: 0 }] },
    ]);
    expect(tidiesOf([]).size).toBe(0);
  });

  it("read as answered once the person has answered, with what they took away", () => {
    const answered = tidiesOf([first, at(2, { type: "tidy.applied", tidy: "t1", removed: ["search-the-wiki"], kept: ["old-notes"] })]);
    expect(answered.get("t1")).toMatchObject({ state: "answered", removed: ["search-the-wiki"] });
    // Kept all of them: answered, with nothing taken away.
    expect(tidiesOf([first, at(2, { type: "tidy.applied", tidy: "t1", removed: [], kept: ["search-the-wiki", "old-notes"] })]).get("t1")).toMatchObject({ state: "answered", removed: [] });
  });

  it("keep one open at a time: a later list replaces one that was never answered, and not one that was", () => {
    const second = at(3, { type: "tidy.proposed", id: "t2", remove: [{ name: "old-notes", why: "Still never opened.", opened: 0 }] });
    expect([...tidiesOf([first, second]).values()].map((one) => `${one.id} ${one.state}`)).toEqual(["t1 replaced", "t2 open"]);
    const answeredFirst = [first, at(2, { type: "tidy.applied", tidy: "t1", removed: [], kept: ["search-the-wiki", "old-notes"] }), second];
    expect([...tidiesOf(answeredFirst).values()].map((one) => `${one.id} ${one.state}`)).toEqual(["t1 answered", "t2 open"]);
  });
});
