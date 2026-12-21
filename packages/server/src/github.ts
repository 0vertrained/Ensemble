/**
 * Offering a finished run back to where its project came from: its branch pushed there, and a draft pull request
 * opened. And staying with it: what came back on the draft read on the owner's press, and the work of a run that
 * answered it pushed to the same branch, on the owner's press again.
 *
 * This is the one way a run's commits ever leave the machine, so it is hedged on every side.
 *
 *  - It is off until the owner turns it on, with a token they enter here and a list of the repositories it may
 *    write to. A repository that is not on the list is refused, whatever a run was started on.
 *  - It writes to forks, where a mistake costs nothing, and to repositories the owner's account administers,
 *    which are theirs to risk. Any other is refused, on the list or not. What is risked is said before the press:
 *    a repository's own workflows may run on what the team wrote, with the secrets they are given.
 *  - It happens only on a person's press, for one finished run at a time. No agent can ask for it, no standing
 *    order does it, and nothing does it by itself.
 *  - One new branch is pushed, never forced, and one draft is opened. Nothing is merged, and nothing else on
 *    GitHub is touched: no issue, no comment, no label. The team's words are written so that GitHub reads no
 *    mention of a person and no link to an issue in them (see `inert`), in the commits and in the pull request.
 *  - A run that changed a GitHub workflow is not pushed at all: a workflow runs on the owner's GitHub account
 *    the moment it arrives.
 *  - The token is kept on this server, readable by this account only. It is never sent to a page, never written
 *    to a log, and never put on a command line, where another program could read it.
 */
import { GitLedger, fewNames, inert, isInert, type EventBody } from "@ensemble/core";
import { checksOf, logTail, notesOf, saidOf, type DraftReading } from "./draft.js";
import { RunError, type DraftView, type RunSummary } from "./runs.js";
import type { SettingsStore } from "./settings.js";

/** What is kept. The token is in here, so this is never sent to a page as it is. */
export interface SavedGithub {
  on: boolean;
  token?: string;
  /** The repositories a pull request may be opened on, as owner/name. */
  repos: string[];
}

/** What a page is shown: whether there is a token, never the token. */
export interface GithubView {
  on: boolean;
  token: boolean;
  repos: string[];
}

/** What GitHub said about one repository when the settings were tried. */
export interface RepoCheck {
  repo: string;
  ok: boolean;
  said: string;
}

/** What a finished run brings to be offered. */
export interface Offer {
  id: string;
  /** The repository the run's project was fetched from. */
  repo: string;
  /** The run's ledger and the workspace it records. */
  ledger: string;
  workspace: string;
  branch: string;
  title: string;
  body: string;
  /** For a run that answered a draft: the draft its work goes to, and the commit its branch stood at when the run started from it. */
  followUp?: { number: number; url: string; head: string };
}

/**
 * Whether a run's work can be offered as things stand, said without asking GitHub anything: as a new draft, or,
 * with `pushTo`, as commits on the draft the run answered.
 */
export type OfferStanding =
  | {
      can: true;
      repo: string;
      branch: string;
      commits: number;
      pushTo?: { number: number; url: string };
      /** What GitHub may do with the work the moment it arrives, in words, where the project has workflows. Absent when it has none. */
      says?: string;
    }
  | { can: false; why: string };

/** The runs an offer is made from. */
export interface OfferedRuns {
  offer(id: string): Promise<Offer & { commits: number }>;
  noted(id: string, body: EventBody): Promise<void>;
  summary(id: string): Promise<RunSummary>;
  keepReading(id: string, reading: DraftReading): Promise<void>;
  draftView(id: string): Promise<DraftView>;
}

export interface OfferingOptions {
  store: SettingsStore;
  runs: OfferedRuns;
  /** Asks GitHub. Replaced in tests. */
  fetch?: typeof fetch;
  /** Where a repository is pushed to, in place of GitHub. For tests. */
  pushUrl?: (repo: string) => string;
}

type Opened = Extract<EventBody, { type: "pull_request.opened" }>;
type Updated = Extract<EventBody, { type: "pull_request.updated" }>;
/** What GitHub says of a repository that can be written to: its main branch, and what it is a fork of, if it is one. */
type Looked = { ok: true; base: string; parent?: string } | { ok: false; why: string };
/** What GitHub gave back when asked for something. A status of 0 is GitHub not answering at all. */
type Got = { ok: true; value: unknown; last?: string } | { ok: false; status: number };
type PullFacts = {
  state?: unknown;
  merged?: unknown;
  merged_at?: unknown;
  draft?: unknown;
  html_url?: unknown;
  head?: { sha?: unknown; ref?: unknown; repo?: { full_name?: unknown } | null };
};

/** How many failing checks are looked into for where they pointed and what they printed. */
const DETAILED_CHECKS = 5;
const SHA = /^[0-9a-f]{40}$/;
const API = "https://api.github.com";
const mergedIn = (pull: PullFacts): boolean => pull.merged === true || (typeof pull.merged_at === "string" && pull.merged_at !== "");

/**
 * The job of GitHub Actions a check run is, when it is one: its page says so, and GitHub gives its own checks
 * the number of their job.
 */
function jobOf(run: Record<string, unknown>): string | undefined {
  const page = typeof run["details_url"] === "string" ? /^https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/\d+\/job\/(\d+)/.exec(run["details_url"])?.[1] : undefined;
  if (page !== undefined) return page;
  const app = run["app"] as { slug?: unknown } | null | undefined;
  return app?.slug === "github-actions" && /^\d+$/.test(String(run["id"])) ? String(run["id"]) : undefined;
}

/** The last of what a stream says, read no further than `most` bytes in, with nothing but the end kept on the way. */
async function tailOf(body: ReadableStream<Uint8Array>, keep = 64_000, most = 20_000_000): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let read = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      read += value.byteLength;
      text = (text + decoder.decode(value, { stream: true })).slice(-keep);
      if (read > most) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return text;
}

const REPO = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/;
/** The only kind of branch that is ever pushed: the one the harness made for a run. */
const BRANCH = /^ensemble\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MOST_REPOS = 20;
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const named = (repo: string): boolean => REPO.test(repo) && !/\/\.{1,2}$/.test(repo);
/** Where GitHub keeps its workflows. A file here is run by GitHub as soon as it is pushed. */
const WORKFLOWS = ".github/workflows";
const isWorkflow = (file: string): boolean => file.toLowerCase().startsWith(`${WORKFLOWS}/`);
/** What a project's own workflows mean for work that is about to be pushed, for whoever is asked whether to. */
const workflowsSay = (files: readonly string[]): string =>
  files.length === 1
    ? `The repository has a GitHub workflow, ${fewNames(files)}. Where GitHub Actions is on there, it may run on the team's code as soon as it arrives, with the secrets it is given.`
    : `The repository has ${files.length} GitHub workflows, ${fewNames(files)}. Where GitHub Actions is on there, they may run on the team's code as soon as it arrives, with the secrets they are given.`;

/**
 * Said under every pull request this opens. Whoever reads it on GitHub was not here when it was made, and is
 * owed who wrote it.
 */
const FOOTER = [
  "---",
  "Written by a team of AI agents run by Ensemble, and opened as a draft when the owner of the run pressed for it. No person has reviewed it.",
  "",
  "So that GitHub reads no mention of a person and no link to an issue in the team's words, an invisible character follows each @ and # here and in the commit messages. Copy a command from the files, not from this text.",
].join("\n");

export function savedGithub(value: unknown): SavedGithub {
  const given = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const repos = Array.isArray(given["repos"]) ? given["repos"].filter((repo): repo is string => typeof repo === "string" && named(repo)).slice(0, MOST_REPOS) : [];
  const token = typeof given["token"] === "string" && given["token"] !== "" ? given["token"] : undefined;
  return { on: given["on"] === true && token !== undefined && repos.length > 0, ...(token === undefined ? {} : { token }), repos };
}

export class Offering {
  private readonly ask: typeof fetch;
  /** The runs a pull request is being opened for right now, so that two presses open one. */
  private readonly opening = new Set<string>();
  /** The runs whose drafts are being read right now, so that two presses read once. */
  private readonly reading = new Set<string>();

  constructor(private readonly options: OfferingOptions) {
    this.ask = options.fetch ?? fetch;
  }

  private get saved(): SavedGithub {
    return this.options.store.github;
  }

  view(): GithubView {
    const { on, token, repos } = this.saved;
    return { on, token: token !== undefined, repos };
  }

  /**
   * Change the settings. A token is kept when one is given, and left as it is when the field is empty. Where
   * pull requests are to be on, each repository on the list is put to GitHub with the token there and then, and
   * what it said goes back. That needs a token and a list on which GitHub refused nothing, so a list that is on
   * is a list that worked when it was saved.
   */
  async set(given: unknown): Promise<{ checked: RepoCheck[] }> {
    const want = typeof given === "object" && given !== null ? (given as Record<string, unknown>) : {};
    const now = this.saved;
    const typed = typeof want["token"] === "string" ? want["token"].trim() : "";
    if (typed !== "" && (typed.length < 20 || typed.length > 400 || /[^\x21-\x7e]/.test(typed))) throw new RunError(400, "That does not look like a GitHub token. Paste the token itself, with nothing before or after it.");
    // A classic token can write to every repository its owner can. This is given one that can reach those listed alone.
    if (typed !== "" && !typed.startsWith("github_pat_")) {
      throw new RunError(400, "That is not a fine-grained token: those begin with github_pat_. A classic token can write to every repository of yours, so the app does not take one. Make a fine-grained one, for the repositories you list alone.");
    }
    const token = want["removeToken"] === true ? undefined : typed !== "" ? typed : now.token;
    const listed = Array.isArray(want["repos"]) ? want["repos"] : now.repos;
    const repos: string[] = [];
    for (const one of listed) {
      const repo = typeof one === "string" ? one.trim().replace(/^https?:\/\/(www\.)?github\.com\//i, "").replace(/\.git$/i, "").replace(/\/+$/, "") : "";
      if (repo === "") continue;
      if (!named(repo)) throw new RunError(400, `"${repo.slice(0, 80)}" is not the name of a repository. Give each as owner/name, one to a line.`);
      if (!repos.some((kept) => same(kept, repo))) repos.push(repo);
    }
    if (repos.length > MOST_REPOS) throw new RunError(400, `At most ${MOST_REPOS} repositories can be listed.`);
    const on = want["on"] === undefined ? now.on : want["on"] === true;
    if (on && token === undefined) throw new RunError(400, "Pull requests need a GitHub token. Paste one that can write to the repositories you list, and to nothing else.");
    if (on && repos.length === 0) throw new RunError(400, "Pull requests need at least one repository they may be opened on. List it as owner/name.");

    // GitHub is asked only where pull requests are to be on. Turning them off needs nobody's leave, and has to
    // work when GitHub cannot be reached.
    const checked: RepoCheck[] = [];
    if (on && token !== undefined) {
      for (const repo of repos) {
        const found = await this.ready(repo, token);
        checked.push({
          repo,
          ok: found.ok,
          said: found.ok
            ? `${found.parent === undefined ? "Not a fork: your account administers it" : `A fork of ${found.parent}`}, and this token may push to it. A pull request goes to its branch ${found.base}. Whether the token may open one shows at the first: it needs Pull requests set to Read and write.`
            : found.why,
        });
      }
    }
    const refused = checked.filter((one) => !one.ok);
    if (refused.length > 0) throw new RunError(400, refused.map((one) => `${one.repo}: ${one.said}`).join(" "));
    await this.options.store.update((saved) => {
      saved.github = { on, ...(token === undefined ? {} : { token }), repos };
    });
    return { checked };
  }

  /** Why a pull request cannot be opened on this repository as the settings stand, or undefined when it can be tried. */
  private refuses(repo: string): string | undefined {
    const { on, token, repos } = this.saved;
    if (!on || token === undefined) return "Pull requests are off. Settings turns them on, for the repositories you name.";
    if (!repos.some((kept) => same(kept, repo))) return `${repo} is not on the list of repositories a pull request may be opened on. Settings holds the list.`;
    return undefined;
  }

  /** Whether a pull request can be opened for a run as things stand. Nothing is asked of GitHub to say so. */
  async standing(id: string): Promise<OfferStanding> {
    try {
      const offer = await this.options.runs.offer(id);
      const refusal = this.refuses(offer.repo);
      if (refusal !== undefined) return { can: false, why: refusal };
      const ledger = await GitLedger.existing(offer.ledger, offer.workspace, offer.branch);
      const workflows = ((await ledger?.within(WORKFLOWS).catch(() => [])) ?? []).filter((file) => /\.ya?ml$/i.test(file));
      return {
        can: true,
        repo: offer.repo,
        branch: offer.branch,
        commits: offer.commits,
        ...(offer.followUp === undefined ? {} : { pushTo: { number: offer.followUp.number, url: offer.followUp.url } }),
        ...(workflows.length === 0 ? {} : { says: workflowsSay(workflows) }),
      };
    } catch (error) {
      if (error instanceof RunError && error.status === 409) return { can: false, why: error.message };
      throw error;
    }
  }

  private headers(token: string): Record<string, string> {
    return { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "ensemble", authorization: `Bearer ${token}` };
  }

  /** How the token is shown to GitHub by git: as the password of a request, the way GitHub's own tools send one. */
  private header(token: string): string {
    return `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
  }

  private pushUrl(repo: string): string {
    return (this.options.pushUrl ?? ((name: string) => `https://github.com/${name}.git`))(repo);
  }

  /** What git or GitHub said, with nothing of the token in it. */
  private clean(said: unknown, token: string): string {
    return String(said instanceof Error ? said.message : said)
      .replaceAll(token, "[token]")
      .replaceAll(Buffer.from(`x-access-token:${token}`).toString("base64"), "[token]")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 300);
  }

  /**
   * Whether the token belongs to the very account a repository is under. GitHub says beside a repository what is
   * allowed there, and does not say whether that is the account's part or only the token's, so where it does not
   * call the account an administrator, the account's name settles whose repository it is.
   */
  private async owns(repo: string, token: string): Promise<boolean> {
    const me = await this.got("/user", token);
    const login = me.ok ? (me.value as { login?: unknown } | null)?.login : undefined;
    return typeof login === "string" && same(login, repo.slice(0, repo.indexOf("/")));
  }

  /** Ask GitHub about a repository with the token: whether it is one the team's work may go to, and its main branch. */
  private async look(repo: string, token: string): Promise<Looked> {
    let response: Response;
    try {
      response = await this.ask(`https://api.github.com/repos/${repo}`, { headers: this.headers(token), signal: AbortSignal.timeout(20_000) });
    } catch {
      return { ok: false, why: "GitHub could not be reached." };
    }
    if (response.status === 401) return { ok: false, why: "GitHub does not accept this token." };
    if (response.status === 404 || response.status === 403) return { ok: false, why: "GitHub shows this token no such repository. Check the name, and that the token was made for it." };
    if (!response.ok) return { ok: false, why: `GitHub answered with an error (${response.status}).` };
    const found = (await response.json().catch(() => ({}))) as {
      full_name?: unknown;
      fork?: unknown;
      archived?: unknown;
      default_branch?: unknown;
      permissions?: { admin?: unknown; push?: unknown };
      parent?: { full_name?: unknown };
    };
    // A repository that was renamed still answers to its old name. What is listed is what is written to.
    if (typeof found.full_name !== "string" || !same(found.full_name, repo)) {
      return { ok: false, why: typeof found.full_name === "string" ? `GitHub knows it as ${found.full_name} now. List it by that name.` : "GitHub did not say which repository this is." };
    }
    if (found.archived === true) return { ok: false, why: "It is archived, and takes no changes." };
    if (found.permissions?.push !== true) return { ok: false, why: "Your account cannot write to it." };
    const base = typeof found.default_branch === "string" && found.default_branch !== "" ? found.default_branch : "main";
    if (found.fork === true) return { ok: true, base, parent: typeof found.parent?.full_name === "string" ? found.parent.full_name : "another repository" };
    // Not a fork, so it is the real thing, and being let write to it is not enough: it has to be the owner's to risk.
    if (found.permissions.admin !== true && !(await this.owns(repo, token))) {
      return { ok: false, why: "It is not a fork, and your account does not administer it. Fork it, and list the fork." };
    }
    return { ok: true, base };
  }

  /** What a refused push means, in words about the token. */
  private refusedPush(said: string, token: string): string {
    if (/workflow/i.test(said)) return `GitHub will not take a change to a workflow from this token: ${this.clean(said, token)}`;
    if (/\b403\b|denied|not granted|not allowed/i.test(said)) return "GitHub does not let this token push to it. The token needs Contents set to Read and write for this repository.";
    if (/\b401\b|could not read Username|Authentication failed|Invalid username or (password|token)/i.test(said)) return "GitHub does not accept this token for a push.";
    return `The push did not go through: ${this.clean(said, token)}`;
  }

  /** Everything that can be found out about a repository without writing to it: what GitHub says of it, and whether a push would be let in. */
  private async ready(repo: string, token: string): Promise<Looked> {
    const found = await this.look(repo, token);
    if (!found.ok) return found;
    // git asks, the way it does before every push, and sends nothing.
    const would = await GitLedger.wouldTake(this.pushUrl(repo), { header: this.header(token), timeoutMs: 60_000 });
    return would.ok ? found : { ok: false, why: this.refusedPush(would.said, token) };
  }

  /**
   * Open a draft pull request for a finished run, and write into the run's log that it was done. Two presses
   * at once open one.
   */
  async openFor(id: string): Promise<RunSummary> {
    if (this.opening.has(id)) throw new RunError(409, "A pull request is being opened for this run already.");
    this.opening.add(id);
    try {
      const offer = await this.options.runs.offer(id);
      await this.options.runs.noted(id, await this.open(offer));
      return await this.options.runs.summary(id);
    } finally {
      this.opening.delete(id);
    }
  }

  /**
   * Push a finished run's branch to the repository it came from and open a draft pull request there, or, for a
   * run that answered a draft, push its commits to that draft's branch. Every refusal that can be known
   * beforehand comes before anything leaves this machine. Gives back the line for the run's log.
   */
  async open(offer: Offer): Promise<Opened | Updated> {
    const refusal = this.refuses(offer.repo);
    if (refusal !== undefined) throw new RunError(409, refusal);
    const token = this.saved.token as string;
    if (!BRANCH.test(offer.branch) || offer.branch.includes("..")) throw new RunError(409, "This run's branch is not one the app made, so it is not pushed.");

    const ledger = await GitLedger.existing(offer.ledger, offer.workspace, offer.branch);
    if (ledger === undefined) throw new RunError(409, "This run's record of its commits is not on this server any more, so there is nothing to push.");
    // A run's own commits: those on its branch that are on no other branch, here or on the repository as it was fetched.
    const own = await ledger.ahead().catch(() => []);
    if (own.length === 0) throw new RunError(409, offer.followUp === undefined ? "This run recorded no commits, so there is nothing to open a pull request from." : "This run recorded no commits, so there is nothing to push to the draft.");
    const workflows = [...new Set(own.flatMap((commit) => commit.paths).filter(isWorkflow))];
    if (workflows.length > 0) {
      throw new RunError(409, `This run changed ${workflows.length === 1 ? "a GitHub workflow" : "GitHub workflows"} (${workflows.slice(0, 3).join(", ")}). A workflow runs on your GitHub account as soon as it is pushed, so the app does not push one. The run's page saves its work as a patch, to put there yourself.`);
    }
    if (own.some((commit) => !isInert(commit.message))) {
      throw new RunError(409, "This run's commits were recorded before the app wrote their messages so that GitHub reads no mention and no issue link in them. Start the run again to have a branch that can be pushed.");
    }

    const found = await this.look(offer.repo, token);
    if (!found.ok) throw new RunError(409, `${offer.repo}: ${found.why}`);
    if (found.base === offer.branch) throw new RunError(409, "This run's branch has the name of the repository's main branch, so it is not pushed.");
    if (offer.followUp !== undefined) return this.pushTo(offer, offer.followUp, ledger, own.length, token);

    try {
      await ledger.push(this.pushUrl(offer.repo), { header: this.header(token) });
    } catch (error) {
      throw new RunError(502, `Nothing was pushed to ${offer.repo}. ${this.refusedPush(error instanceof Error ? error.message : String(error), token)}`);
    }

    const arrived = `The branch ${offer.branch} is on ${offer.repo}`;
    const body = `${inert(offer.body).slice(0, 60_000)}\n\n${FOOTER}`.trim();
    let response: Response;
    try {
      response = await this.ask(`https://api.github.com/repos/${offer.repo}/pulls`, {
        method: "POST",
        headers: { ...this.headers(token), "content-type": "application/json" },
        body: JSON.stringify({ title: inert(offer.title).slice(0, 250), head: offer.branch, base: found.base, body, draft: true }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new RunError(502, `${arrived}, and GitHub could not be reached to open the pull request. Press again to try once more.`);
    }
    const answer = (await response.json().catch(() => ({}))) as { number?: unknown; html_url?: unknown; draft?: unknown; message?: unknown; errors?: { message?: unknown }[] };
    if (response.status === 201 && typeof answer.number === "number" && typeof answer.html_url === "string") {
      return { type: "pull_request.opened", repo: offer.repo, branch: offer.branch, number: answer.number, url: answer.html_url, draft: answer.draft === true, by: "you" };
    }
    const said = [answer.message, ...(Array.isArray(answer.errors) ? answer.errors.map((one) => one?.message) : [])].filter((part): part is string => typeof part === "string").join(" ");
    // One was opened for this branch before and never reached the run's log: it is found and written down.
    if (response.status === 422 && /already exists/i.test(said)) {
      const there = await this.openedBefore(offer, token);
      if (there !== undefined) return there;
    }
    if (response.status === 403 || response.status === 404) {
      throw new RunError(502, `${arrived}, and GitHub does not let this token open a pull request there. The token needs Pull requests set to Read and write. Press again once it has.`);
    }
    throw new RunError(502, `${arrived}, and GitHub would not open the pull request${said === "" ? ` (${response.status})` : `: ${this.clean(said, token)}`}.`);
  }

  /**
   * Push the commits of a run that answered a draft to the draft's branch. Only while the draft is open and its
   * branch is where the run started from: then the push adds to it, and it is never forced. A branch that moved
   * on GitHub in between has something on it the run never saw, and is left as it is.
   */
  private async pushTo(offer: Offer, draft: { number: number; url: string; head: string }, ledger: GitLedger, commits: number, token: string): Promise<Updated> {
    const got = await this.got(`/repos/${offer.repo}/pulls/${draft.number}`, token);
    if (!got.ok) {
      throw new RunError(
        got.status === 0 ? 502 : 409,
        got.status === 0 ? "GitHub could not be reached, so nothing was pushed." : `GitHub shows this token no pull request ${draft.number} on ${offer.repo}, so nothing was pushed. The token needs Pull requests set to Read and write.`,
      );
    }
    const pull = got.value as PullFacts;
    if (mergedIn(pull)) throw new RunError(409, `Pull request ${draft.number} was merged on GitHub, so nothing was pushed to it.`);
    if (pull.state !== "open") throw new RunError(409, `Pull request ${draft.number} was closed on GitHub, so nothing was pushed to it.`);
    if (pull.head?.ref !== offer.branch || typeof pull.head.repo?.full_name !== "string" || !same(pull.head.repo.full_name, offer.repo)) {
      throw new RunError(409, `Pull request ${draft.number} is not on the branch ${offer.branch} of ${offer.repo} any more, so nothing was pushed to it.`);
    }
    const done: Updated = {
      type: "pull_request.updated",
      repo: offer.repo,
      branch: offer.branch,
      number: draft.number,
      url: typeof pull.html_url === "string" && /^https:\/\/github\.com\/\S+$/.test(pull.html_url) ? pull.html_url : draft.url,
      draft: pull.draft === true,
      commits,
      by: "you",
    };
    // Pushed before, and never written down: it is written down now.
    if (pull.head.sha === (await ledger.head())) return done;
    const moved = `The branch of pull request ${draft.number} moved on GitHub after this run started from it, so nothing was pushed: it has something on it the run never saw. Read what came back again, and answer it in a new run.`;
    if (pull.head.sha !== draft.head) throw new RunError(409, moved);
    try {
      await ledger.push(this.pushUrl(offer.repo), { header: this.header(token) });
    } catch (error) {
      const said = error instanceof Error ? error.message : String(error);
      // It moved between the look and the push.
      if (/non-fast-forward|fetch first|\[rejected\]/i.test(said)) throw new RunError(409, moved);
      throw new RunError(502, `Nothing was pushed to ${offer.repo}. ${this.refusedPush(said, token)}`);
    }
    return done;
  }

  /** Ask GitHub for something with the token. Nothing is written anywhere by asking. */
  private async got(route: string, token: string): Promise<Got> {
    let response: Response;
    try {
      response = await this.ask(`${API}${route}`, { headers: this.headers(token), signal: AbortSignal.timeout(20_000) });
    } catch {
      return { ok: false, status: 0 };
    }
    if (!response.ok) return { ok: false, status: response.status };
    const value: unknown = await response.json().catch(() => undefined);
    if (value === undefined) return { ok: false, status: 502 };
    const last = /<([^>]+)>;\s*rel="last"/.exec(response.headers.get("link") ?? "")?.[1];
    return { ok: true, value, ...(last === undefined ? {} : { last }) };
  }

  /** A list GitHub gives in pages: the first, and the last where there are more, which holds what was said most recently. */
  private async listed(route: string, token: string): Promise<{ ok: true; items: unknown[] } | { ok: false; status: number }> {
    const first = await this.got(`${route}?per_page=100`, token);
    if (!first.ok) return first;
    const items = Array.isArray(first.value) ? [...(first.value as unknown[])] : [];
    if (first.last !== undefined && first.last.startsWith(`${API}/`)) {
      const last = await this.got(first.last.slice(API.length), token);
      if (last.ok && Array.isArray(last.value)) items.push(...(last.value as unknown[]));
    }
    return { ok: true, items };
  }

  /**
   * What a job of GitHub Actions printed, from the end. GitHub answers with an address to download it from, and
   * the token is not sent there.
   */
  private async jobLog(repo: string, job: string, token: string): Promise<{ ok: true; text: string } | { ok: false; status: number }> {
    let response: Response;
    try {
      response = await this.ask(`${API}/repos/${repo}/actions/jobs/${job}/logs`, { headers: this.headers(token), redirect: "manual", signal: AbortSignal.timeout(20_000) });
      if (response.status >= 300 && response.status < 400) {
        const where = response.headers.get("location") ?? "";
        if (!/^https:\/\/[^\s]+$/.test(where)) return { ok: false, status: 502 };
        response = await this.ask(where, { signal: AbortSignal.timeout(30_000) });
      }
      if (!response.ok || response.body === null) return { ok: false, status: response.status };
      return { ok: true, text: await tailOf(response.body) };
    } catch {
      return { ok: false, status: 0 };
    }
  }

  /**
   * Read what came back on a draft: what people said on it, and how the checks on its latest commit stand. A
   * part that cannot be read is said, with the permission the token would need for it, and the rest is read.
   */
  private async fetchDraft(repo: string, number: number, url: string, token: string): Promise<DraftReading> {
    const got = await this.got(`/repos/${repo}/pulls/${number}`, token);
    if (!got.ok) {
      const why =
        got.status === 0
          ? "GitHub could not be reached."
          : got.status === 401
            ? "GitHub does not accept this token."
            : got.status === 403 || got.status === 404
              ? `GitHub shows this token no pull request ${number} on ${repo}. The token needs Pull requests set to Read-only or Read and write.`
              : `GitHub answered with an error (${got.status}).`;
      throw new RunError(got.status === 0 ? 502 : 409, why);
    }
    const pull = got.value as PullFacts;
    const head = typeof pull.head?.sha === "string" && SHA.test(pull.head.sha) ? pull.head.sha : undefined;
    if (head === undefined) throw new RunError(502, "GitHub did not say which commit the pull request stands at.");
    const [reviews, lines, comments, runs, statuses] = await Promise.all([
      this.listed(`/repos/${repo}/pulls/${number}/reviews`, token),
      this.listed(`/repos/${repo}/pulls/${number}/comments`, token),
      this.listed(`/repos/${repo}/issues/${number}/comments`, token),
      this.got(`/repos/${repo}/commits/${head}/check-runs?per_page=100`, token),
      this.got(`/repos/${repo}/commits/${head}/status`, token),
    ]);
    const unread: string[] = [];
    const missed = (what: string, needs: string, status: number): void => {
      unread.push(status === 0 ? `${what} could not be read: GitHub could not be reached.` : `${what} could not be read. The token needs ${needs}.`);
    };
    const pulls = "Pull requests set to Read-only or Read and write";
    if (!reviews.ok) missed("The reviews", pulls, reviews.status);
    if (!lines.ok) missed("The comments on lines of code", pulls, lines.status);
    if (!comments.ok) missed("The comments on the pull request", pulls, comments.status);
    if (!runs.ok) missed("The checks", "Checks set to Read-only", runs.status);
    if (!statuses.ok) missed("The commit statuses", "Commit statuses set to Read-only", statuses.status);

    const listedRuns = runs.ok ? ((runs.value as { check_runs?: unknown }).check_runs ?? []) : [];
    const checks = checksOf(listedRuns, statuses.ok ? statuses.value : null);
    const raw = Array.isArray(listedRuns) ? listedRuns.filter((one): one is Record<string, unknown> => typeof one === "object" && one !== null) : [];
    let logs: number | undefined;
    // Where the first few failing checks pointed, and the end of what they printed.
    for (const check of checks.failing.filter((one) => one.id.startsWith("check:")).slice(0, DETAILED_CHECKS)) {
      const run = raw.find((one) => `check:${String(one["id"])}` === check.id);
      if (run === undefined || !/^\d+$/.test(String(run["id"]))) continue;
      const output = run["output"] as { annotations_count?: unknown } | null | undefined;
      if (typeof output?.annotations_count === "number" && output.annotations_count > 0) {
        const notes = await this.got(`/repos/${repo}/check-runs/${String(run["id"])}/annotations?per_page=50`, token);
        if (notes.ok) check.notes = notesOf(notes.value);
      }
      const job = jobOf(run);
      if (job === undefined) continue;
      const log = await this.jobLog(repo, job, token);
      if (log.ok) check.log = logTail(log.text);
      else logs ??= log.status;
    }
    if (logs !== undefined) missed("What a failing job printed", "Actions set to Read-only", logs);

    return {
      repo,
      number,
      url: typeof pull.html_url === "string" && /^https:\/\/github\.com\/\S+$/.test(pull.html_url) ? pull.html_url : url,
      state: mergedIn(pull) ? "merged" : pull.state === "closed" ? "closed" : "open",
      draft: pull.draft === true,
      head,
      at: new Date().toISOString(),
      said: saidOf(reviews.ok ? reviews.items : [], lines.ok ? lines.items : [], comments.ok ? comments.items : [], head),
      failing: checks.failing,
      pending: checks.pending,
      passing: checks.passing,
      unread,
    };
  }

  /** What came back on a run's draft as it was last read, whether it can be read now, and whether it can be answered from this run. */
  async draft(id: string): Promise<DraftView> {
    const run = await this.options.runs.summary(id);
    const view = await this.options.runs.draftView(id);
    const noRead = run.live ? "This run is still going." : run.pullRequest === undefined ? "This run's work is on no pull request, so there is nothing to read." : this.refuses(run.pullRequest.repo);
    return { ...view, ...(noRead === undefined ? {} : { noRead }) };
  }

  /**
   * Read what came back on a run's draft now, on the owner's press: keep it beside the run's log, and write into
   * the log that it was read and what was found. Nothing on GitHub is touched.
   */
  async readDraft(id: string): Promise<DraftView> {
    if (this.reading.has(id)) throw new RunError(409, "What came back on this draft is being read already.");
    this.reading.add(id);
    try {
      const run = await this.options.runs.summary(id);
      if (run.live) throw new RunError(409, "This run is still going.");
      const pull = run.pullRequest;
      if (pull === undefined) throw new RunError(409, "This run's work is on no pull request, so there is nothing to read.");
      const refusal = this.refuses(pull.repo);
      if (refusal !== undefined) throw new RunError(409, refusal);
      const reading = await this.fetchDraft(pull.repo, pull.number, pull.url, this.saved.token as string);
      await this.options.runs.keepReading(id, reading);
      await this.options.runs.noted(id, {
        type: "pull_request.read",
        repo: reading.repo,
        number: reading.number,
        url: reading.url,
        state: reading.state,
        draft: reading.draft,
        said: reading.said.length,
        changes: reading.said.filter((one) => one.state === "changes_requested").length,
        failing: reading.failing.length,
        pending: reading.pending.length,
        by: "you",
      });
      return await this.draft(id);
    } finally {
      this.reading.delete(id);
    }
  }

  /** The pull request GitHub already has for the run's branch, if it has one. */
  private async openedBefore(offer: Offer, token: string): Promise<Opened | undefined> {
    const owner = offer.repo.slice(0, offer.repo.indexOf("/"));
    try {
      const response = await this.ask(`https://api.github.com/repos/${offer.repo}/pulls?state=all&per_page=1&head=${encodeURIComponent(`${owner}:${offer.branch}`)}`, {
        headers: this.headers(token),
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) return undefined;
      const list = (await response.json().catch(() => [])) as { number?: unknown; html_url?: unknown; draft?: unknown }[];
      const one = Array.isArray(list) ? list[0] : undefined;
      if (one === undefined || typeof one.number !== "number" || typeof one.html_url !== "string") return undefined;
      return { type: "pull_request.opened", repo: offer.repo, branch: offer.branch, number: one.number, url: one.html_url, draft: one.draft === true, by: "you" };
    } catch {
      return undefined;
    }
  }
}
