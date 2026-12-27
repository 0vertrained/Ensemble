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

/** The same workspace as it would be with a test runner that does not say how many tests it ran. Copies of it are like that as well. */
export function uncounted(workspace: Workspace): Workspace {
  return new Proxy(workspace, {
    get(target, key) {
      if (key === "copyTo") return async (...to: Parameters<Workspace["copyTo"]>) => uncounted(await target.copyTo(...to));
      if (key === "run") {
        return async (...what: Parameters<Workspace["run"]>) => {
          const { tests: _, ...result } = await target.run(...what);
          return result;
        };
      }
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? (value as (...of: unknown[]) => unknown).bind(target) : value;
    },
  });
}

/** The same workspace, with every command that is run on it or on a copy of it written down. */
export function counting(workspace: Workspace, seen: string[]): Workspace {
  return new Proxy(workspace, {
    get(target, key) {
      if (key === "copyTo") return async (...to: Parameters<Workspace["copyTo"]>) => counting(await target.copyTo(...to), seen);
      if (key === "run") return async (...what: Parameters<Workspace["run"]>) => (seen.push(what[0]), target.run(...what));
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? (value as (...of: unknown[]) => unknown).bind(target) : value;
    },
  });
}

/** The same workspace, in which the first command run on a copy that has `file` does not begin before `until` says so, asked again and again. */
export function heldUp(workspace: Workspace, file: string, until: () => Promise<boolean>): Workspace {
  let held = false;
  const hold = (at: Workspace): Workspace =>
    new Proxy(at, {
      get(target, key) {
        if (key === "copyTo") return async (...to: Parameters<Workspace["copyTo"]>) => hold(await target.copyTo(...to));
        if (key === "run") {
          return async (...what: Parameters<Workspace["run"]>) => {
            if (!held && (await target.read(file)) !== null) {
              held = true;
              while (!(await until())) await new Promise((wait) => setTimeout(wait, 20));
            }
            return target.run(...what);
          };
        }
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? (value as (...of: unknown[]) => unknown).bind(target) : value;
      },
    });
  return hold(workspace);
}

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
