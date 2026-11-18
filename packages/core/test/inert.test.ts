import { describe, expect, it } from "vitest";
import { inert, isInert } from "../src/index.js";

/** The character put after a mark. It takes no room on a screen. */
const Z = "​";

describe("words that stay words on GitHub", () => {
  it("leaves ordinary words exactly as they are", () => {
    for (const text of ["Add slugify and truncate", "T1: Count the notes\n\nCounts them, and tests the count.", "R&D budget, 50% of it; see section #overview", "price is $4 @ 3 units"]) {
      expect(inert(text)).toBe(text);
      expect(isInert(text)).toBe(true);
    }
  });

  it("does not let a name after @ call on anyone, wherever it stands", () => {
    expect(inert("thanks @octocat")).toBe(`thanks @${Z}octocat`);
    expect(inert("@octocat please review")).toBe(`@${Z}octocat please review`);
    expect(inert("cc @acme/reviewers")).toBe(`cc @${Z}acme/reviewers`);
    // Marks that vanish when GitHub shows the text leave the @ standing first in its word.
    for (const text of ["_@octocat_", "**@octocat**", "\\@octocat", "(@octocat)", "<b>@octocat</b>", "`@octocat`"]) expect(inert(text)).toContain(`@${Z}octocat`);
    expect(isInert("thanks @octocat")).toBe(false);
  });

  it("leaves a version pin and an address for mail as they are, since neither calls on anyone", () => {
    expect(inert("npm i lodash@4.17.21")).toBe("npm i lodash@4.17.21");
    expect(inert("write to team@example.com")).toBe("write to team@example.com");
    // The scope of a package is a name after @ like any other.
    expect(inert("add @types/node@20")).toBe(`add @${Z}types/node@20`);
  });

  it("does not let a number point at an issue, here or in another project", () => {
    expect(inert("fixes #12")).toBe(`fixes #${Z}12`);
    expect(inert("see nodejs/node#52123")).toBe(`see nodejs/node#${Z}52123`);
    expect(inert("closes GH-7 and gh-8")).toBe(`closes GH-${Z}7 and gh-${Z}8`);
    // A heading is a # with a space after it, and is none of this.
    expect(inert("## Changes\n# 1 thing")).toBe("## Changes\n# 1 thing");
  });

  it("sends an address on GitHub by the way that leaves no line under what it points at", () => {
    expect(inert("Read https://github.com/nodejs/node/issues/52123")).toBe("Read https://redirect.github.com/nodejs/node/issues/52123");
    expect(inert("http://www.github.com/a/b/pull/3")).toBe("https://redirect.github.com/a/b/pull/3");
    expect(inert("www.github.com/a/b/pull/3")).toBe("https://redirect.github.com/a/b/pull/3");
    expect(inert("at github.com/a/b/issues/3")).toBe(`at github.com${Z}/a/b/issues/3`);
    // Other addresses are other places.
    for (const text of ["https://nodejs.org/en/about/previous-releases", "https://api.github.com/repos/a/b", "https://notgithub.com/a/b", "git@github.com:a/b.git"]) expect(inert(text)).toBe(text);
  });

  it("does not let a mark be spelled so that it only appears once GitHub shows the text", () => {
    for (const text of ["&#64;octocat", "&#x40;octocat", "&commat;octocat", "nodejs/node&#35;12", "nodejs/node&num;12"]) {
      const made = inert(text);
      expect(made).not.toBe(text);
      // No character code is left whole for GitHub to turn into the mark.
      expect(made).not.toMatch(/&(#\d+|#x[0-9a-f]+|[a-z]+);/i);
    }
    // An & that begins no character code is only an &.
    expect(inert("fast & small; a && b")).toBe("fast & small; a && b");
  });

  it("does not let a line put another person's name on a commit", () => {
    const made = inert("T2: Add totals\n\nCo-authored-by: Someone Else <someone@example.com>");
    expect(made).toBe(`T2: Add totals\n\nCo-authored-by${Z}: Someone Else <someone@example.com>`);
    expect(inert("  co-authored-by : x <x@example.com>")).toContain(`co-authored-by${Z} :`);
  });

  it("changes nothing when it is done a second time", () => {
    const text = "@octocat fixes #12, GH-3 and nodejs/node#4 per https://github.com/a/b/issues/5 and github.com/a/b\n&#64;x &commat;y\nCo-authored-by: A <a@example.com>";
    const once = inert(text);
    expect(inert(once)).toBe(once);
    expect(isInert(once)).toBe(true);
  });
});
