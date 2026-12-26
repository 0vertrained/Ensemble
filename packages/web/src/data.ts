/**
 * Where runs come from. With a server behind the page, that is its API. In
 * the static build there is no server: the runs are recorded ones that were
 * written into the page, and nothing can be started.
 */
import type { EndCause, RunEvent, TeamChoice } from "@ensemble/core";

export type { EndCause };

export interface RunSummary {
  id: string;
  title: string;
  source: string;
  startedAt: string;
  status: "running" | "awaiting_approval" | "succeeded" | "failed" | "escalated" | "rejected" | "interrupted";
  reason?: string;
  modelCalls: number;
  tokens: number;
  live: boolean;
  /** The run stopped short and can be picked up where it stopped. */
  canContinue: boolean;
  /** The run can be started over, as a new run with the same request. */
  canRestart: boolean;
  /** Why a run that stopped short cannot be picked up where it stopped, in the server's words. Absent when it can be. */
  whyNotContinue?: string;
  /** Why a run that stopped short cannot be started over as it was. Absent when it can be. */
  whyNotRestart?: string;
  /** Why a run that stopped short ended. Absent when it was cut off without an ending. */
  cause?: EndCause;
  /** How many tools the run's agents are waiting to use until you say they may. Absent from runs recorded before there were any. */
  asks?: number;
  /** The standing order that started the run. Absent when a person did. */
  by?: string;
  /** How many things the request asks for that the team said it has no way to do. Absent from an app older than this page. */
  cannotDo?: number;
  /** The repository on GitHub the run's project was fetched from. Absent when it came from anywhere else. */
  repo?: string;
  /** The folder on the app's machine the run's project was copied from. Absent when it came from anywhere else. */
  folder?: string;
  /** How many commits the harness recorded for the run, and the branch they are on. */
  commits?: number;
  branch?: string;
  /** The branch you had the run's work put on in that folder, and the commit it starts at. */
  home?: { branch: string; base: string; commits: number };
  /** The pull request the run's work is on: one you had opened from its branch, or, with `updated`, one its work was pushed to. */
  pullRequest?: { repo: string; number: number; url: string; draft: boolean; updated?: true };
  /** The draft pull request the run answers, and the run whose draft it is. */
  followUp?: { of: string; number: number; url: string };
}

/** One thing said on a draft, by a person or a bot, as GitHub gave it. Someone else's words, shown as text. */
export interface SaidOnDraft {
  id: string;
  kind: "review" | "line" | "comment";
  author: string;
  /** Whether the author can write to the repository. */
  writes: boolean;
  bot: boolean;
  at: string;
  body: string;
  state?: "changes_requested" | "commented" | "approved";
  path?: string;
  line?: number;
  hunk?: string;
  outdated?: boolean;
}

/** A check that did not pass on the draft's latest commit. */
export interface FailedCheck {
  id: string;
  name: string;
  conclusion: string;
  summary: string;
  notes: { path: string; line: number; message: string }[];
  log?: string;
  url?: string;
}

/** What came back on a draft when it was read. */
export interface DraftReading {
  repo: string;
  number: number;
  url: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  head: string;
  at: string;
  said: SaidOnDraft[];
  failing: FailedCheck[];
  pending: string[];
  passing: number;
  /** What could not be read, and the permission the token would need for it. */
  unread: string[];
}

/** What came back on a run's draft as it was last read, and what can be done about it from this run. */
export interface DraftView {
  reading: DraftReading | null;
  /** Why it cannot be read now. Absent when a press would read it. */
  noRead?: string;
  /** Why it cannot be answered from this run, and the run it is answered from instead. Absent when it can be. */
  noAnswer?: { why: string; run?: string };
  /** The runs that took up what was said, by the id of each thing. */
  answered: Record<string, string>;
  /** What is picked to begin with: failing checks, and what those who can write to the repository said, unless a run took it up already. */
  picks: { said: string[]; failing: string[] };
}

export interface ServerState {
  samples: string[];
  canRunModels: boolean;
  defaultModel: string;
  /** Who works on a job of a run that does not say. Absent from a server older than the choice. */
  team?: TeamChoice;
  /** Where the model key comes from. The key itself never reaches a page, only its last characters. */
  key: { source: "environment" | "saved" | "none"; hint: string; canChange: boolean };
  /** How the commands of a run are kept apart from the machine. */
  sandbox: { isolated: boolean; refuses: boolean; detail: string };
  /** Tokens real runs have used today, and the most they may. A limit of 0 is no limit. */
  usage: { tokens: number; limit: number; resetsAt: string };
  /** What the model account itself reports, in dollars. Null where there is no account to ask. */
  spend: Spend | null;
  /** The commit the app was built from, where that is known, and when this server started. */
  version: { commit: string | null; since: string };
  /** The model an agent is moved to when it is boosted from the phone monitor. Null until one is chosen. */
  boostModel: string | null;
  /** Every model service, which model does what where the owner has chosen, and how many backups may be named. */
  models: { services: ServiceView[]; chosen: ModelChoices; mostBackups: number };
  /**
   * How the wiki's pages are found. `chosen` is the embedding model search by meaning is set to, empty when it
   * was switched off, and `standard` is the one the app starts with. `elsewhere` says embeddings come from a
   * server of their own, which the model account is not billed for. Null where there is no wiki.
   */
  search: (SearchStatus & { chosen: string; standard: string; elsewhere: boolean }) | null;
  /** What is let in from outside a project: the web, and tool servers. Null where the app has neither. */
  outside: OutsideView | null;
  /** Whether you are sent a message when something needs you, and where it goes. Null where the app sends none. */
  notify: NotifyView | null;
  /** Whether a finished run can be opened as a draft pull request on GitHub, and where. Null where the app opens none. */
  github?: GithubView | null;
  /** The bot on Discord you talk to. Null where the app has none. */
  discord?: DiscordView | null;
  /** Each role of the team, with what the harness tells it and what you add, and the folder the files are in. Null where the app keeps none. */
  roles?: { list: RoleView[]; folder: string } | null;
}

/** One role as Settings shows it. */
export interface RoleView {
  id: string;
  title: string;
  /** What the harness itself tells the role. */
  charter: string;
  /** What you tell it for every run. Empty for nothing. */
  text: string;
  /** True when its file holds more than a run is given of it. */
  cut: boolean;
}

/** The bot as a page may know it. Its token never is here: only whether one is saved. */
export interface DiscordView {
  on: boolean;
  token: boolean;
  /** What Discord calls the bot. */
  bot: string | null;
  /** The one account it answers. */
  owner: string | null;
  /** The code to send the bot, while it waits to learn whom it answers. */
  code: { text: string; until: string } | null;
  line: "off" | "connecting" | "connected" | "stopped";
  /** Why the line is down, when it is down for good. */
  why?: string;
  /** How the last message to you fared, since the app started. */
  last: { at: string; ok: boolean; error?: string } | null;
}

/**
 * Pull requests as a page may know them: whether they are on, and which repositories they may be opened on.
 * The token never is here: only whether one is saved.
 */
export interface GithubView {
  on: boolean;
  token: boolean;
  repos: string[];
}

/** What GitHub said about one repository when the settings were saved. */
export interface RepoCheck {
  repo: string;
  ok: boolean;
  said: string;
}

/**
 * Whether a run's work can be offered as things stand, and why not when it cannot: as a new draft, or, with
 * `pushTo`, as commits on the draft the run answers.
 */
export type OfferStanding =
  | {
      can: true;
      repo: string;
      branch: string;
      commits: number;
      pushTo?: { number: number; url: string };
      /** What GitHub may do with the work the moment it arrives, in the app's words, where the project has workflows. Absent when it has none. */
      says?: string;
    }
  | { can: false; why: string };

/** How a finished run's work can be taken out of the app, as things stand. */
export interface Taking {
  /** The folder the run's project was copied from, and whether the work can go on a branch in it. Absent when the project came from anywhere else. */
  home?: { folder: string } & (
    | { can: true; branch: string; commits: number; /** Where the branch starts and what the team had that is not on it, in the app's words. */ says: string }
    | { can: false; there: true; branch: string }
    | { can: false; there: false; why: string }
  );
  /** The work as a patch: what the file is called, and what git is told to make its changes. Absent when there is none. */
  patch?: { name: string; command: string };
}

/** What you can be sent a message about. */
export type NotifyKind = "plan" | "tool" | "ended" | "orders";

/**
 * The messages as a page may know them. The ntfy topic is here because you enter it on your phone. An access
 * token never is, and neither is the address of a Discord webhook: only whether one is saved.
 */
export interface NotifyView {
  on: boolean;
  /** Which of the two the messages go to. */
  to: "ntfy" | "discord";
  /** Whether the address of a Discord webhook is saved. */
  discord: boolean;
  ntfy: { server: string; topic: string; hasToken: boolean } | null;
  /** Only the host of the second address. The rest of it can be a secret. */
  webhook: string | null;
  about: Record<NotifyKind, boolean>;
  /** Whether a message names the run it is about. */
  names: boolean;
  /** The address a message links back to. */
  link: string;
  /** How the last message fared, since the app started. */
  last: { at: string; ok: boolean; error?: string } | null;
  /** The public ntfy server, used unless you run one of your own. */
  standard: string;
}

export type OrderTrigger =
  | { kind: "times"; days: number[]; at: string; zone: string }
  | { kind: "issues"; repo: string; label: string; authors: string[]; mostPerDay: number };

/** One thing a standing order did, or did not do. */
export interface OrderNote {
  at: string;
  what: "started" | "skipped" | "failed";
  run?: string;
  issue?: number;
  why?: string;
  /** Set when you pressed the order's key, rather than the order acting by itself. */
  by?: "you";
  /** How many times in a row the same thing happened, when more than once. */
  times?: number;
}

/** A request that starts by itself: at set times, or when an issue is labelled. */
export interface OrderView {
  id: string;
  name: string;
  on: boolean;
  trigger: OrderTrigger;
  /** When it starts, in words. */
  when: string;
  /** What it works on, in words. */
  project: string;
  request: StartRequest;
  dueAt?: string;
  lookedAt?: string;
  trouble?: string;
  /** Why nothing more starts for now, when something holds it back. */
  waiting?: string;
  lastRun?: { id: string; title: string; status: RunSummary["status"]; live: boolean; asks: number; startedAt: string };
  notes: OrderNote[];
  taken: number;
}

export interface OrdersView {
  orders: OrderView[];
  most: number;
  mostWatching: number;
  /** How often a repository's issues are looked at, in minutes. */
  looksEvery: number;
}

/** What became of a press on an order's key: the run it started, or the words for why there is none. */
export interface Went {
  run?: RunSummary;
  said: string;
}

/** Who can be given something from outside: the aide, and the roles that plan and build. */
export type OutsideUser = "aide" | "product_owner" | "architect" | "tech_lead" | "developer" | "qa";

/** What a tool of a connected server may do: nothing, run after you say yes each time, or run without asking. */
export type ToolPermission = "off" | "ask" | "free";

export interface ToolView {
  name: string;
  /** What its server says it does, and its arguments. The server's own words. */
  description: string;
  args: string;
  /** What its server says about its effect, where it says anything. */
  readOnly?: boolean;
  permission: ToolPermission;
  /** What the last look found: a tool that was not there before, or one its server now describes differently. */
  note?: "new" | "changed";
  /** A call found its server describing it differently than you saw. It is not used until you look again. */
  stale?: true;
}

/** A tool server, as a page may know it. Never its key, and of what its program is given only the names. */
export interface ToolServerView {
  id: string;
  name: string;
  kind: "command" | "address";
  /** The command that starts it, or its address. */
  where: string;
  hasKey: boolean;
  env: string[];
  users: OutsideUser[];
  tools: ToolView[];
  lookedAt: string;
  says?: { name: string; version: string };
}

export interface OutsideView {
  web: { on: boolean; ready: boolean; users: OutsideUser[] };
  servers: ToolServerView[];
  users: OutsideUser[];
  isolation: { isolated: boolean; detail: string };
  mostServers: number;
}

/** A model service, as a page may know it. Its key never reaches a page: only where it comes from and how it ends. */
export interface ServiceView {
  /** What it goes by in front of a model's name: anthropic/claude-sonnet-5-5. */
  id: string;
  kind: "ollama" | "openai" | "anthropic" | "switchyard";
  name: string;
  address: string;
  key: "environment" | "saved" | "none";
  hint: string;
  /** Whether a model on it can be asked. */
  ready: boolean;
  removable: boolean;
}

/** Which model does what. Anything left out falls to the model the app was started with. */
export interface ModelChoices {
  strong?: string;
  fast?: string;
  aide?: string;
  roles?: Partial<Record<string, string>>;
  backups?: string[];
}

/** Whether pages are found by meaning as well as by words, and why not when they are not. */
export interface SearchStatus {
  meaning: boolean;
  model?: string;
  reason?: string;
  /** Passages the pages were cut into, and how many of them have been embedded. */
  passages: number;
  embedded: number;
}

export interface Spend {
  /** Dollars the account may use in a day. 0 is no limit. */
  limitUsd: number;
  /** Dollars used today, by the model service's own count. Absent when the figures could never be read. */
  todayUsd?: number;
  included?: { leftUsd: number; ofUsd: number; until: string };
  purchasedUsd?: number;
  /** An older plan, not billed in dollars. */
  legacy?: { sessionLeftPercent: number; weeklyLeftPercent: number };
  /** Why the newest figures could not be read. */
  problem?: string;
}

export interface StartRequest {
  source: "demo" | "sample" | "folder" | "github";
  sample?: string;
  folder?: string;
  repo?: string;
  title?: string;
  body?: string;
  setup?: string;
  testCommand?: string;
  testDir?: string;
  models?: { strong?: string; fast?: string };
  /**
   * Who works on the job: one agent first and the team where that is too much for one, the team with a plan first,
   * the whole team, or the short path. Left out, the server's own setting holds.
   */
  team?: TeamChoice;
}

export interface FileChange {
  path: string;
  change: "added" | "modified" | "removed";
  diff: string;
}

export interface TextChunk {
  agent: string;
  role: string;
  kind: string;
  subject?: string;
  chunk: string;
  /** The reply is being asked for again from the start: what arrived of it so far is to be dropped. */
  restart?: boolean;
  /** Characters of reasoning that arrived. They are counted, as a sign the model is at work, and not shown. */
  thinking?: number;
}

interface Recorded {
  summary: RunSummary;
  events: RunEvent[];
}

function recorded(): Recorded[] | undefined {
  const holder = document.getElementById("ensemble-runs");
  if (holder === null) return undefined;
  try {
    return JSON.parse(holder.textContent ?? "[]") as Recorded[];
  } catch {
    return [];
  }
}

const RECORDED = recorded();
/** True when the page has no server and only replays recorded runs. */
export const isStatic = RECORDED !== undefined;

const token = document.querySelector<HTMLMetaElement>('meta[name="ensemble-token"]')?.content ?? "";

export class ApiError extends Error {}

async function call<T>(route: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(route, {
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
      headers: { "content-type": "application/json", "x-ensemble-token": token },
    });
  } catch {
    throw new ApiError("The app on this computer is not answering. Check that it is still running.");
  }
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  // The server no longer knows this browser: the sign-in screen takes over. A wrong password is also a 401,
  // but it is an answer to the sign-in form and stays there.
  if (response.status === 401 && !route.startsWith("/api/session")) window.dispatchEvent(new Event(SIGNED_OUT));
  if (!response.ok) throw new ApiError(data.error ?? "That did not work. Try again.");
  return data;
}

/** Sent on the window when the server answers that this browser is not signed in. */
export const SIGNED_OUT = "ensemble:signed-out";

export interface Session {
  /** Whether this app asks for the owner's password. It does wherever it listens beyond its own computer. */
  required: boolean;
  /** Whether a password has been chosen. Until then, the first person to open the app chooses it. */
  configured: boolean;
  signedIn: boolean;
}

export function getSession(): Promise<Session> {
  if (RECORDED) return Promise.resolve({ required: false, configured: false, signedIn: true });
  return call<Session>("/api/session");
}

export const signIn = (password: string): Promise<Session> => call<Session>("/api/session", { password });
export const choosePassword = (password: string): Promise<Session> => call<Session>("/api/session/setup", { password });
export const signOut = (): Promise<Session> => call<Session>("/api/session/end", {});
export const changePassword = (current: string, next: string): Promise<Session> => call<Session>("/api/session/password", { current, next });

export async function listRuns(): Promise<RunSummary[]> {
  if (RECORDED) return RECORDED.map((r) => r.summary);
  return (await call<{ runs: RunSummary[] }>("/api/runs")).runs;
}

export function getState(): Promise<ServerState> {
  if (RECORDED) {
    return Promise.resolve({
      samples: [],
      canRunModels: false,
      defaultModel: "",
      key: { source: "none", hint: "", canChange: false },
      sandbox: { isolated: false, refuses: false, detail: "" },
      usage: { tokens: 0, limit: 0, resetsAt: "" },
      spend: null,
      version: { commit: null, since: "" },
      boostModel: null,
      models: { services: [], chosen: {}, mostBackups: 0 },
      search: null,
      outside: null,
      notify: null,
    });
  }
  return call<ServerState>("/api/state");
}

export const saveKey = (key: string): Promise<ServerState> => call<ServerState>("/api/settings/key", { key });
export const removeKey = (): Promise<ServerState> => call<ServerState>("/api/settings/key/remove", {});
export const saveLimits = (limits: { dailyTokens: number; dailyUsd: number }): Promise<ServerState> => call<ServerState>("/api/settings/limit", limits);

export async function getModels(): Promise<string[]> {
  if (RECORDED) return [];
  return (await call<{ models: string[] }>("/api/models")).models;
}

/** `from` names the run the aide put up that this one began as, so that its conversation reads it as started. */
export const startRun = (request: StartRequest & { from?: { chat: string; proposal: string } }): Promise<RunSummary> => call<RunSummary>("/api/runs", request);
export const decide = (id: string, approved: boolean, note?: string): Promise<unknown> =>
  call(`/api/runs/${id}/approval`, { approved, ...(note ? { note } : {}) });
export const stopRun = (id: string): Promise<unknown> => call(`/api/runs/${id}/stop`, {});
/** Pick a run up where it stopped. A note, when there is one, goes to the whole team. */
export const continueRun = (id: string, note?: string): Promise<RunSummary> => call<RunSummary>(`/api/runs/${id}/continue`, note ? { note } : {});
/** Start a run over: a new run with what this one was started with. */
export const startAgain = (id: string): Promise<RunSummary> => call<RunSummary>(`/api/runs/${id}/again`, {});

export type OperatorAction = "pause" | "resume" | "boost" | "unboost" | "nudge" | "message";
/** One thing done to one agent of a run that is going, from the phone monitor. The run writes it to its log. */
export const operate = (id: string, agent: string, action: OperatorAction, text?: string): Promise<{ ok: true; report?: string; note?: string; model?: string }> =>
  call(`/api/runs/${id}/agents/${encodeURIComponent(agent)}/${action}`, text === undefined ? {} : { text });
export const saveBoostModel = (model: string): Promise<ServerState> => call<ServerState>("/api/settings/boost", { model });
/** Add a model service, or change one. It is asked whether it takes the key before anything is kept. */
export const saveService = (service: { kind: "openai" | "anthropic" | "switchyard"; id: string; name: string; address?: string; key?: string }): Promise<ServerState> =>
  call<ServerState>("/api/settings/services", service);
export const removeService = (id: string): Promise<ServerState> => call<ServerState>(`/api/settings/services/${encodeURIComponent(id)}/remove`, {});
/** Choose which model does what. What is sent is the whole choice: a name left out is no choice. */
export const saveModels = (choices: ModelChoices): Promise<ServerState> => call<ServerState>("/api/settings/models", choices);
export const saveEmbedModel = (model: string): Promise<ServerState> => call<ServerState>("/api/settings/embedding", { model });
/** Turn the web on or off, and say who may use it. Turning it on makes the server try one search first. */
export const saveWeb = (web: { on: boolean; users: OutsideUser[] }): Promise<ServerState> => call<ServerState>("/api/settings/web", web);
/** Add a tool server, or change one. The server connects to it and reads what it offers before keeping it. */
export const saveToolServer = (server: { id: string; name: string; kind: "command" | "address"; command?: string; address?: string; key?: string; env?: Record<string, string> }): Promise<ServerState> =>
  call<ServerState>("/api/settings/tools", server);
export const lookAtToolServer = (id: string): Promise<ServerState> => call<ServerState>(`/api/settings/tools/${encodeURIComponent(id)}/look`, {});
export const saveToolAccess = (id: string, access: { users: OutsideUser[]; tools: Record<string, ToolPermission> }): Promise<ServerState> =>
  call<ServerState>(`/api/settings/tools/${encodeURIComponent(id)}/access`, access);
export const removeToolServer = (id: string): Promise<ServerState> => call<ServerState>(`/api/settings/tools/${encodeURIComponent(id)}/remove`, {});
/** Your yes or no to a tool an agent of a run is waiting to use. */
/**
 * Turn the messages on or off, and say where they go and what they are about. Anything left out stays as it was.
 * The answer says whether a message was sent to try the place they go to.
 */
export const saveNotify = (notify: {
  on: boolean;
  to?: "ntfy" | "discord";
  /** The address of a Discord channel's webhook, as Discord copies it. */
  discord?: string;
  removeDiscord?: boolean;
  about?: Partial<Record<NotifyKind, boolean>>;
  names?: boolean;
  server?: string;
  topic?: string;
  token?: string;
  removeToken?: boolean;
  webhook?: string;
  removeWebhook?: boolean;
}): Promise<ServerState & { tried?: boolean }> => call<ServerState & { tried?: boolean }>("/api/settings/notify", notify);
/**
 * Turn pull requests on or off, and say with which token and on which repositories. Anything left out stays as
 * it was. The answer carries what GitHub said about each repository.
 */
export const saveGithub = (github: { on?: boolean; token?: string; removeToken?: boolean; repos?: string[] }): Promise<ServerState & { checked?: RepoCheck[] }> =>
  call<ServerState & { checked?: RepoCheck[] }>("/api/settings/github", github);
/** Set what one role is told on every run from the next one on. Empty text clears it. */
export const saveRole = (role: string, text: string): Promise<ServerState> => call<ServerState>("/api/settings/roles", { role, text });
/** Change the bot on Discord: its token, whether it is on, and whom it answers. Anything left out stays as it was. */
export const saveDiscord = (discord: { on?: boolean; token?: string; removeToken?: boolean; pair?: boolean; unpair?: boolean }): Promise<ServerState> => call<ServerState>("/api/settings/discord", discord);
/** How a finished run's work can be taken out of the app. Asking changes nothing. */
export const getTaking = (id: string): Promise<Taking> => call<Taking>(`/api/runs/${id}/home`);
/** Put a finished run's work on a new branch in the folder its project was copied from. Nothing else there is changed. */
export const takeHome = (id: string): Promise<RunSummary> => call<RunSummary>(`/api/runs/${id}/home`, {});
/** Where a finished run's work is as a patch, for a link that saves it. */
export const patchAddress = (id: string): string => `/api/runs/${id}/patch`;
/** Whether a pull request can be opened for a finished run. Asking changes nothing, here or on GitHub. */
export const getOffer = (id: string): Promise<OfferStanding> => call<OfferStanding>(`/api/runs/${id}/pull-request`);
/** Push a finished run's branch to the repository it worked on and open a draft pull request there, or push a follow-up's work to the draft it answers. */
export const openPullRequest = (id: string): Promise<RunSummary> => call<RunSummary>(`/api/runs/${id}/pull-request`, {});
/** What came back on a run's draft as it was last read. GitHub is asked nothing. */
export const getDraft = (id: string): Promise<DraftView> => call<DraftView>(`/api/runs/${id}/pull-request/read`);
/** Read what came back on a run's draft from GitHub now. Nothing there is written to. */
export const readDraft = (id: string): Promise<DraftView> => call<DraftView>(`/api/runs/${id}/pull-request/read`, {});
/** Start a run that answers what you picked from what came back, with what you add in your own words. */
export const answerDraft = (id: string, picked: { said: string[]; failing: string[]; note: string }): Promise<RunSummary> => call<RunSummary>(`/api/runs/${id}/pull-request/answer`, picked);
export const testNotify = (): Promise<ServerState> => call<ServerState>("/api/settings/notify/test", {});
export const renameNotifyTopic = (): Promise<ServerState> => call<ServerState>("/api/settings/notify/topic", {});

export const getOrders = (): Promise<OrdersView> => call<OrdersView>("/api/orders");
/** Add an order, or change the one whose id is given. */
export const saveOrder = (order: { id?: string; name: string; trigger: Partial<OrderTrigger> & { kind: OrderTrigger["kind"] }; request: Partial<StartRequest> }): Promise<OrdersView> => call<OrdersView>("/api/orders", order);
export const turnOrder = (id: string, on: boolean): Promise<OrdersView> => call<OrdersView>(`/api/orders/${encodeURIComponent(id)}/turn`, { on });
export const removeOrder = (id: string): Promise<OrdersView> => call<OrdersView>(`/api/orders/${encodeURIComponent(id)}/remove`, {});
export const orderNow = (id: string): Promise<OrdersView & { went: Went }> => call<OrdersView & { went: Went }>(`/api/orders/${encodeURIComponent(id)}/now`, {});

export const answerTool = (run: string, ask: string, allowed: boolean): Promise<unknown> => call(`/api/runs/${run}/asks/${encodeURIComponent(ask)}`, { allowed });
export const importLog = (log: string, label: string): Promise<RunSummary> => call<RunSummary>("/api/import", { log, label });

export async function getChanges(id: string): Promise<FileChange[]> {
  if (RECORDED) return [];
  return (await call<{ changes: FileChange[] }>(`/api/runs/${id}/changes`)).changes;
}

export async function getSummary(id: string): Promise<RunSummary | undefined> {
  if (RECORDED) return RECORDED.find((r) => r.summary.id === id)?.summary;
  return call<RunSummary>(`/api/runs/${id}`).catch(() => undefined);
}

export interface StreamHandlers {
  onEvents: (events: RunEvent[]) => void;
  onText: (chunk: TextChunk) => void;
  /** The past has been delivered; anything after this is happening now. */
  onCaughtUp: () => void;
  onEnd: () => void;
  onError: () => void;
}

/** Follow a run. Returns a function that stops following. */
export function openStream(id: string, handlers: StreamHandlers): () => void {
  if (RECORDED) {
    const run = RECORDED.find((r) => r.summary.id === id);
    queueMicrotask(() => {
      if (run === undefined) return handlers.onError();
      handlers.onEvents(run.events);
      handlers.onCaughtUp();
      handlers.onEnd();
    });
    return () => {};
  }
  const source = new EventSource(`/api/runs/${id}/stream`);
  // Events arrive in a burst when a page opens on a long run; hand them over once per frame.
  let pending: RunEvent[] = [];
  let frame = 0;
  const flush = (): void => {
    frame = 0;
    if (pending.length === 0) return;
    const batch = pending;
    pending = [];
    handlers.onEvents(batch);
  };
  source.addEventListener("run-event", (message) => {
    pending.push(JSON.parse((message as MessageEvent<string>).data) as RunEvent);
    if (frame === 0) frame = requestAnimationFrame(flush);
  });
  source.addEventListener("text", (message) => handlers.onText(JSON.parse((message as MessageEvent<string>).data) as TextChunk));
  source.addEventListener("caught-up", () => {
    flush();
    handlers.onCaughtUp();
  });
  source.addEventListener("end", () => {
    flush();
    source.close();
    handlers.onEnd();
  });
  source.onerror = () => {
    if (source.readyState === EventSource.CLOSED) handlers.onError();
  };
  return () => {
    cancelAnimationFrame(frame);
    source.close();
  };
}

// ---- the aide, the wiki and the skills ---------------------------------------------------------------------

export interface ChatSummary {
  id: string;
  title: string;
  startedAt: string;
  updatedAt: string;
  messages: number;
  busy: boolean;
}

/** A run the aide has put up for the person to start: what the team would be asked, and what it would work on a copy of. */
export interface Proposal {
  /** Its name within the conversation. */
  id: string;
  title: string;
  request: string;
  source: "sample" | "github" | "folder";
  sample?: string;
  repo?: string;
  folder?: string;
  setup?: string;
  testCommand?: string;
  testDir?: string;
}

/** A proposal as it stands: open to be started, replaced by a later one, or started. */
export interface ProposalView extends Proposal {
  state: "open" | "replaced" | "started";
  run?: string;
}

export type ChatEvent = { seq: number; at: string } & (
  | { type: "chat.started" }
  /** What you said. `via` is where you said it when that was not the app itself, such as "discord". */
  | { type: "chat.said"; text: string; via?: string }
  | { type: "chat.tool"; tool: string; target: string; ok: boolean; wrote?: { kind: "wiki" | "skill"; name: string } }
  /** The aide wants to use a tool that changes something outside the app, and waits for your yes or no. */
  | { type: "tool.asked"; ask: string; server: string; tool: string; arguments: string }
  | { type: "tool.answered"; ask: string; allowed: boolean; by: "you" | "nobody"; via?: string }
  | { type: "model.responded"; model: string; inputTokens: number; outputTokens: number }
  | { type: "chat.answered"; text: string }
  | { type: "chat.failed"; reason: string }
  | { type: "skill.written"; name: string; description: string }
  | ({ type: "proposal.made" } & Proposal)
  | { type: "proposal.started"; proposal: string; run: string; title: string; changed?: true; via?: string }
  /** The start of the conversation was summed up, so that the aide keeps the thread once it no longer fits. */
  | { type: "chat.summed"; upTo: number; text: string }
  /** Skills the aide thinks could come off its shelf, put up for you to look at. It removes none itself. */
  | { type: "tidy.proposed"; id: string; remove: { name: string; why: string; opened: number }[] }
  /** What you did with them. */
  | { type: "tidy.applied"; tidy: string; removed: string[]; kept: string[] }
);

/** Skills put up for removal in a conversation, as the list stands now. */
export interface TidyView {
  id: string;
  remove: { name: string; why: string; opened: number }[];
  state: "open" | "answered" | "replaced";
  removed?: string[];
}

export const listChats = async (): Promise<ChatSummary[]> => (await call<{ chats: ChatSummary[] }>("/api/chats")).chats;
export const newChat = (): Promise<ChatSummary> => call<ChatSummary>("/api/chats", {});
export const sayToAide = (id: string, text: string): Promise<ChatSummary> => call<ChatSummary>(`/api/chats/${id}/messages`, { text });
export const stopAide = (id: string): Promise<unknown> => call(`/api/chats/${id}/stop`, {});
export const getProposal = (chat: string, id: string): Promise<ProposalView> => call<ProposalView>(`/api/chats/${chat}/proposals/${id}`);
/** Start a run the aide put up, as it stands. */
export const startProposal = (chat: string, id: string): Promise<RunSummary> => call<RunSummary>(`/api/chats/${chat}/proposals/${id}/start`, {});
/** Your yes or no to a tool the aide is waiting to use. */
export const answerAideTool = (chat: string, ask: string, allowed: boolean): Promise<unknown> => call(`/api/chats/${chat}/asks/${encodeURIComponent(ask)}`, { allowed });
/** Answer skills the aide put up for removal: the ones named are taken away, and the rest stay. */
export const answerTidy = (chat: string, tidy: string, remove: string[]): Promise<{ removed: string[]; kept: string[] }> =>
  call<{ removed: string[]; kept: string[] }>(`/api/chats/${chat}/tidy/${encodeURIComponent(tidy)}`, { remove });

export interface ChatStreamHandlers {
  onEvents: (events: ChatEvent[]) => void;
  /** A piece of the answer being written, or word that what arrived of it is withdrawn. */
  onText: (piece: { chunk: string; restart?: boolean; thinking?: number }) => void;
  onCaughtUp: (busy: boolean) => void;
  /** The aide has stopped working. */
  onIdle: () => void;
  onError: () => void;
}

/** Follow a conversation. Returns a function that stops following. */
export function openChatStream(id: string, handlers: ChatStreamHandlers): () => void {
  const source = new EventSource(`/api/chats/${id}/stream`);
  source.addEventListener("chat-event", (message) => handlers.onEvents([JSON.parse((message as MessageEvent<string>).data) as ChatEvent]));
  source.addEventListener("text", (message) => handlers.onText(JSON.parse((message as MessageEvent<string>).data) as { chunk: string; restart?: boolean; thinking?: number }));
  source.addEventListener("caught-up", (message) => handlers.onCaughtUp((JSON.parse((message as MessageEvent<string>).data) as { busy: boolean }).busy));
  source.addEventListener("idle", () => handlers.onIdle());
  source.onerror = () => {
    if (source.readyState === EventSource.CLOSED) handlers.onError();
  };
  return () => source.close();
}

export interface WikiEntry {
  slug: string;
  title: string;
  summary: string;
  updated: string;
  by: "you" | "agent";
  links: string[];
}

export interface WikiPage extends WikiEntry {
  body: string;
  backlinks: string[];
}

export interface WikiGraph {
  nodes: { id: string; title: string; missing: boolean; degree: number }[];
  edges: { from: string; to: string }[];
}

export interface WikiOverview {
  pages: WikiEntry[];
  health: { missing: { from: string; to: string }[]; alone: string[]; unsummarised: string[] };
  log: string[];
  schema: string;
  search: SearchStatus;
}

/** A passage of a page that answers a question, and how it was found. */
export interface WikiHit {
  slug: string;
  title: string;
  summary: string;
  text: string;
  by: "words" | "meaning" | "both";
}

export const getWiki = (): Promise<WikiOverview> => call<WikiOverview>("/api/wiki");
export const searchWiki = (question: string): Promise<{ hits: WikiHit[]; search: SearchStatus }> => call("/api/wiki/search", { question });
export const getWikiGraph = (): Promise<WikiGraph> => call<WikiGraph>("/api/wiki/graph");
export const getWikiPage = (slug: string): Promise<WikiPage> => call<WikiPage>(`/api/wiki/pages/${encodeURIComponent(slug)}`);
export const writeWikiPage = (page: { title: string; summary: string; body: string }): Promise<WikiPage> => call<WikiPage>("/api/wiki/pages", page);
export const removeWikiPage = (slug: string): Promise<unknown> => call(`/api/wiki/pages/${encodeURIComponent(slug)}/remove`, {});

export interface SkillEntry {
  name: string;
  description: string;
  by: "you" | "agent";
  updated: string;
  /** How many times the aide has opened it to follow it, and when it last did. Absent from an app older than this page. */
  opened?: number;
  lastOpened?: string;
}

export const listSkills = async (): Promise<SkillEntry[]> => (await call<{ skills: SkillEntry[] }>("/api/skills")).skills;
export const getSkill = (name: string): Promise<SkillEntry & { body: string }> => call<SkillEntry & { body: string }>(`/api/skills/${encodeURIComponent(name)}`);
export const removeSkill = (name: string): Promise<unknown> => call(`/api/skills/${encodeURIComponent(name)}/remove`, {});
