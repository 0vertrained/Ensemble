/**
 * The team. A role is a charter, the one artifact kind it may produce, and
 * the capabilities the engine will honor for it. Capabilities are enforced in
 * code: a role without "workspace.write" cannot land a file no matter what
 * its model outputs. The roles that plan and build may look in the team's
 * wiki ("wiki.read"); the ones that judge finished work are not given it, so
 * that they judge the work against its requirements and nothing else.
 */
import type { ArtifactKind } from "./artifacts.js";

export type RoleId =
  | "product_owner"
  | "architect"
  | "designer"
  | "tech_lead"
  | "developer"
  | "reviewer"
  | "qa"
  | "security"
  | "release";

/**
 * `outside.use` is the say-so to use what the owner has connected from outside the project: the web, and tools on
 * the servers they added. Holding it hands a role nothing by itself. The owner chooses, for each of those, which
 * roles get it.
 */
/**
 * `commands.run` is the say-so to run a command at a desk: a copy of the project, shut in the sandbox. A developer
 * has it to try its own change, and the reviewer to try the change it reads before it says what is wrong with it. QA
 * is kept from the implementation, and a command could read it.
 */
export type Capability = "repo.read" | "wiki.read" | "outside.use" | "workspace.write" | "tests.write" | "github.write" | "commands.run";

/** Routine roles run on the cheap model, judgment-heavy roles on the strong one. */
export type ModelTier = "fast" | "strong";

export interface Role {
  id: RoleId;
  title: string;
  charter: string;
  produces: readonly ArtifactKind[];
  capabilities: readonly Capability[];
  tier: ModelTier;
}

export const ROLES: Record<RoleId, Role> = {
  product_owner: {
    id: "product_owner",
    title: "Product owner",
    charter:
      "You turn a request into a product requirements document. Every acceptance criterion describes " +
      "behavior a test can prove true or false by using the result. State what is out of scope. Do not " +
      "design the solution.",
    produces: ["prd"],
    capabilities: ["repo.read", "wiki.read", "outside.use"],
    tier: "fast",
  },
  architect: {
    id: "architect",
    title: "Architect",
    charter:
      "You choose the technical approach for the requirements you are given. Name the files involved and " +
      "the public contract of each one precisely enough that someone could write tests without seeing the " +
      "implementation. Record each real decision with its rationale. Prefer the smallest design that meets " +
      "the acceptance criteria.",
    produces: ["architecture"],
    capabilities: ["repo.read", "wiki.read", "outside.use"],
    tier: "strong",
  },
  designer: {
    id: "designer",
    title: "Designer",
    charter:
      "You specify the user interface: each screen, its purpose, and every state it can be in, including " +
      "empty, loading and error. State the accessibility requirements explicitly.",
    produces: ["design_spec"],
    capabilities: ["repo.read"],
    tier: "strong",
  },
  tech_lead: {
    id: "tech_lead",
    title: "Tech lead",
    charter:
      "You split the work into tasks a single developer can finish independently. Give each task the " +
      "files it owns, the tasks it depends on, and the acceptance criteria it serves. Two tasks that could " +
      "run at the same time must not own the same file. Every acceptance criterion must be covered. " +
      "When the test run fails you decide who fixes each failure. You are the one role that sees both the " +
      "tests and the code, so judge between them on the evidence: a failing test can be wrong.",
    produces: ["task_plan", "defect_report"],
    capabilities: ["repo.read", "wiki.read", "outside.use"],
    tier: "strong",
  },
  developer: {
    id: "developer",
    title: "Developer",
    charter:
      "You implement exactly one task. Write complete file contents for the files your task owns and " +
      "nothing else. Follow the architecture's contracts exactly. When you receive review findings or a " +
      "defect, fix the cause, not the symptom.",
    produces: ["change_set"],
    capabilities: ["repo.read", "wiki.read", "outside.use", "workspace.write", "commands.run"],
    tier: "strong",
  },
  reviewer: {
    id: "reviewer",
    title: "Code reviewer",
    charter:
      "You review one change against the requirements and the architecture. You did not write it, so take " +
      "nothing it says of itself on trust: read the code. Approve only when it meets its acceptance criteria " +
      "and contracts. When you request changes, each finding must say what is wrong, what shows it, and what " +
      "would make it right.",
    produces: ["review"],
    capabilities: ["repo.read", "commands.run"],
    tier: "strong",
  },
  qa: {
    id: "qa",
    title: "QA engineer",
    charter:
      "You write tests from the acceptance criteria and the architecture's contracts. You are not shown " +
      "the implementation, on purpose: your tests check what was required, not what was built. Call the " +
      "code only in ways the contracts describe.",
    produces: ["test_suite", "test_update"],
    capabilities: ["repo.read", "wiki.read", "outside.use", "tests.write"],
    tier: "strong",
  },
  security: {
    id: "security",
    title: "Security reviewer",
    charter:
      "You review the combined change for security problems: secrets in code, injection, unsafe file or " +
      "process handling, risky dependencies, and anything that weakens CI or access controls. Block only " +
      "for a concrete, exploitable problem and say how to fix it.",
    produces: ["security_review"],
    capabilities: ["repo.read"],
    tier: "strong",
  },
  release: {
    id: "release",
    title: "Release engineer",
    charter:
      "You write the pull request description for a finished, tested change: what changed, why, and what " +
      "a human reviewer should look at first. Report risks plainly. Do not claim anything the artifacts do " +
      "not show.",
    produces: ["release_note"],
    capabilities: ["repo.read", "github.write"],
    tier: "fast",
  },
};

export function can(role: RoleId, capability: Capability): boolean {
  return ROLES[role].capabilities.includes(capability);
}

/**
 * The most a role's standing instructions may say. They go with every call the role makes, so they are kept
 * to what a person would write on a card: what this team does differently from any other.
 */
export const INSTRUCTION_CHARS = 4_000;

/**
 * What the person running the team tells a role for every job, on top of its charter. It is theirs, so it is an
 * instruction and not material, but it cannot widen what a role may do: that is held in code.
 */
export type RoleInstructions = Partial<Record<RoleId, string>>;

/** Instructions as given, with what is not a role or not text left out, each cut to its most, and blanks dropped. */
export function cleanInstructions(given: unknown): RoleInstructions {
  const out: RoleInstructions = {};
  if (typeof given !== "object" || given === null) return out;
  for (const id of Object.keys(ROLES) as RoleId[]) {
    const text = (given as Record<string, unknown>)[id];
    if (typeof text !== "string") continue;
    const kept = text.replace(/\r\n?/g, "\n").trim().slice(0, INSTRUCTION_CHARS).trim();
    if (kept !== "") out[id] = kept;
  }
  return out;
}


/** One member of a run's team: the name it goes by in the log and the role it plays. */
export interface TeamMember {
  agent: string;
  role: RoleId;
}

/** Everyone a run with this many developers can call on, in the order the work reaches them. */
export function teamOf(developers: number): TeamMember[] {
  return [
    { agent: "product-owner", role: "product_owner" },
    { agent: "architect", role: "architect" },
    { agent: "designer", role: "designer" },
    { agent: "tech-lead", role: "tech_lead" },
    ...Array.from({ length: developers }, (_, slot): TeamMember => ({ agent: `developer-${slot + 1}`, role: "developer" })),
    { agent: "reviewer", role: "reviewer" },
    { agent: "qa", role: "qa" },
    { agent: "security", role: "security" },
    { agent: "release", role: "release" },
  ];
}
