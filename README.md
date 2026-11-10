# Ensemble

A software team made of AI agents, run by an orchestrator you can read.

You give it a request. A product owner, architect, designer, tech lead, developers, code reviewer, QA engineer, security reviewer and release engineer each do one job, and the result is a tested, reviewed change ready to open as a draft pull request. You approve the plan before any code is written.

> Status: milestone 0. The orchestrator kernel is complete and tested end to end with a scripted model. Real model providers, the sandbox, GitHub and the web UI are the next milestones (see Roadmap).

## Try it

Requires Node 22 or newer. No API key needed.

```sh
npm install
npm run demo
```

The demo replaces the model with canned replies. Everything else is real: artifacts are validated, files are written, and the test suite is executed. The script deliberately walks through the failure paths:

1. The product owner's first PRD has no acceptance criteria. The schema rejects it and the agent retries.
2. The reviewer sends one task back. The developer reworks it.
3. The reviewer misses an off-by-one. The real test run fails, QA routes the defect to the task that owns it, the fix is reviewed, and the tests pass.

```sh
npm test            # 33 tests, including the full run above
npm run typecheck
node packages/cli/dist/main.js replay <path>/.ensemble/events.jsonl
```

## How it works

The process is a fixed pipeline in code. Agents fill in the stages; they never decide what happens next.

```
requirements -> architecture -> design (UI work only) -> planning -> you approve
  -> implementation (parallel developers, every change reviewed)
  -> verification (real tests; defects go back to their owners)
  -> security -> release
```

The rules the engine enforces:

- **Typed handoffs.** Agents exchange artifacts, not chat. Each artifact is checked against a schema and stage-specific rules before anything builds on it. A rejected artifact goes back to its author with the exact errors, a bounded number of times.
- **Plans are checked in code.** Dependency cycles, an acceptance criterion no task covers, or two parallel tasks owning the same file all reject the plan.
- **Nothing lands unreviewed.** A developer's change reaches the workspace only after the review gate passes.
- **Tests are run, not reported.** The harness executes the test command and reads the exit code. The command comes from configuration; a model never chooses what gets executed.
- **QA is independent.** QA writes tests from the acceptance criteria and the architecture's contracts. The implementation is kept out of its context.
- **Least privilege.** Each role has capabilities checked in code. Developers write only the files their task owns, QA writes only under the test directory, and protected paths such as CI workflows are off limits to everyone.
- **Every loop is bounded.** Rework and fix rounds have limits. Running out escalates to a human instead of looping.
- **Budgets.** A run has a ceiling on model calls and cost, checked before every call.
- **Untrusted input is fenced.** The request, repository contents and command output are marked as data in every prompt.
- **Everything is an event.** The run is an append-only log. Status, cost per role and the timeline are computed from it, and any run can be replayed.

## Layout

```
packages/core   the orchestrator: artifacts, roles, engine, event log, workspace
packages/cli    demo and replay commands
```

| File | What it holds |
| --- | --- |
| `core/src/engine.ts` | The pipeline, gates and rework loops |
| `core/src/artifacts.ts` | Schemas for every handoff |
| `core/src/roles.ts` | Role charters and capabilities |
| `core/src/agent.ts` | One agent turn: prompt, call, validate, retry |
| `core/src/plan.ts` | Deterministic plan checks and wave scheduling |
| `core/src/workspace.ts` | Path-safe file writes and command execution |
| `core/src/events.ts`, `projection.ts` | The event log and the state computed from it |
| `core/src/provider.ts` | The model interface and the scripted provider |

## Roadmap

| Milestone | Scope |
| --- | --- |
| M0 (done) | Orchestrator kernel, scripted provider, CLI, tests |
| M1 | Real model providers, agent tool use, container sandbox, git worktrees per developer, resume from the log |
| M2 | GitHub App: issue in, draft pull request out |
| M3 | Web UI: live run view, approvals, team settings |
| M4 | Evals: team versus single agent, role ablations |
| M5 | Hardening, deployment, write-up |

## Known limits in M0

- Commands run on the host with a stripped environment, not in a container. Do not point M0 at code you do not trust.
- Developers return whole files in one reply. They cannot yet read the repository or run commands themselves.
- Parallel developers share one working directory; file ownership keeps them apart. Worktrees arrive in M1.
- A stopped run cannot be resumed yet.
