import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "../src/cli.js";
import { createStore } from "../src/store.js";

/** A store with these commands already run against it. */
function after(...commands) {
  const store = createStore();
  for (const command of commands) run(command.split(" "), store);
  return store;
}

test("only unfinished tasks due before the date, in list order", () => {
  const store = after("add A --due 2026-12-10", "add B", "add C --due 2026-11-30", "add D --due 2026-12-15", "add E --due 2026-12-01", "done 5");
  assert.equal(run(["overdue", "2026-12-15"], store), "[ ] 1 A (due 2026-12-10)\n[ ] 3 C (due 2026-11-30)");
});

test("a task due on the day itself is not overdue", () => {
  const store = after("add A --due 2026-12-10");
  assert.equal(run(["overdue", "2026-12-10"], store), "Nothing overdue.");
  assert.equal(run(["overdue", "2026-12-11"], store), "[ ] 1 A (due 2026-12-10)");
});

test("says so when nothing is overdue", () => {
  assert.equal(run(["overdue", "2026-12-15"], createStore()), "Nothing overdue.");
});
