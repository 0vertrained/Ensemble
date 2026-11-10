# Implement Text Utilities for Slugification and Truncation

Adds basic string manipulation utilities to the src directory to support URL-safe slug generation and character-limit truncation, as defined in the Text Utilities PRD.

## Changes
- Created src/text-utils.mjs containing a `slugify` function that converts strings to lowercase, replaces spaces with hyphens, and removes non-URL-safe characters.
- Created src/text-utils.mjs containing a `truncate` function that clips strings to a specified maximum length.

## Verification
- `node --test` passed in 114 ms (run by the harness, not reported by an agent)
- AC-1: AC-1: slugify converts spaces to hyphens and uppercase to lowercase
- AC-2: AC-2: slugify removes special characters
- AC-3: AC-3: truncate returns string of exact limit length when input exceeds limit
- AC-4: AC-4: truncate returns identical string when input is shorter than limit
- AC-5: AC-5: truncate returns empty string when limit is 0

## Risks
- The slugify function does not support localization or language-specific transliteration.
- The truncate function performs a hard cut at the character limit and does not avoid splitting words.

## Run
- 10 model calls, 16427 tokens
- Run id `ccc5d746-3420-4b16-b106-10a1d3e999d9`
