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
 */
import { execFile } from "node:child_process";
import { access, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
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

/** The name on a run's commits when the owner has set none. The address is one no mail can reach. */
export const TEAM_AUTHOR = { name: "Ensemble team", email: "team@ensemble.invalid" } as const;

const exists = (target: string): Promise<boolean> =>
  access(target).then(
    () => true,
    () => false,
  );

export class GitLedger implements Ledger {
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

  async commit(message: string, written: readonly string[], removed: readonly string[] = []): Promise<string | undefined> {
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

  /**
   * Run git on this repository. The work tree and the repository are given by name, since neither is inside the
   * other. The machine's and the person's own git settings are left out of it, no hook runs, and nothing is
   * ever asked for at a prompt.
   */
  git(args: readonly string[], extra: { env?: Record<string, string>; timeoutMs?: number } = {}): Promise<string> {
    const fixed = [
      `--git-dir=${this.gitDir}`,
      `--work-tree=${this.workTree}`,
      "-c", "core.hooksPath=/dev/null",
      "-c", "core.fsmonitor=false",
      "-c", "core.autocrlf=false",
      "-c", "commit.gpgsign=false",
      "-c", "gc.auto=0",
      "-c", `user.name=${this.author.name}`,
      "-c", `user.email=${this.author.email}`,
    ];
    return new Promise((resolve, reject) => {
      execFile(
        "git",
        [...fixed, ...args],
        {
          cwd: this.workTree,
          timeout: extra.timeoutMs ?? 60_000,
          maxBuffer: 16_000_000,
          env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: this.gitDir, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", ...extra.env },
        },
        (error, stdout, stderr) => (error ? reject(new Error(String(stderr || error.message).trim())) : resolve(String(stdout))),
      );
    });
  }
}
