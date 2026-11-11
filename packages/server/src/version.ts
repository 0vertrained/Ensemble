/**
 * Which version of the app is running: the commit its code was built from.
 *
 * It is read straight from the files git keeps, without running git. Where the
 * app is installed as a service it runs as an account that does not own the
 * folder, and git refuses to answer in a folder that belongs to someone else.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

const HASH = /^[0-9a-f]{40}$/;

/** The commit checked out in `root`, shortened the way git shortens it. Undefined when `root` is not a checkout. */
export async function readCommit(root: string): Promise<string | undefined> {
  const kept = async (file: string): Promise<string> => (await readFile(path.join(root, ".git", file), "utf8").catch(() => "")).trim();

  const head = await kept("HEAD");
  // A checkout of one commit rather than of a branch names the commit itself.
  if (HASH.test(head)) return head.slice(0, 7);
  const branch = /^ref: (refs\/[\w./-]+)$/.exec(head)?.[1];
  if (branch === undefined || branch.includes("..")) return undefined;

  const own = await kept(branch);
  if (HASH.test(own)) return own.slice(0, 7);
  // Git sometimes gathers its branches into one file, a line for each.
  const packed = (await kept("packed-refs")).split("\n").find((line) => line.endsWith(` ${branch}`));
  const commit = packed?.split(" ")[0] ?? "";
  return HASH.test(commit) ? commit.slice(0, 7) : undefined;
}
