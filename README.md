# Ensemble

A software team made of AI agents, run by an orchestrator you can read.

<p><a href="https://0vertrained.github.io/ensemble/#run-recorded-3">
  <picture>
    <source media="(max-width: 543px) and (prefers-color-scheme: light)" srcset="docs/img/phone-day.png">
    <source media="(max-width: 543px)" srcset="docs/img/phone-night.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/img/app-day.png">
    <img src="docs/img/app-night.png" width="100%" alt="The app, drawn like the display of an old handheld game. Ten robots sit at their desks, and the tech lead waves under the words 1 NEEDS YOU. Its plan waits, with two keys: Approve and Send back.">
  </picture>
</a></p>

[Watch a recorded run](https://0vertrained.github.io/ensemble/#run-recorded-3) in your browser, or [try it yourself](#try-it) without a key.

You give it a request. One agent takes the job first, and a reviewer reads its change. A job that is too much for one agent goes to a team: product owner, architect, designer, tech lead, developers, code reviewer, QA, security and release. You approve the team's plan before any code is written. What comes back is a tested, reviewed change, as a branch in your folder, a patch or a draft pull request.

The agents write. The orchestrator hands out the work, runs the tests itself and logs every step. It is plain TypeScript with one dependency, [zod](https://zod.dev), and no agent framework.

## Results

The benchmark has 27 real changes to ten public projects, in Python, Go, JavaScript, TypeScript and Rust. Each task starts from the project as it was just before the change, and is scored by tests the agents never see. With Claude Haiku 5.5, Ensemble has done them all three times, from December 27 to 29, 2026. It solved 27, then 26, then 27, for $0.62, $0.91 and $0.50. Of the one it missed the code was right, and was thrown away over a requirement the team had made up. The rule that did it was changed before the third run.

The surprise was the team. On 11 of those tasks it solved nothing that one agent could not, for four times the money:

| Who did them | Solved | Model calls | Cost |
| --- | --- | --- | --- |
| The whole team | 11 of 11 | 186 | $0.49 |
| One agent alone | 11 of 11 | 46 | $0.11 |
| One agent first, with a reviewer | 11 of 11 | 89 | $0.23 |

So one agent now has every job first. The reviewer stays: it was $0.02 of that $0.23, and in the first run of all 27 it caught three defects before they landed.

The changes are small, each was made once each way, and the model may have seen some of them in training. Two of the 27 failed at first, and the harness was mended before the first run of them all and again before the third. [What each run showed](docs/results.md) · [Every run, task by task](https://0vertrained.github.io/ensemble/results/)

## Try it

The demo needs no key. A script plays the model, and the rest is real: the checks, the files and the test runs. You need Node 22 and git, on Linux, macOS or WSL.

```sh
git clone https://github.com/0vertrained/Ensemble
cd Ensemble
npm install
npm run ui      # the app, at http://localhost:4317: choose a password, then press Watch the demo
npm run demo    # or the same run in the terminal, in a few seconds
```

For work of your own, `./install.sh` adds an `ensemble` command and asks which model service to use. Start the app with `ensemble ui` and give it a folder or a public GitHub repository. The team works on a copy. [The app](docs/app.md) can also search the web, use MCP tools, and start a run on a schedule or from a GitHub issue.

## How it works

```
one agent -> tried on a copy -> reviewed -> it lands -> the tests run

too much for one? the team starts from the project as it was:

requirements -> architecture -> design -> plan -> you approve
  -> developers in parallel, every change tried and reviewed
  -> the tests, with defects sent back -> security -> release
```

A job is too much for one agent when it says so, when its change passes 200 lines besides the tests (a guess, so far), or when it cannot get past the tests or the reviewer. The rules are in code, where no agent can talk its way round them:

- **[Every handover is checked](packages/core/src/artifacts.ts)** against a schema, and goes back with the exact errors.
- **[Tests are run, not reported.](packages/core/src/desk.ts)** A change is tried on a copy before anyone reviews it.
- **[Work cannot switch your tests off.](packages/core/src/still-run.ts)** The ones you had are counted, and a change that leaves some out, or has a failure not count, goes back. So does one whose own tests are never run, or [pass without it](packages/core/src/old-code.ts).
- **[A reviewer has to show what is wrong.](packages/core/src/review-rule.ts)** It can try the change on a copy of its own. Its doubts reach you as remarks, and once no round is left, so does what only the team had asked for.
- **[Your tests change only where your request contradicts them](packages/core/src/outdated.ts)**, and you are told why.
- **[Commands run in a sandbox](packages/core/src/sandbox.ts)** with no sight of your keys, and no network for the tests.
- **[Nothing reaches your folder](packages/core/src/home.ts) [or GitHub](packages/server/src/github.ts) without your yes.** No agent can ask for it.
- **[A run is its log.](packages/core/src/resume.ts)** It can be replayed, and continued from where it stopped. The tests cut thirty-two scripted runs after every event, 1,571 cuts in all, and each still ends the same.

## Known limits

- **The team has not been worth its cost so far.** Until December 25, 2026, every job went to it, changes of two lines included, because the harness sized a job by how many criteria it had. Larger or vaguer work has not been measured.
- **Some parts have only met stand-ins.** The draft pull request, runs that start from an issue, the bot on Discord, the aide, and the model services other than Ollama and Switchyard have not been tried against the real thing.
- **The sandbox is not a virtual machine.** Without one (Windows outside WSL, Linux without bubblewrap) commands run on your machine directly: do not point it at code or models you do not trust there. Installing a project runs that project's install scripts with the network on.
- **It is for one person**, and has been checked in Chrome only. [All the limits](docs/limits.md)

## Documentation

- **Use it:** [Installing it](docs/install.md) · [The app](docs/app.md) · [In a terminal](docs/terminal.md) · [On the command line](docs/command-line.md) · [On a private server](deploy/README.md)
- **See how it is built:** [How it works, rule by rule](docs/how-it-works.md) · [Isolation](docs/isolation.md) · [The code, file by file](docs/code.md)
- **Judge it:** [The benchmark](docs/benchmark.md) · [Results](docs/results.md) · [Known limits](docs/limits.md) · [Roadmap](docs/roadmap.md)

Ensemble is under the [MIT License](LICENSE).
