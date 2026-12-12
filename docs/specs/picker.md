# Weighted Picker spec

Single-page tool (`src/picker.php`, logic in `src/assets/picker-core.js`, DOM in `src/assets/picker.js`). Vanilla JS, all state in browser localStorage. Executable reference: `tests/js/picker-core.test.js`.

## Constraints

- No server calls. The page only loads static assets; nothing about sets, picks or location is sent anywhere.
- Browser geolocation ("My location") is held in memory only and never written to storage or exports.
- Settings are clamped on every load, edit and import (ranges below).
- A set name must be non-blank and unique; `__proto__` is always rejected as taken.
- Storage that throws or is blocked is treated as empty; saves fail silently.

## Data model (localStorage `randomizer_picker_v2`)

```
{ version: 2, current: setId, avoidLast?: bool,
  history: [{ setId, optId, set, pick, ts }],
  sets: [{ id, name,
           options: [{ id, name, weight, days?, location?: {lat,lng}, area? }],
           settings: { decay: { on, strength, halfLifeDays },
                       distance: { on, halfMiles, origin: 'me' | 'origin:<id>' | 'opt:<id>' },
                       origins: [{ id, name, location: {lat,lng} }] } }] }
```

| Field | Rule |
|---|---|
| `weight` | Integer >= 0. `0` = permanently disabled. |
| `days` | `{0..6: integer}`, 0 = Sunday. Added to base weight on that weekday. Zero bonuses are not stored. Import truncates toward zero; non-numeric/blank entries dropped. |
| `location` | `{lat, lng}`, `abs(lat) <= 90`, `abs(lng) <= 180`, both finite. Invalid or blank = no location. |
| `area` | Free-form grouping label, trimmed; absent when blank. |
| `history.set` / `history.pick` | Names at pick time; shown only when the set/option id no longer exists. |
| `history.setId` / `optId` | Matching key for decay. May be `null` for migrated rows that could not be matched. |
| `avoidLast` | Global (not per set). |

Defaults (new set): decay off, strength 0.6, half-life 3 days; distance off, half-miles 3, origin `me`; no saved origins. First run: one set "Lunch" with 15 options.

Load normalization (`normalizeState`): non-object sets dropped; no usable sets = defaults; `version` forced to 2; missing/duplicate set, option and origin ids regenerated; flat `lat`/`lng` on an option folded into `location` then removed; `current` falls back to the first set if it does not exist; settings normalized per set. History is not trimmed on load.

### Migration v1 to v2

The loader also accepts earlier v2 saves whose sets are keyed by id. Earlier
exports with a set id and no version use the stable-ID import rules.

| Rule | Behavior |
|---|---|
| Trigger | No usable v2 state (`sets` array) and a v1 state at `randomizer_picker_v1` (`sets` object keyed by name). |
| Key handling | v1 key is read only, never written or removed. Result is written to v2 immediately. |
| Sets | Each name key becomes a set with a new id; settings come from `settings[name]`. |
| Options | New `id`; flat `lat`/`lng` become `location` (dropped if invalid); other fields kept. |
| Origin refs | `origin:<index>` becomes `origin:<id>`; `opt:<name>` becomes `opt:<id>` (first option with that name). Unresolvable refs are kept as-is and show as "(missing origin)". |
| History | Rows matched to set/option ids by name; unmatched rows keep names with `null` ids and no longer affect decay. |
| `current` | Mapped by name, else the first set. `avoidLast` carried if present. |
| Neither key | Defaults. |

## Behavior

### Effective weight

For option `o` on weekday `d`, per set:

```
base = o.weight
day  = o.days[d] or 0
eff  = base > 0 ? max(0, base + day) * decay * distance : 0
```

- `base == 0`: always skipped; a day bonus cannot revive it (decision: weight 0 means permanently disabled).
- `base > 0` and `base + day <= 0`: skipped today only (decision: distinct from weight 0).
- Option is pickable iff `eff > 0`.

### Weights

- Integers only. Parsing (`parseWeight`, manual edit, JSON import) uses `parseFloat` then rounds to nearest (`0.5` -> 1, `2.7` -> 3); negatives -> 0; unparsable -> 1. (Decision: round, not truncate.)
- Manual add default weight: 1 (new-option field, min 0).
- Day-bonus UI input uses `parseInt` (blank/invalid = 0 = removed). Bonuses may be negative.

### Pick

- Weighted random over `eff` of all pickable options. No pickable options: message ("Add at least one option first." when the set is empty, otherwise "All options skipped today"), no history entry.
- Option "Don't repeat last pick" (`avoidLast`): excludes the set's most recent pick (by option id) when more than one option is pickable and at least one other remains.
- On completion (slot reel ~1.5 s; instant under reduced motion) a history entry `{setId, optId, set, pick, ts: now}` is appended. The pick is logged under the set it started from.
- History is capped at 200 entries across all sets (global); oldest dropped first. (Decision: keep the global cap, not per set.)
- History is recorded whether or not decay is on. "Clear pick history" empties it; "Reset" restores default state.
- Chance display: per option `round(eff / sum(eff) * 100)%`, or "skip" when `eff == 0`; tooltip lists base, day bonus, decay and distance factors and the result.

### Decay (per set, default off)

For each past pick of the option in the same set (matched by `setId` + `optId`):

```
daysAgo = max(0, (now - ts) / 86400000)
decay  *= 1 - strength * 0.5 ^ (daysAgo / halfLifeDays)
```

- Picks with `daysAgo > 5 * halfLifeDays` (or non-finite `ts`) are ignored.
- Multiple picks multiply.
- Renaming an option or set keeps its decay. Deleting and re-adding an option under the same name gives a new id and does not inherit history.

### Distance (per set, default off)

```
distance = 0.5 ^ (miles / halfMiles)
```

`miles` is the haversine distance (earth radius 3958.8 mi) from the origin to the option.

- Factor is 1 when the option has no location or the origin does not resolve (the tooltip says "distance 1 (no location or origin)"; a "no location" badge shows when distance is on and the option lacks coordinates).
- Origin (`distance.origin`): `me` = browser geolocation; `origin:<id>` = saved origin; `opt:<id>` = an option of the set with a location.
- Deleting the selected saved origin resets the origin to `me`. A reference that no longer resolves stays stored and is shown as "(missing origin)".
- "Use my location" always switches the origin to `me`, even when a saved origin was selected (decision: keep as today). On denial/failure a toast is shown and nothing changes.

### Settings clamps (`normalizeSettings`)

| Setting | Stored | Clamp | Default | UI |
|---|---|---|---|---|
| `decay.strength` | fraction | 0 to 1 | 0.6 | 0 to 100 %, step 5 |
| `decay.halfLifeDays` | days | 0.1 to 365 | 3 | min 0.1, step 0.5 |
| `distance.halfMiles` | miles | 0.1 to 1000 | 3 | min 0.1, step 0.5 |
| `distance.origin` | string | must match `me`, `origin:<non-empty>` or `opt:<non-empty>` | `me` | select |

Out-of-range numbers are clamped; blank or non-numeric values fall back to the default. Saved origins need a non-blank trimmed name and a valid location, otherwise they are dropped; they accept `{id,name,location}` or flat `{name,lat,lng}`.

### Sets

- Create, rename, delete (the last set cannot be deleted), reset to defaults (all sets and history), switch.
- Option names within a set must be unique (rename to an existing name is rejected with a toast).

## Inputs and outputs

### Coordinate text (`parseLatLng`)

| Input | Result |
|---|---|
| Blank | `null` (clears the location) |
| Exactly two numbers matching `-?\d+(\.\d+)?` anywhere in the text, e.g. `40.2338, -111.6585` | `{lat, lng}` if in range |
| Anything else (one number, three numbers, out of range) | Invalid: toast, field reverts |

Separator is irrelevant (comma, space, other text). Exponents and leading `+` are not recognized. Display format is `lat, lng`.

### JSON export

One set: `{ version: 2, id, name, options, settings }` (options and settings exactly as stored, including saved origins). Filename: set name with runs of characters outside `[a-zA-Z0-9-_]` replaced by `_`, plus `_options.json`.

### JSON import

- Accepts v2 exports and v1 exports (no `version`, or below 2). Must be an object with an `options` array, else "invalid or unrecognised JSON format".
- Options: blank names dropped; names trimmed; `weight` via `parseWeight`; `days` via `normalizeDays`; location read from `location` or flat `lat`/`lng`; `area` trimmed.
- v1 settings use index/name origin refs (`origin:<n>`, `opt:<name>`), converted as in migration.
- Ids: v2 ids are kept unless missing or colliding with any existing set/option/origin id (or each other), then regenerated; `distance.origin` references are remapped to follow. v1 imports get all-new ids.
- Name: trimmed; blank becomes "Imported". If taken, the user is prompted for a new name (default suggestion `<name> 2`); cancel or blank aborts the import. The imported set becomes the current set.
- History is not part of an export.

### CSV import

Header row is the first non-blank line, case-insensitive, comma-separated, double-quote escaping (`""`), BOM stripped. No `destination` column = nothing imported.

| Column | Required | Rule |
|---|---|---|
| `destination` | yes | Option name; blank rows skipped. |
| `weight` | no | Blank or column absent = 100 (intentional). Explicit `0` stays 0. Numbers rounded, negatives -> 0. Non-numeric -> 100. |
| `area` | no | Per-row area; overrides the current `./` area. |
| `lat` | no | Used only when both `lat` and a lng column are present and both cells non-blank; validated as a location (invalid = no location). |
| `lng` / `lon` / `long` | no | First matching column wins. |

Row convention: a row whose first cell starts with `./` sets the area for all following rows (text after `./`, trimmed; `./` alone clears it) and is not an option. Blank rows are skipped. (Decision: `./Area` rows are intentional.) The set is named after the file (extension removed) and then goes through the JSON import rules (name collision prompt, new ids, default settings). Zero destinations: "no destinations found in CSV".

The origin of the CSV format is not documented.

## Out of scope

- Syncing between devices, accounts.
- Map display.
- Per-set history cap.
- Storing the user's location.
