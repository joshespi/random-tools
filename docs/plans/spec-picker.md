> Delete this file once every section below is done (or moved elsewhere). Remove a section as soon as it's completed.

# Weighted Picker spec

## What the code does today

`src/picker.php` is a single-page tool (vanilla JS, Tailwind) with all state in browser localStorage (`randomizer_picker_v1`). Nothing is sent to the server.

- **Sets**: named lists of options; create, rename, delete, reset to defaults. Current set persisted.
- **Options**: name, integer weight (0 = always skipped), optional day-of-week bonuses (added to base weight on that weekday; effective weight 0 or less = skipped today), optional `lat`/`lng` and `area`.
- **Pick**: weighted random over effective weights, with optional "don't repeat last pick". Slot-reel animation, then history entry `{set, pick, ts}` (history capped at 200 across all sets).
- **Decay** (per set, off by default): each past pick of an option multiplies its weight by `1 - strength * 0.5^(daysAgo / halfLifeDays)`; picks older than 5 half-lives are ignored. Strength 0–100%, half-life 0.1–365 days.
- **Distance** (per set, off by default): weight multiplied by `0.5^(miles / halfMiles)` from an origin. Origin is browser geolocation ("My location", never persisted), a saved named origin, or another option with coordinates. Options without coordinates, or an origin without a location, get factor 1.
- **Chance display**: percent per option with a tooltip breaking down base, day bonus, decay and distance.
- **Import/export**: JSON export of one set (options + settings); JSON import; CSV import with a `destination` column (required) and optional `weight` (blank = 100), `area`, `lat`, `lng`/`lon`/`long` columns, plus `./Area Name` rows that set the area for following rows.

## Where the spec should live

`docs/specs/picker.md` (new). Link it from the README's Weighted Picker bullet.

## What it should cover

- **Behaviors**: each bullet above, stated as rules with the formulas.
- **Inputs/outputs**: localStorage schema (sets, settings, history, current, avoidLast); JSON export format; CSV columns and the `./Area` row convention; accepted coordinate text formats.
- **Constraints**: no server calls; geolocation never stored; settings clamped to the ranges above; name collisions on import prompt for a new name.
- **Out of scope**: syncing between devices, accounts, map display.

## Sources to draw from

- `src/picker.php` (behavior above), `src/includes/pages.php` description/subtitle, README Weighted Picker bullet.
- Git history: commits touching `src/picker.php`.
- `docs/plans/refactor-picker.md` (planned stored-format changes the spec should anticipate).

## Open questions only the user can answer

- Where did the CSV format come from (an existing spreadsheet export)? Is the `./Area` row convention and blank weight = 100 intentional, given manual adds default to weight 1?
- Should history be capped per set instead of 200 across all sets? With many sets, decay data for a set can fall off early.
- Should "Use my location" switch the origin to "My location" even when a saved origin was selected?
- Is weight 0 meant as "disabled" permanently, distinct from "skipped today"?
