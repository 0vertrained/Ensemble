# The benchmark's tasks

Each folder here is one task: a request, the project it starts from, and checks the team never sees. `ensemble bench` gives each task to the team, to one agent working alone, or to Aider, and only those checks decide whether it was solved. How to run it is on [The benchmark](../docs/benchmark.md), and what it has shown is on [Results](../docs/results.md).

There are two kinds of task.

- **Written here.** The project is in this repository, under `examples/` or as the sample project, and the task carries its own hidden checks and a known answer in `hidden/` and `solution/`. A planted bug goes in `overlay/`, which is copied over the project before anyone starts.
- **Taken from a public repository.** The task starts from a real project just before a real change: a bug fix or a feature someone asked for. The request is that change's issue in our own words, and the hidden checks are the tests that came with the change. Nothing of that project is kept here. `ensemble fetch-tasks` fetches it at its two commits, with git alone, into `external/tasks/<id>/`.

## How a task is scored

After the run, every test the team added is removed and the project's own tests are put back as they were, byte for byte. A check marked `original` runs now, on those tests. Then the hidden checks are written over them and every other check runs. A check passes when its command leaves with 0, and the task is solved when every check passes. What the team said about its own work does not count.

A run the model service cut off before the work was done, as at the end of a usage limit, is not scored at all.

The first check is always the project's own tests, so a change that breaks something that worked fails the task. Where the real change rewrote some of those tests, the first check leaves out by name the ones it rewrote, and the checks after it run them.

## A task's file

```json
{
  "id": "click-default-map-nargs",
  "kind": "bugfix",
  "title": "A string in default_map is not split for options that take several values",
  "body": "The request, as the person who wants it would put it ...",
  "source": {
    "repo": "pallets/click",
    "base": "8a2b48901a08b3d2ec3a9bbd151948a9765368c6",
    "fix": "c8da1fcc2cb4523c1fb5bef7f0ca82394dde1efd",
    "link": "https://github.com/pallets/click/pull/3364",
    "license": "BSD-3-Clause"
  },
  "setup": "python3 -m venv .venv && .venv/bin/python -m pip install -q -e . pytest",
  "testCommand": ".venv/bin/python -m pytest -q -p no:cacheprovider tests",
  "testDir": "tests/",
  "checks": [
    { "name": "The project's original tests still pass", "command": ".venv/bin/python -m pytest -q -p no:cacheprovider tests", "original": true },
    { "name": "A default_map string is split for an option that takes several values", "command": ".venv/bin/python -m pytest -q -p no:cacheprovider tests/test_defaults.py::test_default_map_nargs" }
  ]
}
```

| Field | What it is |
| --- | --- |
| `id` | The folder's name. |
| `kind` | `bugfix` or `feature`. |
| `title`, `body` | The request. It names what a user would see and what the code is called, never the checks. |
| `base` | For a task written here, the folder its project is in, from the top of this repository. |
| `source` | For a task taken from a public repository: the repository on GitHub, the commit it starts from, the commit that made the real change, where that change was asked for or made, and the project's licence. A task has `base` or `source`, never both. |
| `setup` | Installs the project. It is the only command with the network. |
| `testCommand` | The project's tests, as the team runs them. |
| `testDir`, `testFiles` | Where the project's tests are: a folder, names that make a file a test wherever it is (`*_test.go`), or both. The team is told the same, and the change is split into tests and the rest by it. |
| `testTimeoutSec`, `checkTimeoutSec` | How long the tests and each check may take. |
| `checks` | What scores the task, in order. `original: true` runs a check on the project's own tests, before the hidden ones are put in. That is how a Go package whose new test uses a function the task asks for still compiles for the first check. |

## Adding a task from a public repository

1. Find a merged change that fixes or adds one thing and comes with tests that show it. Prefer recent ones, so a model is less likely to have seen them, and projects whose tests need no service or network.
2. Take the commit that made the change as `fix`, and the commit before it as `base`. For a merge, `base` is its first parent.
3. Read the change, its tests and its issue. Write the request in your own words: what is wrong or missing, and everything the tests hold the code to, such as names, messages and exact output. Leave out anything that says how the real change did it.
4. Name the checks: the project's own tests first, then the tests that came with the change, by name, a few at a time.
5. Run the **Check the benchmark's tasks** workflow from the Actions tab with the task's name. It fetches the project and checks the answer key on GitHub's machines, inside the sandbox: the first check passes before any change, every other check fails there, and the real change passes them all. A key that does not hold says why.

A project taken from a public repository is only ever run inside the sandbox, so `ensemble bench` and `ensemble check-tasks` leave such a task out on a machine where commands cannot be isolated. The test that checks answer keys on every push leaves them out everywhere: they are checked by that workflow, not on the machine that builds the app.
