/**
 * Offering a finished run back to where its project came from: its branch pushed to a fork, and a draft pull
 * request opened there.
 *
 * This is the one thing the app ever writes outside its own folders, so it is hedged on every side.
 *
 *  - It is off until the owner turns it on, with a token they enter here and a list of the repositories it may
 *    write to. A repository that is not on the list is refused, whatever a run was started on.
 *  - It writes to forks only. A repository GitHub does not call a fork is refused, on the list or not: the
 *    team's work is tried where a mistake costs nothing before it goes anywhere that matters.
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
import { GitLedger, inert, isInert, type EventBody } from "@ensemble/core";
import { RunError, type RunSummary } from "./runs.js";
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
}

/** Whether a pull request can be opened for a run as things stand, said without asking GitHub anything. */
export type OfferStanding = { can: true; repo: string; branch: string; commits: number } | { can: false; why: string };

/** The runs an offer is made from. */
export interface OfferedRuns {
  offer(id: string): Promise<Offer & { commits: number }>;
  noted(id: string, body: EventBody): Promise<void>;
  summary(id: string): Promise<RunSummary>;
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
type Looked = { ok: true; base: string; parent: string } | { ok: false; why: string };

const REPO = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/;
/** The only kind of branch that is ever pushed: the one the harness made for a run. */
const BRANCH = /^ensemble\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MOST_REPOS = 20;
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const named = (repo: string): boolean => REPO.test(repo) && !/\/\.{1,2}$/.test(repo);
/** Where GitHub keeps its workflows. A file here is run by GitHub as soon as it is pushed. */
const isWorkflow = (file: string): boolean => file.toLowerCase().startsWith(".github/workflows/");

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
    // A classic token can write to every repository its owner can. This is given one that can reach the fork alone.
    if (typed !== "" && !typed.startsWith("github_pat_")) {
      throw new RunError(400, "That is not a fine-grained token: those begin with github_pat_. A classic token can write to every repository of yours, so the app does not take one. Make a fine-grained one, for the fork alone.");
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
    if (on && token === undefined) throw new RunError(400, "Pull requests need a GitHub token. Paste one that can write to your fork, and to nothing else.");
    if (on && repos.length === 0) throw new RunError(400, "Pull requests need at least one repository they may be opened on. List your fork as owner/name.");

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
            ? `A fork of ${found.parent}, and this token may push to it. A pull request goes to its branch ${found.base}. Whether the token may open one shows at the first: it needs Pull requests set to Read and write.`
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
    if (!on || token === undefined) return "Pull requests are off. Settings turns them on, for a fork you name.";
    if (!repos.some((kept) => same(kept, repo))) return `${repo} is not on the list of repositories a pull request may be opened on. Settings holds the list.`;
    return undefined;
  }

  /** Whether a pull request can be opened for a run as things stand. Nothing is asked of GitHub to say so. */
  async standing(id: string): Promise<OfferStanding> {
    try {
      const offer = await this.options.runs.offer(id);
      const refusal = this.refuses(offer.repo);
      return refusal === undefined ? { can: true, repo: offer.repo, branch: offer.branch, commits: offer.commits } : { can: false, why: refusal };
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

  /** Ask GitHub about a repository with the token: whether it is a fork the owner's account can write to, and its main branch. */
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
      permissions?: { push?: unknown };
      parent?: { full_name?: unknown };
    };
    // A repository that was renamed still answers to its old name. What is listed is what is written to.
    if (typeof found.full_name !== "string" || !same(found.full_name, repo)) {
      return { ok: false, why: typeof found.full_name === "string" ? `GitHub knows it as ${found.full_name} now. List it by that name.` : "GitHub did not say which repository this is." };
    }
    // The team's work is tried on a fork before it goes anywhere that matters.
    if (found.fork !== true) return { ok: false, why: "It is not a fork. For now pull requests are opened on forks only." };
    if (found.archived === true) return { ok: false, why: "It is archived, and takes no changes." };
    if (found.permissions?.push !== true) return { ok: false, why: "Your account cannot write to it." };
    return { ok: true, base: typeof found.default_branch === "string" && found.default_branch !== "" ? found.default_branch : "main", parent: typeof found.parent?.full_name === "string" ? found.parent.full_name : "another repository" };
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
   * Push a finished run's branch to the repository it came from and open a draft pull request there. Every
   * refusal that can be known beforehand comes before anything leaves this machine. Gives back the line for
   * the run's log.
   */
  async open(offer: Offer): Promise<Opened> {
    const refusal = this.refuses(offer.repo);
    if (refusal !== undefined) throw new RunError(409, refusal);
    const token = this.saved.token as string;
    if (!BRANCH.test(offer.branch) || offer.branch.includes("..")) throw new RunError(409, "This run's branch is not one the app made, so it is not pushed.");

    const ledger = await GitLedger.existing(offer.ledger, offer.workspace, offer.branch);
    if (ledger === undefined) throw new RunError(409, "This run's record of its commits is not on this server any more, so there is nothing to push.");
    const own = await ledger.ahead().catch(() => []);
    if (own.length === 0) throw new RunError(409, "This run recorded no commits, so there is nothing to open a pull request from.");
    const workflows = [...new Set(own.flatMap((commit) => commit.paths).filter(isWorkflow))];
    if (workflows.length > 0) {
      throw new RunError(409, `This run changed ${workflows.length === 1 ? "a GitHub workflow" : "GitHub workflows"} (${workflows.slice(0, 3).join(", ")}). A workflow runs on your GitHub account as soon as it is pushed, so the app does not push one. Its work is in the run's files.`);
    }
    if (own.some((commit) => !isInert(commit.message))) {
      throw new RunError(409, "This run's commits were recorded before the app wrote their messages so that GitHub reads no mention and no issue link in them. Start the run again to have a branch that can be pushed.");
    }

    const found = await this.look(offer.repo, token);
    if (!found.ok) throw new RunError(409, `${offer.repo}: ${found.why}`);
    if (found.base === offer.branch) throw new RunError(409, "This run's branch has the name of the repository's main branch, so it is not pushed.");

    try {
      await ledger.push(this.pushUrl(offer.repo), { header: this.header(token) });
    } catch (error) {
      throw new RunError(502, `Nothing was pushed to ${offer.repo}. ${this.refusedPush(error instanceof Error ? error.message : String(error), token)}`);
    }

    const onFork = `The branch ${offer.branch} is on ${offer.repo}`;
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
      throw new RunError(502, `${onFork}, and GitHub could not be reached to open the pull request. Press again to try once more.`);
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
      throw new RunError(502, `${onFork}, and GitHub does not let this token open a pull request there. The token needs Pull requests set to Read and write. Press again once it has.`);
    }
    throw new RunError(502, `${onFork}, and GitHub would not open the pull request${said === "" ? ` (${response.status})` : `: ${this.clean(said, token)}`}.`);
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
