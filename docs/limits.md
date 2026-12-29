# Known limits

What has not been tried, what has only met a stand-in, and what it cannot do. What real models have shown is on [Results](results.md).

## Installing it and setting it up

- `install.sh`, the setup and the check-up have been tried on Linux: in a clean copy of the project, through a pseudo-terminal, against stand-ins for the model services. They have not been tried on a Mac, in WSL, or with a real key. The script is plain POSIX shell and was also read by bash in its POSIX mode.
- The setup is for a machine where the app is not running. A running app reads its settings when it starts and writes them all back when one changes, so the setup stops when it finds the app at its usual address and sends you to **Settings**. An app on another port is not found unless `--server` says where it is.
- The command `install.sh` adds starts whatever `node` is first on your `PATH` at the time. Nothing starts the app at login: `ensemble ui` is run by hand, or the server setup is used.
- The check-up counts a model service as answering when it lists its models. A service that works and has no list to show is marked `FIX`.

## The sandbox

- Without a sandbox (Windows outside WSL, Linux without bubblewrap) commands run on the host with a stripped environment: do not point it at code or models you do not trust there. The app says when that is so. Running inside WSL has not been tried.
- The sandbox rests on the system's kernel: it is not a virtual machine.
- A cap on memory comes from the system the app runs under. The server setup sets one for the app and everything it runs. Started by hand on Linux there is only the mark that makes a run's command the first to be ended; on macOS there is nothing.
- On macOS a test that opens a port of its own, or writes straight to `/tmp`, is refused, so a project that passes on Linux can fail there. The macOS sandbox uses `sandbox-exec`, which Apple marks as deprecated though its own tools still rely on it; it was tested on macOS 26 on Apple silicon only.
- Installing a project runs that project's install scripts with the network on. They are shut in like everything else, but they can send out whatever is in the copy of the project.
- A run's commands are told nothing of this machine's proxy or certificates. On a network where the package registries are reached through either, installing a project inside a run fails.

## Reading a project

- What reading a project rests on, so far. A team has been run, with scripted replies and everything else real, on projects in Python, Go, Rust and Node: read, installed, built, each change tried on a copy with no network, tested. Installing and then testing on a copy with no network, with no team, was tried with pnpm, yarn 1, bun, uv, Bundler, Composer, Gradle and Maven. .NET, Elixir, Deno, Poetry and Yarn 2 and later are known by their marks and were never run. The runs on Python, Go and Rust need nothing fetched, and they pass in GitHub's check on every push as well. Everything that installs something was tried on one Linux machine. With a real model the team has worked on projects in JavaScript, Python, Go and Rust.
- A project is read by what is at the top of its folder. A repository that keeps its code in a folder below, with something else at the top or nothing, is read as that something else or not at all. Type its commands then, starting with `cd folder &&`: what the tools fetch is still kept in the run's folder.
- The commands a project's instructions name are found by where they stand in the text, which can miss one or pick the wrong one. The run's page shows what was taken, and a command you type always wins. Nothing checks that a role read the instructions a folder has of its own.
- Whether a machine can build a project is asked by starting each program the commands need. Nothing checks that it is the version the project wants.
- Installing a Java project runs its tests once with the network on, because that is when Maven and Gradle fetch what the tests run with.
- A folder is copied the way a fresh clone would give it: what its `.gitignore` leaves out by plain name, and what a language's tools installed, stays behind. A project whose tests need a file it does not commit will not find it. Only the plain lines of a `.gitignore` are read: a name, a name at the top, an ending.
- Work in an existing repository has been tested with a scripted model and on small projects. How well a given model uses the tools on a large codebase is not measured yet.

## The map of the code

- The map of the code finds a definition by the shape of its line, one set of shapes for each language. It is not a parser. It misses a definition written in an unusual way, such as one a macro builds, and it knows nothing of scope: two things of one name are both listed, and a name is found wherever that word stands by itself. In C, C++, Dart, Lua, SQL and shell scripts it finds passages and no definitions.
- A question put in plain words is answered by the words it shares with the code, with names taken apart: `formatPace` is found by "format" and by "pace". Search by meaning only puts the best forty-eight of those in order. A passage that shares no word with the question is not found. Meaning is asked of the model service the first time each passage comes up in a run, it counts toward the day, and it is in the app only: `run` on the command line goes by words.
- What the map rests on, so far. In runs with scripted replies, the roles were shown it and asked it, and the tools answered from real files. By itself, reading only, it was put to five real projects of 10 to 8,234 files, and what it said four of their files define was read against the files: every function, class, method and type written out in a Python, a Go, a Rust and a JavaScript file was there, on its line. What a Rust macro builds was not, and a constant that is not exported is left out on purpose. The largest project, 99 MB of Rust in 8,234 files, took 11 seconds to map and about 75 MB of memory on one Linux machine, and a question was answered from all of it in about a tenth of a second. A project past 160 MB or 20,000 files of code is mapped in part, its source before what documents it, and every answer then says so. In the benchmark of Nov 25, 2026, a real model got as far as working in five runs, and in three of them it asked the map, six times in all. Whether it builds better for having it is not measured.

## Who does a job

- A job that goes from the one agent to the team has cost its attempt by then, up to a finished change and its reviews. The team is told nothing of what was tried.
- A small job has no list of what the team cannot do. The agent is told to give away a job that asks for something it has no means for, and its reviewer to stop a fact that nobody looked up. Whether a model does either is the model's to show. To have such a job planned, start it with **A plan first**.
- What you tell a role has reached the role in runs with scripted replies only. Whether a model follows it is the model's to show, and the run's page says what it was told so that you can judge. It goes with every call the role makes, so a long one costs its length on each of them.
- When no review round is left, it is the reviewer's word that says what a finding goes against. The harness looks up only whether the words it quotes stand in the request. A reviewer that wrongly says it worked before has right work thrown away. One that wrongly says nobody asked for it has a defect land, with a remark that tells you of it, and QA writes no test for the criterion it names. In the 27 jobs that a real model has done since, no change got to that point with a finding about its code.
- Only a reviewer in the last round lets go of a criterion that nobody asked for. Where none did, the team's tester writes a test for it, and when that fails the work is sent back as for any other.
- Sending the plan back ends the run. A plan cannot yet be returned to the tech lead to be revised; start the run again for a new plan.
- Each lookup resends the agent's whole context, which costs tokens on long turns.

## Desks and trials

- A desk is a copy of the whole project folder, with what was installed and built. On a disk that cannot share data between copies, a build folder of several gigabytes is copied in full for every change that is tried. On a Mac, a Rust project builds what it depends on again at every desk.
- A desk is a whole copy of the project, what it installed included. On a large project that takes time and disk for every task. On Linux the system's own program makes it: 8,000 files of 126 MB took a fifth of a second here. On a Mac it is Node that does, which took ten times as long when that was tried on Linux. `ENSEMBLE_DESKS=off` turns trials and commands off for a machine too small for it.
- A trial runs the project's whole test command. It cannot run only the tests a change touches.
- A developer's commands have no network, so it cannot install a package it wants to use.
- A desk has the project as it was before the change as the last commit of a git repository. An agent has your project's own history only where the team works in your folder itself, as it can from the command line, and where all of that history is in the folder: the app works on copies without it, and a second worktree has it somewhere else. What was built is put aside with the code it was built from only where it is one of the project's own files, so elsewhere whoever compares has to build again. New files stay where they are when a change is put aside. Where git is missing, or cannot record a project in half a minute, a desk has none of that, and no agent is told that it does.
- Each developer's change is tried at a desk of its own, but approved work from developers working side by side lands in one workspace. File ownership keeps their tasks apart there.

## A project's own tests

- Whether your tests are all still run is read off what the test runner prints. The harness knows how Node's own runner, Jest, Vitest, pytest, Cargo, Maven, RSpec, PHPUnit and some twenty others say it. Go says how many packages it tested and not how many tests, and a plain Makefile, Gradle and Maven's quiet mode say nothing. There only what alters one of the files that are known to decide it is found. A failure that no longer counts for some of your tests only, as when one suite of two may only warn, is found where what was altered for that is known, and not by making tests fail. Where a file of yours has a test for each entry of a table, a table with an entry less looks the same from outside as a test that is left out. That is told, and held against nobody. And a test that still runs and checks less is not found by any of this: what a change does to test files you had is told in another place. In the 96 benchmark jobs that were recorded with real models before this was built, and in the 54 since, no change altered how the tests are started. In those 54 it held nothing up, and that it catches such a change has been seen only with scripted replies and with a stand-in model.
- New tests that are never run are noticed only in files that the work brings, and only where not one test of a file is run. One added to a file that was there already is not looked into by itself. Nothing is noticed where the runner counts packages and not tests, as Go's does, and nothing is said of a file that says itself that not all of its tests are run everywhere. Where it is noticed, the project's tests are run a few times more to make sure. In the recorded jobs of real models it had happened in two of the 69 where it can be told, both times in the same task. When the recorded changes of 28 jobs were made again, on the released sources of three Python projects, both went back for it, and nothing was said of it in the 20 others that passed their tests. In the 27 jobs since then it happened once more, in that same task, and the agent moved its tests to where they are run.
- Whether the tests that come with a change pass without it is found by running all of the project's tests on the code as it was. One that fails there is enough, and the others that came with it may still hold nothing: which they are is for their reviewer to see. A test that fails there only for want of a file that came with it, and that is not known to be there for tests, looks the same as one that holds something. That they all pass is only said of tests that the harness could make fail on purpose, which it can in the languages that most projects are written in, and not of any that may be skipped. When the recorded changes of 28 jobs were made again, on the released sources of three Python projects, the new tests failed without the change each of the 23 times that a change passed its trial and its tests were run, so none of those would have been sent back for nothing. That it catches tests that hold nothing has been seen only with scripted replies and with a stand-in model.
- A change is tried with every test of the project, more than once, on copies of it. On a copy of a real project with 127 tests a plain change took 5 runs of them in all: before it, with it, with its tests on the old code, on what had landed, and there with one made to fail. One that moved or rewrote tests took 7 to 9, and one that did something to how they are started 7 to 17. With tests that take minutes, so does that. On the old code they are stopped after a minute, or after five times as long as they took with the change, since what a change is there to mend may be that something never ends.
- Which tests are nearest to a design is told from words and from the files a test uses. For 13 commits of this repository that rewrote tests, with the commit's message as the request, the thirty nearest held nine in ten of the tests that were rewritten. The ranking was tuned on those same commits, so another project may fare worse. What it misses shows when the tests fail, as before. Of a project whose tests come to more than 12 MB, only part is read for this.
- The check that the tests have every value the requirements put in quotes reads text. In the logs of real runs kept so far are 23 test suites, in which it looks for 255 values and finds all but nine: three that no test held, and six that the requirements gave as an example and a test gave with other words. It does not see a value that a test takes from a table of its own. Where it is wrong it costs one call, and a line in the pull request text that says less was tested than was.
- That a changed test fails on the project as it was says that it holds something new, and not that it holds the right thing. That is for the reviewer to judge, from the criterion. Which tests a change touches is read from the shapes tests are written in, for the usual test tools of the common languages. In a file written another way the harness sees less, and more is left to the reviewer.
- A test file of more than 512,000 bytes is never opened for a change, because a continued run could not put it back as it was. Where a requirement contradicts a test in one, the run ends with its tests failing.
- Which tasks an updated test waits for is read from the criteria the plan gives each task. Where a plan leaves one out, a task can be sent back for a failure that is not its own, the bounded number of times, before its reviewer is asked. Both are told that it may be so.
- A test the design missed costs extra calls. It fails at the trial, goes back once to a developer who may not change it and can only say so, and is settled when the work has landed and the tests have been run.

## Continuing a run

- Continuing a run asks again for any reply that was being written when it stopped, and that turn's look at the repository is made again with it. A call that never came back still counts against the run's model calls.
- When a run is continued after the security review blocked it, the review is asked for again; nothing sends the finding to a developer to fix first.
- A run started before the app kept what a run is started with can be continued only if its log shows how its tests are run, and can be started again only if it used the demo or the sample project. A run kept before the app could pick runs up cannot be continued at all. The run's page says which of these holds, and offers **New run** where starting again takes the form.
- Runs started from the command line with `run` cannot be continued; continuing is done in the app.

## Models and spending

- A model that leaves an empty tag where a request for a tool should be still costs a call each time. That was 10 of 297 calls in one run of the benchmark, and 4 of 208 in the next. A tool call as the model services know it would do away with that, and Switchyard does not pass those on to Anthropic's models so far.
- The adapters for Anthropic and for services that speak the OpenAI API follow each API's published wire format and have been tried against stand-in services that speak it, over real connections. They have not been tried against the services themselves: no key for one was at hand.
- The dollar limit works from Ollama's own figures, which arrive late and are read at most every fifteen seconds, so the account can pass it by what was spent in that gap. The token limit bounds the gap, and can itself be passed by the one reply being written when it is reached.
- The dollar limit reads Ollama's account only. What another service charges is not read, so only the token limit covers it. The price of a model on another service is not known to the app either, so a run's cost shows as zero for it.
- The app learns how many tokens a reply took only when the reply is complete. One that is cut short or asked for again was still charged for by the model service, so today's token count can run under what the account was billed. The dollar limit reads the account itself and is not affected.
- A backup is tried when a model's service fails or refuses, not when a model answers badly. A reply that does not fit its schema is sent back to the same model, as before.
- Which models are resting is kept by each run for itself and is not saved. A run that is continued asks its first model again.
- A command asks the services its environment sets up, each model at the one its name says. A backup model is in the app only.

## The app

- The app is for one person. On your own computer it answers that computer only and asks for nothing. On a private server it asks for one password, the owner's; there are no accounts. It does not encrypt its own traffic, so it refuses to listen anywhere but localhost or a Tailscale address.
- The app and the monitor have been checked in Chrome, at desktop and phone sizes. They have not been tried in Safari or Firefox, or on a phone.
- Automated accessibility checks pass on every screen. They cover only part of what the standard asks; the app has not been tested by hand with a screen reader.
- Pages and answers are shown from a subset of Markdown: headings, lists, code, bold, links. Tables and images are shown as their text.
- The graph has no zoom or pan, and names every page only while there are fewer than about thirty.
- Beside a wide screen the team's room is drawn a little smaller when the window is too short to hold it, which leaves its pixels uneven on a screen that is not high-density.
- The tokens per second shown in Overclock is an estimate from the characters arriving, at four to a token. What a run is charged for is counted from the model's own figures when each reply ends.

## Taking a run's work to your folder

- Putting a run's work on a branch takes git 2.32 or newer on the machine the app runs on, and a folder kept in git with the usual SHA-1 ids. It has been tried on Linux with small projects, and with a made-up one of 60,000 files, where finding out took about a second and adding the branch another. It has not been tried on a Mac, or on a project somebody works in every day.
- Work that builds on changes you had not committed when the run began does not fit what the folder has committed. No branch is added then, and the page names the files: commit yours and look again, or save the patch.
- A folder that belongs to another account on the machine is left alone, even where your own git settings call it safe: the app does not read them.
- A file the project tells git to ignore is in none of the run's commits, so it is neither on the branch nor in the patch.
- An invisible character follows each `@` and `#` in a run's commit messages and in the words of its pull request, so a command copied out of that text carries it. Copy from the files.

## Pull requests on GitHub

- The draft pull request has not been tried against GitHub itself: no token was at hand. It has been tried against a stand-in: real repositories served over HTTP by git's own server program, which let a push in only with the token, and a stand-in for GitHub's API. What GitHub answers a token that may read and not write, and that it reads no mention or issue link in a mark written the app's way, are taken from its documentation and from what its own tools do.
- A pull request is opened inside the repository the run worked on, from the run's branch to that repository's main branch. Nothing is sent to the project a fork was made from.
- A repository that is not a fork is taken where GitHub says your account administers it. Its documentation does not settle whether it says so to a fine-grained token, so where it does not, the app asks whose token it is and takes a repository that is under that very account. One that an organization holds could then be refused though you administer it: fork it, and list the fork.
- If the repository has GitHub Actions turned on, its own workflows may run the team's code when the branch arrives. A new fork has them off, and a repository of your own has them on unless you turned them off. The app names the project's workflows before the press. It does not read what they do, and does not know whether Actions is on.
- A repository on GitHub is worked on without signing in, so it has to be a public one. For a private one, start the run on a folder you have cloned it to, put the work on a branch there, and push it yourself.
- Closing a draft or deleting its branch is done on GitHub. The app opens one and pushes the work of runs that answer it, and does nothing more to it: it does not reply to a comment, resolve a thread or ask for another review.
- Staying with a draft has been tried against the same stand-ins, not GitHub itself. Reading needs the token to read pull requests, which it can when Pull requests is set to Read and write for opening one, and Checks, Commit statuses and Actions set to Read-only for the checks. What it cannot read is said, with the permission it would need, and the rest is read.
- A reading takes the first and the last page of each list GitHub gives, a hundred to a page, and keeps the latest hundred things said. On a draft with more than two hundred of one kind, the middle ones are left out. Where a failing check pointed, and the end of what its job printed, are read for the first five that failed.
- A run that answers a draft finds the first run's tests on the branch. The harness keeps a team from writing over tests that are there, so its new tests go in a file of their own.

## Standing orders and messages

- Standing orders and messages have been tried with scripted replies, a stand-in for ntfy and a stand-in for GitHub's list of issues, over real HTTP. Against ntfy.sh itself, the app's own sender published three messages to a random topic, and they were read back as they were sent. The ntfy phone app has not been tried, so neither has a message arriving on a phone or its link being tapped there, nor a ntfy server of your own with a token. For Discord, a stand-in took the messages, and the app's own sender was tried against Discord itself with a webhook that was made up: Discord's refusal came back, was put into words, and nothing was switched on. No message has been posted to a real Discord channel, so how one looks there, and whether a phone is notified of it, has not been seen. Against GitHub itself, the request the app makes was accepted, the list it returns was read by the app's own code, and its answer when one address has asked too often was seen. Taking a labelled issue from GitHub itself has not been tried: the address this was built at had used up the requests GitHub allows it.
- An order watches a public repository only, since it reads issues without signing in. GitHub answers 60 such requests an hour from one address, so at most six orders watch issues and each looks every ten minutes. When GitHub asks for a wait, every order waits.
- Nothing closes or relabels an issue an order took. It stays open and labelled until you deal with it, and the order remembers the last 500 it took.
- A run that an order starts spends without you: a small job to its end, and a larger one up to its plan, with the requirements, the architecture, the design and the plan written before it waits. The day's limits are what bound that.
- An order's time is acted on within half a minute of it. One that the app finds more than an hour gone, as after a night switched off, is skipped.
- A message reaches your phone through Discord or ntfy and, from there, through Apple's or Google's notifications. The app does not use web push, which needs HTTPS, and the server speaks plain HTTP inside Tailscale. Anyone who learns a ntfy topic's name can read the messages and send you one, so the app makes a name that cannot be guessed and can make a new one.
- A message to a Discord channel goes through a webhook, which carries messages one way. Nothing can be answered from that channel: a plan is approved in the app, which the message links to, or through the bot, which is set up separately. Anyone who can read the channel reads the messages. They mention nobody, so Discord notifies a phone of them only where the channel's notifications are set to all messages.

## The bot on Discord

- The bot on Discord has not been tried against Discord itself: no bot token was at hand. It has been tried against a stand-in that speaks the gateway's protocol on a real WebSocket, with its heartbeats, resumes and close codes, and answers the API's routes over real HTTP.
- With the bot on, what you say to the aide, what it answers, and the plans you are asked about pass through Discord. The messages to a phone, which are separate, still carry no work. With both on, a plan that waits reaches you twice.
- The bot talks in direct messages only. It reads no server's channels, takes no slash commands, and sends no files. A run is stopped, continued, put on a branch or opened as a pull request, and a draft is read and answered, in the app or the terminal, not from Discord.
- Whoever holds the Discord account the bot answers is the owner to it. The bot can be told to forget that account in Settings.

## The terminal app

- The terminal app has been tried on Linux, through a pseudo-terminal and from pipes, against the real server with scripted replies: signing in, talking to the aide, starting what it put up, approving a plan, answering a tool, and watching a run to its end. It has not been tried in Terminal or iTerm on a Mac, on Windows, over SSH, or with a real model. It needs Node 22.
- The terminal app is a line to type at, not a full screen. It does not start a run on a folder or a repository with commands of its own: the aide puts such a run up, or the app's start form does. Standing orders can be listed, turned on and off and started from it, and are added and changed in the app.
- In the terminal, an answer from the aide that begins with `{` or with a code fence appears all at once when it is complete, and not as it is written.

## The aide

- The aide, the wiki and the skills have been tried with scripted replies and a stand-in model service, not yet with a real model. How well a given model keeps a wiki tidy is not measured.
- How well the aide thinks an idea through, and how good a request it writes, depends on the model. That has been tried with scripted replies only, not with a real model.
- A run the aide puts up uses the app's default models and settings. To choose others, open it in the start form.
- The aide cannot run a command. It reads a project's files and does not change them; a public repository is fetched for it without credentials, so a private one cannot be read.
- Earlier conversations are searched by the words in them, not by meaning. A question worded differently from what was said can miss it.
- The summary of a long conversation is a model's. It has been tried with scripted replies. How well a small model sums up has not been measured, and nothing checks a summary against what was said.

## The wiki and skills

- Search by meaning has been tried with three embedding models run on this machine behind a stand-in for Ollama's embedding endpoint. It has not been tried against Ollama itself or Ollama Cloud, and whether a given key may make embeddings is found out by saving the model in Settings. Without embeddings a page that says the right thing in other words is not found.
- The rule for what counts as found by meaning was set on one test wiki of 12 pages and 11 requests. That is a check that it holds across models, not a measure of how often the right page is found in a real wiki.
- A request that takes outside knowledge to connect to a page is missed by all three models at that bar: "customers in Tokyo see yesterday on their invoices" did not find the page on time zones.
- Every search reads the whole wiki from disk and ranks it. That is quick for hundreds of pages and has not been tried with thousands.
- A role that looks in the wiki spends a model call on each look, from the run's own budget. How well a given model uses the wiki tools is not measured.
- The team does not read the skills yet. A finished run is filed into the wiki when you press the key for it, not by itself.
- The shelf of skills is looked over when it holds eight skills the aide wrote and then grows again, once in a conversation, or when you ask. Openings are counted from the version that added the count, so an older skill starts at none.
- Skills put up for removal are answered in the app. Discord and the terminal say that some were put up, and that is all.
- Nothing merges two skills into one. A skill the aide writes takes effect at once; remove one you do not want.

## The web and connected tools

- The client for tool servers speaks the versions of the protocol that open with a handshake: 2025-11-25 and the three before it. A server that offers only the newer revision without one is turned down with a sentence that says so. It uses a server's tools and nothing else a server may offer: no prompts or resources, and a server that asks the client to write text for it or to ask the person something is told the client does not do that.
- A tool server at an address is sent a key as a bearer token. One that wants you to sign in through a browser cannot be connected yet.
- Whether a tool only reads is its server's word. The app shows it to you and holds the server to what it said, and nothing checks that the tool does what it says.
- A tool's answer reaches an agent as text, cut to a length. A picture or a sound in it is named and not shown.
- The rule that a page's address has to be given narrows how a page can carry something out, and does not close it: what is searched for goes to Ollama, and a tool on a connected server is sent what an agent asks it. A connected server is a way out that you opened, so give a server only to the roles that need it.
- A run that waits for your answer about a tool waits for as long as it takes, and nothing but the app's own bell tells you. Stopping the run ends the wait.
- The web is searched through Ollama only, with an Ollama key, wherever the models themselves are served from.
- Runs started from the command line with `run` are handed none of this: the web and tool servers are in the app.

## The benchmark

- The benchmark has 37 tasks. Ten are small and written here, six of them on one project of about a hundred lines. The 27 taken from public projects are real work in real code bases, but each is one change of a few files, chosen because it came with tests that show it. They are not a sample of everything a team is asked to do, and none of them has a screen.
- A model may have seen the real change behind a task while it was trained, and then the task measures its memory. Most of the changes were made in 2026, after most models' training, which lowers the odds and does not rule it out.
- A task from a public project installs that project's dependencies at their newest versions where the project pins none, so a task that holds today can stop holding when a dependency changes. The **Check the benchmark's tasks** workflow says so when it happens.
- The tasks in Python, Go and Rust need those languages on the machine that runs the benchmark. GitHub's runners have them, and the check on every push fails without them. On a machine without one, its task's answer key is not checked.
- The one agent is built from the team's parts, so it is as good a single agent as those parts make. It is not another product's agent, and nothing here says how either would do against one.
- How far either side the share solved may lie is worked out as if the tasks were drawn at random from work like them. They were chosen, so it says how steady the result is on these tasks more than how the team would do on others.
- The team without each role has run with scripted replies and a stand-in model only. What a role is worth depends on the model doing the work, and on the tasks: none of the benchmark's tasks has a screen, so the designer is never asked, and is not among the roles that can be left off. Neither are the product owner and the architect, whose work every other role builds on.
- The comparison with Aider has run with stand-ins for Aider and for the model only. Real Aider is run by the **Rehearse Aider on the benchmark** and **Benchmark** workflows, on GitHub's runners, and has not yet done a task with a real model. It is given the request as one message and left to find the files to change by its map of the repository, as the team is left to find them by its own: Aider does best when a person names the files, and nobody does here.
- Aider itself runs outside the sandbox, with the network, as the same user as the benchmark, as it would on your machine: it reads and writes the task's copy and talks to the model through the benchmark. It is given no key, but it could read whatever that user can, and on a runner that takes in the key the benchmark itself was started with. So the workflows install one fixed release of it, with every package it needs at the version that release names. What it runs of the project, the tests, runs in the sandbox. A project's own `.aider.conf.yml` and `.env` are read by Aider as they would be anywhere; the options the benchmark gives it on its command line win over them.
- Aider is held to the team's budget by its calls to the model and the tokens the service says each one used. Where a service says nothing of tokens, they are counted at four characters each. Every call counts, the ones it makes again after an error too. Its 30 minutes on a task are its own: the team has no such limit.
- What a run on GitHub asks is in the account of its own Switchyard, which is kept beside the result, and not in the ledger of a Switchyard you run yourself. That gateway counts what a key spends by the day, in UTC, so a run that goes on past midnight can spend its dollars a second time.
- The page of results shows what the reports say, not how a run got there: no reason a run stopped but that the model service did, no diffs and no logs. The reports are on the `live-runs` branch, which anyone who can see this repository can read. A run taken off that branch leaves the page the next time it is published.
