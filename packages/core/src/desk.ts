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
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FileWrite } from "./artifacts.js";
import type { CommandResult, RunCommandOptions, Workspace } from "./workspace.js";

/** What is put on a desk: files as they should be, and files to remove. */
export interface DeskChange {
  files: readonly FileWrite[];
  deletes?: readonly string[] | undefined;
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
