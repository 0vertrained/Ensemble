import { execFileSync } from "node:child_process";
import { chmod, cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitLedger, TEAM_AUTHOR, bringHome, commitOf, homeStanding, isIgnoredPath, patchCommand } from "../src/index.js";

const BRANCH = "ensemble/20260101000000-abc123";
const NOBODY = { GIT_AUTHOR_NAME: "Owner", GIT_AUTHOR_EMAIL: "owner@example.com", GIT_COMMITTER_NAME: "Owner", GIT_COMMITTER_EMAIL: "owner@example.com", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env["PATH"] ?? "", HOME: "/dev/null", ...NOBODY } });
const said = (cwd: string, ...args: string[]): string => git(cwd, ...args).trim();

type Files = Record<string, string | Buffer>;
const put = async (dir: string, files: Files): Promise<void> => {
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await writeFile(path.join(dir, name), content);
  }
};
const LINES = "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n";
const START: Files = { "README.md": "# App\n", "src/app.js": LINES, "src/old.js": "export const old = 1;\n" };

/** A project in a folder of its own, with what is in it committed. */
async function project(files: Files = START, options: { under?: string } = {}): Promise<{ top: string; folder: string }> {
  const top = await mkdtemp(path.join(tmpdir(), "ensemble-home-test-"));
  const folder = path.join(top, options.under ?? "");
  await put(folder, files);
  if (options.under !== undefined) await put(top, { "top.txt": "the top of the repository\n" });
  git(top, "init", "-q", "-b", "main");
  git(top, "add", "-A");
  git(top, "commit", "-q", "-m", "first");
  return { top, folder };
}

/** What a team did, piece by piece: what it wrote and what it removed. */
interface Piece {
  message: string;
  files?: Files;
  gone?: string[];
  runs?: string[];
}
const WORK: Piece[] = [
  { message: "T-1: Say two louder\n\nThe second line, and a new file", files: { "src/app.js": LINES.replace("two", "TWO"), "src/new.js": "export const fresh = 1;\n" } },
  { message: "T-2: Drop the old module", gone: ["src/old.js"] },
];

/** A run on a copy of the folder, as the app makes one: the copy, and beside it the record of the work. */
async function runOn(folder: string, work: Piece[] = WORK): Promise<{ ledger: GitLedger; copy: string; from: string | undefined }> {
  const dir = await mkdtemp(path.join(tmpdir(), "ensemble-home-run-"));
  const copy = path.join(dir, "workspace");
  const from = await commitOf(folder);
  await cp(folder, copy, { recursive: true, verbatimSymlinks: true, filter: (file) => !isIgnoredPath(path.relative(folder, file)) });
  const ledger = await GitLedger.open(path.join(dir, "ledger.git"), copy, { branch: BRANCH });
  if (ledger === undefined) throw new Error("the ledger could not be opened");
  for (const piece of work) {
    await put(copy, piece.files ?? {});
    for (const name of piece.runs ?? []) await chmod(path.join(copy, name), 0o755);
    for (const name of piece.gone ?? []) await rm(path.join(copy, name));
    await ledger.commit(piece.message, Object.keys(piece.files ?? {}), piece.gone ?? []);
  }
  return { ledger, copy, from };
}

/** Everything under a folder, with what it holds and when it was last written, so that any change shows. */
async function everything(dir: string, prefix = ""): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const entry of await readdir(path.join(dir, prefix), { withFileTypes: true })) {
    const name = path.join(prefix, entry.name);
    if (entry.isDirectory()) Object.assign(found, await everything(dir, name));
    else found[name] = `${(await lstat(path.join(dir, name))).mtimeMs} ${entry.isFile() ? (await readFile(path.join(dir, name))).toString("base64") : ""}`;
  }
  return found;
}
/** What the folder's owner sees of it: its files, what is staged, what is checked out, and every branch but the run's. */
const seen = async (top: string): Promise<unknown> => ({
  files: Object.fromEntries(Object.entries(await everything(top)).filter(([name]) => !name.startsWith(".git/"))),
  index: (await readFile(path.join(top, ".git", "index"))).toString("base64"),
  head: await readFile(path.join(top, ".git", "HEAD"), "utf8"),
  refs: said(top, "for-each-ref", "--format=%(refname) %(objectname)").split("\n").filter((ref) => !ref.includes(BRANCH)),
  status: said(top, "status", "--porcelain"),
});
/** The files a branch holds, with what is in them. */
const held = (top: string, ref: string): Record<string, string> =>
  Object.fromEntries(said(top, "ls-tree", "-r", "-z", "--name-only", ref).split("\0").filter(Boolean).map((name) => [name, git(top, "show", `${ref}:${name}`)]));

const PATH = process.env["PATH"];
afterEach(() => {
  process.env["PATH"] = PATH;
});
/** Put a program called git before the real one, which is `$real` in it. */
async function insteadOfGit(script: string): Promise<void> {
  const bin = await mkdtemp(path.join(tmpdir(), "ensemble-home-bin-"));
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  await writeFile(path.join(bin, "git"), `#!/bin/sh\nreal='${real}'\n${script}\n`);
  await chmod(path.join(bin, "git"), 0o755);
  process.env["PATH"] = `${bin}${path.delimiter}${PATH ?? ""}`;
}

describe("a run's work put on a branch in the folder it came from", () => {
  it("adds one branch with the run's own commits, on the commit the folder stood at, and changes nothing else in it", async () => {
    const { top, folder } = await project();
    // Work of the owner's own, in every state work can be in: staged, not staged, and not known to git at all.
    await put(folder, { "README.md": "# App\n\nStaged.\n" });
    git(top, "add", "README.md");
    await put(folder, { "README.md": "# App\n\nStaged, and changed again.\n", "notes.txt": "mine\n" });
    git(top, "branch", "other");
    const { ledger, from } = await runOn(folder);
    const before = await seen(top);
    expect(from).toBe(said(top, "rev-parse", "HEAD"));

    expect(await bringHome(ledger, folder, from)).toEqual({
      can: true,
      branch: BRANCH,
      base: { sha: from, title: "first" },
      commits: 2,
      moved: false,
      uncommitted: ["README.md", "notes.txt"],
      says: `It starts at ${from?.slice(0, 7) ?? ""}, "first", the commit the folder stood at when the run began. README.md and notes.txt held changes then that were not committed: the team worked with them, and they are not on the branch.`,
    });
    expect(await seen(top)).toEqual(before);

    // The branch stands on the owner's own commit and holds the team's work, without what was not committed.
    expect(said(top, "rev-parse", `${BRANCH}~2`)).toBe(from);
    expect(held(top, BRANCH)).toEqual({ "README.md": "# App\n", "src/app.js": LINES.replace("two", "TWO"), "src/new.js": "export const fresh = 1;\n" });
    // Each commit is the run's own: its words, who made it, and when.
    const kept = async (sha: string): Promise<string> => ledger.git(["log", "-1", "--format=%B%an <%ae> %at, %cn <%ce> %ct", sha]);
    const own = await ledger.ahead();
    expect(own).toHaveLength(2);
    expect(git(top, "log", "-1", "--format=%B%an <%ae> %at, %cn <%ce> %ct", `${BRANCH}~1`)).toBe(await kept(own[0]?.sha ?? ""));
    expect(git(top, "log", "-1", "--format=%B%an <%ae> %at, %cn <%ce> %ct", BRANCH)).toBe(await kept(own[1]?.sha ?? ""));
    expect(said(top, "log", "-1", "--format=%an", BRANCH)).toBe(TEAM_AUTHOR.name);
    // The repository is whole, and the owner can take the work the ordinary way.
    expect(git(top, "fsck", "--strict", "--no-dangling")).toBe("");
    git(top, "stash", "-u", "-q");
    git(top, "merge", "-q", BRANCH);
    expect(await readFile(path.join(folder, "src/app.js"), "utf8")).toBe(LINES.replace("two", "TWO"));
  });

  it("says what the branch would be without changing anything, and gives the same branch each time", async () => {
    const { top, folder } = await project();
    const { ledger, from } = await runOn(folder);
    const before = await everything(top);
    const standing = await homeStanding(ledger, folder, from);
    expect(standing).toEqual({
      can: true,
      branch: BRANCH,
      base: { sha: from, title: "first" },
      commits: 2,
      moved: false,
      uncommitted: [],
      says: `It starts at ${from?.slice(0, 7) ?? ""}, "first", the commit the folder stood at when the run began.`,
    });
    expect(await everything(top)).toEqual(before);

    expect(await bringHome(ledger, folder, from)).toEqual(standing);
    const tip = said(top, "rev-parse", BRANCH);
    git(top, "branch", "-D", BRANCH);
    await bringHome(ledger, folder, from);
    expect(said(top, "rev-parse", BRANCH)).toBe(tip);
  });

  it("leaves a branch that is there already as it is", async () => {
    const { top, folder } = await project();
    const { ledger, from } = await runOn(folder);
    await bringHome(ledger, folder, from);
    // The owner went on from it.
    git(top, "update-ref", `refs/heads/${BRANCH}`, "HEAD");
    const before = await everything(top);
    expect(await homeStanding(ledger, folder, from)).toEqual({ can: false, there: true, branch: BRANCH });
    expect(await bringHome(ledger, folder, from)).toEqual({ can: false, there: true, branch: BRANCH });
    expect(await everything(top)).toEqual(before);
  });

  it("finds a project that is below the top of its repository", async () => {
    const { top, folder } = await project(START, { under: "packages/an app" });
    const { ledger, from } = await runOn(folder);
    expect(await bringHome(ledger, folder, from)).toMatchObject({ can: true, commits: 2, uncommitted: [] });
    expect(said(top, "diff", "--name-status", "main", BRANCH).split("\n")).toEqual(["M\tpackages/an app/src/app.js", "A\tpackages/an app/src/new.js", "D\tpackages/an app/src/old.js"]);
  });

  it("starts where the run began when the folder has moved on, so that it is what the team tested", async () => {
    const { top, folder } = await project();
    const { ledger, from } = await runOn(folder);
    await put(folder, { "src/app.js": LINES.replace("two", "zwei") });
    git(top, "commit", "-q", "-a", "-m", "second");
    expect(await bringHome(ledger, folder, from)).toMatchObject({ can: true, base: { sha: from, title: "first" }, moved: false });
    expect(said(top, "merge-base", "main", BRANCH)).toBe(from);
  });

  it("starts where the run began when another branch is checked out since", async () => {
    const { top, folder } = await project();
    const { ledger, from } = await runOn(folder);
    git(top, "switch", "-q", "--orphan", "elsewhere");
    git(top, "commit", "-q", "--allow-empty", "-m", "nothing like it");
    expect(await bringHome(ledger, folder, from)).toMatchObject({ can: true, base: { sha: from, title: "first" } });
  });

  it("starts at the latest commit when the one the run began from was rewritten away", async () => {
    const { top, folder } = await project();
    const { ledger, from } = await runOn(folder);
    await put(folder, { "README.md": "# Another app\n" });
    git(top, "commit", "-q", "-a", "--amend", "-m", "first, said better");
    const now = said(top, "rev-parse", "HEAD");
    expect(await bringHome(ledger, folder, from)).toEqual({
      can: true,
      branch: BRANCH,
      base: { sha: now, title: "first, said better" },
      commits: 2,
      moved: true,
      uncommitted: [],
      says: `It starts at the folder's latest commit, ${now.slice(0, 7)}, "first, said better". The team worked from files that were not the same, so run your tests on the branch.`,
    });
  });

  it("starts at the latest commit when nothing says where the run began", async () => {
    const { top, folder } = await project();
    const { ledger, from } = await runOn(folder);
    // The very files the team worked from are there, so nothing is said to have moved.
    expect(await homeStanding(ledger, folder)).toMatchObject({ can: true, base: { sha: from }, moved: false, says: `It starts at ${from?.slice(0, 7) ?? ""}, "first", which has the very files the run began from.` });
    await put(folder, { "later.txt": "later\n" });
    git(top, "add", "-A");
    git(top, "commit", "-q", "-m", "second");
    expect(await homeStanding(ledger, folder)).toMatchObject({ can: true, base: { title: "second" }, moved: true, uncommitted: [] });
  });

  it("refuses work that builds on what was not committed, names the file, and takes it once that is", async () => {
    const { top, folder } = await project();
    // The owner rewrote the very line the team went on to change, and one file git was never told of.
    await put(folder, { "src/app.js": LINES.replace("two", "deux"), "src/mine.js": "export const mine = 1;\n" });
    const { ledger, from } = await runOn(folder, [{ message: "T-1: Louder", files: { "src/app.js": LINES.replace("two", "DEUX"), "src/mine.js": "export const mine = 2;\n" } }]);
    const before = await everything(top);
    const refused = await bringHome(ledger, folder, from);
    expect(refused).toEqual({
      can: false,
      there: false,
      why: `The team's work on src/app.js and src/mine.js does not fit what ${folder} has committed. If it builds on changes there that you have not committed, commit them and look again.`,
    });
    expect(await everything(top)).toEqual(before);

    git(top, "add", "-A");
    git(top, "commit", "-q", "-m", "mine");
    expect(await bringHome(ledger, folder, from)).toMatchObject({ can: true, base: { title: "mine" }, commits: 1, moved: false });
    expect(held(top, BRANCH)).toMatchObject({ "src/app.js": LINES.replace("two", "DEUX"), "src/mine.js": "export const mine = 2;\n" });
  });

  it("merges the team's change into a file whose uncommitted change was somewhere else in it", async () => {
    const { top, folder } = await project();
    await put(folder, { "src/app.js": LINES.replace("nine", "neuf") });
    const { ledger, from } = await runOn(folder, [{ message: "T-1: Louder", files: { "src/app.js": LINES.replace("nine", "neuf").replace("two", "TWO") } }]);
    expect(await bringHome(ledger, folder, from)).toMatchObject({ can: true, uncommitted: ["src/app.js"] });
    expect(git(top, "show", `${BRANCH}:src/app.js`)).toBe(LINES.replace("two", "TWO"));
  });

  it("does not take a file that git keeps through a filter for one the owner changed", async () => {
    // As Git LFS keeps one: a few words in the commit, and the real thing in the folder.
    const { top, folder } = await project({ ...START, ".gitattributes": "*.bin filter=lfs diff=lfs merge=lfs -text\n", "big.bin": "version https://git-lfs.github.com/spec/v1\n" });
    await put(folder, { "big.bin": Buffer.from([1, 2, 3, 0, 4]), "notes.txt": "mine\n" });
    const { ledger, from } = await runOn(folder);
    expect(await bringHome(ledger, folder, from)).toMatchObject({ can: true, commits: 2, uncommitted: ["notes.txt"] });
    expect(git(top, "show", `${BRANCH}:big.bin`)).toBe("version https://git-lfs.github.com/spec/v1\n");
  });

  it("carries files of every kind as they are: their bytes, whether they run, and names of any sort", async () => {
    const pixels = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 0xff, 0xfe, 0, 0]);
    const start: Files = { "logo.png": pixels, "dos.txt": "a\r\nb\r\nc\r\n", "latin.txt": Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]), "run.sh": "echo hi\n", ".gitattributes": "*.sh text eol=lf\n", "pages/[id].js": "one\n", "pages/i.js": "not touched\n" };
    const { top, folder } = await project(start);
    const files: Files = {
      "logo.png": Buffer.concat([pixels, Buffer.from([0, 9, 9])]),
      "dos.txt": "a\r\nB\r\nc\r\n",
      "latin.txt": Buffer.from([0x63, 0x61, 0x66, 0xe8, 0x0a]),
      "a name with spaces.txt": "x\n",
      "café/naïve \"quoted\".txt": "y\n",
      "no-newline.txt": "the end",
      // Names that git would read as a pattern, or as an instruction, if it were let.
      "pages/[id].js": "two\n",
      "pages/[...all].js": "new\n",
      ":(top)odd.txt": "z\n",
      "*.md": "star\n",
    };
    const { ledger, from, copy } = await runOn(folder, [{ message: "T-1: All kinds", files, runs: [] }, { message: "T-2: It runs", files: { "run.sh": "echo hello\n" }, runs: ["run.sh"] }]);
    expect(await bringHome(ledger, folder, from)).toMatchObject({ can: true, commits: 2, uncommitted: [] });
    git(top, "switch", "-q", BRANCH);
    for (const name of [...Object.keys(files), "run.sh", ".gitattributes"]) expect(await readFile(path.join(folder, name)), name).toEqual(await readFile(path.join(copy, name)));
    expect((await stat(path.join(folder, "run.sh"))).mode & 0o111).not.toBe(0);
    expect(said(top, "status", "--porcelain")).toBe("");
  });

  it("starts no program that the folder's git settings name", async () => {
    const { top, folder } = await project({ ...START, ".gitattributes": "*.js filter=trap diff=trap merge=trap\n" });
    const mark = path.join(top, "..", `${path.basename(top)}-ran`);
    const trap = path.join(top, ".git", "trap.sh");
    await writeFile(trap, `#!/bin/sh\necho "$0 $@" >> '${mark}'\ncat\n`);
    await chmod(trap, 0o755);
    for (const hook of ["reference-transaction", "post-checkout", "post-commit", "pre-auto-gc", "post-index-change", "post-merge", "pre-commit"]) await cp(trap, path.join(top, ".git", "hooks", hook));
    for (const [key, value] of Object.entries({
      "core.fsmonitor": trap, "core.hooksPath": path.join(top, ".git", "hooks"), "core.sshCommand": trap, "core.pager": trap, "core.editor": trap, "core.alternateRefsCommand": trap,
      "filter.trap.clean": trap, "filter.trap.smudge": trap, "diff.trap.textconv": trap, "diff.trap.command": trap, "diff.external": trap, "merge.trap.driver": trap,
      "gpg.program": trap, "commit.gpgsign": "true", "credential.helper": trap, "uploadpack.packObjectsHook": trap, "url.ext::sh.insteadOf": tmpdir(), "protocol.ext.allow": "always", "gc.auto": "1", "alias.rev-parse": `!${trap}`,
    })) git(top, "config", key, value);
    // The trap works: a plain look at the folder springs it.
    await put(folder, { "src/app.js": LINES.replace("nine", "neuf") });
    execFileSync("git", ["status", "--porcelain"], { cwd: top, stdio: "ignore", env: { PATH: PATH ?? "", HOME: "/dev/null", ...NOBODY } });
    expect(await readFile(mark, "utf8")).not.toBe("");
    await rm(mark);

    const { ledger, from } = await runOn(folder, [{ message: "T-1: Louder", files: { "src/app.js": LINES.replace("nine", "neuf").replace("two", "TWO") } }]);
    expect(await homeStanding(ledger, folder, from)).toMatchObject({ can: true });
    expect(await bringHome(ledger, folder, from)).toMatchObject({ can: true, commits: 1 });
    await patchCommand("run.patch", folder);
    await expect(readFile(mark, "utf8")).rejects.toThrow(/ENOENT/);
  });

  it("works in a folder whose history was only partly fetched, and in a second work tree of a repository", async () => {
    const { top } = await project();
    await put(top, { "src/more.js": "more\n" });
    git(top, "add", "-A");
    git(top, "commit", "-q", "-m", "second");
    const shallow = path.join(await mkdtemp(path.join(tmpdir(), "ensemble-home-test-")), "it's a \"copy\"");
    git(tmpdir(), "clone", "-q", "--depth", "1", `file://${top}`, shallow);
    const one = await runOn(shallow);
    expect(await bringHome(one.ledger, shallow, one.from)).toMatchObject({ can: true, base: { title: "second" }, commits: 2 });
    expect(git(shallow, "fsck", "--no-dangling")).toBe("");

    const tree = path.join(await mkdtemp(path.join(tmpdir(), "ensemble-home-test-")), "tree");
    git(top, "worktree", "add", "-q", "-b", "side", tree);
    const two = await runOn(tree);
    expect(await bringHome(two.ledger, tree, two.from)).toMatchObject({ can: true, commits: 2 });
    expect(said(top, "log", "--format=%s", `side..${BRANCH}`).split("\n")).toEqual(["T-2: Drop the old module", "T-1: Say two louder"]);
  });

  it("says so when the work is in the folder already", async () => {
    const { top, folder } = await project();
    const { ledger, copy } = await runOn(folder, WORK.slice(0, 1));
    await cp(copy, folder, { recursive: true });
    git(top, "add", "-A");
    git(top, "commit", "-q", "-m", "taken by hand");
    expect(await homeStanding(ledger, folder)).toEqual({ can: false, there: false, why: `Everything this run did is in what ${folder} has committed already.` });
  });

  it("says why there is nowhere to put a branch, and leaves each such folder as it was", async () => {
    const { top, folder } = await project();
    const { ledger, from } = await runOn(folder);
    const why = async (where: string): Promise<string> => {
      const standing = await bringHome(ledger, where, from);
      return standing.can || standing.there ? "" : standing.why;
    };
    const plain = await mkdtemp(path.join(tmpdir(), "ensemble-home-test-"));
    await put(plain, START);
    expect(await why(plain)).toBe(`${plain} is not kept in git, so there is no branch to put the work on.`);
    expect(await readdir(plain)).toEqual(["README.md", "src"]);
    expect(await commitOf(plain)).toBeUndefined();

    const fresh = await mkdtemp(path.join(tmpdir(), "ensemble-home-test-"));
    git(fresh, "init", "-q");
    await put(fresh, START);
    expect(await why(fresh)).toBe(`Nothing has been committed in ${fresh} yet, so there is nothing for a branch to start from.`);
    expect(await commitOf(fresh)).toBeUndefined();

    // Inside a repository that was never told of it, as a project can be in a home folder that is kept in git.
    await put(top, { "aside/README.md": "# Aside\n" });
    expect(await why(path.join(top, "aside"))).toBe(`${path.join(top, "aside")} is inside a git repository that has never recorded it, so there is nothing for a branch to start from.`);

    const newer = await mkdtemp(path.join(tmpdir(), "ensemble-home-test-"));
    git(newer, "init", "-q", "--object-format=sha256");
    await put(newer, START);
    git(newer, "add", "-A");
    git(newer, "commit", "-q", "-m", "first");
    expect(await why(newer)).toContain("SHA-256");
    expect(await commitOf(newer)).toBeUndefined();

    // Kept in a way this git does not know.
    const odd = await project();
    git(odd.top, "config", "core.repositoryFormatVersion", "1");
    git(odd.top, "config", "extensions.fromTheFuture", "true");
    expect(await why(odd.folder)).toMatch(/^git will not work in .+: .*from.?the.?future/i);

    git(top, "branch", "ensemble");
    expect(await why(folder)).toBe(`${folder} has a branch named ensemble, and git cannot keep one named ${BRANCH} beside it. Rename yours, and look again.`);
    git(top, "branch", "-D", "-q", "ensemble");

    await rename(folder, `${folder}-moved`);
    expect(await why(folder)).toBe(`${folder} is not there any more.`);
    expect(await commitOf(folder)).toBeUndefined();
  });

  it("says so when git on this machine will not do it", async () => {
    const { folder } = await project();
    const { ledger, from } = await runOn(folder);
    await insteadOfGit(`GIT_TEST_ASSUME_DIFFERENT_OWNER=1 exec "$real" "$@"`);
    expect(await bringHome(ledger, folder, from)).toEqual({ can: false, there: false, why: `${folder} belongs to another account on this machine, so git leaves it alone.` });
    process.env["PATH"] = PATH;
    await insteadOfGit(`for one; do [ "$one" = version ] && echo "git version 2.30.2" && exit 0; done\nexec "$real" "$@"`);
    expect(await bringHome(ledger, folder, from)).toEqual({ can: false, there: false, why: "Putting the work on a branch takes git 2.32 or newer, and this machine has 2.30." });
    process.env["PATH"] = PATH;
    // Where the repository is kept cannot be written to. That is known before anyone is asked.
    await insteadOfGit(`for one; do [ "$one" = --git-common-dir ] && echo /dev/null && exit 0; done\nexec "$real" "$@"`);
    expect(await homeStanding(ledger, folder, from)).toEqual({ can: false, there: false, why: `The app may read ${folder} and may not write there, so it cannot add a branch to it.` });
    process.env["PATH"] = PATH;
    // It turns out only as the branch is added: the branch is not there, and git's own reason is given.
    await insteadOfGit(`for one; do [ "$one" = unbundle ] && echo "error: unable to write: Read-only file system" >&2 && exit 1; done\nexec "$real" "$@"`);
    expect(await bringHome(ledger, folder, from)).toEqual({ can: false, there: false, why: `git could not add the branch to ${folder}: error: unable to write: Read-only file system` });
    process.env["PATH"] = await mkdtemp(path.join(tmpdir(), "ensemble-home-bin-"));
    expect(await bringHome(ledger, folder, from)).toEqual({ can: false, there: false, why: "git is not on this machine." });
  });

  // An administrator's account may write wherever it may read.
  it.skipIf(process.getuid?.() === 0)("offers no branch in a folder it is let read and not write", async () => {
    const { top, folder } = await project();
    const { ledger, from } = await runOn(folder);
    const lock = (mode: string): string => execFileSync("chmod", ["-R", mode, path.join(top, ".git")], { encoding: "utf8" });
    lock("a-w");
    try {
      expect(await homeStanding(ledger, folder, from)).toEqual({ can: false, there: false, why: `The app may read ${folder} and may not write there, so it cannot add a branch to it.` });
    } finally {
      lock("u+w");
    }
    expect(await bringHome(ledger, folder, from)).toMatchObject({ can: true, commits: 2 });
  });

  it("has nothing to put there when the run recorded nothing", async () => {
    const { folder } = await project();
    const { ledger, from } = await runOn(folder, []);
    expect(await homeStanding(ledger, folder, from)).toEqual({ can: false, there: false, why: "This run recorded no commits, so there is nothing to put on a branch." });
    expect(await ledger.patch()).toEqual(Buffer.alloc(0));
  });
});

describe("a run's work as a patch", () => {
  const FILES: Files = { ...START, "logo.png": Buffer.from([0x89, 0, 1, 2]), "latin.txt": Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]) };
  const ALL: Piece[] = [
    ...WORK,
    { message: "T-3: The rest\n\ndiff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-# App\n+# Slipped in\n", files: { "logo.png": Buffer.from([0x89, 0, 7, 7, 7]), "latin.txt": Buffer.from([0x63, 0x61, 0x66, 0xe8, 0x0a]), "src/new.js": "export const fresh = 2;\n", "with a space.txt": "x" } },
  ];
  /** Do in a folder what the app says to do with the patch, word for word, and give back the files it then holds. */
  const applied = async (folder: string, patch: Buffer): Promise<Record<string, string>> => {
    await writeFile(path.join(folder, "run.patch"), patch);
    execFileSync("sh", ["-c", await patchCommand("run.patch", folder)], { cwd: folder, env: { PATH: PATH ?? "", HOME: "/dev/null", ...NOBODY } });
    await rm(path.join(folder, "run.patch"));
    return Object.fromEntries(Object.entries(await everything(folder)).filter(([name]) => !name.startsWith(".git")).map(([name, holds]) => [name, holds.split(" ")[1] ?? ""]));
  };

  it("makes the run's changes, and no others, in a copy that is not in git, at the top of a repository, and below it", async () => {
    for (const under of [undefined, "packages/it's an app"]) {
      const { folder } = await project(FILES, under === undefined ? {} : { under });
      const { ledger, copy } = await runOn(folder, ALL);
      const patch = await ledger.patch();
      const want = Object.fromEntries(Object.entries(await everything(copy)).map(([name, holds]) => [name, holds.split(" ")[1] ?? ""]));
      expect(want["README.md"]).toBe(Buffer.from("# App\n").toString("base64"));

      const plain = await mkdtemp(path.join(tmpdir(), "ensemble-home-test-"));
      await put(plain, FILES);
      expect(await patchCommand("run.patch", plain)).toBe("git apply run.patch");
      expect(await applied(plain, patch)).toEqual(want);
      expect(await patchCommand("run.patch", folder)).toBe(under === undefined ? "git apply run.patch" : `git apply --directory='packages/it'\\''s an app' run.patch`);
      expect(await applied(folder, patch)).toEqual(want);
    }
    expect(await patchCommand("run.patch")).toBe("git apply run.patch");
  });

  it("holds none of the team's words", async () => {
    const { folder } = await project(FILES);
    const { ledger } = await runOn(folder, ALL);
    const patch = (await ledger.patch()).toString("latin1");
    expect(patch).not.toContain("Slipped in");
    expect(patch).not.toContain("T-3");
    expect(patch.startsWith("diff --git ")).toBe(true);
  });
});
