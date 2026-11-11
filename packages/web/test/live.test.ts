import { describe, expect, it } from "vitest";
import { withChunk, without, type LiveText } from "../src/model/live.js";

const piece = (agent: string, chunk: string, restart?: boolean) => ({ agent, kind: "change_set", subject: "T-1", chunk, ...(restart ? { restart } : {}) });

describe("the text agents are writing right now", () => {
  it("grows piece by piece, each agent's on its own", () => {
    let live = new Map<string, LiveText>();
    live = withChunk(live, piece("developer-1", "const a"));
    live = withChunk(live, piece("developer-2", "let b"));
    live = withChunk(live, piece("developer-1", " = 1;"));

    expect(live.get("developer-1")).toEqual({ agent: "developer-1", kind: "change_set", subject: "T-1", text: "const a = 1;" });
    expect(live.get("developer-2")?.text).toBe("let b");
  });

  it("drops what was written of a reply that starts over, and leaves the others alone", () => {
    let live = new Map<string, LiveText>();
    live = withChunk(live, piece("developer-1", "const a"));
    live = withChunk(live, piece("developer-2", "half a re"));

    live = withChunk(live, piece("developer-2", "", true));
    // Nothing is shown for it until the new reply's first piece comes.
    expect(live.has("developer-2")).toBe(false);
    expect(live.get("developer-1")?.text).toBe("const a");

    live = withChunk(live, piece("developer-2", "let b"));
    expect(live.get("developer-2")?.text).toBe("let b");
  });

  it("forgets a reply once it is in", () => {
    let live = new Map<string, LiveText>();
    live = withChunk(live, piece("developer-1", "const a"));
    live = withChunk(live, piece("developer-2", "let b"));

    expect([...without(live, ["developer-1"]).keys()]).toEqual(["developer-2"]);
    // What it was given is left as it was.
    expect(live.size).toBe(2);
  });
});
