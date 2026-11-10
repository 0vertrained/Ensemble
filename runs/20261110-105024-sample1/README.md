# tasklist

A tiny to-do list, used as a starting point for Ensemble runs on existing code.

```
src/store.js    the tasks and the operations on them
src/format.js   how a task and a list are shown
src/cli.js      turns a command line into a call on the store
test/           node:test suites, run with `node --test`
```

Conventions: plain ES modules, no dependencies, errors are thrown as `Error` with a message a person can read.
