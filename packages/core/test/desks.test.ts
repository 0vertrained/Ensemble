import { access } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  CommandTools,
  Desk,
  MemoryEventStore,
  ScriptedProvider,
  Still,
  projectRun,
  renderChange,
  resolveChange,
  runTeam,
  type ChangeSet,
  type RunEvent,
  type RunOptions,
  type ScriptedReply,
  type TeamConfigInput,
  type Workspace,
} from "../src/index.js";
import { approveAll, tempWorkspace } from "./helpers.js";
import { CART, CART_TEST, CART_WITH_DISCOUNT, shop, shopScript } from "./shop.js";

const there = (target: string): Promise<boolean> =>
  access(target).then(
    () => true,
    () => false,
  );
const of = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T): Extract<RunEvent, { type: T }>[] => events.filter((event): event is Extract<RunEvent, { type: T }> => event.type === type);

/** A version of the cart that breaks the test the shop already has. */
const BROKEN = `export function total(items, code) {
  return 0;
}
`;
const whole = (content: string, summary: string): ScriptedReply => ({ taskId: "T-2", summary, files: [{ path: "src/cart.js", content }] });

/** Run the team on the shop with desks in use, since the tests leave them off unless asked. */
async function runShop(
  script: Record<string, ScriptedReply[]> = {},
  config: TeamConfigInput = {},
  options: Partial<RunOptions> = {},
): Promise<{ events: RunEvent[]; status: string; provider: ScriptedProvider; workspace: Workspace }> {
  const workspace = options.workspace ?? (await shop());
  const provider = new ScriptedProvider({ ...shopScript(), ...script });
  const result = await runTeam({
    request: { title: "Add discount codes", body: "total should accept a discount code. SAVE10 takes 10% off." },
    workspace,
    provider,
    config: { developers: 2, testCommand: "node --test", models: { fast: "f", strong: "s" }, trial: true, commands: false, ...config },
    approve: approveAll,
    ...options,
  });
  return { events: result.events, status: result.status, provider, workspace };
}
const prompts = (provider: ScriptedProvider, kind: string, subject?: string): string[] => provider.requests.filter((request) => request.kind === kind && (subject === undefined || request.subject === subject)).map((request) => request.prompt);

describe("a desk", () => {
  it("is a copy of the workspace that a change can be put on and a command run at, and is thrown away", async () => {
    const workspace = await shop();
    const desk = await Desk.open(workspace, { files: [{ path: "src/cart.js", content: BROKEN }, { path: "notes/new.txt", content: "new\n" }], deletes: ["package.json"] });
    expect(desk.workspace.root).not.toBe(workspace.root);
    // The change is on the desk, and the workspace is as it was.
    expect(await desk.workspace.read("src/cart.js")).toBe(BROKEN);
    expect(await desk.workspace.read("notes/new.txt")).toBe("new\n");
    expect(await desk.workspace.read("package.json")).toBeNull();
    expect(await desk.workspace.read("test/cart.test.js")).toBe(CART_TEST);
    expect(await workspace.read("src/cart.js")).toBe(CART);
    expect(await workspace.read("package.json")).toContain("shop");
    // A command runs there as it would in the workspace, and what it writes stays there.
    const ran = await desk.run("node -e \"require('node:fs').writeFileSync('made.txt', 'x'); console.log('at the desk')\"", 30_000);
    expect(ran.exitCode).toBe(0);
    expect(ran.outputTail).toContain("at the desk");
    expect(await desk.workspace.read("made.txt")).toBe("x");
    expect(await workspace.read("made.txt")).toBeNull();

    const root = desk.workspace.root;
    await desk.dispose();
    expect(await there(root)).toBe(false);
    await desk.dispose();
    expect(await workspace.read("src/cart.js")).toBe(CART);
  });

  it("takes away what was made of a file, and nothing that is the project's own", async () => {
    const workspace = await tempWorkspace();
    await workspace.write([
      { path: ".gitignore", content: "dist/\nbuild/\nnode_modules/\n" },
      { path: "test/cart.test.ts", content: "test\n" },
      { path: "test/cart.test.data.json", content: "{}\n" },
      { path: "src/CartTest.java", content: "class CartTest {}\n" },
    ]);
    const made = ["dist/test/cart.test.js", "dist/test/cart.test.js.map", "dist/test/cart.js", "build/CartTest.class", "build/CartTest$Inner.class", "build/CartTests.class", "node_modules/a/cart.test.js"];
    await workspace.write(made.map((path) => ({ path, content: "made\n" })));
    const desk = await Desk.open(workspace, { files: [], deletes: ["test/cart.test.ts", "src/CartTest.java"] });
    try {
      await desk.clearOutputsOf([]);
      expect(await desk.workspace.read("dist/test/cart.test.js")).toBe("made\n");
      await desk.clearOutputsOf(["test/cart.test.ts", "src/CartTest.java"]);
      const left: string[] = [];
      for (const path of [...made, "test/cart.test.data.json"]) if ((await desk.workspace.read(path)) !== null) left.push(path);
      expect(left).toEqual(["dist/test/cart.js", "build/CartTests.class", "node_modules/a/cart.test.js", "test/cart.test.data.json"]);
      expect(await workspace.read("dist/test/cart.test.js")).toBe("made\n");
    } finally {
      await desk.dispose();
    }
  });

  it("leaves the harness's own folder behind when it copies", async () => {
    const workspace = await shop();
    await workspace.write([{ path: ".ensemble/events.jsonl", content: "{}\n" }]);
    const desk = await Desk.open(workspace);
    expect(await desk.workspace.read(".ensemble/events.jsonl")).toBeNull();
    expect(await desk.workspace.read("src/cart.js")).toBe(CART);
    await desk.dispose();
  });
});

describe("copies of a project, and what is written to it", () => {
  /** Work that says when it begins and ends, and ends when it is let. */
  const watched = () => {
    const log: string[] = [];
    const work = (name: string, fails = false) => {
      let end = (): void => undefined;
      const ended = new Promise<void>((resolve) => (end = resolve));
      const run = async (): Promise<string> => {
        log.push(`${name} begins`);
        await ended;
        log.push(`${name} ends`);
        if (fails) throw new Error(`${name} failed`);
        return name;
      };
      return { run, end };
    };
    return { log, work };
  };
  const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

  it("keep out of each other's way: copies are made side by side, and nothing is written while one is", async () => {
    const still = new Still();
    const { log, work } = watched();
    const [a, b, late, writes] = [work("copy a"), work("copy b"), work("late copy"), work("write")];
    const made = [still.copy(a.run), still.copy(b.run)];
    const written = still.write(writes.run);
    made.push(still.copy(late.run));
    await settled();
    expect(log).toEqual(["copy a begins", "copy b begins"]);
    a.end();
    await settled();
    expect(log.at(-1)).toBe("copy a ends");
    b.end();
    await settled();
    // What was asked for while it waited comes after it, or a project that is always being copied would never change.
    expect(log.slice(-2)).toEqual(["copy b ends", "write begins"]);
    writes.end();
    late.end();
    expect(await Promise.all([...made, written])).toEqual(["copy a", "copy b", "late copy", "write"]);
    expect(log.slice(-3)).toEqual(["write ends", "late copy begins", "late copy ends"]);
  });

  it("are not held up by one that fails, and one piece of work is written at a time", async () => {
    const still = new Still();
    const { log, work } = watched();
    const [copy, first, second, after] = [work("copy", true), work("first", true), work("second"), work("copy after")];
    for (const one of [copy, first, second, after]) one.end();
    const all = await Promise.allSettled([still.copy(copy.run), still.write(first.run), still.write(second.run), still.copy(after.run)]);
    expect(all.map((one) => one.status)).toEqual(["rejected", "rejected", "fulfilled", "fulfilled"]);
    expect(log.slice(0, 6)).toEqual(["copy begins", "copy ends", "first begins", "first ends", "second begins", "second ends"]);
    expect(log).toHaveLength(8);
    // Nothing is left waiting: the next of each goes at once.
    expect(await still.write(async () => "written")).toBe("written");
    expect(await still.copy(async () => "copied")).toBe("copied");
  });
});

describe("a command an agent runs", () => {
  const box = (desk: Pick<Workspace, "run" | "isolated">, timeoutMs = 5_000): CommandTools => new CommandTools({ desk: async () => desk, timeoutMs });
  const result = (more: Partial<Awaited<ReturnType<Workspace["run"]>>> = {}): Awaited<ReturnType<Workspace["run"]>> => ({ exitCode: 0, timedOut: false, durationMs: 5, outputTail: "", sandbox: "bubblewrap", ...more });

  it("runs only where commands are shut in a sandbox", async () => {
    let ran = 0;
    const open = { isolated: false, run: async () => (ran += 1, result()) };
    const answer = await box(open).run({ tool: "run", command: "node --test" });
    expect(answer).toEqual({ ok: false, output: "Not run: a command from an agent runs only inside a sandbox, and this machine has none. Answer from the files." });
    expect(ran).toBe(0);
  });

  it("hands back what the command printed and how it ended", async () => {
    const asked: [string, number][] = [];
    const desk = { isolated: true, run: async (command: string, timeoutMs: number) => (asked.push([command, timeoutMs]), result({ outputTail: "ok 1 - total\n# pass 1\n" })) };
    expect(await box(desk).run({ tool: "run", command: "node --test test/" })).toEqual({ ok: true, output: "ok 1 - total\n# pass 1\n[exit code 0]" });
    expect(asked).toEqual([["node --test test/", 5_000]]);
    // A failure is said, and so is a command that printed nothing, was stopped, or ran out of disk.
    const failing = { isolated: true, run: async () => result({ exitCode: 1, outputTail: "not ok 1 - total\n" }) };
    expect(await box(failing).run({ tool: "run", command: "node --test" })).toEqual({ ok: false, output: "not ok 1 - total\n[exit code 1]" });
    const silent = { isolated: true, run: async () => result() };
    expect((await box(silent).run({ tool: "run", command: "true" })).output).toBe("(it printed nothing)\n[exit code 0]");
    const slow = { isolated: true, run: async () => result({ exitCode: null, timedOut: true, outputTail: "waiting" }) };
    expect(await box(slow, 60_000).run({ tool: "run", command: "sleep 600" })).toEqual({ ok: false, output: "waiting\n[stopped after 60 seconds]" });
    const full = { isolated: true, run: async () => result({ exitCode: null, stoppedFor: "disk" as const }) };
    expect((await box(full).run({ tool: "run", command: "dd" })).output).toContain("[stopped by the harness: the disk was nearly full]");
  });

  it("keeps the end of a long output, where a failure says why", async () => {
    const desk = { isolated: true, run: async () => result({ exitCode: 1, outputTail: `${"x".repeat(20_000)}\nAssertionError: 0 !== 600\n` }) };
    const answer = await box(desk).run({ tool: "run", command: "node --test" });
    expect(answer.output.length).toBeLessThan(8_100);
    expect(answer.output.endsWith("AssertionError: 0 !== 600\n[exit code 1]")).toBe(true);
  });

  it("is told to the agent as a thing to try with, not to change files with", () => {
    const said = box({ isolated: true, run: async () => result() }).describe();
    expect(said).toContain('{"tool": "run", "command": "node --test test/"}');
    expect(said).toContain("shut in a sandbox with no network");
    expect(said).toContain("What a command writes is thrown away with the desk: to change a file, put it in your change.");
  });
});

describe("what an agent is told of the project as it was", () => {
  const ran = { exitCode: 0, timedOut: false, durationMs: 5, outputTail: "ok", sandbox: "bubblewrap" as const };
  const box = (remembers: () => boolean, reviews = false, strayed?: { files: string[]; aside: boolean }): CommandTools =>
    new CommandTools({
      timeoutMs: 1_000,
      remembers,
      ...(reviews ? { reviews: true as const } : {}),
      desk: async () => ({ isolated: true, run: async () => ran, remembers: remembers(), ...(strayed === undefined ? {} : { strayed: async () => strayed }) }),
    });
  const asks = { tool: "run" as const, command: "git stash" };

  it("is how to put the change aside, for its author and for its reviewer, and nothing where it is not there", () => {
    expect(box(() => true).describe()).toContain("It is a git repository whose last commit is the project as it was before your change: `git diff` shows what you changed, `git stash` puts it aside, and `git stash pop` brings it back. New files stay where they are, tests added to a file that was there are put aside with the rest, and what was built has to be built again.");
    expect(box(() => true, true).describe()).toContain("It is a git repository whose last commit is the project as it was before this change: to see what the code did before, put the change aside with `git stash`, run the same thing, and `git stash pop` brings it back.");
    for (const reviews of [true, false]) expect(box(() => false, reviews).describe()).not.toContain("git");
  });

  it("is taken back beside the first output where that could not be had after all, since git can fail without a word", async () => {
    let can = true;
    const tools = box(() => can);
    tools.describe();
    expect((await tools.run(asks)).output).toBe("ok\n[exit code 0]");
    can = false;
    expect((await tools.run(asks)).output).toBe("ok\n[exit code 0]\n[there is no git repository at this desk after all: git shows and puts aside nothing here]");
    // It is said of this desk alone: where another could not be made one, this may be all the same.
    const mine = new CommandTools({ timeoutMs: 1_000, remembers: () => can, desk: async () => ({ isolated: true, run: async () => ran, remembers: true }) });
    can = true;
    mine.describe();
    can = false;
    expect((await mine.run(asks)).output).toBe("ok\n[exit code 0]");
    // One who was never told of it is told nothing.
    tools.describe();
    expect((await tools.run(asks)).output).toBe("ok\n[exit code 0]");
  });

  it("comes with a word beside every output while the change is not all there, and with how to have it back where it is put aside", async () => {
    const said = async (reviews: boolean, strayed: { files: string[]; aside: boolean }): Promise<string> => (await box(() => true, reviews, strayed).run(asks)).output;
    expect(await said(true, { files: ["src/cart.js"], aside: true })).toBe("ok\n[exit code 0]\n[not as the change has it at this desk now: src/cart.js. What you run here goes by what is here, and `git stash pop` brings back what is put aside, or says which files are in its way]");
    expect(await said(false, { files: ["a", "b"], aside: false })).toBe("ok\n[exit code 0]\n[not as your change has them at this desk now: a, b. What you run here goes by what is here]");
    expect(await said(true, { files: ["a", "b", "c", "d", "e", "f", "g"], aside: false })).toContain("now: a, b, c, d, e and 2 more. What");
    // What is put aside and is of no matter to the change needs no word.
    expect(await said(true, { files: [], aside: true })).toBe("ok\n[exit code 0]");
  });
});

describe("a change that removes a file", () => {
  const base = new Map([
    ["src/cart.js", CART],
    ["src/old.js", "export const old = 1;\n"],
  ]);
  const change = (more: Partial<ChangeSet>): ChangeSet => ({ taskId: "T-1", summary: "s", files: [], edits: [], deletes: [], ...more });

  it("resolves to the files it writes and the files it takes away", () => {
    const resolved = resolveChange(change({ files: [{ path: "src/new.js", content: "export const fresh = 1;\n" }], deletes: ["src/old.js", "src/old.js"] }), base);
    expect(resolved).toEqual({ ok: true, change: { taskId: "T-1", summary: "s", files: [{ path: "src/new.js", content: "export const fresh = 1;\n" }], deletes: ["src/old.js"] } });
    // A change that removes nothing says nothing about removing.
    const plain = resolveChange(change({ files: [{ path: "src/new.js", content: "x\n" }] }), base);
    expect(plain.ok && "deletes" in plain.change).toBe(false);
  });

  it("is turned down when the file is not there, or is changed in the same breath", () => {
    const missing = resolveChange(change({ deletes: ["src/gone.js"] }), base);
    expect(missing).toEqual({ ok: false, problems: ["deletes (src/gone.js): src/gone.js does not exist, so there is nothing to remove."] });
    const both = resolveChange(change({ files: [{ path: "src/old.js", content: "x\n" }], deletes: ["src/old.js"] }), base);
    expect(both).toEqual({ ok: false, problems: ["deletes (src/old.js): src/old.js is also written or edited in this change. Remove a file or change it, not both."] });
    const edited = resolveChange(change({ edits: [{ path: "src/cart.js", find: "sum + item.price", replace: "sum + item.cost" }], deletes: ["src/cart.js"] }), base);
    expect(edited.ok).toBe(false);
  });

  it("is shown to a reviewer with what the file held", () => {
    const shown = renderChange([{ path: "src/new.js", content: "export const fresh = 1;\n" }], base, ["src/old.js", "src/never.js"]);
    expect(shown).toContain("### src/new.js\n```\nexport const fresh = 1;");
    expect(shown).toContain("### src/old.js (the file is removed)\n```diff\n");
    expect(shown).toContain("-export const old = 1;");
    expect(shown).toContain("### src/never.js (the file is removed)");
  });

  it("lands as a removal, is in the log, and reaches only files the task owns", async () => {
    const script: Record<string, ScriptedReply[]> = {
      task_plan: [
        {
          tasks: [
            { id: "T-1", title: "Discount module", description: "Create applyDiscount.", files: ["src/discount.js"], dependsOn: [], criteria: ["AC-1", "AC-2"] },
            { id: "T-2", title: "Move the cart", description: "The cart moves to src/basket.js and takes a code.", files: ["src/cart.js", "src/basket.js"], dependsOn: ["T-1"], criteria: ["AC-1", "AC-2"] },
          ],
        },
      ],
      "change_set:T-2": [
        // First it reaches for a file that is not its own, and is told so.
        { taskId: "T-2", summary: "Move the cart", files: [{ path: "src/basket.js", content: CART_WITH_DISCOUNT }], deletes: ["src/cart.js", "test/cart.test.js"] },
        { taskId: "T-2", summary: "Move the cart", files: [{ path: "src/basket.js", content: CART_WITH_DISCOUNT }], deletes: ["src/cart.js"] },
      ],
    };
    const { events, provider, workspace } = await runShop(script, { trial: false });
    expect(await workspace.read("src/cart.js")).toBeNull();
    expect(await workspace.read("src/basket.js")).toBe(CART_WITH_DISCOUNT);
    expect(await workspace.read("test/cart.test.js")).toBe(CART_TEST);
    // Told twice over: the file is another's, and it is a test, which is QA's.
    const told = of(events, "artifact.rejected").find((event) => event.kind === "change_set")?.errors ?? [];
    expect(told[0]).toBe("test/cart.test.js is not owned by T-2. Change only these files: src/cart.js, src/basket.js.");
    expect(told.every((error) => error.includes("test/cart.test.js"))).toBe(true);
    expect(of(events, "files.written").find((event) => event.removed !== undefined)).toMatchObject({ agent: "developer-1", paths: ["src/basket.js"], removed: ["src/cart.js"] });
    expect(projectRun(events)).toMatchObject({ filesRemoved: ["src/cart.js"], trials: { made: 0, failed: 0 } });
    expect(projectRun(events).filesWritten).not.toContain("src/cart.js");
    // The developer is told how, the reviewer is shown the file going, and the tech lead that a task's files include the ones it removes.
    expect(prompts(provider, "change_set", "T-2")[0]).toContain("To remove one of your files, name it in deletes; to rename one, name the old file in deletes and put its contents in files under the new name.");
    expect(prompts(provider, "review", "T-2")[0]).toContain("### src/cart.js (the file is removed)\n```diff\n");
    expect(prompts(provider, "task_plan")[0]).toContain("A task's files are every file it creates, changes, removes or renames");
  });
});

describe("a change tried at a desk before review", () => {
  it("goes back to its developer when it breaks tests that passed before it, and to the reviewer once it does not", async () => {
    const { events, provider, workspace, status } = await runShop({ "change_set:T-2": [whole(BROKEN, "total takes a code"), whole(CART_WITH_DISCOUNT, "total applies a code")] });
    expect(status).toBe("succeeded");
    expect(await workspace.read("src/cart.js")).toBe(CART_WITH_DISCOUNT);

    const trials = of(events, "trial.ran").filter((event) => event.taskId === "T-2");
    expect(trials.map((event) => [event.round, event.exitCode === 0, event.before, event.command, event.agent])).toEqual([
      [1, false, "passed", "node --test", "developer-1"],
      [2, true, "passed", "node --test", "developer-1"],
    ]);
    expect(trials[0]?.outputTail).toContain("total multiplies price by quantity");
    // The harness sent it back, by its own name, and no reviewer was asked about the broken version.
    expect(of(events, "rework.requested")).toMatchObject([{ taskId: "T-2", source: "trial", round: 1, reasons: ["the project's tests passed before the change and fail with it"] }]);
    expect(prompts(provider, "review", "T-2")).toHaveLength(1);

    const again = prompts(provider, "change_set", "T-2")[1] ?? "";
    expect(again).toContain("## What happened when the harness tried your change");
    expect(again).toContain("The harness put this change on a copy of the project and ran `node --test` there. The tests passed before the change, and fail with it.");
    expect(again).toContain("If what fails is not your task's doing, such as a test of something another task owns, or a test that expects what this task is meant to change, leave your change as it is: send no files, edits or deletes, and say why in the summary.");
    expect(again).toContain("What the tests printed, from the end:");
    expect(again).toContain("total multiplies price by quantity");
    // It keeps working on what it last wrote.
    expect(again).toContain("## Your previous version");
    expect(again).toContain("return 0;");

    const review = prompts(provider, "review", "T-2")[0] ?? "";
    expect(review).toContain("## What the harness found when it tried the change");
    expect(review).toContain("The tests pass with it. Those the project had passed before it as well.");
    expect(review).toContain("The harness has run the project's tests with this change applied, and what it found is shown.");
    expect(review).not.toContain("What the tests printed");
    // The developer was told a trial was coming.
    expect(prompts(provider, "change_set", "T-2")[0]).toContain("Before a reviewer reads your change, the harness runs `node --test` on a copy of the project with your change applied.");
    // The run's own account counts them: three trials, one of which the change failed.
    expect(projectRun(events).trials).toEqual({ made: 3, failed: 1 });
    // Nothing of a desk is left in the workspace, and the first task's trial passed without a word.
    expect(await workspace.list()).toEqual(["package.json", "src/cart.js", "src/discount.js", "test/cart.test.js", "test/discount.test.js"]);
    expect(of(events, "trial.ran").filter((event) => event.taskId === "T-1").map((event) => event.exitCode)).toEqual([0]);
  });

  it("sends a change back a bounded number of times, and then shows the reviewer what it found", async () => {
    const { events, provider } = await runShop(
      { "change_set:T-2": [whole(BROKEN, "total takes a code"), { taskId: "T-2", summary: "total is elsewhere now", deletes: ["src/cart.js"] }, whole(`${BROKEN}// Once more.\n`, "total takes a code")] },
      { limits: { testRounds: 0 } },
    );
    // Three versions, each another: sent back twice, and the third time the change went on to its review with the trial beside it.
    expect(of(events, "trial.ran").filter((event) => event.taskId === "T-2").map((event) => event.round)).toEqual([1, 2, 3]);
    expect(of(events, "rework.requested").filter((event) => event.source === "trial").map((event) => event.round)).toEqual([1, 2]);
    const review = prompts(provider, "review", "T-2")[0] ?? "";
    expect(review).toContain("The tests passed before the change, and fail with it.");
    expect(review).not.toContain("sent the same change again");
    expect(review).toContain("What the tests printed, from the end:");
    expect(review).toContain("Tests the change turned from passing to failing are a defect of the change, unless they test what this task is meant to change or something another task owns.");
  });

  it("goes on to its reviewer when its developer sends it again as it was, whatever rounds are left", async () => {
    const { events, provider } = await runShop(
      { "change_set:T-2": [whole(BROKEN, "total takes a code"), whole(BROKEN, "The test expects what this task changes")] },
      { limits: { trialRounds: 5, testRounds: 0 } },
    );
    expect(of(events, "trial.ran").filter((event) => event.taskId === "T-2").map((event) => event.round)).toEqual([1, 2]);
    expect(of(events, "rework.requested").filter((event) => event.source === "trial").map((event) => event.round)).toEqual([1]);
    expect(prompts(provider, "change_set", "T-2")).toHaveLength(2);
    // Whether the failure is this task's doing is now for the reviewer to say, who is told that this is the question.
    const review = prompts(provider, "review", "T-2")[0] ?? "";
    expect(review).toContain(
      "The tests passed before the change, and fail with it. Its developer was shown this and sent the same change again, which says that what fails is not this task's doing. Judge whether that is so.",
    );
    expect(review).toContain("What the tests printed, from the end:");
    // What its developer says of itself is not put in front of the reviewer.
    expect(review).not.toContain("The test expects what this task changes");
  });

  it("is another change where it only takes one more file away, and is sent back for that too", async () => {
    const workspace = await shop();
    await workspace.write([{ path: "src/codes.js", content: "export const CODES = {};\n" }]);
    const plan = structuredClone((shopScript()["task_plan"] ?? [])[0]) as { tasks: { id: string; files: string[] }[] };
    plan.tasks.find(({ id }) => id === "T-2")?.files.push("src/codes.js");
    const without = { taskId: "T-2", summary: "total takes a code, and the old codes are gone", files: [{ path: "src/cart.js", content: BROKEN }], deletes: ["src/codes.js"] };
    const { events, provider } = await runShop({ task_plan: [plan], "change_set:T-2": [whole(BROKEN, "total takes a code"), without, whole(BROKEN, "It stands")] }, { limits: { trialRounds: 5, testRounds: 0 } }, { workspace });
    expect(of(events, "rework.requested").filter((event) => event.source === "trial").map((event) => event.round)).toEqual([1, 2]);
    // What an earlier version took away stays away, so the third is the second over again.
    expect(prompts(provider, "review", "T-2")[0]).toContain("sent the same change again");
  });

  it("does not hold a change responsible for tests that were failing already", async () => {
    const workspace = await shop();
    // The shop's own test is wrong before anyone touches the code.
    await workspace.write([{ path: "test/cart.test.js", content: CART_TEST.replace("600", "601") }]);
    const { events, provider } = await runShop({}, { limits: { testRounds: 0 } }, { workspace });
    const trials = of(events, "trial.ran");
    expect(trials.length).toBeGreaterThanOrEqual(2);
    expect(trials.every((event) => event.before === "failed" && event.exitCode !== 0)).toBe(true);
    expect(of(events, "rework.requested").filter((event) => event.source === "trial")).toEqual([]);
    expect(prompts(provider, "review", "T-1")[0]).toContain("The tests were failing before the change, and still fail with it.");
  });

  it("holds nothing against a change when a copy could not be made, and has one made again the next time", async () => {
    const real = await shop();
    let copies = 0;
    const workspace = new Proxy(real, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property, target);
        if (typeof value !== "function") return value;
        const bound = value.bind(target) as (...args: unknown[]) => unknown;
        return property === "copyTo" ? async (...args: unknown[]) => ((copies += 1) === 1 ? Promise.reject(new Error("no space left on device")) : bound(...args)) : bound;
      },
    });
    const finding = { severity: "major", file: "src/discount.js", comment: "Say what it does.", shows: "whoever reads it finds no word on it" };
    const { events, provider, status } = await runShop({ "review:T-1": [{ verdict: "request_changes", findings: [finding] }, { verdict: "approve", findings: [] }] }, {}, { workspace });
    expect(status).toBe("succeeded");
    // How the tests stood could not be found out for the first version, and was for the second.
    expect(of(events, "trial.ran").map((event) => [event.taskId, event.round, event.exitCode, event.before])).toEqual([["T-1", 2, 0, "passed"], ["T-2", 1, 0, "passed"]]);
    expect(prompts(provider, "review", "T-1")[0]).not.toContain("What the harness found when it tried the change");
    expect(prompts(provider, "review", "T-1")[1]).toContain("What the harness found when it tried the change");
  });

  it("makes no trial when trials are off", async () => {
    const { events, provider, status } = await runShop({}, { trial: false });
    expect(status).toBe("succeeded");
    expect(of(events, "trial.ran")).toEqual([]);
    expect(prompts(provider, "change_set", "T-1")[0]).not.toContain("Before a reviewer reads your change");
    expect(prompts(provider, "review", "T-1")[0]).not.toContain("What the harness found");
  });

  it("is not made again when the run is continued", async () => {
    const workspace = await shop();
    const before = new Map<string, string>();
    for (const file of await workspace.list()) before.set(file, (await workspace.read(file)) ?? "");
    const script = { "change_set:T-2": [whole(BROKEN, "total takes a code"), whole(CART_WITH_DISCOUNT, "total applies a code")] };
    // The first stretch ends when the plan is still to be written for tests: the run is out of calls after the developers.
    const store = new MemoryEventStore();
    const first = await runShop(script, { budget: { maxModelCalls: 8 } }, { workspace, store });
    expect(first.status).not.toBe("succeeded");
    const made = of(first.events, "trial.ran").length;
    expect(made).toBeGreaterThanOrEqual(1);

    const provider = new ScriptedProvider({ ...shopScript(), ...script }).resumeAfter(first.events);
    const second = await runTeam({
      request: { title: "Add discount codes", body: "total should accept a discount code. SAVE10 takes 10% off." },
      workspace,
      provider,
      config: { developers: 2, testCommand: "node --test", models: { fast: "f", strong: "s" }, trial: true, commands: false },
      approve: approveAll,
      store,
      resume: { events: first.events, before, by: "you" },
    });
    expect(second.status).toBe("succeeded");
    // Each trial is in the log once, with the round it was, however many times the pipeline passed it.
    const rounds = of(second.events, "trial.ran").map((event) => `${event.taskId}#${event.round}`);
    expect(new Set(rounds).size).toBe(rounds.length);
    expect(rounds).toEqual(expect.arrayContaining(["T-1#1", "T-2#1", "T-2#2"]));
    expect(await workspace.read("src/cart.js")).toBe(CART_WITH_DISCOUNT);
  });
});

describe("a run that is continued after a change was sent again as it was", () => {
  const request = { title: "Add discount codes", body: "total should accept a discount code. SAVE10 takes 10% off." };
  const again = `${BROKEN}// Once more.\n`;
  const versions = [whole(BROKEN, "total takes a code"), whole(again, "total takes a code still"), whole(CART_WITH_DISCOUNT, "total applies a code")];

  /** Run the shop until its calls are used up, let `edit` make the log what another version would have left, and continue it. */
  async function cutAndContinued(changes: ScriptedReply[], maxModelCalls: number, edit: (event: RunEvent) => RunEvent = (event) => event) {
    const workspace = await shop();
    const before = new Map<string, string>();
    for (const file of await workspace.list()) before.set(file, (await workspace.read(file)) ?? "");
    const first = await runShop({ "change_set:T-2": changes }, { budget: { maxModelCalls } }, { workspace });
    const store = new MemoryEventStore();
    for (const event of first.events) store.append(edit(event));
    const provider = new ScriptedProvider({ ...shopScript(), "change_set:T-2": changes }).resumeAfter(store.read());
    const config = { developers: 2, testCommand: "node --test", models: { fast: "f", strong: "s" }, trial: true, commands: false };
    const second = await runTeam({ request, workspace, provider, config, approve: approveAll, store, resume: { events: store.read(), before, by: "you" } });
    return { cut: first.events, second, provider, workspace };
  }
  const back = (events: readonly RunEvent[]): number[] => of(events, "rework.requested").filter((event) => event.source === "trial").map((event) => event.round);

  it("goes as its log says where an earlier version sent it back a second time", async () => {
    // That version's log, made from one in which the second change was another: the same change twice, and sent back twice.
    const { cut, second, provider, workspace } = await cutAndContinued(versions, 8, (event) => (JSON.parse(JSON.stringify(event).replace(JSON.stringify(again).slice(1, -1), JSON.stringify(BROKEN).slice(1, -1))) as RunEvent));
    expect(back(cut)).toEqual([1, 2]);
    expect(second.status).toBe("succeeded");
    expect(back(second.events)).toEqual([1, 2]);
    // So its developer is asked for the third version, and only that one is reviewed.
    expect(prompts(provider, "change_set", "T-2")).toHaveLength(1);
    expect(prompts(provider, "review", "T-2")).toHaveLength(1);
    expect(await workspace.read("src/cart.js")).toBe(CART_WITH_DISCOUNT);
  });

  it("asks the reviewer where this version was about to", async () => {
    const { cut, second, provider } = await cutAndContinued([whole(CART_WITH_DISCOUNT.replace("applyDiscount(sum, code)", "0"), "total takes a code"), whole(CART_WITH_DISCOUNT.replace("applyDiscount(sum, code)", "0"), "It stands")], 8);
    expect(back(cut)).toEqual([1]);
    expect(prompts(provider, "review", "T-2")[0]).toContain("sent the same change again");
    expect(prompts(provider, "review", "T-2")).not.toHaveLength(0);
    // Nobody asked for the change a third time before a reviewer had read it.
    const next = second.events.slice(cut.length).flatMap((event) => (event.type === "agent.called" ? [`${event.kind}:${event.subject ?? ""}`] : []));
    expect(next[0]).toBe("review:T-2");
  });
});

describe("a developer with a desk of its own", () => {
  it("is offered commands only where they are shut in, and only when the run allows them", async () => {
    const workspace = await shop();
    const on = await runShop({}, { trial: false, commands: true }, { workspace });
    const first = prompts(on.provider, "change_set", "T-1")[0] ?? "";
    if (workspace.isolated) {
      expect(first).toContain('{"tool": "run", "command": "node --test test/"}');
      expect(first).toContain("Looking at the repository and at what a command prints");
    } else {
      expect(first).not.toContain('"tool": "run"');
    }
    // Nobody else is but the reviewer of what a developer changed: the tester and the planners look, and do not run.
    for (const request of on.provider.requests.filter((one) => one.role !== "developer" && one.role !== "reviewer")) expect(request.prompt, request.role).not.toContain('"tool": "run"');
    const off = await runShop({}, { trial: false, commands: false });
    expect(prompts(off.provider, "change_set", "T-1")[0]).not.toContain('"tool": "run"');
  });

  it("runs its commands on a copy that holds its own latest change", async () => {
    const workspace = await shop();
    // Where there is no sandbox there are no commands, which the test above holds to.
    if (!workspace.isolated) return;
    const { events, provider, status } = await runShop(
      {
        "change_set:T-2": [
          whole(BROKEN, "total takes a code"),
          // Sent back by the trial, it looks at its own desk before it answers.
          { use_tools: [{ tool: "run", command: "cat src/cart.js && node --test 2>&1 | tail -n 3" }] },
          whole(CART_WITH_DISCOUNT, "total applies a code"),
        ],
      },
      { commands: true },
      { workspace },
    );
    expect(status).toBe("succeeded");
    const ran = of(events, "tool.used").filter((event) => event.tool === "run");
    expect(ran).toMatchObject([{ agent: "developer-1", role: "developer", target: "cat src/cart.js && node --test 2>&1 | tail -n 3" }]);
    const third = prompts(provider, "change_set", "T-2")[2] ?? "";
    // The desk held the change it had just been sent back for, not the project's own file.
    expect(third).toContain("return 0;");
    expect(third).toContain("[exit code");
    expect(third).toContain("You can run the command yourself at your desk, which holds your change, to see more.");
    // And the workspace never held it.
    expect(of(events, "files.written").flatMap((event) => event.paths)).toContain("src/cart.js");
    expect(await workspace.read("src/cart.js")).toBe(CART_WITH_DISCOUNT);
  });
});
