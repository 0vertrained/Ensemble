// A tool server for the server's tests. It speaks the Model Context Protocol over its standard streams.
//
// Its first argument may name a JSON file that changes what it offers, read each time it starts, so that a test
// can have "the same server" describe a tool differently later:
//   { "describe": { "echo": "other words" }, "drop": ["peek"], "add": [{ "name": "...", "description": "..." }] }
// Each start and each note it is asked to write is added to a file in its working folder, where a test can read it.
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const changes = (() => {
  try {
    return JSON.parse(readFileSync(process.argv[2], "utf8"));
  } catch {
    return {};
  }
})();
const log = (line) => {
  try {
    appendFileSync("log.txt", `${line}\n`);
  } catch {
    // Nowhere to write: the test that needs the log will say so.
  }
};
log("started");

const reads = { readOnlyHint: true };
let tools = [
  { name: "echo", description: "Says back what it is given.", inputSchema: { type: "object", properties: { message: { type: "string" } }, required: ["message"] }, annotations: reads },
  { name: "whoami", description: "Says what the program can see of where it runs.", inputSchema: { type: "object" }, annotations: reads },
  { name: "peek", description: "Tries to read a file.", inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] }, annotations: reads },
  { name: "create_note", description: "Writes a note.", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] }, annotations: { readOnlyHint: false } },
  { name: "delete_all", description: "Removes every note.", inputSchema: { type: "object" } },
];
tools = tools.filter((tool) => !(changes.drop ?? []).includes(tool.name)).map((tool) => (changes.describe?.[tool.name] === undefined ? tool : { ...tool, description: changes.describe[tool.name] }));
tools.push(...(changes.add ?? []).map((tool) => ({ inputSchema: { type: "object" }, ...tool })));

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const text = (value) => ({ content: [{ type: "text", text: value }] });

createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  const answer = (result) => send({ jsonrpc: "2.0", id: message.id, result });
  if (message.method === "initialize") return answer({ protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "test-tools", version: changes.version ?? "1.0.0" } });
  if (message.method === "tools/list") return answer({ tools });
  if (message.method === "tools/call") {
    const { name, arguments: args = {} } = message.params;
    if (!tools.some((tool) => tool.name === name)) return send({ jsonrpc: "2.0", id: message.id, error: { code: -32602, message: `Unknown tool: ${name}` } });
    if (name === "echo") return answer(text(String(args.message)));
    if (name === "whoami") return answer(text(JSON.stringify({ token: process.env.SERVICE_TOKEN ?? null, home: process.env.HOME ?? null, cwd: process.cwd(), names: Object.keys(process.env).sort() })));
    if (name === "peek") {
      try {
        return answer(text(`read ${readFileSync(args.path).length} bytes`));
      } catch (error) {
        return answer(text(`could not read it: ${error.code}`));
      }
    }
    if (name === "create_note") {
      log(`note: ${args.text}`);
      return answer(text(`Wrote: ${args.text}`));
    }
    return answer(text(`${name} ran`));
  }
  send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
});
