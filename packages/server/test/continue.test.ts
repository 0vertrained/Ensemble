import { mkdir, mkdtemp, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { ScriptedProvider, readJsonl as readLog, type ModelProvider, type RunEvent } from "@ensemble/core";
import { CART, CART_TEST, shopScript } from "../../core/test/shop.js";
import { RunManager, startUiServer, type RunSummary, type UiServer } from "../src/index.js";

let server: UiServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

/** A run's log on disk, which is not there until its first event is. */
const readJsonl = (file: string): RunEvent[] => (existsSync(file) ? readLog(file) : []);

const ofType = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T) =>
  events.filter((e): e is Extract<RunEvent, { type: T }> => e.type === type);

async function folders(): Promise<{ dataDir: string; shop: string }> {
  const root = await mkdtemp(path.join(tmpdir(), "ensemble-continue-"));
  const shop = path.join(root, "shop");
  await mkdir(path.join(shop, "src"), { recursive: true });
  await mkdir(path.join(shop, "test"), { recursive: true });
  await writeFile(path.join(shop, "package.json"), '{ "name": "shop", "type": "module" }\n');
  await writeFile(path.join(shop, "src/cart.js"), CART);
  await writeFile(path.join(shop, "test/cart.test.js"), CART_TEST);
  return { dataDir: path.join(root, "data"), shop };
}

const manage = (dataDir: string, provider?: () => ModelProvider, dailyTokens = 0): RunManager =>
  new RunManager({ dataDir, demoPace: { chunkChars: 400, delayMs: 0 }, dailyTokens: () => dailyTokens, ...(provider === undefined ? {} : { provider }) });

async function boot(provider?: () => ModelProvider) {
  const { dataDir, shop } = await folders();
  const manager = manage(dataDir, provider);
  server = await startUiServer({ requireSignIn: false, manager });
  const url = server.url;
  const token = server.token;
  const post = (route: string, body: unknown = {}) =>
    fetch(`${url}${route}`, { method: "POST", headers: { "content-type": "application/json", "x-ensemble-token": token }, body: JSON.stringify(body) });
  const summary = async (id: string): Promise<RunSummary> => (await (await fetch(`${url}/api/runs/${id}`)).json()) as RunSummary;
  return { manager, dataDir, shop, post, summary };
}

/** Follow a run until it stops being live. `onEvent` can act on the run while it goes. */
async function follow(manager: RunManager, id: string, onEvent?: (event: RunEvent) => void | Promise<void>): Promise<RunEvent[]> {
  const seen = new Set<number>();
  const acting: Promise<void>[] = [];
  const hear = (event: RunEvent): void => {
    if (seen.has(event.seq)) return;
    seen.add(event.seq);
    // After the run has taken its next step, as a person's answer would arrive.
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

/** A model that gives the scripted replies until `stuck` says to stop, and then never answers again. */
function hanging(script: () => ScriptedProvider, stuck: (kind: string) => boolean): ModelProvider {
  const scripted = script();
  return { name: "hanging", complete: (request) => (stuck(request.kind) ? new Promise(() => {}) : scripted.complete(request)) };
}

describe("continuing a run that stopped", () => {
  it("picks it up where it stopped, in the same log, and finishes it", async () => {
    const { manager, post, summary } = await boot();
    const run = (await (await post("/api/runs", { source: "demo" })).json()) as RunSummary;
    await follow(manager, run.id, async (event) => {
      if (event.type === "approval.requested") await post(`/api/runs/${run.id}/approval`, { approved: true });
      if (event.type === "task.assigned" && event.taskId === "T-1") await post(`/api/runs/${run.id}/stop`);
    });
    const stopped = await summary(run.id);
    expect(stopped).toMatchObject({ status: "failed", reason: "stopped by you", live: false, canContinue: true, canRestart: true, cause: { kind: "stopped" } });
    const before = await manager.events(run.id);

    const going = await post(`/api/runs/${run.id}/continue`, { note: "Carry on." });
    expect(going.status).toBe(200);
    // It is going from that moment, whether or not its log has had time to say so, and the old reason is gone.
    const picked = (await going.json()) as RunSummary;
    expect(picked).toMatchObject({ id: run.id, status: "running", live: true, canContinue: false });
    expect(picked.reason).toBeUndefined();
    // While it goes there is nothing to continue.
    expect((await post(`/api/runs/${run.id}/continue`)).status).toBe(409);

    const events = await follow(manager, run.id);
    expect(events.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    expect(events.slice(0, before.length)).toEqual(before);
    expect(events[before.length]).toMatchObject({ type: "run.resumed", by: "you", note: "Carry on." });
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
    expect(ofType(events, "run.started")).toHaveLength(1);
    expect(ofType(events, "task.assigned").map((e) => e.taskId).sort()).toEqual(["T-1", "T-2", "T-3"]);
    expect(ofType(events, "artifact.accepted").filter((e) => e.kind === "task_plan")).toHaveLength(1);
    // The log on disk is the log that was served.
    expect(readJsonl(path.join(manager["options"].dataDir, "runs", run.id, "events.jsonl"))).toEqual(events);

    const done = await summary(run.id);
    expect(done).toMatchObject({ status: "succeeded", live: false, canContinue: false, canRestart: false });
    // A run that finished did not stop short, so there is nothing to explain.
    expect(done.whyNotContinue).toBeUndefined();
    expect(done.whyNotRestart).toBeUndefined();
    const refused = await post(`/api/runs/${run.id}/continue`);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toBe("This run finished. There is nothing left of it to continue.");
  });

  it("asks for the plan again when the run was stopped while the plan waited", async () => {
    const { manager, post, summary } = await boot();
    const run = (await (await post("/api/runs", { source: "demo" })).json()) as RunSummary;
    const first = await follow(manager, run.id, async (event) => {
      if (event.type === "approval.requested") await post(`/api/runs/${run.id}/stop`);
    });
    // Stopping is not an answer: the plan was neither approved nor sent back.
    expect(first.at(-1)).toMatchObject({ type: "run.finished", status: "failed", reason: "stopped by you" });
    expect(ofType(first, "approval.resolved")).toHaveLength(0);

    expect((await post(`/api/runs/${run.id}/continue`)).status).toBe(200);
    let asked = 0;
    const events = await follow(manager, run.id, async (event) => {
      if (event.type !== "run.resumed") return;
      // The plan it stopped on is the plan that waits: nobody wrote it again.
      for (let tries = 0; tries < 200 && (await summary(run.id)).status !== "awaiting_approval"; tries++) await new Promise((r) => setTimeout(r, 5));
      expect((await summary(run.id)).status).toBe("awaiting_approval");
      asked += 1;
      expect((await post(`/api/runs/${run.id}/approval`, { approved: true })).status).toBe(200);
    });
    expect(asked).toBe(1);
    expect(events.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    expect(ofType(events, "approval.requested")).toHaveLength(1);
    expect(ofType(events, "artifact.accepted").filter((e) => e.kind === "task_plan")).toHaveLength(1);
  });

  it("keeps an answer to the plan that is given before a run that was picked up is back at its plan", async () => {
    const { manager, post } = await boot();
    const run = (await (await post("/api/runs", { source: "demo" })).json()) as RunSummary;
    const first = await follow(manager, run.id, async (event) => {
      if (event.type === "approval.requested") await post(`/api/runs/${run.id}/stop`);
    });
    expect(first.at(-1)).toMatchObject({ type: "run.finished", status: "failed", reason: "stopped by you" });

    // The page shows the plan the run stopped on from the first moment, with its keys. A press in that moment
    // is an answer to the same plan, and the run takes it when it gets there.
    await manager.continue(run.id);
    manager.approve(run.id, { approved: true });
    // One answer is kept, not two: a second press is told the run is not waiting.
    expect(() => manager.approve(run.id, { approved: true })).toThrow(/not waiting for an answer to its plan/);
    const events = await follow(manager, run.id);
    expect(events.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    expect(ofType(events, "approval.requested")).toHaveLength(1);
    expect(ofType(events, "approval.resolved")).toMatchObject([{ approved: true, by: "you" }]);

    // Once the run is back at its plan and has asked, one press answers and a second is told so. It is not kept
    // for whatever the run asks next: the log has not caught up with the first press yet, and that is no reason.
    const twice = (await (await post("/api/runs", { source: "demo" })).json()) as RunSummary;
    await follow(manager, twice.id, async (event) => {
      if (event.type === "approval.requested") await post(`/api/runs/${twice.id}/stop`);
    });
    await manager.continue(twice.id);
    await new Promise((resolve) => setTimeout(resolve, 400));
    manager.approve(twice.id, { approved: true });
    expect(() => manager.approve(twice.id, { approved: true })).toThrow(/not waiting for an answer to its plan/);
    const pressed = await follow(manager, twice.id);
    expect(pressed.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    expect(ofType(pressed, "approval.resolved")).toHaveLength(1);

    // A run that was picked up with no plan waiting has nothing to answer, early or not.
    const other = (await (await post("/api/runs", { source: "demo" })).json()) as RunSummary;
    await follow(manager, other.id, async (event) => {
      if (event.type === "stage.started" && event.stage === "architecture") await post(`/api/runs/${other.id}/stop`);
    });
    await manager.continue(other.id);
    expect(() => manager.approve(other.id, { approved: true })).toThrow(/not waiting for an answer to its plan/);
    const rest = await follow(manager, other.id, async (event) => {
      if (event.type === "approval.requested") await post(`/api/runs/${other.id}/approval`, { approved: true });
    });
    expect(rest.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
  });

  it("tells whoever follows a run that is over that it is over, once they hold the way to stop listening", async () => {
    const { manager, post } = await boot();
    const run = (await (await post("/api/runs", { source: "demo" })).json()) as RunSummary;
    await follow(manager, run.id, async (event) => {
      if (event.type === "approval.requested") await post(`/api/runs/${run.id}/stop`);
    });
    // The run is over. A listener that stops itself on the last message is given that message after subscribe
    // has come back, so it has what it stops itself with.
    const heard: string[] = [];
    await new Promise<void>((resolve) => {
      const stop = manager.subscribe(run.id, (message) => {
        heard.push(message.type);
        stop();
        resolve();
      });
      expect(heard).toEqual([]);
    });
    expect(heard).toEqual(["end"]);
    // One who stopped listening before the message came is told nothing.
    const late: string[] = [];
    manager.subscribe(run.id, (message) => late.push(message.type))();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(late).toEqual([]);
  });

  it("starts a run again as a new run, with what the first was given", async () => {
    const { manager, post, shop, dataDir } = await boot(() => new ScriptedProvider(shopScript()));
    const request = { source: "folder", folder: shop, title: "Add discount codes", body: "SAVE10 takes 10% off.", testCommand: "node --test", maxModelCalls: 40 };
    const run = (await (await post("/api/runs", request)).json()) as RunSummary;
    await follow(manager, run.id, async (event) => {
      if (event.type === "approval.requested") await post(`/api/runs/${run.id}/stop`);
    });

    const again = await post(`/api/runs/${run.id}/again`);
    expect(again.status).toBe(201);
    const second = (await again.json()) as RunSummary;
    expect(second.id).not.toBe(run.id);
    expect(second).toMatchObject({ title: "Add discount codes", source: `copy of ${shop}`, live: true });
    const events = await follow(manager, second.id, async (event) => {
      if (event.type === "approval.requested") await post(`/api/runs/${second.id}/approval`, { approved: true });
    });
    expect(events.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    expect(events[0]).toMatchObject({ type: "run.started", request: { title: "Add discount codes", body: "SAVE10 takes 10% off." }, limits: { maxModelCalls: 40 } });
    expect(ofType(events, "command.ran")[0]?.command).toBe("node --test");
    // The first run is as it was, and its folder is its own.
    expect((await manager.summary(run.id)).status).toBe("failed");
    expect(await readFile(path.join(dataDir, "runs", run.id, "workspace", "src/cart.js"), "utf8")).toBe(CART);
    const kept = JSON.parse(await readFile(path.join(dataDir, "runs", second.id, "meta.json"), "utf8")) as { request: unknown };
    expect(kept.request).toEqual(request);
  });

  it("works out what an older run was started with from its log, when that was not kept", async () => {
    const { manager, post, shop, dataDir } = await boot(() => new ScriptedProvider(shopScript()));
    const older = async (maxModelCalls: number): Promise<{ run: RunSummary; first: RunEvent[] }> => {
      const run = (await (await post("/api/runs", { source: "folder", folder: shop, title: "Add discount codes", testCommand: "node --test", maxModelCalls })).json()) as RunSummary;
      const first = await follow(manager, run.id, async (event) => {
        if (event.type === "approval.requested") await post(`/api/runs/${run.id}/approval`, { approved: true });
      });
      // It ran out of model calls, as a run from before this version could have.
      expect(first.at(-1)).toMatchObject({ type: "run.finished", status: "failed", reason: `budget: reached the limit of ${maxModelCalls} model calls` });
      const metaFile = path.join(dataDir, "runs", run.id, "meta.json");
      const { request: _dropped, ...kept } = JSON.parse(await readFile(metaFile, "utf8")) as Record<string, unknown>;
      await writeFile(metaFile, JSON.stringify(kept));
      return { run, first };
    };

    // This one had run its tests, so the log shows the command and where the tests live.
    const { run, first } = await older(10);
    const stoodAt = await manager.summary(run.id);
    expect(stoodAt).toMatchObject({ canContinue: true, canRestart: false, cause: { kind: "budget", limit: "calls" } });
    // What cannot be done is said in the summary, in words the page can show beside the key that is there.
    expect(stoodAt.whyNotContinue).toBeUndefined();
    expect(stoodAt.whyNotRestart).toBe("To start this run over, use New run: it was started before the app kept what a run is started with.");
    manager["options"].provider = () => new ScriptedProvider(shopScript()).resumeAfter(first);
    expect((await post(`/api/runs/${run.id}/continue`)).status).toBe(200);
    const events = await follow(manager, run.id);
    expect(events.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    expect(ofType(events, "run.resumed")[0]?.limits.maxModelCalls).toBe(20);
    expect(ofType(events, "command.ran")).toHaveLength(1);

    // This one stopped before its tests ever ran: nothing says how to run them, so it is not guessed.
    manager["options"].provider = () => new ScriptedProvider(shopScript());
    const early = await older(8);
    const stuck = await manager.summary(early.run.id);
    expect(stuck).toMatchObject({ canContinue: false, canRestart: false });
    const refused = await post(`/api/runs/${early.run.id}/continue`);
    expect(refused.status).toBe(409);
    const why = ((await refused.json()) as { error: string }).error;
    expect(why).toContain("stopped before it had run them");
    const over = await post(`/api/runs/${early.run.id}/again`);
    expect(over.status).toBe(409);
    // The summary gives the same reasons the two refusals do, so the page never has to ask to find out.
    expect(stuck.whyNotContinue).toBe(why);
    expect(stuck.whyNotRestart).toBe(((await over.json()) as { error: string }).error);
  });

  it("says why a run cannot be continued", async () => {
    const { manager, post, summary } = await boot();
    const error = async (response: Response): Promise<string> => ((await response.json()) as { error: string }).error;

    const sentBack = (await (await post("/api/runs", { source: "demo" })).json()) as RunSummary;
    await follow(manager, sentBack.id, async (event) => {
      if (event.type === "approval.requested") await post(`/api/runs/${sentBack.id}/approval`, { approved: false, note: "Too wide." });
    });
    const back = await summary(sentBack.id);
    expect(back).toMatchObject({ status: "rejected", canContinue: false, canRestart: true, whyNotContinue: "This run ended when its plan was sent back. Start it again for a new plan." });
    expect(back.whyNotRestart).toBeUndefined();
    const refused = await post(`/api/runs/${sentBack.id}/continue`);
    expect(refused.status).toBe(409);
    expect(await error(refused)).toBe("This run ended when its plan was sent back. Start it again for a new plan.");

    const log = (await manager.events(sentBack.id)).map((e) => JSON.stringify(e)).join("\n");
    const imported = (await (await post("/api/import", { log, label: "from a runner" })).json()) as RunSummary;
    expect(imported).toMatchObject({ canContinue: false, canRestart: false, whyNotRestart: "Nothing here says what this run was started with, so it cannot be started over from here." });
    expect(await error(await post(`/api/runs/${imported.id}/continue`))).toBe("This run ended when its plan was sent back. Start it again for a new plan.");
    const again = await post(`/api/runs/${imported.id}/again`);
    expect(again.status).toBe(409);
    expect(await error(again)).toBe("Nothing here says what this run was started with, so it cannot be started over from here.");
    expect((await post("/api/runs/no-such-run/continue")).status).toBe(404);

    // A run that stopped and can be picked up or started over has nothing to explain.
    const stopped = (await (await post("/api/runs", { source: "demo" })).json()) as RunSummary;
    await follow(manager, stopped.id, async (event) => {
      if (event.type === "approval.requested") await post(`/api/runs/${stopped.id}/stop`);
    });
    const both = await summary(stopped.id);
    expect(both).toMatchObject({ status: "failed", canContinue: true, canRestart: true });
    expect(both.whyNotContinue).toBeUndefined();
    expect(both.whyNotRestart).toBeUndefined();
    // One this app made before it kept how the project stood at the start is not called a run from somewhere else.
    await rm(path.join(manager["options"].dataDir, "runs", stopped.id, "before.json"));
    expect(await summary(stopped.id)).toMatchObject({
      canContinue: false,
      canRestart: true,
      whyNotContinue: "This run was kept before the app could pick a run up where it stopped. It can be read here, and not continued.",
    });
    expect(await error(await post(`/api/runs/${stopped.id}/continue`))).toBe("This run was kept before the app could pick a run up where it stopped. It can be read here, and not continued.");
    // Like every other change, it needs the page's token.
    expect((await fetch(`${server?.url}/api/runs/${sentBack.id}/again`, { method: "POST", body: "{}" })).status).toBe(403);
  });
});

describe("a run that was going when the app stopped", () => {
  const request = (shop: string) => ({ source: "folder" as const, folder: shop, title: "Add discount codes", testCommand: "node --test" });
  const settle = async (check: () => Promise<boolean>): Promise<void> => {
    for (let tries = 0; tries < 400 && !(await check()); tries++) await new Promise((r) => setTimeout(r, 5));
  };

  it("is picked up when the app starts again, and only then", async () => {
    const { dataDir, shop } = await folders();
    // The first app: the run gets as far as the developers, and the app stops under it.
    const first = manage(dataDir, () => hanging(() => new ScriptedProvider(shopScript()), (kind) => kind === "change_set"));
    const run = await first.start(request(shop));
    void follow(first, run.id, (event) => {
      if (event.type === "approval.requested") first.approve(run.id, { approved: true });
    });
    const file = path.join(dataDir, "runs", run.id, "events.jsonl");
    await settle(async () => readJsonl(file).some((e) => e.type === "agent.called" && e.kind === "change_set"));
    const cut = readJsonl(file);
    expect(await stat(path.join(dataDir, "runs", run.id, "going")).then(() => true, () => false)).toBe(true);

    // The second app finds it, and the team goes on from the log.
    const second = manage(dataDir, () => new ScriptedProvider(shopScript()).resumeAfter(readJsonl(file)));
    expect(await second.summary(run.id)).toMatchObject({ status: "interrupted", live: false, canContinue: true });
    expect(await second.recover()).toEqual([run.id]);
    const events = await follow(second, run.id);
    expect(events.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    expect(events.slice(0, cut.length)).toEqual(cut);
    expect(events[cut.length]).toMatchObject({ type: "run.resumed", by: "restart" });
    expect(ofType(events, "approval.requested")).toHaveLength(1);
    expect(ofType(events, "artifact.accepted").filter((e) => e.kind === "architecture")).toHaveLength(1);
    expect(await readFile(path.join(dataDir, "runs", run.id, "workspace", "src/cart.js"), "utf8")).toContain("applyDiscount");
    // It finished, so there is nothing for the next start to find.
    expect(await manage(dataDir).recover()).toEqual([]);
  });

  it("is left for a person when picking it up got no reply the last time", async () => {
    const { dataDir, shop } = await folders();
    const stuck = (): ModelProvider => hanging(() => new ScriptedProvider(shopScript()), (kind) => kind === "change_set");
    const first = manage(dataDir, stuck);
    const run = await first.start(request(shop));
    void follow(first, run.id, (event) => {
      if (event.type === "approval.requested") first.approve(run.id, { approved: true });
    });
    const file = path.join(dataDir, "runs", run.id, "events.jsonl");
    const calls = (): number => ofType(readJsonl(file), "agent.called").filter((e) => e.kind === "change_set").length;
    await settle(async () => calls() === 1);

    // Picked up once: the call is made again, and again nothing comes back before the app stops.
    const second = manage(dataDir, stuck);
    expect(await second.recover()).toEqual([run.id]);
    await settle(async () => calls() === 2);

    // The next start leaves it alone. A person can still continue it.
    const third = manage(dataDir, () => new ScriptedProvider(shopScript()).resumeAfter(readJsonl(file)));
    expect(await third.recover()).toEqual([]);
    expect(await third.summary(run.id)).toMatchObject({ status: "interrupted", canContinue: true });
    await third.continue(run.id);
    expect((await follow(third, run.id)).at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
  });

  it("is not picked up when it had stopped long before: only a run the app stopped under", async () => {
    const { dataDir, shop } = await folders();
    const first = manage(dataDir, () => hanging(() => new ScriptedProvider(shopScript()), (kind) => kind === "task_plan"));
    const run = await first.start(request(shop));
    const file = path.join(dataDir, "runs", run.id, "events.jsonl");
    await settle(async () => readJsonl(file).some((e) => e.type === "agent.called" && e.kind === "task_plan"));
    // A run from before the app kept this mark has none.
    await unlink(path.join(dataDir, "runs", run.id, "going"));
    const second = manage(dataDir, () => new ScriptedProvider(shopScript()));
    expect(await second.recover()).toEqual([]);
    expect(await second.summary(run.id)).toMatchObject({ status: "interrupted", canContinue: true });
  });

  it("goes on within what is left of the day", async () => {
    const { dataDir, shop } = await folders();
    const first = manage(dataDir, () => hanging(() => new ScriptedProvider(shopScript()), (kind) => kind === "change_set"));
    const run = await first.start(request(shop));
    void follow(first, run.id, (event) => {
      if (event.type === "approval.requested") first.approve(run.id, { approved: true });
    });
    const file = path.join(dataDir, "runs", run.id, "events.jsonl");
    await settle(async () => readJsonl(file).some((e) => e.type === "agent.called" && e.kind === "change_set"));
    const used = ofType(readJsonl(file), "model.responded").reduce((sum, e) => sum + e.inputTokens + e.outputTokens, 0);

    // The day allows 500 tokens more than the run has used: that is all it is given.
    const tight = manage(dataDir, () => new ScriptedProvider(shopScript()).resumeAfter(readJsonl(file)), used + 500);
    await tight.continue(run.id);
    const events = await follow(tight, run.id);
    expect(ofType(events, "run.resumed")[0]?.limits.maxTokens).toBe(used + 500);
    expect(events.at(-1)).toMatchObject({ type: "run.finished", status: "failed" });
    expect(ofType(events, "run.finished").at(-1)?.cause).toEqual({ kind: "budget", limit: "tokens" });
    // With the day used up, it cannot go on until there is more.
    await expect(tight.continue(run.id)).rejects.toMatchObject({ status: 429 });
  });
});
