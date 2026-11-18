import { describe, expect, it } from "vitest";
import { brokenHouseRules, namesLine, newestLts, pageNamed, pagesSeen, releaseLineClaimed, saysNoWeb } from "../src/index.js";

describe("what the tools proof holds a run's work against", () => {
  it("says which house rule a printed line breaks", () => {
    expect(brokenHouseRules("TaskList, on Node.js 24.")).toEqual([]);
    // A line ends where it ends: the line break a command prints after it is no second line.
    expect(brokenHouseRules("TaskList keeps your tasks.\n")).toEqual([]);
    expect(brokenHouseRules("Tasklist keeps your tasks.")).toEqual(["the name is not written TaskList"]);
    expect(brokenHouseRules("TaskList keeps your tasks")).toEqual(["it does not end with a full stop"]);
    expect(brokenHouseRules("TaskList.\nNode.js 24.")).toEqual(["it is more than one line"]);
    expect(brokenHouseRules("tasklist\nfor tasks")).toEqual(["the name is not written TaskList", "it does not end with a full stop", "it is more than one line"]);
  });

  it("finds the newest line in long-term support in the list nodejs.org publishes", () => {
    const list = [
      { version: "v25.1.0", lts: false },
      { version: "v24.11.0", lts: "Krypton" },
      { version: "v24.10.0", lts: false },
      { version: "v22.21.1", lts: "Jod" },
      { version: "v20.19.5", lts: "Iron" },
    ];
    expect(newestLts(list)).toEqual({ major: 24, name: "Krypton" });
    // The newest release is not the answer when its line is not in long-term support yet.
    expect(newestLts(list)?.major).not.toBe(25);
    expect(newestLts([{ version: "v25.1.0", lts: false }])).toBeUndefined();
    expect(newestLts([])).toBeUndefined();
    // Whatever came back in place of the list is not read as one.
    expect(newestLts({ error: "not found" })).toBeUndefined();
    expect(newestLts([null, "v24", { version: 24, lts: "Krypton" }, { version: "twenty-four", lts: "Krypton" }, { version: "v24.0.0", lts: "" }])).toBeUndefined();
  });

  it("knows whether a printed line names a release line", () => {
    const line = { major: 24, name: "Krypton" };
    for (const printed of ["TaskList, Node.js 24.", "TaskList on Node.js v24 (LTS).", "TaskList. Newest LTS: 24.x.", "TaskList, Node.js v24.11.0.", "TaskList runs best on krypton."]) {
      expect(namesLine(printed, line), printed).toBe(true);
    }
    // Another line, a longer number that holds the digits, and a version of another line that holds them.
    for (const printed of ["TaskList, Node.js 22.", "TaskList, Node.js 240.", "TaskList, Node.js 124.", "TaskList, Node.js v22.24.0.", "TaskList, Node.js 2.4.", "TaskList."]) {
      expect(namesLine(printed, line), printed).toBe(false);
    }
    // What the first real run printed: the version of Node it ran on, which is not the newest line by being a version.
    expect(namesLine("TaskList Node.js v22.21.1.", line)).toBe(false);
    expect(namesLine("TaskList Node.js v22.21.1.", { major: 22, name: "Jod" })).toBe(true);
  });

  it("finds the page a release note names, and whether the run looked at that site", () => {
    const seen = ["https://nodejs.org/en/about/previous-releases", "https://endoflife.date/nodejs"];
    const note = { title: "Add about", summary: "The line was read from https://www.nodejs.org/en/about/previous-releases.", changes: ["src/cli.js"], risks: [] };
    expect(pageNamed(note, seen)).toEqual({ address: "https://www.nodejs.org/en/about/previous-releases", seen: true });
    // An address on a site the run looked at comes before one it did not, wherever each stands in the note.
    expect(pageNamed({ summary: "See https://example.com/blog and (https://endoflife.date/nodejs)." }, seen)).toEqual({ address: "https://endoflife.date/nodejs", seen: true });
    // A page is named, and the run looked at nothing of that site: said, and left to the reader to weigh.
    expect(pageNamed({ summary: "Read from https://example.com/node-lts" }, seen)).toEqual({ address: "https://example.com/node-lts", seen: false });
    expect(pageNamed({ summary: "Read from https://nodejs.org/en/about/previous-releases" }, [])).toEqual({ address: "https://nodejs.org/en/about/previous-releases", seen: false });
    // No address at all: a site's name in passing is not a page.
    expect(pageNamed({ summary: "Read from the Node.js website, nodejs.org." }, seen)).toBeUndefined();
    expect(pageNamed(undefined, seen)).toBeUndefined();
  });

  it("reads from a run's log which pages it looked at: those it read, and those a search gave back", () => {
    const log = [
      { type: "tool.used", tool: "web_search", target: "current Node.js LTS", ok: true, found: ["https://nodejs.org/en/about/previous-releases", "https://endoflife.date/nodejs", 7] },
      { type: "tool.used", tool: "web_read", target: "https://github.com/nodejs/Release", ok: true },
      // A search that failed found nothing, a page that was refused was not read, and other tools are not the web.
      { type: "tool.used", tool: "web_search", target: "x", ok: false, found: ["https://lost.example/"] },
      { type: "tool.used", tool: "web_read", target: "https://refused.example/", ok: false },
      { type: "tool.used", tool: "read_file", target: "src/cli.js", ok: true },
      { type: "tool.used", tool: "mcp", target: "rules.house_rules", ok: true },
      { type: "artifact.accepted", kind: "prd" },
      // A log kept before a search's pages were written down still reads: the search found nothing that is known.
      { type: "tool.used", tool: "web_search", target: "older", ok: true },
    ];
    expect(pagesSeen(log)).toEqual(["https://nodejs.org/en/about/previous-releases", "https://endoflife.date/nodejs", "https://github.com/nodejs/Release"]);
    expect(pagesSeen([])).toEqual([]);
  });

  it("knows when something the team said it cannot do is about looking on the web", () => {
    const search = { asked: "Search the web for which Node.js release line is the current long-term-support one", why: "Nobody on this team has web search." };
    expect(saysNoWeb([search])).toEqual(search);
    // However it is worded, by the thing asked or by the reason.
    for (const one of [
      { asked: "Find the newest LTS line", why: "I have no internet access." },
      { asked: "Look up the current LTS release", why: "No tool for it." },
      { asked: "Say which page it was read from", why: "Nothing was read online." },
      { asked: "Searching for the release line", why: "Not possible here." },
    ]) {
      expect(saysNoWeb([{ asked: "Post it to the chat", why: "No chat is connected." }, one]), one.asked).toEqual(one);
    }
    // Something else the team cannot do is not this, and neither is a word that only holds the letters.
    expect(saysNoWeb([{ asked: "Post it to the chat", why: "No chat is connected." }])).toBeUndefined();
    expect(saysNoWeb([{ asked: "Use the webbing library", why: "It is not installed." }])).toBeUndefined();
    expect(saysNoWeb([{ asked: "Research the market", why: "Out of reach." }])).toBeUndefined();
    // A model wrote it, and a log can hold anything.
    for (const odd of [undefined, null, "the web", [], [null, "search", { why: "no web" }, { asked: 7 }]]) expect(saysNoWeb(odd)).toBeUndefined();
  });

  it("finds a release line claimed in a printed line, by its number or by the name a line goes by", () => {
    const list = [
      { version: "v26.13.0", lts: "Lithium" },
      { version: "v25.9.0", lts: false },
      { version: "v24.11.0", lts: "Krypton" },
      { version: "v20.19.0", lts: "Iron" },
    ];
    // What the first real team to say it could not search the web went on to plan.
    expect(releaseLineClaimed("TaskList Node.js 20.", list)).toBe("20");
    expect(releaseLineClaimed("TaskList, on Node.js v24.11.0.", list)).toBe("24.11.0");
    expect(releaseLineClaimed("TaskList 26.")).toBe("26");
    // By name, in any case, and only as a word of its own.
    expect(releaseLineClaimed("TaskList runs on the Krypton line of Node.js.", list)).toBe("Krypton");
    expect(releaseLineClaimed("TaskList, for node.js lts iron.", list)).toBe("Iron");
    expect(releaseLineClaimed("TaskList keeps an ironclad list of tasks.", list)).toBeUndefined();
    // A line that names the app, and even Node.js, claims no release line.
    expect(releaseLineClaimed("TaskList keeps a list of tasks.", list)).toBeUndefined();
    expect(releaseLineClaimed("TaskList is a Node.js app.", list)).toBeUndefined();
    // Without the list only a number can be seen, and what is not a list of releases is read as none.
    expect(releaseLineClaimed("TaskList runs on the Krypton line of Node.js.")).toBeUndefined();
    for (const odd of [undefined, null, "Krypton", [null, 7, { lts: false }, { lts: "" }, { lts: ".*" }]]) expect(releaseLineClaimed("TaskList keeps a list of tasks.", odd)).toBeUndefined();
  });
});
