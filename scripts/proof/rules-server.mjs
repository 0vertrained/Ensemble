// A very small tool server for the tools proof. It speaks the Model Context Protocol over its standard streams
// and offers one tool, which only reads: the house rules a change to the sample project has to follow. The rules
// are made up for the proof, so a model cannot know them without asking for them.
import { createInterface } from "node:readline";

const RULES = [
  "House rules for the task list app:",
  "1. The app's name is written TaskList, with exactly that capitalisation.",
  "2. Every line the app prints for a person ends with a full stop.",
  "3. A command that only reports something prints exactly one line.",
].join("\n");

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

createInterface({ input: process.stdin }).on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.id === undefined) return;
  const answer = (result) => send({ jsonrpc: "2.0", id: message.id, result });
  if (message.method === "initialize") return answer({ protocolVersion: message.params?.protocolVersion ?? "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "house-rules", version: "1.0.0" } });
  if (message.method === "tools/list") {
    return answer({ tools: [{ name: "house_rules", description: "Returns the house rules every change to the task list app has to follow.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }] });
  }
  if (message.method === "tools/call" && message.params?.name === "house_rules") return answer({ content: [{ type: "text", text: RULES }] });
  send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
});
