import { heldSaid, isWorse, ROLES, stillSaid, unrunSaid, type AlteredStart, type OnOldCode, type RunEvent, type RunView, type StillRun, type Unrun } from "@ensemble/core";

/** Names joined as a sentence would join them: "a", "a and b", "a, b and c". */
const listed = (names: readonly string[]): string => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

const subject = (s: string | undefined): string => (s === undefined ? "" : ` ${s}`);

const TOOL_VERBS: Record<string, string> = {
  list_files: "listed", read_file: "read", search: "searched for", wiki_search: "searched the wiki for", wiki_read: "read the wiki page",
  outline: "read the outline of", find_symbol: "looked up", find_code: "searched the code for", find_tests: "was shown",
  web_search: "searched the web for", web_read: "read the web page", mcp: "used the tool", run: "ran",
};
/** What the project's tests did once they were started as before the run. */
const asBefore = (one: { exitCode: number | null }, needed?: true): string => `; started as before they end with exit ${one.exitCode}${needed === true ? ", which hides none of them" : ""}`;
/** What a count says of the tests the project had, where not all of them are run any more, or one that fails does not count. */
const stillIn = (still: StillRun | undefined): string => (still === undefined || !isWorse(still) ? "" : `. ${stillSaid(still, "the project had").slice(0, -1)}`);
/** What is said of the tests that the work brings: they prove nothing, or some of them fail without it, as it should be. */
const ownIn = ({ unrun, oldCode }: { unrun?: Unrun; oldCode?: OnOldCode }): string => (unrun !== undefined ? `. ${unrunSaid(unrun).slice(0, -1)}` : oldCode !== undefined ? `. ${heldSaid(oldCode).slice(0, -1)}` : "");
/** Most files named that have them started another way: a project of many packages may have one in every package. */
const ALTERED_NAMED = 6;
const alteredIn = (start: readonly AlteredStart[]): string =>
  `${start.slice(0, ALTERED_NAMED).map((one) => `${one.path} ${one.said}`).join("; ")}${start.length > ALTERED_NAMED ? `; and ${start.length - ALTERED_NAMED} more` : ""}`;

/** One human-readable line per event, or null for events too chatty to print. */
export function describe(event: RunEvent): string | null {
  switch (event.type) {
    case "run.started":
      return `RUN    "${event.request.title}" with ${event.harness === "aider" ? "Aider" : event.alone === true ? "one agent alone" : event.first === true ? "one agent first" : `${event.developers} developer${event.developers === 1 ? "" : "s"}`}${event.without === undefined || event.without.length === 0 ? "" : `, without its ${listed(event.without.map((role) => ROLES[role].title.replace(/^[A-Z][a-z]/, (first) => first.toLowerCase())))}`}${event.by === undefined ? "" : `, started by the standing order "${event.by}"`}`;
    case "stage.started":
      return `STAGE  ${event.stage.replaceAll("_", " ")}`;
    case "stage.skipped":
      return `STAGE  ${event.stage} skipped: ${event.reason}`;
    case "agent.called":
      return `  ${event.agent} -> ${event.kind}${subject(event.subject)}${event.attempt > 1 ? ` (attempt ${event.attempt})` : ""}`;
    case "artifact.rejected":
      return `  REJECTED ${event.kind}${subject(event.subject)} from ${event.agent}: ${event.errors.join("; ")}`;
    case "tool.used": {
      const target = event.tool === "list_files" && event.target === "." ? "the repository" : event.target;
      return `  ${event.agent} ${TOOL_VERBS[event.tool] ?? "asked for"} ${target}${event.ok ? "" : event.tool === "run" && event.chars > 0 ? " (it failed)" : " (nothing shown)"}`;
    }
    case "tool.asked":
      return `  WAITING for your answer: ${event.agent} wants to use ${event.server}.${event.tool}`;
    case "tool.answered":
      return `  ${event.allowed ? "ALLOWED" : "NOT ALLOWED"} by ${event.by}${event.via === undefined ? "" : ` (${event.via})`}`;
    case "task.assigned":
      return `  ${event.taskId} assigned to ${event.agent}`;
    case "gate.evaluated":
      return `  GATE ${event.gate}${subject(event.subject)}: ${event.passed ? "pass" : "FAIL"} (${event.detail})`;
    case "rework.requested":
      return `  REWORK ${event.taskId} round ${event.round}, from ${event.source}: ${event.reasons.join(" | ")}`;
    case "draft.kept":
      return `  KEPT   ${event.taskId} goes on as draft ${event.draft} had it, which had passed: ${event.why}`;
    case "files.written":
      return `  ${event.agent} wrote ${event.paths.join(", ") || "nothing"}${(event.removed ?? []).length > 0 ? `, removed ${(event.removed ?? []).join(", ")}` : ""}`;
    case "trial.ran":
      return `  TRIED  ${event.taskId} at a desk: \`${event.command}\` -> exit ${event.exitCode} in ${event.durationMs} ms (${event.before} before the change${(event.asBefore ?? []).length > 0 ? `, with ${(event.asBefore ?? []).join(", ")} as before the run` : ""}${(event.leftOut ?? []).length > 0 ? `, without ${(event.leftOut ?? []).join(", ")}, which waits for another task` : ""}${(event.unfinished ?? []).length > 0 ? `, and ${(event.unfinished ?? []).join(", ")} waits for another task` : ""}${(event.onlyOwn ?? []).length > 0 ? `, and fails only for its own test files: ${(event.onlyOwn ?? []).join(", ")}` : ""}${(event.start ?? []).length > 0 ? `, ${(event.start ?? []).every((one) => one.landed === true) ? "with the project's tests started another way by earlier work" : "and starts the project's tests another way"}: ${alteredIn(event.start ?? [])}${event.oldStart === undefined ? "" : asBefore(event.oldStart, event.startNeeded)}` : ""}${stillIn(event.still)}${ownIn(event)})`;
    case "update.tried":
      return `  TRIED  ${event.file} as QA changed it, on the project as it was: \`${event.command}\` -> exit ${event.exitCode} in ${event.durationMs} ms${event.exitCode === 0 ? " (it shows nothing new)" : event.timedOut || event.exitCode === null ? "" : " (as it should)"}`;
    case "commit.made":
      return `  COMMIT ${event.sha.slice(0, 7)} on ${event.branch}: ${event.message}`;
    case "branch.added":
      return `BRANCH ${event.branch} added in the project's folder: ${event.commits} commit(s) on top of ${event.base.slice(0, 7)}`;
    case "pull_request.opened":
      return `PULL REQUEST ${event.repo}#${event.number}${event.draft ? " (draft)" : ""}: ${event.url}`;
    case "pull_request.read":
      return `READ   ${event.repo}#${event.number} (${event.state}): ${event.said} said, ${event.changes} asking for changes, ${event.failing} failing, ${event.pending} still running`;
    case "pull_request.updated":
      return `PUSHED ${event.commits} commit(s) to ${event.repo}#${event.number}, on ${event.branch}`;
    case "command.ran":
      return `  RAN \`${event.command}\` -> exit ${event.exitCode} in ${event.durationMs} ms${event.sandbox === undefined ? "" : event.sandbox === "none" ? " (not isolated)" : " (isolated)"}${event.oldStart === undefined ? "" : asBefore(event.oldStart, event.startNeeded)}${stillIn(event.still)}${ownIn(event)}`;
    case "project.read":
      return `READ   ${event.stack ?? "a project nothing was recognised in"}: tests \`${event.test.command}\` (${event.test.from})${event.rules === undefined ? "" : event.rules.path === "" ? `, rules in ${event.rules.more} of its folders` : `, rules from ${event.rules.path}`}`;
    case "project.built":
      return `BUILT  \`${event.command}\` -> exit ${event.exitCode} in ${event.durationMs} ms${event.timedOut ? " (ran out of time)" : ""}`;
    case "roles.instructed":
      return `ROLES  your standing instructions: ${Object.keys(event.roles).join(", ")}`;
    case "team.sized":
      return `TEAM   ${event.size === "one" ? "a job for one agent and a reviewer" : event.size === "small" ? "a small job, for one developer and a reviewer" : "the whole team"}: ${event.why}${event.by === "you" ? " (asked for)" : " (counted by the harness)"}`;
    case "handed.over":
      return `TEAM   takes over from the one agent${event.by === "agent" ? ", which says" : ""}: ${event.why}`;
    case "plan.made":
      return `PLAN   made by the harness from the design: ${event.plan.tasks.map((task) => task.id).join(", ")}`;
    case "code.mapped":
      return `MAP    ${event.files} ${event.files === 1 ? "file" : "files"} of code, ${event.symbols} ${event.symbols === 1 ? "definition" : "definitions"}${event.partial ? " (part of the project: it is larger than the map holds)" : ""}`;
    case "approval.requested":
      return `  WAITING for your approval of the ${event.gate}${(event.cannotDo ?? 0) > 0 ? `. The team says it cannot do ${event.cannotDo === 1 ? "one thing" : `${event.cannotDo} things`} that was asked for` : ""}${(event.outdated ?? 0) > 0 ? `. It changes tests the project has, in ${event.outdated === 1 ? "one file" : `${event.outdated} files`}` : ""}`;
    case "approval.resolved":
      return `  ${event.approved ? "APPROVED" : "DECLINED"} by ${event.by}${event.via === undefined ? "" : ` (${event.via})`}`;
    case "run.finished":
      return `DONE   ${event.status}${event.reason === undefined ? "" : `: ${event.reason}`}${(event.cannotDo ?? 0) > 0 ? `, with ${event.cannotDo === 1 ? "one thing" : `${event.cannotDo} things`} that was asked for not done` : ""}${(event.testsChanged ?? 0) > 0 ? `, with ${event.testsChanged === 1 ? "one test file" : `${event.testsChanged} test files`} the project had changed for it` : ""}${(event.remarks ?? 0) > 0 ? `, with ${event.remarks === 1 ? "one remark" : `${event.remarks} remarks`} of the reviewer's to judge` : ""}${event.start === undefined ? "" : `, ${event.start.altered.length === 0 ? "and not all of the project's tests count with it" : `with the project's tests started another way than before: ${alteredIn(event.start.altered)}`}${event.start.before === undefined ? "" : `. Started as before, ${event.start.before === "passed" ? "they pass as well" : event.start.before === "needed" ? "the command fails, which hides none of them" : "they fail"}`}${stillIn(event.start.still)}`}${ownIn(event)}`;
    default:
      return null;
  }
}

export function summarize(view: RunView): string {
  const lines = [
    `Status        ${view.status}${view.reason === undefined ? "" : ` (${view.reason})`}`,
    `Model calls   ${view.modelCalls} (${view.rejectedArtifacts} rejected and retried)`,
    `Tokens        ${view.tokens}`,
  ];
  if (view.lookups > 0) lines.splice(2, 0, `Lookups       ${view.lookups} (files read, listed or searched)`);
  // Cost is shown only when the models have a price; flat-rate plans are tracked in tokens.
  const priced = view.costUsd > 0;
  if (priced) lines.push(`Cost          $${view.costUsd.toFixed(4)}`);
  for (const [role, tokens] of Object.entries(view.tokensByRole).sort((a, b) => b[1] - a[1])) {
    const cost = priced ? `  $${(view.costByRole[role as keyof typeof view.costByRole] ?? 0).toFixed(4)}` : "";
    lines.push(`  ${role.padEnd(14)}${String(tokens).padStart(8)} tokens${cost}`);
  }
  lines.push(`Test runs     ${view.testRuns.map((t) => (t.passed ? "pass" : "fail")).join(" -> ") || "none"}`);
  for (const [id, task] of Object.entries(view.tasks)) {
    lines.push(`Task ${id}      ${task.status.replaceAll("_", " ")}, ${task.agent}, ${task.reworkRounds} rework round(s)`);
  }
  lines.push(`Files         ${view.filesWritten.join(", ") || "none"}`);
  return lines.join("\n");
}
