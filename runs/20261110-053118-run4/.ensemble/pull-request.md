# Implement Text Utilities for Slugification and Truncation

This PR introduces a new utility module `src/text-utils.mjs` providing standardized functions to create URL-friendly slugs and truncate strings to a specified length, as defined in the Text Utilities PRD.

## Changes
- Created `src/text-utils.mjs` using ES module syntax.
- Implemented `slugify` function: converts text to lowercase, replaces spaces with hyphens, and removes non-alphanumeric characters (except hyphens).
- Implemented `truncate` function: limits string length to a specified character count.

## Verification
- `node --test` passed in 120 ms (run by the harness, not reported by an agent)
- AC-1: AC-1: slugify converts spaces to hyphens and uppercase to lowercase
- AC-2: AC-2: slugify removes non-alphanumeric characters except hyphens
- AC-3: AC-3: truncate returns original string if length is within limit
- AC-4: AC-4: truncate returns string exactly at limit if input exceeds it
- AC-5: AC-5: truncate returns empty string when input is empty

## Risks
- The slugify implementation does not handle internationalization or locale-specific characters, as per the non-goals of the PRD.

## Run
- 12 model calls, 20971 tokens
- Run id `1b0c1335-cd75-4ad5-864c-bb2c26856927`
