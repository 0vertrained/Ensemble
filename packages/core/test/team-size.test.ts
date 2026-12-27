/**
 * A team sized to the job. One agent has every job first, and the ones here are not for one: it gives them to
 * the team at its first reply. The harness then counts the design and decides: a small job goes to one developer,
 * who writes the change and its tests, and a reviewer who reads both. Anything else goes to the whole team. The
 * replies are scripted, and a script for a small job has no reply for a tech lead or for QA, so a call to
 * either would fail the run. The files, the tests and the log are real.
 */
import { describe, expect, it } from "vitest";
import { RepoPath, ScriptedProvider, runTeam, snapshotWorkspace, type RunEvent, type ScriptedReply } from "../src/index.js";
import { approveAll } from "./helpers.js";
import { CART_EDITS, DISCOUNT_TESTS, runShop, shop, shopScript, smallShopScript } from "./shop.js";

const ofType = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T) => events.filter((event): event is Extract<RunEvent, { type: T }> => event.type === type);
const sized = { team: "sized" as const };
const design = (script: Record<string, ScriptedReply[]>): Record<string, unknown> => (script["architecture"] ?? []).at(-1) as Record<string, unknown>;

describe("a team sized to the job", () => {
  it("gives a small job to one developer, who writes the change and its tests, and a reviewer who reads both", async () => {
    const { result, provider, workspace } = await runShop(smallShopScript(), undefined, sized);
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");

    // The harness counted the design and said so, once, before anything was planned.
    expect(ofType(result.events, "team.sized")).toMatchObject([{ size: "small", by: "harness", why: "its design changes 2 files and names one test file to prove it" }]);
    expect(ofType(result.events, "stage.skipped")).toMatchObject([{ stage: "design" }]);
    // No tech lead wrote the plan: it is one task, the design as it stands, with its tests among its files.
    expect(ofType(result.events, "plan.made")).toEqual([
      expect.objectContaining({ plan: { tasks: [{ id: "T-1", title: "Discount codes", description: "A discount module that the existing total function calls.", files: ["src/discount.js", "src/cart.js", "test/discount.test.js"], dependsOn: [], criteria: ["AC-1", "AC-2"] }] } }),
    ]);
    expect(ofType(result.events, "artifact.accepted").map((event) => event.kind)).toEqual(["prd", "architecture", "change_set", "review", "security_review", "release_note"]);
    // The plan still waited for a yes before anything was written.
    const order = result.events.map((event) => event.type);
    expect(order.indexOf("plan.made")).toBeLessThan(order.indexOf("approval.requested"));
    expect(order.indexOf("approval.resolved")).toBeLessThan(order.indexOf("files.written"));

    // Six roles were asked once the job was the team's, and the tech lead, the designer and QA were not.
    const team = provider.requests.filter((request) => request.subject !== "T-0");
    expect([...new Set(team.map((request) => request.role))]).toEqual(["product_owner", "architect", "developer", "reviewer", "security", "release"]);
    // The architect was asked for the tests, the developer told they are its own, and the reviewer told nobody else reads them.
    const asked = (role: string): string => team.find((request) => request.role === role)?.prompt ?? "";
    expect(asked("architect")).toContain("In tests, name the test files that would prove this change");
    expect(asked("developer")).toContain("This is a small job, and it is all yours, its tests included: nobody else writes them. In test/discount.test.js, add or change tests");
    expect(asked("developer")).not.toContain("Do not write tests");
    expect(asked("reviewer")).toContain("the developer wrote its tests as well, in test/discount.test.js, and nobody else will read them");

    // The change and its tests landed together, as one commit's worth, and the project's tests were run on them.
    expect(ofType(result.events, "files.written").map((event) => event.paths)).toEqual([["src/discount.js", "test/discount.test.js", "src/cart.js"]]);
    expect(await workspace.read("test/discount.test.js")).toBe(DISCOUNT_TESTS);
    expect(ofType(result.events, "gate.evaluated").filter((event) => event.gate === "tests")).toMatchObject([{ passed: true }]);
    // The pull request says what a small job gives up.
    expect(result.pullRequest?.body).toContain("- A small job: one developer wrote the change and its tests (test/discount.test.js), and a reviewer read both. No tester who had not seen the code wrote tests for it.");
  });

  it("gives any other job to the whole team, and says what it counted", async () => {
    // A design that names no test: nobody would write one on the short path, so QA does.
    const whole = await runShop({}, undefined, sized);
    expect(whole.result.status).toBe("succeeded");
    expect(ofType(whole.result.events, "team.sized")).toMatchObject([{ size: "whole", by: "harness", why: "its design names no test that would prove it" }]);
    expect(ofType(whole.result.events, "plan.made")).toEqual([]);
    expect(whole.provider.requests.some((request) => request.role === "tech_lead")).toBe(true);
    expect(whole.provider.requests.some((request) => request.role === "qa")).toBe(true);

    // A design that changes more files than a small job has.
    const base = shopScript();
    const wide = { ...design(base), components: [{ name: "shop", responsibility: "Everything", files: ["src/discount.js", "src/cart.js", "src/tax.js", "src/shipping.js"] }], tests: ["test/discount.test.js"] };
    const many = await runShop({ architecture: [{ use_tools: [{ tool: "read_file", path: "src/cart.js" }] }, wide] }, undefined, sized);
    expect(ofType(many.result.events, "team.sized")).toMatchObject([{ size: "whole", why: "its design changes 4 files" }]);

    // Work with a screen goes to the designer, and so to the whole team.
    const prd = (base["prd"] ?? [])[0] as Record<string, unknown>;
    const criteria = Array.from({ length: 7 }, (_, n) => ({ id: `AC-${n + 1}`, statement: `total holds for case ${n + 1}.` }));
    const broad = await runShop(
      {
        prd: [{ ...prd, hasUserInterface: true, acceptanceCriteria: criteria }],
        architecture: [{ use_tools: [{ tool: "read_file", path: "src/cart.js" }] }, { ...design(base), tests: ["test/discount.test.js"] }],
        design_spec: [{ screens: [{ name: "Cart", purpose: "Shows the total", states: ["empty", "with items"] }], components: [], accessibility: ["The total is announced when it changes."] }],
        task_plan: [{ tasks: [{ id: "T-1", title: "Discounts", description: "All of it.", files: ["src/discount.js", "src/cart.js"], dependsOn: [], criteria: criteria.map((c) => c.id) }] }],
        "change_set:T-1": [{ taskId: "T-1", summary: "total takes a code", files: [{ path: "src/discount.js", content: "export function applyDiscount(cents) {\n  return cents;\n}\n" }], edits: CART_EDITS }],
        test_suite: [
          { use_tools: [{ tool: "read_file", path: "test/cart.test.js" }] },
          { files: [{ path: "test/discount.test.js", content: 'import { test } from "node:test";\n\ntest("holds", () => {});\n' }], covers: criteria.map((c) => ({ criterion: c.id, test: "holds" })) },
        ],
      },
      undefined,
      sized,
    );
    expect(broad.result.reason).toBeUndefined();
    expect(ofType(broad.result.events, "team.sized")).toMatchObject([{ size: "whole", why: "it has a screen, which the designer specifies" }]);
    expect(ofType(broad.result.events, "stage.skipped")).toEqual([]);
  });

  it("does not take a job for a large one because its requirements are many", async () => {
    // Real product owners write from 8 to 19 criteria for a change of a few lines.
    const small = smallShopScript();
    const prd = (small["prd"] ?? [])[0] as { acceptanceCriteria: { id: string; statement: string }[] };
    const more = Array.from({ length: 19 - prd.acceptanceCriteria.length }, (_, n) => ({ id: `AC-${prd.acceptanceCriteria.length + n + 1}`, statement: `total holds for case ${n + 1}.` }));
    const { result, provider } = await runShop({ ...small, prd: [{ ...prd, acceptanceCriteria: [...prd.acceptanceCriteria, ...more] }] }, undefined, sized);
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "team.sized")).toMatchObject([{ size: "small", by: "harness", why: "its design changes 2 files and names one test file to prove it" }]);
    // All of them are its one developer's.
    expect(ofType(result.events, "plan.made")[0]?.plan.tasks.map((task) => task.criteria.length)).toEqual([19]);
    expect(provider.requests.some((request) => request.role === "tech_lead" || request.role === "qa")).toBe(false);
  });

  it("gives the developer the files themselves where the design says beside each what becomes of it", async () => {
    // As a real architect wrote them. On the short path nobody comes between its list and the developer.
    const small = smallShopScript();
    const said = {
      ...design(small),
      components: [{ name: "discount", responsibility: "Knows the codes", files: ["src/discount.js (new)", "src/cart.js (modified)"] }],
      interfaces: [{ file: "src/cart.js", contract: "total(items, code) returns cents" }, { file: "src/discount.js (new file)", contract: "applyDiscount(cents, code) returns cents" }],
      tests: ["test/discount.test.js (to be created)"],
    };
    const { result, workspace } = await runShop({ ...small, architecture: [...(small["architecture"] ?? []).slice(0, -1), said] }, undefined, sized);
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "team.sized")).toMatchObject([{ size: "small", why: "its design changes 2 files and names one test file to prove it" }]);
    expect(ofType(result.events, "plan.made")[0]?.plan.tasks[0]?.files).toEqual(["src/discount.js", "src/cart.js", "test/discount.test.js"]);
    expect(await workspace.read("test/discount.test.js")).toBe(DISCOUNT_TESTS);
  });

  it("takes only such a remark from a path, and nothing that is part of a name", () => {
    const read = (path: string): string | undefined => RepoPath.safeParse(path).data;
    expect(["a.js (new)", "a.js (Modified)", "a.js (existing, modified)", "a.js (to be updated)", "a.js  (new file)", "a.js (deleted)"].map(read)).toEqual(Array(6).fill("a.js"));
    for (const name of ["a.js", "docs/Plan (new).md", "app/(new)/page.tsx", "notes (draft)", "notes (news)", "a(new)", "copy (2)"]) expect(read(name)).toBe(name);
    expect(read("../a.js (new)")).toBeUndefined();
    expect(read("(new)")).toBe("(new)");
  });

  it("takes the short path or the whole team when whoever started the run chose, and says who chose", async () => {
    // The short path on a design that names no test: the developer is told it has none to write.
    const base = shopScript();
    const short = await runShop(
      { ...smallShopScript(), architecture: base["architecture"] ?? [], "change_set:T-1": [{ taskId: "T-1", summary: "total takes a discount code", files: [{ path: "src/discount.js", content: "const CODES = { SAVE10: 0.1 };\n\nexport function applyDiscount(cents, code) {\n  return Math.round(cents * (1 - (CODES[code] ?? 0)));\n}\n" }], edits: CART_EDITS }] },
      undefined,
      { team: "short" },
    );
    expect(short.result.reason).toBeUndefined();
    expect(ofType(short.result.events, "team.sized")).toMatchObject([{ size: "small", by: "you", why: "the short path was asked for" }]);
    expect(short.provider.requests.find((request) => request.role === "developer")?.prompt).toContain("No test file is among your files, so write no tests.");
    expect(short.result.pullRequest?.body).toContain("- A small job: one developer wrote the change and a reviewer read it. No tests were written for it.");

    // The whole team, on a job that would have been small: nothing is counted, and the architect is not asked for tests.
    const whole = await runShop({ architecture: smallShopScript()["architecture"] ?? [] }, undefined, { team: "whole" });
    expect(whole.result.status).toBe("succeeded");
    expect(ofType(whole.result.events, "team.sized")).toEqual([]);
    expect(whole.provider.requests.find((request) => request.role === "architect")?.prompt).toContain("belong to QA, so do not list test files");
    expect(whole.provider.requests.some((request) => request.role === "qa")).toBe(true);
  });

  it("keeps the size a run was given when it is picked up, whatever the machine is set to by then", async () => {
    const request = { title: "Add discount codes", body: "total should accept a discount code. SAVE10 takes 10% off." };
    const config = { developers: 2, testCommand: "node --test", models: { fast: "f", strong: "s" } };
    const stopAtPlan = async () => ({ approved: false, by: "you", note: "not yet" });
    // A small job, stopped at its plan, and picked up on a machine that now sends every job to the whole team.
    const first = await shop();
    const before = await snapshotWorkspace(first);
    const small = await runTeam({ request, workspace: first, provider: new ScriptedProvider(smallShopScript()), config: { ...config, team: "sized" }, approve: stopAtPlan });
    expect(ofType(small.events, "team.sized")).toMatchObject([{ size: "small" }]);
    const cut = small.events.slice(0, small.events.findIndex((event) => event.type === "approval.requested") + 1);
    const on = await runTeam({ request, workspace: first, provider: new ScriptedProvider(smallShopScript()).resumeAfter(cut), config: { ...config, team: "whole" }, approve: approveAll, resume: { events: cut, before, by: "you" } });
    expect(on.reason).toBeUndefined();
    expect(on.status).toBe("succeeded");
    // The log of the whole run says its size once and holds its plan once, and nobody was called who is not on a small job.
    expect(ofType([...cut, ...on.events], "team.sized")).toHaveLength(1);
    expect(ofType([...cut, ...on.events], "plan.made")).toHaveLength(1);
    expect(ofType(on.events, "files.written").map((event) => event.paths)).toEqual([["src/discount.js", "test/discount.test.js", "src/cart.js"]]);
    expect(on.events.some((event) => event.type === "agent.called" && (event.role === "tech_lead" || event.role === "qa"))).toBe(false);

    // And the other way: a run that began with the whole team is not sized when it is picked up where jobs now are.
    const second = await shop();
    const whole = await runTeam({ request, workspace: second, provider: new ScriptedProvider(shopScript()), config: { ...config, team: "whole" }, approve: stopAtPlan });
    const until = whole.events.slice(0, whole.events.findIndex((event) => event.type === "approval.requested") + 1);
    const rest = await runTeam({ request, workspace: second, provider: new ScriptedProvider(shopScript()).resumeAfter(until), config: { ...config, team: "sized" }, approve: approveAll, resume: { events: until, before: await snapshotWorkspace(await shop()), by: "you" } });
    expect(rest.reason).toBeUndefined();
    expect(rest.status).toBe("succeeded");
    expect(ofType([...until, ...rest.events], "team.sized")).toEqual([]);
    expect(rest.events.some((event) => event.type === "agent.called" && event.role === "qa")).toBe(true);
  });

  it("sends a small job back to its one developer when the tests fail on what landed, with nobody asked to judge", async () => {
    const small = smallShopScript();
    const first = (small["change_set:T-1"] ?? [])[0] as { files: { path: string; content: string }[] };
    // The first version takes twenty percent off where the test expects ten.
    const wrong = { ...first, files: first.files.map((file) => (file.path === "src/discount.js" ? { ...file, content: file.content.replace("0.1", "0.2") } : file)) };
    const mended = { taskId: "T-1", summary: "SAVE10 is ten percent", files: first.files.filter((file) => file.path === "src/discount.js") };
    const { result, provider } = await runShop({ ...small, "change_set:T-1": [wrong, mended] }, undefined, sized);
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    expect(ofType(result.events, "gate.evaluated").filter((event) => event.gate === "tests").map((event) => event.passed)).toEqual([false, true]);
    expect(ofType(result.events, "rework.requested")).toMatchObject([{ taskId: "T-1", source: "tests", round: 1 }]);
    // The developer was shown what the tests printed, and told that the code and the tests are both its own.
    const again = provider.requests.filter((request) => request.role === "developer").at(-1)?.prompt ?? "";
    expect(again).toContain("failed on the work as it landed. The code or its tests are wrong, and both are yours.");
    expect(again).toContain("SAVE10 takes ten percent off");
    expect(provider.requests.some((request) => request.role === "tech_lead")).toBe(false);
  });

  it("puts that question once for the task, and not once more in every round", async () => {
    const small = smallShopScript();
    const prd = (small["prd"] ?? [])[0] as Record<string, unknown>;
    const stated = { ...prd, acceptanceCriteria: [{ id: "AC-1", statement: "total with the code SAVE10 says 'ten off'." }] };
    const findings = [{ severity: "major", file: "src/discount.js", comment: "Say what a code is.", shows: "whoever adds a code finds no word on what its number means" }];
    const again = { taskId: "T-1", summary: "Say what a code is", edits: [{ path: "src/discount.js", find: "const CODES", replace: "// What each code takes off.\nconst CODES" }] };
    const first = (small["change_set:T-1"] ?? [])[0] as ScriptedReply;
    const { result } = await runShop({ ...small, prd: [stated], "change_set:T-1": [first, first, again], review: [{ verdict: "request_changes", findings }, { verdict: "approve", findings: [] }] }, undefined, { team: "short" });
    expect(result.reason).toBeUndefined();
    expect(ofType(result.events, "rework.requested")).toMatchObject([{ source: "review", round: 1 }]);
    expect(ofType(result.events, "artifact.rejected").filter((event) => event.kind === "change_set").map((event) => event.errors[0])).toEqual(["AC-1 states 'ten off', and no test has it written out."]);
  });

  it("holds the tests a developer wrote to a value the requirements state, once, as it holds QA's", async () => {
    const small = smallShopScript();
    const prd = (small["prd"] ?? [])[0] as Record<string, unknown>;
    const stated = { ...prd, acceptanceCriteria: [{ id: "AC-1", statement: "total of one item at 1000 with the code 'SAVE10' is '900'." }, { id: "AC-2", statement: "total with an unknown code is the same as without a code." }] };
    const first = (small["change_set:T-1"] ?? [])[0] as { files: { path: string; content: string }[] };
    // Tests that work the expectation out, and never write the stated value down.
    const vague = { ...first, files: first.files.map((file) => (file.path === "test/discount.test.js" ? { ...file, content: file.content.replace("900", "1000 - 1000 / 10") } : file)) };
    const { result, provider } = await runShop({ ...small, prd: [stated], "change_set:T-1": [vague, first] }, undefined, sized);
    expect(result.reason).toBeUndefined();
    expect(result.status).toBe("succeeded");
    const developer = provider.requests.filter((request) => request.role === "developer" && request.subject === "T-1").map((request) => request.prompt);
    expect(developer).toHaveLength(2);
    expect(developer[1]).toContain("AC-1 states '900', and no test has it written out.");
  });
});
