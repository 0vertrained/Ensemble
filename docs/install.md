# Installing it

Needs Node 22 or newer and git, on Linux or macOS. On Windows, use WSL.

```sh
git clone https://github.com/0vertrained/Ensemble
cd Ensemble
./install.sh
```

`install.sh` builds the app where you cloned it, puts an `ensemble` command in `~/.local/bin`, and then asks the few things the app has to be told. It does not use `sudo`, and it writes nowhere but that folder, the command, and the app's own data folder, `~/.ensemble`.

- **It asks three things.** Which model service and its key, which model, and the most tokens all runs may use in a day. The services it offers are Ollama Cloud, a model server on your own machine or network that speaks the OpenAI API (Ollama, LM Studio), Anthropic and OpenRouter. Or none: the demo runs without one.
- **A key is not shown as you type it.** It is put to its own service before it is kept, a key the service turns down is not kept, and it is saved in a file only your account can read. It is never printed.
- **Then it says what the machine has.** Node, git, the sandbox, which languages a run can be made on here, where the app keeps what it knows, and whether the model service answered.

Start [the app](app.md) with `ensemble ui`, open `http://localhost:4317` and choose the password it will ask for from then on. Everything the setup asked can be changed in the app's **Settings**, and that is where a GitHub token and a Discord bot token go: the setup asks for neither.

```sh
ensemble doctor     # check this machine again, any time; it changes nothing
ensemble setup      # ask again, with the app stopped
ensemble demo       # the scripted team, end to end, with no key
```

`ensemble doctor` marks each thing it looks at `ok`, `note` or `FIX`, says what to do about each, and leaves with 1 when something has to be fixed. It looks for each language's tools where a run's commands run, which is not always where your own terminal finds them: a compiler installed for your account alone, somewhere a run cannot see, is listed as not found. `--offline` leaves the model service unasked, `--json` says it all as data, and `--server` says where the app is when it is not at `http://localhost:4317`.

To take up a newer version, fetch it and run `./install.sh` again. It rebuilds, and asks nothing that is already set up.

To put the app on a small server of its own instead, see [deploy/README.md](../deploy/README.md).

## Try it without installing it

Requires Node 22 or newer. No API key needed. This runs straight from the folder, without installing anything, and so does `npm run ui`, which opens [the app](app.md).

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
