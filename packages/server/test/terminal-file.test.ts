import { mkdtemp, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectSandbox } from "@ensemble/core";
import { Owner, RunManager, startUiServer } from "../src/index.js";

const closing: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(closing.splice(0).map((close) => close()));
});

describe("the terminal app, as the server hands it out", () => {
  it("is one file, given before anyone signs in, with the app's commit written into it", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ensemble-terminal-file-"));
    const built = path.join(root, "term.js");
    await writeFile(built, '#!/usr/bin/env node\nconst HANDED_OUT_AT = "__ENSEMBLE_COMMIT__";\nconsole.log(HANDED_OUT_AT);\n//# sourceMappingURL=term.js.map\n');
    const dataDir = path.join(root, "data");
    const manager = new RunManager({ dataDir, sandbox: await detectSandbox({ mode: "off" }) });
    const owner = await Owner.open(dataDir);
    await owner.choose("a long enough password");
    const server = await startUiServer({ manager, terminalFile: built, commit: "abc1234", owner, requireSignIn: true });
    closing.push(() => server.close());

    const handed = await fetch(`${server.url}/ensemble.mjs`);
    expect(handed.status).toBe(200);
    expect(handed.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(handed.headers.get("content-disposition")).toBe('attachment; filename="ensemble.mjs"');
    expect(handed.headers.get("cache-control")).toBe("no-store");
    // The commit is written in, and the pointer to a map that is not handed out is taken off.
    expect(await handed.text()).toBe('#!/usr/bin/env node\nconst HANDED_OUT_AT = "abc1234";\nconsole.log(HANDED_OUT_AT);\n');
    // It is the app's own code and holds nothing secret. The API behind it still asks who is there.
    expect((await fetch(`${server.url}/api/runs`)).status).toBe(401);
    // Like everything else, it answers only to the names this server goes by.
    const elsewhere = await new Promise<number>((resolve) => {
      httpRequest({ host: "127.0.0.1", port: new URL(server.url).port, path: "/ensemble.mjs", headers: { host: "evil.example" } }, (response) => resolve(response.statusCode ?? 0)).end();
    });
    expect(elsewhere).toBe(403);
  });

  it("is not there on a server that was given no file, or whose file is missing, and the commit is left as it was where none is known", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ensemble-terminal-file-"));
    const manager = new RunManager({ dataDir: path.join(root, "data"), sandbox: await detectSandbox({ mode: "off" }) });
    const without = await startUiServer({ requireSignIn: false, manager });
    closing.push(() => without.close());
    const none = await fetch(`${without.url}/ensemble.mjs`);
    expect(none.status).toBe(404);
    expect(((await none.json()) as { error: string }).error).toBe("This server does not hand out the terminal app.");

    const missing = await startUiServer({ requireSignIn: false, manager, terminalFile: path.join(root, "not-built.js") });
    closing.push(() => missing.close());
    expect((await fetch(`${missing.url}/ensemble.mjs`)).status).toBe(404);

    const built = path.join(root, "term.js");
    await writeFile(built, 'const HANDED_OUT_AT = "__ENSEMBLE_COMMIT__";\n');
    const unknown = await startUiServer({ requireSignIn: false, manager, terminalFile: built });
    closing.push(() => unknown.close());
    expect(await (await fetch(`${unknown.url}/ensemble.mjs`)).text()).toBe('const HANDED_OUT_AT = "__ENSEMBLE_COMMIT__";\n');
  });
});
