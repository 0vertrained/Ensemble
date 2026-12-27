# Ensemble

A software team made of AI agents, run by an orchestrator you can read.

You give it a request. A small job goes to one agent, whose change a reviewer reads, and comes back finished. A larger one goes to a team: a product owner, architect, designer, tech lead, developers, code reviewer, QA engineer, security reviewer and release engineer each do one job, and you approve their plan before any code is written. Either way the result is a tested, reviewed change ready to open as a draft pull request.

It is not only a factory. Beside the team there is an **aide** you can talk to: it thinks an idea through with you and puts it up as a run for you to start. There is a **wiki** it keeps as the team's knowledge base, with a graph of how its pages link, and **skills**: procedures the aide writes down after doing something, so that it does it the same way next time.

It can look beyond the project when you let it. The aide and the roles that plan and build can search the **web**, and use the tools of any **MCP server** you connect. You say who gets what, and a tool that changes anything waits for your press.

> Status: built end to end, and short of proof. The orchestrator, the web app and the terminal app are complete, the commands a run executes are shut in a sandbox on Linux and macOS, and one script installs it. With a real model, through Ollama, the team has built features in JavaScript projects, brought two tests that a request contradicted up to date, searched the web, used a connected tool server, and made a change to a public Python project that passed checks it never saw. With Claude Haiku 5.5, through Switchyard, it has solved all 34 benchmark tasks it was given. Of those, 27 are real changes to public projects in Python, Go, JavaScript, TypeScript and Rust, and on Dec 27, 2026, it solved all 27 in one run. One agent alone was given eleven of them and solved all eleven, for a quarter of what the team had cost. That is why one agent now has each job first. The draft pull request, runs that start from an issue, the bot on Discord, the aide and its memory, and the model services other than Ollama and Switchyard have met stand-ins and scripted replies only (see [Known limits](docs/limits.md)). What comes next is in the [Roadmap](docs/roadmap.md).

## Install

One script installs it and asks what it has to be told. It is on [a page of its own](docs/install.md), with the demo that needs no key.

## Open the app

Every screen and what it does is on [a page of its own](docs/app.md).

### In a terminal

The same app as one file for a terminal is on [a page of its own](docs/terminal.md).

### Isolation

The sandbox a run's commands execute in is on [a page of its own](docs/isolation.md).

## Run it from the command line

`ensemble run`, its models and its limits are on [a page of their own](docs/command-line.md), with what working in an existing repository takes.

### Measure it

How the reviewer and the team are measured is on [a page of its own](docs/benchmark.md), and [what the runs have shown](docs/results.md) on another.

## How it works

The pipeline and every rule the engine enforces are on [a page of their own](docs/how-it-works.md).

## Layout

What each file holds is on [a page of its own](docs/code.md).

## Roadmap

What is built and what comes next is on [a page of its own](docs/roadmap.md).

## Known limits

What has not been tried, and what it cannot do, is on [a page of its own](docs/limits.md).
