# The app in a terminal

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
| `/branch` | Puts a finished run's work on a new branch in the folder it worked on a copy of, and prints the commands that try it, take it or drop it. |
| `/patch [file]` | Saves a run's work as a patch on the computer you are typing at, which need not be the one the app runs on. |
| `/pr` | Opens a finished run's work as a draft pull request on the repository it worked on, where you have turned that on, or pushes a run that answered a draft to that draft. |
| `/draft`, `/answer [note]` | Reads what came back on a run's draft, marking what is picked to begin with, and starts a run that answers what is marked, with your note if you give one. Other picks are made on the run's page. |
| `/orders`, `/order now\|on\|off <n>` | Lists the standing orders and acts on one. |
| `/wiki <question>`, `/status`, `/help` | Searches the wiki, says how the server stands, lists every command. |

- **It is the app's client.** It talks to the app that is running, the way a page does, and can do nothing a page cannot. It holds no model key. Where the app asks for the owner's password, so does it, without showing what is typed. It keeps the session, never the password, in `~/.config/ensemble/terminal.json`, which only your account can read.
- **Things still wait for your yes.** `/approve` says which plan and how many tasks, and asks. `/allow` shows exactly what the tool would be sent, and asks. `/stop` asks. `/branch` says where the branch would start, and asks. `/pr` says what would be pushed and where, and asks. A run the aide put up starts only when you type `/start`.
- **It tells you when you are needed.** At the line it looks every few seconds, and writes above what you are typing when a run needs you, finishes or stops.
- **What a model wrote is printed, never obeyed.** Escape sequences and control characters are taken out of everything a model, a tool or an issue wrote before it reaches your screen, so nothing can recolour it, move the cursor, rename the window or write over a line you have read.
- **One thing and leave, for scripts.** A command after the file's name is done and it exits: `node ensemble.mjs runs --json`, `node ensemble.mjs watch`, which exits with 1 when the run did not succeed, or `node ensemble.mjs ask "what did the last run change?"`. `--yes` answers the questions that only confirm; without it, and with nobody at the keyboard, a command that needs a yes fails and says so. `ENSEMBLE_PASSWORD` gives the password to a script.
