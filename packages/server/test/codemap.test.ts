/**
 * A run in the app looks for code by what it means as well as by its words, with the embedder the app was
 * given: the one its wiki is searched with. The team's replies are scripted. The map of the code, the search
 * and the log are real, and the embedder is one that says a passage about shipping is what was asked for.
 */
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ScriptedProvider, type Embedder, type RunEvent, type ScriptedReply } from "@ensemble/core";
import { CART, CART_TEST, shopScript } from "../../core/test/shop.js";
import { RunManager, startUiServer, type RunSummary, type UiServer } from "../src/index.js";

let server: UiServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

const ofType = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T) => events.filter((e): e is Extract<RunEvent, { type: T }> => e.type === type);

/** A shop with enough in it that a question about a cart is answered by more passages than one screen holds. */
const SHOP: Record<string, string> = {
  "package.json": '{ "name": "shop", "type": "module" }\n',
  "src/cart.js": CART,
  "test/cart.test.js": CART_TEST,
  "src/basket.js": "export function addItem(cart, item) {\n  return [...cart, item];\n}\n",
  "src/tax.js": "export function taxOf(cart) {\n  return cart.length;\n}\n",
  "src/shipping.js": "export function shippingFor(cart) {\n  return cart.length > 3 ? 0 : 500;\n}\n",
  "src/stock.js": "export function inStock(item) {\n  return item.left > 0;\n}\n",
  "src/receipt.js": "export function receiptOf(cart) {\n  return cart.map((item) => item.name).join(', ');\n}\n",
};

/** An embedder that finds one word's passages to be what any question means, and keeps what it was asked. */
function embedderFor(word: string): { embedder: Embedder; asked: { texts: string[]; as: string }[] } {
  const asked: { texts: string[]; as: string }[] = [];
  const embedder: Embedder = {
    model: "test-embed",
    embed: async (texts, as) => {
      asked.push({ texts, as });
      return texts.map((text) => (as === "question" || text.includes(word) ? [1, 0, 0] : [0, 1, 0]));
    },
  };
  return { embedder, asked };
}

async function boot(embedder: Embedder | undefined, script: Record<string, ScriptedReply[]>) {
  const root = await mkdtemp(path.join(tmpdir(), "ensemble-codemap-"));
  const shop = path.join(root, "shop");
  for (const [file, content] of Object.entries(SHOP)) {
    await mkdir(path.dirname(path.join(shop, file)), { recursive: true });
    await writeFile(path.join(shop, file), content);
  }
  let provider: ScriptedProvider | undefined;
  const manager = new RunManager({
    dataDir: path.join(root, "data"),
    demoPace: { chunkChars: 400, delayMs: 0 },
    dailyTokens: () => 0,
    provider: () => (provider = new ScriptedProvider(script)),
    ...(embedder === undefined ? {} : { embedder }),
  });
  server = await startUiServer({ requireSignIn: false, manager });
  const url = server.url;
  const token = server.token;
  const post = (route: string, body: unknown = {}) => fetch(`${url}${route}`, { method: "POST", headers: { "content-type": "application/json", "x-ensemble-token": token }, body: JSON.stringify(body) });
  return { manager, shop, post, provider: () => provider };
}

/** Follow a run to its end, approving its plan when it asks. */
async function run(app: Awaited<ReturnType<typeof boot>>): Promise<RunEvent[]> {
  const started = await app.post("/api/runs", { source: "folder", folder: app.shop, title: "Add discount codes", body: "SAVE10 takes 10% off.", testCommand: "node --test", maxModelCalls: 40 });
  expect(started.status).toBe(201);
  const { id } = (await started.json()) as RunSummary;
  const seen = new Set<number>();
  const acting: Promise<unknown>[] = [];
  const hear = (event: RunEvent): void => {
    if (seen.has(event.seq)) return;
    seen.add(event.seq);
    if (event.type === "approval.requested") acting.push(new Promise((resolve) => setTimeout(resolve, 0)).then(() => app.post(`/api/runs/${id}/approval`, { approved: true })));
  };
  await new Promise<void>((resolve) => {
    const stop = app.manager.subscribe(id, (message) => {
      if (message.type === "event") hear(message.event);
      if (message.type === "end") {
        stop();
        resolve();
      }
    });
    void app.manager.events(id).then((past) => past.forEach(hear));
  });
  await Promise.all(acting);
  return app.manager.events(id);
}

const QUESTION = "add up the items of a cart";
const script = () => ({ ...shopScript(), architecture: [{ use_tools: [{ tool: "find_code", query: QUESTION }] }, ...(shopScript()["architecture"] ?? []).slice(1)] });
/** What the architect was shown after it asked. */
const shown = (app: Awaited<ReturnType<typeof boot>>): string => app.provider()?.requests.filter((request) => request.kind === "architecture")[1]?.prompt ?? "";

describe("a run's search of the code, in the app", () => {
  it("is put in order by meaning with the embedder the app has, and says so to the role that asked", async () => {
    const { embedder, asked } = embedderFor("shipping");
    const app = await boot(embedder, script());
    const events = await run(app);
    expect(events.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    expect(ofType(events, "tool.used").filter((event) => event.tool === "find_code")).toMatchObject([{ agent: "architect", target: QUESTION, ok: true }]);

    // The question was embedded as a question, and what answered it by words as passages: each of them once.
    expect(asked.filter((one) => one.as === "question").map((one) => one.texts)).toEqual([[QUESTION]]);
    const passages = asked.filter((one) => one.as === "passage").flatMap((one) => one.texts);
    expect(passages.length).toBeGreaterThanOrEqual(6);
    expect(new Set(passages).size).toBe(passages.length);
    expect(passages.some((text) => text.startsWith("src/shipping.js\n"))).toBe(true);

    // The passage the embedder took to be meant stands first, and the architect is told how each was found.
    const prompt = shown(app);
    const first = prompt.indexOf("src/shipping.js, lines 1-3: shippingFor (found by its words and its meaning)");
    expect(first).toBeGreaterThan(-1);
    expect(prompt.indexOf("(found by its words)")).toBeGreaterThan(first);
  });

  it("goes by words alone where the app has no embedder", async () => {
    const app = await boot(undefined, script());
    const events = await run(app);
    expect(events.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    const prompt = shown(app);
    expect(prompt).toContain("(found by its words)");
    expect(prompt).not.toContain("its meaning)");
    // By words, the function that adds an item to a cart answers the question best.
    expect(prompt.indexOf("src/basket.js, lines 1-3: addItem")).toBeGreaterThan(-1);
  });

  it("goes on by words when the embedder fails, and does not ask it again in that run", async () => {
    let asked = 0;
    const failing: Embedder = {
      model: "test-embed",
      embed: async () => {
        asked += 1;
        throw new Error("The model service has no embedding model called test-embed.");
      },
    };
    const twice = { ...script(), architecture: [{ use_tools: [{ tool: "find_code", query: QUESTION }] }, { use_tools: [{ tool: "find_code", query: "what a cart costs to ship" }] }, ...(shopScript()["architecture"] ?? []).slice(1)] };
    const app = await boot(failing, twice);
    const events = await run(app);
    expect(events.at(-1)).toMatchObject({ type: "run.finished", status: "succeeded" });
    expect(ofType(events, "tool.used").filter((event) => event.tool === "find_code").map((event) => event.ok)).toEqual([true, true]);
    expect(asked).toBe(1);
    expect(shown(app)).toContain("(found by its words)");
  });
});
