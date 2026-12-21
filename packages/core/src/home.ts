/**
 * Home: a run's work put on a branch in the folder its project was copied from.
 *
 * A team works on a copy, and what it did is kept as commits beside that copy (see `ledger`). Once the run is
 * over, and only on a person's press, those commits can be added to the folder's own git repository, on a new
 * branch. That branch is all that is ever written there. The folder's files, what is staged in it, the branch
 * that is checked out and every other branch stay as they are.
 *
 * The branch is worked out first, beside the folder, in a repository of its own that is handed a copy of what
 * the work needs from it. The run's commits are laid on the commit the folder stood at when the run began, which
 * is what the team worked from, or on its latest one when they do not fit there. Only when every one of them
 * fits is anything handed over, and the branch is made new or not at all: one that is there is never moved.
 *
 * The folder may have come from anywhere, so no program its git settings name is started, and nothing is asked
 * of any other machine: no hook, no filter, no fetch. The calls made there read, take in finished commits, and
 * add the one branch.
 */
import { access, constants, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { git, gitBytes, type GitCall } from "./git.js";
import { TEAM_AUTHOR, type GitLedger } from "./ledger.js";

/** The branch as it would stand in the folder. */
export interface HomeBranch {
  branch: string;
  /** The commit it starts at, with the first line of its message. */
  base: { sha: string; title: string };
  /** How many commits of the run's are on it. */
  commits: number;
  /** It starts somewhere other than where the run began, and the files there are not the ones the team worked from. */
  moved: boolean;
  /** Files that held changes when the run began that the commit it stood at does not have. The team worked with them, and they are not on the branch. */
  uncommitted: string[];
  /** Where it starts and what the team had that is not on it, in words, for whoever is asked whether to add it. */
  says: string;
}

/** Whether a run's work can be put on a branch in a folder as things stand: it can, it is there, or why not. */
export type HomeStanding = ({ can: true } & HomeBranch) | { can: false; there: true; branch: string } | { can: false; there: false; why: string };

/** Where a folder is in git. */
interface Place {
  /** The folder's own path in its repository, with no "/" at its end. Empty at the top. */
  under: string;
  /** The commit that is checked out. */
  head: string;
}

/** One commit of the run's, and the files it wrote or removed. */
interface Piece {
  sha: string;
  files: string[];
}

/** The first git that can lay a change on a commit without a folder of files to do it in. */
const NEEDS = { major: 2, minor: 32 };
const SHA = /^[0-9a-f]{40}$/;
const NO_COMMIT = "0".repeat(40);
/** One line that git printed, without the line's end. A folder's name may have spaces at either side of it. */
const line = (printed: string): string => printed.replace(/\r?\n$/, "");
const words = (error: unknown): string => (error instanceof Error ? error.message : String(error));
/** What git said, short enough to pass on. */
const brief = (said: string): string => said.replace(/\s+/g, " ").slice(0, 300);
/** A few names in words: every one of up to three, and of a longer list how many more there are. */
export const fewNames = (names: readonly string[]): string => {
  const shown = names.slice(0, 3);
  const more = names.length - shown.length;
  if (more > 0) return `${shown.join(", ")} and ${more} more`;
  return shown.length < 2 ? (shown[0] ?? "") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1) ?? ""}`;
};

/** How git is called in the folder itself. A repository can be set up to fetch what it lacks when it is read, and is not let. */
const inside = (folder: string): GitCall => ({ cwd: folder, home: "/dev/null", author: TEAM_AUTHOR, env: { GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1", GIT_OPTIONAL_LOCKS: "0" } });
/** Ask the folder's own repository something, or add to it. */
const at = (folder: string, ...args: string[]): Promise<string> => git(args, inside(folder));
const yes = (asked: Promise<unknown>): Promise<boolean> =>
  asked.then(
    () => true,
    () => false,
  );

async function placeOf(folder: string): Promise<Place | { why: string }> {
  if (!(await stat(folder).then((s) => s.isDirectory(), () => false))) return { why: `${folder} is not there any more.` };
  try {
    await at(folder, "rev-parse", "--show-toplevel");
  } catch (error) {
    const said = words(error);
    if (said.includes("ENOENT")) return { why: "git is not on this machine." };
    if (/dubious ownership/i.test(said)) return { why: `${folder} belongs to another account on this machine, so git leaves it alone.` };
    if (/not a git repository/i.test(said)) return { why: `${folder} is not kept in git, so there is no branch to put the work on.` };
    return { why: `git will not work in ${folder}: ${brief(said)}` };
  }
  const under = line(await at(folder, "rev-parse", "--show-prefix")).replace(/\/$/, "");
  const head = await at(folder, "rev-parse", "--verify", "--quiet", "HEAD^{commit}").then(line, () => "");
  if (head === "") return { why: `Nothing has been committed in ${folder} yet, so there is nothing for a branch to start from.` };
  if (!SHA.test(head)) return { why: `${folder} is kept in a git repository of the newer kind, with SHA-256 ids, and the app cannot work with those yet.` };
  return { under, head };
}

/** The commit a folder stands at, to be kept when a run begins on a copy of it. Undefined where git has none to give. */
export async function commitOf(folder: string): Promise<string | undefined> {
  const place = await placeOf(folder).catch(() => undefined);
  return place === undefined || "why" in place ? undefined : place.head;
}

/** Whether the app may write where the folder's repository keeps its commits and its branches. On a server it is often let read a folder and no more. */
async function mayAdd(folder: string): Promise<boolean> {
  const kept = path.resolve(folder, line(await at(folder, "rev-parse", "--git-common-dir")));
  return yes(Promise.all(["", "objects", "refs"].map((name) => access(path.join(kept, name), constants.W_OK))));
}

/** Whether a commit is still part of the folder's history: behind what is checked out, or on another branch. */
async function isKept(folder: string, sha: string, head: string): Promise<boolean> {
  if (sha === head || (await yes(at(folder, "merge-base", "--is-ancestor", sha, head)))) return true;
  return (await at(folder, "for-each-ref", "--count=1", `--contains=${sha}`, "refs/heads", "refs/remotes").catch(() => "")) !== "";
}

/** The repository a branch is worked out in. It reads the run's commits where they are, and is handed a copy of what it needs of the folder's. */
class Beside {
  private readonly taken: string[] = [];

  private constructor(
    private readonly dir: string,
    private readonly store: string,
  ) {}

  static async open(dir: string, reads: string): Promise<Beside> {
    const beside = new Beside(dir, path.join(dir, "git"));
    await git(["init", "--quiet", "--bare", beside.store], beside.call);
    await mkdir(path.join(beside.store, "objects", "info"), { recursive: true });
    // Written the way git quotes a name, so that no folder's name can be read as anything but one.
    await writeFile(path.join(beside.store, "objects", "info", "alternates"), `"${reads.replace(/[\\"]/g, "\\$&").replaceAll("\n", "\\n")}"\n`, "utf8");
    return beside;
  }

  private get call(): GitCall {
    return { cwd: this.dir, home: this.dir, author: TEAM_AUTHOR };
  }

  git(...args: string[]): Promise<string> {
    return git([`--git-dir=${this.store}`, ...args], this.call);
  }

  /**
   * Take from the folder what laying the work on one of its commits needs, and no more: the commit, what each of
   * its folders holds, and the files the work touches. It is copied and not read where it lies: git marks an
   * object it meets again as lately used, and looking would leave a trace in the folder.
   */
  async take(folder: string, base: string, files: readonly string[]): Promise<void> {
    const wanted = await at(folder, "rev-list", "--objects", "--no-object-names", "--no-walk", "--filter=blob:none", base);
    const touched = files.length === 0 ? "" : await at(folder, "ls-tree", "-r", "-z", "--full-tree", base, "--", ...files);
    const blobs = touched.split("\0").flatMap((entry) => /^\d+ blob ([0-9a-f]{40})\t/.exec(entry)?.[1] ?? []);
    const pack = await gitBytes(["pack-objects", "--quiet", "--stdout", "--window=0"], { ...inside(folder), input: `${wanted}${blobs.map((blob) => `${blob}\n`).join("")}`, most: 1_000_000_000 });
    await git([`--git-dir=${this.store}`, "index-pack", "--stdin"], { ...this.call, input: pack });
    // As far as this repository goes, history begins there.
    this.taken.push(base);
    await writeFile(path.join(this.store, "shallow"), `${this.taken.join("\n")}\n`, "utf8");
  }

  /** The files that differ between two trees, each with whether it was added (A), removed (D) or changed. */
  async between(a: string, b: string): Promise<{ how: string; path: string }[]> {
    const parts = (await this.git("diff-tree", "-r", "--name-status", "--no-renames", "-z", a, b)).split("\0");
    const found: { how: string; path: string }[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) found.push({ how: parts[i] ?? "", path: parts[i + 1] ?? "" });
    return found;
  }

  /**
   * Lay the run's commits on `base`, one after the other. Each is the commit the run made with nothing of it
   * changed but what it stands on: the same words, the same name on it, the same time. So the same work on the
   * same commit always gives the same branch. One that changes nothing there is left out. Gives back the one
   * that did not fit when one does not.
   */
  async lay(pieces: readonly Piece[], base: string, under: string): Promise<{ tip: string; made: number } | { misfit: Piece }> {
    await this.git("read-tree", base);
    let tip = base;
    let tree = line(await this.git("rev-parse", `${base}^{tree}`));
    let made = 0;
    const file = path.join(this.dir, "one");
    for (const piece of pieces) {
      await this.git("diff-tree", "-r", "-p", "--binary", "--full-index", `--output=${file}`, `${piece.sha}^`, piece.sha);
      if ((await stat(file)).size > 0) {
        // Where the folder's file is not the one the team changed, git merges the change into it, or says it cannot.
        const fits = await yes(this.git("apply", "--cached", "--3way", "--whitespace=nowarn", ...(under === "" ? [] : [`--directory=${under}`]), file));
        if (!fits) return { misfit: piece };
      }
      // Files the work does not touch were not taken, and need not be here.
      const next = line(await this.git("write-tree", "--missing-ok"));
      if (next === tree) continue;
      const kept = await this.git("cat-file", "commit", piece.sha);
      const moved = kept.replace(/^tree [0-9a-f]{40}\n(?:parent [0-9a-f]{40}\n)*/, `tree ${next}\nparent ${tip}\n`);
      await writeFile(file, moved, "utf8");
      tip = line(await this.git("hash-object", "-t", "commit", "-w", file));
      tree = next;
      made += 1;
    }
    return { tip, made };
  }

  /** Write a branch out as one file: its name, and every commit on it after `base`. */
  async bundled(branch: string, tip: string, base: string): Promise<string> {
    const file = path.join(this.dir, "branch.bundle");
    await this.git("update-ref", `refs/heads/${branch}`, tip);
    await this.git("bundle", "create", "--quiet", file, `refs/heads/${branch}`, `^${base}`);
    return file;
  }
}

/**
 * The files among these that git keeps as they are. One it keeps through a filter, as Git LFS does, never looks
 * the same in a folder as in a commit, so that it differs says nothing about whether anybody changed it.
 */
async function keptPlain(folder: string, files: { how: string; path: string }[]): Promise<{ how: string; path: string }[]> {
  if (files.length === 0) return files;
  const parts = await git(["check-attr", "-z", "--stdin", "filter"], { ...inside(folder), input: files.map((one) => `${one.path}\0`).join("") }).then((printed) => printed.split("\0"), () => []);
  const filtered = new Set<string>();
  for (let i = 0; i + 2 < parts.length; i += 3) if (!["unspecified", "unset"].includes(parts[i + 2] ?? "")) filtered.add(parts[i] ?? "");
  return files.filter((one) => !filtered.has(one.path));
}

function startSays(base: { sha: string; title: string }, began: boolean, moved: boolean, uncommitted: readonly string[]): string {
  const at = `${base.sha.slice(0, 7)}, "${base.title}"`;
  if (moved) return `It starts at the folder's latest commit, ${at}. The team worked from files that were not the same, so run your tests on the branch.`;
  const start = `It starts at ${at}, ${began ? "the commit the folder stood at when the run began" : "which has the very files the run began from"}.`;
  if (uncommitted.length === 0) return start;
  return `${start} ${fewNames(uncommitted)} held changes then that were not committed: the team worked with them, and they are not on the branch.`;
}

async function settle(ledger: GitLedger, folder: string, from: string | undefined, add: boolean): Promise<HomeStanding> {
  const cannot = (why: string): HomeStanding => ({ can: false, there: false, why });
  const place = await placeOf(folder);
  if ("why" in place) return cannot(place.why);

  const { branch } = ledger;
  const has = (name: string): Promise<boolean> => yes(at(folder, "rev-parse", "--verify", "--quiet", `refs/heads/${name}`));
  if (await has(branch)) return { can: false, there: true, branch };
  // git keeps branches the way a disk keeps files: there is no "ensemble/one" beside an "ensemble".
  const above = branch.includes("/") ? branch.slice(0, branch.indexOf("/")) : "";
  if (above !== "" && (await has(above))) return cannot(`${folder} has a branch named ${above}, and git cannot keep one named ${branch} beside it. Rename yours, and look again.`);

  const version = /(\d+)\.(\d+)/.exec(await at(folder, "version"));
  const [major, minor] = [Number(version?.[1]), Number(version?.[2])];
  if (major < NEEDS.major || (major === NEEDS.major && minor < NEEDS.minor)) {
    return cannot(`Putting the work on a branch takes git ${NEEDS.major}.${NEEDS.minor} or newer, and this machine has ${major}.${minor}.`);
  }
  if (!(await mayAdd(folder))) return cannot(`The app may read ${folder} and may not write there, so it cannot add a branch to it.`);

  const own = await ledger.ahead();
  const first = own[0];
  if (first === undefined) return cannot("This run recorded no commits, so there is nothing to put on a branch.");

  // Where the run began, which is what the team worked from, and then where the folder is now.
  const starts = [...(from !== undefined && SHA.test(from) && (await isKept(folder, from, place.head)) ? [from] : []), place.head];
  const dir = await mkdtemp(path.join(os.tmpdir(), "ensemble-branch-"));
  try {
    const beside = await Beside.open(dir, ledger.objects);
    const pieces: Piece[] = [];
    for (const { sha } of own) pieces.push({ sha, files: (await beside.between(`${sha}^`, sha)).map((one) => one.path) });
    const touched = [...new Set(pieces.flatMap((piece) => piece.files))].map((file) => (place.under === "" ? file : `${place.under}/${file}`));
    let misfits: string[] | undefined;
    for (const base of new Set(starts)) {
      const there = `${base}:${place.under}`;
      // A folder can be inside a repository that was never told of it.
      if ((await at(folder, "cat-file", "-t", there).then(line, () => "")) !== "tree") continue;
      await beside.take(folder, base, touched);
      const apart = await beside.between(there, `${first.sha}^^{tree}`);
      const laid = await beside.lay(pieces, base, place.under);
      if ("misfit" in laid) {
        const differing = new Set(apart.map((one) => one.path));
        const met = laid.misfit.files.filter((one) => differing.has(one));
        misfits = met.length > 0 ? met : laid.misfit.files;
        continue;
      }
      if (laid.made === 0) return cannot(`Everything this run did is in what ${folder} has committed already.`);
      if (add) {
        try {
          await at(folder, "bundle", "unbundle", await beside.bundled(branch, laid.tip, base));
          // Made new, or not at all: a branch of that name that came in between is a refusal.
          await at(folder, "update-ref", "-m", "ensemble: the work of a run, on a branch of its own", `refs/heads/${branch}`, laid.tip, NO_COMMIT);
        } catch (error) {
          if (await has(branch)) return { can: false, there: true, branch };
          return cannot(`git could not add the branch to ${folder}: ${brief(words(error))}`);
        }
      }
      const start = { sha: base, title: line(await beside.git("log", "-1", "--format=%s", base)) };
      const told = await keptPlain(folder, apart);
      const moved = base !== from && told.length > 0;
      // A file the run's copy was without was left behind on purpose, as what a build makes is.
      const uncommitted = base === from ? told.filter((one) => one.how !== "D").map((one) => one.path) : [];
      return { can: true, branch, base: start, commits: laid.made, moved, uncommitted, says: startSays(start, base === from, moved, uncommitted) };
    }
    if (misfits === undefined) return cannot(`${folder} is inside a git repository that has never recorded it, so there is nothing for a branch to start from.`);
    return cannot(`The team's work on ${fewNames(misfits)} does not fit what ${folder} has committed. If it builds on changes there that you have not committed, commit them and look again.`);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Whether a run's work can be put on a branch in the folder its project was copied from, and what that branch
 * would be. It is worked out in full, and nothing in the folder is changed. `from` is the commit the folder
 * stood at when the run began, where that was kept.
 */
export function homeStanding(ledger: GitLedger, folder: string, from?: string): Promise<HomeStanding> {
  return settle(ledger, folder, from, false);
}

/** Put a run's work on a branch in the folder. Gives back what was added, or, when nothing was, why. */
export function bringHome(ledger: GitLedger, folder: string, from?: string): Promise<HomeStanding> {
  return settle(ledger, folder, from, true);
}

/**
 * What git is told to make the changes of a run's patch in the folder its project was copied from: in a folder
 * below the top of its repository git passes over every file, and says nothing, unless it is told where it is.
 */
export async function patchCommand(name: string, folder?: string): Promise<string> {
  const under = folder === undefined ? "" : await at(folder, "rev-parse", "--show-prefix").then((printed) => line(printed).replace(/\/$/, ""), () => "");
  const plain = /^[A-Za-z0-9@%+=:,./_-]+$/;
  return `git apply ${under === "" ? "" : `--directory=${plain.test(under) ? under : `'${under.replaceAll("'", `'\\''`)}'`} `}${name}`;
}
