import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ScriptedProvider, demoScript, detectSandbox } from "@ensemble/core";
import { Offering, RunManager, SettingsStore, startUiServer, type RunSummary } from "@ensemble/server";
import { gitHost, hasGitHost, hostBranches } from "../../core/test/git-host.js";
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
  const answer = (async (input: unknown, init?: { method?: string; body?: string }) => {
    const route = String(input).slice("https://api.github.com".length);
    if (!String(input).startsWith("https://api.github.com/")) throw new Error(`a request went somewhere it should not: ${String(input)}`);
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
  const server = await startUiServer({ manager, github, webRoot });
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
  return { url: server.url, host, github, manager, run, posted };
}

describe.skipIf(!hasGitHost)("a pull request from the terminal", () => {
  it("is refused in the app's own words while pull requests are off, and nothing is asked or pushed", async () => {
    const app = await boot();
    const me = desk();
    const terminal = new Terminal(new Client(app.url), me.io);
    await expect(terminal.command("pr", [])).rejects.toThrow('No pull request for "Add text helpers": Pull requests are off. Settings turns them on, for a fork you name.');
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
});
