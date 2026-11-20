/**
 * What the owner tells each role of the team for every run: standing instructions, one file a role, kept at
 * `<data>/roles/<role>.md`.
 *
 * The files are read again at the start of every run, so one changed by hand counts from the next run, with no
 * restart. What a role's file says is added to what the harness tells the role. It does not replace it, and it
 * cannot widen what the role may do, which is held in code. Only the owner changes them, from Settings or on the
 * disk. The aide has no tool for it, and the sandbox hides the folder from every command a run executes, as it
 * hides the rest of the app's own folder.
 */
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { INSTRUCTION_CHARS, ROLES, cleanInstructions, type RoleId, type RoleInstructions } from "@ensemble/core";
import { RunError } from "./runs.js";

/** One role as Settings shows it: what the harness tells it, and what the owner adds. */
export interface RoleView {
  id: RoleId;
  title: string;
  /** What the harness itself tells the role. It is not the owner's to change. */
  charter: string;
  /** What the owner tells it, as its file holds it now. Empty for nothing. */
  text: string;
  /** True when the file holds more than a run is given of it: one that was made longer by hand. */
  cut: boolean;
}

const ORDER = Object.keys(ROLES) as RoleId[];

const plain = (text: string): string => text.replace(/\r\n?/g, "\n").trim();

/** What the files in a folder of roles say, as a run starting now is to be told it. A folder that is not there says nothing. */
export async function readInstructions(folder: string): Promise<RoleInstructions> {
  const found: Record<string, string> = {};
  for (const id of ORDER) {
    const text = await readFile(path.join(folder, `${id}.md`), "utf8").catch(() => undefined);
    if (text !== undefined) found[id] = text;
  }
  return cleanInstructions(found);
}

export class StandingInstructions {
  private constructor(private readonly folder: string) {}

  static async open(dataDir: string): Promise<StandingInstructions> {
    const folder = path.join(dataDir, "roles");
    await mkdir(folder, { recursive: true });
    return new StandingInstructions(folder);
  }

  /** The folder the files are in, for whoever edits them by hand. */
  get where(): string {
    return this.folder;
  }

  /** Every role, in the order the work reaches them, with what the harness tells it and what the owner adds. */
  async view(): Promise<RoleView[]> {
    const out: RoleView[] = [];
    for (const id of ORDER) {
      const text = plain(await readFile(this.file(id), "utf8").catch(() => ""));
      out.push({ id, title: ROLES[id].title, charter: ROLES[id].charter, text, cut: text.length > INSTRUCTION_CHARS });
    }
    return out;
  }

  /** What each role is to be told on a run that starts now. Only the roles that are told something are in it. */
  forRun(): Promise<RoleInstructions> {
    return readInstructions(this.folder);
  }

  /** Set what one role is told, from the next run on. Empty text clears it. */
  async set(input: unknown): Promise<void> {
    const body = (typeof input === "object" && input !== null ? input : {}) as { role?: unknown; text?: unknown };
    const role = body.role;
    if (typeof role !== "string" || !(ORDER as string[]).includes(role)) throw new RunError(400, "Say which role these instructions are for.");
    if (typeof body.text !== "string") throw new RunError(400, "Give the instructions as text. Empty text clears them.");
    const text = plain(body.text);
    if (text.length > INSTRUCTION_CHARS) {
      throw new RunError(400, `Keep them to ${INSTRUCTION_CHARS.toLocaleString("en-US")} characters. These are ${text.length.toLocaleString("en-US")}.`);
    }
    const file = this.file(role as RoleId);
    if (text === "") {
      await rm(file, { force: true });
      return;
    }
    // Written beside the file and moved over it, so that a run starting at that moment reads the old text or the
    // new one, and never half of either.
    const next = `${file}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(next, `${text}\n`, "utf8");
    await rename(next, file);
  }

  private file(id: RoleId): string {
    return path.join(this.folder, `${id}.md`);
  }
}
