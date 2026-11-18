/**
 * Skills: procedures the agents have written down for next time.
 *
 * A skill is a short Markdown document that says when it applies and what
 * to do, kept as `SKILL.md` in a folder named after it, in the layout other
 * agent harnesses use for the same thing. An agent is always shown the list
 * of skills, one line each, and reads a skill's text only when a job calls
 * for it, so a long shelf of skills costs a prompt very little.
 *
 * Skills are written by agents after work that took several steps, and by
 * the person. Like wiki pages, what a model sends is checked here: the name
 * becomes a safe folder name and sizes are bounded.
 */
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { slugOf } from "./wiki.js";

export const SKILL_LIMITS = { name: 48, description: 120, body: 8_000, skills: 300 } as const;

export interface SkillEntry {
  name: string;
  /** When to reach for it, in one line. This is all an agent sees until it opens the skill. */
  description: string;
  by: "you" | "agent";
  updated: string;
  /** How many times an agent has opened it to follow it, and when it last did. */
  opened: number;
  lastOpened?: string;
}

export interface Skill extends SkillEntry {
  body: string;
}

export class SkillError extends Error {}

const oneLine = (text: string, most: number): string => text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, most).trim();

function parse(name: string, text: string): Skill {
  const head = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  const fields = new Map<string, string>();
  for (const line of (head?.[1] ?? "").split("\n")) {
    const at = line.indexOf(":");
    if (at > 0) fields.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  return {
    name,
    description: fields.get("description") ?? "",
    by: fields.get("by") === "you" ? "you" : "agent",
    updated: fields.get("updated") ?? "",
    opened: 0,
    body: head === null ? text : text.slice(head[0].length),
  };
}

/** How often each skill has been opened. Kept beside the skills, so that opening one never rewrites it. */
type Usage = Record<string, { opened: number; last: string }>;

export class Skills {
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(
    readonly dir: string,
    private readonly now: () => Date,
  ) {}

  static async open(dir: string, options: { now?: () => Date } = {}): Promise<Skills> {
    await mkdir(dir, { recursive: true });
    return new Skills(dir, options.now ?? (() => new Date()));
  }

  private file(name: string): string {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > SKILL_LIMITS.name) throw new SkillError(`"${name}" is not a skill name. Use lower case letters, digits and hyphens.`);
    return path.join(this.dir, name, "SKILL.md");
  }

  private async usage(): Promise<Usage> {
    try {
      const kept = JSON.parse(await readFile(path.join(this.dir, "usage.json"), "utf8")) as unknown;
      const usage: Usage = {};
      for (const [name, value] of Object.entries(typeof kept === "object" && kept !== null ? kept : {})) {
        const one = value as { opened?: unknown; last?: unknown } | null;
        if (typeof one?.opened === "number" && typeof one.last === "string") usage[name] = { opened: Math.max(0, Math.floor(one.opened)), last: one.last };
      }
      return usage;
    } catch {
      return {};
    }
  }

  private async keepUsage(usage: Usage): Promise<void> {
    const file = path.join(this.dir, "usage.json");
    await writeFile(`${file}.tmp`, JSON.stringify(usage, null, 2) + "\n", "utf8");
    await rename(`${file}.tmp`, file);
  }

  private withUsage<T extends Skill>(skill: T, usage: Usage): T {
    const used = usage[skill.name];
    return used === undefined ? skill : { ...skill, opened: used.opened, lastOpened: used.last };
  }

  async read(name: string): Promise<Skill | undefined> {
    const slug = slugOf(name).slice(0, SKILL_LIMITS.name);
    if (slug === "") return undefined;
    const text = await readFile(this.file(slug), "utf8").catch(() => null);
    return text === null ? undefined : this.withUsage(parse(slug, text), await this.usage());
  }

  async list(): Promise<SkillEntry[]> {
    const skills: SkillEntry[] = [];
    const usage = await this.usage();
    for (const entry of (await readdir(this.dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(entry.name)) continue;
      const text = await readFile(this.file(entry.name), "utf8").catch(() => null);
      if (text === null) continue;
      const { body: _body, ...skill } = this.withUsage(parse(entry.name, text), usage);
      skills.push(skill);
    }
    return skills;
  }

  /** Note that an agent opened a skill to follow it. A skill that is never opened is one the shelf may not need. */
  opened(name: string): Promise<void> {
    const turn = this.queue.then(async () => {
      const usage = await this.usage();
      usage[name] = { opened: (usage[name]?.opened ?? 0) + 1, last: this.now().toISOString() };
      await this.keepUsage(usage);
    });
    this.queue = turn.catch(() => undefined);
    return turn;
  }

  /** Write a skill, new or in place of the one with the same name. */
  write(input: { name: string; description: string; body: string }, by: "you" | "agent"): Promise<Skill> {
    const turn = this.queue.then(async () => {
      const name = slugOf(input.name).slice(0, SKILL_LIMITS.name).replace(/-+$/g, "");
      if (name === "") throw new SkillError("A skill needs a name with at least one letter or digit in it.");
      const description = oneLine(input.description, SKILL_LIMITS.description);
      if (description === "") throw new SkillError("A skill needs one line saying when to use it.");
      const body = input.body.replace(/\r\n/g, "\n").trim();
      if (body === "") throw new SkillError("A skill needs its steps.");
      if (body.length > SKILL_LIMITS.body) throw new SkillError(`A skill holds at most ${SKILL_LIMITS.body} characters. Keep the steps, and put the background in the wiki.`);
      const file = this.file(name);
      if ((await this.read(name)) === undefined && (await this.list()).length >= SKILL_LIMITS.skills) throw new SkillError(`There can be at most ${SKILL_LIMITS.skills} skills.`);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(`${file}.tmp`, `---\nname: ${name}\ndescription: ${description}\nby: ${by}\nupdated: ${this.now().toISOString()}\n---\n${body}\n`, "utf8");
      await rename(`${file}.tmp`, file);
      return (await this.read(name)) as Skill;
    });
    this.queue = turn.catch(() => undefined);
    return turn;
  }

  /** Take a skill away. Only a person does this. */
  async remove(name: string): Promise<boolean> {
    const skill = await this.read(name);
    if (skill === undefined) return false;
    await rm(path.dirname(this.file(skill.name)), { recursive: true, force: true });
    // What is known of how it was used goes with it, so a new skill of the same name starts from nothing.
    const turn = this.queue.then(async () => {
      const usage = await this.usage();
      if (usage[skill.name] === undefined) return;
      delete usage[skill.name];
      await this.keepUsage(usage);
    });
    this.queue = turn.catch(() => undefined);
    await turn.catch(() => undefined);
    return true;
  }

  /** The shelf as an agent is shown it: one line a skill. */
  async index(): Promise<string> {
    const skills = await this.list();
    return skills.length === 0 ? "(no skills have been written yet)" : skills.map((skill) => `- ${skill.name}: ${skill.description}`).join("\n");
  }
}
