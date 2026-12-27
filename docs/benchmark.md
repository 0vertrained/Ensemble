# The benchmark

How the reviewer and the team are measured, and how to run it yourself. What it has shown so far is on [Results](results.md).

## Measure the reviewer

A review gate is only worth having if the reviewer catches things. `check-reviewer` gives the reviewer five changes with a planted defect and three correct ones, using the same prompt the engine uses, and reports how many defects it caught and how many correct changes it wrongly rejected. A review is counted as a run takes it, so one that shows nothing of what it finds lets the change through.

```sh
node packages/cli/dist/main.js check-reviewer --dir ./out --repeats 3
```

The answer key is verified by a test that executes every case.

## Measure the whole team

A run that passes its own tests has shown that the team agrees with itself. `bench` measures something harder: it runs the team on each task under `benchmarks/` and scores the result with checks the team never sees.

```sh
node packages/cli/dist/main.js bench --out ./bench-out --strong-model <name>
```

- **Tasks.** 37 in all. 27 are real changes to ten public projects, taken from just before each change was made: click, sqlparse and Python-Markdown in Python, commander, yaml and ufo in JavaScript and TypeScript, cobra, expr and go-yaml in Go, and ron in Rust. 23 are bug fixes and four are features, three of them across several files; most were made in 2026. The other ten are written here: six on the sample project (five features and a bug fix with a planted bug), one on a copy of a real application at a fixed commit, and a Python ledger, a Go store of short links and a Rust word counter. Each request pins down the behavior a user would see, so a check can test it without knowing how the team built it. The project is read before each task as the app reads one, so the team is told what it is built with and its tools get what they need.
- **Scoring.** After the run, tests the team added are removed, the project's original tests are put back exactly as they were, the hidden checks are copied in, and each check passes or fails on its exit code. A task is solved when every check passes.
- **When the model service stops answering.** A run it cuts off part-way, as at the end of a usage limit, is not scored: nobody can say how the work would have come out. The benchmark waits a minute before it starts another, and stops after three such runs in a row, or one more than `--parallel` does at once where that is more, instead of failing every task that is left. The report names the tasks still to do, for `--only`, and the command leaves with 1. A run whose code was final by then is scored, and so is one whose own request the service would not take, such as a prompt too long for the model.
- **Who does it.** Each task is given as the app gives a run, so one agent has it first and the team what is too much for one. `--team planned` has the team plan each of them, and `--team whole` puts all of the team on each.
- **What the report shows.** Tasks solved, checks passed, cost, how many of the jobs one agent did and how many went to the team, and how often a run was called a success when a hidden check said otherwise.
- **Answer key.** A test runs every task's checks against the starting project, where they must fail, and against a reference solution, where they must pass.
- **Tasks from public repositories.** A task can start from a real project just before a real change, and be scored by the tests that came with that change (see [`benchmarks/README.md`](../benchmarks/README.md)). Nothing of the project is kept here: `fetch-tasks` fetches it at its two commits with git and nothing else, and the benchmark runs its commands only inside the sandbox. Its answer key is the real change, and it is checked by `check-tasks`, which the **Check the benchmark's tasks** workflow runs on GitHub's machines, never on the machine that builds the app. That workflow needs no model and no key.

```sh
node packages/cli/dist/main.js fetch-tasks
node packages/cli/dist/main.js check-tasks --out ./keys
```

## Measure the team against one agent

The team is worth its cost only if its roles make the work come out right more often than one agent would on its own. On the 11 tasks both have been given so far they did not (see [Results](results.md)), and so one agent, with a reviewer, now has every job first. `bench --who both` gives each task to the team and then to one agent working alone, each on a fresh copy, and scores both with the same hidden checks.

```sh
node packages/cli/dist/main.js bench --out ./bench-out --strong-model <name> --who both --team planned
```

- **The team** has each task from the start with `--team planned`. Left out, one agent has it first there too, and the comparison is of one agent with a reviewer and one without.
- **The one agent** is built from the team's parts and given what the team is given: the same model and budget, the request, the project's own instructions for agents, its files, and the part of the map of the code nearest to the request. It has the developer's tools: it reads and searches the code, asks the map, and runs commands at a desk in the sandbox. A turn may look as many times as the turns of the four roles whose work it does. It sends one change set with its tests, which lands with nobody to review it, and the harness runs the project's tests. When they fail it is shown what they printed and goes round again, for as many rounds as the team may send work back.
- **The report** puts the two side by side: tasks solved, checks passed, how often each called a run a success that a hidden check said was wrong, model calls, tokens and time, overall and task by task. `summary.txt` beside the report says the same in words. The team's work on a task is kept in a folder named after it, and the one agent's in one with `-alone` after the name.
- **In the Actions tab**, the **Benchmark** workflow's **Who does the work** box has **Both, to compare**. The one agent added about a quarter to what the team cost the last time. `--who alone` gives the tasks to the one agent and nobody else.

The comparison is rehearsed in the check on every push, against a stand-in for the model, so a mistake in it shows before a real run is spent on it.

## Measure the team against another harness

One agent built from the team's own parts says what the roles add, not how the team does against something people already use. `bench --who team,aider` gives each task to the team and then to [Aider](https://aider.chat), the open-source pair programmer that works in a terminal, each on a fresh copy, and scores both with the same hidden checks.

```sh
node packages/cli/dist/main.js bench --out ./bench-out --strong-model <name> --who team,aider
```

- **Aider is given the request**, as one message, and the project, in a scratch git repository of its own: that is how it finds its way round, by its own map of the repository. The project's own instructions for agents, which the team is shown, are given to it to read, which is how Aider is told a project's conventions. It works with the model that writes the team's code, held to the same budget. It answers every question yes, commits nothing, suggests no shell commands and runs no linter. After each change it runs the project's tests through a command that runs them in the sandbox, as every command here is run. When they fail it is shown what they printed and tries again, as many times as Aider itself allows.
- **It reaches the model through the benchmark.** A small service on this machine holds the key, passes Aider's calls on, counts each one and its tokens into the run's log, and refuses a call once the budget is spent. Aider is given a key that only that service takes, and none of this machine's environment but where its programs are. So its calls and tokens are counted the way the team's are.
- **The report** puts the two side by side, as it does the team and one agent, with one difference: Aider says nothing of whether its work is right. It answers the request and stops, so none of its runs is counted as a success that was wrong. What it changed, its log and its chat with the model are kept in a folder with `-aider` after the task's name. It is stopped after 30 minutes on a task.
- **Aider is not part of this project.** Install it first, on Python 3.10, 3.11 or 3.12 (`python -m pip install aider-chat`), and name it with `ENSEMBLE_AIDER` where it is not on your `PATH`. Where it is missing, its tasks are left out and the report says why. `ENSEMBLE_AIDER_EDIT_FORMAT` sets how the model is asked to write its edits (`whole`, `diff`) where Aider's own choice for a model it does not know does not suit it.
- **In the Actions tab**, the **Benchmark** workflow's **Who does the work** box has **The team, then Aider**, which installs Aider 0.86.2 for the run. It takes about twice as long and spends about twice as much as the team alone. The **Rehearse Aider on the benchmark** workflow runs the same comparison with real Aider and a stand-in for the model, with no key, so a mistake in it shows before a real run is spent on it. It installs Aider, so it is not part of the check on every push.

## Measure what each role is worth, and how steady a result is

A model does not do the same work the same way twice, and a team of nine roles costs more than one of four. Two more ways of running the same tasks say how far a result can be trusted and which roles pay for themselves.

```sh
node packages/cli/dist/main.js bench --out ./bench-out --strong-model <name> --who roles --team whole --repeats 3
```

- **`--repeats 3`** has every crew do every task three times, each time on a fresh copy. The report says how many runs solved their task, task by task (`2/3`), what share of its runs a task was solved in on average, and how far either side of that share the true one may lie for tasks like these, at 95%: that comes from how much the tasks differ, so a task done three times counts once. It says which tasks were solved every time, which never, and which some of the times. Each run is kept in a folder of its own: `cents`, then `cents-2`, `cents-3`.
- **`--who roles`** gives each task to the whole team and then to the team without each of five roles in turn. Without the tech lead, the design is one task, and a failing test goes back to its developer with nobody to judge whether the code or the test is wrong. Without the reviewer, a change lands once its trial is over. Without QA, nobody writes new tests, and the project's own are what is run. Without the security reviewer or the release engineer, that stage is skipped. Beside the team, each says how many points of runs solved and what share of tokens leaving the role off made, against the team. The crews can also be named one by one: `--who team,without-reviewer`. No task goes to one agent first then. It is clearest with `--team whole`, so that every job goes through every role.
- **In the Actions tab**, the **Benchmark** workflow's **Who does the work** box has **The team, and without each role in turn**, which also sends every job to the whole team, and **Times each task** sets the repeats. Both multiply what a benchmark costs: the roles by six, the repeats by their number.

Which roles a small job of the team's gets, one developer and a reviewer, is a guess. This is how to replace it with a measure: a role that does not change how often small jobs are solved need not be on them.

Run the same benchmark with different models to compare them on identical work. Run it with `--no-desks` to compare the same model with and without trials and commands: the report says how many changes were tried before review and how many of those failed the project's tests. The **Benchmark** workflow has a box for it. Run it with `--roles <folder>`, a folder of standing instructions as the app keeps them, to see what yours are worth on the same tasks. Without it the roles are told only what the harness tells them, so one benchmark can be compared with the next.

The **Live run**, **Live run on the sample project**, **Live run on one of your projects**, **Reviewer check** and **Benchmark** workflows under the Actions tab do all of this on a GitHub runner, and save each result to the `live-runs` branch.

## Runs on GitHub

Every workflow that asks a real model, the five above and **Proof: tools from outside**, asks it through [Switchyard](https://github.com/0vertrained/Switchyard). So a run there works with the models the app's own runs work with, and says what they cost.

- **A gateway for each job.** The job starts a Switchyard of its own from the code and the routes on Switchyard's `main`, and throws it away at the end. The **Model** box starts out as `switchyard/ensemble`, the route the app uses. One model alone is asked for by its name there, such as `switchyard/ollama-cloud/gemma4:31b`. A name without `switchyard/` in front is turned down, so nothing goes past the gateway.
- **Two secrets.** Add `ANTHROPIC_API_KEY` and `OLLAMA_API_KEY` under the repository's **Settings** → **Secrets and variables** → **Actions**. They go to the gateway, and the run is given a key that is good for that gateway alone. (The tools proof is given the Ollama key as well, which the web search takes.) Without one of the two, the models of the other service answer.
- **One question first.** Before a run starts, its model is asked one short question. The job's log says which model answered, warns when it was not the route's first choice, with the reason, and ends there when none did.
- **A limit in dollars.** The **Most dollars** box is what the job may spend, at the prices in Switchyard's config. A run that reaches it stops as at any other limit. A benchmark keeps what was done by then, and does not score the run it was in the middle of.
- **What it cost.** The job's summary ends with the calls, tokens and dollars of each role, those of each task for a benchmark, and the models that answered. `switchyard.json` beside the result holds the same.
- **Shut in, or not started.** The gateway's keys are in the same job as what a model writes, so a runner that cannot shut a run's commands in the sandbox makes no run.

The **Rehearse a run through Switchyard** workflow does the same with a stand-in for the models and no key. It holds the account up against the runs' own logs, call for call and token for token, and tries a route whose first choice has no key and a run that is given less than it takes. Start it after a change to either side, before a real run is spent on it. On your own machine it is `node scripts/proof/rehearse-runs.mjs --source <a checkout of Switchyard>`.

## Publish the results

The **Publish the benchmark results** workflow puts every run of the benchmark on a public page, [0vertrained.github.io/ensemble/results](https://0vertrained.github.io/ensemble/results/): what each crew solved, the model calls, tokens and time it took, run by run, and each model beside the others that did the same tasks.

```sh
node packages/cli/dist/main.js results --runs <live-runs checkout>/runs --out ./results
```

- **The page** is built from the reports the **Benchmark** workflow keeps on the `live-runs` branch, newest first. A run that stopped before its report is told from the tasks it had finished, and says so. A task the model service cut off or never answered is shown as that and counts for nothing, also in a report that scored it as failed. Models are put side by side only over runs that gave the same tasks, since a share solved means nothing beside a share of other work. A run through a route of Switchyard's is named by the models that answered as well, and stands together only with runs where the same ones did. Each task links to the real change it was taken from, where there is one.
- **It is one static file**, on the app's display, in the night colouring or the daylight one as the reader's system prefers. It runs no scripts, asks no other site for anything and keeps nothing: the typeface is written into it, and its licence sits beside it. Every task title, model name and link from a report is written out as text. `results.json` beside it holds the same numbers.
- **The workflow** builds it whenever a run of the **Benchmark** workflow ends, and can be started by hand. Publishing writes only the `ensemble/results/` folder of the site's repository, through a repository secret named `PORTFOLIO_TOKEN`: a fine-grained token with read and write access to the contents of `0vertrained/0vertrained.github.io` and nothing else. The job that holds it only copies the page the build made. Without the secret the page is built and kept with the workflow's run, and nothing is published. A build that would change nothing but the time it was built is not published.
