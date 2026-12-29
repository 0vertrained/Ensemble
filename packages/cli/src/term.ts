#!/usr/bin/env node
/**
 * Ensemble in a terminal.
 *
 * This is a client of the running app. It talks to the same server the web app does, signs in with the same
 * password, and does what a person does there: talks to the aide, starts a run the aide put up, reads a plan
 * and approves it, answers a tool that waits, and watches a run. It holds no model key and reaches nothing the
 * app's own pages cannot: every change it asks for goes through the server's own checks.
 *
 * The file stands alone on purpose. It imports nothing but Node, so the app can hand it out as one file and a
 * computer with Node and nothing else can run it:
 *
 *   node ensemble.mjs --server http://ensemble:4317
 *
 * What the server sends is printed as text and never obeyed: escape sequences and control characters are taken
 * out of everything a model, a tool or an issue wrote before it reaches the screen.
 */
import { realpathSync } from "node:fs";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { OnOldCode, RunEvent, StartedNow, StillRun, Unrun } from "@ensemble/core";
import type { ChatEvent, ChatSummary, DraftView, OfferStanding, OrderView, OrdersView, RunSummary, SaidOnDraft, Taking, Went } from "@ensemble/server";

/** The commit this copy was handed out at. The app writes it in when it serves the file; a copy run from the code has none. */
const HANDED_OUT_AT = "__ENSEMBLE_COMMIT__";

// ------------------------------------------------------------------------------------------------ words

/**
 * Takes out of text everything that is not text: escape sequences, control characters, and the marks that
 * reorder a line's letters. An escape sequence can move the cursor, recolour what is on screen or rename the
 * window, and a carriage return can write over a line that was already read.
 *
 * It reads one character at a time and remembers where it was, because text that arrives in pieces can break a
 * sequence in two: the half in one piece and the half in the next are both dropped.
 */
export class Clean {
  private state: "text" | "escape" | "control" | "string" | "string-end" = "text";
  /** How much of a string sequence has been dropped. One that never ends is given up on, so text comes back. */
  private dropped = 0;

  feed(text: string): string {
    let out = "";
    for (const char of text) {
      const code = char.codePointAt(0) ?? 0;
      switch (this.state) {
        case "escape":
          // After ESC: "[" opens a control sequence, "]" and a few others a string. Anything else was one character long.
          this.state = char === "[" ? "control" : char === "]" || char === "P" || char === "X" || char === "^" || char === "_" ? "string" : "text";
          this.dropped = 0;
          continue;
        case "control":
          // Parameters, then one final character. A control character in the middle ends it early.
          if (code >= 0x40 && code <= 0x7e) this.state = "text";
          else if (code < 0x20) {
            this.state = "text";
            if (char === "\n") out += char;
          }
          continue;
        case "string":
          this.dropped += 1;
          if (char === "\u0007" || char === "\u009c") this.state = "text";
          else if (char === "\u001b") this.state = "string-end";
          else if (char === "\n" || this.dropped > 512) {
            this.state = "text";
            if (char === "\n") out += char;
          }
          continue;
        case "string-end":
          this.state = char === "\\" ? "text" : "string";
          continue;
        default:
          break;
      }
      if (char === "\u001b") this.state = "escape";
      else if (char === "\u009b") this.state = "control";
      else if (char === "\u009d" || char === "\u0090") {
        this.state = "string";
        this.dropped = 0;
      } else if (char === "\n" || char === "\t") out += char;
      else if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
      else if ((code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)) continue;
      else out += char;
    }
    return out;
  }
}

/** Text from the server, a model, a tool or an issue, made safe to print. */
export function plain(text: unknown): string {
  return new Clean().feed(String(text ?? ""));
}

const oneLine = (text: unknown): string => plain(text).replace(/\s+/g, " ").trim();
const clip = (text: string, most: number): string => (text.length > most ? `${text.slice(0, Math.max(0, most - 1))}…` : text);
const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** How long ago a moment was, in the fewest words. */
export function ago(iso: string, now: Date = new Date()): string {
  const seconds = Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 1000));
  if (Number.isNaN(seconds)) return "";
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** Text folded to a width, with every line set in by the same margin. A line with no space in it is left whole. */
export function wrap(text: string, width: number, margin = ""): string {
  const room = Math.max(20, width - margin.length);
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    // What a line starts with, such as the spaces before code or a list's dash, is kept on the lines it folds into.
    const lead = /^\s*/.exec(paragraph)?.[0] ?? "";
    let line = lead;
    for (const word of paragraph.slice(lead.length).split(/ +/)) {
      if (line.length > lead.length && line.length + 1 + word.length > room) {
        lines.push(line);
        line = lead + word;
      } else {
        line += (line.length > lead.length ? " " : "") + word;
      }
    }
    lines.push(line);
  }
  return lines.map((line) => (line === "" ? "" : margin + line)).join("\n");
}

/** One ink, as on the app's own display: things differ by being bold, dim or inverted, and by nothing else. */
export class Paint {
  constructor(private readonly on: boolean) {}
  private wrap(code: number, off: number, text: string): string {
    return this.on ? `\u001b[${code}m${text}\u001b[${off}m` : text;
  }
  bold(text: string): string {
    return this.wrap(1, 22, text);
  }
  dim(text: string): string {
    return this.wrap(2, 22, text);
  }
  invert(text: string): string {
    return this.wrap(7, 27, text);
  }
}

/** Where the terminal app writes, and how it asks. A test stands in for the screen and the keyboard with this. */
export interface Io {
  write(text: string): void;
  /** Ask for one line. */
  ask(question: string): Promise<string>;
  /** Ask for one line that is not shown as it is typed. */
  secret(question: string): Promise<string>;
  columns(): number;
  /** Whether bold, dim and inverted text can be shown. */
  styled: boolean;
  /** Whether there is a person to ask. Without one, a question is answered no. */
  interactive: boolean;
}

/**
 * Text that arrives a piece at a time, folded at words as it comes. A piece can end in the middle of a word, so
 * a word is written only once it is whole.
 */
export class Flow {
  private column = 0;
  private word = "";
  private wrote = false;
  private readonly clean = new Clean();
  constructor(
    private readonly out: (text: string) => void,
    private readonly width: number,
    private readonly margin = "  ",
  ) {}

  private place(word: string): void {
    if (word.trim() === "") return;
    if (this.column === 0) {
      this.out(this.margin);
      this.column = this.margin.length;
    } else if (this.column + 1 + word.length > this.width) {
      this.out(`\n${this.margin}`);
      this.column = this.margin.length;
    } else {
      this.out(" ");
      this.column += 1;
    }
    this.out(word);
    this.column += word.length;
    this.wrote = true;
  }

  write(chunk: string): void {
    for (const char of this.clean.feed(chunk)) {
      if (char === "\n") {
        this.place(this.word);
        this.word = "";
        this.out("\n");
        this.column = 0;
        this.wrote = true;
      } else if ((char === " " || char === "\t") && this.column === 0 && this.word.trim() === "") {
        // The spaces a line starts with are how code is laid out, so they are kept with its first word.
        this.word += char === "\t" ? "  " : char;
      } else if (char === " " || char === "\t") {
        this.place(this.word);
        this.word = "";
      } else {
        this.word += char;
      }
    }
  }

  /** Write what is left, and end the line. Returns whether anything was written at all. */
  end(): boolean {
    this.place(this.word);
    this.word = "";
    if (this.column > 0) this.out("\n");
    this.column = 0;
    return this.wrote;
  }
}

// ------------------------------------------------------------------------------------------------ the server

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface ServerState {
  canRunModels: boolean;
  defaultModel: string;
  sandbox: { isolated: boolean; refuses: boolean; detail: string };
  usage: { tokens: number; limit: number; resetsAt: string };
  spend: { limitUsd: number; todayUsd?: number } | null;
  version: { commit: string | null; since: string };
  models: { chosen: { strong?: string; fast?: string; aide?: string } };
  notify: { on: boolean; to?: "ntfy" | "discord" } | null;
  /** The bot on Discord. Absent from an app older than this terminal. */
  discord?: { on: boolean; owner: string | null; line: string } | null;
}

interface Session {
  required: boolean;
  configured: boolean;
  signedIn: boolean;
}

/** The app's API, as a page uses it: the page's token on every change, and the owner's session where one is asked for. */
export class Client {
  private token = "";
  private readonly fetchImpl: typeof fetch;
  /** The session as it is sent: "ensemble_session=…", or nothing. */
  cookie: string;

  constructor(
    readonly base: string,
    options: { cookie?: string; fetch?: typeof fetch } = {},
  ) {
    this.cookie = options.cookie ?? "";
    this.fetchImpl = options.fetch ?? fetch;
  }

  private async send(route: string, init: { method?: string; body?: string; headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<Response> {
    try {
      return await this.fetchImpl(`${this.base}${route}`, {
        ...init,
        // No connection is kept for the next request. The app restarts to take an update, and a request sent
        // down a connection the old app left behind would be lost without anyone knowing whether it was done.
        headers: { connection: "close", ...(this.cookie === "" ? {} : { cookie: this.cookie }), ...init.headers },
        // Starting a run can mean fetching a repository first, which the app itself gives three minutes.
        signal: init.signal ?? AbortSignal.timeout(300_000),
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") throw error;
      throw new ApiError(0, `The app at ${this.base} is not answering. Check that it is running, and that this computer can reach it.`);
    }
  }

  /** The token the app writes into its page. Every change has to carry it, and it is new each time the app starts. */
  private async readToken(): Promise<void> {
    const page = await this.send("/");
    const found = /name="ensemble-token" content="([0-9a-f]+)"/.exec(await page.text());
    this.token = found?.[1] ?? "";
  }

  private async answer<T>(response: Response): Promise<T> {
    const data = (await response.json().catch(() => ({}))) as T & { error?: string };
    if (!response.ok) throw new ApiError(response.status, oneLine(data.error ?? `The app answered with an error (HTTP ${response.status}).`));
    return data;
  }

  async get<T>(route: string): Promise<T> {
    return this.answer<T>(await this.send(route));
  }

  /**
   * Ask for a change. It carries the page's token, as a change from the app's own page does. Where the token is
   * refused, the app has started again since it was read, as it does to take an update: a fresh one is read and
   * the change is asked for once more.
   */
  private async change(route: string, body: unknown): Promise<Response> {
    const once = async (): Promise<Response> => {
      if (this.token === "") await this.readToken();
      if (this.token === "") throw new ApiError(503, `The app at ${this.base} gave no page to read its token from, so nothing can be changed from here. On the server, the web app has to be built.`);
      return this.send(route, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "x-ensemble-token": this.token } });
    };
    const first = await once();
    if (first.status !== 403) return first;
    await first.arrayBuffer().catch(() => undefined);
    this.token = "";
    const second = await once();
    if (second.status !== 403) return second;
    await second.arrayBuffer().catch(() => undefined);
    throw new ApiError(403, "The app would not take that as coming from its own page, twice over. It may be in the middle of restarting: try again in a moment.");
  }

  async post<T>(route: string, body: unknown = {}): Promise<T> {
    return this.answer<T>(await this.change(route, body));
  }

  /** Something the app gives as a file: its bytes, as they are. */
  async file(route: string): Promise<Uint8Array> {
    const response = await this.send(route);
    if (!response.ok) await this.answer(response);
    return new Uint8Array(await response.arrayBuffer());
  }

  session(): Promise<Session> {
    return this.get<Session>("/api/session");
  }

  /** Sign in with the owner's password. The session the app hands back is kept for the requests that follow. */
  async signIn(password: string): Promise<void> {
    const response = await this.change("/api/session", { password });
    const set = response.headers.get("set-cookie") ?? "";
    await this.answer(response);
    this.cookie = set.split(";")[0] ?? "";
  }

  async signOut(): Promise<void> {
    await this.post("/api/session/end").catch(() => undefined);
    this.cookie = "";
  }

  /**
   * Follow a stream of events until it ends or the signal stops it. Each event is handed to the function named
   * for it. A stream the server closes resolves; one that breaks rejects.
   */
  async stream(route: string, on: Record<string, (data: unknown) => void>, signal: AbortSignal): Promise<void> {
    let response: Response;
    try {
      response = await this.send(route, { headers: { accept: "text/event-stream" }, signal });
    } catch (error) {
      if (signal.aborted) return;
      throw error;
    }
    if (!response.ok || response.body === null) return void (await this.answer(response));
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let held = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        held += decoder.decode(value, { stream: true });
        for (let at = held.indexOf("\n\n"); at !== -1; at = held.indexOf("\n\n")) {
          const block = held.slice(0, at);
          held = held.slice(at + 2);
          let event = "message";
          const data: string[] = [];
          for (const line of block.split("\n")) {
            if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
          }
          if (data.length === 0) continue;
          let parsed: unknown;
          try {
            parsed = JSON.parse(data.join("\n"));
          } catch {
            continue;
          }
          on[event]?.(parsed);
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      throw error instanceof ApiError ? error : new ApiError(0, "The connection to the app was lost.");
    } finally {
      reader.cancel().catch(() => undefined);
    }
  }
}

// ------------------------------------------------------------------------------------------------ what a run says

/** How a run stands, in the words the app's own list uses. */
export function standing(run: Pick<RunSummary, "status" | "live" | "asks">): string {
  if (run.live && (run.status === "awaiting_approval" || run.asks > 0)) return "NEEDS YOU";
  switch (run.status) {
    case "running":
      return "RUNNING";
    case "succeeded":
      return "DONE";
    case "escalated":
      return "ASKED FOR HELP";
    case "rejected":
      return "SENT BACK";
    case "awaiting_approval":
    case "interrupted":
      return "INTERRUPTED";
    default:
      return "STOPPED";
  }
}

const KINDS: Record<string, string> = {
  prd: "the requirements",
  architecture: "the architecture",
  design_spec: "the design",
  task_plan: "the plan",
  change_set: "a change",
  review: "a review",
  test_suite: "the tests",
  test_update: "the change to the project's own tests",
  defect_report: "a report on the failing tests",
  security_review: "the security review",
  release_note: "the release note",
};
const kindOf = (kind: unknown): string => KINDS[String(kind)] ?? oneLine(kind).replaceAll("_", " ");
/** What the log calls QA's change to tests the project had, where a task has its id. */
const PROJECT_TESTS = "tests";
/** And the job of one agent that has it to itself. */
const ONE_AGENT_TASK = "T-0";
/** A piece of work by the name the log has for it: a task keeps its id, and that change is said in words. */
const workOf = (id: string): string => (id === PROJECT_TESTS ? "the change to the project's own tests" : id === ONE_AGENT_TASK ? "the change" : oneLine(id));
const of = (subject: unknown): string => (typeof subject !== "string" || subject === "" ? "" : `${subject === PROJECT_TESTS || subject === ONE_AGENT_TASK ? " of" : " for"} ${workOf(subject)}`);
/** What an agent is writing, or has handed in. The change of one agent that has the job to itself is all there is of it. */
const pieceOf = (event: { kind: string; subject?: string }): string => (event.kind === "change_set" && event.subject === ONE_AGENT_TASK ? "the change" : `${kindOf(event.kind)}${of(event.subject)}`);
/** What a plan or a finished run did to tests the project had, for the line that says so. */
const testFiles = (n: number): string => plural(n, "test file");
/** Most files shown that have the tests started another way. */
const ALTERED_SHOWN = 12;
const howMany = (runs: number): string => (runs === 0 ? "none is" : runs === 1 ? "one is" : `${runs} are`);
/** What a count says of the tests somebody had, in the words that core has for it. This file stands alone, so it has them again. */
export function stillInShort({ had, runs, atMost, untouched, packages, silent, unfelt, tables, short }: StillRun, whose = "you had"): string {
  if (short !== undefined) return `Of the ${short.had === 1 ? "one test" : `${short.had} tests`} in ${short.files.length === 1 ? "a file" : `${short.files.length} files`} that this work changes, ${howMany(short.runs)} run.`;
  const those = `${had === 1 ? "one" : had} ${packages === true ? `package${had === 1 ? "" : "s"} with tests` : `test${had === 1 ? "" : "s"}`} ${whose}${untouched === true ? " in files that this work leaves alone" : ""}`;
  if (silent === true) return `The test command does not say any more whether it runs the ${those}, and one that fails does not count.`;
  if (runs < had) return `Of the ${those}, ${atMost === true && runs > 0 ? "at most " : ""}${howMany(runs)} still run.${tables === true ? " Some files have a test for each entry of a table, so it may only be that one of those has fewer entries now." : ""}`;
  return `${had === 1 ? `The ${those} is` : `All ${those} are`} still run${unfelt === undefined ? "" : ", and one that fails does not count any more"}.`;
}
/** And where that is, or how the harness knows of a failure that does not count. */
export const whereItIs = ({ unfelt, files = 1, short }: StillRun): string =>
  short !== undefined ? ` ${short.files.length === 1 ? "It is" : "They are"} ${short.files.slice(0, 3).join(", ")}${short.files.length > 3 ? ` and ${short.files.length - 3} more` : ""}.` : unfelt === undefined ? "" : ` The harness made one in ${unfelt}${files === 1 ? "" : `, and one in ${files === 2 ? "another file" : `each of ${files - 1} other files`},`} fail on purpose, and the test command passed all the same.`;
const testsIt = (files: readonly string[]): string => `The tests that this work brings in ${files.slice(0, 3).join(", ")}${files.length > 3 ? ` and ${files.length - 3} more files` : ""}`;
/** What is said of tests that the work brings and that prove nothing: they are never run, or they pass without it as well. */
export const unrunSaid = ({ files, passes }: Unrun): string => `${testsIt(files)} ${passes === true ? "pass without it as well" : "are never run by the test command"}.`;
export const unrunTold = (unrun: Unrun): string => `${unrunSaid(unrun)} ${unrun.passes === true ? "They hold nothing that is new." : "They prove nothing yet."}`;
/** And where something would notice if the work were taken out again. */
export const heldSaid = ({ files }: Pick<OnOldCode, "files">): string => `At least one of the ${testsIt(files).slice("The ".length)} fails without it, as it should be.`;
/** What the work does to how your tests are run, and what became of them once they were started as before it. The same words as in the pull request. */
export const startedSaid = ({ altered }: Pick<StartedNow, "altered">, whose = "your"): string => (altered.length > 0 ? `This work has ${whose} tests started another way than before.` : `Not all of ${whose} tests count with this work.`);
export const oldWaySaid = ({ altered, before }: Pick<StartedNow, "altered" | "before">): string =>
  before === "passed"
    ? "Started as they were before, they pass as well."
    : before === "needed"
      ? "Started as they were before, the test command fails. That hides nothing: all of them are run as they are started now, and one that fails counts."
      : before === "failed"
        ? "Started as they were before, some of them fail. The reviewer was shown that and let it through."
        : altered.length === 0
          ? "The harness knows of nothing that was altered for that."
          : "How they end as they were started before is not known.";
/** The same on the end of a line, where not all of them are run any more, or one that fails does not count. */
const stillIn = (still: StillRun | undefined): string => (still === undefined || (still.runs >= still.had && still.unfelt === undefined && still.short === undefined) ? "" : ` ${stillInShort(still)}`);
/** The same of the tests that came with the work. */
const ownIn = ({ unrun, oldCode }: { unrun?: Unrun; oldCode?: OnOldCode }): string => {
  const said = unrun !== undefined ? unrunSaid(unrun) : oldCode !== undefined ? heldSaid(oldCode) : "";
  return said === "" ? "" : `. ${clip(oneLine(said), 300).replace(/\.$/, "")}`;
};
/** Whether a run of the tests passed. */
const endedWell = (one: { exitCode: number | null; timedOut: boolean }): boolean => one.exitCode === 0 && !one.timedOut;

const VERBS: Record<string, string> = {
  list_files: "listed",
  read_file: "read",
  search: "searched for",
  outline: "read the outline of",
  find_symbol: "looked up",
  find_code: "searched the code for",
  find_tests: "was shown",
  wiki_search: "searched the wiki for",
  wiki_read: "read the wiki page",
  web_search: "searched the web for",
  web_read: "read the web page",
  mcp: "used the tool",
  run: "ran",
  project_files: "listed",
  project_read: "read",
  project_search: "searched for",
  runs_list: "looked at the runs",
  run_read: "read the run",
  wiki_write: "wrote the wiki page",
  skill_read: "read the skill",
  skill_write: "wrote the skill",
  run_propose: "put up a run",
};

/** One event of a run as a line for someone watching, or nothing for the events too small to say. */
/** Roles as a person names them, in a sentence. */
const ROLE_NAMES: Record<string, string> = {
  product_owner: "the product owner",
  architect: "the architect",
  designer: "the designer",
  tech_lead: "the tech lead",
  developer: "the developers",
  reviewer: "the code reviewer",
  qa: "the QA engineer",
  security: "the security reviewer",
  release: "the release engineer",
};
const roleNames = (ids: readonly string[]): string => {
  const names = ids.map((id) => ROLE_NAMES[id] ?? oneLine(id));
  return names.length <= 1 ? (names[0] ?? "nobody") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
};

export function eventLine(event: RunEvent): { text: string; loud?: boolean } | undefined {
  switch (event.type) {
    case "run.started":
      return {
        text:
          `Started${event.by === undefined ? "" : ` by the standing order "${oneLine(event.by)}"`}${event.alone === true ? ", one agent alone" : ""}${event.harness === "aider" ? ", by Aider" : ""}` +
          `${event.without === undefined || event.without.length === 0 ? "" : `, without ${roleNames(event.without)}`}: ${oneLine(event.request.title)}`,
      };
    case "run.resumed":
      return { text: `Picked up again${event.by === "restart" ? ", after the app restarted" : ""}.` };
    case "stage.started":
      return { text: event.stage === "one_agent" ? "One agent has the job first, and a reviewer reads what it does" : `Stage: ${event.stage}`, loud: true };
    case "stage.skipped":
      return { text: `Stage: ${event.stage}, skipped. ${oneLine(event.reason)}` };
    case "agent.called":
      return { text: `  ${event.agent} is writing ${pieceOf(event)}${event.attempt > 1 ? ` (attempt ${event.attempt})` : ""}` };
    case "artifact.rejected":
      return { text: `  ${event.agent}'s reply was turned down: ${clip(oneLine(event.errors[0] ?? "it did not fit"), 160)}` };
    case "artifact.accepted":
      return { text: `  ${event.agent} handed in ${pieceOf(event)}` };
    case "model.switched":
      return { text: `  ${event.agent}'s call moved from ${oneLine(event.from)} to ${oneLine(event.to)}` };
    case "tool.used":
      return { text: `  ${event.agent} ${VERBS[event.tool] ?? "asked for"} ${clip(oneLine(event.target), 100)}${event.ok ? "" : event.tool === "run" && event.chars > 0 ? " (it failed)" : " (nothing shown)"}` };
    case "tool.asked":
      return { text: `${event.agent} asks to use ${oneLine(event.tool)} on ${oneLine(event.server)}, and waits for your answer. /asks shows what would be sent.`, loud: true };
    case "tool.answered":
      return { text: `  ${event.allowed ? "Allowed" : "Not allowed"} by ${oneLine(event.by)}${fromWhere(event.via)}.` };
    case "task.assigned":
      return { text: `  ${event.taskId === ONE_AGENT_TASK ? "the job" : event.taskId} goes to ${event.agent}` };
    case "task.completed":
      return { text: `  ${workOf(event.taskId)} is done` };
    case "gate.evaluated":
      return { text: `  ${event.gate.replaceAll("_", " ")}${of(event.subject)}: ${event.passed ? "passed" : "did not pass"}${event.passed ? "" : `. ${clip(oneLine(event.detail), 200)}`}` };
    case "rework.requested":
      return { text: `  ${workOf(event.taskId)} goes back after ${event.source === "tests" ? "the tests" : event.source === "trial" ? "the harness tried it" : "review"}, round ${event.round}: ${clip(oneLine(event.reasons[0] ?? ""), 160)}` };
    case "draft.kept":
      return { text: `  the harness goes back to draft ${event.draft} of ${workOf(event.taskId)}, which had passed: ${clip(oneLine(event.why), 160)}` };
    case "files.written": {
      const removed = event.removed ?? [];
      const wrote = event.paths.length > 0 ? `wrote ${clip(event.paths.map(oneLine).join(", "), 140)}` : "";
      const took = removed.length > 0 ? `removed ${clip(removed.map(oneLine).join(", "), 100)}` : "";
      return { text: `  ${event.agent} ${[wrote, took].filter((part) => part !== "").join(", and ") || "wrote nothing"}` };
    }
    case "trial.ran":
      return {
        text: `  the harness tried ${workOf(event.taskId)} at a desk: ${clip(oneLine(event.command), 60)} ${event.exitCode === 0 && !event.timedOut ? "passed" : event.timedOut ? "timed out" : `failed (exit ${event.exitCode ?? "?"})`}${event.before === "failed" ? ", and was failing before it" : ""}, ${(event.durationMs / 1000).toFixed(1)} s${(event.asBefore ?? []).length > 0 ? `, with ${clip((event.asBefore ?? []).map(oneLine).join(", "), 100)} as before the run` : ""}${(event.leftOut ?? []).length > 0 ? `, without ${clip((event.leftOut ?? []).map(oneLine).join(", "), 100)}, which waits for another task` : ""}${(event.unfinished ?? []).length > 0 ? `, and ${clip((event.unfinished ?? []).map(oneLine).join(", "), 100)} waits for another task` : ""}${(event.onlyOwn ?? []).length > 0 ? `. It fails only for its own test files: ${clip((event.onlyOwn ?? []).map(oneLine).join(", "), 100)}` : ""}${(event.start ?? []).length > 0 ? `. ${(event.start ?? []).every((one) => one.landed === true) ? "Earlier work has" : "It has"} your tests started another way, in ${clip((event.start ?? []).map((one) => oneLine(one.path)).join(", "), 100)}${event.oldStart === undefined ? "" : `. Started as before, ${endedWell(event.oldStart) ? "they pass as well" : event.startNeeded === true ? "the command fails, which hides none of them" : "they fail"}`}` : ""}${stillIn(event.still) === "" ? "" : `.${stillIn(event.still).slice(0, -1)}`}${ownIn(event)}`,
      };
    case "update.tried":
      // Nothing else has been changed there, so a test that holds the change fails. That is what is hoped for.
      return {
        text: `  the harness ran ${clip(oneLine(event.file), 100)}, as QA changed it, on the project as it was: ${event.timedOut || event.exitCode === null ? "it came to no answer" : event.exitCode === 0 ? "it passes there, so it shows nothing new" : "it fails there, as it should"}, ${(event.durationMs / 1000).toFixed(1)} s`,
      };
    case "commit.made":
      return { text: `  recorded as ${event.sha.slice(0, 7)} on ${oneLine(event.branch)}: ${clip(oneLine(event.message), 120)}` };
    case "branch.added":
      return { text: `The run's work was put on the branch ${oneLine(event.branch)} in your folder, ${plural(event.commits, "commit")} on top of ${event.base.slice(0, 7)}.`, loud: true };
    case "pull_request.opened":
      return { text: `A ${event.draft ? "draft " : ""}pull request was opened on ${oneLine(event.repo)}, number ${event.number}: ${clip(oneLine(event.url), 160)}`, loud: true };
    case "pull_request.read":
      return {
        text: `  read pull request ${event.number}: ${event.state}, ${plural(event.said, "thing")} said, ${plural(event.failing, "failing check")}${event.pending > 0 ? `, ${plural(event.pending, "check")} still running` : ""}`,
      };
    case "pull_request.updated":
      return { text: `${plural(event.commits, "commit")} pushed to pull request ${event.number} on ${oneLine(event.repo)}: ${clip(oneLine(event.url), 160)}`, loud: true };
    case "command.ran":
      return { text: `  ran ${clip(oneLine(event.command), 60)}: ${event.exitCode === 0 ? "passed" : event.timedOut ? "timed out" : `failed (exit ${event.exitCode ?? "?"})`}, ${(event.durationMs / 1000).toFixed(1)} s${event.oldStart === undefined ? "" : `. With your tests started as before the work, ${endedWell(event.oldStart) ? "they pass as well" : event.startNeeded === true ? "the command fails, which hides none of them" : "they fail"}`}${stillIn(event.still) === "" ? "" : `.${stillIn(event.still).slice(0, -1)}`}${ownIn(event)}` };
    case "project.read": {
      // Where a command came from is said only when it is not simply the usual one for the stack.
      const how = (command: { command: string; from: "you" | "rules" | "stack" | "default" }): string =>
        `${clip(oneLine(command.command), 80)}${command.from === "you" ? " (typed)" : command.from === "rules" ? ` (from ${oneLine(event.rules?.path ?? "the project's instructions")})` : command.from === "default" ? ", the app's own command" : ""}`;
      const is = event.stack === undefined ? "nothing in the project says what it is built with" : `the project is ${oneLine(event.stack)}`;
      const rules =
        event.rules === undefined
          ? ""
          : event.rules.path === ""
            ? `. The team is told of the instructions for agents in ${plural(event.rules.more, "folder")} of it`
            : `. Its ${oneLine(event.rules.path)} is shown to the team`;
      return { text: `  ${is}: ${event.setup === undefined ? "" : `installed with ${how(event.setup)}, `}tested with ${how(event.test)}${rules}` };
    }
    case "project.built":
      return {
        text: `  built once before the team began: ${clip(oneLine(event.command), 60)} ${event.exitCode === 0 && !event.timedOut ? "passed" : event.timedOut ? "ran out of time" : `failed (exit ${event.exitCode ?? "?"})`}, ${(event.durationMs / 1000).toFixed(1)} s${event.exitCode === 0 && !event.timedOut ? "" : ". The run goes on from a project that is not built"}`,
      };
    case "roles.instructed":
      return { text: `  your standing instructions went to ${roleNames(Object.keys(event.roles))}` };
    case "handed.over":
      return { text: `The job goes to the team: ${event.by === "agent" ? "the one agent says " : ""}${clip(oneLine(event.why), 200)}`, loud: true };
    case "team.sized":
      return {
        text:
          event.size === "one"
            ? `  a job for one agent and a reviewer: ${clip(oneLine(event.why), 160)}`
            : event.size === "small"
            ? `  a small job, for one developer and a reviewer: ${event.by === "you" ? "the short path was asked for" : clip(oneLine(event.why), 160)}`
            : `  a job for the whole team: ${clip(oneLine(event.why), 160)}`,
      };
    case "plan.made":
      return { text: `  the harness made the plan from the design: ${plural(event.plan.tasks.length, "task")}` };
    case "code.mapped":
      return { text: `  the team has a map of the code: ${plural(event.files, "file")}, ${plural(event.symbols, "definition")}${event.partial ? ". That is part of the project, which is larger than the map holds" : ""}` };
    case "wiki.consulted":
      return { text: `  the team was handed ${plural(event.pages.length, "page")} of the wiki` };
    case "approval.requested":
      return { text: `The plan is ready, and waits for you.${(event.cannotDo ?? 0) > 0 ? " The team says it cannot do part of what was asked." : ""}${(event.outdated ?? 0) > 0 ? ` It changes tests you have, in ${testFiles(event.outdated ?? 0)}.` : ""} /plan reads it.`, loud: true };
    case "approval.resolved":
      return { text: `  The plan was ${event.approved ? "approved" : "sent back"} by ${oneLine(event.by)}${fromWhere(event.via)}.` };
    case "operator.paused":
    case "operator.resumed":
    case "operator.boosted":
    case "operator.unboosted":
    case "operator.nudged":
    case "operator.message":
      return { text: `  ${event.agent} was ${event.type.slice(9)} from the monitor` };
    case "run.finished":
      return {
        text:
          event.status === "succeeded"
            ? `Finished. Every check passed.${(event.cannotDo ?? 0) > 0 ? " Part of what was asked was not done: /plan says which." : ""}${(event.testsChanged ?? 0) > 0 ? ` ${testFiles(event.testsChanged ?? 0)} you already had ${event.testsChanged === 1 ? "was" : "were"} changed for it.` : ""}${(event.remarks ?? 0) > 0 ? ` The reviewer left ${plural(event.remarks ?? 0, "remark")} for you to judge: /run reads ${event.remarks === 1 ? "it" : "them"}.` : ""}${event.start === undefined ? "" : ` ${event.start.altered.length === 0 ? "Not all of your tests count with it" : `It has your tests started another way than before${event.start.before === "failed" ? ", and started as before some of them fail" : ""}`}${stillIn(event.start.still) === "" ? ":" : `.${stillIn(event.start.still)}`} /run says ${stillIn(event.start.still) === "" ? "how" : "more"}.`}${event.unrun === undefined ? "" : ` It brings tests that ${event.unrun.passes === true ? "pass without it as well" : "are never run"}: /run says which.`}`
            : `Stopped: ${clip(oneLine(event.reason ?? "it could not go on"), 300)}`,
        loud: true,
      };
    default:
      return undefined;
  }
}

interface Remark {
  file?: string;
  comment: string;
  shows?: string;
  /** Set where its reviewer says that nothing its owner asked for goes against it. */
  beyond?: true;
}

interface PlanTask {
  id: string;
  title: string;
  description: string;
  files: string[];
  dependsOn: string[];
}

/** What is known of a run from its events: the plan as it stands, and the tools that wait for an answer. */
export function readRun(events: readonly RunEvent[]): {
  title: string;
  body: string;
  plan?: PlanTask[];
  /** One agent has the job first, or has done it. Absent once the job is the team's. */
  one?: "working" | "done";
  /** Why the one agent's job went to the team, where it did. */
  wentToTheTeam?: string;
  /** Who worked on the job, or works on it. */
  team?: { size: "one" | "small" | "whole"; by: "harness" | "you"; why: string };
  planWaits: boolean;
  asks: { id: string; agent: string; server: string; tool: string; arguments: string }[];
  /** What the request asks for that the team said it has no way to do, each with the reason. */
  cannotDo: { asked: string; why: string }[];
  /** Tests the project has that the plan changes, each with the criterion that contradicts it and why. */
  outdated: { file: string; tests: string[]; criterion: string; why: string }[];
  /** What a reviewer made more of than a minor point in work that it let through, for the owner to judge. */
  remarks: Remark[];
  /** What finished work alters of how the project's tests are started, and how those it had end once they are started as before. */
  start?: StartedNow;
  /** Tests that finished work brings and that are never run. */
  unrun?: Unrun;
  /** Roles left off the team, which only a benchmark does. */
  without: readonly string[];
  last?: RunEvent;
} {
  let title = "";
  let body = "";
  let plan: PlanTask[] | undefined;
  let one: "working" | "done" | undefined;
  let wentToTheTeam: string | undefined;
  let team: { size: "one" | "small" | "whole"; by: "harness" | "you"; why: string } | undefined;
  let planWaits = false;
  let cannotDo: { asked: string; why: string }[] = [];
  let outdated: { file: string; tests: string[]; criterion: string; why: string }[] = [];
  let without: readonly string[] = [];
  // The last review of each piece of work, and what was left of it where the work was let through. In runs that began
  // before a finding had to show something, anything held the work up. QA's change to the project's own tests still is.
  let shown = false;
  const said = new Map<string | undefined, Remark[]>();
  const left = new Map<string | undefined, Remark[]>();
  const asks = new Map<string, { id: string; agent: string; server: string; tool: string; arguments: string }>();
  let start: ReturnType<typeof readRun>["start"];
  let unrun: Unrun | undefined;
  for (const event of events) {
    if (event.type === "run.started") {
      title = event.request.title;
      body = event.request.body;
      without = event.without ?? [];
      shown = event.shown === true;
      if (event.first === true) one = "working";
    } else if (event.type === "handed.over") {
      one = undefined;
      wentToTheTeam = event.why;
    } else if (event.type === "artifact.accepted" && event.kind === "prd") {
      // A model wrote these, and a log can hold anything: only what has the shape is kept.
      const said = (event.artifact as { cannotDo?: unknown } | null)?.cannotDo;
      cannotDo = Array.isArray(said) ? said.flatMap((one: unknown) => (typeof one === "object" && one !== null && typeof (one as { asked?: unknown }).asked === "string" ? [{ asked: (one as { asked: string }).asked, why: String((one as { why?: unknown }).why ?? "") }] : [])) : [];
    } else if (event.type === "artifact.accepted" && event.kind === "architecture") {
      const said = (event.artifact as { outdated?: unknown } | null)?.outdated;
      outdated = Array.isArray(said)
        ? said.flatMap((one: unknown) => {
            const { file, tests, criterion, why } = (one ?? {}) as Record<string, unknown>;
            return typeof file === "string" && Array.isArray(tests) ? [{ file, tests: tests.map(String), criterion: String(criterion ?? ""), why: String(why ?? "") }] : [];
          })
        : [];
    } else if (event.type === "artifact.accepted" && event.kind === "task_plan") {
      const tasks = (event.artifact as { tasks?: unknown }).tasks;
      if (Array.isArray(tasks)) plan = tasks as PlanTask[];
    } else if (event.type === "plan.made") plan = event.plan.tasks;
    else if (event.type === "team.sized") {
      team = { size: event.size, by: event.by, why: event.why };
      if (event.size === "one") one = "done";
    } else if (event.type === "artifact.accepted" && event.kind === "review") {
      const found: unknown = (event.artifact as { findings?: unknown } | null)?.findings;
      said.set(
        event.subject,
        (Array.isArray(found) ? found : []).flatMap((one: unknown) => {
          const { severity, file, comment, shows, against } = (one ?? {}) as Record<string, unknown>;
          return typeof comment === "string" && severity !== "minor" ? [{ comment, ...(typeof file === "string" ? { file } : {}), ...(typeof shows === "string" ? { shows } : {}), ...(against === "neither" ? { beyond: true as const } : {}) }] : [];
        }),
      );
    } else if (event.type === "gate.evaluated" && event.gate === "review") left.set(event.subject, shown && event.passed && event.subject !== "tests" ? (said.get(event.subject) ?? []) : []);
    else if (event.type === "approval.requested") planWaits = true;
    else if (event.type === "approval.resolved" || event.type === "run.finished") planWaits = false;
    else if (event.type === "tool.asked") asks.set(event.ask, { id: event.ask, agent: event.agent, server: event.server, tool: event.tool, arguments: event.arguments });
    else if (event.type === "tool.answered") asks.delete(event.ask);
    if (event.type === "run.finished" || event.type === "run.resumed") {
      asks.clear();
      start = event.type === "run.finished" ? event.start : undefined;
      unrun = event.type === "run.finished" ? event.unrun : undefined;
    }
  }
  const last = events.at(-1);
  // On a team without QA nobody changes them, unless the job is small and its developer does.
  if (without.includes("qa") && team?.size !== "small") outdated = [];
  return { title, body, ...(plan === undefined ? {} : { plan }), ...(one === undefined ? {} : { one }), ...(wentToTheTeam === undefined ? {} : { wentToTheTeam }), ...(team === undefined ? {} : { team }), planWaits, asks: [...asks.values()], cannotDo, outdated, remarks: [...left.values()].flat(), ...(start === undefined ? {} : { start }), ...(unrun === undefined ? {} : { unrun }), without, ...(last === undefined ? {} : { last }) };
}

/** Where a person gave an answer, when that was not the app itself. */
const fromWhere = (via: string | undefined): string => (via === undefined ? "" : `, from ${via === "discord" ? "Discord" : oneLine(via)}`);

/** What would be sent to a tool, set out to be read: JSON as lines, and anything else as it is. */
function shown(sent: string): string {
  try {
    return plain(JSON.stringify(JSON.parse(sent), null, 2));
  } catch {
    return plain(sent);
  }
}

// ------------------------------------------------------------------------------------------------ the terminal

const HELP: [string, string][] = [
  ["(anything else)", "Say it to the aide. It answers here, and can put up a run for you to start."],
  ["/runs", "List the runs, newest first."],
  ["/run [n]", "How one run stands. Without a number: the one that needs you, or the newest."],
  ["/watch [n]", "Follow a run as it happens. Ctrl+C comes back here."],
  ["/plan [n]", "Read the plan that waits for you."],
  ["/approve [n]", "Approve the plan. The team starts writing code."],
  ["/sendback [n] <why>", "Send the plan back, which ends the run. Say why."],
  ["/asks [n]", "The tools that wait for your answer, with what each would be sent."],
  ["/allow [n], /deny [n]", "Answer the tool that has waited longest."],
  ["/start", "Start the run the aide last put up. /start demo starts the demo."],
  ["/stop [n]", "Stop a run that is going."],
  ["/continue [n] [note]", "Pick up a run that stopped short, with a note to the team if you give one."],
  ["/again [n]", "Start a stopped run over, as a new run."],
  ["/branch [n]", "Put a finished run's work on a new branch in the folder it worked on a copy of. It asks first."],
  ["/patch [n] [file]", "Save a run's work as a patch, here on this computer."],
  ["/pr [n]", "Open a finished run's work as a draft pull request on the repository it worked on, or push the work of a run that answered a draft to that draft. It asks first."],
  ["/draft [n]", "Read what came back on a run's draft: reviews, comments and checks. Nothing on GitHub is changed."],
  ["/answer [n] [note]", "Start a run that answers what /draft marks picked, with a note to the team if you give one. It asks first."],
  ["/orders", "List the standing orders. /order now|on|off <n> acts on one."],
  ["/wiki <question>", "Search the wiki."],
  ["/new", "Begin a new conversation with the aide. /chats lists them, /chat <n> goes back to one."],
  ["/status", "The server: models, today's use, and whether messages reach your phone."],
  ["/signout", "End this terminal's session with the app."],
  ["/quit", "Leave. Ctrl+D does the same."],
];

export interface TerminalOptions {
  /** Answer yes to every question that only confirms. For scripts. */
  yes?: boolean;
  /** Print what the server answered as JSON, where a command lists something. */
  json?: boolean;
  /** Called when the session with the app changes, so that it can be kept. */
  onSession?: (cookie: string) => void | Promise<void>;
  /** The owner's password, where a script gives it instead of a person typing it. */
  password?: string;
  now?: () => Date;
}

export class Terminal {
  readonly paint: Paint;
  /** The runs as last listed, so that a number names one. */
  private listed: RunSummary[] = [];
  private orders: OrderView[] = [];
  private chats: ChatSummary[] = [];
  private chat: string | undefined;
  /** The run the aide last put up in this conversation, if it has not been started. */
  private proposal: { chat: string; id: string; title: string } | undefined;
  /** What stops the thing in hand when Ctrl+C is pressed: following a run, or the aide's answer. */
  private stopper: (() => void) | undefined;
  /** How far each run was read by the notices, so that nothing is announced twice. */
  private readonly told = new Map<string, string>();

  constructor(
    readonly client: Client,
    private readonly io: Io,
    private readonly options: TerminalOptions = {},
  ) {
    this.paint = new Paint(io.styled);
  }

  private get width(): number {
    return Math.max(40, Math.min(100, this.io.columns()));
  }

  private say(text = ""): void {
    this.io.write(`${text}\n`);
  }

  private note(text: string): void {
    this.say(this.paint.dim(wrap(text, this.width)));
  }

  private loud(text: string): void {
    this.say(this.loudly(text));
  }

  private async confirm(question: string): Promise<boolean> {
    if (this.options.yes === true) return true;
    // A script that asked for something and did not get it has to be able to tell.
    if (!this.io.interactive) throw new ApiError(409, `${question} Nobody is here to say yes, so it was not done. Pass --yes to do it without asking.`);
    return /^y(es)?$/i.test((await this.io.ask(`${question} [y/N] `)).trim());
  }

  /** Ctrl+C: stop what is in hand, if anything is. Returns whether there was something to stop. */
  interrupt(): boolean {
    if (this.stopper === undefined) return false;
    this.stopper();
    return true;
  }

  // ------------------------------------------------------------------ signing in

  /** Make sure the app knows this terminal, asking for the owner's password where the app asks for one. */
  async enter(): Promise<void> {
    const session = await this.client.session();
    if (!session.required || session.signedIn) return;
    if (!session.configured) throw new ApiError(401, `Nobody has chosen the owner's password yet. Open ${this.client.base} in a browser first and choose one.`);
    const fromEnv = this.options.password;
    if (!this.io.interactive && fromEnv === undefined) throw new ApiError(401, "The app asks for the owner's password, and nobody is here to type it. Sign in once from a terminal, or set ENSEMBLE_PASSWORD.");
    for (let tries = 0; tries < 3; tries++) {
      const password = fromEnv ?? (await this.io.secret("The owner's password: "));
      try {
        await this.client.signIn(password);
        await this.options.onSession?.(this.client.cookie);
        return;
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 401 || fromEnv !== undefined) throw error;
        this.say(error.message);
      }
    }
    throw new ApiError(401, "That was three tries. Start again when you have the password.");
  }

  /** Do something, and where the app says this terminal is not signed in, sign in and do it once more. */
  private async signedIn<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
      await this.enter();
      return work();
    }
  }

  private get<T>(route: string): Promise<T> {
    return this.signedIn(() => this.client.get<T>(route));
  }

  private post<T>(route: string, body: unknown = {}): Promise<T> {
    return this.signedIn(() => this.client.post<T>(route, body));
  }

  // ------------------------------------------------------------------ the first lines

  private loudly(text: string): string {
    return `${this.paint.invert(" ! ")} ${this.paint.bold(text)}`;
  }

  async welcome(): Promise<void> {
    const state = await this.get<ServerState>("/api/state");
    this.say(`${this.paint.bold("ENSEMBLE")}  ${this.paint.dim(this.client.base)}`);
    const commit = state.version.commit;
    if (!HANDED_OUT_AT.startsWith("__") && commit !== null && commit !== HANDED_OUT_AT) {
      this.note(`This copy of the terminal app is older than the app it talks to. Fetch it again: curl -o ensemble.mjs ${this.client.base}/ensemble.mjs`);
    }
    if (!state.canRunModels) this.note("No model key is saved on the server, so only the demo can run and the aide cannot answer.");
    for (const line of await this.news(true)) this.say(line);
    this.note("Type to talk to the aide. /help lists what else there is.");
  }

  /**
   * What needs the person, and what ended, since the last look, as lines to print. The first look says how
   * things stand; later ones say only what changed. Nothing is written here: at the prompt these lines go
   * above what is being typed, which only whoever owns the keyboard can do.
   */
  async news(first = false): Promise<string[]> {
    const runs = (await this.get<{ runs: RunSummary[] }>("/api/runs")).runs;
    const lines: string[] = [];
    const name = (run: RunSummary): string => `"${clip(oneLine(run.title), 60)}"`;
    const needs = (run: RunSummary): string => this.loudly(`${name(run)} needs you. ${run.status === "awaiting_approval" ? "/plan reads its plan." : "/asks shows the tool that waits."}`);
    if (first && runs.length > 0) lines.push(this.paint.dim(`${plural(runs.length, "run")}, ${runs.filter((run) => run.live).length} going now.`));
    for (const run of runs) {
      const now = standing(run);
      const before = this.told.get(run.id);
      this.told.set(run.id, now);
      if (first) {
        if (now === "NEEDS YOU") lines.push(needs(run));
        continue;
      }
      if (before === now) continue;
      // A run nobody here has seen, that is already over, is old news.
      if (before === undefined && !run.live) continue;
      if (now === "NEEDS YOU") lines.push(needs(run));
      else if (now === "DONE") lines.push(`${this.paint.bold("Finished:")} ${name(run)}. Every check passed.`);
      else if (!run.live && now !== "SENT BACK") lines.push(`${this.paint.bold("Stopped:")} ${name(run)}. ${clip(oneLine(run.reason ?? ""), 160)}`);
      else if (before === undefined && run.by !== undefined) lines.push(`The standing order "${oneLine(run.by)}" started ${name(run)}.`);
    }
    return lines;
  }

  // ------------------------------------------------------------------ commands

  /** Do what one line asks. A line that is not a command is said to the aide. */
  async line(typed: string): Promise<void> {
    const text = typed.trim();
    if (text === "") return;
    if (!text.startsWith("/")) return this.talk(text);
    const [name = "", ...rest] = text.slice(1).split(/\s+/);
    return this.command(name.toLowerCase(), rest);
  }

  /** Do one command, by name. The same names work after a slash and as arguments on the command line. */
  async command(name: string, args: string[]): Promise<void> {
    switch (name) {
      case "help":
      case "?":
        return this.help();
      case "runs":
        return this.runs();
      case "run":
        return this.run(args[0]);
      case "watch":
        await this.watch(args[0]);
        return;
      case "plan":
        return this.plan(args[0]);
      case "approve":
        return this.approve(args[0]);
      case "sendback":
        return this.sendBack(args);
      case "asks":
        return this.asks(args[0]);
      case "allow":
      case "deny":
        return this.answer(args[0], name === "allow");
      case "start":
        return this.start(args);
      case "stop":
        return this.stop(args[0]);
      case "continue":
        return this.goOn(args);
      case "again":
        return this.again(args[0]);
      case "branch":
        return this.branch(args[0]);
      case "patch":
        return this.patch(args);
      case "pr":
        return this.pullRequest(args[0]);
      case "draft":
        return this.draft(args[0]);
      case "answer":
        return this.answerDraft(args);
      case "orders":
        return this.listOrders();
      case "order":
        return this.order(args);
      case "wiki":
        return this.wiki(args.join(" "));
      case "ask":
        return this.talk(args.join(" "));
      case "new":
        this.chat = undefined;
        this.proposal = undefined;
        return this.note("A new conversation. What you say next begins it.");
      case "chats":
        return this.listChats();
      case "chat":
        return this.goTo(args[0]);
      case "status":
        return this.status();
      case "signout":
        await this.client.signOut();
        await this.options.onSession?.("");
        return this.note("Signed out. The next thing you do here asks for the password again.");
      default:
        throw new ApiError(400, `There is no command /${oneLine(name)}. /help lists them.`);
    }
  }

  private help(): void {
    const wide = Math.max(...HELP.map(([name]) => name.length));
    for (const [name, does] of HELP) this.say(`${this.paint.bold(name.padEnd(wide))}  ${wrap(does, this.width - wide - 2).replaceAll("\n", `\n${" ".repeat(wide + 2)}`)}`);
  }

  /** The run a command means: a number from the last list, an id, or the one most worth a look when nothing is given. */
  private async pick(given: string | undefined): Promise<RunSummary> {
    const runs = (await this.get<{ runs: RunSummary[] }>("/api/runs")).runs;
    if (given === undefined || given === "") {
      const found = runs.find((run) => standing(run) === "NEEDS YOU") ?? runs.find((run) => run.live) ?? runs[0];
      if (found === undefined) throw new ApiError(404, "There are no runs yet. /start demo starts one that costs nothing.");
      return found;
    }
    if (/^\d{1,3}$/.test(given)) {
      // A number names a line of the list as it was last shown, even if runs have started since.
      const from = this.listed.length > 0 ? this.listed : runs;
      const wanted = from[Number(given) - 1];
      const found = wanted === undefined ? undefined : runs.find((run) => run.id === wanted.id);
      if (found === undefined) throw new ApiError(404, `There is no run ${given} in the list. /runs shows it.`);
      return found;
    }
    const found = runs.find((run) => run.id === given) ?? runs.find((run) => run.id.endsWith(given));
    if (found === undefined) throw new ApiError(404, `There is no run "${oneLine(given)}". /runs lists them.`);
    return found;
  }

  private async runs(): Promise<void> {
    const runs = (await this.get<{ runs: RunSummary[] }>("/api/runs")).runs;
    this.listed = runs;
    if (this.options.json === true) return this.say(JSON.stringify(runs, null, 2));
    if (runs.length === 0) return this.note("There are no runs yet. /start demo starts one that costs nothing.");
    const now = (this.options.now ?? (() => new Date()))();
    const shownRuns = runs.slice(0, 15);
    for (const [index, run] of shownRuns.entries()) {
      const state = standing(run);
      const tag = state === "NEEDS YOU" ? this.paint.invert(state) : state === "RUNNING" ? this.paint.bold(state) : this.paint.dim(state);
      const pad = " ".repeat(Math.max(1, 15 - state.length));
      const about = [ago(run.startedAt, now), oneLine(run.source), run.by === undefined ? "" : `by the order "${oneLine(run.by)}"`].filter((part) => part !== "").join(", ");
      this.say(`${String(index + 1).padStart(2)}  ${tag}${pad}${clip(oneLine(run.title), Math.max(20, this.width - 22))}`);
      this.say(this.paint.dim(`    ${" ".repeat(15)}${clip(about, Math.max(20, this.width - 22))}`));
    }
    if (runs.length > shownRuns.length) this.note(`And ${runs.length - shownRuns.length} older ones, in the app.`);
  }

  /** Every event of a run so far. The stream sends them all and then says it has caught up. */
  private async eventsOf(id: string): Promise<RunEvent[]> {
    const events: RunEvent[] = [];
    const stop = new AbortController();
    await this.signedIn(() =>
      this.client.stream(
        `/api/runs/${id}/stream`,
        {
          "run-event": (event) => void events.push(event as RunEvent),
          "caught-up": () => stop.abort(),
          end: () => stop.abort(),
        },
        stop.signal,
      ),
    );
    return events;
  }

  private async run(given: string | undefined): Promise<void> {
    const run = await this.pick(given);
    const events = await this.eventsOf(run.id);
    if (this.options.json === true) return this.say(JSON.stringify(run, null, 2));
    const read = readRun(events);
    this.say(this.paint.bold(wrap(oneLine(run.title), this.width)));
    const state = standing(run);
    this.say(`${state === "NEEDS YOU" ? this.paint.invert(state) : this.paint.bold(state)}  ${this.paint.dim(`${oneLine(run.source)}, started ${ago(run.startedAt, (this.options.now ?? (() => new Date()))())}${run.by === undefined ? "" : `, by the standing order "${oneLine(run.by)}"`}`)}`);
    this.note(`${plural(run.modelCalls, "model call")}, ${run.tokens.toLocaleString("en-US")} tokens.`);
    const stages = events.flatMap((event) => (event.type === "stage.started" ? [event.stage as string] : []));
    if (stages.length > 0) this.note(`Stages so far: ${[...new Set(stages)].map((stage) => stage.replaceAll("_", " ")).join(", ")}.`);
    if (read.team?.size === "one") this.note(`One agent did it and a reviewer read it: ${clip(oneLine(read.team.why), 200)}.`);
    if (read.wentToTheTeam !== undefined) this.note(`One agent had it first, and it went to the team: ${clip(oneLine(read.wentToTheTeam), 300)}`);
    if (run.reason !== undefined && !run.live) this.say(wrap(`It stopped: ${oneLine(run.reason)}`, this.width));
    if (run.status === "succeeded" && read.remarks.length > 0) {
      // The work passed every test, and whoever takes it is to know what its reviewer still had against it.
      this.say(this.paint.bold(wrap(`The reviewer left ${plural(read.remarks.length, "remark")} for you to judge.`, this.width)));
      this.note(`${read.remarks.length === 1 ? "It" : "They"} did not hold the work up. ${read.remarks.length === 1 ? "It is" : "They are"} what the reviewer suspects and did not show, would like the tests to hold as well, or asks for beyond your request.`);
      for (const one of read.remarks) {
        this.say(wrap(`- ${one.file === undefined ? "" : `${oneLine(one.file)}: `}${clip(oneLine(one.comment), 600)}`, this.width, "  ").trimStart());
        if (one.shows !== undefined) this.say(this.paint.dim(wrap(clip(oneLine(one.shows), 400), this.width, "  ")));
        if (one.beyond === true) this.say(this.paint.dim("  The reviewer says that your request does not ask for this."));
      }
    }
    if (run.status === "succeeded" && read.start !== undefined) {
      // Every check passed, and what runs the checks is not what it was: a test may be left out by now.
      this.say(this.paint.bold(wrap(startedSaid(read.start), this.width)));
      const { altered, still } = read.start;
      for (const one of altered.slice(0, ALTERED_SHOWN)) this.say(wrap(`- ${oneLine(one.path)} ${clip(oneLine(one.said), 600)}.`, this.width, "  ").trimStart());
      if (altered.length > ALTERED_SHOWN) this.note(`And ${altered.length - ALTERED_SHOWN} more.`);
      if (still !== undefined) this.say(wrap(oneLine(`${stillInShort(still)}${whereItIs(still)}`), this.width));
      this.note(`${oldWaySaid(read.start)} Check that no test you count on is left out.`);
    }
    if (run.status === "succeeded" && read.unrun !== undefined) this.say(this.paint.bold(wrap(oneLine(unrunTold(read.unrun)), this.width)));
    if (run.live && read.planWaits) this.loud("Its plan waits for you. /plan reads it.");
    for (const ask of run.live ? read.asks : []) this.loud(`${ask.agent} asks to use ${oneLine(ask.tool)} on ${oneLine(ask.server)}. /asks shows what would be sent.`);
    if (!run.live && run.canContinue) this.note("It can be picked up where it stopped: /continue.");
    else if (!run.live && run.whyNotContinue !== undefined && run.status !== "succeeded") this.note(oneLine(run.whyNotContinue));
    if (run.home !== undefined) this.say(wrap(`Its work was put on the branch ${oneLine(run.home.branch)}${run.folder === undefined ? "" : ` in ${oneLine(run.folder)}`}.`, this.width));
    if (run.followUp !== undefined) this.note(`It answers pull request ${run.followUp.number}, from what came back on it.`);
    if (run.pullRequest?.updated === true) this.say(wrap(`Its work was pushed to pull request ${run.pullRequest.number}: ${oneLine(run.pullRequest.url)}`, this.width));
    else if (run.pullRequest !== undefined) this.say(wrap(`A ${run.pullRequest.draft ? "draft " : ""}pull request is open for it: ${oneLine(run.pullRequest.url)}`, this.width));
    await this.takeable(run);
    const recent = events.flatMap((event) => eventLine(event) ?? []).slice(-6);
    if (recent.length > 0) {
      this.say();
      for (const line of recent) this.say(this.paint.dim(clip(line.text, this.width)));
    }
  }

  /** Say how the work of a run that is over can be taken from here, as the app says it stands. Nothing where there is none to take. */
  private async takeable(run: RunSummary): Promise<void> {
    if (run.live || run.commits === 0) return;
    const taking = await this.get<Taking>(`/api/runs/${run.id}/home`).catch(() => undefined);
    if (taking?.patch === undefined) return;
    const branch = taking.home?.can === true ? `/branch puts its work on a new branch in ${oneLine(taking.home.folder)}. ` : "";
    this.note(`${branch}/patch saves ${branch !== "" ? "it" : run.status === "succeeded" ? "its work" : "what had landed by then"} as a file on this computer.`);
  }

  private async plan(given: string | undefined): Promise<void> {
    const run = await this.pick(given);
    const read = readRun(await this.eventsOf(run.id));
    if (read.plan === undefined) {
      const why =
        read.one === "done"
          ? "was done by one agent, with no plan. /run says what came of it."
          : read.one === undefined
            ? "has no plan yet."
            : run.live
              ? "is with one agent, and has no plan. It gets one if the job goes to the team."
              : "was with one agent when it stopped, and has no plan.";
      return this.note(`"${clip(oneLine(run.title), 60)}" ${why}`);
    }
    if (this.options.json === true) {
      const beside = { ...(read.cannotDo.length > 0 ? { cannotDo: read.cannotDo } : {}), ...(read.outdated.length > 0 ? { outdated: read.outdated } : {}) };
      return this.say(JSON.stringify(Object.keys(beside).length > 0 ? { ...beside, tasks: read.plan } : read.plan, null, 2));
    }
    this.say(this.paint.bold(wrap(oneLine(read.title), this.width)));
    if (read.body.trim() !== "") this.note(clip(oneLine(read.body), 400));
    this.say();
    if (read.cannotDo.length > 0) {
      // Before the tasks, so that it is read before an answer is given. The words are the team's own.
      this.say(this.paint.bold(wrap(`The team says it cannot do ${read.cannotDo.length === 1 ? "one thing" : `${read.cannotDo.length} things`} you asked for. The plan goes ahead without ${read.cannotDo.length === 1 ? "it" : "them"}.`, this.width)));
      for (const one of read.cannotDo) {
        this.say(wrap(`- ${clip(oneLine(one.asked), 300)}`, this.width, "  ").trimStart());
        if (one.why.trim() !== "") this.say(this.paint.dim(wrap(clip(oneLine(one.why), 300), this.width, "  ")));
      }
      this.say();
    }
    if (read.team?.size === "small") {
      // Said before the tasks: it is what a yes to this plan agrees to.
      this.say(wrap("A small job: one developer writes the change and its tests, and a reviewer reads both. The tech lead, the designer and QA sit this one out.", this.width));
      this.say(this.paint.dim(wrap(read.team.by === "you" ? "The short path was asked for when the run was started." : `The harness counted the design to decide: ${clip(oneLine(read.team.why), 200)}.`, this.width)));
      this.say();
    }
    if (read.outdated.length > 0) {
      // A test that is changed holds the work to something else than it did, so which ones is said before an answer is given.
      const count = read.outdated.reduce((sum, one) => sum + one.tests.length, 0);
      const it = count === 1 ? "it" : "them";
      this.say(
        this.paint.bold(
          wrap(`What you asked for contradicts ${plural(count, "test")} the project has. ${read.team?.size === "small" ? `The developer changes ${it} with the code` : `QA brings ${it} up to date before the code is written`}${read.without.includes("reviewer") ? "" : ", and the reviewer reads the change"}.`, this.width),
        ),
      );
      for (const one of read.outdated) {
        this.say(wrap(`- ${clip(one.tests.map((test) => `"${oneLine(test)}"`).join(", "), 300)} in ${oneLine(one.file)}, by ${oneLine(one.criterion)}`, this.width, "  ").trimStart());
        if (one.why.trim() !== "") this.say(this.paint.dim(wrap(clip(oneLine(one.why), 300), this.width, "  ")));
      }
      this.say();
    }
    for (const task of read.plan) {
      this.say(`${this.paint.bold(oneLine(task.id))}  ${wrap(oneLine(task.title), this.width - 6).replaceAll("\n", "\n      ")}`);
      this.say(wrap(oneLine(task.description), this.width, "      "));
      this.say(this.paint.dim(wrap(`Files: ${task.files.map(oneLine).join(", ")}${task.dependsOn.length > 0 ? `. After ${task.dependsOn.map(oneLine).join(", ")}.` : ""}`, this.width, "      ")));
    }
    this.say();
    if (run.live && read.planWaits) this.note("It waits for you. /approve lets the team write the code. /sendback <why> ends the run.");
    else this.note("This plan is not waiting for an answer.");
  }

  private async approve(given: string | undefined): Promise<void> {
    const run = await this.pick(given);
    const read = readRun(await this.eventsOf(run.id));
    if (!run.live || !read.planWaits) throw new ApiError(409, `"${clip(oneLine(run.title), 60)}" has no plan waiting for an answer.`);
    const short = read.cannotDo.length === 0 ? "" : ` It says it cannot do ${read.cannotDo.length === 1 ? "one thing" : `${read.cannotDo.length} things`} you asked for: /plan says which.`;
    // On a small job a yes gives the work to one developer, tests and all, and that is said where the yes is asked for.
    const who = read.team?.size === "small" ? " It is a small job: one developer writes the change and its tests, and a reviewer reads both." : " The team starts writing code.";
    const tests = read.outdated.reduce((sum, one) => sum + one.tests.length, 0);
    const opens = tests === 0 ? "" : ` It changes ${plural(tests, "test")} you have: /plan says which.`;
    if (!(await this.confirm(`Approve the plan of "${clip(oneLine(run.title), 60)}", ${plural(read.plan?.length ?? 0, "task")}?${short}${opens}${who}`))) return this.note("Left as it is.");
    await this.post(`/api/runs/${run.id}/approval`, { approved: true });
    this.say("Approved. /watch follows the team.");
  }

  private async sendBack(args: string[]): Promise<void> {
    // The first word names a run only when it is a number or an id; anything else is the start of the reason.
    const named = args[0] !== undefined && (/^\d{1,3}$/.test(args[0]) || /^\d{14}-[0-9a-f]{6}$/.test(args[0]));
    const run = await this.pick(named ? args[0] : undefined);
    const why = args.slice(named ? 1 : 0).join(" ").trim();
    if (why === "") throw new ApiError(400, "Say why, so the team knows what should change: /sendback <why>");
    await this.post(`/api/runs/${run.id}/approval`, { approved: false, note: why });
    this.say(`Sent back. "${clip(oneLine(run.title), 60)}" has ended. /again starts it over.`);
  }

  private async asks(given: string | undefined): Promise<void> {
    const run = await this.pick(given);
    const read = readRun(await this.eventsOf(run.id));
    const waiting = run.live ? read.asks : [];
    if (waiting.length === 0) return this.note(`No tool of "${clip(oneLine(run.title), 60)}" waits for an answer.`);
    for (const ask of waiting) {
      this.say(`${this.paint.bold(ask.agent)} asks to use ${this.paint.bold(oneLine(ask.tool))} on ${oneLine(ask.server)}. It would be sent:`);
      this.say(wrap(clip(shown(ask.arguments), 3000), this.width, "    "));
    }
    this.note("/allow lets the one that has waited longest run once. /deny turns it down.");
  }

  private async answer(given: string | undefined, allowed: boolean): Promise<void> {
    const run = await this.pick(given);
    const ask = (run.live ? readRun(await this.eventsOf(run.id)).asks : [])[0];
    if (ask === undefined) throw new ApiError(409, `No tool of "${clip(oneLine(run.title), 60)}" waits for an answer.`);
    if (allowed) {
      // Allowing is the answer that lets something out of the project, so what would be sent is shown first.
      this.say(`${ask.agent} would send ${oneLine(ask.tool)} on ${oneLine(ask.server)}:`);
      this.say(wrap(clip(shown(ask.arguments), 3000), this.width, "    "));
      if (!(await this.confirm("Allow this once?"))) return this.note("Left waiting.");
    }
    await this.post(`/api/runs/${run.id}/asks/${encodeURIComponent(ask.id)}`, { allowed });
    this.say(allowed ? "Allowed, this once." : "Not allowed. The agent goes on without it.");
  }

  private async start(args: string[]): Promise<void> {
    if (args[0] === "demo") {
      const run = await this.post<RunSummary>("/api/runs", { source: "demo" });
      this.told.set(run.id, standing(run));
      return this.say(`Started the demo. /watch follows it.`);
    }
    if (args.length > 0) throw new ApiError(400, "/start starts the run the aide last put up, and /start demo starts the demo. For anything else, ask the aide to put up a run, or use the app's start form.");
    const proposal = this.proposal;
    if (proposal === undefined) throw new ApiError(409, "The aide has not put up a run in this conversation. Tell it what you want built, or /start demo.");
    const run = await this.post<RunSummary>(`/api/chats/${proposal.chat}/proposals/${proposal.id}/start`);
    this.proposal = undefined;
    this.told.set(run.id, standing(run));
    this.say(`Started "${clip(oneLine(run.title), 60)}". It comes back finished, or waits for you with its plan first. /watch follows it.`);
  }

  private async stop(given: string | undefined): Promise<void> {
    const run = await this.pick(given);
    if (!run.live) throw new ApiError(409, `"${clip(oneLine(run.title), 60)}" is not going.`);
    if (!(await this.confirm(`Stop "${clip(oneLine(run.title), 60)}"?`))) return this.note("Left going.");
    await this.post(`/api/runs/${run.id}/stop`);
    this.told.set(run.id, "STOPPED");
    this.say("Stopped. /continue picks it up where it stopped.");
  }

  private async goOn(args: string[]): Promise<void> {
    const named = args[0] !== undefined && (/^\d{1,3}$/.test(args[0]) || /^\d{14}-[0-9a-f]{6}$/.test(args[0]));
    const run = await this.pick(named ? args[0] : undefined);
    const note = args.slice(named ? 1 : 0).join(" ").trim();
    await this.post(`/api/runs/${run.id}/continue`, note === "" ? {} : { note });
    this.say(`Picked up "${clip(oneLine(run.title), 60)}" where it stopped. /watch follows it.`);
  }

  private async again(given: string | undefined): Promise<void> {
    const run = await this.pick(given);
    const next = await this.post<RunSummary>(`/api/runs/${run.id}/again`);
    this.told.set(next.id, standing(next));
    this.say(`Started "${clip(oneLine(next.title), 60)}" over, as a new run. /watch follows it.`);
  }

  /**
   * Put a finished run's work on a new branch in the folder its project was copied from, on the app's machine.
   * That branch is all the app ever writes in a folder of the owner's, so the question says where it starts and
   * what is not on it, and where nobody is there to answer it nothing is done.
   */
  private async branch(given: string | undefined): Promise<void> {
    const run = await this.pick(given);
    const title = clip(oneLine(run.title), 60);
    const { home, patch } = await this.get<Taking>(`/api/runs/${run.id}/home`);
    // The reasons are errors: a script that asked for a branch and got none has to be able to tell.
    if (home === undefined) throw new ApiError(409, `"${title}" did not work on a copy of a folder, so there is no folder to put its work in. /patch saves it as a file.`);
    if (!home.can && !home.there) throw new ApiError(409, `No branch for "${title}": ${oneLine(home.why)}${patch === undefined ? "" : " /patch saves its work as a file."}`);
    const branch = oneLine(home.branch);
    const folder = oneLine(home.folder);
    if (home.can) {
      const question = `Put the ${plural(home.commits, "commit")} of "${title}" on a new branch, ${branch}, in ${folder}? ${oneLine(home.says)} Your files there, and the branch you have checked out, stay as they are.`;
      if (!(await this.confirm(question))) return this.note("No branch was added.");
      await this.post(`/api/runs/${run.id}/home`);
    }
    if (this.options.json === true) return this.say(JSON.stringify({ folder: home.folder, branch: home.branch }, null, 2));
    this.say(wrap(home.can ? `The branch ${branch} is in ${folder}.` : `The branch ${branch} is in ${folder} already.`, this.width));
    this.note("In that folder:");
    this.commands([
      [`git switch ${branch}`, "tries it"],
      [`git merge ${branch}`, "takes it"],
      [`git branch -D ${branch}`, "drops it"],
    ]);
  }

  /** Save a run's work as a patch on this computer, which need not be the app's: here, or where a name was given. */
  private async patch(args: string[]): Promise<void> {
    const named = args[0] !== undefined && (/^\d{1,3}$/.test(args[0]) || /^\d{14}-[0-9a-f]{6}$/.test(args[0]));
    const run = await this.pick(named ? args[0] : undefined);
    const given = args.slice(named ? 1 : 0).join(" ");
    const { patch, home } = await this.get<Taking>(`/api/runs/${run.id}/home`);
    if (patch === undefined) throw new ApiError(409, `No patch for "${clip(oneLine(run.title), 60)}": ${home !== undefined && !home.can && !home.there ? oneLine(home.why) : "it recorded no work the app has to give."}`);
    // The name is made here and not taken from the app: nothing the app sends says where a file goes.
    const usual = `ensemble-${run.id.replace(/[^0-9a-f-]/g, "")}.patch`;
    const file = path.resolve(given === "" ? usual : given.startsWith("~/") ? path.join(homedir(), given.slice(2)) : given);
    const bytes = await this.signedIn(() => this.client.file(`/api/runs/${run.id}/patch`));
    try {
      // A file that is there already is somebody's, and is left as it is.
      await writeFile(file, bytes, { flag: "wx" });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      throw new ApiError(409, code === "EEXIST" ? `${plain(file)} is there already. Give another name: /patch ${run.id} <file>` : `It could not be saved as ${plain(file)}: ${plain(error instanceof Error ? error.message : String(error))}`);
    }
    if (this.options.json === true) return this.say(JSON.stringify({ file, bytes: bytes.length }, null, 2));
    this.say(wrap(`Saved as ${plain(file)}`, this.width));
    const told = oneLine(patch.command);
    const how = told.endsWith(patch.name) ? `${told.slice(0, -patch.name.length)}${/^[\w@%+=:,./-]+$/.test(file) ? file : `'${plain(file).replaceAll("'", `'\\''`)}'`}` : told;
    this.note("It makes the run's changes in any copy of the project. In the project's folder:");
    this.commands([[how, ""]]);
  }

  /** Commands to type somewhere else, each on a line of its own that is never folded, so that it can be copied whole. */
  private commands(lines: readonly [string, string][]): void {
    const wide = Math.max(...lines.map(([command]) => command.length));
    for (const [command, does] of lines) this.say(`  ${does === "" ? command : `${command.padEnd(wide)}  ${this.paint.dim(does)}`}`);
  }

  /**
   * Offer a finished run's work back to the repository it worked on: its branch pushed there, and a draft pull
   * request opened. It is the one way its commits leave the machine, so the question says exactly what would happen,
   * and where nobody is there to answer it nothing is done.
   */
  private async pullRequest(given: string | undefined): Promise<void> {
    const run = await this.pick(given);
    const title = clip(oneLine(run.title), 60);
    if (run.pullRequest?.updated === true) return this.note(`The work of "${title}" is on pull request ${run.pullRequest.number} already: ${oneLine(run.pullRequest.url)}`);
    if (run.pullRequest !== undefined) return this.note(`A pull request is open for "${title}" already: ${oneLine(run.pullRequest.url)}`);
    const offer = await this.get<OfferStanding>(`/api/runs/${run.id}/pull-request`);
    // The app's own reason, as an error: a script that asked for a pull request and got none has to be able to tell.
    if (!offer.can) throw new ApiError(409, `No pull request for "${title}": ${oneLine(offer.why)}`);
    const where = `github.com/${oneLine(offer.repo)}`;
    const workflows = offer.says === undefined ? "" : ` ${oneLine(offer.says)}`;
    const question =
      offer.pushTo === undefined
        ? `Push the ${plural(offer.commits, "commit")} of "${title}" to ${where}, as the branch ${oneLine(offer.branch)}, and open a draft pull request there? Everyone who can see that repository can read it.${workflows} Nothing is merged, and it cannot be taken back from here.`
        : `Push the ${plural(offer.commits, "commit")} of "${title}" to pull request ${offer.pushTo.number} on ${where}, on top of the draft's work on the branch ${oneLine(offer.branch)}? Everyone who can see that repository can read ${offer.commits === 1 ? "it" : "them"}.${workflows} Nothing is forced: if the branch moved on GitHub after this run started from it, nothing is pushed. Nothing is merged, and it cannot be taken back from here.`;
    if (!(await this.confirm(question))) return this.note("Nothing was pushed.");
    const after = await this.post<RunSummary>(`/api/runs/${run.id}/pull-request`);
    if (this.options.json === true) return this.say(JSON.stringify(after.pullRequest ?? null, null, 2));
    if (after.pullRequest?.updated === true) return this.say(wrap(`Pushed to pull request ${after.pullRequest.number} on ${where}: ${oneLine(after.pullRequest.url)}`, this.width));
    this.say(wrap(`A ${after.pullRequest?.draft === false ? "" : "draft "}pull request is open on ${where}: ${oneLine(after.pullRequest?.url ?? "")}`, this.width));
  }

  /**
   * Read what came back on a run's draft now, and show it: the checks that did not pass, and what was said, each
   * with who said it and whether they can write to the repository. It is other people's words, printed as text.
   */
  private async draft(given: string | undefined): Promise<void> {
    const run = await this.pick(given);
    const view = await this.post<DraftView>(`/api/runs/${run.id}/pull-request/read`, {});
    if (this.options.json === true) return this.say(JSON.stringify(view, null, 2));
    const came = view.reading;
    if (came === null) return;
    const checks = [
      came.failing.length > 0 ? `${plural(came.failing.length, "check")} did not pass` : "",
      came.pending.length > 0 ? `${plural(came.pending.length, "check")} ${came.pending.length === 1 ? "was" : "were"} still going` : "",
      came.passing > 0 ? `${came.passing.toLocaleString("en-US")} passed` : "",
    ].filter((part) => part !== "");
    const state = came.state === "open" ? (came.draft ? "open, as a draft" : "open") : came.state;
    this.say(
      wrap(
        `Pull request ${came.number} on github.com/${oneLine(came.repo)} is ${state}. ${checks.length === 0 ? "No checks had reported on its latest commit." : `On its latest commit, ${checks.join(", ")}.`}`,
        this.width,
      ),
    );
    for (const line of came.unread) this.note(oneLine(line));
    const mark = (id: string, kind: "said" | "failing"): string =>
      view.picks[kind].includes(id) ? "  [picked]" : view.answered[id] !== undefined ? `  [taken up by run ${view.answered[id].slice(-6)}]` : "";
    let n = 0;
    if (came.failing.length > 0) {
      this.say();
      this.say(this.paint.bold("Checks that did not pass"));
      for (const check of came.failing) {
        n += 1;
        this.say(`${n}. ${oneLine(check.name)}, ${oneLine(check.conclusion).replaceAll("_", " ")}${mark(check.id, "failing")}`);
        if (check.summary !== "") this.say(this.paint.dim(wrap(plain(check.summary), this.width, "   ")));
        for (const note of check.notes) this.say(this.paint.dim(wrap(`${oneLine(note.path)}${note.line > 0 ? `, line ${note.line}` : ""}: ${oneLine(note.message)}`, this.width, "   ")));
      }
    }
    const who = (one: SaidOnDraft): string => {
      const can = one.bot ? "a bot" : one.writes ? "can write to the repository" : "cannot write to the repository";
      if (one.kind === "review") return `review${one.state === "changes_requested" ? " asking for changes" : one.state === "approved" ? " approving" : ""}, ${can}`;
      if (one.kind === "line") return `on ${oneLine(one.path ?? "a file")}${one.line === undefined ? "" : `, line ${one.line}`}, ${can}`;
      return `comment, ${can}`;
    };
    if (came.said.length > 0) {
      this.say();
      this.say(this.paint.bold("What was said"));
      for (const one of came.said) {
        n += 1;
        this.say(`${n}. ${oneLine(one.author)}, ${who(one)}${mark(one.id, "said")}`);
        this.say(wrap(plain(one.body), this.width, "   "));
      }
    }
    if (came.said.length === 0 && came.failing.length === 0) this.note("Nobody had said anything on it, and no check had failed.");
    this.say();
    const picked = view.picks.said.length + view.picks.failing.length;
    if (view.noAnswer !== undefined) this.note(oneLine(view.noAnswer.why));
    else if (came.state === "open" && picked > 0) this.note(`/answer starts a run that answers the ${picked === 1 ? "one" : `${picked}`} marked picked. The run's page in the browser picks others.`);
  }

  /**
   * Start a run that answers what came back on a run's draft, as last read: what is marked picked, and a note in
   * the owner's own words if they give one. It starts a run that spends, so it asks first.
   */
  private async answerDraft(args: string[]): Promise<void> {
    const named = args[0] !== undefined && (/^\d{1,3}$/.test(args[0]) || /^\d{14}-[0-9a-f]{6}$/.test(args[0]));
    const run = await this.pick(named ? args[0] : undefined);
    const note = args.slice(named ? 1 : 0).join(" ").trim();
    const view = await this.get<DraftView>(`/api/runs/${run.id}/pull-request/read`);
    if (view.noAnswer !== undefined) throw new ApiError(409, oneLine(view.noAnswer.why));
    if (view.reading === null) throw new ApiError(409, "Nothing came back on the draft has been read yet. /draft reads it.");
    const picked = view.picks.said.length + view.picks.failing.length;
    if (picked === 0 && note === "") throw new ApiError(400, "Nothing is marked picked. Give a note that says what should change, or pick on the run's page.");
    const what = picked === 0 ? "your note alone" : `the ${plural(picked, "thing")} /draft marks picked${note === "" ? "" : ", with your note"}`;
    const question = `Start a run on github.com/${oneLine(view.reading.repo)} that answers ${what}, from the branch of pull request ${view.reading.number} as it was read? It comes back finished, or waits for you with its plan first, and nothing goes to GitHub until you push its work.`;
    if (!(await this.confirm(question))) return this.note("No run was started.");
    const next = await this.post<RunSummary>(`/api/runs/${run.id}/pull-request/answer`, { ...view.picks, note });
    this.told.set(next.id, standing(next));
    this.say(wrap(`Started "${clip(oneLine(next.title), 60)}". /watch follows it, and /plan reads its plan if one waits for you.`, this.width));
  }

  /**
   * Follow a run as it happens, from now on. It comes back when the run ends, when the run needs the person,
   * or when they press Ctrl+C. Returns how the run stood then.
   */
  async watch(given: string | undefined): Promise<RunSummary> {
    const run = await this.pick(given);
    this.say(this.paint.bold(wrap(oneLine(run.title), this.width)));
    const stop = new AbortController();
    let caughtUp = false;
    let writing = "";
    let wrote = 0;
    let needs = false;
    const past: RunEvent[] = [];
    const status = (text: string): void => {
      // The line that says who is writing is written over itself, on a screen that can do that.
      if (this.io.styled) this.io.write(`\r\u001b[K${this.paint.dim(clip(text, this.width - 1))}`);
    };
    const clear = (): void => {
      if (this.io.styled && writing !== "") this.io.write("\r\u001b[K");
      writing = "";
    };
    const show = (event: RunEvent): void => {
      const line = eventLine(event);
      if (line === undefined) return;
      clear();
      if (line.loud === true && (event.type === "approval.requested" || event.type === "tool.asked")) this.loud(line.text);
      else this.say(line.loud === true ? this.paint.bold(clip(line.text, this.width * 3)) : clip(line.text, this.width * 2));
    };
    this.stopper = () => stop.abort();
    try {
      await this.signedIn(() =>
        this.client.stream(
          `/api/runs/${run.id}/stream`,
          {
            "run-event": (data) => {
              const event = data as RunEvent;
              if (!caughtUp) return void past.push(event);
              show(event);
              wrote = 0;
              if (event.type === "approval.requested" || event.type === "tool.asked") {
                needs = true;
                stop.abort();
              }
            },
            "caught-up": () => {
              caughtUp = true;
              // Where the run is, in its last few lines, and then whatever happens next.
              for (const line of past.flatMap((event) => eventLine(event) ?? []).slice(-5)) this.say(this.paint.dim(clip(line.text, this.width * 2)));
              const read = readRun(past);
              if (run.live && (read.planWaits || read.asks.length > 0)) {
                needs = true;
                stop.abort();
              }
            },
            text: (data) => {
              const piece = data as { agent?: string; chunk?: string; thinking?: number; restart?: boolean };
              if (!caughtUp) return;
              wrote = piece.restart === true ? 0 : wrote + (piece.chunk?.length ?? 0) + (piece.thinking ?? 0);
              writing = `  ${oneLine(piece.agent ?? "an agent")} is writing, ${wrote.toLocaleString("en-US")} characters so far`;
              status(writing);
            },
            end: () => stop.abort(),
          },
          stop.signal,
        ),
      );
    } finally {
      clear();
      this.stopper = undefined;
    }
    const after = await this.get<RunSummary>(`/api/runs/${run.id}`);
    this.told.set(after.id, standing(after));
    if (needs && after.live) this.note(after.status === "awaiting_approval" ? "It waits for you: /plan, then /approve or /sendback <why>." : "It waits for you: /asks, then /allow or /deny.");
    else if (after.live) this.note("Still going. /watch follows it again.");
    else await this.takeable(after);
    return after;
  }

  // ------------------------------------------------------------------ standing orders

  private async listOrders(): Promise<void> {
    const view = await this.get<OrdersView>("/api/orders");
    this.orders = view.orders;
    if (this.options.json === true) return this.say(JSON.stringify(view.orders, null, 2));
    if (view.orders.length === 0) return this.note("No standing orders. They are added in the app, under Standing orders.");
    for (const [index, order] of view.orders.entries()) {
      this.say(`${String(index + 1).padStart(2)}  ${order.on ? this.paint.bold("ON ") : this.paint.dim("OFF")}  ${this.paint.bold(oneLine(order.name))}`);
      this.say(this.paint.dim(wrap(`${oneLine(order.when)}. ${oneLine(order.project)}.`, this.width, "         ")));
      const next = order.on && order.dueAt !== undefined ? `Next start: ${new Date(order.dueAt).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}, your time here.` : "";
      const held = order.on ? (order.waiting ?? order.trouble ?? "") : "";
      const last = order.notes[0];
      const did = last === undefined ? "" : `Last: ${last.what === "started" ? "started a run" : last.what === "skipped" ? "skipped" : "could not start"}, ${ago(last.at, (this.options.now ?? (() => new Date()))())}.`;
      for (const line of [next, oneLine(held), did]) if (line !== "") this.say(this.paint.dim(wrap(line, this.width, "         ")));
    }
  }

  private async order(args: string[]): Promise<void> {
    const [what = "", which = ""] = args;
    if (!["now", "on", "off"].includes(what) || !/^\d{1,2}$/.test(which)) throw new ApiError(400, "Say what to do and to which: /order now 1, /order on 1 or /order off 1. /orders lists them.");
    if (this.orders.length === 0) this.orders = (await this.get<OrdersView>("/api/orders")).orders;
    const order = this.orders[Number(which) - 1];
    if (order === undefined) throw new ApiError(404, `There is no order ${which} in the list. /orders shows it.`);
    if (what === "now") {
      if (order.trigger.kind === "times" && !(await this.confirm(`Start "${oneLine(order.name)}" now?`))) return this.note("Left as it is.");
      const went = (await this.post<{ went: Went }>(`/api/orders/${encodeURIComponent(order.id)}/now`)).went;
      if (went.run !== undefined) this.told.set(went.run.id, standing(went.run));
      return this.say(`${oneLine(went.said)}${went.run === undefined ? "" : " /watch follows it."}`);
    }
    await this.post(`/api/orders/${encodeURIComponent(order.id)}/turn`, { on: what === "on" });
    this.say(what === "on" ? `"${oneLine(order.name)}" is on, and counts from now.` : `"${oneLine(order.name)}" is off. It starts nothing until it is turned on.`);
  }

  // ------------------------------------------------------------------ the wiki and the server

  private async wiki(question: string): Promise<void> {
    if (question.trim() === "") throw new ApiError(400, "Say what to look for: /wiki <question>");
    const found = await this.post<{ hits: { title: string; summary: string; text: string; by?: string }[] }>("/api/wiki/search", { question });
    if (this.options.json === true) return this.say(JSON.stringify(found.hits, null, 2));
    if (found.hits.length === 0) return this.note("Nothing in the wiki answers that.");
    for (const hit of found.hits) {
      this.say(`${this.paint.bold(oneLine(hit.title))}${hit.by === undefined ? "" : this.paint.dim(`  found by ${hit.by === "both" ? "words and meaning" : hit.by}`)}`);
      this.say(wrap(clip(oneLine(hit.text), 320), this.width, "  "));
    }
  }

  private async status(): Promise<void> {
    const state = await this.get<ServerState>("/api/state");
    if (this.options.json === true) return this.say(JSON.stringify(state, null, 2));
    const chosen = state.models.chosen;
    this.say(`${this.paint.bold("Models")}   ${state.canRunModels ? oneLine(chosen.strong ?? chosen.fast ?? state.defaultModel) || "the app's own" : "none: no key is saved, so only the demo runs"}`);
    this.say(`${this.paint.bold("Today")}    ${state.usage.tokens.toLocaleString("en-US")} tokens${state.usage.limit > 0 ? ` of ${state.usage.limit.toLocaleString("en-US")}` : ", no token limit"}${state.spend?.todayUsd === undefined ? "" : `, $${state.spend.todayUsd.toFixed(2)}${state.spend.limitUsd > 0 ? ` of $${state.spend.limitUsd.toFixed(2)}` : ""}`}`);
    this.say(`${this.paint.bold("Sandbox")}  ${wrap(oneLine(state.sandbox.detail), this.width - 9).replaceAll("\n", `\n${" ".repeat(9)}`)}`);
    this.say(`${this.paint.bold("Phone")}    ${state.notify === null ? "this server sends no messages" : state.notify.on ? `messages are on${state.notify.to === "discord" ? ", to a Discord channel" : state.notify.to === "ntfy" ? ", to the ntfy app" : ""}` : "messages are off; turn them on in the app's Settings"}`);
    const bot = state.discord;
    if (bot !== undefined && bot !== null && bot.on) {
      this.say(`${this.paint.bold("Discord")}  the bot is on, ${bot.line === "connected" ? "its line is up" : bot.line === "stopped" ? "its line is down" : "its line is being opened"}, and it answers ${bot.owner === null ? "nobody yet" : oneLine(bot.owner)}`);
    }
    this.say(`${this.paint.bold("Version")}  ${state.version.commit ?? "unknown"}, running since ${ago(state.version.since, (this.options.now ?? (() => new Date()))())}`);
  }

  // ------------------------------------------------------------------ the aide

  private async listChats(): Promise<void> {
    this.chats = (await this.get<{ chats: ChatSummary[] }>("/api/chats")).chats;
    if (this.options.json === true) return this.say(JSON.stringify(this.chats, null, 2));
    if (this.chats.length === 0) return this.note("No conversations yet. Type something to begin one.");
    const now = (this.options.now ?? (() => new Date()))();
    for (const [index, chat] of this.chats.slice(0, 15).entries()) {
      this.say(`${String(index + 1).padStart(2)}  ${chat.id === this.chat ? this.paint.bold("here") : "    "}  ${clip(oneLine(chat.title) || "(nothing said yet)", this.width - 30)}  ${this.paint.dim(ago(chat.updatedAt, now))}`);
    }
  }

  private async goTo(which: string | undefined): Promise<void> {
    if (which === undefined || !/^\d{1,2}$/.test(which)) throw new ApiError(400, "Say which: /chat 1. /chats lists them.");
    if (this.chats.length === 0) this.chats = (await this.get<{ chats: ChatSummary[] }>("/api/chats")).chats;
    const chat = this.chats[Number(which) - 1];
    if (chat === undefined) throw new ApiError(404, `There is no conversation ${which} in the list. /chats shows it.`);
    this.chat = chat.id;
    this.proposal = undefined;
    this.note(`Back in "${clip(oneLine(chat.title), 60)}". What you say next goes on from there.`);
  }

  /** Say something to the aide, and write its answer as it comes. */
  async talk(text: string): Promise<void> {
    if (text.trim() === "") throw new ApiError(400, "Say something for the aide to answer.");
    if (this.chat === undefined) this.chat = (await this.post<ChatSummary>("/api/chats")).id;
    const chat = this.chat;
    const stop = new AbortController();
    const flow = new Flow((piece) => this.io.write(piece), this.width);
    let caughtUp = false;
    let seen = 0;
    let failure: unknown;
    /**
     * A reply that begins like JSON may be the aide asking for a tool, which is not an answer and is not shown.
     * Until its first characters say otherwise a reply is held, and written whole when it turns out to be one.
     */
    let held = "";
    let holding = true;
    const mayAskForTools = (soFar: string): boolean => {
      const start = soFar.trimStart();
      return start === "" || start.startsWith("{") || start.startsWith("```") || "```".startsWith(start);
    };
    let waiting = false;
    const quiet = (): void => {
      if (waiting && this.io.styled) this.io.write("\r\u001b[K");
      waiting = false;
    };
    const working = (): void => {
      if (waiting || !this.io.styled) return;
      waiting = true;
      this.io.write(`\r\u001b[K${this.paint.dim("  working")}`);
    };
    // An answer the person gives, such as a yes to a tool, is asked for one at a time and in the order asked.
    let asking: Promise<void> = Promise.resolve();
    const on = (event: ChatEvent): void => {
      switch (event.type) {
        case "chat.tool":
          quiet();
          flow.end();
          // A run that was put up has just been shown whole. Saying it again as a tool would be noise.
          if (event.tool === "run_propose" && event.ok) break;
          this.say(this.paint.dim(`  ${VERBS[event.tool] ?? oneLine(event.tool)} ${clip(oneLine(event.target), this.width - 24)}${event.ok ? "" : " (that did not work)"}`));
          break;
        case "tool.asked":
          quiet();
          flow.end();
          asking = asking.then(async () => {
            this.say(`The aide asks to use ${this.paint.bold(oneLine(event.tool))} on ${oneLine(event.server)}. It would be sent:`);
            this.say(wrap(clip(shown(event.arguments), 3000), this.width, "    "));
            // The aide waits for this answer and nothing else moves until it has one. With nobody here to give
            // it, the answer is no.
            const someone = this.io.interactive || this.options.yes === true;
            const allowed = someone ? await this.confirm("Allow this once?") : false;
            if (!someone) this.note("Nobody is here to say yes, so it was not allowed.");
            await this.post(`/api/chats/${chat}/asks/${encodeURIComponent(event.ask)}`, { allowed }).catch((error: unknown) => void (failure = error));
          });
          break;
        case "proposal.made":
          quiet();
          flow.end();
          this.proposal = { chat, id: event.id, title: event.title };
          this.say();
          this.say(`${this.paint.invert(" RUN ")} ${this.paint.bold(wrap(oneLine(event.title), this.width - 6).replaceAll("\n", "\n      "))}`);
          this.say(this.paint.dim(`      ${event.source === "sample" ? "On the sample project." : event.source === "github" ? `On a copy of github.com/${oneLine(event.repo)}.` : `On a copy of ${oneLine(event.folder)}.`}`));
          this.say(wrap(clip(plain(event.request).trim(), 900), this.width, "      "));
          this.say(this.paint.dim("      /start starts it. Nothing starts until you do."));
          break;
        case "skill.written":
          quiet();
          flow.end();
          this.say(this.paint.dim(`  wrote down a skill: ${oneLine(event.name)}`));
          break;
        case "chat.summed":
          quiet();
          flow.end();
          this.say(this.paint.dim("  (the start of this conversation was summed up for the aide, so it keeps the thread)"));
          break;
        case "tidy.proposed":
          quiet();
          flow.end();
          this.say();
          this.say(`${this.paint.invert(" SKILLS ")} ${this.paint.bold(`The aide thinks ${event.remove.length === 1 ? "a skill" : `${event.remove.length} skills`} could come off its shelf`)}`);
          for (const one of event.remove) this.say(wrap(`${oneLine(one.name)} (${one.opened === 0 ? "never opened" : `opened ${one.opened === 1 ? "once" : `${one.opened} times`}`}): ${oneLine(one.why)}`, this.width, "         "));
          this.say(this.paint.dim("         The aide cannot remove a skill. You decide, in the app."));
          break;
        case "chat.failed":
          quiet();
          flow.end();
          // An answer the person stopped did not fail. It was stopped.
          this.say(event.reason === "stopped by you" ? this.paint.dim("  Stopped.") : wrap(`The aide could not answer: ${oneLine(event.reason)}`, this.width));
          break;
        case "chat.answered":
          quiet();
          // Nothing of it was shown as it came, so the whole answer is written now.
          if (holding) flow.write(event.text);
          flow.end();
          holding = true;
          held = "";
          break;
        default:
          break;
      }
    };
    this.stopper = () => {
      void this.client.post(`/api/chats/${chat}/stop`).catch(() => undefined);
    };
    try {
      await this.signedIn(() =>
        this.client.stream(
          `/api/chats/${chat}/stream`,
          {
            "chat-event": (data) => {
              const event = data as ChatEvent;
              if (!caughtUp) return void (seen = Math.max(seen, event.seq));
              if (event.seq > seen) on(event);
            },
            // The stream is open and has said everything from before. Only now is the message sent, so that not
            // a word of the answer is written before this terminal is listening.
            "caught-up": () => {
              caughtUp = true;
              this.post(`/api/chats/${chat}/messages`, { text }).catch((error: unknown) => {
                failure = error;
                stop.abort();
              });
            },
            text: (data) => {
              const piece = data as { chunk?: string; restart?: boolean; thinking?: number };
              if (!caughtUp) return;
              if (piece.restart === true) {
                // What arrived of this reply is withdrawn. If any of it was shown, say so; if it was held, drop it.
                if (!holding && flow.end()) this.say(this.paint.dim("  (that was withdrawn, and is being written again)"));
                holding = true;
                held = "";
              } else if ((piece.chunk ?? "") !== "") {
                if (!holding) return void flow.write(piece.chunk ?? "");
                held += piece.chunk ?? "";
                if (mayAskForTools(held)) return working();
                quiet();
                holding = false;
                flow.write(held);
                held = "";
              } else if ((piece.thinking ?? 0) > 0 && holding) working();
            },
            idle: () => stop.abort(),
          },
          stop.signal,
        ),
      );
      await asking;
    } finally {
      quiet();
      flow.end();
      this.stopper = undefined;
    }
    if (failure !== undefined) throw failure;
  }
}

// ------------------------------------------------------------------------------------------------ what is kept between uses

interface Kept {
  server?: string;
  /** The session with each server this terminal has signed in to. */
  sessions?: Record<string, string>;
}

export const keptFile = (env: NodeJS.ProcessEnv = process.env): string => path.join(env["XDG_CONFIG_HOME"] || path.join(homedir(), ".config"), "ensemble", "terminal.json");

export async function readKept(file: string): Promise<Kept> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
    return typeof parsed === "object" && parsed !== null ? (parsed as Kept) : {};
  } catch {
    return {};
  }
}

/** Keep the server's address and the session, in a file only this account can read. A session signs someone in. */
export async function writeKept(file: string, kept: Kept): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const draft = `${file}.${process.pid}.tmp`;
  await writeFile(draft, JSON.stringify(kept, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  await chmod(draft, 0o600);
  await rename(draft, file);
}

/** An address as it was typed, made whole: http is assumed, and nothing is kept after the host and port. */
export function serverAddress(typed: string): string | undefined {
  const given = typed.trim();
  // Another kind of address altogether, such as ftp://, is not one the app answers at.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(given) && !/^https?:\/\//i.test(given)) return undefined;
  try {
    const url = new URL(/^https?:\/\//i.test(given) ? given : `http://${given}`);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

const USAGE = `Ensemble in a terminal. It talks to the app that is already running.

  ensemble.mjs [--server <address>]             Open it: talk to the aide, and type /help for the rest.
  ensemble.mjs [--server <address>] <command>   Do one thing and leave. The commands are the ones /help lists,
                                                without the slash: runs, run, watch, plan, approve, sendback,
                                                asks, allow, deny, start, stop, continue, again, branch, patch,
                                                pr, draft, answer, orders, order, wiki, status, and
                                                ask "<something for the aide>".

  --server <address>   Where the app is, such as http://ensemble:4317. Remembered once it has answered.
                       ENSEMBLE_SERVER says the same. Without either: the last one used, or http://localhost:4317.
  --yes                Answer yes where a command only asks to be sure. For scripts.
  --json               Print what a listing command found as JSON.
  --help               This.

It signs in with the owner's password where the app asks for one, and keeps the session, never the password,
in ${"~/.config/ensemble/terminal.json"}. ENSEMBLE_PASSWORD gives the password to a script.
`;

/**
 * The screen as the line editor writes to it. While a password is typed it is muted: the line editor goes on
 * working, and nothing it would echo reaches the screen.
 */
class Screen extends Writable {
  muted = false;
  constructor(private readonly to: NodeJS.WriteStream) {
    super();
    to.on("resize", () => this.emit("resize"));
  }
  get columns(): number {
    return this.to.columns ?? 80;
  }
  get rows(): number {
    return this.to.rows ?? 24;
  }
  get isTTY(): boolean {
    return this.to.isTTY === true;
  }
  override _write(chunk: Buffer | string, _encoding: BufferEncoding, done: (error?: Error | null) => void): void {
    if (this.muted) done();
    else this.to.write(chunk, () => done());
  }
}

/** The terminal app, from its arguments to its last line. Returns the code to leave with. */
export async function runTerminal(argv: string[], env: NodeJS.ProcessEnv = process.env, input: NodeJS.ReadStream = process.stdin, output: NodeJS.WriteStream = process.stdout): Promise<number> {
  const flags = { yes: false, json: false, server: "" };
  const words: string[] = [];
  for (let at = 0; at < argv.length; at++) {
    const arg = argv[at] ?? "";
    if (arg === "--help" || arg === "-h") {
      output.write(USAGE);
      return 0;
    }
    if (arg === "--yes" || arg === "-y") flags.yes = true;
    else if (arg === "--json") flags.json = true;
    else if (arg === "--server") flags.server = argv[++at] ?? "";
    else if (arg.startsWith("--server=")) flags.server = arg.slice(9);
    else if (arg.startsWith("--") && words.length === 0) {
      output.write(`There is no option ${plain(arg)}.\n\n${USAGE}`);
      return 2;
    } else words.push(arg);
  }
  const file = keptFile(env);
  const kept = await readKept(file);
  const base = serverAddress(flags.server || env["ENSEMBLE_SERVER"] || kept.server || "http://localhost:4317");
  if (base === undefined) {
    output.write("Give the app's address in full, such as http://ensemble:4317.\n");
    return 2;
  }
  const person = input.isTTY === true && output.isTTY === true;
  const styled = output.isTTY === true && env["NO_COLOR"] === undefined && env["TERM"] !== "dumb";
  const screen = new Screen(output);
  const lines = person ? createInterface({ input, output: screen, terminal: true, prompt: "> " }) : createInterface({ input, terminal: false });
  // Listening starts now. Lines that come down a pipe arrive at once, before the app has been asked who is there,
  // and a line nobody was listening for is lost.
  const typed = lines[Symbol.asyncIterator]();
  const io: Io = {
    write: (text) => void output.write(text),
    ask: (question) => new Promise((resolve) => lines.question(question, resolve)),
    secret: (question) =>
      new Promise((resolve) => {
        // The question is written by hand, and then the screen says nothing until the line is in.
        output.write(question);
        screen.muted = person;
        lines.question("", (answer) => {
          screen.muted = false;
          if (person) output.write("\n");
          resolve(answer);
        });
      }),
    columns: () => output.columns ?? 80,
    styled,
    interactive: person,
  };
  const client = new Client(base, { cookie: kept.sessions?.[base] ?? "" });
  const remember = async (cookie: string): Promise<void> => {
    const now = await readKept(file);
    const sessions = { ...now.sessions };
    if (cookie === "") delete sessions[base];
    else sessions[base] = cookie;
    await writeKept(file, { ...now, server: base, sessions }).catch(() => undefined);
  };
  const password = env["ENSEMBLE_PASSWORD"];
  const terminal = new Terminal(client, io, { yes: flags.yes, json: flags.json, onSession: remember, ...(password === undefined || password === "" ? {} : { password }) });
  const fail = (error: unknown): void => {
    if (error instanceof Error && error.name === "AbortError") return;
    output.write(`${wrap(error instanceof ApiError ? error.message : `Something went wrong here: ${plain(error instanceof Error ? error.message : String(error))}`, Math.min(100, output.columns ?? 80))}\n`);
  };

  try {
    await terminal.enter();
    // The address has answered, so it is the one to come back to.
    if (kept.server !== base) await writeKept(file, { ...(await readKept(file)), server: base }).catch(() => undefined);
    if (words.length > 0) {
      const [name = "", ...rest] = words;
      if (name === "watch") {
        const after = await terminal.watch(rest[0]);
        lines.close();
        return after.status === "succeeded" || after.live ? 0 : 1;
      }
      await terminal.command(name.replace(/^\//, "").toLowerCase(), rest);
      lines.close();
      return 0;
    }
    if (!person) {
      // Lines from a pipe are done one after another, and then it leaves.
      let failed = false;
      for (let next = await typed.next(); next.done !== true; next = await typed.next()) {
        await terminal.line(next.value).catch((error: unknown) => {
          failed = true;
          fail(error);
        });
      }
      return failed ? 1 : 0;
    }
    await terminal.welcome();
  } catch (error) {
    fail(error);
    lines.close();
    return 1;
  }

  // The person is here. One line at a time, with a look now and then at whether a run needs them.
  let busy = false;
  const look = setInterval(() => {
    if (busy) return;
    busy = true;
    void terminal
      .news()
      .then((news) => {
        if (news.length === 0) return;
        // Written above the line being typed, which is then drawn again as it was.
        output.write(`\r\u001b[K${news.join("\n")}\n`);
        lines.prompt(true);
      })
      .catch(() => undefined)
      .finally(() => (busy = false));
  }, 6000);
  look.unref();
  lines.on("SIGINT", () => {
    // Ctrl+C stops what is in hand. With nothing in hand it clears the line, and on an empty line it leaves.
    if (terminal.interrupt()) return;
    if (lines.line.length > 0) {
      lines.write(null, { ctrl: true, name: "u" });
      return;
    }
    output.write("\n");
    lines.close();
  });
  lines.prompt();
  for (let next = await typed.next(); next.done !== true; next = await typed.next()) {
    const line = next.value.trim();
    if (line === "/quit" || line === "/exit") break;
    busy = true;
    await terminal.line(line).catch(fail);
    busy = false;
    lines.prompt();
  }
  clearInterval(look);
  lines.close();
  return 0;
}

// Run when this file is what was started, under whatever name it was saved. Not when the app's own command line loads it.
const started = process.argv[1] === undefined ? "" : (() => { try { return realpathSync(process.argv[1] as string); } catch { return ""; } })();
if (started !== "" && started === fileURLToPath(import.meta.url)) {
  void runTerminal(process.argv.slice(2)).then((code) => process.exit(code));
}
