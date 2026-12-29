/**
 * The project as it stands at one moment, as the last commit of a git repository, for every desk that is copied from it
 * then. Agents reach for git to compare a change with the code before it. Where there was none, a real reviewer put the
 * change aside with a command that failed without a word, and took the changed code for the old.
 *
 * It is made of the project itself, before anything has run at a desk: the tests leave things behind there, and what a
 * build made of the changed code is no part of the project as it was. It is made once for all of those desks, byte for
 * byte, and nothing is written to the project for it. A project that has a history of its own keeps it, since its tests may
 * ask for that, and gets one more commit only where something in it was in none yet.
 */
import { constants } from "node:fs";
import { cp, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Workspace } from "./workspace.js";

/** How long that may take. A project that is too large for it has to do without. */
const RECORD_MS = 30_000;
/** What the project is recorded under. */
export const AS_IT_WAS = "The project as it was before this change";

/** How that repository is set, after whatever a project's own was set to: nothing of the machine's has a say in it, nothing in the project is run by it, and its files are stored as they are, which is quicker than making them small. */
const SETTINGS = ["[user]", "name = desk", "email = desk@localhost", "[commit]", "gpgsign = false", "[core]", "hooksPath = /dev/null", "fsmonitor = false", "quotepath = false", "looseCompression = 0", "[pack]", "compression = 0", "window = 0", "[gc]", "auto = 0"];
/** What git would make of a file on its way in or out: other line endings, or what a program of the machine's gives for it. */
const AS_THEY_ARE = "* -text -filter -ident -working-tree-encoding";

const quoted = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;
/** Lines for the end of a file, the last of which may have been left open. */
const added = (lines: readonly string[]): string => `printf '%s\\n' ${["", ...lines].map(quoted).join(" ")}`;

/**
 * What makes it, run in the project with its home in a folder of the harness's, where the list of the project's files is.
 * Git finds more than those, such as links, and leaves out what the project itself does, some of which is on the list. In
 * the end all of it is put in one file, since every desk gets a copy, and thousands of small ones take seconds each time.
 *
 * A history that is kept behind a link is left alone: a copy of the link leads to the very same. The copy is set anew
 * before git is asked anything else of it, since a project's own settings can have git start a program, and those for one
 * worktree would count for more than what is set here. And where git was told not to look at some file, as people do with
 * settings of their own machine, it would not see a change to that at a desk either.
 */
const script = (leftOut: readonly string[]): string => `
G="$HOME/w/.git"
g() { git --git-dir="$G" --work-tree=. --literal-pathspecs "$@"; }
settle() { rm -f "$G/config.worktree" && mkdir -p "$G/info" && ${added(SETTINGS)} >> "$G/config" && ${added([AS_THEY_ARE])} >> "$G/info/attributes" && ${added(leftOut)} >> "$G/info/exclude"; }
seen() { ! g ls-files -v | grep -q '^[a-zS]' || { rm "$G/index" && g read-tree HEAD; }; }
record() {
  g add -A --ignore-errors
  g update-index --add --remove --replace -z --stdin < "$HOME/files" || return 1
  g update-ref -d refs/stash
  g rev-parse -q --verify 'HEAD^{tree}' && g diff --cached --quiet HEAD || g commit -q --allow-empty --no-verify -m ${quoted(AS_IT_WAS)} || return 1
  g repack -d -q || true
}
own() { [ -d .git ] && [ -z "$(find .git -type l)" ] && mkdir "$HOME/w" && cp -R .git "$G" && settle && g rev-parse -q --verify 'HEAD^{tree}' && seen && record; }
new() { rm -rf "$HOME/w" && git -c init.defaultBranch=desk init -q "$HOME/w" && settle && record; }
{ own || new; } > "$HOME/said" 2>&1
`;

export class AsItWas {
  /** How many still need it: whoever had it made, and the desks that may want it. */
  private users = 1;

  private constructor(
    private readonly dir: string,
    /** Every file that is in it. */
    private readonly files: ReadonlySet<string>,
  ) {}

  /**
   * Record a project. Nothing may be written to it until that is done. `also` are files to be in it whatever the project
   * leaves out, where they are there. Undefined where it cannot be recorded, or takes too long.
   */
  static async of(project: Workspace, also: readonly string[] = [], signal?: AbortSignal): Promise<AsItWas | undefined> {
    const dir = await realpath(await mkdtemp(path.join(tmpdir(), "ensemble-was-")));
    try {
      const there = await Promise.all(also.map(async (one) => ((await project.stat(one)) === undefined ? [] : [one])));
      const files = new Set([...(await project.list(Infinity)), ...there.flat()]);
      await writeFile(path.join(dir, "files"), [...files].map((one) => `${one}\0`).join(""));
      const { exitCode } = await project.run(script(project.leavesOut), RECORD_MS, { home: dir, ...(signal === undefined ? {} : { signal }) });
      if (exitCode === 0) return new AsItWas(dir, files);
    } catch {
      // Whatever it was, there is none then.
    }
    await rm(dir, { recursive: true, force: true });
    return undefined;
  }

  /** Which of these files are not in it: the project has none by that name, or leaves it out. */
  lacks(paths: readonly string[]): string[] {
    return paths.filter((one) => !this.files.has(one));
  }

  /** Put it in a folder that is a copy of that project, in the place of what may be there of the kind. */
  async putIn(root: string): Promise<void> {
    const at = path.join(root, ".git");
    const clear = (): Promise<void> => rm(at, { recursive: true, force: true });
    await clear();
    try {
      await cp(path.join(this.dir, "w", ".git"), at, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, mode: constants.COPYFILE_FICLONE });
    } catch (error) {
      // Half of one would answer, and wrongly.
      await clear();
      throw error;
    }
  }

  /** For one more that may want it. */
  hold(): this {
    this.users += 1;
    return this;
  }

  /** For one that does not any more. It is gone with the last of them. */
  async letGo(): Promise<void> {
    this.users -= 1;
    if (this.users === 0) await rm(this.dir, { recursive: true, force: true });
  }
}
