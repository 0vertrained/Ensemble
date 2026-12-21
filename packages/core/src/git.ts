/**
 * How the harness calls git, every time: with a fixed set of arguments and an environment of its own. The
 * machine's and the person's git settings are left out of it, no hook runs, and nothing is ever asked for at a
 * prompt. Nothing a model wrote is ever a command here, and a file's name is only ever a name: git would read
 * one such as "[id].js" or ":(top)x" as a pattern or an instruction.
 */
import { execFile } from "node:child_process";

export interface GitCall {
  /** The folder git is run in. */
  cwd: string;
  /** Where git would look for a person's own settings: somewhere that holds none. */
  home: string;
  /** Whose name goes on what is recorded. */
  author: { name: string; email: string };
  env?: Record<string, string>;
  config?: Record<string, string>;
  /** What it is given to read. */
  input?: string | Buffer;
  timeoutMs?: number;
  /** The most it may print, in bytes. More than that is an error. */
  most?: number;
}

/** Run git, and give back what it printed as it printed it. What went wrong is said in git's own words. */
export function gitBytes(args: readonly string[], call: GitCall): Promise<Buffer> {
  const settings: Record<string, string> = {
    "core.hooksPath": "/dev/null",
    "core.fsmonitor": "false",
    "core.autocrlf": "false",
    "commit.gpgsign": "false",
    "gc.auto": "0",
    "user.name": call.author.name,
    "user.email": call.author.email,
    ...call.config,
  };
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      [...Object.entries(settings).flatMap(([key, value]) => ["-c", `${key}=${value}`]), ...args],
      {
        cwd: call.cwd,
        encoding: "buffer",
        timeout: call.timeoutMs ?? 60_000,
        maxBuffer: call.most ?? 16_000_000,
        env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: call.home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", GIT_LITERAL_PATHSPECS: "1", ...call.env },
      },
      (error, stdout, stderr) => (error ? reject(new Error(String(stderr.length > 0 ? stderr : error.message).trim())) : resolve(stdout)),
    );
    // One that stops before it has read everything has said why, and that is what is reported.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(call.input ?? "");
  });
}

/** The same, as text. */
export const git = (args: readonly string[], call: GitCall): Promise<string> => gitBytes(args, call).then((printed) => printed.toString("utf8"));
