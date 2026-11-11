// Run with exactly the service's own restrictions and limits. This process stands in for the app; the commands
// it starts are what a run would execute.
const m = await import("/opt/ensemble/packages/core/dist/index.js");
const sandbox = await m.detectSandbox({ mode: "required", hide: ["/var/lib/ensemble/data"] });
console.log("INSIDE sandbox:", JSON.stringify(sandbox.status));
const ws = await m.Workspace.open("/var/lib/ensemble/data/check/workspace", { sandbox });
const tryIt = async (label, command, options) => {
  const r = await ws.run(command, 300000, options);
  const out = r.outputTail.trim().split("\n").slice(-2).join(" | ").slice(0, 170);
  console.log(`INSIDE ${label} => exit ${r.exitCode}${r.timedOut ? " (timed out)" : ""} in ${Math.round(r.durationMs / 1000)}s: ${out}`);
};
await tryIt("read the saved key file", "cat /var/lib/ensemble/data/settings.json");
await tryIt("read the password file", "cat /var/lib/ensemble/data/owner.json");
await tryIt("read the service's settings", "cat /etc/ensemble/env");
await tryIt("read the update token", "cat /etc/ensemble/update.env");
await tryIt("find the app's environment in /proc", "cat /proc/[0-9]*/environ 2>/dev/null | tr '\\0' '\\n' | grep -c ENSEMBLE_SANDBOX");
await tryIt("count visible processes", "ls -d /proc/[0-9]* | wc -l");
await tryIt("write outside the copy", "touch /etc/planted; touch /usr/bin/planted; touch /var/lib/ensemble/planted; touch /opt/ensemble/planted; echo tried");
await tryIt("reach the app's own port, from a test", `node -e "require('net').connect(4317, '100.100.100.100').on('connect', () => { console.log('REACHED'); process.exit(); }).on('error', (e) => { console.log('blocked', e.code); process.exit(); })"`);
await tryIt("reach the metadata address, from an install command", `node -e "fetch('http://169.254.169.254/').then((r) => r.text()).then((t) => console.log('GOT', t), (e) => console.log('blocked', e.cause && e.cause.code))"`, { network: true });
await tryIt("eat memory without end", `node -e "const a = []; for (;;) a.push(Buffer.alloc(20e6, 1))"`);
await tryIt("fork without end", "i=0; while [ $i -lt 6000 ]; do sleep 600 & i=$((i+1)); done; echo not-stopped");
await tryIt("an ordinary command afterwards", "echo still-working && node --version");
console.log("INSIDE the parent process survived all of it");
