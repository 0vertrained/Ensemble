# Implement Text Utilities for Slugification and Truncation

This PR introduces two new utility functions in `src/text-utils.mjs` to standardize how the system handles URL-safe string transformation and text length limitation, as defined in the Text Utilities PRD.

## Changes
- Added `slugify` utility to convert strings to lowercase, replace spaces with hyphens, and remove non-alphanumeric characters.
- Added `truncate` utility to shorten strings to a specified character limit.
- Ensured implementation uses plain ES modules (.mjs) with no external dependencies.

## Verification
- `node --test` passed in 115 ms (run by the harness, not reported by an agent)
- AC-1: AC-1: slugify converts spaces to hyphens and uppercase to lowercase
- AC-2: AC-2: slugify removes non-alphanumeric characters
- AC-3: AC-3: truncate returns original string if length is within limit
- AC-4: AC-4: truncate cuts string to exact limit when longer
- AC-5: AC-5: truncate returns empty string when limit is 0

## Risks
- The slugify utility removes non-alphanumeric characters; this may result in empty strings if the input contains no alphanumeric characters.
- The truncate utility performs a hard cut at the character limit without adding ellipses, which may lead to abruptly cut words.

## Run
- 10 model calls, 16980 tokens
- Run id `5aa11237-c7fa-4b49-bd40-57a7d352229b`
