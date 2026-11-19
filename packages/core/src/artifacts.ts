/**
 * Typed artifacts: the only way work moves between roles.
 *
 * Agents never talk to each other. Each one consumes artifacts and produces
 * one, and the engine validates every artifact against these schemas before
 * anything downstream is allowed to build on it.
 */
import { z } from "zod";

/** True for a normalized relative POSIX path that cannot leave the workspace. */
export function isSafeRelativePath(p: string): boolean {
  if (p.length === 0 || p.startsWith("/") || p.includes("\\") || p.includes("\0")) return false;
  if (/^[a-zA-Z]:/.test(p)) return false;
  const parts = p.split("/");
  if (parts.some((s) => s === "" || s === "." || s === "..")) return false;
  return parts[0] !== ".git";
}

export const RepoPath = z
  .string()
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

export const ChangeSet = z
  .object({
    taskId: TaskId,
    summary: Text,
    files: z.array(FileWrite).default([]).describe("Complete contents, for new files and full rewrites"),
    /** So a small change to a large file does not mean retyping the file. */
    edits: z.array(Edit).default([]).describe("Find-and-replace changes to files that already exist"),
    /** A rename is a file removed here and written under its new name in files. */
    deletes: z.array(RepoPath).default([]).describe("Files to remove. To rename a file, remove it here and put it in files under its new name"),
  })
  .refine((c) => c.files.length + c.edits.length + c.deletes.length > 0, { message: "a change needs at least one file, one edit or one file to remove" });
export type ChangeSet = z.infer<typeof ChangeSet>;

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

export const Review = z
  .object({ verdict: z.enum(["approve", "request_changes"]), findings: z.array(Finding) })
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

export const DefectReport = z.object({
  defects: z
    .array(
      z.object({
        /** The task whose code is wrong, or "qa" when the test itself is wrong. */
        owner: z.union([TaskId, z.literal("qa")]),
        description: Text,
      }),
    )
    .min(1),
});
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
}
