// Use the app the way a browser would: choose the password, then watch a demo run to its end.
const base = "http://100.100.100.100:4317";
const page = await (await fetch(base + "/")).text();
const token = /name="ensemble-token" content="([^"]+)"/.exec(page)?.[1] ?? "";
let cookie = "";
const call = async (route, body) => {
  const res = await fetch(base + route, {
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    headers: { "content-type": "application/json", "x-ensemble-token": token, ...(cookie ? { cookie } : {}) },
  });
  const set = res.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0];
  return { status: res.status, body: await res.json().catch(() => ({})) };
};
console.log("DRIVE session before:", JSON.stringify((await call("/api/session")).body));
console.log("DRIVE state without signing in:", (await call("/api/state")).status);
console.log("DRIVE choose password:", (await call("/api/session/setup", { password: "correct horse battery" })).status);
const state = (await call("/api/state")).body;
console.log("DRIVE state:", JSON.stringify({ sandbox: state.sandbox, key: state.key, usage: state.usage }));
const started = await call("/api/runs", { source: "demo" });
console.log("DRIVE demo started:", started.status, started.body.id ?? started.body.error);
if (started.status !== 201) process.exit(0);
const res = await fetch(`${base}/api/runs/${started.body.id}/stream`, { headers: { cookie } });
const reader = res.body.getReader();
const decoder = new TextDecoder();
let buffer = "";
const events = [];
outer: for (;;) {
  const { value, done } = await reader.read();
  if (done) break;
  buffer += decoder.decode(value, { stream: true });
  let at;
  while ((at = buffer.indexOf("\n\n")) >= 0) {
    const chunk = buffer.slice(0, at);
    buffer = buffer.slice(at + 2);
    const name = /^event: (.*)$/m.exec(chunk)?.[1];
    const data = /^data: (.*)$/m.exec(chunk)?.[1];
    if (name === "end") break outer;
    if (name !== "run-event" || !data) continue;
    const event = JSON.parse(data);
    events.push(event);
    if (event.type === "approval.requested") await call(`/api/runs/${started.body.id}/approval`, { approved: true });
    if (event.type === "run.finished") break outer;
  }
}
console.log("DRIVE commands:", JSON.stringify(events.filter((e) => e.type === "command.ran").map((e) => ({ exit: e.exitCode, sandbox: e.sandbox }))));
const last = events.at(-1);
console.log("DRIVE run finished:", last?.type, last?.status, last?.reason ?? "");
process.exit(0);
