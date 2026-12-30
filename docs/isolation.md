# Isolation

A run executes two kinds of command: the one that installs a project, and the test command, which runs tests a model wrote. Both run in a sandbox: [bubblewrap](https://github.com/containers/bubblewrap) on Linux, the system's own sandbox on macOS.

- Nothing can be written except the run's own copy of the project and a scratch home folder.
- No home folder, and nothing in the app's data folder (the saved key, every other run), can be read. Neither can other disks: `/mnt` and `/media` on Linux, which under WSL is where the drives of Windows are, and `/Volumes` on macOS. Folders on `PATH` in any of these stay readable, so a Node installed there still works, and so do the folders where Rust's installer and the version managers for Python, Ruby and Java keep what they install. They can be read and not written.
- A command is told nothing of this machine's environment but where its toolchains are. What each language's tools fetch is kept inside the run's own folder, whatever the command is, so it is there for the tests and goes with every copy.
- Tests have no network. Installing a project is the one step that does, and even then it cannot reach the socket files of other programs, which is where a key agent or a container engine listens. The app itself, which listens on your computer, does nothing for a program that has not signed in.
- Other programs are out of sight and out of reach: their environment cannot be read, and they cannot be signalled.
- There are no privileges to gain: a program that would run as the administrator is refused.
- A command may start only so many processes, which stops a fork bomb.
- A command has no terminal, and ends with all that it started: when it is over, when its time is up, and when you stop the run, however early in it that is.

The two systems differ in a few things:

| | Linux | macOS |
| --- | --- | --- |
| Tests opening a port of their own | Allowed, on a network only they can see | Refused: there is no private network to give them |
| While installing: programs that already listen on this machine, such as a database or a model server | Within reach: a command with the network has this machine's network | Refused. The servers it starts itself it can reach |
| Memory | The command is the first thing the kernel ends when memory runs out | No protection |
| `/tmp` | A private one, emptied afterwards | Refused; `TMPDIR` and `mktemp` point at a private folder |
| A copy of the project that a change is tried on | Found at the project's own path, with the project itself out of sight | Found where the copy is, so a build that ties itself to a path, Rust's among them, builds what the project depends on again |
| Clipboard, keychain, other apps | Not applicable on a server | Refused |

On any system, with or without the sandbox, no command starts on a disk with less than 1 GB free, and a command that fills the disk is ended.

**The sandbox is not taken on trust.** Before it is used on a machine it is put to the test there: a command inside it tries to read a hidden file, write outside its copy and reach the network, under the rules for tests and again under the rules for installing. It is used only if all of that fails. `node scripts/sandbox-report.mjs` tries a longer list and prints what happened on your machine; the **macOS sandbox** workflow runs it, and the test suite, on a Mac that GitHub provides.

Fetching a public repository is the one step outside the sandbox: git itself does that, with no credentials, an empty environment and no shell, and only then does anything from the project run.

`node packages/cli/dist/main.js sandbox` says whether this machine can isolate commands. `ENSEMBLE_SANDBOX` chooses what happens when it cannot. `required` starts no run, and is what holds where you have not chosen: only the demo runs then, since what it runs is the app's own. `auto` runs the commands directly, as your own account, and says so in the app and in the run log. `off` never isolates. On Ubuntu 24.04, bubblewrap also needs permission to create namespaces; [`deploy/setup.sh`](../deploy/setup.sh) shows how. Windows has no sandbox of its own: run the app inside WSL.

To use it away from your computer, [`deploy/README.md`](../deploy/README.md) puts it on a small private server that only your own devices can reach. [`deploy/rehearsal/run.sh`](../deploy/rehearsal/run.sh) rehearses that setup on a real Ubuntu 24.04 system in an emulator, tries to break out of a run under the service's own restrictions, and forces each fallback in turn.
