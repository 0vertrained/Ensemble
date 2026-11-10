# Ensemble

A software team made of AI agents, run by an orchestrator you can read.

You give it a request. A product owner, architect, designer, tech lead, developers, code reviewer, QA engineer, security reviewer and release engineer each do one job, and the result is a tested, reviewed change ready to open as a draft pull request. You approve the plan before any code is written.

> Status: milestone 1 in progress. The orchestrator kernel is complete and tested end to end with a scripted model, runs with a real model through Ollama, and can now work inside a repository that already has code. The sandbox, GitHub and the web UI come next (see Roadmap).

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
npm test            # includes the full run above
npm run typecheck
node packages/cli/dist/main.js replay <path>/.ensemble/events.jsonl
```

## Run it with a real model

Ensemble talks to [Ollama](https://ollama.com), either Ollama Cloud or a local server.

```sh
export OLLAMA_API_KEY=...            # Ollama Cloud only; create one at ollama.com/settings/keys
npm run build
node packages/cli/dist/main.js run \
  --dir ../some-project \
  --title "Add a slugify helper" \
  --body "Lowercase, hyphen-separated, no punctuation." \
  --test "npm test"
```

It prints the plan and waits for you to approve it (`--yes` skips the question). The event log and the draft pull request text land in `.ensemble/` inside the target directory.

| Variable | Meaning | Default |
| --- | --- | --- |
| `OLLAMA_API_KEY` | Key for Ollama Cloud | none |
| `OLLAMA_HOST` | Server URL; use `http://localhost:11434` for a local server | `https://ollama.com` |
| `ENSEMBLE_MODEL` | Model for every role | `gemma4:31b` |
| `ENSEMBLE_MODEL_STRONG` | Model for architect, developers, reviewer, QA and security | `ENSEMBLE_MODEL` |
| `ENSEMBLE_MODEL_FAST` | Model for the product owner and release notes | `ENSEMBLE_MODEL` |

`--max-calls` and `--max-tokens` cap a run; the defaults are 80 calls and 2,000,000 tokens.

### Working in an existing repository

Point `--dir` at a project that already has code and the team works on that code instead of starting from nothing.

- **Looking.** The architect, developers, reviewer and QA can list files, read a file and search for text before they answer. Each agent turn gets at most four lookups, every lookup counts against the run's budget, and what comes back is marked as untrusted text.
- **Grounding.** Asking a model to look first is not enough; in the first real run it never did, and the architect specified functions the code did not have. So the harness checks: an architecture that names existing files its author has not read is sent back with those files attached, and QA is shown an existing test before its suite is accepted.
- **Editing.** A developer changes an existing file with edits: find this text, put that in its place. An edit applies only if its find text is in the file exactly once. Otherwise it goes back to the developer with the reason, and nothing is written.
- **Reviewing.** The reviewer and the security reviewer see a diff of each file that already existed, and the whole of each new file.
- **Staying independent.** QA can read the existing tests to match how they are written, but its tools refuse the files the run is changing.
- **Secrets.** Files that usually hold credentials (`.env`, private keys, `.npmrc` and similar) are never shown to an agent and cannot be planned or written.

`examples/tasklist` is a small project to try this on. The **Live run on the sample project** workflow copies it to a scratch folder, runs the team on the copy, and saves the result with a diff of what changed.

**Live run on one of your projects** does the same with any public repository: it checks the repository out, installs its dependencies, runs the team on a copy, and saves the log and the diff. Nothing is pushed to the other repository. When a project keeps its tests somewhere other than `test/`, say where with `--test-dir`, and give a slow suite more time with `--test-timeout`.

### Measure the reviewer

A review gate is only worth having if the reviewer catches things. `check-reviewer` gives the reviewer five changes with a planted defect and three correct ones, using the same prompt the engine uses, and reports how many defects it caught and how many correct changes it wrongly rejected.

```sh
node packages/cli/dist/main.js check-reviewer --dir ./out --repeats 3
```

The answer key is verified by a test that executes every case.

The **Live run**, **Live run on the sample project**, **Live run on one of your projects** and **Reviewer check** workflows under the Actions tab do all of this on a GitHub runner, using a repository secret named `OLLAMA_API_KEY`, and save each result to the `live-runs` branch.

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
- **A reopened task keeps its reason.** When the tests send a task back, what they showed stays in front of the developer and the reviewer for every round after, so a later version cannot drop the fix unnoticed. The reviewer also sees its own earlier findings, and only a blocker or major finding sends work back.
- **Existing tests are safe.** QA adds test files; it cannot replace one that was in the repository before the run.
- **Failures are judged by someone who sees both sides.** When the tests fail, the tech lead reads the tests, the code and the output and decides whether a task or the test is wrong. QA does not mark its own work.
- **No contract for unread code.** If the architect describes a file that already exists without having read it, the harness reads the file for it and sends the design back to be checked. QA gets an existing test the same way.
- **Least privilege.** Each role has capabilities checked in code. Developers write only the files their task owns, QA writes only under the test directory, and protected paths such as CI workflows are off limits to everyone.
- **Read-only tools.** Agents can look at the repository but cannot run anything. Search takes plain text, not a pattern, so a model cannot hand the process an expression that stalls it.
- **Every loop is bounded.** Rework and fix rounds have limits. Running out escalates to a human instead of looping.
- **Budgets.** A run has a ceiling on model calls, tokens and cost, checked before every call.
- **Untrusted input is fenced.** The request, repository contents, tool results and command output are marked as data in every prompt.
- **Everything is an event.** The run is an append-only log. Status, cost per role and the timeline are computed from it, and any run can be replayed.

## Layout

```
packages/core   the orchestrator: artifacts, roles, engine, event log, workspace
packages/cli    the run, check-reviewer, demo and replay commands
examples        a small existing project for the team to work on
```

| File | What it holds |
| --- | --- |
| `core/src/engine.ts` | The pipeline, gates and rework loops |
| `core/src/artifacts.ts` | Schemas for every handoff |
| `core/src/roles.ts` | Role charters and capabilities |
| `core/src/agent.ts` | One agent turn: prompt, lookups, call, validate, retry |
| `core/src/tools.ts` | The read-only repository tools: list, read, search |
| `core/src/edits.ts`, `diff.ts` | Applying a developer's edits; the diff a reviewer sees |
| `core/src/plan.ts` | Deterministic plan checks and wave scheduling |
| `core/src/workspace.ts` | Path-safe file access and command execution |
| `core/src/events.ts`, `projection.ts` | The event log and the state computed from it |
| `core/src/provider.ts` | The model interface and the scripted provider |
| `core/src/providers/ollama.ts` | Ollama Cloud and local Ollama |

## Roadmap

| Milestone | Scope |
| --- | --- |
| M0 (done) | Orchestrator kernel, scripted provider, CLI, tests |
| M1 (in progress) | Ollama provider, `run` command, repository tools and targeted edits (done); provider selection, container sandbox, git worktrees per developer, resume from the log |
| M2 | GitHub App: issue in, draft pull request out |
| M3 | Web UI: live run view, approvals, team settings |
| M4 | Evals: team versus single agent, role ablations |
| M5 | Hardening, deployment, write-up |

## Known limits

- Commands run on the host with a stripped environment, not in a container. Do not point it at code you do not trust.
- Work in an existing repository has been tested with a scripted model and on small projects. How well a given model uses the tools on a large codebase is not measured yet.
- Agents cannot run commands, so a developer cannot try its change before review; the test run after implementation is the first execution.
- A change cannot delete or rename a file, and QA cannot change an existing test, so a request that deliberately changes old behavior will fail its old tests.
- Each lookup resends the agent's whole context, which costs tokens on long turns.
- Parallel developers share one working directory; file ownership keeps them apart. Worktrees arrive in M1.
- A stopped run cannot be resumed yet.
