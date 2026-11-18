/**
 * A place that stands in for GitHub as far as git is concerned: bare repositories served over HTTP by git's
 * own server program. Anyone may read from it. A push is let in only when the request carries the token, the
 * way GitHub's own tools send one, and is turned away the way GitHub turns one away otherwise.
 */
import { execFileSync, spawn } from "node:child_process";
import { accessSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

export interface GitHost {
  /** The address of a repository here, as a clone or a push is given it. */
  url(repo: string): string;
  /** Where a repository's files are kept, to look at what arrived. */
  dir(repo: string): string;
  /** Make a repository with one commit on its main branch, and give back that commit. */
  seed(repo: string, files: Record<string, string>): Promise<string>;
  /** Every request that came, oldest first, with the authorization it carried. */
  seen: { method: string; path: string; authorization: string | undefined }[];
  close(): Promise<void>;
}

/** The line git sends for a token, as GitHub's own tools make it. */
export const tokenHeader = (token: string): string => `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;

const program = ((): string | undefined => {
  try {
    const found = path.join(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(), "git-http-backend");
    accessSync(found);
    return found;
  } catch {
    return undefined;
  }
})();
/** Whether this machine has what the stand-in is made of. */
export const hasGitHost = program !== undefined;

const quiet = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" };
const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=Someone", "-c", "user.email=someone@example.com", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: cwd, ...quiet },
  });

export async function gitHost(root: string, token: string): Promise<GitHost> {
  if (program === undefined) throw new Error("git's server program is not on this machine");
  const expected = tokenHeader(token).slice("Authorization: ".length);
  const seen: GitHost["seen"] = [];
  const server = http.createServer((req, res) => {
    const at = new URL(req.url ?? "/", "http://host");
    const authorization = req.headers.authorization;
    seen.push({ method: req.method ?? "", path: at.pathname + at.search, authorization });
    const writes = at.searchParams.get("service") === "git-receive-pack" || at.pathname.endsWith("/git-receive-pack");
    if (writes && authorization !== expected) {
      // As GitHub answers: a request with no name on it is asked for one, and a name that may not write is refused.
      res.writeHead(authorization === undefined ? 401 : 403, authorization === undefined ? { "www-authenticate": 'Basic realm="GitHub"' } : {});
      res.end(authorization === undefined ? "" : "Write access to repository not granted.\n");
      return;
    }
    const child = spawn(program, [], {
      env: {
        PATH: process.env["PATH"] ?? "/usr/bin:/bin",
        ...quiet,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: "1",
        REQUEST_METHOD: req.method ?? "GET",
        PATH_INFO: at.pathname,
        QUERY_STRING: at.search.slice(1),
        CONTENT_TYPE: req.headers["content-type"] ?? "",
        ...(req.headers["content-length"] === undefined ? {} : { CONTENT_LENGTH: req.headers["content-length"] }),
        ...(req.headers["content-encoding"] === undefined ? {} : { HTTP_CONTENT_ENCODING: req.headers["content-encoding"] }),
        ...(req.headers["git-protocol"] === undefined ? {} : { GIT_PROTOCOL: String(req.headers["git-protocol"]) }),
        REMOTE_ADDR: "127.0.0.1",
        ...(writes ? { REMOTE_USER: "owner" } : {}),
      },
    });
    req.pipe(child.stdin);
    child.stdin.on("error", () => undefined);
    // The program answers the way a web server's helper does: its own heading lines, a blank line, then the body.
    let head = Buffer.alloc(0);
    let begun = false;
    child.stdout.on("data", (chunk: Buffer) => {
      if (begun) {
        res.write(chunk);
        return;
      }
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf("\r\n\r\n");
      if (end === -1) return;
      let status = 200;
      const headers: Record<string, string> = {};
      for (const line of head.subarray(0, end).toString("latin1").split("\r\n")) {
        const colon = line.indexOf(":");
        if (colon === -1) continue;
        const name = line.slice(0, colon).trim().toLowerCase();
        if (name === "status") status = Number.parseInt(line.slice(colon + 1).trim(), 10);
        else headers[name] = line.slice(colon + 1).trim();
      }
      res.writeHead(status, headers);
      res.write(head.subarray(end + 4));
      begun = true;
    });
    child.on("close", () => {
      if (!begun) res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const dir = (repo: string): string => path.join(root, `${repo}.git`);
  return {
    url: (repo) => `http://127.0.0.1:${port}/${repo}.git`,
    dir,
    seen,
    async seed(repo, files) {
      const work = path.join(root, ".seed", repo);
      await mkdir(work, { recursive: true });
      await mkdir(path.dirname(dir(repo)), { recursive: true });
      git(root, "init", "--quiet", "--bare", "--initial-branch=main", dir(repo));
      git(work, "init", "--quiet", "--initial-branch=main");
      for (const [file, content] of Object.entries(files)) {
        await mkdir(path.dirname(path.join(work, file)), { recursive: true });
        await writeFile(path.join(work, file), content, "utf8");
      }
      git(work, "add", "--all");
      git(work, "commit", "--quiet", "-m", "The project");
      git(work, "push", "--quiet", dir(repo), "main");
      return git(work, "rev-parse", "HEAD").trim();
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** What a repository on the host has under a name, or undefined when it has nothing there. */
export const hostRef = (host: GitHost, repo: string, ref: string): string | undefined => {
  try {
    return git(host.dir(repo), "rev-parse", "--verify", "--quiet", ref).trim();
  } catch {
    return undefined;
  }
};

/** All the branches a repository on the host has. */
export const hostBranches = (host: GitHost, repo: string): string[] =>
  git(host.dir(repo), "for-each-ref", "--format=%(refname:short)", "refs/heads")
    .trim()
    .split("\n")
    .filter((name) => name !== "");
