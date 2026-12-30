/**
 * A run started in the app with a say on who works on it. The tests' own setting is the whole team, so every
 * run here that goes to one agent first, or is sized to its job, is one that asked to be. The replies are
 * scripted, and the script of a small job has none for a tech lead or for QA, and that of one agent none for
 * anybody but a reviewer. The folder, the copy, the test runs and the log are real.
 */
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ScriptedProvider, type RunEvent, type ScriptedReply } from "@ensemble/core";
import { CART, CART_TEST, ONE_CHANGE, oneAgentScript, smallShopScript } from "../../core/test/shop.js";
import { RunManager, startUiServer, type RunSummary, type UiServer } from "../src/index.js";

let server: UiServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

const ofType = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T) => events.filter((e): e is Extract<RunEvent, { type: T }> => e.type === type);

async function boot(script: () => Record<string, ScriptedReply[]> = smallShopScript) {
  const root = await mkdtemp(path.join(tmpdir(), "ensemble-team-"));
  const shop = path.join(root, "shop");
  for (const [file, content] of Object.entries({ "package.json": '{ "name": "shop", "type": "module" }\n', "src/cart.js": CART, "test/cart.test.js": CART_TEST })) {
    await mkdir(path.dirname(path.join(shop, file)), { recursive: true });
    await writeFile(path.join(shop, file), content);
  }
  const providers: ScriptedProvider[] = [];
  const manager = new RunManager({
    dataDir: path.join(root, "data"),
    demoPace: { chunkChars: 400, delayMs: 0 },
    dailyTokens: () => 0,
    provider: () => {
      const provider = new ScriptedProvider(script());
      providers.push(provider);
      return provider;
    },
  });
  server = await startUiServer({ requireSignIn: false, manager });
  const url = server.url;
  const token = server.token;
  const post = (route: string, body: unknown = {}) => fetch(`${url}${route}`, { method: "POST", headers: { "content-type": "application/json", "x-ensemble-token": token }, body: JSON.stringify(body) });
  const ask = { source: "folder", folder: shop, title: "Add discount codes", body: "SAVE10 takes 10% off.", testCommand: "node --test", maxModelCalls: 40 };
  return { manager, post, ask, providers, root, url };
}

/** Follow a run until it stops being live. `onEvent` can act on the run while it goes. */
async function follow(manager: RunManager, id: string, onEvent?: (event: RunEvent) => void | Promise<void>): Promise<RunEvent[]> {
  const seen = new Set<number>();
  const acting: Promise<void>[] = [];
  const hear = (event: RunEvent): void => {
    if (seen.has(event.seq)) return;
    seen.add(event.seq);
    acting.push(new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => onEvent?.(event)));
  };
  await new Promise<void>((resolve) => {
    const stop = manager.subscribe(id, (message) => {
      if (message.type === "event") hear(message.event);
      if (message.type === "end") {
        stop();
        resolve();
      }
    });
    void manager.events(id).then((past) => past.forEach(hear));
  });
  await Promise.all(acting);
  return manager.events(id);
}

describe("a run that says who works on it", () => {
  it("goes to one agent first when it asks to, and comes back finished with nobody asked for a yes", async () => {
    const app = await boot(oneAgentScript);
    const started = await app.post("/api/runs", { ...app.ask, team: "sized" });
    expect(started.status).toBe(201);
    const run = (await started.json()) as RunSummary;
    // Nothing answers a plan here, so a run that waited at one would never end.
    const events = await follow(app.manager, run.id);
    expect(events.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    expect(ofType(events, "approval.requested")).toEqual([]);
    expect(ofType(events, "team.sized")).toMatchObject([{ size: "one", by: "harness" }]);
    expect([...new Set(app.providers[0]?.requests.map((request) => request.role))]).toEqual(["developer", "reviewer"]);
    expect((await app.manager.changes(run.id)).map((change) => `${change.change} ${change.path}`).sort()).toEqual(["added src/discount.js", "added test/discount.test.js", "modified src/cart.js"]);
    // Its work is on the run's branch as one commit, and what a pull request would say of it is kept with the run.
    expect(await app.manager.summary(run.id)).toMatchObject({ status: "succeeded", commits: 1 });
    const kept = JSON.parse(await readFile(path.join(app.root, "data", "runs", run.id, "pull-request.json"), "utf8")) as { title: string; body: string };
    expect(kept.title).toBe("Add discount codes");
    expect(kept.body).toContain(ONE_CHANGE.summary);
    expect(kept.body).toContain("- One agent wrote the change and its tests (test/discount.test.js), and a reviewer read both.");
  });

  it("goes to the team when the one agent gives the job away, and is picked up as the team's when it is stopped at its plan", async () => {
    const app = await boot();
    const run = (await (await app.post("/api/runs", { ...app.ask, team: "sized" })).json()) as RunSummary;
    const first = await follow(app.manager, run.id, async (event) => {
      if (event.type === "approval.requested") await app.post(`/api/runs/${run.id}/stop`);
    });
    expect(ofType(first, "handed.over")).toMatchObject([{ by: "agent" }]);
    expect(first.at(-1)).toMatchObject({ type: "run.finished", status: "failed", reason: "stopped by you" });
    expect((await app.post(`/api/runs/${run.id}/continue`)).status).toBe(200);
    const end = await follow(app.manager, run.id, async (event) => {
      if (event.type === "approval.requested") await app.post(`/api/runs/${run.id}/approval`, { approved: true });
    });
    expect(end.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    // The one agent had its turn once, in which it was asked whether it was sure, and the job did not go back to it.
    expect(ofType(end, "handed.over")).toHaveLength(1);
    expect(ofType(end, "agent.called").filter((event) => event.subject === "T-0").map((event) => event.attempt)).toEqual([1, 1]);
    expect(ofType(end, "artifact.rejected").filter((event) => event.subject === "T-0")).toHaveLength(1);
    expect(ofType(end, "files.written")).toHaveLength(1);
  });

  it("is planned first when it asks to be, sized to its job, and a small one goes to one developer with its tests", async () => {
    const app = await boot();
    const started = await app.post("/api/runs", { ...app.ask, team: "planned" });
    expect(started.status).toBe(201);
    const run = (await started.json()) as RunSummary;
    const events = await follow(app.manager, run.id, async (event) => {
      if (event.type === "approval.requested") await app.post(`/api/runs/${run.id}/approval`, { approved: true });
    });
    expect(events.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    expect(ofType(events, "team.sized")).toMatchObject([{ size: "small", by: "harness" }]);
    expect(ofType(events, "plan.made")).toHaveLength(1);
    expect([...new Set(app.providers[0]?.requests.map((request) => request.role))]).toEqual(["product_owner", "architect", "developer", "reviewer", "security", "release"]);
    // The developer's tests are among what the run changed, and no suite of QA's is.
    expect((await app.manager.changes(run.id)).map((change) => `${change.change} ${change.path}`).sort()).toEqual(["added src/discount.js", "added test/discount.test.js", "modified src/cart.js"]);

    // Started again, it is the same run with the same say: sized again, and small again.
    const again = (await (await app.post(`/api/runs/${run.id}/again`)).json()) as RunSummary;
    expect(again.id).not.toBe(run.id);
    const second = await follow(app.manager, again.id, async (event) => {
      if (event.type === "approval.requested") await app.post(`/api/runs/${again.id}/approval`, { approved: true });
    });
    expect(second.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    expect(ofType(second, "team.sized")).toMatchObject([{ size: "small", by: "harness" }]);
  });

  it("takes the short path when that is asked for, and keeps its size when it is stopped at its plan and picked up", async () => {
    const app = await boot();
    const run = (await (await app.post("/api/runs", { ...app.ask, team: "short" })).json()) as RunSummary;
    const first = await follow(app.manager, run.id, async (event) => {
      if (event.type === "approval.requested") await app.post(`/api/runs/${run.id}/stop`);
    });
    expect(first.at(-1)).toMatchObject({ type: "run.finished", status: "failed", reason: "stopped by you" });
    expect(ofType(first, "team.sized")).toMatchObject([{ size: "small", by: "you", why: "the short path was asked for" }]);

    expect((await app.post(`/api/runs/${run.id}/continue`)).status).toBe(200);
    // The plan the run stopped on is the plan it is picked up at, and one yes answers it.
    const end = await follow(app.manager, run.id, async (event) => {
      if (event.type === "approval.requested") await app.post(`/api/runs/${run.id}/approval`, { approved: true });
    });
    expect(end.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    // Said once, and planned once, however many times the run was picked up.
    expect(ofType(end, "team.sized")).toHaveLength(1);
    expect(ofType(end, "plan.made")).toHaveLength(1);
    expect(ofType(end, "approval.requested")).toHaveLength(1);
  });

  it("tells the start form who works on a job where nobody says, so that the form begins with it", async () => {
    const app = await boot();
    const state = async (): Promise<unknown> => ((await (await fetch(`${app.url}/api/state`)).json()) as { team: unknown }).team;
    // These tests' own setting. A server that is set to nothing gives each job to one agent first.
    expect(await state()).toBe("whole");
    vi.stubEnv("ENSEMBLE_TEAM", "");
    expect(await state()).toBe("sized");
    vi.stubEnv("ENSEMBLE_TEAM", " Planned ");
    expect(await state()).toBe("planned");
    vi.unstubAllEnvs();
  });

  it("turns away a say it does not know, before a run is made", async () => {
    const app = await boot();
    const refused = await app.post("/api/runs", { ...app.ask, team: "tiny" });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toBe('Say who works on the job as "sized", "planned", "whole", "short", or leave it out.');
    expect(await app.manager.list()).toEqual([]);
    // With nothing said, the machine's own setting holds: in these tests, the whole team, which this script has no replies for.
    const whole = (await (await app.post("/api/runs", app.ask)).json()) as RunSummary;
    const events = await follow(app.manager, whole.id, async (event) => {
      if (event.type === "approval.requested") await app.post(`/api/runs/${whole.id}/approval`, { approved: true });
    });
    expect(ofType(events, "team.sized")).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: "run.finished", status: "failed" });
  });
});
