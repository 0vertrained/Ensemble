# The code

Where things are. The pipeline itself is in [`engine.ts`](../packages/core/src/engine.ts), and the rules it holds the team to are on [How it works](how-it-works.md).

```
packages/core   the orchestrator: artifacts, roles, engine, event log, workspace
packages/server the local server behind the app: runs, live stream, approvals
packages/web    the app: the team's room and everything a run wrote, live or replayed
packages/cli    the ui, setup, doctor, term, run, bench, fetch-tasks, check-tasks, check-reviewer, results, models, sandbox, demo, replay and reset-password commands
install.sh      builds the app on a computer, adds the ensemble command, and runs the setup
examples        a small existing project for the team to work on
benchmarks      tasks with hidden checks and reference solutions
```

## The orchestrator

| File | What it holds |
| --- | --- |
| [`core/src/engine.ts`](../packages/core/src/engine.ts) | The pipeline, gates and rework loops |
| [`core/src/review-rule.ts`](../packages/core/src/review-rule.ts) | What a review holds a change up for, what is enough to give work up for, and what its reviewer is asked before it is taken |
| [`core/src/test-start.ts`](../packages/core/src/test-start.ts) | What decides which of a project's tests run, for each kind of project, and what a change alters of it |
| [`core/src/still-run.ts`](../packages/core/src/still-run.ts) | Whether the tests a project had are all still run with the work, and those that came with it, by counting them on copies of it |
| [`core/src/test-count.ts`](../packages/core/src/test-count.ts) | How many tests a run ran, read off what test runners print |
| [`core/src/old-code.ts`](../packages/core/src/old-code.ts) | Whether the tests that come with a change pass without it, by running them on the code as it was |
| [`core/src/test-break.ts`](../packages/core/src/test-break.ts) | A file of tests with one of them made to fail, to see that a failure still counts |
| [`core/src/one-agent.ts`](../packages/core/src/one-agent.ts) | One agent with a job to itself: what it is told, when it gives the job away, what it is asked before that, and how much a job for one may come to |
| [`core/src/artifacts.ts`](../packages/core/src/artifacts.ts) | Schemas for every handoff |
| [`core/src/roles.ts`](../packages/core/src/roles.ts) | Role charters and capabilities |
| [`core/src/agent.ts`](../packages/core/src/agent.ts) | One agent turn: prompt, lookups, call, validate, retry; pausing, boosting and notes |
| [`core/src/replies.ts`](../packages/core/src/replies.ts) | What is in a model's reply: the JSON object it is meant to be, and the tools it asks for, however it wrote that |
| [`core/src/tools.ts`](../packages/core/src/tools.ts) | The tools that only read: the repository, the wiki and the web; which addresses a page may be read from; several sets of tools handed over as one |
| [`core/src/web.ts`](../packages/core/src/web.ts) | Searching the web and reading a page, through Ollama's web search |
| [`core/src/mcp.ts`](../packages/core/src/mcp.ts) | A client for the Model Context Protocol: connect to a tool server, list its tools, call one, over a program's streams or HTTP |
| [`core/src/connected.ts`](../packages/core/src/connected.ts) | A connected server's tools as an agent is handed them, and the question a tool puts to the owner |
| [`core/src/schedule.ts`](../packages/core/src/schedule.ts) | When a set of times next comes round, in a time zone and across its clock changes; which of a repository's issues an order takes |
| [`core/src/edits.ts`](../packages/core/src/edits.ts), [`diff.ts`](../packages/core/src/diff.ts) | Applying a developer's edits; the diff a reviewer sees |
| [`core/src/plan.ts`](../packages/core/src/plan.ts) | Deterministic plan checks and wave scheduling |
| [`core/src/project.ts`](../packages/core/src/project.ts) | Reading a project: what it is built with, the commands for it, where its tests live, its own instructions for agents, and the one environment every command is given |
| [`core/src/reading.ts`](../packages/core/src/reading.ts) | A reading put to use: what a person typed laid over what was found, asking the machine whether it can build the project, and the same reading for a run that is picked up again |
| [`core/src/codemap.ts`](../packages/core/src/codemap.ts) | The map of the code: what each file defines, by the shape of its lines; the counted words of every passage; where a name is defined and used; the passages that answer a question |
| [`core/src/workspace.ts`](../packages/core/src/workspace.ts) | Path-safe file access and command execution |
| [`core/src/sandbox.ts`](../packages/core/src/sandbox.ts) | The sandbox every command of a run executes in |
| [`core/src/desk.ts`](../packages/core/src/desk.ts) | A desk: the copy of the project a change is tried at, and where a developer's commands and its reviewer's run |
| [`core/src/as-it-was.ts`](../packages/core/src/as-it-was.ts) | The project as it was when a desk was copied from it, in git, for whoever runs commands there to compare with |
| [`core/src/ledger.ts`](../packages/core/src/ledger.ts) | Landed work as commits on the run's own branch, in a repository kept beside the workspace, and that one branch pushed somewhere else |
| [`core/src/home.ts`](../packages/core/src/home.ts) | A finished run's work put on a new branch in the folder its project was copied from: where the branch starts, what is not on it, and every reason it cannot be added |
| [`core/src/git.ts`](../packages/core/src/git.ts) | How git is called, every time: with fixed arguments, an environment of its own, no hooks, and nobody's settings |
| [`core/src/inert.ts`](../packages/core/src/inert.ts) | The team's words written so that GitHub reads no mention, issue link or co-author in them |
| [`core/src/events.ts`](../packages/core/src/events.ts), [`projection.ts`](../packages/core/src/projection.ts) | The event log and the state computed from it |
| [`core/src/resume.ts`](../packages/core/src/resume.ts) | Continuing a run from its log: what the log holds, what a continued run is given |
| [`core/src/chat.ts`](../packages/core/src/chat.ts) | A turn of a conversation with the aide: the tool loop, its tools, the look back that writes a skill, the summary that stands in for the start of a long conversation, and the look over the shelf |
| [`core/src/wiki.ts`](../packages/core/src/wiki.ts), [`skills.ts`](../packages/core/src/skills.ts) | The wiki's pages, index, log and graph; the shelf of skills |
| [`core/src/retrieval.ts`](../packages/core/src/retrieval.ts) | Finding the passages that answer a question: by words, by meaning, and the two merged |
| [`core/src/coverage.ts`](../packages/core/src/coverage.ts) | What a test suite is held to in code: the values the requirements put in quotes, and which of them no test has written out |
| [`core/src/outdated.ts`](../packages/core/src/outdated.ts) | What is looked up in code when a project's own tests are brought up to date: which tests a file has, which of them a change touches, takes away or switches off, and which files a failing run names |
| [`core/src/nearest.ts`](../packages/core/src/nearest.ts) | Which of a project's tests are nearest to a change, by their words and by the files they use, as the architect is shown them |

## Models

| File | What it holds |
| --- | --- |
| [`core/src/providers/ollama-embed.ts`](../packages/core/src/providers/ollama-embed.ts) | Embeddings from Ollama, for search by meaning |
| [`core/src/provider.ts`](../packages/core/src/provider.ts) | The model interface and the scripted provider |
| [`core/src/providers/wire.ts`](../packages/core/src/providers/wire.ts) | What every model service adapter shares: one attempt watched, asking again, reading a stream |
| [`core/src/providers/ollama.ts`](../packages/core/src/providers/ollama.ts), [`openai.ts`](../packages/core/src/providers/openai.ts), [`anthropic.ts`](../packages/core/src/providers/anthropic.ts) | Ollama Cloud and local Ollama; any service that speaks the OpenAI chat API; Anthropic's Messages API |
| [`core/src/providers/services.ts`](../packages/core/src/providers/services.ts), [`backup.ts`](../packages/core/src/providers/backup.ts) | Sending a call to the service its model names; turning to a backup when a model does not answer |
| [`core/src/providers/switchyard.ts`](../packages/core/src/providers/switchyard.ts) | Switchyard, an LLM gateway: the OpenAI adapter, with each call's role, artifact and run told to it, and the model that answered read from its reply |

## The server

| File | What it holds |
| --- | --- |
| [`server/src/chats.ts`](../packages/server/src/chats.ts) | Conversations with the aide, kept as logs; the tools that read the runs and put one up; starting a run that was put up; the tools that look into earlier conversations, and skills put up for the person to take away |
| [`server/src/settings.ts`](../packages/server/src/settings.ts) | The model services and their keys, which model does what, the daily limits and the embedding model |
| [`server/src/outside.ts`](../packages/server/src/outside.ts) | What the owner lets in from outside: the web and the tool servers, who may use each, what each tool may do, the connections, and the program of a server started in the sandbox |
| [`server/src/orders.ts`](../packages/server/src/orders.ts) | Standing orders: the requests that start by themselves, the clock they go by, the look at a repository's issues, and what each did lately |
| [`server/src/instructions.ts`](../packages/server/src/instructions.ts) | What the owner tells each role on every run: one file a role, read again as each run starts, and changed from Settings or by hand |
| [`server/src/discord.ts`](../packages/server/src/discord.ts) | The bot on Discord: the line it holds open, the one account it answers, what it brings the owner and what a press there does |
| [`server/src/github.ts`](../packages/server/src/github.ts) | A finished run offered back as a draft pull request: the switch, the token, the list, and every refusal that comes before anything is sent; reading what came back on the draft, and pushing the work of a run that answered it |
| [`server/src/draft.ts`](../packages/server/src/draft.ts) | What came back on a draft, as GitHub gives it: what was said and by whom, the checks that did not pass, and the request of a run that answers it |
| [`server/src/notify.ts`](../packages/server/src/notify.ts) | The messages that tell the owner a run needs them: what an event is worth saying, where it is sent, and how the last one fared |
| [`server/src/embedding.ts`](../packages/server/src/embedding.ts) | The wiki's embeddings as the server gives them: the key as it stands, counted toward the day |
| [`server/src/account.ts`](../packages/server/src/account.ts) | What the Ollama account reports: dollars used today and what is left |
| [`server/src/owner.ts`](../packages/server/src/owner.ts) | The owner's password, sessions and lockout |
| [`server/src/version.ts`](../packages/server/src/version.ts) | Which commit the app is running, for the Settings page |

## The app

| File | What it holds |
| --- | --- |
| [`web/src/lcd/lcd.css`](../packages/web/src/lcd/lcd.css) | The display every screen is drawn on: its colourings, its robots and its motion, then the screens |
| [`web/src/Shell.tsx`](../packages/web/src/Shell.tsx) | The frame of every screen: the status row, the team's room, and the screen beside it |
| [`web/src/RunView.tsx`](../packages/web/src/RunView.tsx) | One run: everything the team wrote, and the deck that plays it back |
| [`web/src/TakeHome.tsx`](../packages/web/src/TakeHome.tsx) | Taking a finished run's work out of the app: onto a branch in your folder, or as a patch |
| [`web/src/Knowledge.tsx`](../packages/web/src/Knowledge.tsx) | The conversation, the wiki and its graph, and the skills |
| [`web/src/OutsideSettings.tsx`](../packages/web/src/OutsideSettings.tsx) | The Settings panels for the web and for tool servers |
| [`web/src/Orders.tsx`](../packages/web/src/Orders.tsx) | The standing orders: the list with what each did lately, and the form that adds or changes one |
| [`web/src/NotifySettings.tsx`](../packages/web/src/NotifySettings.tsx) | The Settings panel for messages to the owner's phone |
| [`web/src/TerminalSettings.tsx`](../packages/web/src/TerminalSettings.tsx) | The Settings panel with the two lines that fetch the terminal app and run it |
| [`web/src/know/graph.ts`](../packages/web/src/know/graph.ts) | Where each page sits when the wiki is drawn: the same picture for the same wiki |
| [`web/src/know/talk.ts`](../packages/web/src/know/talk.ts) | The runs put up in a conversation, as each stands, and where a link in an answer may lead |
| [`web/src/model/document.ts`](../packages/web/src/model/document.ts) | What a run's screen says, worked out from its log |
| [`web/src/model/stopped.ts`](../packages/web/src/model/stopped.ts) | What can be done about a run that stopped short, and what to say about what cannot, for the run's page, the list and the monitor |
| [`web/src/monitor/model.ts`](../packages/web/src/monitor/model.ts) | What the room shows, worked out from the same log |
| [`web/src/monitor/parts.tsx`](../packages/web/src/monitor/parts.tsx), [`useConsole.ts`](../packages/web/src/monitor/useConsole.ts) | The room's pieces, and what can be done at them, shared by the app and the phone monitor |
| [`web/src/monitor/Monitor.tsx`](../packages/web/src/monitor/Monitor.tsx) | The phone monitor: the same pieces on a fixed canvas |
| [`web/art/`](../packages/web/art/) | The scripts that draw the robots, digits and icons |

## The command line

| File | What it holds |
| --- | --- |
| [`cli/src/term.ts`](../packages/cli/src/term.ts) | The terminal app: one file that stands alone, a client of the running app |
| [`cli/src/setup.ts`](../packages/cli/src/setup.ts) | The check-up, which looks at a machine and changes nothing, and the setup, which asks for a model service, a model and a day's limit |
| [`cli/src/services.ts`](../packages/cli/src/services.ts) | The model services a command asks: the ones the environment sets up, each model at the one its name says |

## The benchmark and the proofs

| File | What it holds |
| --- | --- |
| [`scripts/switchyard.mjs`](../scripts/switchyard.mjs), [`.github/actions/switchyard/`](../.github/actions/switchyard/) | A Switchyard of a job's own, for the workflows that ask real models: started and tried before a run, its account read and written down after it |
| [`scripts/prove-tools.mjs`](../scripts/prove-tools.mjs) | The two proofs with a real model: that the team searches the web and uses a connected tool and builds to what it finds, and that it says what it cannot do and leaves it out of what it builds. Either can be made several times, for a count |
| [`core/src/evals/tools-proof.ts`](../packages/core/src/evals/tools-proof.ts) | What the proofs hold a run against: the house rules, the newest long-term-support line of Node.js, the page a release note names, and whether the team said it has no web |
| [`scripts/proof/`](../scripts/proof/) | The proofs' small tool server, the judging, a stand-in that plays the model from a script, and the rehearsal the check runs with it, a request that two of the sample project's own tests contradict, a job that one agent does, one that it gives to the team, and the benchmark's comparison with one agent included |
| [`core/src/evals/solo.ts`](../packages/core/src/evals/solo.ts) | One agent alone, with the team's model, tools and budget: what the team is measured against |
| [`core/src/evals/sources.ts`](../packages/core/src/evals/sources.ts) | Fetching a benchmark task's project from a public repository: the commit it starts from, and the tests and code of the real change |
| [`core/src/evals/keys.ts`](../packages/core/src/evals/keys.ts) | Whether a benchmark task is a fair measure: its checks run before and after its known answer, with no model |
| [`examples/expenses`](../examples/expenses), [`examples/shortlinks`](../examples/shortlinks), [`examples/wordfreq`](../examples/wordfreq) | The projects the benchmark's tasks beyond Node start from: Python, Go and Rust, each with tests of its own |
