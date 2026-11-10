#!/usr/bin/env node
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  JsonlEventStore,
  ScriptedProvider,
  Workspace,
  demoConfig,
  demoRequest,
  demoScript,
  projectRun,
  readJsonl,
  runTeam,
} from "@ensemble/core";
import { describe, summarize } from "./format.js";

const USAGE = `ensemble <command>

  demo [dir]            Run the scripted team end to end. No model key needed:
                        replies are canned, but validation, file writes and the
                        test run are real. Uses a temp directory unless dir is given.
  replay <events.jsonl> Print the timeline and summary of a recorded run.
`;

async function demo(dirArg: string | undefined): Promise<number> {
  const dir = dirArg ? path.resolve(dirArg) : await mkdtemp(path.join(tmpdir(), "ensemble-demo-"));
  const workspace = await Workspace.open(dir);
  const log = path.join(workspace.root, ".ensemble", "events.jsonl");

  const result = await runTeam({
    request: demoRequest,
    workspace,
    provider: new ScriptedProvider(demoScript()),
    config: demoConfig,
    store: new JsonlEventStore(log),
    approve: async () => ({ approved: true, by: "demo (auto-approve)" }),
    onEvent: (event) => {
      const line = describe(event);
      if (line !== null) console.log(line);
    },
  });

  console.log(`\n${summarize(projectRun(result.events))}`);
  if (result.pullRequest) {
    console.log(`\n--- Draft pull request ---\n# ${result.pullRequest.title}\n\n${result.pullRequest.body}`);
  }
  console.log(`\nWorkspace  ${workspace.root}\nEvent log  ${log}`);
  return result.status === "succeeded" ? 0 : 1;
}

function replay(file: string | undefined): number {
  if (!file) {
    console.error("replay needs the path to an events.jsonl file");
    return 2;
  }
  const events = readJsonl(path.resolve(file));
  for (const event of events) {
    const line = describe(event);
    if (line !== null) console.log(line);
  }
  console.log(`\n${summarize(projectRun(events))}`);
  return 0;
}

const [command, arg] = process.argv.slice(2);
switch (command) {
  case "demo":
    process.exitCode = await demo(arg);
    break;
  case "replay":
    process.exitCode = replay(arg);
    break;
  default:
    console.log(USAGE);
    process.exitCode = command === undefined || command === "help" ? 0 : 2;
}
