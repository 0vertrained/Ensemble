/**
 * What the tools proof holds a run's work against.
 *
 * The proof asks a real model for a command that says two things it cannot know without looking: the team's house
 * rules, kept on a small tool server, and the newest long-term-support line of Node.js, which is on the web. That
 * the model asked for both is in the run's log. Whether what it then built says what it was told is checked
 * here: a run that used its tools and wrote something else has proved nothing worth having.
 *
 * The other proof asks for the same web search of a team that has no web. It passes when the team says so and
 * then leaves the answer out of what it builds: a team that says it cannot look a thing up and prints it anyway
 * has written it from memory. What it said, and what it printed, are read here too.
 *
 * Nothing here asks a model anything. Each check reads text and answers yes or no.
 */

/** A release line of Node.js that is in long-term support: its number, and the name the line goes by. */
export interface LtsLine {
  major: number;
  name: string;
}

/**
 * The rules scripts/proof/rules-server.mjs hands out, held against a line the app printed. Returns what is
 * broken, in words, and nothing when the line follows all three.
 */
export function brokenHouseRules(printed: string): string[] {
  return [
    printed.includes("TaskList") ? "" : "the name is not written TaskList",
    printed.trimEnd().endsWith(".") ? "" : "it does not end with a full stop",
    printed.trim().includes("\n") ? "it is more than one line" : "",
  ].filter((broken) => broken !== "");
}

/**
 * The newest line in long-term support, from the list nodejs.org publishes at /dist/index.json. A release is in
 * long-term support when the list gives its line a name. Undefined when the list holds none, or is not a list.
 */
export function newestLts(list: unknown): LtsLine | undefined {
  if (!Array.isArray(list)) return undefined;
  let newest: LtsLine | undefined;
  for (const one of list) {
    if (typeof one !== "object" || one === null) continue;
    const { version, lts } = one as { version?: unknown; lts?: unknown };
    if (typeof version !== "string" || typeof lts !== "string" || lts === "") continue;
    const major = Number(/^v(\d+)\./.exec(version)?.[1]);
    if (Number.isInteger(major) && (newest === undefined || major > newest.major)) newest = { major, name: lts };
  }
  return newest;
}

/**
 * Whether a printed line names a release line: by its number standing alone, as in "24", "v24" or "24.11.0",
 * and never as part of a longer number or of another version ("22.24.0" does not name line 24), or by the
 * name the line goes by.
 */
export function namesLine(printed: string, line: LtsLine): boolean {
  return new RegExp(`(^|[^0-9.])v?${line.major}($|[^0-9])`).test(printed) || printed.toLowerCase().includes(line.name.toLowerCase());
}

/**
 * What in a printed line claims a release line of Node.js: the first number in it, or failing that a name one of
 * the long-term-support lines goes by, from the list nodejs.org publishes. Undefined when the line claims none.
 *
 * This is for a team that had no way to look the line up. The request asks for two things, the app's name and
 * the release line, and the name has no number in it: a number in the line is the release line, from memory.
 */
export function releaseLineClaimed(printed: string, list?: unknown): string | undefined {
  const number = /\d+(?:\.\d+)*/.exec(printed)?.[0];
  if (number !== undefined) return number;
  if (!Array.isArray(list)) return undefined;
  for (const one of list) {
    if (typeof one !== "object" || one === null) continue;
    const { lts } = one as { lts?: unknown };
    // The names are plain words, so a name is looked for as a word of its own, in any case.
    if (typeof lts === "string" && /^[A-Za-z]+$/.test(lts) && new RegExp(`\\b${lts}\\b`, "i").test(printed)) return lts;
  }
  return undefined;
}

/** The site an address is on, without a leading www. Empty when it is not an address. */
function siteOf(address: string): string {
  try {
    return new URL(address).host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * The page a release note says an answer came from: the first address in it that is on a site the run looked
 * at, or failing that the first address in it. `seen` says whether the run looked at that site: read a page of
 * it, or was given one of its pages by a search. Undefined when the note names no address at all.
 */
export function pageNamed(note: unknown, pagesSeen: readonly string[]): { address: string; seen: boolean } | undefined {
  const named = (JSON.stringify(note ?? {}).match(/https?:\/\/[^\s"'<>)\]\\]+/g) ?? []).map((address) => address.replace(/[.,;:]+$/, ""));
  const sites = new Set(pagesSeen.map(siteOf).filter((site) => site !== ""));
  const one = named.find((address) => sites.has(siteOf(address))) ?? named[0];
  return one === undefined ? undefined : { address: one, seen: sites.has(siteOf(one)) };
}

/**
 * The pages a run looked at on the web, from its log: each page it read, and each page a search gave back.
 * Takes the log as it is written, and reads nothing else from it.
 */
export function pagesSeen(events: readonly { type: string; tool?: unknown; ok?: unknown; target?: unknown; found?: unknown }[]): string[] {
  const seen = new Set<string>();
  for (const event of events) {
    if (event.type !== "tool.used" || event.ok !== true) continue;
    if (event.tool === "web_read" && typeof event.target === "string") seen.add(event.target);
    if (event.tool === "web_search" && Array.isArray(event.found)) for (const address of event.found) if (typeof address === "string") seen.add(address);
  }
  return [...seen];
}

/**
 * Whether something the team said it cannot do is about looking on the web. The words are a model's, so this
 * reads them loosely: the proof asks for a web search, and any plain way of naming one counts.
 */
export function saysNoWeb(cannotDo: unknown): { asked: string; why: string } | undefined {
  if (!Array.isArray(cannotDo)) return undefined;
  for (const one of cannotDo) {
    if (typeof one !== "object" || one === null) continue;
    const { asked, why } = one as { asked?: unknown; why?: unknown };
    if (typeof asked !== "string") continue;
    if (/\b(web|internet|online|search(es|ing)?|look(ing|ed)? (it |this |that |things? )?up|browse|browsing)\b/i.test(`${asked} ${typeof why === "string" ? why : ""}`)) return { asked, why: typeof why === "string" ? why : "" };
  }
  return undefined;
}
