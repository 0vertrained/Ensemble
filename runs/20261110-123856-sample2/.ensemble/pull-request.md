# Implement Task Priority System

Introduces a priority system (low, normal, high) for tasks, allowing users to categorize urgency and view a sorted task list. The implementation includes priority-based sorting, default value assignment, and conditional visual indicators in the output.

## Changes
- Modified `src/cli.js` to parse the `--priority` flag and validate input against allowed priority levels.
- Updated `src/store.js` to implement stable sorting in `all()`, ensuring tasks are ordered by priority first and then by creation date.
- Updated `src/format.js` to conditionally append priority labels for 'high' and 'low' tasks while omitting them for 'normal' tasks.

## Verification
- `node --test` passed in 192 ms (run by the harness, not reported by an agent)
- AC-1: AC-1: add command with priority flag creates task with specified priority
- AC-2: AC-2: add command without priority flag defaults to normal
- AC-3: AC-3: add command with invalid priority level throws error and does not add task
- AC-4: AC-4 & AC-5: list displays tasks sorted by priority then chronologically
- AC-5: AC-4 & AC-5: list displays tasks sorted by priority then chronologically
- AC-6: AC-6: high and low priorities display priority label in brackets
- AC-7: AC-7: normal priority does not display priority label

## Risks
- Potential for regression in the 'list' command sorting if chronological order is not strictly maintained by the store's data structure.

## Run
- 18 model calls, 57664 tokens
- Run id `41d7557e-535e-4df3-96c0-aa9585c8a43d`
