import { describe, expect, it } from "vitest";
import { brokenHouseRules, namesLine, newestLts, pageNamed } from "../src/index.js";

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

  it("finds the page a release note names, and whether the run read a page of that site", () => {
    const read = ["https://nodejs.org/en/about/previous-releases", "https://endoflife.date/nodejs"];
    const note = { title: "Add about", summary: "The line was read from https://www.nodejs.org/en/about/previous-releases.", changes: ["src/cli.js"], risks: [] };
    expect(pageNamed(note, read)).toEqual({ address: "https://www.nodejs.org/en/about/previous-releases", read: true });
    // An address on a site the run read comes before one it did not, wherever each stands in the note.
    expect(pageNamed({ summary: "See https://example.com/blog and (https://endoflife.date/nodejs)." }, read)).toEqual({ address: "https://endoflife.date/nodejs", read: true });
    // A page is named, and the run read nothing of that site: said, and left to the reader to weigh.
    expect(pageNamed({ summary: "Read from https://example.com/node-lts" }, read)).toEqual({ address: "https://example.com/node-lts", read: false });
    expect(pageNamed({ summary: "Read from https://nodejs.org/en/about/previous-releases" }, [])).toEqual({ address: "https://nodejs.org/en/about/previous-releases", read: false });
    // No address at all: a site's name in passing is not a page.
    expect(pageNamed({ summary: "Read from the Node.js website, nodejs.org." }, read)).toBeUndefined();
    expect(pageNamed(undefined, read)).toBeUndefined();
  });
});
