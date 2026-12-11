> Delete this file once every section below is done (or moved elsewhere). Remove a section as soon as it's completed.

# Weighted Picker tests

The repo has no tests. CI (`.github/workflows/ci.yml`) only lints PHP and builds Tailwind. All picker logic is inline JS in `src/picker.php`.

## Unit tests for picker pure logic

- **Why**: Decay, distance weighting, settings normalization and CSV import are math- and parsing-heavy and have no coverage. Regressions show up only as "wrong odds", which nobody notices.
- **Where**: `src/picker.php` today. Depends on the "Move picker JS into its own file" section of `docs/plans/refactor-picker.md`, which moves the pure functions into `src/assets/picker-core.js`.
- **Proposed approach**: Use Node's built-in runner (`node --test`), no new dependencies. Tests in `tests/js/picker-core.test.js`. Make `picker-core.js` a plain browser script that also does `if (typeof module !== 'undefined') module.exports = {...}` so Node can `require` it. Add a CI step running `node --test tests/js`.
- **Door**: two-way. Test files and one CI step.
- **Risks / open questions**: `decayFactor` and `weightBreakdown` read global `state`, `TODAY` and `Date.now()`. Pass history/settings/now in as arguments during the split so they are testable without globals.
- **Suggested scope**: In: pure functions below. Out: DOM rendering, animation, browser E2E.

### Cases to cover

- `toNum`: blank / null / non-numeric → fallback; clamps to min and max.
- `toCoord` + `isLatLng`: `null`, `undefined`, `''` → invalid (not 0,0); out-of-range lat/lng rejected.
- `parseLatLng`: `"40.2338, -111.6585"` → object; blank → `null`; one number, three numbers, out of range → `undefined`.
- `normalizeSettings`: garbage input → defaults; strength clamped 0–1, half-life 0.1–365, halfMiles 0.1–1000; invalid origin string → `'me'`; origins without name or coords dropped; null origin coords dropped.
- Decay factor: no history → 1; one pick today with strength 0.6 → 0.4; one pick one half-life ago → 0.7; picks older than 5 half-lives ignored; other sets' history ignored.
- Distance factor: `haversineMiles` known pair (e.g. Provo to Salt Lake City ≈ 43 mi); factor 0.5 at exactly `halfMiles`; option without coords → factor 1; origin missing → factor 1.
- `weightBreakdown` effective weight: base 0 stays 0 even with positive day bonus; negative day bonus clamps at 0; decay and distance multiply.
- `parseCsvLine`: quoted comma, escaped `""`, empty cells.
- `parsePickerCsv`: BOM stripped; missing `destination` header → `[]`; blank weight → 100; explicit `0` stays 0; `./Area` rows set area for following rows; `area` column overrides; `lon`/`long` accepted for lng; blank lines skipped.
- `normalizeImportedOption`: weight parsed and floored at 0; null coords not stored; area trimmed and dropped when blank.

### Verify

```bash
node --test tests/js
```

## Manual checks until unit tests exist

- **Why**: Rename and import flows touch state across sets, settings and history; worth a checklist before each release.
- **Where**: `src/picker.php` in the browser (`docker compose up` or `php -S localhost:8000 -t src`).
- **Proposed approach**: Short checklist in this section, run by hand:
  - Rename an option that has history with decay on: its chance stays reduced.
  - Rename an option to another option's name: rejected with a toast.
  - Rename a set: history and settings follow it.
  - Delete a saved origin above the selected one: selection stays on the same origin.
  - Import JSON with `"lat": null`: option shows no location.
  - Import CSV with `./Area` rows and blank weights.
- **Door**: two-way.
- **Risks / open questions**: Could become a Playwright suite later; out of scope for now.
- **Suggested scope**: Checklist only.
