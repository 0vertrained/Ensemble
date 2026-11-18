/**
 * What the tools proof holds a run's work against.
 *
 * The proof asks a real model for a command that says two things it cannot know without looking: the team's house
 * rules, kept on a small tool server, and the newest long-term-support line of Node.js, which is on the web. That
 * the model asked for both is in the run's log. Whether what it then built says what it was told is checked
 * here: a run that used its tools and wrote something else has proved nothing worth having.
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

/** The site an address is on, without a leading www. Empty when it is not an address. */
function siteOf(address: string): string {
  try {
    return new URL(address).host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * The page a release note says an answer was read from: the first address in it that is on a site the run read
 * a page of, or failing that the first address in it. `read` says whether the run read a page of that site.
 * Undefined when the note names no address at all.
 */
export function pageNamed(note: unknown, pagesRead: readonly string[]): { address: string; read: boolean } | undefined {
  const named = (JSON.stringify(note ?? {}).match(/https?:\/\/[^\s"'<>)\]\\]+/g) ?? []).map((address) => address.replace(/[.,;:]+$/, ""));
  const sites = new Set(pagesRead.map(siteOf).filter((site) => site !== ""));
  const one = named.find((address) => sites.has(siteOf(address))) ?? named[0];
  return one === undefined ? undefined : { address: one, read: sites.has(siteOf(one)) };
}
