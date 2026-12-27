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
 */
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FileWrite } from "./artifacts.js";
import type { CommandResult, RunCommandOptions, Workspace } from "./workspace.js";

/** What is put on a desk: files as they should be, and files to remove. */
export interface DeskChange {
  files: readonly FileWrite[];
  deletes?: readonly string[] | undefined;
}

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

  /** Put a change on the desk: write its files, remove what it removes. */
  async put(change: DeskChange): Promise<void> {
    await this.workspace.remove(change.deletes ?? []);
    await this.workspace.write(change.files);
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
    await this.workspace.dispose();
    await rm(this.dir, { recursive: true, force: true });
  }
}
