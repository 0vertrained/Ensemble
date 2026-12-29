/**
 * Typed artifacts: the only way work moves between roles.
 *
 * Agents never talk to each other. Each one consumes artifacts and produces
 * one, and the engine validates every artifact against these schemas before
 * anything downstream is allowed to build on it.
 */
import { z } from "zod";
import type { StillRun } from "./events.js";

/** True for a normalized relative POSIX path that cannot leave the workspace. */
export function isSafeRelativePath(p: string): boolean {
  if (p.length === 0 || p.startsWith("/") || p.includes("\\") || p.includes("\0")) return false;
  if (/^[a-zA-Z]:/.test(p)) return false;
  const parts = p.split("/");
  if (parts.some((s) => s === "" || s === "." || s === "..")) return false;
  return parts[0] !== ".git";
}

/**
 * What a model may put after a path in a list of files, to say what becomes of the file: "src/store.js (modified)".
 * It is no part of the name, and an agent that was given a file by such a name could not write the real one.
 */
const REMARK = /\s+\((?:(?:new|existing|unchanged|modif(?:y|ied)|updated?|changed?|edit(?:ed)?|created?|added|removed?|deleted?|renamed?|to be|file|and)[\s,/]*)+\)$/i;

export const RepoPath = z
  .string()
  .overwrite((path) => path.replace(REMARK, ""))
  .refine(isSafeRelativePath, "must be a normalized relative path inside the workspace");

const CriterionId = z.string().regex(/^AC-\d+$/, "criterion ids look like AC-1");
const TaskId = z.string().regex(/^T-\d+$/, "task ids look like T-1");
const Text = z.string().trim().min(1);

export const FileWrite = z.object({ path: RepoPath, content: z.string() });
export type FileWrite = z.infer<typeof FileWrite>;

export const Prd = z.object({
  title: Text,
  problem: Text,
  goals: z.array(Text).min(1),
  nonGoals: z.array(Text),
  /** Technical limits from the request (language, layout, dependencies). Kept apart from behavior. */
  constraints: z.array(Text).default([]),
  acceptanceCriteria: z
    .array(z.object({ id: CriterionId, statement: Text }))
    .min(1, "at least one testable acceptance criterion is required"),
  /**
   * What the request asks for that this team has no way to do, each with the reason. Not the same as nonGoals,
   * which the team chose to leave out: these were asked for. The owner is shown them before the plan is
   * approved, so that nothing asked for is dropped without a word, or swapped for something easier.
   */
  cannotDo: z
    .array(z.object({ asked: Text.describe("The thing the request asks for, in the request's own words"), why: Text.describe("Why this team has no way to do it") }))
    .max(12)
    .default([])
    .describe("Each thing the request asks for that this team has no way to do. Empty when the team can do everything asked"),
  hasUserInterface: z.boolean(),
});
export type Prd = z.infer<typeof Prd>;

/**
 * Tests that were in the project before the run and expect something an acceptance criterion now changes.
 * Naming them here is the only way such a test is opened for change. The architect does it in the design, where
 * the owner reads it before approving the plan, and the tech lead does it after a test run has failed.
 */
export const OutdatedTests = z.object({
  file: RepoPath.describe("A test file that was in the repository before this work"),
  tests: z.array(Text).min(1).max(40).describe("The names of the tests in it that are out of date, each exactly as it is written in the file"),
  criterion: CriterionId.describe("The acceptance criterion that makes them untrue"),
  why: Text.describe("What they expect now, and what the criterion says instead"),
});
export type OutdatedTests = z.infer<typeof OutdatedTests>;

export const Architecture = z.object({
  approach: Text,
  components: z
    .array(z.object({ name: Text, responsibility: Text, files: z.array(RepoPath).min(1) }))
    .min(1),
  /** Public contracts. QA writes tests from these and the PRD, never from the code. */
  interfaces: z.array(z.object({ file: RepoPath, contract: Text })).min(1),
  decisions: z.array(z.object({ title: Text, decision: Text, rationale: Text })),
  risks: z.array(Text),
  /**
   * The test files that would prove this change: ones that are there and need changing, or new ones where the
   * project's tests live. Asked for where the team is sized to the job: on a small job one developer writes
   * them with the change. On any other, QA decides its own files and these are not used.
   */
  tests: z.array(RepoPath).max(8).default([]).describe("Test files that would prove this change. Leave it empty unless you are asked for them"),
  /** Tests this change makes out of date, foreseen before a line of code is written. */
  outdated: z.array(OutdatedTests).max(12).default([]).describe("Tests that are there now and that an acceptance criterion makes untrue. Empty when there are none"),
});
export type Architecture = z.infer<typeof Architecture>;

export const DesignSpec = z.object({
  screens: z
    .array(z.object({ name: Text, purpose: Text, states: z.array(Text).min(1) }))
    .min(1),
  components: z.array(Text),
  accessibility: z.array(Text).min(1, "state at least one accessibility requirement"),
});
export type DesignSpec = z.infer<typeof DesignSpec>;

export const Task = z.object({
  id: TaskId,
  title: Text,
  description: Text,
  /** Files this task owns. A developer may write nothing else. */
  files: z.array(RepoPath).min(1),
  dependsOn: z.array(TaskId),
  /** Acceptance criteria this task contributes to. */
  criteria: z.array(CriterionId),
});
export type Task = z.infer<typeof Task>;

export const TaskPlan = z.object({ tasks: z.array(Task).min(1) });
export type TaskPlan = z.infer<typeof TaskPlan>;

/** One targeted change to a file that already exists. */
export const Edit = z.object({
  path: RepoPath,
  find: z.string().min(1).describe("Text that appears exactly once in the file, copied character for character"),
  replace: z.string().describe("What to put in its place"),
});
export type Edit = z.infer<typeof Edit>;

export const ChangeSet = z.object({
  taskId: TaskId,
  summary: Text,
  files: z.array(FileWrite).default([]).describe("Complete contents, for new files and full rewrites"),
  /** So a small change to a large file does not mean retyping the file. */
  edits: z.array(Edit).default([]).describe("Find-and-replace changes to files that already exist"),
  /** A rename is a file removed here and written under its new name in files. */
  deletes: z.array(RepoPath).default([]).describe("Files to remove. To rename a file, remove it here and put it in files under its new name"),
});
export type ChangeSet = z.infer<typeof ChangeSet>;

/** What is wrong with a change that has nothing in it. One that leaves an earlier version of it as it was may have nothing. */
export const nothingIn = ({ files, edits, deletes }: ChangeSet): string[] => (files.length + edits.length + deletes.length > 0 ? [] : ["a change needs at least one file, one edit or one file to remove"]);

/** A change set with its edits applied: the complete new contents of every file it touches, and the files it removes. */
export interface Change {
  taskId: string;
  summary: string;
  files: FileWrite[];
  /** Files the change removes. Left out by changes recorded before a change could remove one. */
  deletes?: string[];
}

const Finding = z.object({
  severity: z.enum(["blocker", "major", "minor"]),
  file: RepoPath.optional(),
  comment: Text,
});

/** What a model puts in a field that it has nothing for, such as null, an empty text or "N/A", is read as the field left out. */
const given = (value: unknown): unknown => (value === null || (typeof value === "string" && /^[^\p{L}\p{N}]*(?:n\/?a|none|nothing|null|undefined|not applicable)?[^\p{L}\p{N}]*$/iu.test(value)) ? undefined : value);
/** A text that a model gives in parts, as a list or with a name for each, is read as the parts in a row. */
const inWords = (value: unknown): unknown => {
  if (typeof value === "boolean") return undefined;
  if (typeof value !== "object" || value === null) return typeof value === "number" ? String(value) : value;
  return Object.entries(value)
    .map(([name, part]) => `${Array.isArray(value) ? "" : `${name}: `}${typeof part === "string" ? part : JSON.stringify(part)}`)
    .join(", ");
};
/** "Tests" and "an existing test" are read as what they mean. "The code and its tests" is about the code. */
const aboutWhat = (value: unknown): unknown => {
  if (typeof value !== "string") return undefined;
  if (/^\W*(?:the\s+)?code\b/i.test(value)) return "code";
  if (/tests?(?![a-z])/i.test(value)) return /\b(?:old|existing|before|already|project)/i.test(value) && !/\bnew\b/i.test(value) ? "old_tests" : "tests";
  return /\bcode\b/i.test(value) ? "code" : undefined;
};

/**
 * "The request itself" and "it worked before" are read as what they mean, and so is "AC-4", which is the team's own. One
 * that names a criterion beside something else, as "before (AC-3)" does, means the other: the work is not to be let go for it.
 */
const againstWhat = (value: unknown): unknown => {
  if (typeof value !== "string") return undefined;
  if (/\bneither\b/i.test(value)) return "neither";
  if (/^\W*(?:the\s+)?(?:owner'?s\s+)?request\b/i.test(value)) return "request";
  if (/\bbefore\b|regress/i.test(value)) return "before";
  if (/\brules?\b/i.test(value)) return "rules";
  if (/\bharm|secur|unsafe/i.test(value)) return "harm";
  if (/\brequest\b/i.test(value)) return "request";
  return /\bAC-?\d|criteri|requirement|design|architect/i.test(value) ? "neither" : undefined;
};

/**
 * What a reviewer finds in a change. What shows it decides whether it holds the change up: see review-rule.ts. A review
 * is not refused for a field that was filled in with nothing, since models fill in every field there is.
 */
const ReviewFinding = Finding.extend({
  file: z.preprocess(given, RepoPath.optional()),
  about: z
    .preprocess(aboutWhat, z.enum(["code", "tests", "old_tests"]).optional())
    .describe("code: what the change does. tests: what the tests that came with it hold. old_tests: a test that was there before, which the change alters, removes or keeps from being run"),
  shows: z
    .preprocess((value) => given(inWords(value)), Text.optional())
    .describe("For a blocker or a major finding: an input or an action, what the change gives for it, and what it should give. About tests: what could break with every test still passing"),
  against: z
    .preprocess(againstWhat, z.enum(["request", "before", "rules", "harm", "neither"]).optional())
    .describe("Only where you are asked for it: what the finding goes against"),
  asked: z
    .preprocess((value) => given(inWords(value)), Text.optional())
    .describe("Only with `request` in `against`: the words of the request that the change goes against, exactly as they stand there"),
});
export type ReviewFinding = z.infer<typeof ReviewFinding>;

export const Review = z
  .object({ verdict: z.enum(["approve", "request_changes"]), findings: z.array(ReviewFinding) })
  .refine((r) => r.verdict === "approve" || r.findings.length > 0, {
    message: "request_changes needs at least one finding the developer can act on",
  });
export type Review = z.infer<typeof Review>;

export const TestSuite = z.object({
  files: z.array(FileWrite).min(1),
  /** Traceability: which test proves which acceptance criterion. */
  covers: z.array(z.object({ criterion: CriterionId, test: Text })).min(1),
});
export type TestSuite = z.infer<typeof TestSuite>;

/** More than can be named as out of date at once, or there would be tests that nobody could answer for. */
const TESTS_ANSWERED = 500;

/**
 * What QA did about tests that were said to be out of date. Edits only: a test file the project already had is
 * never written over. Every test QA was given is answered for, either changed, with what it expected and what
 * it expects now, or left as it is with the reason, so that a test nothing contradicts can be defended.
 */
export const TestUpdate = z
  .object({
    edits: z.array(Edit).default([]).describe("Find-and-replace changes to the test files you were given"),
    deletes: z.array(RepoPath).default([]).describe("Test files to remove, only where a criterion takes away everything the file tests"),
    changed: z
      .array(
        z.object({
          file: RepoPath,
          test: Text.describe("The test's name, exactly as it is written in the file before your change"),
          criterion: CriterionId.describe("The acceptance criterion that made it untrue"),
          change: Text.describe("What the test expected before, and what it expects now. For a test you remove, what the criterion takes away"),
        }),
      )
      .max(TESTS_ANSWERED)
      .default([])
      .describe("Every test your edits change or remove"),
    stands: z
      .array(z.object({ file: RepoPath, test: Text, why: Text.describe("Why nothing in the requirements contradicts what it expects") }))
      .max(TESTS_ANSWERED)
      .default([])
      .describe("Tests you were given that need no change"),
  })
  .refine((u) => u.changed.length + u.stands.length > 0, { message: "say what became of each test you were given: in changed, or in stands" });
export type TestUpdate = z.infer<typeof TestUpdate>;

export const DefectReport = z
  .object({
    defects: z
      .array(
        z.object({
          /** The task whose code is wrong, or "qa" when a test QA wrote in this run is wrong. */
          owner: z.union([TaskId, z.literal("qa")]),
          description: Text,
        }),
      )
      .default([])
      .describe("One entry for each thing that has to be fixed. Empty only when outdated accounts for every failure"),
    /** Tests of the project's own that failed because the requirements changed what they expect. */
    outdated: z.array(OutdatedTests).max(12).default([]).describe("Tests that were there before this work and that an acceptance criterion makes untrue. Empty when there are none"),
  })
  .refine((r) => r.defects.length + r.outdated.length > 0, { message: "say what is wrong: at least one entry in defects, or in outdated" });
export type DefectReport = z.infer<typeof DefectReport>;

export const SecurityReview = z
  .object({ verdict: z.enum(["pass", "block"]), findings: z.array(Finding) })
  .refine((r) => r.verdict === "pass" || r.findings.length > 0, {
    message: "a block verdict needs at least one finding",
  });
export type SecurityReview = z.infer<typeof SecurityReview>;

export const ReleaseNote = z.object({
  title: Text,
  summary: Text,
  changes: z.array(Text).min(1),
  risks: z.array(Text),
});
export type ReleaseNote = z.infer<typeof ReleaseNote>;

export const ArtifactSchemas = {
  prd: Prd,
  architecture: Architecture,
  design_spec: DesignSpec,
  task_plan: TaskPlan,
  change_set: ChangeSet,
  review: Review,
  test_suite: TestSuite,
  test_update: TestUpdate,
  defect_report: DefectReport,
  security_review: SecurityReview,
  release_note: ReleaseNote,
} as const;

export type ArtifactKind = keyof typeof ArtifactSchemas;
export type ArtifactOf<K extends ArtifactKind> = z.infer<(typeof ArtifactSchemas)[K]>;

/** Produced by the engine from a real command, never by a model. */
export interface TestReport {
  passed: boolean;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  outputTail: string;
  /** Set where the tests pass as the work has them started, and what failed is those the project had, started as before: what the work altered of that. */
  startedAsBefore?: { path: string; said: string }[];
  /** Set where they pass, and what is held against the work is that not all of those the project had are run, or that one that fails does not count. */
  still?: StillRun;
}
