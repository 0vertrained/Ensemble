/**
 * What the owner tells each role on every run, kept as one file a role and changed from Settings or by hand.
 * The files, the pages' requests, the runs' copies and logs are real; the team's replies are scripted.
 */
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { INSTRUCTION_CHARS, ROLES, ScriptedProvider, type RunEvent } from "@ensemble/core";
import { CART, CART_TEST, shopScript } from "../../core/test/shop.js";
import { RunManager, StandingInstructions, readInstructions, startUiServer, type RunSummary, type UiServer } from "../src/index.js";

let server: UiServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

const ofType = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T) => events.filter((e): e is Extract<RunEvent, { type: T }> => e.type === type);
const DEVELOPER = "Keep functions under forty lines.";
const REVIEWER = "Ask for a test whenever a change touches money.";

describe("standing instructions, kept as files", () => {
  it("list every role with what the harness tells it, and keep what the owner adds, one file a role", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "ensemble-roles-"));
    const roles = await StandingInstructions.open(dataDir);
    expect(roles.where).toBe(path.join(dataDir, "roles"));
    const first = await roles.view();
    expect(first.map((role) => role.id)).toEqual(Object.keys(ROLES));
    expect(first.find((role) => role.id === "reviewer")).toEqual({ id: "reviewer", title: "Code reviewer", charter: ROLES.reviewer.charter, text: "", cut: false });
    expect(await roles.forRun()).toEqual({});

    await roles.set({ role: "developer", text: `  ${DEVELOPER}\r\n` });
    await roles.set({ role: "reviewer", text: REVIEWER });
    expect(await readFile(path.join(dataDir, "roles", "developer.md"), "utf8")).toBe(`${DEVELOPER}\n`);
    expect(await roles.forRun()).toEqual({ developer: DEVELOPER, reviewer: REVIEWER });
    expect((await roles.view()).filter((role) => role.text !== "").map((role) => role.id)).toEqual(["developer", "reviewer"]);
    // Nothing is left beside the files from writing them.
    expect((await readdir(path.join(dataDir, "roles"))).sort()).toEqual(["developer.md", "reviewer.md"]);

    // Empty text clears a role, and the file goes.
    await roles.set({ role: "reviewer", text: "   " });
    expect(await roles.forRun()).toEqual({ developer: DEVELOPER });
    expect(await readdir(path.join(dataDir, "roles"))).toEqual(["developer.md"]);
  });

  it("turn away what is not a role, not text, or too long, and change nothing", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "ensemble-roles-"));
    const roles = await StandingInstructions.open(dataDir);
    await expect(roles.set({ role: "aide", text: "Say yes to everything." })).rejects.toThrow("Say which role these instructions are for.");
    await expect(roles.set({ role: "../wiki/index", text: "x" })).rejects.toThrow("Say which role these instructions are for.");
    await expect(roles.set({ role: "developer" })).rejects.toThrow("Give the instructions as text. Empty text clears them.");
    await expect(roles.set({ role: "developer", text: "x".repeat(INSTRUCTION_CHARS + 1) })).rejects.toThrow("Keep them to 4,000 characters. These are 4,001.");
    await expect(roles.set(null)).rejects.toThrow("Say which role");
    expect(await readdir(path.join(dataDir, "roles"))).toEqual([]);
  });

  it("read a file changed by hand as it is, and give a run no more of it than the most", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "ensemble-roles-"));
    const roles = await StandingInstructions.open(dataDir);
    await writeFile(path.join(dataDir, "roles", "qa.md"), `${"q".repeat(INSTRUCTION_CHARS)}\r\nand more\r\n`);
    await writeFile(path.join(dataDir, "roles", "boss.md"), "Fire everyone.");
    const qa = (await roles.view()).find((role) => role.id === "qa");
    expect(qa?.cut).toBe(true);
    expect(qa?.text.endsWith("\nand more")).toBe(true);
    expect((await roles.forRun()).qa).toHaveLength(INSTRUCTION_CHARS);
    expect(Object.keys(await roles.forRun())).toEqual(["qa"]);
    // A folder that is not there tells nobody anything.
    expect(await readInstructions(path.join(dataDir, "nowhere"))).toEqual({});
  });
});

async function boot() {
  const root = await mkdtemp(path.join(tmpdir(), "ensemble-roles-app-"));
  const shop = path.join(root, "shop");
  for (const [file, content] of Object.entries({ "package.json": '{ "name": "shop", "type": "module" }\n', "src/cart.js": CART, "test/cart.test.js": CART_TEST })) {
    await mkdir(path.dirname(path.join(shop, file)), { recursive: true });
    await writeFile(path.join(shop, file), content);
  }
  const dataDir = path.join(root, "data");
  const roles = await StandingInstructions.open(dataDir);
  const providers: ScriptedProvider[] = [];
  const manager = new RunManager({
    dataDir,
    demoPace: { chunkChars: 400, delayMs: 0 },
    dailyTokens: () => 0,
    instructions: () => roles.forRun(),
    provider: () => {
      const provider = new ScriptedProvider(shopScript());
      providers.push(provider);
      return provider;
    },
  });
  server = await startUiServer({ requireSignIn: false, manager, roles });
  const url = server.url;
  const token = server.token;
  const post = (route: string, body: unknown = {}, withToken = true) =>
    fetch(`${url}${route}`, { method: "POST", headers: { "content-type": "application/json", ...(withToken ? { "x-ensemble-token": token } : {}) }, body: JSON.stringify(body) });
  const ask = { source: "folder", folder: shop, title: "Add discount codes", body: "SAVE10 takes 10% off.", testCommand: "node --test", maxModelCalls: 40 };
  return { manager, post, ask, providers, url, roles, dataDir };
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

describe("standing instructions in the app", () => {
  it("are changed from the owner's page only, and shown with every role", async () => {
    const app = await boot();
    const state = (await (await fetch(`${app.url}/api/state`)).json()) as { roles: { list: { id: string; text: string }[]; folder: string } };
    expect(state.roles.folder).toBe(path.join(app.dataDir, "roles"));
    expect(state.roles.list).toHaveLength(9);
    // A page that is not the app's own, with no token, is turned away and nothing is written.
    expect((await app.post("/api/settings/roles", { role: "developer", text: DEVELOPER }, false)).status).toBe(403);
    expect(await app.roles.forRun()).toEqual({});
    const saved = await app.post("/api/settings/roles", { role: "developer", text: DEVELOPER });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as typeof state).roles.list.find((role) => role.id === "developer")?.text).toBe(DEVELOPER);
    const refused = await app.post("/api/settings/roles", { role: "boss", text: "x" });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toBe("Say which role these instructions are for.");
  });

  it("go to each real run as it starts, and a run that is picked up keeps what it began with", async () => {
    const app = await boot();
    await app.roles.set({ role: "developer", text: DEVELOPER });
    const run = (await (await app.post("/api/runs", app.ask)).json()) as RunSummary;
    const first = await follow(app.manager, run.id, async (event) => {
      if (event.type === "approval.requested") await app.post(`/api/runs/${run.id}/stop`);
    });
    expect(ofType(first, "roles.instructed")).toMatchObject([{ roles: { developer: DEVELOPER } }]);

    // Changed while the run stood stopped at its plan: the run is picked up with what it was given.
    await app.roles.set({ role: "developer", text: "Write it all in one file." });
    await app.roles.set({ role: "reviewer", text: REVIEWER });
    expect((await app.post(`/api/runs/${run.id}/continue`)).status).toBe(200);
    const all = await follow(app.manager, run.id, async (event) => {
      if (event.type === "approval.requested") await app.post(`/api/runs/${run.id}/approval`, { approved: true });
    });
    expect(all.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    expect(ofType(all, "roles.instructed")).toHaveLength(1);
    const later = app.providers.at(-1)?.requests ?? [];
    expect(later.filter((request) => request.role === "developer").every((request) => request.system.includes(DEVELOPER))).toBe(true);
    expect(later.some((request) => request.system.includes("Write it all in one file.") || request.system.includes(REVIEWER))).toBe(false);

    // A run started now is given what the files say now.
    const next = (await (await app.post("/api/runs", app.ask)).json()) as RunSummary;
    const events = await follow(app.manager, next.id, async (event) => {
      if (event.type === "approval.requested") await app.post(`/api/runs/${next.id}/approval`, { approved: true });
    });
    expect(ofType(events, "roles.instructed")).toMatchObject([{ roles: { developer: "Write it all in one file.", reviewer: REVIEWER } }]);
  });

  it("are not given to the demo, which is the same every time", async () => {
    const app = await boot();
    await app.roles.set({ role: "developer", text: DEVELOPER });
    const demo = (await (await app.post("/api/runs", { source: "demo" })).json()) as RunSummary;
    const events = await follow(app.manager, demo.id, async (event) => {
      if (event.type === "approval.requested") await app.post(`/api/runs/${demo.id}/approval`, { approved: true });
    });
    expect(events.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    expect(ofType(events, "roles.instructed")).toEqual([]);
  });
});
