/**
 * A desk: a copy of a run's workspace that one piece of work is tried at.
 *
 * Nothing reaches the workspace until a review has passed, so until then there is nowhere for a change to be
 * run. A desk is that place. The harness puts a developer's change on one and runs the project's tests there
 * before any reviewer reads it, and a developer runs its own commands there to see what its change does. Two
 * developers working side by side each have their own, so neither sees the other's half-finished work.
 *
 * A desk is thrown away. What a command writes on it goes with it: the only way a change reaches the project is
 * as a change set, through review.
 *
 * It can hold the project as it was as well, as the last commit of a git repository, so that whoever has the desk can run
 * the same thing with the change and without.
 */
import { execFile } from "node:child_process";
import { lstat, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AsItWas } from "./as-it-was.js";
import type { FileWrite } from "./artifacts.js";
import type { CommandResult, RunCommandOptions, Workspace } from "./workspace.js";

/** What is put on a desk: files as they should be, and files to remove. */
export interface DeskChange {
  files: readonly FileWrite[];
  deletes?: readonly string[] | undefined;
}

/** For the commands of whoever puts a change aside there and brings it back within a second: Python is to keep nothing of what it compiles, which it would take for that of the other version. */
export const BACK_AND_FORTH = { PYTHONDONTWRITEBYTECODE: "1" };
/** Where git keeps what is put aside. */
const PUT_ASIDE = path.join(".git", "refs", "stash");

let gitIsHere: Promise<boolean> | undefined;
/** Whether this machine has git, which a desk needs to hold the project as it was. Looked up once. */
export const hasGit = (): Promise<boolean> => (gitIsHere ??= new Promise((resolve) => execFile("git", ["--version"], { timeout: 10_000 }, (error) => resolve(error === null))));

const nothing = (): void => undefined;
/** Folders that builds put what they make in, beside those that are no part of a project's files, and what only a compiler writes. */
const MADE = /(?:^|\/)(?:build|out|target|bin|obj|_build|__pycache__|\.[^/]+)\/|\.(?:class|pyc|o|beam)$/;

/**
 * Keeps each copy of a project whole. Several may be made at once, and while one is, nothing is written to the
 * project: a desk with half of what has just landed on it would say something about work nobody did.
 */
export class Still {
  private readonly copying = new Set<Promise<void>>();
  private writing: Promise<void> | undefined;

  /** Copy it, once what is being written has been. Whatever `work` finds of the project stays so until it is done. */
  async copy<T>(work: () => Promise<T>): Promise<T> {
    while (this.writing !== undefined) await this.writing;
    const turn = work();
    const over = turn.then(nothing, nothing).then(() => void this.copying.delete(over));
    this.copying.add(over);
    return turn;
  }

  /** Write to it, once every copy that was begun is made. One that is asked for meanwhile waits. */
  async write<T>(work: () => Promise<T>): Promise<T> {
    while (this.writing !== undefined) await this.writing;
    const turn = Promise.all(this.copying).then(work);
    this.writing = turn.then(nothing, nothing).then(() => {
      this.writing = undefined;
    });
    return turn;
  }
}

export class Desk {
  private gone = false;
  private remembered: Promise<boolean> | undefined;
  /** The project as it was when this was copied, for whoever runs commands here to compare with. */
  private was: AsItWas | undefined;

  private constructor(
    private readonly dir: string,
    /** The copy itself. Reading and writing here goes through the same guards as in the workspace. */
    readonly workspace: Workspace,
  ) {}

  /** Copy `source` to a new folder and put `change` on it. */
  static async open(source: Workspace, change?: DeskChange): Promise<Desk> {
    const dir = await mkdtemp(path.join(tmpdir(), "ensemble-desk-"));
    try {
      const desk = new Desk(dir, await source.copyTo(path.join(dir, "project")));
      if (change !== undefined) await desk.put(change);
      return desk;
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      throw error;
    }
  }

  /** Give it the project as it was when this was copied. */
  compareWith(was: AsItWas | undefined): this {
    this.was = was?.hold();
    return this;
  }

  /** Put a change on the desk: write its files, remove what it removes. */
  async put(change: DeskChange): Promise<void> {
    await this.workspace.remove(change.deletes ?? []);
    await this.workspace.write(change.files);
    await this.forgetCompiled(change.files.map((file) => file.path));
  }

  /** Take away what Python compiled of these files. It would go by that again for another file of the same size that was written in the same second, and with one letter for another a change is just that. */
  private async forgetCompiled(paths: readonly string[]): Promise<void> {
    for (const one of paths.filter((one) => one.endsWith(".py"))) {
      const kept = path.posix.join(path.posix.dirname(one), "__pycache__");
      const names = await readdir(path.join(this.dir, "project", kept)).catch(() => []);
      const its = names.filter((name) => name.startsWith(`${path.posix.basename(one, ".py")}.`));
      await this.workspace.remove(its.map((name) => `${kept}/${name}`)).catch(nothing);
    }
  }

  /**
   * Have the desk be a git repository whose last commit is the project as it was when this was copied, with the change on top
   * of it, as that is at the desk. `paths` are the files of the change. To be asked for before anybody's first command here,
   * and done once. Gives back whether it is one now.
   */
  remember(paths: readonly string[]): Promise<boolean> {
    return (this.remembered ??= this.takeWhatWas(paths).catch(() => false));
  }

  private async takeWhatWas(paths: readonly string[]): Promise<boolean> {
    if (this.was === undefined) return false;
    await this.was.putIn(path.join(this.dir, "project"));
    await this.forgetCompiled(paths);
    return true;
  }

  /** The files of a change that are not on the desk as it has them, and whether something is put aside there. */
  async strayed(change: DeskChange): Promise<{ files: string[]; aside: boolean }> {
    const isThere = async (path: string, content: string | null): Promise<boolean> => {
      const bytes = await this.workspace.readBytes(path).catch(() => undefined);
      return content === null ? bytes === null : bytes?.equals(Buffer.from(content, "utf8")) === true;
    };
    const all = [...change.files.map(({ path, content }) => ({ path, content })), ...(change.deletes ?? []).map((path) => ({ path, content: null }))];
    const there = await Promise.all(all.map(({ path, content }) => isThere(path, content)));
    const aside = await lstat(path.join(this.dir, "project", PUT_ASIDE)).then(
      () => true,
      () => false,
    );
    return { files: all.filter((_, at) => there[at] === false).map((one) => one.path), aside };
  }

  /**
   * Take away what was made of these files, by what it is called and where it is: `dist/cart.test.js` of
   * `test/cart.test.ts`, and `CartTest.class` of `CartTest.java`. What is part of the project's source stays.
   */
  async clearOutputsOf(paths: readonly string[]): Promise<void> {
    const stems = paths.map((one) => path.basename(one).replace(/\.[^.]+$/, "")).filter((one) => one !== "");
    if (stems.length === 0) return;
    const root = path.join(this.dir, "project");
    const source = new Set(await this.workspace.list(Infinity));
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(path.join(root, dir), { withFileTypes: true })) {
        const relative = dir === "" ? entry.name : `${dir}/${entry.name}`;
        if (entry.isDirectory()) {
          if (entry.name !== "node_modules" && entry.name !== ".git") await walk(relative);
        } else if (stems.some((stem) => entry.name.startsWith(`${stem}.`) || entry.name.startsWith(`${stem}$`)) && (!source.has(relative) || MADE.test(relative))) {
          await rm(path.join(root, relative), { force: true });
        }
      }
    };
    await walk("");
  }

  /** Run a command at the desk, shut in as every command of a run is. */
  run(command: string, timeoutMs: number, options: RunCommandOptions = {}): Promise<CommandResult> {
    return this.workspace.run(command, timeoutMs, options);
  }

  /** Throw the desk away. Safe to call more than once. */
  async dispose(): Promise<void> {
    if (this.gone) return;
    this.gone = true;
    await this.was?.letGo();
    await this.workspace.dispose();
    await rm(this.dir, { recursive: true, force: true });
  }
}
