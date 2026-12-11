# Weighted Picker spec

Source of truth for what `src/picker.php` and `src/assets/picker-core.js` do. If the code and this file disagree, fix one of them.

## Overview

A single-page tool. Options have weights; the tool picks one at random, favouring higher weights. All state lives in the browser's `localStorage`. Nothing is sent to the server.

## Behaviors

### Sets

- A set is a named list of options. Set names are unique (exact match); creating or renaming to a taken name is rejected with a toast.
- Users can create, rename, and delete sets. The last remaining set cannot be deleted.
- "Reset to defaults" (after confirmation) replaces everything with the default `Lunch` set and clears history.
- The current set and the "don't repeat last pick" toggle are persisted.
- Renaming a set keeps its id, so its history and settings follow it.

### Options

- Fields: name, integer weight, optional day-of-week bonuses, optional location (lat/lng), optional area.
- Weight is a whole number, 0 or more. Invalid input becomes 1. New options added by hand default to weight 1.
- Weight 0 means skipped always. A day bonus cannot revive it.
- Day bonuses are whole numbers added to the base weight on that weekday. Effective weight is `max(0, base + bonus)`. An effective weight of 0 means skipped today.
- Option names inside a set must be unique when renamed (rejected with a toast). Adding an option by hand or importing does not check for duplicate names.
- Renaming an option keeps its id, so its history still counts toward decay.

### Pick

- Effective weight of an option: `eff = max(0, base + dayBonus) * decayFactor * distanceFactor` (base 0 gives 0).
- One option is chosen with probability `eff / sum(eff)` over options with `eff > 0`.
- If no option has `eff > 0`, nothing is picked and a message is shown.
- "Don't repeat last pick": when on, the option most recently picked in this set is left out, unless that would leave nothing to pick from.
- After the pick, a slot-reel animation (about 1.5 s) lands on the result, then a history entry is added.
- History holds the most recent 200 picks across all sets. The oldest entry is dropped first. "Clear history" empties it.

### Decay (per set, off by default)

Decay lowers the weight of options picked recently. A half-life is the time it takes an effect to fall to half strength.

- Each past pick of the option (same set, same option id) multiplies its weight by `1 - strength * 0.5^(daysAgo / halfLifeDays)`.
- `daysAgo` is measured from the pick's timestamp to now, in days, never below 0.
- Picks older than 5 half-lives are ignored.
- Strength: 0 to 100% (stored as 0 to 1). Default 60%.
- Half-life: 0.1 to 365 days. Default 3.
- Values outside the ranges are clamped; non-numbers fall back to the default.

### Distance (per set, off by default)

- Factor: `0.5^(miles / halfMiles)`, where `miles` is the haversine distance from the origin to the option. Haversine is the standard formula for straight-line distance between two lat/lng points on a sphere; the earth radius used is 3958.8 miles.
- `halfMiles`: 0.1 to 1000 (clamped). Default 3.
- Origin is one of:
  - `me`: browser geolocation, requested when the user clicks "Use my location". Never persisted.
  - a saved named origin (name plus lat/lng) stored in the set's settings.
  - another option in the set that has coordinates.
- Factor is 1 when the option has no coordinates, or the origin has no location (for example `me` before location is shared, or after a page reload).
- Saved origins need a name and valid coordinates. Deleting the selected origin switches the origin to `me`.

### Chance display

- Each option row shows its percent chance today: `eff / sum(eff)`, rounded. Rows with `eff` 0 show "skip".
- The tooltip shows the breakdown: base, day bonus, decay factor, distance factor (with miles), and the result. Decay and distance parts appear only when those features are on.
- After a pick, the result shows the chance the picked option had.

### Import and export

- Export: downloads the current set as JSON (format below). The file name is the set name with unsafe characters replaced by `_`, plus `_options.json`.
- JSON import: file must contain an `options` array. Invalid files are rejected with a toast. Accepts both the old flat shape and the current shape (see Inputs and outputs).
- CSV import: creates a set named after the file (extension removed). See CSV format.
- If the imported set's name is already taken, the user is prompted for a new name (default: name + " 2"). Cancelling, or entering another taken name, aborts the import.
- Imported options with an empty name are dropped. Imported sets become the current set. History is never imported.

## Inputs and outputs

### localStorage

Key `randomizer_picker_v2`:

```json
{
  "version": 2,
  "current": "<setId>",
  "avoidLast": true,
  "sets": {
    "<setId>": {
      "id": "<setId>",
      "name": "Lunch",
      "options": [
        {
          "id": "<optionId>",
          "name": "Thai",
          "weight": 2,
          "days": { "5": 3 },
          "location": { "lat": 40.2338, "lng": -111.6585 },
          "area": "Downtown"
        }
      ],
      "settings": {
        "decay": { "on": false, "strength": 0.6, "halfLifeDays": 3 },
        "distance": { "on": false, "halfMiles": 3, "origin": "me" },
        "origins": [
          { "id": "<originId>", "name": "Office", "location": { "lat": 40.2, "lng": -111.6 } }
        ]
      }
    }
  },
  "history": [
    { "setId": "<setId>", "optId": "<optionId>", "set": "Lunch", "pick": "Thai", "ts": 1760000000000 }
  ]
}
```

- Ids are UUIDs from `crypto.randomUUID()`. On plain-http pages (where that is unavailable) a timestamp-plus-random string is used.
- `days` keys are weekday numbers `0` (Sunday) to `6` (Saturday); values are non-zero whole numbers. A zero bonus is removed.
- `location` and `area` are omitted when not set.
- `distance.origin` is `me`, `origin:<originId>`, or `opt:<optionId>`. A `origin:` value that matches no saved origin resets to `me`.
- `history[].set` and `history[].pick` are names kept for display; decay matches on `setId` and `optId` only.
- On load, stored state is cleaned: missing ids are generated, settings are clamped to their ranges, a `current` that does not exist becomes the first set. State with no usable sets is treated as missing.

### Migration from v1

Key `randomizer_picker_v1` is read only when no usable v2 state exists. It is never written or deleted, so reverting the code still finds the old data. After migration the result is saved under the v2 key.

v1 shape: `sets` keyed by set name (each value an options array), `settings` keyed by set name, `current` (a set name), `history`, `avoidLast`.

Rules:

- Every set and option gets a new id. Set names stay the same.
- v1 settings per set are upgraded: `origin:<index>` becomes `origin:<originId>`; `opt:<optionName>` becomes `opt:<optionId>`; origins get ids; flat `lat`/`lng` become `location: { lat, lng }`.
- Option `area` stays a flat string.
- Flat `lat`/`lng` on options become `location`. Invalid or blank coordinates mean no location.
- `current` is mapped by set name; if it does not match, the first set is used.
- History rows are mapped by set name and option name to `setId`/`optId`. Rows whose set or option no longer exists are kept with `null` ids: they still show in the history list but never count toward decay. Timestamps are kept as is.

### JSON export and import format

Export writes:

```json
{
  "id": "<setId>",
  "name": "Lunch",
  "options": [ { "id": "...", "name": "Thai", "weight": 2, "days": {}, "location": { "lat": 0, "lng": 0 }, "area": "..." } ],
  "settings": { "decay": {}, "distance": {}, "origins": [] }
}
```

Import accepts that shape and the older one:

- Old shape: no ids; options have flat `lat`/`lng`; `distance.origin` may be `origin:<index>` or `opt:<optionName>`; `settings` may be missing (defaults are used).
- `id` fields are optional. Any set or option id that is missing, or already used by an existing set or option, is replaced with a new one. A `distance.origin` of `opt:<id>` follows its option's new id.
- `"lat": null`, blank, or out-of-range coordinates give an option with no location (not 0,0).
- Settings are clamped as described above.
- Option fields: `name` (trimmed, required), `weight` (whole number, 0 or more, invalid becomes 1), `days`, `location` or flat `lat`/`lng`, `area` (trimmed, dropped if empty).

### CSV format

First non-blank line is the header. Header names are case-insensitive. Fields can be quoted with `"`; a doubled `""` inside quotes is a literal quote. A leading byte-order mark is ignored.

| Column | Required | Meaning |
|---|---|---|
| `destination` | yes | Option name. Rows with a blank name are skipped. |
| `weight` | no | Whole-number weight. Blank or missing column = 100. An explicit `0` stays 0. Non-numeric = 100. Negative becomes 0. |
| `area` | no | Area for this row. |
| `lat` | no | Latitude. |
| `lng`, `lon`, or `long` | no | Longitude. |

- A location is set only when both a lat and a lng column exist and both values are valid.
- Area rows: a row whose first cell starts with `./` sets the area (the text after `./`) for the rows below it, until the next `./` row. It is not an option. A row's own `area` cell, if filled, wins over the current area row.
- Fully blank rows are skipped.
- If there is no `destination` column, or no usable rows, the import fails with a toast.

Example:

```csv
destination,weight,lat,lng
./Downtown
Thai,,40.2338,-111.6585
Cafe Rio,50,40.23,-111.66
./North
Pizza,0,,
```

### Accepted coordinate text

Used for the option "location" field and saved origin coordinates.

- Two numbers separated by anything, such as `40.2338, -111.6585` (the Google Maps right-click copy format). Each number is an optional minus sign, digits, and an optional decimal part.
- Latitude between -90 and 90; longitude between -180 and 180.
- Blank clears the location. Anything else (not exactly two numbers, out of range) is rejected with a toast.

## Constraints

- No server calls. Everything is computed and stored in the browser.
- Browser geolocation is never stored: not in `localStorage`, not in exports. It is held in memory only.
- Settings are clamped on load, edit, and import: decay strength 0 to 100%, half-life 0.1 to 365 days, distance half-distance 0.1 to 1000 miles.
- Weights are whole numbers, 0 or more. Day bonuses are whole numbers (may be negative).
- History is capped at 200 entries across all sets.
- Set names are unique. Name collisions on import prompt for a new name.
- Data lives per browser and per site origin; clearing site data erases it.

## Out of scope

- Syncing between devices.
- Accounts.
- Map display.

## Manual release checks

Run by hand in the browser until there are E2E (end-to-end) tests.

- Rename an option that has history with decay on: its chance stays reduced.
- Rename an option to another option's name: rejected with a toast.
- Rename a set: history and settings follow it.
- Delete a saved origin above the selected one: selection stays on the same origin.
- Import JSON with `"lat": null`: option shows no location.
- Import an old (v1-style, flat lat/lng, no ids) JSON export: imports correctly.
- Import CSV with `./Area` rows and blank weights.
- First load with only old v1 data: sets, settings and history carry over; v1 key unchanged.

## Open questions (owner)

- Where did the CSV format come from (an existing spreadsheet export)? Is the `./Area` row convention and blank weight = 100 intentional, given manual adds default to weight 1?
- Should history be capped per set instead of 200 across all sets? With many sets, decay data for a set can fall off early.
- Should "Use my location" switch the origin to "My location" even when a saved origin was selected?
- Is weight 0 meant as "disabled" permanently, distinct from "skipped today"?
