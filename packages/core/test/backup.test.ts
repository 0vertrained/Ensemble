import { describe, expect, it } from "vitest";
import {
  AgentRunner,
  BackedProvider,
  BudgetTracker,
  MemoryEventStore,
  Recorder,
  type AgentCall,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ModelSwitch,
  chatTurn,
} from "../src/index.js";

const request: ModelRequest = { role: "developer", agent: "developer-1", model: "first", kind: "change_set", system: "s", prompt: "p" };

/** A model service that answers with the name of the model it was asked for, or fails for the models it is told to. */
function service(name: string, failing: Record<string, string> = {}) {
  const asked: string[] = [];
  const provider: ModelProvider = {
    name,
    complete(given: ModelRequest): Promise<ModelResponse> {
      asked.push(given.model);
      const failure = failing[given.model];
      if (failure !== undefined) {
        given.onText?.("half a re");
        return Promise.reject(new Error(failure));
      }
      given.onText?.(`from ${given.model}`);
      return Promise.resolve({ text: `from ${given.model} on ${name}`, inputTokens: 10, outputTokens: 5 });
    },
  };
  return { provider, asked, failing };
}

describe("BackedProvider", () => {
  const clock = () => {
    let now = 1_000_000;
    return { now: () => now, pass: (ms: number) => (now += ms) };
  };

  it("leaves a reply alone when the model that was asked answers", async () => {
    const inner = service("s");
    const switches: ModelSwitch[] = [];
    const backed = new BackedProvider(inner.provider, { backups: () => ["second"] });

    const reply = await backed.complete({ ...request, onSwitch: (change) => switches.push(change) });

    // No model on the reply: it is from the one that was asked.
    expect(reply).toEqual({ text: "from first on s", inputTokens: 10, outputTokens: 5 });
    expect(inner.asked).toEqual(["first"]);
    expect(switches).toEqual([]);
  });

  it("turns to the backup when the model does not answer, and says which model wrote the reply", async () => {
    const inner = service("s", { first: "Ollama request failed after 3 attempts (HTTP 503: overloaded)" });
    const switches: ModelSwitch[] = [];
    const told: string[] = [];
    const backed = new BackedProvider(inner.provider, { backups: () => ["second", "third"] });

    const reply = await backed.complete({ ...request, onText: (chunk) => told.push(chunk), onRestart: () => told.push("<withdrawn>"), onSwitch: (change) => switches.push(change) });

    expect(reply).toEqual({ text: "from second on s", inputTokens: 10, outputTokens: 5, model: "second" });
    expect(inner.asked).toEqual(["first", "second"]);
    expect(switches).toEqual([{ from: "first", to: "second", why: "Ollama request failed after 3 attempts (HTTP 503: overloaded)" }]);
    // What the first model had written is withdrawn before the backup starts.
    expect(told).toEqual(["half a re", "<withdrawn>", "from second"]);
  });

  it("leaves a model that failed alone for a while, and then asks it again", async () => {
    const inner = service("s", { first: "down" });
    const time = clock();
    const switches: ModelSwitch[] = [];
    const backed = new BackedProvider(inner.provider, { backups: () => ["second"], restMs: 60_000, now: time.now });
    const ask = () => backed.complete({ ...request, onSwitch: (change) => switches.push(change) });

    await ask();
    time.pass(59_000);
    // Still resting: the call goes straight to the backup, and the first model's service is not kept waiting on.
    expect((await ask()).model).toBe("second");
    expect(inner.asked).toEqual(["first", "second", "second"]);
    // Only a model giving way is a switch. Using the backup while the first one rests is not a second one.
    expect(switches).toHaveLength(1);

    time.pass(2_000);
    delete inner.failing["first"];
    const back = await ask();
    expect(back.model).toBeUndefined();
    expect(inner.asked).toEqual(["first", "second", "second", "first"]);
  });

  it("goes down the line when the backup fails too, and says what each one said when none answers", async () => {
    const inner = service("s", { first: "first is down", second: "second is down" });
    const switches: ModelSwitch[] = [];
    const reply = await new BackedProvider(inner.provider, { backups: () => ["second", "third"] }).complete({ ...request, onSwitch: (change) => switches.push(change) });
    expect(reply.model).toBe("third");
    expect(switches.map((change) => `${change.from}>${change.to}`)).toEqual(["first>second", "second>third"]);

    const none = service("s", { first: "first is down", second: "second is down", third: "third is down" });
    await expect(new BackedProvider(none.provider, { backups: () => ["second", "third"] }).complete(request)).rejects.toThrow(
      "first is down. The backups did not answer either: second is down; third is down",
    );
    await expect(new BackedProvider(none.provider, { backups: () => ["second"] }).complete(request)).rejects.toThrow("first is down. The backup did not answer either: second is down");
  });

  it("asks every model again when all of them are resting, rather than none", async () => {
    const inner = service("s", { first: "down", second: "down" });
    const time = clock();
    const backed = new BackedProvider(inner.provider, { backups: () => ["second"], restMs: 60_000, now: time.now });
    await expect(backed.complete(request)).rejects.toThrow(/down/);

    delete inner.failing["second"];
    expect((await backed.complete(request)).model).toBe("second");
    expect(inner.asked).toEqual(["first", "second", "first", "second"]);
  });

  it("fails as it always did when there is no backup, or the backup is the model itself", async () => {
    const inner = service("s", { first: "down" });
    await expect(new BackedProvider(inner.provider, { backups: () => [] }).complete(request)).rejects.toThrow(/^down$/);
    await expect(new BackedProvider(inner.provider, { backups: () => ["first"] }).complete(request)).rejects.toThrow(/^down$/);
    expect(inner.asked).toEqual(["first", "first"]);
  });

  it("does not turn to a backup for a run that is over", async () => {
    const inner = service("s", { first: "the run ended before the reply did" });
    const ended = new AbortController();
    ended.abort();
    const switches: ModelSwitch[] = [];

    await expect(new BackedProvider(inner.provider, { backups: () => ["second"] }).complete({ ...request, signal: ended.signal, onSwitch: (change) => switches.push(change) })).rejects.toThrow(/the run ended/);
    expect(inner.asked).toEqual(["first"]);
    expect(switches).toEqual([]);
  });

  it("reads the backups at each call, so a change in Settings takes hold in a run that is going", async () => {
    const inner = service("s", { first: "down" });
    let backups: string[] = [];
    const backed = new BackedProvider(inner.provider, { backups: () => backups, restMs: 0 });
    await expect(backed.complete(request)).rejects.toThrow(/down/);
    backups = ["second"];
    expect((await backed.complete(request)).model).toBe("second");
  });
});

describe("a run whose model gives way", () => {
  it("keeps the switch in its log, and prices the reply as the model that wrote it", async () => {
    const review = JSON.stringify({ verdict: "approve", findings: [] });
    const inner: ModelProvider = {
      name: "s",
      complete: (given) => (given.model === "strong-one" ? Promise.reject(new Error("strong-one is overloaded")) : Promise.resolve({ text: review, inputTokens: 1000, outputTokens: 1000 })),
    };
    const store = new MemoryEventStore();
    const runner = new AgentRunner({
      provider: new BackedProvider(inner, { backups: () => ["backup-one"] }),
      recorder: new Recorder("run-1", store, () => new Date(0)),
      budget: new BudgetTracker({ maxCostUsd: 1, maxModelCalls: 5, maxTokens: 1_000_000 }),
      models: { fast: "fast-one", strong: "strong-one" },
      pricing: { "strong-one": { inputPerMTok: 100, outputPerMTok: 100 }, "backup-one": { inputPerMTok: 1, outputPerMTok: 2 } },
      schemaRetries: 0,
      lookups: 0,
    });
    const call: AgentCall<"review"> = { role: "reviewer", agent: "reviewer", kind: "review", instructions: "Review it.", context: [] };

    await runner.produce(call);

    const events = store.read();
    expect(events.find((event) => event.type === "model.switched")).toMatchObject({ role: "reviewer", agent: "reviewer", kind: "review", from: "strong-one", to: "backup-one", why: "strong-one is overloaded" });
    // 1,000 tokens each way at the backup's price, not the price of the model that never answered.
    expect(events.find((event) => event.type === "model.responded")).toMatchObject({ model: "backup-one", costUsd: 0.003 });
    expect(events.findIndex((event) => event.type === "model.switched")).toBeLessThan(events.findIndex((event) => event.type === "model.responded"));
  });
});

describe("a conversation whose model gives way", () => {
  it("is told which model wrote the aide's reply", async () => {
    const inner: ModelProvider = {
      name: "s",
      complete: (given) => (given.model === "first" ? Promise.reject(new Error("first is down")) : Promise.resolve({ text: "Here I am.", inputTokens: 10, outputTokens: 4 })),
    };
    const wrote: string[] = [];

    const result = await chatTurn({ provider: new BackedProvider(inner, { backups: () => ["second"] }), model: "first", history: [{ from: "you", text: "Are you there?" }], tools: [], onCall: (usage) => wrote.push(usage.model) });

    expect(result.text).toBe("Here I am.");
    expect(wrote).toEqual(["second"]);
  });
});
