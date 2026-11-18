import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitLedger, ScriptedProvider, demoScript, detectSandbox, type RunEvent } from "@ensemble/core";
import { gitHost, hasGitHost, hostBranches, hostRef } from "../../core/test/git-host.js";
import { Offering, RunManager, SettingsStore, startUiServer, type GithubView, type OfferStanding, type RepoCheck, type RunSummary, type UiServer } from "../src/index.js";

/** A token as GitHub makes them. Made up: it opens nothing. */
const TOKEN = "github_pat_stand_in_0123456789abcdef";
/** One GitHub knows, and has not let write to the repository. */
const READ_ONLY = "github_pat_reads_only_0123456789abcd";
/** The character put after a mark so that GitHub reads it as plain text. */
const Z = "​";

const closing: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

async function until<T>(read: () => Promise<T | undefined | false> | T | undefined | false, what: string, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await read();
    if (found !== undefined && found !== false) return found;
    if (Date.now() > end) throw new Error(`waited too long for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

interface Call {
  method: string;
  route: string;
  authorization: string | undefined;
  body: Record<string, unknown> | undefined;
}
type Opened = Extract<RunEvent, { type: "pull_request.opened" }>;

/**
 * The app beside a stand-in for GitHub. Its git side is real repositories served over HTTP that take a push
 * only with the token. Its other side is a function that answers what GitHub's API would and remembers what
 * it was asked.
 */
async function boot() {
  const root = await mkdtemp(path.join(tmpdir(), "ensemble-github-test-"));
  const dataDir = path.join(root, "data");
  await mkdir(dataDir, { recursive: true });
  await mkdir(path.join(root, "host"), { recursive: true });
  const host = await gitHost(path.join(root, "host"), TOKEN);
  closing.push(() => host.close());
  // A fork of someone else's project, and a project that is nobody's fork.
  const upstream = await host.seed("rami/app", { "README.md": "# App\n" });
  await host.seed("rami/own", { "README.md": "# Own\n" });

  const api = {
    calls: [] as Call[],
    /** What GitHub says of each repository. */
    repos: {
      "rami/app": { full_name: "rami/app", fork: true, archived: false, default_branch: "main", permissions: { push: true }, parent: { full_name: "acme/app" } },
      "rami/own": { full_name: "rami/own", fork: false, archived: false, default_branch: "main", permissions: { push: true } },
    } as Record<string, Record<string, unknown>>,
    /** The tokens GitHub knows. */
    tokens: new Set([TOKEN, READ_ONLY]),
    /** What GitHub answers when asked to open a pull request. */
    open: (): Response => new Response(JSON.stringify({ number: 7, html_url: "https://github.com/rami/app/pull/7", draft: true }), { status: 201 }),
    /** The pull requests GitHub already has for a branch. */
    there: [] as unknown[],
  };
  const answer = (async (input: unknown, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
    const url = String(input);
    if (!url.startsWith("https://api.github.com/")) throw new Error(`a request went somewhere it should not: ${url}`);
    const route = url.slice("https://api.github.com".length);
    const method = init?.method ?? "GET";
    const authorization = init?.headers?.["authorization"];
    api.calls.push({ method, route, authorization, body: init?.body === undefined ? undefined : (JSON.parse(init.body) as Record<string, unknown>) });
    if (authorization === undefined || !api.tokens.has(authorization.replace(/^Bearer /, ""))) return new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 });
    const about = /^\/repos\/([^/]+\/[^/?]+)$/.exec(route);
    if (method === "GET" && about !== null) {
      const facts = api.repos[(about[1] ?? "").toLowerCase()];
      return facts === undefined ? new Response(JSON.stringify({ message: "Not Found" }), { status: 404 }) : new Response(JSON.stringify(facts), { status: 200 });
    }
    if (method === "POST" && /^\/repos\/[^/]+\/[^/]+\/pulls$/.test(route)) return api.open();
    if (method === "GET" && /^\/repos\/[^/]+\/[^/]+\/pulls\?/.test(route)) return new Response(JSON.stringify(api.there), { status: 200 });
    return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
  }) as unknown as typeof fetch;

  const store = await SettingsStore.open(dataDir);
  const manager = new RunManager({
    dataDir,
    sandbox: await detectSandbox({ mode: "off" }),
    provider: () => new ScriptedProvider(demoScript(), { chunkChars: 400, delayMs: 0 }),
    defaultModel: "app-model",
    dailyTokens: () => 0,
    demoPace: { chunkChars: 400, delayMs: 0 },
    samples: {},
    cloneUrl: (repo) => host.url(repo),
  });
  const github = new Offering({ store, runs: manager, fetch: answer, pushUrl: (repo) => host.url(repo) });
  const server: UiServer = await startUiServer({ manager, github });
  closing.push(async () => {
    for (const run of await manager.list()) if (run.live) manager.stop(run.id);
    await until(async () => (await manager.list()).every((run) => !run.live), "the runs to stop");
    await server.close();
  });

  const post = (route: string, body: unknown = {}): Promise<Response> =>
    fetch(`${server.url}${route}`, { method: "POST", headers: { "content-type": "application/json", "x-ensemble-token": server.token }, body: JSON.stringify(body) });
  const get = async <T>(route: string): Promise<T> => (await (await fetch(`${server.url}${route}`)).json()) as T;
  const error = async (response: Response): Promise<string> => ((await response.json()) as { error: string }).error;
  const state = async (): Promise<GithubView> => (await get<{ github: GithubView }>("/api/state")).github;
  /** Start a run on a repository, approve its plan when it asks, and give it back once it is over. */
  const through = async (repo: string): Promise<RunSummary> => {
    const { id } = await manager.start({ source: "github", repo, title: "Add text helpers", body: "slugify and truncate", testCommand: "node --test" });
    return until(async () => {
      const run = await manager.summary(id);
      if (run.status === "awaiting_approval") {
        try {
          manager.approve(id, { approved: true });
        } catch {
          // Answered already, between the look and the press.
        }
      }
      return run.live ? undefined : run;
    }, "the run to end");
  };
  const turnOn = async (repos = ["rami/app"]): Promise<void> => {
    const saved = await post("/api/settings/github", { on: true, token: TOKEN, repos });
    expect(saved.status).toBe(200);
  };
  const opened = async (id: string): Promise<Opened[]> => (await manager.events(id)).filter((event): event is Opened => event.type === "pull_request.opened");
  /** The requests to open a pull request that reached GitHub. */
  const asked = (): Call[] => api.calls.filter((call) => call.method === "POST");
  return { root, dataDir, host, upstream, api, store, manager, github, post, get, error, state, through, turnOn, opened, asked };
}

describe.skipIf(!hasGitHost)("a pull request from a finished run", () => {
  it("is off until the owner turns it on, and nothing reaches GitHub before that", async () => {
    const app = await boot();
    expect(await app.state()).toEqual({ on: false, token: false, repos: [] });
    const run = await app.through("rami/app");
    expect(run).toMatchObject({ status: "succeeded", repo: "rami/app", branch: `ensemble/${run.id}` });
    expect(run.commits).toBeGreaterThanOrEqual(2);
    expect(run.pullRequest).toBeUndefined();

    const off = "Pull requests are off. Settings turns them on, for a fork you name.";
    expect(await app.get<OfferStanding>(`/api/runs/${run.id}/pull-request`)).toEqual({ can: false, why: off });
    const pressed = await app.post(`/api/runs/${run.id}/pull-request`);
    expect(pressed.status).toBe(409);
    expect(await app.error(pressed)).toBe(off);
    // GitHub heard nothing: not its API, and not a push.
    expect(app.api.calls).toEqual([]);
    expect(app.host.seen.filter((request) => request.path.includes("receive-pack"))).toEqual([]);
    expect(hostBranches(app.host, "rami/app")).toEqual(["main"]);
    expect(await app.opened(run.id)).toEqual([]);
  });

  it("is turned on only with a token, and a fork GitHub lets that token push to", async () => {
    const app = await boot();
    const refused = async (body: unknown): Promise<string> => {
      const response = await app.post("/api/settings/github", body);
      expect(response.status).toBe(400);
      return app.error(response);
    };
    expect(await refused({ on: true })).toBe("Pull requests need a GitHub token. Paste one that can write to your fork, and to nothing else.");
    expect(await refused({ on: true, token: TOKEN })).toBe("Pull requests need at least one repository they may be opened on. List your fork as owner/name.");
    expect(await refused({ on: true, token: "short" })).toBe("That does not look like a GitHub token. Paste the token itself, with nothing before or after it.");
    // A token that could write to every repository of the owner's is not taken, whatever GitHub would say of it.
    expect(await refused({ on: true, token: "ghp_0123456789abcdefghijABCDEFGHIJ012345", repos: ["rami/app"] })).toBe(
      "That is not a fine-grained token: those begin with github_pat_. A classic token can write to every repository of yours, so the app does not take one. Make a fine-grained one, for the fork alone.",
    );
    expect(app.api.calls).toEqual([]);
    expect(await refused({ on: true, token: TOKEN, repos: ["not a name"] })).toBe('"not a name" is not the name of a repository. Give each as owner/name, one to a line.');
    // What GitHub says of the repository decides, and each refusal says which it was.
    expect(await refused({ on: true, token: TOKEN, repos: ["rami/own"] })).toBe("rami/own: It is not a fork. For now pull requests are opened on forks only.");
    expect(await refused({ on: true, token: TOKEN, repos: ["rami/nothing"] })).toBe("rami/nothing: GitHub shows this token no such repository. Check the name, and that the token was made for it.");
    expect(await refused({ on: true, token: "github_pat_nobody_knows_this_one_0000", repos: ["rami/app"] })).toBe("rami/app: GitHub does not accept this token.");
    // A token GitHub knows that may read and not write: git asks, as it would before a push, and is told no.
    expect(await refused({ on: true, token: READ_ONLY, repos: ["rami/app"] })).toBe("rami/app: GitHub does not let this token push to it. The token needs Contents set to Read and write for this repository.");
    app.api.repos["rami/app"] = { ...app.api.repos["rami/app"], archived: true };
    expect(await refused({ on: true, token: TOKEN, repos: ["rami/app"] })).toBe("rami/app: It is archived, and takes no changes.");
    app.api.repos["rami/app"] = { ...app.api.repos["rami/app"], archived: false, full_name: "rami/renamed" };
    expect(await refused({ on: true, token: TOKEN, repos: ["rami/app"] })).toBe("rami/app: GitHub knows it as rami/renamed now. List it by that name.");
    app.api.repos["rami/app"] = { ...app.api.repos["rami/app"], full_name: "rami/app", permissions: { push: false } };
    expect(await refused({ on: true, token: TOKEN, repos: ["rami/app"] })).toBe("rami/app: Your account cannot write to it.");
    app.api.repos["rami/app"] = { ...app.api.repos["rami/app"], permissions: { push: true } };
    // Nothing of all that was kept.
    expect(await app.state()).toEqual({ on: false, token: false, repos: [] });

    app.host.seen.length = 0;
    const saved = await app.post("/api/settings/github", { on: true, token: `  ${TOKEN}\n`, repos: ["https://github.com/rami/app.git", "rami/app/", ""] });
    expect(saved.status).toBe(200);
    const said = await saved.text();
    const answer = JSON.parse(said) as { github: GithubView; checked: RepoCheck[] };
    expect(answer.github).toEqual({ on: true, token: true, repos: ["rami/app"] });
    expect(answer.checked).toEqual([
      {
        repo: "rami/app",
        ok: true,
        said: "A fork of acme/app, and this token may push to it. A pull request goes to its branch main. Whether the token may open one shows at the first: it needs Pull requests set to Read and write.",
      },
    ]);
    // The token went one way only. No page is ever sent it back.
    expect(said).not.toContain(TOKEN);
    expect(JSON.stringify(await app.get("/api/state"))).not.toContain(TOKEN);
    // It is kept where only this account can read it.
    const kept = path.join(app.dataDir, "settings.json");
    expect(JSON.parse(await readFile(kept, "utf8"))).toMatchObject({ github: { on: true, token: TOKEN, repos: ["rami/app"] } });
    expect((await stat(kept)).mode & 0o777).toBe(0o600);
    // Finding out whether a push would be let in sent nothing: git asked for the list a push begins with, and stopped.
    expect(app.host.seen.some((request) => request.path.includes("service=git-receive-pack"))).toBe(true);
    expect(app.host.seen.some((request) => request.method === "POST")).toBe(false);
    expect(hostBranches(app.host, "rami/app")).toEqual(["main"]);
    expect(app.asked()).toEqual([]);

    // The token stays as it is when the field is left empty, and goes when the owner says so.
    expect((await app.post("/api/settings/github", { on: true, repos: ["rami/app"] })).status).toBe(200);
    expect(await app.state()).toEqual({ on: true, token: true, repos: ["rami/app"] });
    // Turning them off asks nobody's leave: it works when GitHub cannot be reached, and asks it nothing.
    app.api.calls.length = 0;
    app.host.seen.length = 0;
    app.api.tokens.clear();
    expect((await app.post("/api/settings/github", { on: false })).status).toBe(200);
    expect(await app.state()).toEqual({ on: false, token: true, repos: ["rami/app"] });
    expect(app.api.calls).toEqual([]);
    expect(app.host.seen).toEqual([]);
    expect((await app.post("/api/settings/github", { removeToken: true })).status).toBe(200);
    expect(await app.state()).toEqual({ on: false, token: false, repos: ["rami/app"] });
    expect(await readFile(kept, "utf8")).not.toContain(TOKEN);
  });

  it("opens one draft on the owner's press, from the run's own branch, and writes it into the run's log", async () => {
    const app = await boot();
    await app.turnOn();
    const run = await app.through("rami/app");
    expect(run.status).toBe("succeeded");
    const branch = `ensemble/${run.id}`;
    expect(await app.get<OfferStanding>(`/api/runs/${run.id}/pull-request`)).toEqual({ can: true, repo: "rami/app", branch, commits: run.commits });
    // Looking changed nothing.
    expect(hostBranches(app.host, "rami/app")).toEqual(["main"]);
    app.api.calls.length = 0;
    app.host.seen.length = 0;

    const pressed = await app.post(`/api/runs/${run.id}/pull-request`);
    expect(pressed.status).toBe(200);
    const after = (await pressed.json()) as RunSummary;
    expect(after).toMatchObject({ status: "succeeded", live: false, pullRequest: { repo: "rami/app", number: 7, url: "https://github.com/rami/app/pull/7", draft: true } });

    // One new branch arrived, on top of the project's own history, and the project's branch is where it was.
    expect(hostBranches(app.host, "rami/app")).toEqual([branch, "main"]);
    expect(hostRef(app.host, "rami/app", "refs/heads/main")).toBe(app.upstream);
    expect(hostRef(app.host, "rami/app", `refs/heads/${branch}~${run.commits}`)).toBe(app.upstream);
    const events = await app.manager.events(run.id);
    const made = events.filter((event): event is Extract<RunEvent, { type: "commit.made" }> => event.type === "commit.made");
    expect(hostRef(app.host, "rami/app", `refs/heads/${branch}`)).toBe(made.at(-1)?.sha);
    expect(hostBranches(app.host, "rami/own")).toEqual(["main"]);

    // GitHub was asked about the repository, and then for one draft from that branch to the main one.
    expect(app.api.calls.map((call) => `${call.method} ${call.route}`)).toEqual(["GET /repos/rami/app", "POST /repos/rami/app/pulls"]);
    expect(new Set(app.api.calls.map((call) => call.authorization))).toEqual(new Set([`Bearer ${TOKEN}`]));
    const sent = app.asked()[0]?.body as { title: string; head: string; base: string; draft: boolean; body: string };
    expect(sent).toMatchObject({ head: branch, base: "main", draft: true });
    expect(sent.title.length).toBeGreaterThan(0);
    // Its words are the run's own: what changed, what the harness verified, and what it cost.
    expect(sent.body).toContain("## Changes");
    expect(sent.body).toContain("`node --test` passed");
    expect(sent.body).toContain(`Run id \`${run.id}\``);
    // And whoever reads it on GitHub is told who wrote it.
    expect(sent.body).toContain("Written by a team of AI agents run by Ensemble, and opened as a draft when the owner of the run pressed for it. No person has reviewed it.");

    // It is the last line of the run's log, after the run's end, and says who had it done.
    expect(events.at(-1)).toMatchObject({ type: "pull_request.opened", repo: "rami/app", branch, number: 7, url: "https://github.com/rami/app/pull/7", draft: true, by: "you" });
    expect(events.at(-2)).toMatchObject({ type: "run.finished", status: "succeeded" });
    // The run is as finished as it was: nothing about it can be continued or stopped.
    expect(after).toMatchObject({ canContinue: false, canRestart: false });

    // The token is in nothing the run keeps and nothing a page is sent.
    const dir = path.join(app.dataDir, "runs", run.id);
    for (const file of ["events.jsonl", "pull-request.json", "meta.json"]) expect(await readFile(path.join(dir, file), "utf8")).not.toContain(TOKEN);
    expect(JSON.stringify(after)).not.toContain(TOKEN);

    // A second press opens no second one.
    const again = await app.post(`/api/runs/${run.id}/pull-request`);
    expect(again.status).toBe(409);
    expect(await app.error(again)).toBe("A pull request is open for this run already: https://github.com/rami/app/pull/7");
    expect(await app.get<OfferStanding>(`/api/runs/${run.id}/pull-request`)).toEqual({ can: false, why: "A pull request is open for this run already: https://github.com/rami/app/pull/7" });
    expect(app.asked()).toHaveLength(1);
    expect(await app.opened(run.id)).toHaveLength(1);
  });

  it("opens one when the press comes twice at once", async () => {
    const app = await boot();
    await app.turnOn();
    const run = await app.through("rami/app");
    const [one, two] = await Promise.all([app.post(`/api/runs/${run.id}/pull-request`), app.post(`/api/runs/${run.id}/pull-request`)]);
    expect([one.status, two.status].sort()).toEqual([200, 409]);
    expect(app.asked()).toHaveLength(1);
    expect(await app.opened(run.id)).toHaveLength(1);
  });

  it("says no before anything leaves the machine", async () => {
    const app = await boot();
    await app.turnOn();
    const untouched = (): void => {
      expect(app.asked()).toEqual([]);
      expect(hostBranches(app.host, "rami/app")).toEqual(["main"]);
      expect(hostBranches(app.host, "rami/own")).toEqual(["main"]);
    };
    const no = async (id: string): Promise<string> => {
      const pressed = await app.post(`/api/runs/${id}/pull-request`);
      expect(pressed.status).toBe(409);
      const why = await app.error(pressed);
      // What the page is told beforehand is what the press is told.
      const told = await app.get<OfferStanding>(`/api/runs/${id}/pull-request`);
      if (!told.can) expect(told.why).toBe(why);
      untouched();
      return why;
    };

    // A run on a repository that is not on the list, though the token could write to it.
    const elsewhere = await app.through("rami/own");
    expect(elsewhere.status).toBe("succeeded");
    expect(await no(elsewhere.id)).toBe("rami/own is not on the list of repositories a pull request may be opened on. Settings holds the list.");

    // A run that did not come from GitHub, and one that did not finish with its checks passed.
    const demo = await app.manager.start({ source: "demo" });
    await until(async () => (await app.manager.summary(demo.id)).status === "awaiting_approval", "the demo's plan");
    expect(await no(demo.id)).toBe("This run is still going. A pull request is opened from a run that has finished.");
    app.manager.approve(demo.id, { approved: false, note: "not this" });
    await until(async () => !(await app.manager.summary(demo.id)).live, "the demo to end");
    expect(await no(demo.id)).toBe("A pull request is opened from a run that finished with every check passed, and this one did not.");

    // A fork that stopped being one, or that the account can no longer write to, between the saving and the press.
    const run = await app.through("rami/app");
    app.api.repos["rami/app"] = { ...app.api.repos["rami/app"], fork: false };
    expect(await no(run.id)).toBe("rami/app: It is not a fork. For now pull requests are opened on forks only.");
    app.api.repos["rami/app"] = { ...app.api.repos["rami/app"], fork: true, permissions: { push: false } };
    expect(await no(run.id)).toBe("rami/app: Your account cannot write to it.");
    app.api.repos["rami/app"] = { ...app.api.repos["rami/app"], permissions: { push: true } };

    // Switched off again, it is off for a run that could have had one.
    expect((await app.post("/api/settings/github", { on: false })).status).toBe(200);
    expect(await no(run.id)).toBe("Pull requests are off. Settings turns them on, for a fork you name.");
    expect(await app.opened(run.id)).toEqual([]);
  });

  it("leaves the branch on the fork when GitHub will not open the pull request, and a second press finishes it", async () => {
    const app = await boot();
    await app.turnOn();
    const run = await app.through("rami/app");
    const branch = `ensemble/${run.id}`;

    // A token that may push and may not open a pull request.
    app.api.open = () => new Response(JSON.stringify({ message: "Resource not accessible by personal access token" }), { status: 403 });
    const first = await app.post(`/api/runs/${run.id}/pull-request`);
    expect(first.status).toBe(502);
    expect(await app.error(first)).toBe(`The branch ${branch} is on rami/app, and GitHub does not let this token open a pull request there. The token needs Pull requests set to Read and write. Press again once it has.`);
    expect(hostBranches(app.host, "rami/app")).toEqual([branch, "main"]);
    expect(await app.opened(run.id)).toEqual([]);

    // Anything else GitHub says is passed on in its own words.
    app.api.open = () => new Response(JSON.stringify({ message: "Validation Failed", errors: [{ message: "No commits between main and the branch" }] }), { status: 422 });
    const second = await app.post(`/api/runs/${run.id}/pull-request`);
    expect(second.status).toBe(502);
    expect(await app.error(second)).toBe(`The branch ${branch} is on rami/app, and GitHub would not open the pull request: Validation Failed No commits between main and the branch.`);

    // One that was opened and never written down is found, and written down.
    app.api.open = () => new Response(JSON.stringify({ message: "Validation Failed", errors: [{ message: `A pull request already exists for rami:${branch}.` }] }), { status: 422 });
    app.api.there = [{ number: 9, html_url: "https://github.com/rami/app/pull/9", draft: true }];
    const third = await app.post(`/api/runs/${run.id}/pull-request`);
    expect(third.status).toBe(200);
    expect(((await third.json()) as RunSummary).pullRequest).toEqual({ repo: "rami/app", number: 9, url: "https://github.com/rami/app/pull/9", draft: true });
    expect(app.api.calls.at(-1)?.route).toBe(`/repos/rami/app/pulls?state=all&per_page=1&head=${encodeURIComponent(`rami:${branch}`)}`);
    expect(await app.opened(run.id)).toHaveLength(1);
  });

  describe("what it will not push", () => {
    /** A run's ledger made by hand, the way the app makes one for a fetched repository, to put in it what a run would not. */
    const byHand = async (app: Awaited<ReturnType<typeof boot>>, id: string) => {
      const dir = path.join(app.root, "by-hand", id);
      const workspace = path.join(dir, "workspace");
      await mkdir(dir, { recursive: true });
      await new Promise<void>((resolve, reject) => {
        execFile("git", ["clone", "--depth", "1", "--quiet", "--", app.host.url("rami/app"), workspace], { env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", HOME: dir } }, (error) => (error ? reject(error) : resolve()));
      });
      await rename(path.join(workspace, ".git"), path.join(dir, "ledger.git"));
      const ledger = await GitLedger.open(path.join(dir, "ledger.git"), workspace, { branch: `ensemble/${id}` });
      if (ledger === undefined) throw new Error("the ledger could not be opened");
      const write = async (file: string, content: string): Promise<void> => {
        await mkdir(path.dirname(path.join(workspace, file)), { recursive: true });
        await writeFile(path.join(workspace, file), content, "utf8");
      };
      const offer = { id, repo: "rami/app", ledger: path.join(dir, "ledger.git"), workspace, branch: `ensemble/${id}`, title: "Add totals", body: "Adds totals." };
      return { ledger, write, offer };
    };

    it("is a run that changed a GitHub workflow, which would run on the owner's account the moment it arrived", async () => {
      const app = await boot();
      await app.turnOn();
      const { ledger, write, offer } = await byHand(app, "run-a");
      await write("src/totals.js", "export const total = (list) => list.length;\n");
      await ledger.commit("T-1: Add totals", ["src/totals.js"]);
      await write(".github/workflows/ci.yml", "on: push\njobs: {}\n");
      await ledger.commit("T-2: Add a check", [".github/workflows/ci.yml"]);
      await expect(app.github.open(offer)).rejects.toMatchObject({
        status: 409,
        message: "This run changed a GitHub workflow (.github/workflows/ci.yml). A workflow runs on your GitHub account as soon as it is pushed, so the app does not push one. Its work is in the run's files.",
      });
      expect(hostBranches(app.host, "rami/app")).toEqual(["main"]);
      expect(app.asked()).toEqual([]);
    });

    it("is a branch whose commit messages GitHub would read a mention in, or one the app did not make", async () => {
      const app = await boot();
      await app.turnOn();
      const { ledger, write, offer } = await byHand(app, "run-b");
      await write("src/totals.js", "export const total = (list) => list.length;\n");
      await ledger.git(["add", "--", "src/totals.js"]);
      // Written past the ledger's own way of recording, as a commit from before that way was in place would be.
      await ledger.git(["commit", "--quiet", "-m", "T-1: Add totals, thanks @octocat"]);
      await expect(app.github.open(offer)).rejects.toMatchObject({
        status: 409,
        message: "This run's commits were recorded before the app wrote their messages so that GitHub reads no mention and no issue link in them. Start the run again to have a branch that can be pushed.",
      });
      await expect(app.github.open({ ...offer, branch: "main" })).rejects.toMatchObject({ status: 409, message: "This run's branch is not one the app made, so it is not pushed." });
      await expect(app.github.open({ ...offer, ledger: path.join(app.root, "nowhere") })).rejects.toMatchObject({ status: 409, message: "This run's record of its commits is not on this server any more, so there is nothing to push." });
      expect(hostBranches(app.host, "rami/app")).toEqual(["main"]);
      expect(app.asked()).toEqual([]);
    });

    it("is a mention or an issue link in the words of the pull request: they arrive as plain text", async () => {
      const app = await boot();
      await app.turnOn();
      const { ledger, write, offer } = await byHand(app, "run-c");
      await write("src/totals.js", "export const total = (list) => list.length;\n");
      // The ledger's own way of recording writes the message so that it calls on nobody.
      await ledger.commit("T-1: Add totals, thanks @octocat (fixes #12)", ["src/totals.js"]);
      const event = await app.github.open({
        ...offer,
        title: "Add totals, as @octocat asked in #12",
        body: "Fixes #12 and nodejs/node#52123.\n\ncc @octocat @acme/reviewers\n\n- Read https://github.com/nodejs/node/issues/52123\n- Read https://nodejs.org/en/about/previous-releases",
      });
      expect(event).toMatchObject({ type: "pull_request.opened", repo: "rami/app", branch: "ensemble/run-c", number: 7, draft: true, by: "you" });
      const sent = app.asked()[0]?.body as { title: string; body: string };
      expect(sent.title).toBe(`Add totals, as @${Z}octocat asked in #${Z}12`);
      expect(sent.body).toContain(`Fixes #${Z}12 and nodejs/node#${Z}52123.`);
      expect(sent.body).toContain(`cc @${Z}octocat @${Z}acme/reviewers`);
      expect(sent.body).toContain("- Read https://redirect.github.com/nodejs/node/issues/52123");
      // An address that is not on GitHub is left as it is.
      expect(sent.body).toContain("- Read https://nodejs.org/en/about/previous-releases");
      // Nothing in what was sent is a mark GitHub acts on.
      expect(`${sent.title}\n${sent.body}`).not.toMatch(/(^|[^A-Za-z0-9])@[A-Za-z0-9]|#\d|https?:\/\/(www\.)?github\.com\//);
      // And the commit that arrived says the same of itself.
      const arrived = hostRef(app.host, "rami/app", "refs/heads/ensemble/run-c");
      expect(arrived).toBe(await ledger.head());
      expect((await ledger.git(["log", "-1", "--format=%s"])).trim()).toBe(`T-1: Add totals, thanks @${Z}octocat (fixes #${Z}12)`);
    });
  });
});
