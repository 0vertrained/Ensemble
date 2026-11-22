# Ensemble

A software team made of AI agents, run by an orchestrator you can read.

You give it a request. A product owner, architect, designer, tech lead, developers, code reviewer, QA engineer, security reviewer and release engineer each do one job, and the result is a tested, reviewed change ready to open as a draft pull request. You approve the plan before any code is written.

It is not only a factory. Beside the team there is an **aide** you can talk to: it thinks an idea through with you and puts it up as a run for you to start. There is a **wiki** it keeps as the team's knowledge base, with a graph of how its pages link, and **skills**: procedures the aide writes down after doing something, so that it does it the same way next time.

It can look beyond the project when you let it. The aide and the roles that plan and build can search the **web**, and use the tools of any **MCP server** you connect. You say who gets what, and a tool that changes anything waits for your press.

> Status: milestone 1 in progress. The orchestrator kernel is complete and tested end to end with a scripted model, runs with a real model through Ollama, and can now work inside a repository that already has code. It has a web app, and on Linux the commands a run executes are shut in a sandbox. One script installs it. The web and connected tool servers, the draft pull request, the bot on Discord, the aide's memory, projects in languages other than JavaScript, the map of the code, a team sized to its job, staying with a draft once it is open, the benchmark that sets the team against one agent alone, and its 27 tasks taken from real changes to public projects are built and tested with scripted replies and stand-ins, and wait for their first run with a real model and against the services themselves (see Known limits). The tasks' answer keys have been checked on GitHub's machines.

## Install

Needs Node 22 or newer and git, on Linux or macOS. On Windows, use WSL.

```sh
gh repo clone 0vertrained/Ensemble
cd Ensemble
./install.sh
```

`install.sh` builds the app where you cloned it, puts an `ensemble` command in `~/.local/bin`, and then asks the few things the app has to be told. It does not use `sudo`, and it writes nowhere but that folder, the command, and the app's own data folder, `~/.ensemble`.

- **It asks three things.** Which model service and its key, which model, and the most tokens all runs may use in a day. The services it offers are Ollama Cloud, a model server on your own machine or network that speaks the OpenAI API (Ollama, LM Studio), Anthropic and OpenRouter. Or none: the demo runs without one.
- **A key is not shown as you type it.** It is put to its own service before it is kept, a key the service turns down is not kept, and it is saved in a file only your account can read. It is never printed.
- **Then it says what the machine has.** Node, git, the sandbox, which languages a run can be made on here, where the app keeps what it knows, and whether the model service answered.

Start the app with `ensemble ui` and open `http://localhost:4317`. Everything the setup asked can be changed in the app's **Settings**, and that is where a GitHub token and a Discord bot token go: the setup asks for neither.

```sh
ensemble doctor     # check this machine again, any time; it changes nothing
ensemble setup      # ask again, with the app stopped
ensemble demo       # the scripted team, end to end, with no key
```

`ensemble doctor` marks each thing it looks at `ok`, `note` or `FIX`, says what to do about each, and leaves with 1 when something has to be fixed. It looks for each language's tools where a run's commands run, which is not always where your own terminal finds them: a compiler installed for your account alone, somewhere a run cannot see, is listed as not found. `--offline` leaves the model service unasked, `--json` says it all as data, and `--server` says where the app is when it is not at `http://localhost:4317`.

To take up a newer version, fetch it and run `./install.sh` again. It rebuilds, and asks nothing that is already set up.

To put the app on a small server of its own instead, see [deploy/README.md](deploy/README.md).

## Try it

Requires Node 22 or newer. No API key needed. This and the next section run the app straight from the folder, without installing it.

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

## Open the app

```sh
npm install
npm run ui
```

This builds everything and opens the app at `http://localhost:4317`. Without a key, **Watch the demo** runs the scripted team so you can see the whole thing work. Add an Ollama key under **Settings** (or start the app with `OLLAMA_API_KEY` set), or add another model service there, and **Start a run** points the team at the sample project, a copy of a folder on your computer, or a copy of a public GitHub repository.

- **One display, on every screen.** The app is drawn as a one-colour segment display, light on dark by default. Tap the clock, or choose in **Settings**, for dark on light. The clock, the link to the server, the alert bell and a gauge of what today has used run along the top of every screen; on a run's own screen the gauge is that run's budget.
- **The team is in the room.** Each agent is a robot at a seat, and how it moves is what it is doing: typing while it works, looking about while it waits, waving when it needs you, powered down when it is done. The room stands down the left of every screen, and at the top on a phone. The large line above it says whether anyone needs you.
- **A run is everything the team wrote.** Beside the room are the request, the requirements, the architecture, the plan, each task with every draft and what the reviewer said about it, the tests, the harness's own test runs, security and the release note. Whoever wrote a part stands at its head.
- **You watch it being written.** A reply appears as the model produces it, and each part lights when its turn comes. What the harness checked itself, such as a test run, wears a double border; everything else is an agent's word.
- **Nothing is written until you approve.** The plan waits for you: the alarm and the bell blink until you answer. Sending the plan back takes a reason and ends the run.
- **The team says what it cannot do.** A request can ask for something the team has no means for: a web search when the web is off, an account or a service that is not there. The product owner lists each such thing, with the reason, and it is in front of you where you approve the plan, in a message to your phone, and in the terminal. A run that finishes with part of the request not done says so: on its page, in the list of runs, and in the pull request text. What it lists is left out, and nothing is put in its place: a fact the team could not look up is not written from memory.
- **A run that stopped can go on.** A run you stopped, one a failed call ended, one that ran out of its budget or its rounds, and one the app was closed under each show two keys. **Continue** picks the run up where its log ends: everything that was finished is kept, and only a reply that was being written is asked for again. A run that ended on a limit is given that limit once more, and you can send the whole team one line as you continue, which is how you answer a team that stopped to ask for help. **Start again** begins a new run from the same request in a fresh copy of the project. The two keys are the first thing on the run's page, in the box that says the run stopped: above the team's display on a phone, and at the head of the page beside it on a wide screen. When one of them cannot be offered, the box says why in a sentence, and the list of runs marks each stopped run that can still go on.
- **A restart does not lose a run.** A run that was going when the app stopped is picked up by itself when the app starts again, and a plan that was waiting for you waits again. If picking a run up gets no reply at all before the app stops once more, it is left for you to continue.
- **Every run can be replayed.** A screen at any moment is a function of the events up to that moment, so a finished run plays back and scrubs like a recording, the room included. **Open a run log** loads one recorded elsewhere, such as on a GitHub runner.
- **The team works on a copy.** The folder you choose is copied to a scratch workspace first and is never changed.
- **It reads the project before the team begins.** Start a run on a folder or a repository and the app works out what it is built with from the files at its top: Node (npm, pnpm, yarn or bun), Python (pip or uv; pytest or unittest), Go, Rust, Java (Maven or Gradle), Ruby and PHP, and by their marks .NET, Elixir and Deno. It installs the project with the usual command for that, tests the team's work with the usual one, and knows where such a project keeps its tests: a folder, files named a certain way beside the code, or both. You type no commands. Type one in the start form and yours is used. The run's page says what was found, and of each command whether it is the usual one, the project's own, or yours. A project this machine has no tools for is turned away before a run is made of it, with the name of the program that is missing; `ensemble doctor` says up front which languages a run can be made on here.
- **The project's own rules reach the team.** A project with an `AGENTS.md` at its top (or a `CLAUDE.md`, or `.github/copilot-instructions.md`) is telling agents how it wants to be worked on. The roles that plan, build, test and review are shown it, and the reviewer holds each change to it. It is shown as what it is: text from the project, which on a copy of someone else's work is text from a stranger. It shapes how the work is done and changes nothing about what a role may do or where it may write. Where it names the command that runs the tests, that command is used when it is plain: one of the project's own tools, with simple words after it. A command that is more than that is passed over, and the page says which and why. Folders with an `AGENTS.md` of their own are named to the team, to read before working there.
- **A compiled project is built once.** A Go or Rust project is built before anyone on the team is asked anything, shut in with no network. Every desk is a copy of the project as it stands, so each change is then tried on a copy that is already built. On Linux a command at a desk finds the copy at the project's own path, which is what lets a build made in one folder be good in another. How the first build went is on the run's page, and is not held against the run: a project that does not build may be what the team was asked to mend.
- **The team has a map of the code.** Before anyone on the team is asked anything, the harness reads the project's source and writes down what each file defines and on which line: functions, classes, methods and types, in JavaScript and TypeScript, Python, Go, Rust, Java, Kotlin, Scala, C#, Ruby, PHP, Elixir and Swift. The architect, each developer and QA are shown the part of it nearest to their own work, so they begin at the right files and spend their looks on reading them. They can ask it three things besides: what a file holds, where a name is defined and which lines use it, and which passages of code answer a question put in plain words. The code is weighed before its tests and before what documents it, unless the question is about those. No model makes the map, so it costs no tokens and says the same thing each time. Where the model service makes embeddings, the best passages found by words are put in order by what they mean as well, and each is marked with how it was found. The run's page says how much the map holds, and whether that is all of the project.
- **The team is sized to the job.** Once the architect's design is in, the harness counts it. A job whose design changes three files or fewer, has six acceptance criteria or fewer, has no screen to design, and names the tests that would prove it is a small job. It goes to one developer, who writes the change and its tests, and a reviewer who reads both. The tech lead, the designer and QA sit it out, and the harness makes the one task of its plan from the design. Any other job goes to the whole team. No model decides which: it is counted, and the run's page says what was counted. The plan still waits for your yes, and where you give it, the page says what a yes agrees to. The start form can ask for the whole team, or for the short path, whatever the job.
- **Each role can be told how your team works.** **Settings** → **Roles** shows each role with what the harness tells it, and a box for what you tell it on top: the conventions you hold to, what a reviewer should always ask about, how your tests are written. A role is told that on every call it makes, from the next run on. A run keeps what it was given when it began, and its page shows which roles were told what. On a small job, what you tell QA goes to the developer, who writes the tests. Each role's instructions are a file on the server, `roles/<role>.md` in the app's folder, and a file changed there by hand counts from the next run. `ensemble run` reads the same files.
- **Each change is tried before it is reviewed.** The harness puts a developer's change on a desk, a copy of the project, and runs the project's tests there. A change that breaks tests that passed before it goes back to its developer with what the tests printed, and no reviewer is spent on it. Every draft on the run's page carries what its trial found, in the double border of what the harness checked itself.
- **A developer can run commands.** At its own desk, which holds its latest change, a developer can run the tests, try the code and look around before it answers. Commands run shut in the sandbox with no network, and never on a machine that has no sandbox. What a command writes is thrown away with the desk: a change still reaches the project one way, as a change a reviewer has read.
- **A change can remove and rename files.** A developer names the files its task takes away, the reviewer is shown them going, and they are gone when the change lands.
- **Landed work is a branch of commits.** Each task that passes review, and the tests, is recorded as a commit of its own on a branch for the run. The repository that holds them is kept beside the workspace, never in it, so nothing a run executes can reach it. The end of a run lists its commits.
- **A finished run can be opened as a draft pull request.** It is off until you turn it on in **Settings**, with a GitHub token you paste there and the forks you name. A run that worked on one of those forks and finished with every check passed then has a key at its end, **Open a draft pull request**. The key asks first and says exactly what it would do. On your yes the run's branch is pushed to the fork and one draft is opened there, with the release note, what the harness verified, and a line saying a team of AI agents wrote it. Nothing is merged, and no agent can ask for any of it.
- **The team stays with its draft.** Once a run's draft is open, **Read what came back** asks GitHub for the draft's reviews and comments and for the checks on its latest commit, with where each failing check pointed and the end of what a GitHub Actions job printed. Nothing there is written to. Each thing said is shown as text, with who said it and whether they can write to the fork. The failing checks, and what the owner and those they let write said, are picked to begin with; a passer-by's words and a bot's are not. **Answer these in a new run** starts a run whose request is what you picked, each with who said it, and what you add in your own words. It starts from the draft's branch as it stood when it was read, keeps the first run's commands and models, and its plan waits for you like any other. When it finishes with every check passed, **Push to the draft** asks first, then pushes its commits to the same branch on top of the draft's work. The push is never forced: a branch that moved on GitHub after the run started from it is left as it is. From then on the draft is answered from the run that pushed last, and what a run took up is marked on every run of the draft.
- **An aide you can talk to.** **Talk to the aide** opens a conversation with one agent outside the pipeline. Its answer is written as you watch, and the tools it used are listed between your words and its own. It can search, read and write the wiki, read the team's runs, read a project's files, and read and write skills. It cannot approve a plan, stop a run, change a setting, remove anything, or change a file outside the wiki and the skills.
- **From an idea to a run, in the conversation.** Bring the aide an idea and it thinks it through with you first: it says back what it understood, asks what would change the build, lays out the ways to do it and says which it would pick. When you want it built, it puts the run up as a card in the conversation, with the whole request the team would be given and what it would work on. **Start this run** starts it; **Change it first** opens it in the start form. The aide cannot start a run: only your press does, so nothing it has read can talk it into spending. A new conversation offers four ways to begin.
- **A wiki the aide keeps.** **Wiki** holds what the team knows as small Markdown pages that link to each other with `[[double brackets]]`. Tell the aide something worth keeping, or ask it to file what a run showed, and it writes the pages; you can write and change them too. The index and the log of changes are kept by the app, never by a model, and the app says which links lead nowhere and which pages stand alone.
- **A graph of what it knows.** The wiki draws itself: a square for each page, larger the more links it has, a line for each link, and a dashed square for a name that is linked to and not yet written. Press a square and the pages it touches stay lit while the rest dim; press it again to open it. Each page shows the graph of its own neighbours. The same wiki always gives the same picture.
- **The team is handed the right pages.** At the start of every run the harness searches the wiki with the request and hands the pages that answer it to the roles that plan and build: the product owner, the architect, the tech lead, the developers and QA. The search goes by words and, where the model service makes embeddings, by meaning too, so a page that says the right thing in other words is found. The planners also get the index, a line a page. The run's screen says which pages were handed over and how each was found. Reviewers and the security engineer are not given them: they judge against the requirements.
- **A role can look for itself.** The same roles can search the wiki and open any page in the middle of their turn, the way they look at a repository. Each look is in the run's log.
- **You can try the search.** **Find**, on the Wiki screen, puts a question to the same search and shows the passages it would hand over, each marked as found by words, by meaning or by both. **Settings** names the embedding model, tries it when you save, and says in plain words why search by meaning is off when it is.
- **A finished run can be filed.** **File it in the wiki**, at the foot of a run that is over, opens a conversation in which the aide reads that run and writes what is worth keeping: the decisions, what was sent back and why, how the project is tested. The next run on the project starts knowing it.
- **Skills it writes for itself.** After work that took the aide five or more steps, it is asked once whether how it was done is worth keeping. If so it writes a skill: when to use it, the steps, what to watch out for. The aide sees the list of skills every time, a line each, and opens one when a job calls for it. **Skills** lists them, says who wrote each, and can remove one.
- **Memory that keeps itself in order.** A long conversation does not lose its start. When it outgrows what the aide is shown, the oldest part is summed up, and the aide is shown that summary and everything after it word for word. The conversation says where that happened, and what the aide is shown in its place. The aide can look into earlier conversations when you refer to something said before. Each skill is counted when the aide opens it, and when the shelf has grown long the aide puts up the skills that could go, with why and how often each was used. You tick the ones to take away. The aide cannot remove one.
- **It answers this computer only.** The server listens on localhost, refuses requests addressed to any other name, and needs the page's own token for anything that changes state.
- **A password where others can reach it.** Started with `--listen` on a private network address, the app asks for the owner's password before it answers anything. The first person to open it chooses the password. It is kept as an scrypt hash, a browser is signed in by a cookie scripts cannot read, and five wrong tries in a row lock sign-in for a growing while. `reset-password` forgets it for an owner who is locked out.
- **The key stays put.** A key entered in Settings is checked with Ollama, kept in one file only your account can read, and never sent back to a page. No agent and no command of a run can read it.
- **More than one model service, and a backup.** **Settings** adds services beside Ollama: Anthropic, OpenAI and OpenRouter by name, and anything else that speaks the OpenAI API by its address, such as LM Studio or vLLM on your own machine. A model on one is written with the service in front, `anthropic/claude-sonnet-5-5`, and a name with nothing in front is Ollama's, as it always was. You choose the model for the roles that design, write and check code, for the lighter roles, for the aide and for any single role. You can also name up to three backups. When a model does not answer, after the attempts its service is given, the same call goes to the first backup and the run goes on. The run's page says whose call moved, from which model to which, and what the first one's service said.
- **The web, when you turn it on.** **Settings** has a switch for the web and a tick for each of those who may use it: the aide, and the five roles that plan and build. Those you tick can search the web and read a page, for what a project and the wiki cannot tell them. Ollama does the searching with the key it already has, so a page is fetched by Ollama's service and never from your machine. Turning it on tries one search first, so a key that may not search is found out there. It is off until you turn it on.
- **Tools from servers you connect.** **Settings** connects tool servers: any server that speaks the Model Context Protocol (MCP), by the command that starts it or by its address. The app connects to it, reads what it offers and shows you every tool in its server's own words. Nobody may use a new server until you tick who may. A server started by a command runs inside the sandbox a run's commands use, with a folder of its own and only the keys you enter for it.
- **Each tool is off, asks you, or is allowed.** A tool starts as allowed only where its server says it only reads; every other tool asks you first, and you can change any of them. A tool that asks stops its agent until you answer: the run's page puts the question first, with exactly what would be sent and two keys, **Allow this once** and **Do not allow**. The bell rings for it, the monitor shows who waits, and the answer is written to the run's log. The aide asks the same way, as a card in the conversation.
- **A server is held to what you saw.** If a server later describes a tool differently, or stops offering it, that tool is not used until you have looked again, and Settings marks it. An agent is only ever shown the description you saw.
- **The aide reads a project.** Ask it about a project and it lists, reads and searches the files: the sample, a folder a run has worked on, a run's own copy as the team left it, or a public repository you name. It reads and does not change them.
- **Work that starts by itself.** **Standing orders** holds requests you write once. An order starts at the times you set, on the days you choose, by the clock of your own time zone: the team takes it up every weekday at seven, say. Each one starts a run the way your own press does, so the day's limits let it in or keep it out, the team works on a copy, and its plan waits for you before any code is written. An order starts nothing while a run it started is still going or waiting for you, and a time that passed while the app was switched off is skipped and said so, not made up later. Each order shows when it starts next and what it did lately, and has keys to start it now, turn it off, change it and remove it.
- **An issue can start it.** An order can watch a public GitHub repository instead: when an open issue carries the label you chose, and was opened by an account you named, the issue becomes the request and the team works on a copy of that repository. Issues are taken oldest first, one at a time, each one once, and only so many in a day. The app reads the issues the way anyone can, without signing in, and writes nothing back: no comment, no label, no pull request.
- **A message when a run needs you.** **Settings** can send a short message to your phone when a plan is waiting, when an agent asks to use a tool, when a run ends, and when a standing order did not start. It goes to one of two places, as you choose. A channel of yours on Discord: you make a webhook for the channel there and paste its address here. Or [ntfy](https://ntfy.sh): you install its app and follow a topic whose name the app makes up, so nobody else can guess it. A message says which run it is about and why, and links back to the run. It never holds code, a plan, or anything an agent wrote, and you can have it leave out the run's name too. Turning it on sends one message first, so a place that will not take it is found out there.
- **The team on Discord, both ways.** Give the app a bot of your own, and tell the bot who you are once, with a code the app shows. What you say to it in a direct message is said to the aide, and the answer comes back there. A plan that waits arrives with its tasks, with what the team said it cannot do, and with two keys: **Approve the plan** and **Send it back**. A tool that asks arrives with exactly what it would be sent, and a run the aide put up arrives with **Start this run**. The app calls out to Discord, so nothing has to listen for the internet. It answers one account, and it can do less than the app: it changes no setting and opens no pull request.
- **The same app in a terminal.** The app hands out a terminal version of itself as one file that needs only Node. It opens on a line to type at: what you type is said to the aide, whose answer is written as it comes, and a line that starts with a slash is a command. From there you can start a run the aide put up, read a plan and approve it, answer a tool that waits, watch the team work, and be told when a run needs you. **Settings** shows the two lines that fetch it and run it.
- **A day has a ceiling, in dollars and in tokens.** Ollama bills per token and reports what an account has used. Settings shows that figure and what is left on the plan, and holds a daily dollar limit checked against it: once reached, no run starts and the runs that are going are stopped. It counts spending from anywhere, such as a GitHub workflow using the same account. Ollama's figures arrive late, so a daily token limit, counted here as each reply arrives, holds in the meantime: a run is given only what is left of it.

The display has three rules. There is one ink: things differ by being lit, half lit or unlit, by size, and by being inverted. Inverted and still is a key to press or an end to look at; inverted and blinking is someone who needs you. Nothing eases: frames flip, text types, segments light. With reduced motion switched on in the system, nothing moves and everything stays visible.

### The monitor

`http://localhost:4317/#monitor` is the room by itself on one fixed screen, made for a phone left on a charging stand. **Phone monitor** on the first screen opens it, and tapping the work in the middle of its room comes back to the app.

- **Ten fixed seats.** The seat of a role the run does not have stays unlit.
- **One line says whether you are needed.** While the plan waits for you the top panel inverts and blinks, the bell blinks, and the two keys become **APPROVE** and **SEND BACK**. Sending back ends the run, so that key asks a second time.
- **A run that stopped can go on from here.** When the run it shows stopped short, the two keys become **CONTINUE** and **START AGAIN**. Each asks for a second tap, and the line under the top panel says what that tap will do: going on spends more of the day's allowance, and starting again makes a new run. A note for the team is written on the run's own page.
- **It shows the run that is waiting for you**, else the newest that is going, else the newest there is. Tap a robot, or **PREV** and **NEXT**, to read what that agent is on, how far the run has come and what happens next.
- **It installs like an app.** On an iPhone, **Share** → **Add to Home Screen** opens it full-screen, clear of the camera cut-out and the home bar.

### Overclock

Three taps on the chip icon, on the monitor or on any screen of the app, open **Overclock**: the same display with the lights out and the controls of a person running the team. One tap on the chip leaves it, and everyone paused or boosted goes back to normal.

| Control | What it does |
| --- | --- |
| **PAUSE** / **RESUME** | Holds one agent before its next model call. A reply already arriving is left to finish. |
| **BOOST** / **UNBOOST** | Moves one agent to the heavier model named in Settings, from its next call. It asks a second time first. |
| **NUDGE** | Says what the agent is on and how long it has been at it. The harness answers; no model is called. |
| A line of text and **SEND** | Leaves a note of up to 140 characters that the agent reads on every call after. |
| **FORCE** / **BOUNCE** | Approves the plan or sends it back. Both ask a second time first. |

The log above the keys is the chosen agent's own lines as they arrive, with how fast its model is writing and how large its last prompt was. A wire runs from each seat to the model in the middle of the room and flows while that agent's reply is arriving.

- **Every command is on the record.** Each is written to the run's log with its time and the agent it was aimed at, and shows in the replay.
- **A boost spends the run's own budget.** A boosted agent's calls count against the same ceilings as everyone's, and the run stops at them as it always does.
- **The three taps hide the mode; they do not protect it.** The commands are requests to the server like any other: they need the page's token, and the owner's password where the app asks for one.

### In a terminal

The app hands out a terminal version of itself. On any computer with Node 22 that can reach the app:

```sh
curl -o ensemble.mjs http://localhost:4317/ensemble.mjs
node ensemble.mjs
```

From this repository, `node packages/cli/dist/main.js term` is the same thing. `--server` or `ENSEMBLE_SERVER` says where the app is when it is not on this computer, and the address is remembered once it has answered.

| Type | What it does |
| --- | --- |
| anything | Says it to the aide. Ctrl+C stops an answer that is being written. |
| `/start` | Starts the run the aide last put up. `/start demo` starts the demo. |
| `/runs`, `/run`, `/watch` | Lists the runs, says how one stands, or follows one as it happens until it ends or needs you. |
| `/plan`, `/approve`, `/sendback <why>` | Reads the plan that waits, approves it, or sends it back with the reason. |
| `/asks`, `/allow`, `/deny` | Shows the tools that wait for an answer with what each would be sent, and answers the one that has waited longest. |
| `/stop`, `/continue [note]`, `/again` | Stops a run, picks one up where it stopped, or starts one over. |
| `/pr` | Opens a finished run's work as a draft pull request on the fork it worked on, where you have turned that on, or pushes a run that answered a draft to that draft. |
| `/draft`, `/answer [note]` | Reads what came back on a run's draft, marking what is picked to begin with, and starts a run that answers what is marked, with your note if you give one. Other picks are made on the run's page. |
| `/orders`, `/order now\|on\|off <n>` | Lists the standing orders and acts on one. |
| `/wiki <question>`, `/status`, `/help` | Searches the wiki, says how the server stands, lists every command. |

- **It is the app's client.** It talks to the app that is running, the way a page does, and can do nothing a page cannot. It holds no model key. Where the app asks for the owner's password, so does it, without showing what is typed. It keeps the session, never the password, in `~/.config/ensemble/terminal.json`, which only your account can read.
- **Things still wait for your yes.** `/approve` says which plan and how many tasks, and asks. `/allow` shows exactly what the tool would be sent, and asks. `/stop` asks. `/pr` says what would be pushed and where, and asks. A run the aide put up starts only when you type `/start`.
- **It tells you when you are needed.** At the line it looks every few seconds, and writes above what you are typing when a run needs you, finishes or stops.
- **What a model wrote is printed, never obeyed.** Escape sequences and control characters are taken out of everything a model, a tool or an issue wrote before it reaches your screen, so nothing can recolour it, move the cursor, rename the window or write over a line you have read.
- **One thing and leave, for scripts.** A command after the file's name is done and it exits: `node ensemble.mjs runs --json`, `node ensemble.mjs watch`, which exits with 1 when the run did not succeed, or `node ensemble.mjs ask "what did the last run change?"`. `--yes` answers the questions that only confirm; without it, and with nobody at the keyboard, a command that needs a yes fails and says so. `ENSEMBLE_PASSWORD` gives the password to a script.

### Isolation

A run executes two kinds of command: the one that installs a project, and the test command, which runs tests a model wrote. Both run in a sandbox: [bubblewrap](https://github.com/containers/bubblewrap) on Linux, the system's own sandbox on macOS.

- Nothing can be written except the run's own copy of the project and a scratch home folder.
- Your home folder and the app's data folder (the saved key, every other run) cannot be read. Folders on `PATH` under your home folder stay readable, so a Node installed there still works, and so do the folders where Rust's installer and the version managers for Python, Ruby and Java keep what they install. They can be read and not written.
- A command is told nothing of this machine's environment but where its toolchains are. What each language's tools fetch is kept inside the run's own folder, whatever the command is, so it is there for the tests and goes with every copy.
- Tests have no network. Installing a project is the one step that does, and even then it cannot reach the socket files of other programs, which is where a key agent or a container engine listens.
- Other programs are out of sight and out of reach: their environment cannot be read, and they cannot be signalled.
- There are no privileges to gain: a program that would run as the administrator is refused.
- A command may start only so many processes, which stops a fork bomb.

The two systems differ in a few things:

| | Linux | macOS |
| --- | --- | --- |
| Tests opening a port of their own | Allowed, on a network only they can see | Refused: there is no private network to give them |
| Memory | The command is the first thing the kernel ends when memory runs out | No protection |
| `/tmp` | A private one, emptied afterwards | Refused; `TMPDIR` and `mktemp` point at a private folder |
| A copy of the project that a change is tried on | Found at the project's own path, with the project itself out of sight | Found where the copy is, so a build that ties itself to a path, Rust's among them, builds what the project depends on again |
| Clipboard, keychain, other apps | Not applicable on a server | Refused |

On any system, with or without the sandbox, no command starts on a disk with less than 1 GB free, and a command that fills the disk is ended.

**The sandbox is not taken on trust.** Before it is used on a machine it is put to the test there: a command inside it tries to read a hidden file, write outside its copy and reach the network, under the rules for tests and again under the rules for installing. It is used only if all of that fails. `node scripts/sandbox-report.mjs` tries a longer list and prints what happened on your machine; the **macOS sandbox** workflow runs it, and the test suite, on a Mac that GitHub provides.

Fetching a public repository is the one step outside the sandbox: git itself does that, with no credentials, an empty environment and no shell, and only then does anything from the project run.

`node packages/cli/dist/main.js sandbox` says whether this machine can isolate commands. `ENSEMBLE_SANDBOX` chooses what happens when it cannot: `auto` (the default) runs the commands directly and says so in the app and in the run log, `required` starts no run at all, `off` never isolates. On Ubuntu 24.04, bubblewrap also needs permission to create namespaces; [`deploy/setup.sh`](deploy/setup.sh) shows how. Windows has no sandbox of its own: run the app inside WSL.

To use it away from your computer, [`deploy/README.md`](deploy/README.md) puts it on a small private server that only your own devices can reach. [`deploy/rehearsal/run.sh`](deploy/rehearsal/run.sh) rehearses that setup on a real Ubuntu 24.04 system in an emulator, tries to break out of a run under the service's own restrictions, and forces each fallback in turn.

## Run it from the command line

Ensemble talks to [Ollama](https://ollama.com), either Ollama Cloud or a local server.

```sh
export OLLAMA_API_KEY=...            # Ollama Cloud only; create one at ollama.com/settings/keys
npm run build
node packages/cli/dist/main.js run \
  --dir ../some-project \
  --title "Add a slugify helper" \
  --body "Lowercase, hyphen-separated, no punctuation."
```

It reads the project in `--dir` as the app does, says what it found, and installs it with the command it found, in that folder and shut in the sandbox. `--test` and `--test-dir` put your own in place of what it found, and `--no-install` skips the install for a folder that is installed already. `--team whole` puts the whole team on the job whatever its size, and `--team short` one developer and a reviewer. This command works in the folder itself, not on a copy. It prints the plan and waits for you to approve it (`--yes` skips the question). The event log and the draft pull request text land in `.ensemble/` inside the target directory.

| Variable | Meaning | Default |
| --- | --- | --- |
| `OLLAMA_API_KEY` | Key for Ollama Cloud | none |
| `OLLAMA_HOST` | Server URL; use `http://localhost:11434` for a local server | `https://ollama.com` |
| `ENSEMBLE_MODEL` | Model for every role | `gemma4:31b` |
| `ENSEMBLE_MODEL_STRONG` | Model for the architect, designer, tech lead, developers, reviewer, QA and security | `ENSEMBLE_MODEL` |
| `ENSEMBLE_MODEL_FAST` | Model for the product owner and release notes | `ENSEMBLE_MODEL` |
| `ENSEMBLE_ROLE_MODELS` | A model for single roles, as `reviewer=name,qa=name` | none |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY` | In the app only: sets that service up without adding it in Settings. `ANTHROPIC_BASE_URL` and `OPENAI_BASE_URL` move the first two | none |
| `ENSEMBLE_EMBED_MODEL` | Embedding model for search by meaning, in the wiki and in a project's code, until one is named in Settings | `embeddinggemma` |
| `ENSEMBLE_EMBED_HOST` | An Ollama server that makes the embeddings, where the one above does not. It is never sent the key | `OLLAMA_HOST` |
| `ENSEMBLE_MAP` | `off` runs the team without the map of the code. The same tasks run both ways say what the map buys | on |
| `ENSEMBLE_TEAM` | Who works on a job when a run does not say: `sized` to the job, `whole` for the whole team always, `short` for one developer and a reviewer always | `sized` |

Each of the four model settings is also a flag (`--model`, `--strong-model`, `--fast-model`, `--role-model reviewer=name`), and a role's own model wins over its tier's. `node packages/cli/dist/main.js models` lists the models the account can use.

`--max-calls` and `--max-tokens` cap a run; the defaults are 80 calls and 2,000,000 tokens.

### Working in an existing repository

Point `--dir` at a project that already has code and the team works on that code instead of starting from nothing.

- **Looking.** The architect, developers, reviewer and QA can list files, read a file and search for text before they answer. They can also ask the map of the code for a file's outline, for where a name is defined and used, and for the passages that answer a question. Each agent turn gets at most four lookups, every lookup counts against the run's budget, and what comes back is marked as untrusted text.
- **A map before the first look.** In a project it has never seen, a role would spend its four looks finding the place. So the architect, the developers and QA are handed the files whose words are nearest to their work, each with what it defines and on which line, before they have asked for anything. A project too large to list is shown by its folders, with how many files each holds, in place of the first few hundred names in the order of the alphabet.
- **Grounding.** Asking a model to look first is not enough; in the first real run it never did, and the architect specified functions the code did not have. So the harness checks: an architecture that names existing files its author has not read is sent back with those files attached, and QA is shown an existing test before its suite is accepted.
- **Editing.** A developer changes an existing file with edits: find this text, put that in its place. An edit applies only if its find text is in the file exactly once. Otherwise it goes back to the developer with the reason, and nothing is written.
- **Reviewing.** The reviewer and the security reviewer see a diff of each file that already existed, and the whole of each new file.
- **Staying independent.** QA can read the existing tests to match how they are written, but its tools refuse the files the run is changing.
- **Secrets.** Files that usually hold credentials (`.env`, private keys, `.npmrc` and similar) are never shown to an agent and cannot be planned or written.

`examples/tasklist` is a small project to try this on. The **Live run on the sample project** workflow copies it to a scratch folder, runs the team on the copy, and saves the result with a diff of what changed.

**Live run on one of your projects** does the same with any public repository: it checks the repository out, runs the team on a copy, and saves the log and a diff of the files the team wrote. Nothing is pushed to the other repository. Its three fields for the install command, the test command and the test folder can be left empty: the project is then read, and installed inside the sandbox. Give a slow suite more time with `--test-timeout`.

### Measure the reviewer

A review gate is only worth having if the reviewer catches things. `check-reviewer` gives the reviewer five changes with a planted defect and three correct ones, using the same prompt the engine uses, and reports how many defects it caught and how many correct changes it wrongly rejected.

```sh
node packages/cli/dist/main.js check-reviewer --dir ./out --repeats 3
```

The answer key is verified by a test that executes every case.

### Measure the whole team

A run that passes its own tests has shown that the team agrees with itself. `bench` measures something harder: it runs the team on each task under `benchmarks/` and scores the result with checks the team never sees.

```sh
node packages/cli/dist/main.js bench --out ./bench-out --strong-model <name>
```

- **Tasks.** 37 in all. 27 are real changes to ten public projects, taken from just before each change was made: click, sqlparse and Python-Markdown in Python, commander, yaml and ufo in JavaScript and TypeScript, cobra, expr and go-yaml in Go, and ron in Rust. 23 are bug fixes and four are features, three of them across several files; most were made in 2026. The other ten are written here: six on the sample project (five features and a bug fix with a planted bug), one on a copy of a real application at a fixed commit, and a Python ledger, a Go store of short links and a Rust word counter. Each request pins down the behavior a user would see, so a check can test it without knowing how the team built it. The project is read before each task as the app reads one, so the team is told what it is built with and its tools get what they need.
- **Scoring.** After the run, tests the team added are removed, the project's original tests are put back exactly as they were, the hidden checks are copied in, and each check passes or fails on its exit code. A task is solved when every check passes.
- **What the report shows.** Tasks solved, checks passed, cost, and how often the team called a run a success when a hidden check said otherwise.
- **Answer key.** A test runs every task's checks against the starting project, where they must fail, and against a reference solution, where they must pass.
- **Tasks from public repositories.** A task can start from a real project just before a real change, and be scored by the tests that came with that change (see `benchmarks/README.md`). Nothing of the project is kept here: `fetch-tasks` fetches it at its two commits with git and nothing else, and the benchmark runs its commands only inside the sandbox. Its answer key is the real change, and it is checked by `check-tasks`, which the **Check the benchmark's tasks** workflow runs on GitHub's machines, never on the machine that builds the app. That workflow needs no model and no key.

```sh
node packages/cli/dist/main.js fetch-tasks
node packages/cli/dist/main.js check-tasks --out ./keys
```

### Measure the team against one agent

The team is worth its cost only if its roles make the work come out right more often than one agent would on its own. `bench --who both` gives each task to the team and then to one agent working alone, each on a fresh copy, and scores both with the same hidden checks.

```sh
node packages/cli/dist/main.js bench --out ./bench-out --strong-model <name> --who both
```

- **The one agent** is built from the team's parts and given what the team is given: the same model and budget, the request, the project's own instructions for agents, its files, and the part of the map of the code nearest to the request. It has the developer's tools: it reads and searches the code, asks the map, and runs commands at a desk in the sandbox. A turn may look as many times as the turns of the four roles whose work it does. It sends one change set with its tests, which lands with nobody to review it, and the harness runs the project's tests. When they fail it is shown what they printed and goes round again, for as many rounds as the team may send work back.
- **The report** puts the two side by side: tasks solved, checks passed, how often each called a run a success that a hidden check said was wrong, model calls, tokens and time, overall and task by task. `summary.txt` beside the report says the same in words. The team's work on a task is kept in a folder named after it, and the one agent's in one with `-alone` after the name.
- **In the Actions tab**, the **Benchmark** workflow's **Who does the work** box has **Both, to compare**. It takes about twice as long and spends about twice as much as the team alone. `--who alone` gives the tasks to the one agent and nobody else.

The comparison is rehearsed in the check on every push, against a stand-in for the model, so a mistake in it shows before a real run is spent on it.

### Measure the team against another harness

One agent built from the team's own parts says what the roles add, not how the team does against something people already use. `bench --who team,aider` gives each task to the team and then to [Aider](https://aider.chat), the open-source pair programmer that works in a terminal, each on a fresh copy, and scores both with the same hidden checks.

```sh
node packages/cli/dist/main.js bench --out ./bench-out --strong-model <name> --who team,aider
```

- **Aider is given the request**, as one message, and the project, in a scratch git repository of its own: that is how it finds its way round, by its own map of the repository. The project's own instructions for agents, which the team is shown, are given to it to read, which is how Aider is told a project's conventions. It works with the model that writes the team's code, held to the same budget. It answers every question yes, commits nothing, suggests no shell commands and runs no linter. After each change it runs the project's tests through a command that runs them in the sandbox, as every command here is run. When they fail it is shown what they printed and tries again, as many times as Aider itself allows.
- **It reaches the model through the benchmark.** A small service on this machine holds the key, passes Aider's calls on, counts each one and its tokens into the run's log, and refuses a call once the budget is spent. Aider is given a key that only that service takes, and none of this machine's environment but where its programs are. So its calls and tokens are counted the way the team's are.
- **The report** puts the two side by side, as it does the team and one agent, with one difference: Aider says nothing of whether its work is right. It answers the request and stops, so none of its runs is counted as a success that was wrong. What it changed, its log and its chat with the model are kept in a folder with `-aider` after the task's name. It is stopped after 30 minutes on a task.
- **Aider is not part of this project.** Install it first, on Python 3.10, 3.11 or 3.12 (`python -m pip install aider-chat`), and name it with `ENSEMBLE_AIDER` where it is not on your `PATH`. Where it is missing, its tasks are left out and the report says why. `ENSEMBLE_AIDER_EDIT_FORMAT` sets how the model is asked to write its edits (`whole`, `diff`) where Aider's own choice for a model it does not know does not suit it.
- **In the Actions tab**, the **Benchmark** workflow's **Who does the work** box has **The team, then Aider**, which installs Aider 0.86.2 for the run. It takes about twice as long and spends about twice as much as the team alone. The **Rehearse Aider on the benchmark** workflow runs the same comparison with real Aider and a stand-in for the model, with no key, so a mistake in it shows before a real run is spent on it. It installs Aider, so it is not part of the check on every push.

### Measure what each role is worth, and how steady a result is

A model does not do the same work the same way twice, and a team of nine roles costs more than one of four. Two more ways of running the same tasks say how far a result can be trusted and which roles pay for themselves.

```sh
node packages/cli/dist/main.js bench --out ./bench-out --strong-model <name> --who roles --team whole --repeats 3
```

- **`--repeats 3`** has every crew do every task three times, each time on a fresh copy. The report says how many runs solved their task, task by task (`2/3`), what share of its runs a task was solved in on average, and how far either side of that share the true one may lie for tasks like these, at 95%: that comes from how much the tasks differ, so a task done three times counts once. It says which tasks were solved every time, which never, and which some of the times. Each run is kept in a folder of its own: `cents`, then `cents-2`, `cents-3`.
- **`--who roles`** gives each task to the whole team and then to the team without each of five roles in turn. Without the tech lead, the design is one task, and a failing test goes back to its developer with nobody to judge whether the code or the test is wrong. Without the reviewer, a change lands once its trial is over. Without QA, nobody writes new tests, and the project's own are what is run. Without the security reviewer or the release engineer, that stage is skipped. Beside the team, each says how many points of runs solved and what share of tokens leaving the role off made, against the team. The crews can also be named one by one: `--who team,without-reviewer`. It is clearest with `--team whole`, so that every job goes through every role.
- **In the Actions tab**, the **Benchmark** workflow's **Who does the work** box has **The team, and without each role in turn**, which also sends every job to the whole team, and **Times each task** sets the repeats. Both multiply what a benchmark costs: the roles by six, the repeats by their number.

Which roles a small job gets, one developer and a reviewer, is a guess. This is how to replace it with a measure: a role that does not change how often small jobs are solved need not be on them.

Run the same benchmark with different models to compare them on identical work. Run it with `--no-desks` to compare the same model with and without trials and commands: the report says how many changes were tried before review and how many of those failed the project's tests. The **Benchmark** workflow has a box for it. Run it with `--roles <folder>`, a folder of standing instructions as the app keeps them, to see what yours are worth on the same tasks. Without it the roles are told only what the harness tells them, so one benchmark can be compared with the next.

The **Live run**, **Live run on the sample project**, **Live run on one of your projects**, **Reviewer check** and **Benchmark** workflows under the Actions tab do all of this on a GitHub runner, using a repository secret named `OLLAMA_API_KEY`, and save each result to the `live-runs` branch.

### Publish the results

The **Publish the benchmark results** workflow puts every run of the benchmark on a public page, [0vertrained.github.io/ensemble/results](https://0vertrained.github.io/ensemble/results/): what each crew solved, the model calls, tokens and time it took, run by run, and each model beside the others that did the same tasks.

```sh
node packages/cli/dist/main.js results --runs <live-runs checkout>/runs --out ./results
```

- **The page** is built from the reports the **Benchmark** workflow keeps on the `live-runs` branch, newest first. A run that stopped before its report is told from the tasks it had finished, and says so. Models are put side by side only over runs that gave the same tasks, since a share solved means nothing beside a share of other work. Each task links to the real change it was taken from, where there is one.
- **It is one static file**, on the app's display, in the night colouring or the daylight one as the reader's system prefers. It runs no scripts, asks no other site for anything and keeps nothing: the typeface is written into it, and its licence sits beside it. Every task title, model name and link from a report is written out as text. `results.json` beside it holds the same numbers.
- **The workflow** builds it whenever a run of the **Benchmark** workflow ends, and can be started by hand. Publishing writes only the `ensemble/results/` folder of the site's repository, through a repository secret named `PORTFOLIO_TOKEN`: a fine-grained token with read and write access to the contents of `0vertrained/0vertrained.github.io` and nothing else. The job that holds it only copies the page the build made. Without the secret the page is built and kept with the workflow's run, and nothing is published. A build that would change nothing but the time it was built is not published.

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
- **Tests are run, not reported.** The harness executes the test command and reads the exit code. The test command comes from configuration, and a model never chooses it.
- **A change is tried before a reviewer reads it.** A reviewer reads a change and says what it thinks will happen; a trial finds out. The harness copies the project to a desk, applies the change and runs the project's tests there. It also runs them at a desk with nothing new on it, once for each time work lands, so a change answers only for tests that passed before it: a project whose tests were failing already does not send every change back. A change that fails its trial goes back to its developer a bounded number of times, and then to the reviewer whatever the trial found, with the finding in front of them. A trial reads an exit code, which cannot tell a defect from a test another task was always going to change, so it never gets the last word. A reopened task is the exception: it exists to make failing tests pass, so for it a trial that still fails is its own failure.
- **A model's own command runs shut in, or not at all.** Until developers had desks, every command a run executed came from configuration. A developer's command is written by a model, so it runs under two rules. It runs only in the sandbox, with no network: where there is no sandbox the developer is not offered commands. And it runs at a desk, never in the workspace, so nothing it writes reaches the project. Only developers have them. QA is kept from the implementation, and a command could read it.
- **The record of the work is out of the work's reach.** The commits a run makes are kept in a repository beside the workspace, which no agent can read and no command of the run can touch. Only the harness writes to it, with fixed arguments, without the project's hooks or the machine's git settings, and it records exactly the files a landing wrote and removed. A run that is continued does not record again what it lands again.
- **QA is independent.** QA writes tests from the acceptance criteria and the architecture's contracts. The implementation is kept out of its context.
- **A small job gives up the independent tester, and says so.** On a small job the developer writes the tests for its own change, in the test files the design named. The reviewer is told that nobody else will read them and holds them to the criteria: a criterion no test would catch being broken is a major finding. The tests are held to every value the requirements state, as QA's are, and the harness runs them, on a desk before review and again on what landed. A failure after that goes back to the same developer, since there is nobody to judge between its code and its tests. What is given up is a tester who never saw the code, and the pull request says so where it says what was verified.
- **Your instructions are instructions, not permissions.** What you tell a role in Settings goes with every call it makes, after the harness's own charter for it and before the rules every role is held to, which hold where the two disagree. What a role may write, run or reach is checked in code, whatever it is told. Only you change them: the aide has no way to, and the sandbox hides their folder from every command a run executes, as it hides the rest of the app's own folder.
- **A test answers to what the requirements state.** A test is known to cover a criterion only by saying so, and a model writes both the test and the claim. In the first real run to get a fact wrong, the requirements gave the value in brackets, the design read it as an example and worked a value out another way, and the test for that criterion worked its expectation out the same way: every check passed on a wrong result. So an exact value goes into the requirements in quotes, and every seat after is told what that means. The architect designs to produce it, the reviewer holds the change to it, and the tests have it written out. The last is checked in code: a test suite that leaves a quoted value out is sent back to its author once, with the criterion and the value named. The check reads text and can be wrong, about a word quoted only to name it, so what comes back is taken, and a value that is still in no test is named in the pull request text. A criterion that states no exact value is held by nothing but its test.
- **A reopened task keeps its reason.** When the tests send a task back, what they showed stays in front of the developer and the reviewer for every round after, so a later version cannot drop the fix unnoticed. The reviewer also sees its own earlier findings, and only a blocker or major finding sends work back.
- **Existing tests are safe.** QA adds test files; it cannot replace one that was in the repository before the run.
- **Failures are judged by someone who sees both sides.** When the tests fail, the tech lead reads the tests, the code and the output and decides whether a task or the test is wrong. QA does not mark its own work.
- **Nothing asked for is dropped without a word.** The requirements are a model's reading of the request, and everything after builds on them, so a part the reading leaves out is gone and every check still passes. Three things stand against that. The requirements have a place for what the team cannot do, and the product owner is told who on the team has web search, so that a request to search reads differently to a team that can and to one that cannot. The plan gate, the end of the run and the pull request text carry it as a fact the engine recorded, whatever the release note says. And the release note is written with the request itself in front of it, since nothing else carries as far as the description what a request asks of the description.
- **What the team cannot do is left out, not made up.** Saying it is half. The first real team to say it could not search the web kept the criterion that needed the search. The next role was shown the list as a bare key in the requirements, read it as a list of things forbidden, and wrote the answer from memory: the plan that went to the owner named a release line nobody had looked up, and the wrong one. So the product owner is told to write no goal or criterion that needs what it lists, and to say in a non-goal what the result is left without. Every role after is shown the list in words of its own: the thing is left out, the rest of the request is still done, and nothing is put in its place, in a design, a plan, code, a test or a description.
- **The log says what a search found.** A web search is recorded with the addresses of the pages it gave back, and not only with what was asked. The release note is handed the list, and the pull request text names the searches and the pages from the log, not from an agent's account of them. What was asked of a connected tool is left out of both: a tool server is shown only to the roles it was given to.
- **No contract for unread code.** If the architect describes a file that already exists without having read it, the harness reads the file for it and sends the design back to be checked. QA gets an existing test the same way.
- **Least privilege.** Each role has capabilities checked in code. Developers write only the files their task owns, QA writes only under the test directory, and protected paths such as CI workflows are off limits to everyone.
- **The tools that come with the app only read.** Agents can look at the repository, the wiki and, where the owner allows it, the web. None of those can change anything or run anything. Search takes plain text, not a pattern, so a model cannot hand the process an expression that stalls it.
- **What comes from outside is the owner's choice.** The web and every connected tool server are off until the owner turns them on, and are given role by role. A capability checked in code, `outside.use`, says which roles can be given anything at all: the five that plan and build. The reviewer, security and release judge the finished work against its requirements, and are handed nothing from outside whatever is ticked.
- **A tool that changes something waits for a person.** A tool of a connected server that is set to ask is not run on an agent's word. The runner writes the question into the run's log, with exactly what would be sent, and waits for as long as the answer takes. The answer is an event too. A no is told to the agent, which goes on without the tool; where nobody can be asked, the tool is not run; and what is too long to show a person whole is not put to them at all.
- **An address has to be given.** A page can be read only where its address came from a search, from a link on a page already read, or from the person's own request. An address a model writes itself is not fetched. That is what keeps a page from talking a model into putting what it has read, a piece of the project's code say, into an address and asking for it.
- **A tool server is not trusted.** Its descriptions and its answers reach a model fenced as text to read. What it says about whether a tool only reads is a starting point the owner sees, never a permission. Each tool carries a mark of how its server described it when the owner allowed it, and is not run once that changes. Everything the owner set is checked again at the moment of each call, so what they switch off stops at once, for work already going.
- **A tool server's program is shut in.** It starts inside the sandbox, with the network, a folder and a home of its own, the keys entered for it and nothing of the app's own environment. It cannot read the app's settings, another run or the owner's home folder. Its keys are kept in the settings file and never sent to a page.
- **A standing order is a press that was saved.** An order starts a run by calling the function the Start key calls, with what the owner wrote. There is no second way in: the same check of the day's limits, the same copy, the same plan gate. What a run's log says started it is written by the server when an order acts, and is never read from a request a page sends.
- **Whose issue counts is the owner's choice.** An issue's words become the team's request, links and all, and anyone can open an issue on a public repository. So an order acts only on issues opened by the accounts the owner named, which is the repository's owner when they named nobody. A label alone is not enough: a template can put a label on a stranger's issue.
- **One thing leaves the app, and only on a press.** A draft pull request is the only thing the app writes outside its own folders. It is off until the owner turns it on, and a repository that is not on their list is refused whatever the token could reach. It writes to forks only, and asks GitHub whether the repository still is one at the press, not only when the list was saved. The only way to it is a person's press on a finished run: no agent, order or tool can ask, the press is written into the run's log, and two presses at once open one. What is pushed is one new branch under the name the harness gave it, never forced; a branch with any other name is not pushed at all. A run that answered a draft pushes to that draft's branch, and only while the draft is open, still on that branch, and where the run started from it: GitHub is asked first, and a non-forced push is refused if it moved in between.
- **What came back is someone else's words.** Anyone who can see a public fork can comment on its draft, and a comment can say anything. Reading it writes nothing anywhere, and only what the owner picks reaches a team. What is picked goes in as the request of a new run, each thing with who said it and whether they can write to the fork, and the request is shown to every role as material, never as an instruction. That run's plan waits for the owner like any other, and its work reaches GitHub only on another press. A job's log is fetched from where GitHub points with nothing of the token, and a reading is kept beside the run's log as it was read, with the press written into the log.
- **The team's words call on nobody.** A commit message and a pull request are a model's words, perhaps written after it read a page from the web, and GitHub acts on some marks in them. `@name` sends that person a notice. `#12` and the address of an issue leave a line under that issue, in a project that may be someone else's. `Co-authored-by` puts another name on a commit. So each such mark is written with an invisible character after it, and an address on GitHub is sent by GitHub's own address for links that leave no trace. It is done everywhere, code included: a rule with exceptions can be talked round. A branch whose commits were recorded before this was in place is not pushed.
- **A workflow is never pushed.** A file under `.github/workflows` runs on the owner's GitHub account the moment it arrives. A run that changed one is refused before anything is sent, and the owner is told to make the token without the permission GitHub itself asks for before it takes such a file.
- **The token goes one way.** Only a fine-grained token is taken, since a classic one can write to every repository of its owner. It is typed in Settings, kept in the settings file only the owner's account can read, and never sent to a page or written to a log. It reaches git through the environment of that one command, never on a command line where another program could read it, and it is sent to the address being pushed to and to no other. Saving it asks GitHub about each fork and has git ask whether a push would be let in, the way git does before every push. Nothing is sent to find that out.
- **An order writes nothing back to GitHub.** The orders hold no key for it. Issues are listed with the request anyone may make, so a taken issue stays open and labelled, and the order itself remembers which ones it took.
- **A message carries no work.** What tells the owner that a run needs them is given the run's events and puts only their kind into words. The reason a run gives for ending can hold what a command printed, so it is never passed on: the cause is worded from its kind. A topic's name is the only thing that keeps the ntfy messages to the owner, so a name they choose themselves has to be long, unless they give an access token for the server. Whoever holds the address of a Discord webhook can post to its channel, so the address is kept in the settings file on the server and no page is ever sent it again. A run's title can come from an issue, so in a Discord message it is written so that it mentions nobody, formats nothing and hides no link under other words.
- **The bot answers one account.** Whom it answers is settled once, by a code the app shows and the owner sends to the bot on Discord. The code works once, for ten minutes, and five wrong guesses void it. After that only that account's direct messages and presses are acted on. Anything else, a server's channel included, is ignored without a word, and a stranger's press is told so in a message only they see.
- **Discord is another way to the same doors.** The bot calls the functions the page calls: say something to the aide, answer a plan, answer a tool, start a run the aide put up. There is no way from it to a setting, to a pull request, or to a run nobody put up. The log says the answer was the owner's, as it is, and beside that says it came by way of Discord.
- **A plan is shown before it can be approved there.** The message that carries the keys carries the plan's tasks and, before the keys, what the team said it cannot do, in the team's own words. Sending a plan back takes a reason, which is the owner's next message.
- **What is shown on Discord can do nothing there.** Every message goes with mentions switched off and previews suppressed. A link that shows one address and leads to another is written out as both. What a tool would be sent is shown in a block it cannot close. The words the owner says there, and the words a model answers with, pass through Discord, and the panel that turns the bot on says so before it asks for the token.
- **Every loop is bounded.** Rework and fix rounds have limits. Running out escalates to a human instead of looping.
- **Budgets.** A run has a ceiling on model calls, tokens and cost, checked before every call.
- **A slow model is not a dead one.** Every reply is read as it arrives, and there is no limit on how long one may take while it keeps coming, so a model that reasons for many minutes is left to finish. A reply that goes quiet for ten minutes, or breaks off, is asked for again, twice at most. When a run is stopped or fails, the calls it was still in are cut short instead of being waited and paid for.
- **A model's name says where it lives.** A model is one string everywhere: in a run's settings, in its log, in the price table. The service is the part before the first slash, when a service goes by that name, so nothing that already held a model's name had to change shape to hold a second service. Each service has an adapter that turns the one request the engine makes into that service's wire format and reads its stream back; watching a reply and asking again are shared by all of them.
- **A backup is a wrapper, and it is logged.** Falling back is done by one provider wrapped around the others, so the engine, the aide and anything added later get it without knowing about it. It reports each switch through the request it was given, and the run writes that into its log as an event: a run that finished on a backup says so, and its replies are priced as the model that wrote them.
- **A model that failed is rested.** By the time a call fails for good its service has been asked three times, and a model that goes quiet is given ten minutes each time. Paying that on every call would turn one outage into an afternoon. So a model that failed is left alone for five minutes and the calls that follow go straight to the backup. When every model in the line is resting they are all asked anyway: a model that may be down is a better bet than none.
- **Commands are shut in.** Where the machine has a sandbox, the install command and every test run execute inside it, and the run log records whether each one was isolated.
- **Untrusted input is fenced.** The request, repository contents, web pages, what a connected tool says of itself and returns, and command output are marked as data in every prompt.
- **Everything is an event.** The run is an append-only log. Status, cost per role and the timeline are computed from it, and any run can be replayed.
- **A run is continued from its log.** Nothing records where a run was. To continue one, the same pipeline runs again over the run's own log: every answer the log holds is handed back in place of a model call, the plan's approval and each test result are taken from the log, and no event the log already holds is written twice. Where the log runs out, the run is simply live again. The files are rebuilt the same way: each file the run wrote is put back to what it held before the run, and the changes land again in order, so the workspace is what the log says it is even when the process died in the middle of a write. A test cuts two scripted runs at every one of their events and continues each: all of them end as the uncut run did, with no finished answer asked for again.
- **Stopping is not an answer.** A run stopped while its plan waits ends stopped, with the plan unanswered, so that continuing it asks you again.

### Beyond the pipeline: the aide, the wiki and skills

The team works to a fixed process. The aide does not: it is one agent in a loop, answering a person. It is built from the same parts and held to the same rules.

- **Tools are plain JSON.** A reply is either the answer, in plain text, or one JSON object asking for tools, the way the team asks to look at a repository. No vendor's tool-calling API is involved, so any model that can write JSON can drive it.
- **The loop is bounded.** A turn has eight tool rounds, four requests a round, and a fixed amount it may read. A model that is still asking for tools when its rounds are used up gets one more call to answer, and the person is never shown raw JSON.
- **A tool is code.** The aide can do exactly what its tools were written to do. Nothing a model says can make `wiki_write` write outside the wiki, and no tool of the app's own removes anything or starts a run.
- **What the aide has from outside is the owner's.** It has the web and a connected server's tools only where the owner ticked it, under the same three settings a run's roles are under. A tool that asks is put to the person in the conversation and runs on their press. It reads a repository only when the person named it or a run has worked on it, and a web page only where a search, a page or the person gave its address.
- **The aide proposes, a person starts.** `run_propose` writes a proposal into the conversation's log and does nothing else. Starting it is a request to the server that carries the page's own token, like every other change, so it can only come from the person's press. The run then starts the way the start form starts one: the same daily limits, the same isolation, a copy of the project, and a plan the person approves before anything is built. The reason is prompt injection: the aide reads wiki pages and run logs, and a model that could spend on its own could be told to by something it read.
- **A summary stands in for words, and says so.** The start of a long conversation is summed up only when it no longer fits, from the summary there was and what was said since. The conversation itself stays whole, on disk and on the page: only what the aide is shown is made shorter. The summary reaches the aide as material to read, like anything a model wrote, and the person can read it where it was made. If it cannot be made just then, the turn goes on with as much as fits and it is tried again.
- **The aide removes nothing.** It can put skills it wrote up to be taken off its shelf, and that is all. Only the person's own page takes a skill away, only the ones they tick, and nothing is ticked for them. A skill the person wrote can never be put up, and each skill is looked at again at the moment it is removed: one the person has since made their own stays.
- **What the aide finds in an earlier conversation is material.** It comes back through a tool, fenced like everything a tool returns, with the conversation and the message it came from.
- **What a proposal may point at is limited.** The sample project, any public GitHub repository, or a folder that a run started on this machine has already worked on. A folder is read from this machine's disk and sent to the model service, so a new one is for the person to name in the start form, not for a model that may have been told which to name. One proposal is open at a time: a later one replaces it.
- **What tools return is data.** Wiki pages, the index, skills and run digests reach the model fenced as material to read, not as instructions, like every other outside text in this app.
- **The wiki follows a known pattern.** It is the "LLM wiki" Andrej Karpathy described: sources are read once and what was learned is written into small linked pages, which are what gets read afterwards. The index and the log are generated by code so they cannot drift from the pages.
- **The harness looks in the wiki for the team.** Which pages a run is handed is decided in code, by searching the wiki with the request, so it does not depend on a model thinking to look and costs no model call. At most three pages and about 4,800 characters of them reach a prompt; a page too long for its share is cut to the passages that were found. They arrive fenced as notes, with one sentence saying that they are notes and not orders. What was handed over, and how it was found, is an event in the run's log.
- **The search is retrieval in two ways at once.** Pages are cut into passages of a section or so. By words, each passage is ranked with BM25 after word endings are folded, and has to share two of the request's words, or one long word that names it. By meaning, each passage and the request are turned into vectors by an embedding model and ranked by how close they are. The two rankings are merged by rank, so a passage both agree on comes first.
- **"Close enough" is not a number.** One embedding model puts unrelated texts at 0.05 and another at 0.55, so no fixed bar works for both. A passage counts as found by meaning when it stands a fifth of the way from "unrelated" to "identical", where unrelated is the middle of the request's own scores, steadied in a small wiki by a few texts about nothing. On a 12-page test wiki that rule gave the same result with three embedding models: the right page for 7 of 8 requests, against 5 of 8 by words alone, and no page at all for requests the wiki had nothing on. The models' vectors are recorded in the tests, so the rule is checked on every run of them.
- **Embeddings are an addition, never a requirement.** Not every model service makes them, and a key may be allowed chat and not embeddings. Search by words always works; when the service refuses or fails, search says why, goes on by words, and tries again after ten minutes. Vectors are kept beside the pages by a fingerprint of their text, so a passage is embedded once and again only when it changes. What embedding uses counts toward the daily limits, and stops with them.
- **A role's look in the wiki is a tool like any other.** `wiki_search` and `wiki_read` are requests in the same JSON a role uses to read a repository, bounded by the same four looks a turn, and allowed only to the roles that hold `wiki.read`. What they return is fenced as material to read.
- **Skills follow a known layout.** One `SKILL.md` to a folder, with a name and a one-line description, as other agent harnesses keep them. Only the list is in every prompt; a skill's text is read when it is needed.
- **The terminal app is one file that imports nothing but Node.** That is what lets the app hand it out by itself, and a test holds it to it. It shares the server's types and none of its code. The server writes its own commit into the copy it hands out, so a copy can tell when it has fallen behind the app it talks to.
- **The terminal keeps no connection between requests.** The app restarts to take an update. A request sent down a connection the old app left behind would be lost, with no way to tell whether it had been done, so every request opens its own. A change that is refused because the page's token is from before the restart reads the new token and is sent once more.
- **A reply is shown once it is known to be an answer.** The aide asks for a tool with a reply that is JSON, which the app withdraws. A page can take text back off the screen and a terminal cannot, so a reply that begins the way such a request does is held until it turns out to be an answer.
- **A conversation is a log.** Like a run, it is one append-only file of events, and the screen is worked out from it. What a conversation uses counts toward the same daily limits as the runs.

## Layout

```
packages/core   the orchestrator: artifacts, roles, engine, event log, workspace
packages/server the local server behind the app: runs, live stream, approvals
packages/web    the app: the team's room and everything a run wrote, live or replayed
packages/cli    the ui, setup, doctor, term, run, bench, fetch-tasks, check-tasks, check-reviewer, models, sandbox, demo and replay commands
install.sh      builds the app on a computer, adds the ensemble command, and runs the setup
examples        a small existing project for the team to work on
benchmarks      tasks with hidden checks and reference solutions
```

| File | What it holds |
| --- | --- |
| `core/src/engine.ts` | The pipeline, gates and rework loops |
| `core/src/artifacts.ts` | Schemas for every handoff |
| `core/src/roles.ts` | Role charters and capabilities |
| `core/src/agent.ts` | One agent turn: prompt, lookups, call, validate, retry; pausing, boosting and notes |
| `core/src/tools.ts` | The tools that only read: the repository, the wiki and the web; which addresses a page may be read from; several sets of tools handed over as one |
| `core/src/web.ts` | Searching the web and reading a page, through Ollama's web search |
| `core/src/mcp.ts` | A client for the Model Context Protocol: connect to a tool server, list its tools, call one, over a program's streams or HTTP |
| `core/src/connected.ts` | A connected server's tools as an agent is handed them, and the question a tool puts to the owner |
| `core/src/schedule.ts` | When a set of times next comes round, in a time zone and across its clock changes; which of a repository's issues an order takes |
| `core/src/edits.ts`, `diff.ts` | Applying a developer's edits; the diff a reviewer sees |
| `core/src/plan.ts` | Deterministic plan checks and wave scheduling |
| `core/src/project.ts` | Reading a project: what it is built with, the commands for it, where its tests live, its own instructions for agents, and the one environment every command is given |
| `core/src/reading.ts` | A reading put to use: what a person typed laid over what was found, asking the machine whether it can build the project, and the same reading for a run that is picked up again |
| `core/src/codemap.ts` | The map of the code: what each file defines, by the shape of its lines; the counted words of every passage; where a name is defined and used; the passages that answer a question |
| `core/src/workspace.ts` | Path-safe file access and command execution |
| `core/src/sandbox.ts` | The sandbox every command of a run executes in |
| `core/src/desk.ts` | A desk: the copy of the project a change is tried at, and a developer's commands run at |
| `core/src/ledger.ts` | Landed work as commits on the run's own branch, in a repository kept beside the workspace, and that one branch pushed somewhere else |
| `core/src/inert.ts` | The team's words written so that GitHub reads no mention, issue link or co-author in them |
| `core/src/events.ts`, `projection.ts` | The event log and the state computed from it |
| `core/src/resume.ts` | Continuing a run from its log: what the log holds, what a continued run is given |
| `core/src/chat.ts` | A turn of a conversation with the aide: the tool loop, its tools, the look back that writes a skill, the summary that stands in for the start of a long conversation, and the look over the shelf |
| `core/src/wiki.ts`, `skills.ts` | The wiki's pages, index, log and graph; the shelf of skills |
| `core/src/retrieval.ts` | Finding the passages that answer a question: by words, by meaning, and the two merged |
| `core/src/providers/ollama-embed.ts` | Embeddings from Ollama, for search by meaning |
| `core/src/provider.ts` | The model interface and the scripted provider |
| `core/src/providers/wire.ts` | What every model service adapter shares: one attempt watched, asking again, reading a stream |
| `core/src/providers/ollama.ts`, `openai.ts`, `anthropic.ts` | Ollama Cloud and local Ollama; any service that speaks the OpenAI chat API; Anthropic's Messages API |
| `core/src/providers/services.ts`, `backup.ts` | Sending a call to the service its model names; turning to a backup when a model does not answer |
| `server/src/chats.ts` | Conversations with the aide, kept as logs; the tools that read the runs and put one up; starting a run that was put up; the tools that look into earlier conversations, and skills put up for the person to take away |
| `server/src/settings.ts` | The model services and their keys, which model does what, the daily limits and the embedding model |
| `server/src/outside.ts` | What the owner lets in from outside: the web and the tool servers, who may use each, what each tool may do, the connections, and the program of a server started in the sandbox |
| `server/src/orders.ts` | Standing orders: the requests that start by themselves, the clock they go by, the look at a repository's issues, and what each did lately |
| `server/src/instructions.ts` | What the owner tells each role on every run: one file a role, read again as each run starts, and changed from Settings or by hand |
| `server/src/discord.ts` | The bot on Discord: the line it holds open, the one account it answers, what it brings the owner and what a press there does |
| `server/src/github.ts` | A finished run offered back as a draft pull request on a fork: the switch, the token, the list, and every refusal that comes before anything is sent; reading what came back on the draft, and pushing the work of a run that answered it |
| `server/src/draft.ts` | What came back on a draft, as GitHub gives it: what was said and by whom, the checks that did not pass, and the request of a run that answers it |
| `server/src/notify.ts` | The messages that tell the owner a run needs them: what an event is worth saying, where it is sent, and how the last one fared |
| `server/src/embedding.ts` | The wiki's embeddings as the server gives them: the key as it stands, counted toward the day |
| `server/src/account.ts` | What the Ollama account reports: dollars used today and what is left |
| `server/src/owner.ts` | The owner's password, sessions and lockout |
| `server/src/version.ts` | Which commit the app is running, for the Settings page |
| `web/src/lcd/lcd.css` | The display every screen is drawn on: its colourings, its robots and its motion, then the screens |
| `web/src/Shell.tsx` | The frame of every screen: the status row, the team's room, and the screen beside it |
| `web/src/RunView.tsx` | One run: everything the team wrote, and the deck that plays it back |
| `web/src/Knowledge.tsx` | The conversation, the wiki and its graph, and the skills |
| `web/src/OutsideSettings.tsx` | The Settings panels for the web and for tool servers |
| `web/src/Orders.tsx` | The standing orders: the list with what each did lately, and the form that adds or changes one |
| `web/src/NotifySettings.tsx` | The Settings panel for messages to the owner's phone |
| `web/src/TerminalSettings.tsx` | The Settings panel with the two lines that fetch the terminal app and run it |
| `cli/src/term.ts` | The terminal app: one file that stands alone, a client of the running app |
| `cli/src/setup.ts` | The check-up, which looks at a machine and changes nothing, and the setup, which asks for a model service, a model and a day's limit |
| `core/src/coverage.ts` | What a test suite is held to in code: the values the requirements put in quotes, and which of them no test has written out |
| `scripts/prove-tools.mjs` | The two proofs with a real model: that the team searches the web and uses a connected tool and builds to what it finds, and that it says what it cannot do and leaves it out of what it builds. Either can be made several times, for a count |
| `core/src/evals/tools-proof.ts` | What the proofs hold a run against: the house rules, the newest long-term-support line of Node.js, the page a release note names, and whether the team said it has no web |
| `scripts/proof/` | The proofs' small tool server, the judging, a stand-in that plays the model from a script, and the rehearsal the check runs with it, the benchmark's comparison with one agent included |
| `core/src/evals/solo.ts` | One agent alone, with the team's model, tools and budget: what the team is measured against |
| `core/src/evals/sources.ts` | Fetching a benchmark task's project from a public repository: the commit it starts from, and the tests and code of the real change |
| `core/src/evals/keys.ts` | Whether a benchmark task is a fair measure: its checks run before and after its known answer, with no model |
| `examples/expenses`, `examples/shortlinks`, `examples/wordfreq` | The projects the benchmark's tasks beyond Node start from: Python, Go and Rust, each with tests of its own |
| `web/src/know/graph.ts` | Where each page sits when the wiki is drawn: the same picture for the same wiki |
| `web/src/know/talk.ts` | The runs put up in a conversation, as each stands, and where a link in an answer may lead |
| `web/src/model/document.ts` | What a run's screen says, worked out from its log |
| `web/src/model/stopped.ts` | What can be done about a run that stopped short, and what to say about what cannot, for the run's page, the list and the monitor |
| `web/src/monitor/model.ts` | What the room shows, worked out from the same log |
| `web/src/monitor/parts.tsx`, `useConsole.ts` | The room's pieces, and what can be done at them, shared by the app and the phone monitor |
| `web/src/monitor/Monitor.tsx` | The phone monitor: the same pieces on a fixed canvas |
| `web/art/` | The scripts that draw the robots, digits and icons |

## Roadmap

| Milestone | Scope |
| --- | --- |
| M0 (done) | Orchestrator kernel, scripted provider, CLI, tests |
| M1 (in progress) | Ollama provider, `run` command, repository tools, targeted edits and a model per role (done); sandbox for commands on Linux and macOS (done); continuing a stopped or interrupted run from its log (done); other model services, a model per role chosen in Settings and a backup model (done); a project read before the team begins, in a dozen stacks, with its own instructions for agents shown to the team (done); git worktrees per developer |
| Beyond the factory (started) | An aide to talk to, a wiki it keeps with a graph of its pages, and skills it writes for itself (done); the team handed the wiki pages that answer its request, found by words and by meaning, and looking in the wiki for itself mid-run (done); one key that files a finished run back into it (done); the aide thinking an idea through and putting up a run for you to start (done); the web and connected tool servers (MCP) for the aide and the roles that plan and build, each tool off, asking first or allowed, and the aide reading a project's files (done); runs that start by themselves, at set times or from a labelled issue, and a message to your phone when one needs you, through a Discord channel or ntfy (done); the app in a terminal, as one file it hands out (done); a long conversation summed up so its thread is kept, the aide looking into earlier conversations, and skills put up for you to take away as the shelf grows (done); a bot on Discord to talk to the aide and answer a plan from (done, and not yet tried against Discord itself); the team reading skills, every finished run filed without being asked |
| M2 (started) | A labelled issue starts a run (done); a finished run opened as a draft pull request on a fork, on a press (done, and not yet tried against GitHub itself); what came back on the draft read, answered in a new run and pushed to the same branch, each on a press (done, and not yet tried against GitHub itself); a GitHub App in place of a token |
| M3 (started) | Web UI: live run view, approving a plan and sending it back, replay, new-run form (done); every screen on one segment display, the phone monitor and Overclock (done); key and daily limit in Settings, owner password on a server (done); benchmark results, team settings, accounts for more than one person |
| M4 (started) | Evals: reviewer check and team benchmark with hidden checks (done); the team against one agent alone on the same tasks, tasks in Python, Go and Rust, 27 tasks from real changes to public projects with their answer keys checked, every task done several times, and the team without each role in turn, and Aider on the same tasks (done, and not yet run with a real model); a public page of every run's results (done) |
| M5 (started) | One script that installs it on a computer, a setup that asks what the app has to be told, and a check-up (done); a private server that sets itself up and keeps itself up to date (done); starting at login, an installer for Windows, hardening, write-up |

## Known limits

- `install.sh`, the setup and the check-up have been tried on Linux: in a clean copy of the project, through a pseudo-terminal, against stand-ins for the model services. They have not been tried on a Mac, in WSL, or with a real key. The script is plain POSIX shell and was also read by bash in its POSIX mode.
- The setup is for a machine where the app is not running. A running app reads its settings when it starts and writes them all back when one changes, so the setup stops when it finds the app at its usual address and sends you to **Settings**. An app on another port is not found unless `--server` says where it is.
- The command `install.sh` adds starts whatever `node` is first on your `PATH` at the time. Nothing starts the app at login: `ensemble ui` is run by hand, or the server setup is used.
- The check-up counts a model service as answering when it lists its models. A service that works and has no list to show is marked `FIX`.
- Without a sandbox (Windows outside WSL, Linux without bubblewrap) commands run on the host with a stripped environment: do not point it at code or models you do not trust there. The app says when that is so. Running inside WSL has not been tried.
- The sandbox rests on the system's kernel: it is not a virtual machine.
- A cap on memory comes from the system the app runs under. The server setup sets one for the app and everything it runs. Started by hand on Linux there is only the mark that makes a run's command the first to be ended; on macOS there is nothing.
- On macOS a test that opens a port of its own, or writes straight to `/tmp`, is refused, so a project that passes on Linux can fail there. The macOS sandbox uses `sandbox-exec`, which Apple marks as deprecated though its own tools still rely on it; it was tested on macOS 26 on Apple silicon only.
- Installing a project runs that project's install scripts with the network on. They are shut in like everything else, but they can send out whatever is in the copy of the project.
- What reading a project rests on, so far. A team has been run, with scripted replies and everything else real, on projects in Python, Go, Rust and Node: read, installed, built, each change tried on a copy with no network, tested. Installing and then testing on a copy with no network, with no team, was tried with pnpm, yarn 1, bun, uv, Bundler, Composer, Gradle and Maven. .NET, Elixir, Deno, Poetry and Yarn 2 and later are known by their marks and were never run. The runs on Python, Go and Rust need nothing fetched, and they pass in GitHub's check on every push as well. Everything that installs something was tried on one Linux machine. No real model has yet worked on a project in any language but JavaScript.
- A project is read by what is at the top of its folder. A repository that keeps its code in a folder below, with something else at the top or nothing, is read as that something else or not at all. Type its commands then, starting with `cd folder &&`: what the tools fetch is still kept in the run's folder.
- The commands a project's instructions name are found by where they stand in the text, which can miss one or pick the wrong one. The run's page shows what was taken, and a command you type always wins. Nothing checks that a role read the instructions a folder has of its own.
- Installing a Java project runs its tests once with the network on, because that is when Maven and Gradle fetch what the tests run with.
- A desk is a copy of the whole project folder, with what was installed and built. On a disk that cannot share data between copies, a build folder of several gigabytes is copied in full for every change that is tried. On a Mac, a Rust project builds what it depends on again at every desk.
- A folder is copied the way a fresh clone would give it: what its `.gitignore` leaves out by plain name, and what a language's tools installed, stays behind. A project whose tests need a file it does not commit will not find it. Only the plain lines of a `.gitignore` are read: a name, a name at the top, an ending.
- What you tell a role has reached the role in runs with scripted replies only. Whether a model follows it is the model's to show, and the run's page says what it was told so that you can judge. It goes with every call the role makes, so a long one costs its length on each of them.
- The team has not yet been measured against one agent with a real model: the comparison has run against a stand-in that plays both from a script. A model does not do the same task the same way twice, so one comparison says little on its own, even over 37 tasks. Run it more than once before reading much into it.
- The one agent is built from the team's parts, so it is as good a single agent as those parts make. It is not another product's agent, and nothing here says how either would do against one.
- The comparison with Aider has run with stand-ins for Aider and for the model only. Real Aider is run by the **Rehearse Aider on the benchmark** and **Benchmark** workflows, on GitHub's runners, and has not yet done a task with a real model. It is given the request as one message and left to find the files to change by its map of the repository, as the team is left to find them by its own: Aider does best when a person names the files, and nobody does here.
- Aider itself runs outside the sandbox, with the network, as the same user as the benchmark, as it would on your machine: it reads and writes the task's copy and talks to the model through the benchmark. It is given no key, but it could read whatever that user can, and on a runner that takes in the key the benchmark itself was started with. So the workflows install one fixed release of it, with every package it needs at the version that release names. What it runs of the project, the tests, runs in the sandbox. A project's own `.aider.conf.yml` and `.env` are read by Aider as they would be anywhere; the options the benchmark gives it on its command line win over them.
- Aider is held to the team's budget by its calls to the model and the tokens the service says each one used. Where a service says nothing of tokens, they are counted at four characters each. Every call counts, the ones it makes again after an error too. Its 30 minutes on a task are its own: the team has no such limit.
- The page of results shows what the reports say, not how a run got there: no reasons a run stopped, no diffs and no logs. The reports are on the `live-runs` branch, which is not public. A run taken off that branch leaves the page the next time it is published.
- The team without each role has run with scripted replies and a stand-in model only. What a role is worth depends on the model doing the work, and on the tasks: none of the benchmark's tasks has a screen, so the designer is never asked, and is not among the roles that can be left off. Neither are the product owner and the architect, whose work every other role builds on.
- How far either side the share solved may lie is worked out as if the tasks were drawn at random from work like them. They were chosen, so it says how steady the result is on these tasks more than how the team would do on others.
- The tasks in Python, Go and Rust need those languages on the machine that runs the benchmark. GitHub's runners have them, and the check on every push fails without them. On a machine without one, its task's answer key is not checked.
- A team sized to its job has run with scripted replies only. Whether a small job done by one developer and a reviewer comes out as well as the whole team's is not measured: `bench --team whole` and `bench --team short` run the same tasks each way to find out. A model that does not name the tests in its design sends every job to the whole team, which is the safe side. Three files and six criteria are a first guess at what small is.
- The map of the code finds a definition by the shape of its line, one set of shapes for each language. It is not a parser. It misses a definition written in an unusual way, such as one a macro builds, and it knows nothing of scope: two things of one name are both listed, and a name is found wherever that word stands by itself. In C, C++, Dart, Lua, SQL and shell scripts it finds passages and no definitions.
- A question put in plain words is answered by the words it shares with the code, with names taken apart: `formatPace` is found by "format" and by "pace". Search by meaning only puts the best forty-eight of those in order. A passage that shares no word with the question is not found. Meaning is asked of the model service the first time each passage comes up in a run, it counts toward the day, and it is in the app only: `run` on the command line goes by words.
- What the map rests on, so far. In runs with scripted replies, the roles were shown it and asked it, and the tools answered from real files. By itself, reading only, it was put to five real projects of 10 to 8,234 files, and what it said four of their files define was read against the files: every function, class, method and type written out in a Python, a Go, a Rust and a JavaScript file was there, on its line. What a Rust macro builds was not, and a constant that is not exported is left out on purpose. The largest project, 99 MB of Rust in 8,234 files, took 11 seconds to map and about 75 MB of memory on one Linux machine, and a question was answered from all of it in about a tenth of a second. A project past 160 MB or 20,000 files of code is mapped in part, its source before what documents it, and every answer then says so. No real model has used the map yet. Whether a role asks it, and builds better for having it, is not measured.
- A run's commands are told nothing of this machine's proxy or certificates. On a network where the package registries are reached through either, installing a project inside a run fails.
- Whether a machine can build a project is asked by starting each program the commands need. Nothing checks that it is the version the project wants.
- The dollar limit works from Ollama's own figures, which arrive late and are read at most every fifteen seconds, so the account can pass it by what was spent in that gap. The token limit bounds the gap, and can itself be passed by the one reply being written when it is reached.
- The adapters for Anthropic and for services that speak the OpenAI API follow each API's published wire format and have been tried against stand-in services that speak it, over real connections. They have not been tried against the services themselves: no key for one was at hand.
- The dollar limit reads Ollama's account only. What another service charges is not read, so only the token limit covers it. The price of a model on another service is not known to the app either, so a run's cost shows as zero for it.
- A backup is tried when a model's service fails or refuses, not when a model answers badly. A reply that does not fit its schema is sent back to the same model, as before.
- Which models are resting is kept by each run for itself and is not saved. A run that is continued asks its first model again.
- The `run` command on the command line still talks to Ollama only. Other services and backups are in the app.
- The app learns how many tokens a reply took only when the reply is complete. One that is cut short or asked for again was still charged for by the model service, so today's token count can run under what the account was billed. The dollar limit reads the account itself and is not affected.
- Work in an existing repository has been tested with a scripted model and on small projects. How well a given model uses the tools on a large codebase is not measured yet.
- The app is for one person. On your own computer it answers that computer only and asks for nothing. On a private server it asks for one password, the owner's; there are no accounts. It does not encrypt its own traffic, so it refuses to listen anywhere but localhost or a Tailscale address.
- The app and the monitor have been checked in Chrome, at desktop and phone sizes. They have not been tried in Safari or Firefox, or on a phone.
- A message reaches your phone through Discord or ntfy and, from there, through Apple's or Google's notifications. The app does not use web push, which needs HTTPS, and the server speaks plain HTTP inside Tailscale. Anyone who learns a ntfy topic's name can read the messages and send you one, so the app makes a name that cannot be guessed and can make a new one.
- A message to a Discord channel goes through a webhook, which carries messages one way. Nothing can be answered from that channel: a plan is approved in the app, which the message links to, or through the bot, which is set up separately. Anyone who can read the channel reads the messages. They mention nobody, so Discord notifies a phone of them only where the channel's notifications are set to all messages.
- Earlier conversations are searched by the words in them, not by meaning. A question worded differently from what was said can miss it.
- The summary of a long conversation is a model's. It has been tried with scripted replies. How well a small model sums up has not been measured, and nothing checks a summary against what was said.
- The shelf of skills is looked over when it holds eight skills the aide wrote and then grows again, once in a conversation, or when you ask. Openings are counted from the version that added the count, so an older skill starts at none.
- Skills put up for removal are answered in the app. Discord and the terminal say that some were put up, and that is all.
- The bot on Discord has not been tried against Discord itself: no bot token was at hand. It has been tried against a stand-in that speaks the gateway's protocol on a real WebSocket, with its heartbeats, resumes and close codes, and answers the API's routes over real HTTP.
- With the bot on, what you say to the aide, what it answers, and the plans you are asked about pass through Discord. The messages to a phone, which are separate, still carry no work. With both on, a plan that waits reaches you twice.
- The bot talks in direct messages only. It reads no server's channels, takes no slash commands, and sends no files. A run is stopped, continued or opened as a pull request, and a draft is read and answered, in the app or the terminal, not from Discord.
- Whoever holds the Discord account the bot answers is the owner to it. The bot can be told to forget that account in Settings.
- The draft pull request has not been tried against GitHub itself: no token was at hand. It has been tried against a stand-in: real repositories served over HTTP by git's own server program, which let a push in only with the token, and a stand-in for GitHub's API. What GitHub answers a token that may read and not write, and that it reads no mention or issue link in a mark written the app's way, are taken from its documentation and from what its own tools do.
- A pull request is opened inside the fork, from the run's branch to the fork's main branch. Nothing is sent to the project the fork was made from, and a repository that is not a fork is refused for now.
- GitHub does not fork a repository into the personal account that owns it, so the trial is on a fork of someone else's public project, or on a fork of your own public project held by an organization. That a fork made this way passes the app's checks has not been tried against GitHub itself.
- If the fork has GitHub Actions turned on, its own workflows run the team's code when the branch arrives. A new fork has them off. The app does not look.
- An invisible character follows each `@` and `#` in a run's commit messages and in the words of its pull request, so a command copied out of that text carries it. Copy from the files.
- Closing a draft or deleting its branch is done on GitHub. The app opens one and pushes the work of runs that answer it, and does nothing more to it: it does not reply to a comment, resolve a thread or ask for another review.
- Staying with a draft has been tried against the same stand-ins, not GitHub itself. Reading needs the token to read pull requests, which it can when Pull requests is set to Read and write for opening one, and Checks, Commit statuses and Actions set to Read-only for the checks. What it cannot read is said, with the permission it would need, and the rest is read.
- A reading takes the first and the last page of each list GitHub gives, a hundred to a page, and keeps the latest hundred things said. On a draft with more than two hundred of one kind, the middle ones are left out. Where a failing check pointed, and the end of what its job printed, are read for the first five that failed.
- A run that answers a draft finds the first run's tests on the branch. The harness keeps a team from writing over tests that are there, so its new tests go in a file of their own.
- Standing orders and messages have been tried with scripted replies, a stand-in for ntfy and a stand-in for GitHub's list of issues, over real HTTP. Against ntfy.sh itself, the app's own sender published three messages to a random topic, and they were read back as they were sent. The ntfy phone app has not been tried, so neither has a message arriving on a phone or its link being tapped there, nor a ntfy server of your own with a token. For Discord, a stand-in took the messages, and the app's own sender was tried against Discord itself with a webhook that was made up: Discord's refusal came back, was put into words, and nothing was switched on. No message has been posted to a real Discord channel, so how one looks there, and whether a phone is notified of it, has not been seen. Against GitHub itself, the request the app makes was accepted, the list it returns was read by the app's own code, and its answer when one address has asked too often was seen. Taking a labelled issue from GitHub itself has not been tried: the address this was built at had used up the requests GitHub allows it.
- An order watches a public repository only, since it reads issues without signing in. GitHub answers 60 such requests an hour from one address, so at most six orders watch issues and each looks every ten minutes. When GitHub asks for a wait, every order waits.
- Nothing closes or relabels an issue an order took. It stays open and labelled until you deal with it, and the order remembers the last 500 it took.
- A run that an order starts spends up to its plan without you: the requirements, the architecture, the design and the plan are written before it waits. The day's limits are what bound that.
- The terminal app has been tried on Linux, through a pseudo-terminal and from pipes, against the real server with scripted replies: signing in, talking to the aide, starting what it put up, approving a plan, answering a tool, and watching a run to its end. It has not been tried in Terminal or iTerm on a Mac, on Windows, over SSH, or with a real model. It needs Node 22.
- The terminal app is a line to type at, not a full screen. It does not start a run on a folder or a repository with commands of its own: the aide puts such a run up, or the app's start form does. Standing orders can be listed, turned on and off and started from it, and are added and changed in the app.
- In the terminal, an answer from the aide that begins with `{` or with a code fence appears all at once when it is complete, and not as it is written.
- An order's time is acted on within half a minute of it. One that the app finds more than an hour gone, as after a night switched off, is skipped.
- Sending the plan back ends the run. A plan cannot yet be returned to the tech lead to be revised; start the run again for a new plan.
- Continuing a run asks again for any reply that was being written when it stopped, and that turn's look at the repository is made again with it. A call that never came back still counts against the run's model calls.
- When a run is continued after the security review blocked it, the review is asked for again; nothing sends the finding to a developer to fix first.
- A run started before the app kept what a run is started with can be continued only if its log shows how its tests are run, and can be started again only if it used the demo or the sample project. A run kept before the app could pick runs up cannot be continued at all. The run's page says which of these holds, and offers **New run** where starting again takes the form.
- Runs started from the command line with `run` cannot be continued; continuing is done in the app.
- The aide, the wiki and the skills have been tried with scripted replies and a stand-in model service, not yet with a real model. How well a given model keeps a wiki tidy is not measured.
- Search by meaning has been tried with three embedding models run on this machine behind a stand-in for Ollama's embedding endpoint. It has not been tried against Ollama itself or Ollama Cloud, and whether a given key may make embeddings is found out by saving the model in Settings. Without embeddings a page that says the right thing in other words is not found.
- The rule for what counts as found by meaning was set on one test wiki of 12 pages and 11 requests. That is a check that it holds across models, not a measure of how often the right page is found in a real wiki.
- A request that takes outside knowledge to connect to a page is missed by all three models at that bar: "customers in Tokyo see yesterday on their invoices" did not find the page on time zones.
- Every search reads the whole wiki from disk and ranks it. That is quick for hundreds of pages and has not been tried with thousands.
- A role that looks in the wiki spends a model call on each look, from the run's own budget. How well a given model uses the wiki tools is not measured.
- The team does not read the skills yet. A finished run is filed into the wiki when you press the key for it, not by itself.
- The aide cannot run a command. It reads a project's files and does not change them; a public repository is fetched for it without credentials, so a private one cannot be read.
- The web and connected tools have been tried with scripted replies, a stand-in web and small tool servers written for the tests, over real pipes, real HTTP and the real sandbox. The **Proof: tools from outside** workflow tries them with a real model and a real key. It is started by hand, and it passes only when the team used what it was given and what it built says what it found: the proof runs the command the team wrote and holds it against the tool server's rules and against nodejs.org. The proof of the tools has run ten times, on Nov 18, 2026, with gemma4:31b. The first run never reached the web: a mistake in the workflow left it out whatever was ticked, and the request went on asking for a search the team had no means for. The team said nothing of that, printed something else, and the run succeeded. The second run searched the web through Ollama's own search, found the right answer and built to it and to the house rules, in 11 model calls. The proof still did not pass: the request asked that the release note name the page, and the role that writes the release note was never shown the request or what had been looked up. Both gaps were in the harness and are mended, as the rules above describe. The third and fourth runs were the same request on the mended harness, and one of the two passed. In both the team searched, found the right release line, and named in its release note a page the search had given back. In the one that did not pass, the requirements gave the line in brackets, the architect put the version of the Node.js it runs on in its place, the reviewer approved that, and the test for the criterion worked its expectation out the same way. The command printed the wrong line, every check passed, and the release note claimed the right one. In the one that passed, the requirements had the value in quotes and the architect built to it. That is where the rule that a test answers to what the requirements state comes from. Two runs are also too few to call a rate, so the workflow can make a proof up to ten times in one job and count how many passed. Six more runs followed under the rule the same day, five in one job and one alone, and all six passed. In every one the product owner put the value in quotes and the architect built to it, in five of them saying why it would not take the version from the machine the code runs on. In every one the tests had the value written out, so the check on the tests had nothing to send back: it has still only been seen at work with scripted replies. In one run the tester wrote a test file that would not parse. The tests failed, the tech lead named the tests as the cause, and the tester mended them, for two more model calls. Six passes in a row say the rate is better than one in two, and do not say how good it is: a team that failed one time in four would still pass six in a row about one time in six. It is also one small request, and the one the wording was changed after. The benchmark has not been run since the change. The proof that the team says what it cannot do was run once, with gemma4:31b, and passed as it then stood: the product owner listed the search and the page as things the team had no way to do, and the owner was told at the plan. The same log showed what that proof did not look at. The requirements kept the criterion that needed the search, the architect read the list as things forbidden, and the plan named a release line from memory: 20, where nodejs.org says 26. The rule that what the team cannot do is left out comes from that run. The proof now approves the plan and runs what the team builds, which must name no release line, with a release note that names no page. The fuller proof has been made with scripted replies only. A tool server someone else wrote has not been tried. The check on every push rehearses both proofs with a stand-in that plays the model from a script, which shows that the proofs work and nothing about any model.
- The client for tool servers speaks the versions of the protocol that open with a handshake: 2025-11-25 and the three before it. A server that offers only the newer revision without one is turned down with a sentence that says so. It uses a server's tools and nothing else a server may offer: no prompts or resources, and a server that asks the client to write text for it or to ask the person something is told the client does not do that.
- A tool server at an address is sent a key as a bearer token. One that wants you to sign in through a browser cannot be connected yet.
- Whether a tool only reads is its server's word. The app shows it to you and holds the server to what it said, and nothing checks that the tool does what it says.
- A tool's answer reaches an agent as text, cut to a length. A picture or a sound in it is named and not shown.
- The rule that a page's address has to be given narrows how a page can carry something out, and does not close it: what is searched for goes to Ollama, and a tool on a connected server is sent what an agent asks it. A connected server is a way out that you opened, so give a server only to the roles that need it.
- A run that waits for your answer about a tool waits for as long as it takes, and nothing but the app's own bell tells you. Stopping the run ends the wait.
- The web is searched through Ollama only, with an Ollama key, wherever the models themselves are served from.
- Runs started from the command line with `run` are handed none of this: the web and tool servers are in the app.
- How well the aide thinks an idea through, and how good a request it writes, depends on the model. That has been tried with scripted replies only, not with a real model.
- A run the aide puts up uses the app's default models and settings. To choose others, open it in the start form.
- Nothing merges two skills into one. A skill the aide writes takes effect at once; remove one you do not want.
- The graph has no zoom or pan, and names every page only while there are fewer than about thirty.
- Pages and answers are shown from a subset of Markdown: headings, lists, code, bold, links. Tables and images are shown as their text.
- Beside a wide screen the team's room is drawn a little smaller when the window is too short to hold it, which leaves its pixels uneven on a screen that is not high-density.
- The tokens per second shown in Overclock is an estimate from the characters arriving, at four to a token. What a run is charged for is counted from the model's own figures when each reply ends.
- Automated accessibility checks pass on every screen. They cover only part of what the standard asks; the app has not been tested by hand with a screen reader.
- The benchmark has 37 tasks. Ten are small and written here, six of them on one project of about a hundred lines. The 27 taken from public projects are real work in real code bases, but each is one change of a few files, chosen because it came with tests that show it. They are not a sample of everything a team is asked to do, and none of them has a screen.
- A model may have seen the real change behind a task while it was trained, and then the task measures its memory. Most of the changes were made in 2026, after most models' training, which lowers the odds and does not rule it out.
- A task from a public project installs that project's dependencies at their newest versions where the project pins none, so a task that holds today can stop holding when a dependency changes. The **Check the benchmark's tasks** workflow says so when it happens.
- Desks, trials and a developer's commands have been tried with scripted replies and a stand-in model through the real app and the real sandbox. No real model has worked with them yet.
- A developer's commands have no network, so it cannot install a package it wants to use.
- A desk is a whole copy of the project, what it installed included. On a large project that takes time and disk for every task. `ENSEMBLE_DESKS=off` turns trials and commands off for a machine too small for it.
- A trial runs the project's whole test command. It cannot run only the tests a change touches.
- QA cannot change an existing test, so a request that deliberately changes old behavior fails its old tests: at the trial, where the developer can say so, and again at the test run.
- Each lookup resends the agent's whole context, which costs tokens on long turns.
- Each developer's change is tried at a desk of its own, but approved work from developers working side by side lands in one workspace. File ownership keeps their tasks apart there.
