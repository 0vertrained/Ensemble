# Implement Task Priority Support

This change introduces task priorities (low, normal, high) to the task list, enabling users to categorize and sort tasks. It also updates the empty state message for the list command. Existing tests in `test/cli.test.js` were updated to reflect the change in the empty list message from 'No tasks.' to 'Nothing to do.'.

## Changes
- Modified `src/store.js` to allow storing a priority field when adding tasks.
- Updated `src/format.js` to sort tasks by priority (High > Normal > Low) while preserving insertion order.
- Implemented task formatting in `src/format.js` to display labels for 'high' and 'low' priorities in brackets, while omitting labels for 'normal' priority.
- Updated the empty list output in `src/format.js` to return 'Nothing to do.'
- Updated `src/cli.js` to parse the `--priority` flag and handle cases where the flag is provided without a value.

## Verification
- `node --test` passed in 97 ms (run by the harness, not reported by an agent)
- AC-1: AC-1: add without priority defaults to normal
- AC-2: AC-2: add with priority flag saves specific level
- AC-3: AC-3: add with invalid priority throws error and does not add
- AC-4: AC-4: list sorts by priority high > normal > low
- AC-5: AC-5: list preserves insertion order within same priority
- AC-6: AC-6: high and low priorities show label in brackets
- AC-7: AC-7: normal priority shows no label
- AC-8: AC-8: empty list outputs Nothing to do.

## Existing tests that were changed
These were in the project before this work. QA brought them up to date without seeing the code, and a reviewer held each change to its criterion.
- test/cli.test.js: "list says so when there is nothing to show" (AC-8). Expected 'No tasks.', now expects 'Nothing to do.'
- test/cli.test.js: "remove deletes a task" (AC-8). Expected 'No tasks.', now expects 'Nothing to do.' With the file changed so, the project's tests fail on the project as it was before this work, as they should.

## Stated in the requirements and in no test
The harness looks in the tests for each value the requirements put in quotes. A test without the value can pass when the result does not have it. A word quoted only to name something, such as a command, is listed here too.
- AC-2: '--priority high' and '--priority normal' and '--priority low'

## Risks
- Existing tasks without a priority field are treated as 'normal' to prevent '(undefined)' labels from appearing, which assumes that the absence of a priority is equivalent to the 'normal' level.

## Run
- 24 model calls, 108515 tokens
- Run id `084c9ad5-c657-4a37-b3fe-dce63857d843`
