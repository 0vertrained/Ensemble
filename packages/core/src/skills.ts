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
    body: head === null ? text : text.slice(head[0].length),
  };
}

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

  async read(name: string): Promise<Skill | undefined> {
    const slug = slugOf(name).slice(0, SKILL_LIMITS.name);
    if (slug === "") return undefined;
    const text = await readFile(this.file(slug), "utf8").catch(() => null);
    return text === null ? undefined : parse(slug, text);
  }

  async list(): Promise<SkillEntry[]> {
    const skills: SkillEntry[] = [];
    for (const entry of (await readdir(this.dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(entry.name)) continue;
      const skill = await this.read(entry.name);
      if (skill !== undefined) skills.push({ name: skill.name, description: skill.description, by: skill.by, updated: skill.updated });
    }
    return skills;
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
    return true;
  }

  /** The shelf as an agent is shown it: one line a skill. */
  async index(): Promise<string> {
    const skills = await this.list();
    return skills.length === 0 ? "(no skills have been written yet)" : skills.map((skill) => `- ${skill.name}: ${skill.description}`).join("\n");
  }
}
