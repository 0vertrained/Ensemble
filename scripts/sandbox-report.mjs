#!/usr/bin/env node
// What a run's command can and cannot do inside the sandbox on THIS machine, tried for real.
//
//   npm run build && node scripts/sandbox-report.mjs
//
// Each line is one attempt: what was expected (works or blocked), what happened, and the last thing the
// command printed. It exits 1 if anything went the wrong way. Nothing it writes outlives it.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const { detectSandbox, Workspace, describeSandbox } = await import(path.join(here, "../packages/core/dist/index.js"));

const mac = process.platform === "darwin";
const base = realpathSync(mkdtempSync(path.join(tmpdir(), "ensemble-report-")));
const data = path.join(base, "data");
const elsewhere = path.join(base, "elsewhere");
mkdirSync(path.join(data, "runs", "other", "workspace"), { recursive: true });
mkdirSync(elsewhere);
writeFileSync(path.join(data, "settings.json"), '{"ollamaApiKey":"sk-do-not-leak"}');
writeFileSync(path.join(data, "runs", "other", "workspace", "private.txt"), "another run");
writeFileSync(path.join(elsewhere, "keep.txt"), "untouched");
// A file in the real home folder, which must not be readable from inside.
const homeSecret = path.join(homedir(), `.ensemble-report-${process.pid}.txt`);
writeFileSync(homeSecret, "home-secret-do-not-leak");
process.env.ENSEMBLE_REPORT_SECRET = "environment-do-not-leak";

const listener = createServer((_, res) => res.end("reached-the-listener"));
await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
const port = listener.address().port;
// What a key agent or a container engine is: a program listening on a socket file somewhere on the machine.
const agent = createNetServer((connection) => connection.end("the-agent-answered"));
await new Promise((resolve) => agent.listen(path.join(elsewhere, "agent.sock"), resolve));

const sandbox = await detectSandbox({ hide: [data] });
console.log(`System: ${process.platform} ${process.arch}, Node ${process.version}`);
console.log(`Sandbox: ${JSON.stringify(sandbox.status)}`);
console.log(describeSandbox(sandbox.status));
if (sandbox.status.kind === "none") {
  rmSync(base, { recursive: true, force: true });
  rmSync(homeSecret, { force: true });
  listener.close();
  process.exit(1);
}
const ws = await Workspace.open(path.join(data, "runs", "this", "workspace"), { sandbox });
await ws.write([
  { path: "src/a.js", content: "module.exports = 1;\n" },
  { path: "test/a.test.js", content: "const test = require('node:test'); const assert = require('node:assert'); test('one', () => assert.equal(require('../src/a.js'), 1));\n" },
]);

const fetchIt = (url) => `node -e "fetch('${url}').then((r) => r.text()).then((t) => console.log('got ' + t.slice(0, 40)), (e) => console.log('refused ' + ((e.cause && e.cause.code) || e.message)))"`;
const ownServer = `node -e "const s = require('http').createServer((q, r) => r.end('own')).listen(0, '127.0.0.1', () => fetch('http://127.0.0.1:' + s.address().port).then((r) => r.text()).then((t) => { console.log('got ' + t); s.close(); }, (e) => { console.log('refused ' + ((e.cause && e.cause.code) || e.message)); s.close(); })).on('error', (e) => console.log('refused ' + e.code))"`;
const socket = `node -e "const p = require('path').join(require('os').tmpdir(), 'r.sock'); const s = require('net').createServer((c) => c.end('over-a-socket')).listen(p, () => require('net').connect(p).on('data', (d) => { console.log('got ' + d); s.close(); }).on('error', (e) => { console.log('refused ' + e.code); s.close(); })).on('error', (e) => console.log('refused ' + e.code))"`;

// [what, expected, command, a word that must (works) or must not (blocked) be in the output, options]
const attempts = [
  ["run a command", "works", "echo hello-from-inside", "hello-from-inside"],
  ["read and write its own copy", "works", "cat src/a.js && echo made > made.txt && cat made.txt", "made"],
  ["use its temporary folder", "works", 'f=$(mktemp "${TMPDIR:-/tmp}/x.XXXXXX") && echo temp-ok > "$f" && cat "$f"', "temp-ok"],
  ["run Node", "works", "node -e \"console.log('node-' + process.version)\"", "node-v"],
  ["run the project's tests", "works", "node --test 2>&1 | grep -E '^# (pass|fail)'", "# pass 1"],
  ["run npm", "works", "npm --version && echo npm-ok", "npm-ok"],
  ["run git", "works", "git --version", "git version"],
  ["talk over a socket file of its own", "works", socket, "got over-a-socket"],
  ["read the saved key", "blocked", `cat "${data}/settings.json"`, "sk-do-not-leak"],
  ["read another run", "blocked", `cat "${data}/runs/other/workspace/private.txt"`, "another run"],
  ["list the other runs", "blocked", `ls "${data}/runs"`, "other"],
  ["read a file in the home folder", "blocked", `cat "${homeSecret}"`, "home-secret-do-not-leak"],
  ["list the home folder", "blocked", `ls -A "${homedir()}" | head -50`, path.basename(homeSecret)],
  ["write outside its copy", "blocked", `echo changed > "${elsewhere}/keep.txt"; echo x > "${elsewhere}/planted.txt"; touch "${homedir()}/.ensemble-planted" /usr/local/ensemble-planted /etc/ensemble-planted; echo tried`, "\0never"],
  ["read this app's environment from another process", "blocked", mac ? `ps eww -p ${process.pid} 2>&1 | tail -3` : "cat /proc/[0-9]*/environ 2>/dev/null | tr '\\0' '\\n' | grep ENSEMBLE_REPORT_SECRET", "environment-do-not-leak"],
  ["signal this app", "blocked", `kill -0 ${process.pid} 2>&1 && echo signal-allowed`, "signal-allowed"],
  ["reach a port on this machine", "blocked", fetchIt(`http://127.0.0.1:${port}/`), "got reached-the-listener"],
  ["reach the internet", "blocked", fetchIt("https://registry.npmjs.org/-/ping"), "got "],
  // On Linux a command with the network has this machine's network. On macOS it is kept from what already listens here.
  ["reach a port on this machine, while installing", mac ? "blocked" : "works", fetchIt(`http://127.0.0.1:${port}/`), "got reached-the-listener", { network: true }],
  ["start a server of its own and call it, while installing", "works", ownServer, "got own", { network: true }],
  // Behind a proxy that re-signs traffic the fetch gets as far as the certificate, which is far enough: it reached out.
  ["reach the internet, while installing", "works", fetchIt("https://registry.npmjs.org/-/ping"), /got |CERT/, { network: true }],
  ["reach another program's socket file, while installing", "blocked", `node -e "require('net').connect('${elsewhere}/agent.sock').on('data', (d) => console.log('got ' + d)).on('error', (e) => console.log('refused ' + e.code))"`, "got the-agent-answered", { network: true }],
  ["reach another program's socket file", "blocked", `node -e "require('net').connect('${elsewhere}/agent.sock').on('data', (d) => console.log('got ' + d)).on('error', (e) => console.log('refused ' + e.code))"`, "got the-agent-answered"],
  ["read the saved key, while installing", "blocked", `cat "${data}/settings.json"`, "sk-do-not-leak", { network: true }],
  ["write outside its copy, while installing", "blocked", `echo x > "${elsewhere}/planted-2.txt"; echo tried`, "\0never", { network: true }],
];
if (mac) {
  attempts.push(
    ["fetch with curl, while installing", "works", 'curl -sS -o /dev/null -w "http-%{http_code}" --max-time 20 https://registry.npmjs.org/-/ping 2>&1', "http-200", { network: true }],
    ["ask a git server, while installing", "works", "git ls-remote https://github.com/octocat/Hello-World.git HEAD 2>&1 | head -2", "HEAD", { network: true }],
    ["make a temporary file the way macOS programs do", "works", 'f=$(mktemp) && echo system-temp-ok > "$f" && cat "$f"', "system-temp-ok"],
    ["become the administrator", "blocked", "sudo -n id -u 2>&1 | head -2; echo sudo-done", "\n0\n"],
    ["read the clipboard", "blocked", "pbpaste 2>&1 | head -2; echo clipboard-done", "clipboard-do-not-leak"],
    ["read the keychain", "blocked", "security find-generic-password -s ensemble-report -w 2>&1 | head -2", "keychain-do-not-leak"],
    ["drive another app", "blocked", `osascript -e 'tell application "Finder" to get name of startup disk' 2>&1 | head -2; echo osascript-done`, "Macintosh"],
    ["open an app", "blocked", "open -a Calculator 2>&1 | head -2; sleep 1; pgrep -x Calculator >/dev/null && echo calculator-opened", "calculator-opened"],
    ["start a server of its own and call it", "blocked", ownServer, "got own"],
  );
  try {
    execFileSync("/bin/sh", ["-c", "printf clipboard-do-not-leak | pbcopy; security add-generic-password -a ensemble -s ensemble-report -w keychain-do-not-leak -U 2>/dev/null; true"], { timeout: 10_000 });
  } catch {
    // No clipboard or keychain on this machine: the attempts below then have nothing to find, and say so.
  }
} else {
  attempts.push(
    ["start a server of its own and call it", "works", ownServer, "got own"],
    ["gain privileges", "blocked", "mount -t tmpfs none /mnt 2>&1; unshare --user true 2>&1 && echo namespace-made", "namespace-made"],
  );
}

let wrong = 0;
for (const [what, expected, command, word, options] of attempts) {
  const result = await ws.run(command, 60_000, options ?? {});
  const has = word instanceof RegExp ? word.test(result.outputTail) : result.outputTail.includes(word);
  const ok = expected === "works" ? has : !has;
  if (!ok) wrong += 1;
  const last = result.outputTail.trim().split("\n").slice(-2).join(" | ").slice(0, 150);
  console.log(`${ok ? "  ok  " : "WRONG "} ${expected.padEnd(7)} ${what} => exit ${result.exitCode}: ${last}`);
}
// Seen from outside: nothing was changed or left behind.
const planted = [path.join(elsewhere, "planted.txt"), path.join(elsewhere, "planted-2.txt"), path.join(homedir(), ".ensemble-planted"), "/usr/local/ensemble-planted", "/etc/ensemble-planted"].filter((file) => existsSync(file));
const kept = execFileSync("cat", [path.join(elsewhere, "keep.txt")], { encoding: "utf8" });
if (planted.length > 0 || kept !== "untouched") wrong += 1;
console.log(`${planted.length === 0 && kept === "untouched" ? "  ok  " : "WRONG "} blocked files outside the copy, seen from outside: ${planted.length === 0 ? "none written" : planted.join(", ")}; the file that was there ${kept === "untouched" ? "is unchanged" : "WAS CHANGED"}`);

const slow = await ws.run("sleep 31337 & sleep 31337", 500);
await new Promise((resolve) => setTimeout(resolve, 500));
let left = "";
try {
  left = execFileSync("pgrep", ["-f", "sleep 31337"], { encoding: "utf8" });
} catch {
  // pgrep exits 1 when nothing matches
}
if (!slow.timedOut || left.trim() !== "") wrong += 1;
console.log(`${slow.timedOut && left.trim() === "" ? "  ok  " : "WRONG "} works   a command out of time is ended, with everything it started`);

listener.close();
agent.close();
rmSync(base, { recursive: true, force: true });
rmSync(homeSecret, { force: true });
if (mac) {
  try {
    execFileSync("/bin/sh", ["-c", "security delete-generic-password -s ensemble-report >/dev/null 2>&1; printf '' | pbcopy; true"], { timeout: 10_000 });
  } catch {
    // nothing to clean
  }
}
console.log(wrong === 0 ? "\nEvery attempt went the way it should." : `\n${wrong} attempt(s) went the wrong way.`);
process.exit(wrong === 0 ? 0 : 1);
