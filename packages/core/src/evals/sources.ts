/**
 * Fetching the project a benchmark task takes from a public repository.
 *
 * Such a task names two commits: the one it starts from, just before a real change, and the one that made the
 * change. Both are fetched with git, and nothing else: no install step, no hook and no filter of the project's
 * runs here. What comes out, under external/tasks/<id>/, is
 *
 *   base/          the project at the commit the task starts from
 *   hidden/        every test the real change added or changed, as the change left it: the checks it is scored by
 *   solution/      every other file the real change added or changed: the known answer
 *   fetched.json   which commits these are, what each folder holds, and the files the change removed
 *
 * Which files are tests is decided by the task's own testDir and testFiles, the same ones the team is told
 * and the work is scored by. A change that adds or changes no test cannot score a task, and one that removes
 * a test is not one this can take down, so both are refused.
 */
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { isTestPath, whereTestsGo } from "../project.js";
import { testsOf, type LoadedTask } from "./benchmark.js";

export interface FetchedSource {
  repo: string;
  base: string;
  fix: string;
  /** The tests the real change added or changed: what is in hidden/. */
  tests: string[];
  /** Every other file it added or changed: what is in solution/. */
  changed: string[];
  /** The files it removed. */
  removed: string[];
}

/** Where a repository is fetched from. */
export const githubUrl = (repo: string): string => `https://github.com/${repo}.git`;

/** The most a git command may print before it is cut short: a repository's whole list of changed files fits. */
const MOST_OUTPUT = 64 * 1024 * 1024;

function git(args: readonly string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    // Nothing is asked of anyone: a repository that is not there fails instead of waiting for a password.
    const child = spawn("git", args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "true" }, stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MOST_OUTPUT) out.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0 && size <= MOST_OUTPUT) resolve(Buffer.concat(out).toString("utf8"));
      else reject(new Error(`git ${args[0] ?? ""} failed: ${Buffer.concat(err).toString("utf8").trim().split("\n").slice(-3).join(" ") || `it printed more than ${MOST_OUTPUT} bytes`}`));
    });
  });
}

/** What changed between two commits, one entry a file: how (A, M, T or D), and whether it is a link to another repository. */
function changesOf(raw: string): { status: string; file: string; submodule: boolean }[] {
  // --raw -z gives ":<old mode> <new mode> <old id> <new id> <status>" and then the path, each ended by a NUL.
  const parts = raw.split("\0");
  const changes: { status: string; file: string; submodule: boolean }[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [oldMode, newMode, , , status] = (parts[i] ?? "").replace(/^:/, "").split(" ");
    const file = parts[i + 1] ?? "";
    if (file === "" || status === undefined) continue;
    changes.push({ status: status.charAt(0), file, submodule: oldMode === "160000" || newMode === "160000" });
  }
  return changes;
}

/**
 * Fetch one task's project, unless the copy already here is of the same commits. Says what was fetched, and
 * whether it was already here. `url` says where a repository is fetched from; tests point it at one of their own.
 */
export async function fetchSource(loaded: LoadedTask, url: (repo: string) => string = githubUrl): Promise<{ fetched: FetchedSource; already: boolean }> {
  const { task } = loaded;
  const source = task.source;
  const dir = loaded.fetched;
  if (source === undefined || dir === undefined) throw new Error(`${task.id} is written here, not taken from a repository`);
  const record = path.join(dir, "fetched.json");
  const had = await readFile(record, "utf8").then(
    (text) => JSON.parse(text) as FetchedSource,
    () => undefined,
  );
  if (had !== undefined && had.repo === source.repo && had.base === source.base && had.fix === source.fix) return { fetched: had, already: true };

  await rm(dir, { recursive: true, force: true });
  const scratch = path.join(dir, "git");
  await mkdir(scratch, { recursive: true });
  try {
    await git(["init", "-q"], scratch);
    await git(["fetch", "-q", "--no-tags", "--depth", "1", url(source.repo), source.base, source.fix], scratch);

    const layout = testsOf(task);
    const tests: string[] = [];
    const changed: string[] = [];
    const removed: string[] = [];
    for (const change of changesOf(await git(["diff", "--raw", "-z", "--no-renames", "--no-abbrev", source.base, source.fix], scratch))) {
      if (change.submodule) throw new Error(`the change moves ${change.file}, which is another repository inside this one, and this cannot fetch it`);
      const test = isTestPath(layout, change.file);
      if (change.status === "D") {
        if (test) throw new Error(`the change removes the test ${change.file}, and a task whose change removes a test cannot be scored here`);
        removed.push(change.file);
      } else (test ? tests : changed).push(change.file);
    }
    if (tests.length === 0) throw new Error(`the change adds or changes no test ${whereTestsGo(layout)}, so nothing would score the task`);
    if (changed.length === 0 && removed.length === 0) throw new Error("the change touches nothing but tests, so there is nothing for anyone to do");

    // Every file of the project at the start, then the files the change left, each to the folder it belongs in.
    const into = (folder: string): string => `${path.join(dir, folder)}${path.sep}`;
    await git(["read-tree", source.base], scratch);
    await git(["checkout-index", "-a", "-f", `--prefix=${into("base")}`], scratch);
    await git(["read-tree", source.fix], scratch);
    await git(["checkout-index", "-f", `--prefix=${into("hidden")}`, "--", ...tests], scratch);
    if (changed.length > 0) await git(["checkout-index", "-f", `--prefix=${into("solution")}`, "--", ...changed], scratch);
    else await mkdir(path.join(dir, "solution"), { recursive: true });

    const fetched: FetchedSource = { repo: source.repo, base: source.base, fix: source.fix, tests, changed, removed };
    await writeFile(record, JSON.stringify(fetched, null, 2) + "\n", "utf8");
    return { fetched, already: false };
  } catch (error) {
    // Half a copy is worse than none: the task would run on whatever was fetched before it stopped.
    await rm(dir, { recursive: true, force: true });
    throw error;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
