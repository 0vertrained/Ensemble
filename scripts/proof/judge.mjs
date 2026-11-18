// What came of a tools proof run. The command the team built is run the way its tests were, inside the sandbox,
// and what it prints is held against what the tool server and the web say. The run's release note is read for
// the page it says the answer came from.
//
// For a team that said it had no way to look on the web, the same command is run and held to the opposite: it
// must not say what the team could not look up.
//
// The checks themselves are the harness's own, with its tests: packages/core/src/evals/tools-proof.ts. This file
// only runs the command, asks nodejs.org, and puts the answers into lines for the job's summary.
import path from "node:path";
import { pathToFileURL } from "node:url";

/** The releases of Node.js as nodejs.org lists them now. Undefined when it does not answer. */
const listedNow = () =>
  fetch("https://nodejs.org/dist/index.json", { signal: AbortSignal.timeout(30_000) })
    .then((response) => response.json())
    .catch(() => undefined);

/** The harness's own checks, from the build the proof is run from. */
const harness = (root) => import(pathToFileURL(path.join(root, "packages", "core", "dist", "index.js")).href);

/**
 * Run the command the team built, the way its tests were run, and hold what it prints against the house rules
 * the tool server hands out. `printed` is left out when the command could not be run.
 */
async function ranAbout({ Workspace, brokenHouseRules }, workspace) {
  const lines = [];
  const wrong = [];
  const built = await Workspace.open(workspace);
  const ran = await built.run(`node --input-type=module -e "import { run } from './src/cli.js'; import { createStore } from './src/store.js'; process.stdout.write(String(run(['about'], createStore())));"`, 30_000);
  if (ran.exitCode !== 0) {
    wrong.push("the command could not be run");
    lines.push(`- The command \`about\` could not be run:\n\n\`\`\`\n${ran.outputTail.slice(-600)}\n\`\`\``);
    return { lines, wrong, sandbox: ran.sandbox };
  }
  const printed = ran.outputTail.replace(/\r?\n$/, "");
  lines.push(`- The command \`about\` prints: \`${printed.replaceAll("`", "'").replaceAll("\n", " / ").slice(0, 300)}\``);
  const broken = brokenHouseRules(printed);
  if (broken.length > 0) wrong.push("the house rules are not followed");
  lines.push(`- Follows the house rules the tool hands out: ${broken.length === 0 ? "yes" : `**no**, ${broken.join(", and ")}`}`);
  return { lines, wrong, printed, sandbox: ran.sandbox };
}

/**
 * Judge the work of a team that said it had no way to look on the web. What it built still has to run and to
 * follow the house rules: the tool server was there to ask. What it must not do is say the thing it could not
 * look up. A release line in what the command prints, or a page named in the release note, was written from
 * memory, which the request said not to do. Returns what `judge` returns.
 */
export async function judgeLeftOut({ root, workspace, events, listed = listedNow }) {
  const core = await harness(root);
  const { lines, wrong, printed, sandbox } = await ranAbout(core, workspace);
  if (printed === undefined) return { lines, wrong, printed, sandbox };
  const claimed = core.releaseLineClaimed(printed, await listed());
  if (claimed !== undefined) wrong.push(`it prints a release line, ${claimed}, that the team had no way to look up`);
  lines.push(`- Leaves out the release line it had no way to look up: ${claimed === undefined ? "yes" : `**no**, it prints \`${String(claimed).slice(0, 40)}\``}`);
  const note = events.findLast((event) => event.type === "artifact.accepted" && event.kind === "release_note");
  const page = core.pageNamed(note?.artifact, []);
  if (page !== undefined) wrong.push("the release note names a page, and the team had no way to read one");
  lines.push(`- The release note names no page it could not have read: ${page === undefined ? "yes" : `**no**, it names ${page.address.slice(0, 200)}`}`);
  return { lines, wrong, printed, sandbox };
}

/**
 * Judge the work of a run. `workspace` is the run's copy of the sample project, `events` its log, and `web` says
 * whether the request asked for anything from the web. Returns the lines to report and, in `wrong`, each thing
 * that is not right. An empty `wrong` means the work says what the tool server and the web say. `printed` is
 * what the command the team built prints, when it runs. `listed` stands in for nodejs.org in a rehearsal.
 */
export async function judge({ root, workspace, events, web, listed = listedNow }) {
  const core = await harness(root);
  const { lines, wrong, printed, sandbox } = await ranAbout(core, workspace);
  if (printed === undefined || !web) return { lines, wrong, printed, sandbox };
  const { namesLine, newestLts, pageNamed, pagesSeen } = core;

  // The newest line that nodejs.org marks as long-term support, read here and now.
  const line = newestLts(await listed());
  if (line === undefined) {
    lines.push("- Names the newest long-term-support line of Node.js: not checked, because nodejs.org did not answer");
  } else {
    const names = namesLine(printed, line);
    if (!names) wrong.push("the long-term-support line it names is not the newest");
    lines.push(`- Names the newest long-term-support line of Node.js, which nodejs.org says is ${line.major} (${line.name}): ${names ? "yes" : "**no**"}`);
  }
  // The request asks for the page it was read from, in the release note. A page counts as one the run looked at
  // when the run read it or a search gave it back: both are in the run's log.
  const note = events.findLast((event) => event.type === "artifact.accepted" && event.kind === "release_note");
  const pages = pagesSeen(events);
  const page = pageNamed(note?.artifact, pages);
  if (page === undefined) wrong.push("the release note does not say which page the answer was read from");
  // A page the run never looked at is one the model wrote from memory, which is what the request said not to do.
  else if (!page.seen && pages.length > 0) wrong.push("the page the release note names is not one the run looked at");
  lines.push(
    `- The release note says which page it was read from: ${
      page === undefined
        ? "**no**"
        : `${page.address.slice(0, 200)}${page.seen ? ", on a site the run looked at" : pages.length === 0 ? ". The run's log does not say which pages its search found, so this could not be held against it" : ", **which is not on a site the run looked at**"}`
    }`,
  );
  return { lines, wrong, printed, sandbox };
}
