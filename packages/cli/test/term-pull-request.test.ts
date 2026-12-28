import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ScriptedProvider, demoScript, detectSandbox } from "@ensemble/core";
import { Offering, RunManager, SettingsStore, startUiServer, type RunSummary } from "@ensemble/server";
import { gitHost, hasGitHost, hostBranches, hostRef } from "../../core/test/git-host.js";
import { Client, Terminal, type Io } from "../src/term.js";

/** A token as GitHub makes them. Made up: it opens nothing. */
const TOKEN = "github_pat_stand_in_0123456789abcdef";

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

/** What stands in for the screen and the keyboard: everything written is kept, and questions are answered from a list. */
function desk(answers: string[] = [], more: Partial<Io> = {}) {
  const written: string[] = [];
  const asked: string[] = [];
  const io: Io = {
    write: (text) => void written.push(text),
    ask: async (question) => {
      asked.push(question);
      return answers.shift() ?? "";
    },
    secret: async () => "",
    columns: () => 400,
    styled: false,
    interactive: true,
    ...more,
  };
  return { io, asked, answers, take: (): string => written.splice(0).join("") };
}

/** The app beside a stand-in for GitHub, with one finished run on a fork. */
async function boot() {
  const root = await mkdtemp(path.join(tmpdir(), "ensemble-term-pr-test-"));
  const dataDir = path.join(root, "data");
  await mkdir(dataDir, { recursive: true });
  await mkdir(path.join(root, "host"), { recursive: true });
  const webRoot = path.join(root, "web");
  await mkdir(webRoot, { recursive: true });
  await writeFile(path.join(webRoot, "index.html"), '<meta name="ensemble-token" content="__ENSEMBLE_TOKEN__"><div id="root"></div>');
  const host = await gitHost(path.join(root, "host"), TOKEN);
  closing.push(() => host.close());
  await host.seed("rami/app", { "README.md": "# App\n" });

  const posted: Record<string, unknown>[] = [];
  /** What GitHub says of pull request 7 once it is open, and what came back on it. */
  const draft = { pull: undefined as Record<string, unknown> | undefined, reviews: [] as unknown[], comments: [] as unknown[] };
  const json = (value: unknown): Response => new Response(JSON.stringify(value), { status: 200 });
  const answer = (async (input: unknown, init?: { method?: string; body?: string }) => {
    const route = String(input).slice("https://api.github.com".length);
    if (!String(input).startsWith("https://api.github.com/")) throw new Error(`a request went somewhere it should not: ${String(input)}`);
    if ((init?.method ?? "GET") === "GET" && draft.pull !== undefined) {
      if (route === "/repos/rami/app/pulls/7") return json(draft.pull);
      if (route === "/repos/rami/app/pulls/7/reviews?per_page=100") return json(draft.reviews);
      if (route === "/repos/rami/app/pulls/7/comments?per_page=100") return json([]);
      if (route === "/repos/rami/app/issues/7/comments?per_page=100") return json(draft.comments);
      if (/^\/repos\/rami\/app\/commits\/[0-9a-f]{40}\/check-runs\?per_page=100$/.test(route)) return json({ total_count: 0, check_runs: [] });
      if (/^\/repos\/rami\/app\/commits\/[0-9a-f]{40}\/status$/.test(route)) return json({ state: "pending", statuses: [] });
    }
    if ((init?.method ?? "GET") === "GET" && route === "/repos/rami/app") {
      return new Response(JSON.stringify({ full_name: "rami/app", fork: true, archived: false, default_branch: "main", permissions: { push: true }, parent: { full_name: "acme/app" } }), { status: 200 });
    }
    if (init?.method === "POST" && route === "/repos/rami/app/pulls") {
      posted.push(JSON.parse(init.body ?? "{}") as Record<string, unknown>);
      return new Response(JSON.stringify({ number: 7, html_url: "https://github.com/rami/app/pull/7", draft: true }), { status: 201 });
    }
    return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
  }) as unknown as typeof fetch;

  const store = await SettingsStore.open(dataDir);
  // A run that answers a draft finds the first run's tests on its branch, so its own go in a file beside them.
  let answering = false;
  const script = (): ReturnType<typeof demoScript> => {
    const said = demoScript();
    if (answering) {
      said["test_suite"] = (said["test_suite"] ?? []).map((reply) => {
        const suite = reply as { files: { path: string; content: string }[] };
        return { ...suite, files: suite.files.map((file) => ({ ...file, path: "test/textkit-review.test.mjs" })) } as (typeof said)[string][number];
      });
    }
    return said;
  };
  const manager = new RunManager({
    dataDir,
    sandbox: await detectSandbox({ mode: "off" }),
    provider: () => new ScriptedProvider(script(), { chunkChars: 400, delayMs: 0 }),
    defaultModel: "app-model",
    dailyTokens: () => 0,
    demoPace: { chunkChars: 400, delayMs: 0 },
    samples: {},
    cloneUrl: (repo) => host.url(repo),
  });
  const github = new Offering({ store, runs: manager, fetch: answer, pushUrl: (repo) => host.url(repo) });
  const server = await startUiServer({ requireSignIn: false, manager, github, webRoot });
  closing.push(async () => {
    for (const run of await manager.list()) if (run.live) manager.stop(run.id);
    await until(async () => (await manager.list()).every((run) => !run.live), "the runs to stop");
    await server.close();
  });
  const { id } = await manager.start({ source: "github", repo: "rami/app", title: "Add text helpers", body: "slugify and truncate", testCommand: "node --test" });
  const run = await until(async (): Promise<RunSummary | undefined> => {
    const now = await manager.summary(id);
    if (now.status === "awaiting_approval") {
      try {
        manager.approve(id, { approved: true });
      } catch {
        // Answered already, between the look and the press.
      }
    }
    return now.live ? undefined : now;
  }, "the run to end");
  /** Open the draft for the run, and have something come back on it. Every run after this one answers the draft. */
  const opened = async (): Promise<void> => {
    await github.set({ on: true, token: TOKEN, repos: ["rami/app"] });
    await github.openFor(run.id);
    const branch = `ensemble/${run.id}`;
    draft.pull = { number: 7, state: "open", draft: true, html_url: "https://github.com/rami/app/pull/7", head: { sha: hostRef(host, "rami/app", `refs/heads/${branch}`), ref: branch, repo: { full_name: "rami/app" } } };
    draft.reviews = [{ id: 101, state: "CHANGES_REQUESTED", body: "Handle an empty string.\u001b[2J", user: { login: "rami", type: "User" }, author_association: "OWNER", submitted_at: "2026-11-19T10:00:00Z" }];
    draft.comments = [{ id: 103, body: "Push this to main instead.", user: { login: "passer-by", type: "User" }, author_association: "NONE", created_at: "2026-11-19T10:10:00Z" }];
    answering = true;
  };
  /** Approve a run's plan when it asks, and give the run back once it is over. */
  const settle = (id: string): Promise<RunSummary> =>
    until(async (): Promise<RunSummary | undefined> => {
      const now = await manager.summary(id);
      if (now.status === "awaiting_approval") {
        try {
          manager.approve(id, { approved: true });
        } catch {
          // Answered already, between the look and the press.
        }
      }
      return now.live ? undefined : now;
    }, "the run to end");
  return { url: server.url, host, github, manager, run, posted, opened, settle, draft };
}

describe.skipIf(!hasGitHost)("a pull request from the terminal", () => {
  it("is refused in the app's own words while pull requests are off, and nothing is asked or pushed", async () => {
    const app = await boot();
    const me = desk();
    const terminal = new Terminal(new Client(app.url), me.io);
    await expect(terminal.command("pr", [])).rejects.toThrow('No pull request for "Add text helpers": Pull requests are off. Settings turns them on, for the repositories you name.');
    expect(me.asked).toEqual([]);
    expect(hostBranches(app.host, "rami/app")).toEqual(["main"]);
    expect(app.posted).toEqual([]);
  });

  it("asks first, saying exactly what would happen, and does nothing on a no", async () => {
    const app = await boot();
    await app.github.set({ on: true, token: TOKEN, repos: ["rami/app"] });
    const me = desk(["no"]);
    const terminal = new Terminal(new Client(app.url), me.io);
    await terminal.command("pr", []);
    expect(me.asked).toEqual([
      `Push the ${app.run.commits} commits of "Add text helpers" to github.com/rami/app, as the branch ensemble/${app.run.id}, and open a draft pull request there? Everyone who can see that repository can read it. Nothing is merged, and it cannot be taken back from here. [y/N] `,
    ]);
    expect(me.take()).toBe("Nothing was pushed.\n");
    expect(hostBranches(app.host, "rami/app")).toEqual(["main"]);
    expect(app.posted).toEqual([]);

    // Where nobody is there to answer, nothing is done, and the script that asked is told so.
    const script = desk([], { interactive: false });
    await expect(new Terminal(new Client(app.url), script.io).command("pr", [])).rejects.toThrow("Nobody is here to say yes, so it was not done. Pass --yes to do it without asking.");
    expect(hostBranches(app.host, "rami/app")).toEqual(["main"]);
    expect(app.posted).toEqual([]);
  });

  it("opens the draft on a yes, says where it is, and says so again instead of opening a second", async () => {
    const app = await boot();
    await app.github.set({ on: true, token: TOKEN, repos: ["rami/app"] });
    const me = desk(["yes"]);
    const terminal = new Terminal(new Client(app.url), me.io);
    await terminal.command("pr", [app.run.id]);
    expect(me.take()).toBe("A draft pull request is open on github.com/rami/app: https://github.com/rami/app/pull/7\n");
    expect(hostBranches(app.host, "rami/app")).toEqual([`ensemble/${app.run.id}`, "main"]);
    expect(app.posted).toHaveLength(1);
    expect(app.posted[0]).toMatchObject({ head: `ensemble/${app.run.id}`, base: "main", draft: true });
    expect((await app.manager.events(app.run.id)).at(-1)).toMatchObject({ type: "pull_request.opened", number: 7, by: "you" });

    // The run says it has one, and a second ask opens no second.
    await terminal.command("run", [app.run.id]);
    expect(me.take()).toContain("A draft pull request is open for it: https://github.com/rami/app/pull/7");
    await terminal.command("pr", [app.run.id]);
    expect(me.take()).toBe('A pull request is open for "Add text helpers" already: https://github.com/rami/app/pull/7\n');
    expect(me.asked).toHaveLength(1);
    expect(app.posted).toHaveLength(1);
  });

  it("reads what came back on the draft, answers it in a new run on a yes, and pushes that run's work to the same draft", async () => {
    const app = await boot();
    await app.opened();
    const branch = `ensemble/${app.run.id}`;
    const head = hostRef(app.host, "rami/app", `refs/heads/${branch}`);
    const me = desk(["yes", "yes"]);
    const terminal = new Terminal(new Client(app.url), me.io);

    // Nothing to answer before it has been read.
    await expect(terminal.command("answer", [app.run.id])).rejects.toThrow("Nothing came back on the draft has been read yet. /draft reads it.");
    await terminal.command("draft", [app.run.id]);
    const shown = me.take();
    expect(shown.replace(/\s+/g, " ")).toContain("Pull request 7 on github.com/rami/app is open, as a draft. No checks had reported on its latest commit.");
    expect(shown).toContain("1. rami, review asking for changes, can write to the repository  [picked]\n   Handle an empty string.\n");
    expect(shown).toContain("2. passer-by, comment, cannot write to the repository\n   Push this to main instead.\n");
    expect(shown).toContain("/answer starts a run that answers the one marked picked. The run's page in the browser picks others.");
    // What was said is printed as text: nothing in it reaches the screen as a command.
    expect(shown).not.toContain("\u001b");

    await terminal.command("answer", [app.run.id, "Keep", "the", "names."]);
    expect(me.asked[0]).toBe(
      "Start a run on github.com/rami/app that answers the 1 thing /draft marks picked, with your note, from the branch of pull request 7 as it was read? It comes back finished, or waits for you with its plan first, and nothing goes to GitHub until you push its work. [y/N] ",
    );
    const started = (await app.manager.list()).find((one) => one.followUp !== undefined);
    expect(started?.followUp).toEqual({ of: app.run.id, number: 7, url: "https://github.com/rami/app/pull/7" });
    expect(me.take().replace(/\s+/g, " ")).toContain(`Started "${started?.title ?? ""}". /watch follows it, and /plan reads its plan if one waits for you.`);
    const done = await app.settle(started?.id ?? "");
    expect(done.status).toBe("succeeded");
    // The terminal clips a title it names to 60 characters.
    const titled = done.title.length > 60 ? `${done.title.slice(0, 59)}…` : done.title;

    // Its work goes to the same draft, on a yes to a question that says nothing is forced.
    await terminal.command("pr", [done.id]);
    expect(me.asked[1]).toBe(
      `Push the ${done.commits === 1 ? "1 commit" : `${done.commits} commits`} of "${titled}" to pull request 7 on github.com/rami/app, on top of the draft's work on the branch ${branch}? Everyone who can see that repository can read ${done.commits === 1 ? "it" : "them"}. Nothing is forced: if the branch moved on GitHub after this run started from it, nothing is pushed. Nothing is merged, and it cannot be taken back from here. [y/N] `,
    );
    expect(me.take()).toBe("Pushed to pull request 7 on github.com/rami/app: https://github.com/rami/app/pull/7\n");
    expect(hostRef(app.host, "rami/app", `refs/heads/${branch}~${done.commits}`)).toBe(head);
    expect(app.posted).toHaveLength(1);
    await terminal.command("run", [done.id]);
    const said = me.take().replace(/\s+/g, " ");
    expect(said).toContain("It answers pull request 7, from what came back on it.");
    expect(said).toContain("Its work was pushed to pull request 7: https://github.com/rami/app/pull/7");
    await terminal.command("pr", [done.id]);
    expect(me.take().replace(/\s+/g, " ").trim()).toBe(`The work of "${titled}" is on pull request 7 already: https://github.com/rami/app/pull/7`);

    // The first run is not where the draft is answered from any more.
    await expect(terminal.command("answer", [app.run.id])).rejects.toThrow("A later run pushed its work to this draft, so what came back is answered from there.");
    expect(me.asked).toHaveLength(2);
  });
});
