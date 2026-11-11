#!/usr/bin/env node
/**
 * Builds one self-contained page that replays recorded runs with no server
 * behind it: the same app, with the runs written into the page.
 *
 *   node scripts/build-static.mjs "Label=path/to/events.jsonl" ... [--out file.html]
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { projectRun } from "../packages/core/dist/index.js";

const root = path.resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const outAt = args.indexOf("--out");
const out = path.resolve(outAt === -1 ? path.join(root, "packages/web/dist-static/ensemble.html") : args[outAt + 1]);
const inputs = args.filter((_, i) => outAt === -1 || (i !== outAt && i !== outAt + 1));
if (inputs.length === 0) throw new Error('give at least one run as "Label=path/to/events.jsonl"');

const runs = inputs.map((input, index) => {
  const at = input.indexOf("=");
  const label = input.slice(0, at);
  const events = readFileSync(input.slice(at + 1), "utf8").split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line));
  const view = projectRun(events);
  return {
    summary: {
      id: `recorded-${index + 1}`,
      title: view.title,
      source: label,
      startedAt: events[0].at,
      status: view.status,
      ...(view.reason === undefined ? {} : { reason: view.reason }),
      modelCalls: view.modelCalls,
      tokens: view.tokens,
      live: false,
    },
    events,
  };
});

execFileSync("npx", ["vite", "build", "--mode", "static"], { cwd: path.join(root, "packages/web"), stdio: "inherit" });
// The page stands alone, so nothing in it may point at a file beside it: the icon goes in with it, and the
// links that only mean something on a server (the home-screen app) are left out.
const icon = readFileSync(path.join(root, "packages/web/public/monitor-icon-192.png")).toString("base64");
const page = readFileSync(path.join(root, "packages/web/dist-static/index.html"), "utf8")
  .replace(/<link rel="icon"[^>]*>/, () => `<link rel="icon" type="image/png" href="data:image/png;base64,${icon}" />`)
  .replace(/\s*<link rel="(manifest|apple-touch-icon)"[^>]*>/g, "")
  .replace(/\s*<meta name="(apple-mobile-web-app-[a-z-]+|mobile-web-app-capable)"[^>]*>/g, "");
// "<" is escaped so nothing inside a run's text can end the script element early.
const data = JSON.stringify(runs).replace(/</g, "\\u003c");
const holder = `<script id="ensemble-runs" type="application/json">${data}</script>`;
if (!page.includes('<div id="root"></div>')) throw new Error("the built page has no root element to put the runs before");
writeFileSync(out, page.replace('<div id="root"></div>', () => `${holder}<div id="root"></div>`).replace(/<title>.*?<\/title>/, "<title>Ensemble: recorded runs</title>"));
console.log(`${runs.length} run(s) written into ${out}`);
