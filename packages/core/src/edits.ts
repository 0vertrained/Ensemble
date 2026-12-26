/**
 * Turns a developer's change set into complete file contents.
 *
 * A developer can send whole files, or edits: "find this text, put that in
 * its place". An edit only applies when its find text is in the file exactly
 * once, so a change can never land somewhere the developer did not mean. It
 * can also name files to remove: a file is removed only when it is there,
 * and never in the same change that writes or edits it.
 */
import type { Change, ChangeSet, FileWrite } from "./artifacts.js";

export type Resolved = { ok: true; change: Change } | { ok: false; problems: string[] };

function count(haystack: string, needle: string): number {
  let n = 0;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) n += 1;
  return n;
}

/**
 * Apply `change` on top of `base`, the current contents of the files the
 * developer was shown. Every problem is worded so the developer can fix it
 * on the next attempt.
 */
export function resolveChange(change: ChangeSet, base: ReadonlyMap<string, string>): Resolved {
  const problems: string[] = [];
  const written = new Map<string, string>(change.files.map((f) => [f.path, f.content]));
  const edited = new Map<string, string>();

  for (const [index, edit] of change.edits.entries()) {
    const label = `edits[${index}] (${edit.path})`;
    if (written.has(edit.path)) {
      problems.push(`${label}: ${edit.path} is also in files. Send a file whole or edit it, not both.`);
      continue;
    }
    const current = edited.get(edit.path) ?? base.get(edit.path);
    if (current === undefined) {
      problems.push(`${label}: ${edit.path} does not exist yet, so there is nothing to edit. Put its complete contents in files.`);
      continue;
    }
    if (edit.find === edit.replace) {
      problems.push(`${label}: find and replace are the same text, so this edit changes nothing.`);
      continue;
    }
    // A file with Windows line endings is still matched by find text written with plain newlines.
    const crlf = current.includes("\r\n") && !edit.find.includes("\r\n");
    const find = crlf ? edit.find.replaceAll("\n", "\r\n") : edit.find;
    const replace = crlf ? edit.replace.replaceAll("\n", "\r\n") : edit.replace;

    const found = count(current, find);
    if (found === 0) {
      // The slip behind most of these in code with escapes in it. It is told, and not put right: the text to put in
      // its place may have the same slip or not, and only its author knows.
      const halved = find.includes("\\") && count(current, find.replaceAll("\\", "\\\\")) === 1;
      problems.push(
        halved
          ? `${label}: the find text is not in the file, but it is there with twice the backslashes. In a JSON string ` +
              `each backslash of the file is written as two, so two that stand side by side in the file are four in ` +
              `your reply. Write find so, and check replace and the contents of files for the same slip.`
          : `${label}: the find text is not in the file. It has to match the file character for character, including ` +
              `indentation and line breaks, and must not include the line numbers shown by read_file. Copy it from the ` +
              `current contents of the file.`,
      );
      continue;
    }
    if (found > 1) {
      problems.push(`${label}: the find text appears ${found} times. Include more of the surrounding lines so it matches one place only.`);
      continue;
    }
    const at = current.indexOf(find);
    edited.set(edit.path, current.slice(0, at) + replace + current.slice(at + find.length));
  }

  const deletes = [...new Set(change.deletes ?? [])];
  for (const path of deletes) {
    if (written.has(path) || edited.has(path) || change.edits.some((edit) => edit.path === path)) {
      problems.push(`deletes (${path}): ${path} is also written or edited in this change. Remove a file or change it, not both.`);
    } else if (!base.has(path)) {
      problems.push(`deletes (${path}): ${path} does not exist, so there is nothing to remove.`);
    }
  }

  if (problems.length > 0) return { ok: false, problems };
  // Models retyping a file tend to drop its final newline, which shows up as a change nobody asked for.
  for (const [path, content] of written) {
    const old = base.get(path);
    if (content !== "" && !content.endsWith("\n") && (old === undefined || old.endsWith("\n"))) {
      written.set(path, `${content}${old?.includes("\r\n") === true ? "\r\n" : "\n"}`);
    }
  }
  const files: FileWrite[] = [...written, ...edited].map(([path, content]) => ({ path, content }));
  return { ok: true, change: { taskId: change.taskId, summary: change.summary, files, ...(deletes.length > 0 ? { deletes } : {}) } };
}
