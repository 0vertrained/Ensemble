import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ScriptedProvider,
  Workspace,
  demoConfig,
  demoRequest,
  demoScript,
  runTeam,
  type RunOptions,
  type RunResult,
  type ScriptedReply,
} from "../src/index.js";

export async function tempWorkspace(): Promise<Workspace> {
  return Workspace.open(await mkdtemp(path.join(tmpdir(), "ensemble-test-")));
}

export const approveAll = async () => ({ approved: true, by: "test" });

/** Run the demo scenario with parts of the script or options replaced. */
export async function runDemo(
  overrides: {
    script?: Record<string, ScriptedReply[]>;
    options?: Partial<RunOptions>;
  } = {},
): Promise<{ result: RunResult; provider: ScriptedProvider; workspace: Workspace }> {
  const workspace = overrides.options?.workspace ?? (await tempWorkspace());
  const provider = new ScriptedProvider({ ...demoScript(), ...overrides.script });
  const result = await runTeam({
    request: demoRequest,
    workspace,
    provider,
    config: demoConfig,
    approve: approveAll,
    ...overrides.options,
  });
  return { result, provider, workspace };
}
