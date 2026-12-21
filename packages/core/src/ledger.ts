/**
 * The ledger: landed work, kept as commits on a branch of the run's own.
 *
 * A run works in a plain copy of a project, with nothing in it that could push anywhere, and that stays so. The
 * repository that records the work is kept beside the workspace, not in it: no agent can read it, no command a
 * run executes can reach it, and only the harness writes to it. Each time work lands, after its review, the
 * harness records exactly the files it wrote and removed as one commit. So a finished run is a branch whose
 * history says which task changed what, and that branch is what a pull request is made from.
 *
 * Every call to git is made by the harness with a fixed set of arguments. Nothing a model wrote is ever a
 * command here, and the project's own git configuration, hooks included, is not used.
 *
 * A branch can be sent somewhere else, and only on a person's press: one branch, under its own name, never
 * forced. What is sent is the team's files and the team's words, and the words are written so that the place
 * they arrive reads nothing in them as a call on anyone (see `inert`).
 */
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { git, gitBytes, type GitCall } from "./git.js";
import { inert } from "./inert.js";

export interface Ledger {
  /** The branch the work is recorded on. */
  readonly branch: string;
  /**
   * Record what was just written and removed in the workspace as a commit. Gives back the commit's id, or
   * undefined when the files already are as the branch has them, as they are when a run that is continued
   * lands the same work again.
   */
  commit(message: string, written: readonly string[], removed?: readonly string[]): Promise<string | undefined>;
}

export interface GitLedgerOptions {
  /** The branch to record on. Made at the commit the repository stands at, if it is not there yet. */
  branch: string;
  /** Whose name the commits carry. */
  author?: { name: string; email: string };
}

/** One commit a run made: the whole of its message, and the files it changed. */
export interface OwnCommit {
  sha: string;
  message: string;
  paths: string[];
}

export interface PushOptions {
  /**
   * A line sent with each request to the other repository, which is how a token travels. It is handed to git
   * through its environment and never on its command line, where any program on the machine could read it, and
   * it goes to the address being pushed to and nowhere else.
   */
  header?: string;
  timeoutMs?: number;
}

const LETTERS: Record<string, string> = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };
/**
 * A file's name as it is. git lists one that holds a quote, a backslash or a control character between quotes,
 * with a backslash before each: taken as listed it would be another name, that no rule about names knows.
 */
const asNamed = (listed: string): string =>
  listed.startsWith('"') ? listed.slice(1, -1).replace(/\\(?:([0-7]{3})|(.))/g, (_, code: string | undefined, letter: string) => (code === undefined ? (LETTERS[letter] ?? letter) : String.fromCharCode(parseInt(code, 8)))) : listed;

/** The name on a run's commits when the owner has set none. The address is one no mail can reach. */
export const TEAM_AUTHOR = { name: "Ensemble team", email: "team@ensemble.invalid" } as const;

const exists = (target: string): Promise<boolean> =>
  access(target).then(
    () => true,
    () => false,
  );

export class GitLedger implements Ledger {
  /** The commit being made, or the last one that was: the next one waits for it. */
  private committing: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly gitDir: string,
    private readonly workTree: string,
    readonly branch: string,
    private readonly author: { name: string; email: string },
  ) {}

  /**
   * Open the repository at `gitDir` as the record of `workTree`, making it when it is not there. A new one
   * starts with the project as the run found it. One that is there already, such as what a clone left behind,
   * is used as it stands, so its history is the project's own and a branch of it can go back where it came from.
   *
   * Gives back undefined when git is not on this machine or will not work here: a run goes on without its
   * commits, and loses nothing else.
   */
  static async open(gitDir: string, workTree: string, options: GitLedgerOptions): Promise<GitLedger | undefined> {
    const ledger = new GitLedger(gitDir, workTree, options.branch, options.author ?? TEAM_AUTHOR);
    try {
      if (!(await exists(path.join(gitDir, "HEAD")))) {
        await mkdir(gitDir, { recursive: true });
        await ledger.git(["init", "--quiet"]);
        // The harness's own folder is never part of the project, and neither is what installing it fetched.
        await mkdir(path.join(gitDir, "info"), { recursive: true });
        await writeFile(path.join(gitDir, "info", "exclude"), ".ensemble/\nnode_modules/\n", "utf8");
        await ledger.git(["add", "--all"]);
        await ledger.git(["commit", "--quiet", "--allow-empty", "-m", "The project as the run found it"]);
      }
      await ledger.git(["checkout", "--quiet", "-B", options.branch]);
      return ledger;
    } catch {
      return undefined;
    }
  }

  /**
   * The repository that is there already, to read or to send from. Nothing is made and nothing is changed.
   * Undefined when there is none, or it has no such branch.
   */
  static async existing(gitDir: string, workTree: string, branch: string): Promise<GitLedger | undefined> {
    if (!(await exists(path.join(gitDir, "HEAD")))) return undefined;
    const ledger = new GitLedger(gitDir, workTree, branch, TEAM_AUTHOR);
    return ledger.git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).then(
      () => ledger,
      () => undefined,
    );
  }

  /**
   * Ask a repository somewhere else whether a push would be let in, and send nothing. It is git that asks, the
   * way it does before every push, so the answer is the one a push would get. `said` is what git reported when
   * the answer is no.
   */
  static async wouldTake(url: string, options: PushOptions = {}): Promise<{ ok: true } | { ok: false; said: string }> {
    const dir = await mkdtemp(path.join(os.tmpdir(), "ensemble-ask-"));
    try {
      await mkdir(path.join(dir, "tree"));
      const ledger = await GitLedger.open(path.join(dir, "git"), path.join(dir, "tree"), { branch: "ensemble/may-push" });
      if (ledger === undefined) return { ok: false, said: "git is not on this machine, or will not work here." };
      await ledger.send(url, options, true);
      return { ok: true };
    } catch (error) {
      return { ok: false, said: error instanceof Error ? error.message : String(error) };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /**
   * Record files as a commit. One commit at a time: a commit is several commands on the one list git keeps of
   * what is to be recorded, and two developers land work in the same moment. Mixed, one commit would take the
   * other's files and be told the other's name. Each waits for the one asked for before it.
   */
  commit(message: string, written: readonly string[], removed: readonly string[] = []): Promise<string | undefined> {
    const made = this.committing.then(() => this.commitNow(message, written, removed));
    this.committing = made.catch(() => undefined);
    return made;
  }

  private async commitNow(message: string, written: readonly string[], removed: readonly string[]): Promise<string | undefined> {
    // One path at a time: a path the project tells git to ignore is refused, and that must not lose the others.
    for (const file of written) await this.git(["add", "--", file]).catch(() => undefined);
    for (const file of removed) await this.git(["rm", "--cached", "--quiet", "--ignore-unmatch", "--", file]).catch(() => undefined);
    const staged = await this.git(["diff", "--cached", "--quiet"]).then(
      () => false,
      () => true,
    );
    if (!staged) return undefined;
    // The message is the team's words, and a branch may be sent to where words like @name are a call on someone.
    await this.git(["commit", "--quiet", "-m", inert(message)]);
    return (await this.git(["rev-parse", "HEAD"])).trim();
  }

  /**
   * The commits that are on this branch and on no other here: what the run added to the project it was given.
   * Oldest first, each with the whole of its message and the files it changed.
   */
  async ahead(): Promise<OwnCommit[]> {
    const out = await this.git(["log", "--reverse", "--name-only", "--format=%x1e%H%x1f%B%x1f", `refs/heads/${this.branch}`, "--not", `--exclude=${this.branch}`, "--branches", "--remotes", "--tags"], {
      config: { "core.quotePath": "false" },
    });
    return out
      .split("\x1e")
      .filter((part) => part.includes("\x1f"))
      .map((part) => {
        const [sha = "", message = "", names = ""] = part.split("\x1f");
        return { sha: sha.trim(), message: message.trim(), paths: names.split("\n").filter((name) => name !== "").map(asNamed) };
      });
  }

  /**
   * Send the branch to a repository somewhere else, as a branch of the same name. Only this branch goes, it is
   * never forced, and nothing else there is touched: a branch of that name that has other work on it is a
   * refusal, not something to overwrite.
   */
  push(url: string, options: PushOptions = {}): Promise<void> {
    return this.send(url, options, false);
  }

  private async send(url: string, options: PushOptions, ask: boolean): Promise<void> {
    let origin: string | undefined;
    try {
      const to = new URL(url);
      if (to.protocol === "https:" || to.protocol === "http:") origin = to.origin;
    } catch {
      // A path on this machine: there is no request to put a header on.
    }
    await this.git(["push", "--quiet", "--no-verify", ...(ask ? ["--dry-run"] : []), url, `refs/heads/${this.branch}:refs/heads/${this.branch}`], {
      timeoutMs: options.timeoutMs ?? 180_000,
      // No helper is asked for a password, and the header follows no redirect to another address.
      config: { "credential.helper": "", "http.followRedirects": "false" },
      ...(options.header === undefined || origin === undefined ? {} : { env: { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `http.${origin}/.extraHeader`, GIT_CONFIG_VALUE_0: options.header } }),
    });
  }

  /** The commits on the branch that the run made, oldest first: everything after `base`, or everything. */
  async commits(base?: string): Promise<{ sha: string; message: string }[]> {
    const out = await this.git(["log", "--reverse", "--format=%H%x09%s", base === undefined ? this.branch : `${base}..${this.branch}`]);
    return out
      .split("\n")
      .filter((line) => line.includes("\t"))
      .map((line) => ({ sha: line.slice(0, line.indexOf("\t")), message: line.slice(line.indexOf("\t") + 1) }));
  }

  /** The commit the branch stands at. */
  async head(): Promise<string> {
    return (await this.git(["rev-parse", this.branch])).trim();
  }

  /** The names of what is right inside a folder of the project, as the branch has it. None when there is no such folder. */
  async within(folder: string): Promise<string[]> {
    const listed = await this.git(["ls-tree", "-z", "--name-only", `refs/heads/${this.branch}`, "--", `${folder}/`]);
    return listed
      .split("\0")
      .filter((name) => name !== "")
      .map((name) => name.slice(folder.length + 1));
  }

  /** Where the repository keeps what is in it, for another that is to read it. */
  get objects(): string {
    return path.resolve(this.gitDir, "objects");
  }

  /**
   * Everything the run's commits changed, as one patch that `git apply` makes the changes of in any copy of the
   * project, a folder that is not in git included. Every kind of file is in it whole. The team's words are not:
   * a message can hold lines that read as a change to a file, and what is applied has to be what was landed and
   * nothing more. Empty when the run recorded nothing.
   */
  async patch(): Promise<Buffer> {
    const first = (await this.ahead())[0];
    if (first === undefined) return Buffer.alloc(0);
    return gitBytes([...this.here, "diff-tree", "-r", "-p", "--binary", "--full-index", `${first.sha}^`, `refs/heads/${this.branch}`], { ...this.call, most: 256_000_000 });
  }

  /** The work tree and the repository, given by name, since neither is inside the other. */
  private get here(): string[] {
    return [`--git-dir=${this.gitDir}`, `--work-tree=${this.workTree}`];
  }

  private get call(): GitCall {
    return { cwd: this.workTree, home: this.gitDir, author: this.author };
  }

  /** Run git on this repository. */
  git(args: readonly string[], extra: Pick<GitCall, "env" | "timeoutMs" | "config"> = {}): Promise<string> {
    return git([...this.here, ...args], { ...this.call, ...extra });
  }
}
