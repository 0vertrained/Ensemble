/**
 * One agent with a job to itself: who it is told it is, what it is asked for, and how much a job for one may come to.
 *
 * Eleven changes to public projects were given to the team and to one agent alone. Both made all of them, and the
 * one agent did it for less than a quarter of the money. So where a run sizes the team to the job, one agent has
 * the job first, and a reviewer reads what it did. No requirements, design or plan are written for that. What is
 * too much for one goes to the team, which starts from the project as it was, and whose plan waits for its owner.
 */
import type { Change } from "./artifacts.js";
import { unifiedDiff } from "./diff.js";

/** The task such a job is in the log. A plan numbers its tasks from one, so none of a team's goes by this. */
export const ONE_AGENT_TASK = "T-0";

/** How many roles' looking the one agent does: the product owner's, the architect's, the developer's and QA's. */
export const ONE_AGENT_LOOKS = 4;

/**
 * How much a job for one agent may change: lines added and taken away, those of tests not counted. It is counted on
 * the change itself, and not on what anyone thought it would come to. Above it, the job's owner sees a plan first.
 */
export const SMALL_LINES = 200;

/** Who the one agent is told it is. */
export const ONE_AGENT_FRAMING =
  "You are a software engineer with a change to a project to yourself. You read the request and the code, decide " +
  "what to change, change it, and write the tests that prove it does what was asked. When the tests fail, you " +
  "find the cause and fix it, in the code or in a test that is wrong. A reviewer reads your change before it lands.";

/** When it gives the job to the team. */
export const HAND_OVER =
  `The job is yours only while it is small and clear. There is a team that takes any other: it writes requirements ` +
  `and a plan, which the job's owner reads before any code is written. Hand the job over as soon as you see that ` +
  `the change would come to more than about ${SMALL_LINES} lines besides its tests, that it needs a screen to be ` +
  `designed, that the request leaves open something its owner has to decide, or that it asks for something you ` +
  `have no means for, such as looking a thing up on the web when none of your tools can. Do not hand it over ` +
  `because the project is large or new to you.`;

/**
 * What it is asked before the job is taken from it, once. In a run of 27 jobs one gave its job away with the words that it
 * did not need a team, and another was about to because a request for a tool had gone wrong.
 */
export const sureToHandOver = (why: string): string =>
  `You are about to give this job away: "${why}". A team then writes requirements, a design and a plan for it, which its owner waits ` +
  `for and pays several times over. That is right only where one of these holds: the change comes to more than about ${SMALL_LINES} ` +
  `lines besides its tests, it needs a screen to be designed, the request leaves open something its owner has to decide, or it asks ` +
  `for something you have no means for. If one does, send hand_over again and say which, and what shows it. If none does, the job is ` +
  `yours: look at what you need, and send your change. Code you have not read yet, and a request for a tool that went wrong, are no ` +
  `reason: ask for it again.`;

/** What it is asked, once, where its change comes to more than a job for one has. A slip can make a small change a large one. */
export const isAllOfThat = (lines: number, files: number): string =>
  `Your change comes to ${lines} lines in ${files === 1 ? "one file" : `${files} files`}, tests not counted, and a job for one agent has ${SMALL_LINES} at most. ` +
  `Sent as it is, it goes to a team that begins again from nothing. If the request can be met with less, send that: a file that is ` +
  `written anew where an edit would do counts in full, and so do lines of which only the spaces changed. If it cannot, send the same change again.`;

/** What it is asked once, by how the question reads. */
const ASKED_ONCE = {
  hand_over: /^You are about to give this job away: /,
  size: /^Your change comes to \d+ lines /,
  tests: /^Nothing in your change is a test\. /,
  values: /, and no test has (?:it|them) written out/,
};

/** Which of those it has been asked already, from what the log says it was told: a run that is continued asks none of them again. */
export const askedAlready = (told: readonly string[]): string[] => Object.entries(ASKED_ONCE).flatMap(([what, reads]) => (told.some((one) => reads.test(one)) ? [what] : []));

/** What the one agent is asked for, in its first round and in the ones after. */
export function oneAgentInstructions(o: {
  /** Whether it has sent a change already, and what follows is on top of that. */
  again: boolean;
  /** Where the project keeps its tests, and how one is written there when that is known. */
  tests: string;
  testStyle: string;
  testCommand: string;
  /** Whether it can run commands at a desk, and whether its change is tried before a reviewer reads it. */
  commands: boolean;
  trial: boolean;
}): string {
  return (
    (o.again
      ? `Your change so far is shown above, and so is what came of it. Find the cause, in your code or in a test that ` +
        `is wrong, and send a change set that puts it right. It goes on top of your change so far: read_file shows ` +
        `every file as you left it, and an edit applies to that. Send only what changes now. `
      : `Do what the request asks, in this project. First look at what you will change and what depends on it` +
        (o.commands ? `, and run commands at your desk where that tells you more` : "") +
        `. Then send one change set with everything the request needs: the change, and tests that prove each thing ` +
        `it asks for and fail without it. Tests live ${o.tests}` +
        (o.testStyle === "" ? "" : `, and are run like this: ${o.testStyle}`) +
        `. Write them the way the ones already there are written. `) +
    `Where the request gives an exact value, such as a message or a number, a test holds the result to that value, ` +
    `written out in the test. Never work an expected value out the way the code would. Everything that works today ` +
    `must keep working, and the tests that are there say what does: change one only where the request contradicts ` +
    `it, and say so in your summary. To change a file that exists, use edits: each names the file, text that appears ` +
    `in it once, and what to put in its place. Keep each edit small. Use files, with complete contents, for a new ` +
    `file or one you rewrite from top to bottom, and deletes to remove one. Use ${ONE_AGENT_TASK} as the taskId. In ` +
    `summary, say what the change does and why, for whoever reads about it later` +
    (o.again ? `: all of your change as it is now, and not only what you put right.` : `.`) +
    (o.trial ? ` Before a reviewer reads your change, the harness runs \`${o.testCommand}\` on a copy of the project with it applied.` : "")
  );
}

/** What a change comes to: the lines it adds and takes away, and the files they are in, those of tests not counted. */
export function sizeOf(change: Pick<Change, "files" | "deletes">, before: ReadonlyMap<string, string>, isTest: (path: string) => boolean): { lines: number; files: number } {
  const now = [...change.files.map((file) => [file.path, file.content] as const), ...(change.deletes ?? []).map((path) => [path, undefined] as const)];
  const changed = now.filter(([path, content]) => !isTest(path) && before.get(path) !== content);
  const linesOf = (path: string, content = ""): number => unifiedDiff(before.get(path) ?? "", content, 0).split("\n").filter((line) => /^[+-]/.test(line)).length;
  return { files: changed.length, lines: changed.reduce((sum, [path, content]) => sum + linesOf(path, content), 0) };
}
