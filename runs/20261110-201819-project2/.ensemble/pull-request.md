# Support Kilometre Pace Formatting

Introduces the ability to format running paces in minutes per kilometre while maintaining backward compatibility by keeping internal calculations and storage in seconds per mile.

## Changes
- Updated `formatPace` to support 'km' and 'mi' units, including conversion logic from seconds per mile to seconds per kilometre.
- Updated `paceTarget` to support optional units, allowing the display label to reflect '/km' while preserving the underlying `secPerMile` numeric value.
- Implemented `secPerKm` utility to convert seconds per mile to seconds per kilometre, including input validation to return null for non-positive or non-number values.

## Verification
- `npm test` passed in 134043 ms (run by the harness, not reported by an agent)
- AC-1: AC-1: should return '5:00' when 483 sec/mi is formatted as km
- AC-2: AC-2: should return pace formatted as minutes per mile when no unit is provided
- AC-3: AC-3: should treat unknown units as 'mi' and return minutes per mile
- AC-4: AC-4: should return label containing kilometre paces and ending with '/km' when unit is 'km'
- AC-5: AC-5: should maintain numeric value in seconds per mile when unit is 'km'
- AC-6: AC-6: should use mile-based formatting in label when no unit is provided
- AC-7: AC-7: should return equivalent seconds per kilometre for positive seconds per mile
- AC-8: AC-8: should return null for zero or negative values

## Risks
- Since the underlying data remains in seconds per mile, any new callers must explicitly pass 'km' to `formatPace` and `paceTarget` to avoid defaulting to mile-based formatting.

## Run
- 18 model calls, 110014 tokens
- Run id `75758f69-1143-4ada-aecd-4a7924e37dc7`
