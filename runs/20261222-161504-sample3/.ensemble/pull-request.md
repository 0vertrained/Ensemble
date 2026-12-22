# Implement Task Priority Management

This change introduces a priority system (low, normal, high) for tasks, allowing users to categorize and sort tasks by urgency. It also updates the empty state message from 'No tasks.' to 'Nothing to do.' as requested. Existing project tests were modified to align with the new empty state message requirements.

## Changes
- Modified `src/store.js` to support priority levels, defaulting to 'normal' and implementing sorting logic (high > normal > low) while maintaining insertion order.
- Updated `src/format.js` to display priority labels in brackets for 'high' and 'low' tasks and updated the empty list message to 'Nothing to do.'
- Fixed a bug in `src/cli.js` where providing `--priority` as the final argument caused an 'undefined' error.
- Updated `test/cli.test.js` to expect the new 'Nothing to do.' message instead of 'No tasks.'.

## Verification
- `node --test` passed in 190 ms (run by the harness, not reported by an agent)
- AC-1: AC-1: add without priority defaults to normal
- AC-2: AC-2: add command with valid priorities
- AC-3: AC-3: add command with invalid priority throws error
- AC-4: AC-4 & AC-5: all() returns tasks sorted by priority then insertion order
- AC-5: AC-4 & AC-5: all() returns tasks sorted by priority then insertion order
- AC-6: AC-6: high and low priority display labels
- AC-7: AC-7: normal priority does not display label
- AC-8: AC-8: empty list message

## Existing tests that were changed
These were in the project before this work. QA brought them up to date without seeing the code, and a reviewer held each change to its criterion.
- test/cli.test.js: "list says so when there is nothing to show" (AC-8). Expected 'No tasks.', now expects 'Nothing to do.'
- test/cli.test.js: "remove deletes a task" (AC-8). Expected 'No tasks.' after removal, now expects 'Nothing to do.' With the file changed so, the project's tests fail on the project as it was before this work, as they should.

## Stated in the requirements and in no test
The harness looks in the tests for each value the requirements put in quotes. A test without the value can pass when the result does not have it. A word quoted only to name something, such as a command, is listed here too.
- AC-2: '--priority high' and '--priority normal' and '--priority low'

## Risks
- Existing tests that rely on the 'No tasks.' string will fail if not updated to the new 'Nothing to do.' messaging.

## Run
- 26 model calls, 114842 tokens
- Run id `e7959411-931c-4927-afd7-54d201ed13c2`
