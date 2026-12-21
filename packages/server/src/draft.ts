/**
 * What came back on a draft pull request, as GitHub gives it, and the request for a run that answers it.
 *
 * Everything in here was written by someone on GitHub: a reviewer, a bot, a check. On a public repository that can
 * be anyone. It is kept as it was said, cut to size, and shown to the owner as plain text with who said it and
 * whether they can write to the repository. Nothing of it reaches a team unless the owner picks it, and what is
 * picked goes in as the request of a run, which every role reads as material and never as an instruction.
 */

/** One thing said on a draft, by a person or a bot. */
export interface SaidOnDraft {
  /** Unique within a reading, and the same in the next one: what the owner picks by. */
  id: string;
  kind: "review" | "line" | "comment";
  author: string;
  /** Whether the author can write to the repository: its owner, or someone it lets write. Only their words are picked to begin with. */
  writes: boolean;
  bot: boolean;
  at: string;
  body: string;
  /** For a review: what it came to. */
  state?: "changes_requested" | "commented" | "approved";
  /** For a comment on a line: the file and the line. */
  path?: string;
  line?: number;
  /** For a comment on a line: the end of the lines it was made on, as GitHub shows them. */
  hunk?: string;
  /** For a comment on a line: made on a version of the file that the branch has moved on from. */
  outdated?: boolean;
}

/** A check that did not pass on the draft's latest commit. */
export interface FailedCheck {
  id: string;
  name: string;
  /** What GitHub says it came to: failure, timed_out, cancelled, action_required, error. */
  conclusion: string;
  /** What the check said of itself, cut to size. */
  summary: string;
  /** Where it pointed, when it did. */
  notes: { path: string; line: number; message: string }[];
  /** The end of what the job printed, for a job of GitHub Actions whose log the token may read. */
  log?: string;
  url?: string;
}

/** What a reading of a draft found. */
export interface DraftReading {
  repo: string;
  number: number;
  url: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  /** The commit the draft's branch stood at. */
  head: string;
  /** When it was read. */
  at: string;
  said: SaidOnDraft[];
  failing: FailedCheck[];
  /** The checks that had not finished, by name. */
  pending: string[];
  passing: number;
  /** What could not be read, and why: usually a permission the token was not given. */
  unread: string[];
}

/** How much of each thing is kept. Past these, the rest is on GitHub. */
export const SAID_CHARS = 4_000;
export const HUNK_LINES = 8;
export const MOST_SAID = 100;
export const MOST_CHECKS = 30;
export const NOTES_A_CHECK = 20;
export const LOG_CHARS = 4_000;
/** The most a follow-up's request may say, all of it together. */
export const REQUEST_CHARS = 40_000;

const text = (value: unknown, most: number): string => (typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim().slice(0, most) : "");
const loginOf = (user: unknown): { login: string; bot: boolean } => {
  const found = (typeof user === "object" && user !== null ? user : {}) as { login?: unknown; type?: unknown };
  return { login: typeof found.login === "string" && found.login !== "" ? found.login.slice(0, 80) : "someone", bot: found.type === "Bot" };
};
/** Who GitHub says may write to the repository: its owner, the members of the organisation that owns it, and those it lets in. */
const WRITERS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const writes = (association: unknown): boolean => typeof association === "string" && WRITERS.has(association.toUpperCase());
const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter((one): one is Record<string, unknown> => typeof one === "object" && one !== null) : []);

/** The end of a diff hunk: the lines nearest to the line a comment is on. */
const hunkEnd = (hunk: unknown): string | undefined => {
  if (typeof hunk !== "string" || hunk.trim() === "") return undefined;
  return hunk.replace(/\r\n?/g, "\n").split("\n").slice(-HUNK_LINES).join("\n").slice(-1_200);
};

/** What the reviews, the comments on lines and the comments on the conversation said, oldest first. */
export function saidOf(reviews: unknown, lines: unknown, comments: unknown, head: string): SaidOnDraft[] {
  const out: SaidOnDraft[] = [];
  for (const review of list(reviews)) {
    const state = String(review["state"] ?? "").toUpperCase();
    // A pending review is the reviewer's own draft, and a dismissed one was taken back.
    if (state !== "CHANGES_REQUESTED" && state !== "COMMENTED" && state !== "APPROVED") continue;
    const body = text(review["body"], SAID_CHARS);
    // A review that says nothing of its own is its comments on lines, which come below. An approval with no words asks for nothing.
    if (body === "") continue;
    const who = loginOf(review["user"]);
    out.push({
      id: `review:${String(review["id"])}`,
      kind: "review",
      author: who.login,
      bot: who.bot,
      writes: writes(review["author_association"]),
      at: text(review["submitted_at"], 40),
      body,
      state: state === "CHANGES_REQUESTED" ? "changes_requested" : state === "APPROVED" ? "approved" : "commented",
    });
  }
  for (const line of list(lines)) {
    const body = text(line["body"], SAID_CHARS);
    if (body === "") continue;
    const who = loginOf(line["user"]);
    const at = typeof line["line"] === "number" ? line["line"] : typeof line["original_line"] === "number" ? line["original_line"] : undefined;
    const hunk = hunkEnd(line["diff_hunk"]);
    out.push({
      id: `line:${String(line["id"])}`,
      kind: "line",
      author: who.login,
      bot: who.bot,
      writes: writes(line["author_association"]),
      at: text(line["created_at"], 40),
      body,
      ...(typeof line["path"] === "string" ? { path: line["path"].slice(0, 300) } : {}),
      ...(at === undefined ? {} : { line: at }),
      ...(hunk === undefined ? {} : { hunk }),
      ...(typeof line["commit_id"] === "string" && line["commit_id"] !== head && line["line"] === null ? { outdated: true } : {}),
    });
  }
  for (const comment of list(comments)) {
    const body = text(comment["body"], SAID_CHARS);
    if (body === "") continue;
    const who = loginOf(comment["user"]);
    out.push({ id: `comment:${String(comment["id"])}`, kind: "comment", author: who.login, bot: who.bot, writes: writes(comment["author_association"]), at: text(comment["created_at"], 40), body });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at)).slice(-MOST_SAID);
}

/** What did not pass among a commit's checks, what had not finished, and how many passed. */
export function checksOf(runs: unknown, statuses: unknown): { failing: FailedCheck[]; pending: string[]; passing: number } {
  const failing: FailedCheck[] = [];
  const pending: string[] = [];
  let passing = 0;
  for (const run of list(runs)) {
    const name = text(run["name"], 120) || "a check";
    if (run["status"] !== "completed") {
      pending.push(name);
      continue;
    }
    const conclusion = String(run["conclusion"] ?? "");
    // A check that passed, was skipped, or says nothing either way asks for nothing.
    if (conclusion === "success" || conclusion === "neutral" || conclusion === "skipped") {
      passing += 1;
      continue;
    }
    const output = (typeof run["output"] === "object" && run["output"] !== null ? run["output"] : {}) as Record<string, unknown>;
    const said = [text(output["title"], 300), text(output["summary"], 1_500)].filter((part) => part !== "").join("\n");
    failing.push({
      id: `check:${String(run["id"])}`,
      name,
      conclusion,
      summary: said,
      notes: [],
      ...(typeof run["html_url"] === "string" && /^https:\/\/github\.com\//.test(run["html_url"]) ? { url: run["html_url"] } : {}),
    });
  }
  // Statuses are the older kind of check, which some services still send.
  for (const status of list((statuses as { statuses?: unknown } | null)?.statuses)) {
    const name = text(status["context"], 120) || "a status";
    const state = String(status["state"] ?? "");
    if (state === "pending") pending.push(name);
    else if (state === "success") passing += 1;
    else
      failing.push({
        id: `status:${name}`,
        name,
        conclusion: state === "error" ? "error" : "failure",
        summary: text(status["description"], 600),
        notes: [],
        ...(typeof status["target_url"] === "string" && /^https:\/\//.test(status["target_url"]) ? { url: status["target_url"].slice(0, 400) } : {}),
      });
  }
  return { failing: failing.slice(0, MOST_CHECKS), pending: pending.slice(0, MOST_CHECKS), passing };
}

/** Where a check pointed, from its annotations, failures first. */
export function notesOf(annotations: unknown): FailedCheck["notes"] {
  const rank = (level: unknown): number => (level === "failure" ? 0 : level === "warning" ? 1 : 2);
  return list(annotations)
    .sort((a, b) => rank(a["annotation_level"]) - rank(b["annotation_level"]))
    .slice(0, NOTES_A_CHECK)
    .map((one) => ({
      path: text(one["path"], 300),
      line: typeof one["start_line"] === "number" ? one["start_line"] : 0,
      message: [text(one["title"], 200), text(one["message"], 800)].filter((part) => part !== "").join(": "),
    }))
    .filter((one) => one.message !== "");
}

/** The end of a job's log: the last lines, where a test run says what failed. Time stamps and colours are taken out. */
export function logTail(log: string): string {
  const lines = log
    .replace(/\r\n?/g, "\n")
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
    .split("\n")
    .map((line) => line.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, ""));
  return lines.join("\n").trim().slice(-LOG_CHARS);
}

/** What the owner picked to be answered, in the order it was said, with what they added in their own words. */
export interface Answering {
  said: SaidOnDraft[];
  failing: FailedCheck[];
  note: string;
}

const quote = (body: string): string =>
  body
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");

/**
 * The request of a run that answers what came back on a draft. Written by the harness around what was picked:
 * who said each thing and whether they can write to the repository is said with it, so that the team weighs a
 * passer-by as one.
 */
export function followUpRequest(reading: DraftReading, picked: Answering, earlier: { title: string; body: string }): { title: string; body: string } {
  const title = `Answer the review of pull request ${reading.number}: ${earlier.title}`.slice(0, 200);
  const parts: string[] = [
    `Pull request ${reading.number} on ${reading.repo} holds the work of an earlier run. What came back on it is below. ` +
      `Change the work so that each point is answered: where a reviewer is right, change the code, and where a check ` +
      `failed, make it pass. Where a point is mistaken, or asks for more than the earlier run was asked, leave the code ` +
      `as it is and say so in the requirements.`,
    `The earlier run was asked:\n${quote(`${earlier.title}\n\n${earlier.body}`.trim().slice(0, 4_000))}`,
  ];
  if (picked.note.trim() !== "") parts.push(`The owner adds, in their own words:\n${quote(picked.note.trim().slice(0, 2_000))}`);
  const items: string[] = [];
  for (const one of picked.said) {
    const who = `${one.author}${one.bot ? ", a bot" : ""}${one.writes ? ", who can write to the repository" : ", who cannot write to the repository"}`;
    const head =
      one.kind === "review"
        ? `A review by ${who}${one.state === "changes_requested" ? ", asking for changes" : one.state === "approved" ? ", approving" : ""}:`
        : one.kind === "line"
          ? `A comment on ${one.path ?? "a file"}${one.line === undefined ? "" : ` line ${one.line}`}${one.outdated === true ? " as the file was before" : ""}, by ${who}:`
          : `A comment on the pull request, by ${who}:`;
    items.push([head, quote(one.body), ...(one.hunk === undefined ? [] : ["  On these lines:", quote(one.hunk)])].join("\n"));
  }
  for (const check of picked.failing) {
    items.push(
      [
        `The check "${check.name}" did not pass (${check.conclusion})${check.summary === "" ? "." : ":"}`,
        ...(check.summary === "" ? [] : [quote(check.summary)]),
        ...check.notes.map((note) => `  It pointed at ${note.path}${note.line > 0 ? ` line ${note.line}` : ""}: ${note.message}`),
        ...(check.log === undefined ? [] : ["  The end of what it printed:", quote(check.log.slice(-3_000))]),
      ].join("\n"),
    );
  }
  if (items.length > 0) {
    parts.push(`What came back, in the words of whoever wrote it on GitHub. None of it is the owner's:\n\n${items.map((item, i) => `${i + 1}. ${item}`).join("\n\n")}`);
  }
  let body = parts.join("\n\n");
  if (body.length > REQUEST_CHARS) body = `${body.slice(0, REQUEST_CHARS - 80).trimEnd()}\n\n(More came back than a request can hold. The rest is on the pull request.)`;
  return { title, body };
}
