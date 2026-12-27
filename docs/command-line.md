# On the command line

A model's name says where a command asks for it. A name with nothing in front goes to [Ollama](https://ollama.com), either Ollama Cloud or a local server. `switchyard/ensemble` goes through [Switchyard](https://github.com/0vertrained/Switchyard) by the route of that name, and `anthropic/claude-haiku-5-5` to Anthropic. A command is not begun when the service of a model it was given is not set up.

```sh
export OLLAMA_API_KEY=...            # Ollama Cloud only; create one at ollama.com/settings/keys
# Or through Switchyard: export SWITCHYARD_URL=http://localhost:8080/v1 SWITCHYARD_API_KEY=... ENSEMBLE_MODEL=switchyard/ensemble
npm run build
node packages/cli/dist/main.js run \
  --dir ../some-project \
  --title "Add a slugify helper" \
  --body "Lowercase, hyphen-separated, no punctuation."
```

It reads the project in `--dir` as the app does, says what it found, and installs it with the command it found, in that folder and shut in the sandbox. `--test` and `--test-dir` put your own in place of what it found, and `--no-install` skips the install for a folder that is installed already. This command works in the folder itself, not on a copy, so it asks before it writes there: the team plans the job, whatever its size, and the command prints the plan and waits for you to approve it. With `--yes` nobody is asked, and then one agent has the job first, as in the app. `--team sized` has that without the `--yes`, `--team whole` puts the whole team on the job whatever its size, and `--team short` one developer and a reviewer. The event log and the draft pull request text land in `.ensemble/` inside the target directory.

| Variable | Meaning | Default |
| --- | --- | --- |
| `OLLAMA_API_KEY` | Key for Ollama Cloud | none |
| `OLLAMA_HOST` | Server URL; use `http://localhost:11434` for a local server | `https://ollama.com` |
| `ENSEMBLE_MODEL` | Model for every role | `gemma4:31b` |
| `ENSEMBLE_MODEL_STRONG` | Model for the architect, designer, tech lead, developers, reviewer, QA and security | `ENSEMBLE_MODEL` |
| `ENSEMBLE_MODEL_FAST` | Model for the product owner and release notes | `ENSEMBLE_MODEL` |
| `ENSEMBLE_ROLE_MODELS` | A model for single roles, as `reviewer=name,qa=name` | none |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY` | Sets that service up, for a command and for the app, where it then need not be added in Settings. `ANTHROPIC_BASE_URL` and `OPENAI_BASE_URL` move the first two | none |
| `SWITCHYARD_URL`, `SWITCHYARD_API_KEY` | Sets up Switchyard, an LLM gateway, in the same way. Both or neither: its address up to `/v1`, and a key it made | none |
| `ENSEMBLE_EMBED_MODEL` | Embedding model for search by meaning, in the wiki and in a project's code, until one is named in Settings | `embeddinggemma` |
| `ENSEMBLE_EMBED_HOST` | An Ollama server that makes the embeddings, where the one above does not. It is never sent the key | `OLLAMA_HOST` |
| `ENSEMBLE_MAP` | `off` runs the team without the map of the code. The same tasks run both ways say what the map buys | on |
| `ENSEMBLE_TEAM` | Who works on a job when a run does not say. `sized`: one agent first, and the team where that is too much for one. `planned`: the team, sized to the job, with a plan you read first. `whole`: all of the team, always. `short`: one developer and a reviewer, always, after a plan | `sized`; for `ensemble run` without `--yes`, `planned` |

Each of the four model settings is also a flag (`--model`, `--strong-model`, `--fast-model`, `--role-model reviewer=name`), and a role's own model wins over its tier's. `node packages/cli/dist/main.js models` lists the models of every service that is set up, by the names to give.

`--max-calls` and `--max-tokens` cap a run; the defaults are 80 calls and 2,000,000 tokens.

## Working in an existing repository

Point `--dir` at a project that already has code and the team works on that code instead of starting from nothing.

- **Looking.** The architect, developers, reviewer and QA can list files, read a file and search for text before they answer. They can also ask the map of the code for a file's outline, for where a name is defined and used, and for the passages that answer a question. Each agent turn gets at most four lookups, and a reviewer that is asked to try what it says has three for that, whatever it had used. Every lookup counts against the run's budget, and what comes back is marked as untrusted text.
- **A map before the first look.** In a project it has never seen, a role would spend its four looks finding the place. So the architect, the developers and QA are handed the files whose words are nearest to their work, each with what it defines and on which line, before they have asked for anything. A project too large to list is shown by its folders, with how many files each holds, in place of the first few hundred names in the order of the alphabet.
- **Grounding.** Asking a model to look first is not enough; in the first real run it never did, and the architect specified functions the code did not have. So the harness checks: an architecture that names existing files its author has not read is sent back with those files attached, and QA is shown an existing test before its suite is accepted. Whoever calls an existing test out of date is shown it first in the same way. An architect that has opened no test is also shown the ones nearest to its design. In the first real run that had to change a test, the architect knew of one, had seen only the names of the files, and named a file that does not exist. The nearest are found by their words, by the values the requirements put in quotes, and by which files a test uses. All of it goes back at once, and none of it counts as a failed attempt.
- **Editing.** A developer changes an existing file with edits: find this text, put that in its place. An edit applies only if its find text is in the file exactly once. Otherwise it goes back to the developer with the reason, and nothing is written.
- **Reviewing.** The reviewer and the security reviewer see a diff of each file that already existed, and the whole of each new file.
- **Staying independent.** QA can read the existing tests to match how they are written, but its tools refuse the files the run is changing. That holds as well when it brings an existing test up to date.
- **Secrets.** Files that usually hold credentials (`.env`, private keys, `.npmrc` and similar) are never shown to an agent and cannot be planned or written.

`examples/tasklist` is a small project to try this on. The **Live run on the sample project** workflow copies it to a scratch folder, runs the team on the copy, and saves the result with a diff of what changed.

**Live run on one of your projects** does the same with any public repository: it checks the repository out, runs the team on a copy, and saves the log and a diff of the files the team wrote. Nothing is pushed to the other repository. Its three fields for the install command, the test command and the test folder can be left empty: the project is then read, and installed inside the sandbox. Give a slow suite more time with `--test-timeout`.
