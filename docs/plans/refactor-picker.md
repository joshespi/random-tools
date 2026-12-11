> Delete this file once every section below is done (or moved elsewhere). Remove a section as soon as it's completed.

# Weighted Picker refactors

All work is in `src/picker.php` (vanilla JS inside a PHP page). State lives in browser localStorage under `randomizer_picker_v1`, and sets can be exported/imported as JSON. Every section here changes that stored shape, so each needs a load-time migration that upgrades old data and an import path that still accepts old JSON exports.

## Stable ids for options and sets

- **Why**: History rows (`{set, pick, ts}`) and the `opt:<name>` distance origin are keyed by mutable names. Renaming an option (`updateOption`) or a set (`renameCurrentSet`) has to hand-rewrite every reference. Any future name-keyed reference that misses a rewrite silently resets decay and "don't repeat last".
- **Where**: `src/picker.php`: `updateOption`, `renameCurrentSet`, `decayFactor`, `lastPickFor` / avoid-last logic in `doPick`, `resolveOrigin`, `renderOriginOptions`, `normalizeImportedOption`, `addImportedSet`, `exportSet`, history rendering.
- **Proposed approach**: Give each option an `id` (e.g. `crypto.randomUUID()`) and each set an id. History stores `setId` / `optId` (keep `pick` name for display). Origins use `opt:<id>`. Migrate on load: assign ids, then map existing history rows by current names. Exports include ids; imports regenerate ids if missing or colliding.
- **Door**: one-way. Blast radius:
  - **Hits**: every user's saved picker state in their own browser, and JSON exports they've shared.
  - **Worst case**: a bad migration drops history or settings; users notice decay resetting or sets vanishing.
  - **Way back**: none once saved, short of the user re-importing an export.
  - **Make it two-way?**: write migrated state to a new key (`randomizer_picker_v2`) and leave `v1` untouched, so a revert still reads old data.
- **Risks / open questions**: Should history keep working across a deleted-then-recreated option with the same name? Old exports have no ids.
- **Suggested scope**: In: options, sets, history, `opt:` origins, import/export. Out: saved-origin ids (next section, can land together).

## Stable ids for saved origins

- **Why**: Distance origin `origin:<index>` points into `settings.origins` by position, so `removeOrigin` must shift the index of the selected origin.
- **Where**: `src/picker.php`: `normalizeSettings` (origin regex and origins mapping), `resolveOrigin`, `renderOriginOptions`, `addOrigin`, `removeOrigin`.
- **Proposed approach**: Add `id` to each origin on `addOrigin` and during `normalizeSettings` (assign if missing). Encode as `origin:<id>`; `resolveOrigin` finds by id; `removeOrigin` becomes a splice plus "reset to `me` if it was selected". Migrate `origin:<index>` to the id at that index on load.
- **Door**: one-way (stored settings shape). Blast radius:
  - **Hits**: users with saved origins.
  - **Worst case**: selected origin resets to "My location"; distance weighting silently ignored until re-selected.
  - **Way back**: none for already-saved data.
  - **Make it two-way?**: same `v2` key approach as above; do both sections in one migration.
- **Risks / open questions**: None major.
- **Suggested scope**: In: origins only. Out: changing `me` / `opt:` encoding.

## Move per-set settings onto the set object

- **Why**: Settings live in a parallel map `state.settings[setName]`, so create, rename, delete and import each have to keep `state.sets` and `state.settings` in sync by hand. A miss orphans or loses settings.
- **Where**: `src/picker.php`: `defaultState`, load block after `loadJSON`, `settingsFor`, `promptNewSet`, `renameCurrentSet`, `deleteCurrentSet`, `addImportedSet`, `exportSet`, every `state.sets[...]` reader.
- **Proposed approach**: `state.sets[name] = { options: [...], settings: {...} }`. Every reader of `state.sets[x]` switches to `.options`. Migrate on load. Cheaper alternative if this is too much churn: one `moveSet(old, new)` / `dropSet(name)` helper that updates sets, settings and history together.
- **Door**: one-way (stored shape). Blast radius:
  - **Hits**: all saved picker state.
  - **Worst case**: options not found after migration; picker looks empty.
  - **Way back**: none once saved.
  - **Make it two-way?**: `v2` key, or do the helper-only alternative (two-way, no shape change).
- **Risks / open questions**: Worth doing only together with the ids work, since both need the same migration. Otherwise prefer the helper alternative.
- **Suggested scope**: In: state shape, migration, import/export. Out: UI changes.

## Group lat/lng/area into one location object

- **Why**: `lat`, `lng` and `area` travel together through `normalizeImportedOption`, `parsePickerCsv`, `hasCoords`, `formatLatLng`, `parseLatLng`, `updateOptionCoords` and `updateOptionArea` (a data clump). Each new location field means touching all of them.
- **Where**: `src/picker.php`: the functions above, plus `renderOptions` (details row), `weightBreakdown`, `resolveOrigin`, saved origins in `normalizeSettings`.
- **Proposed approach**: Store `opt.location = { lat, lng, area }` (and the same shape for saved origins). `hasCoords(loc)` and `formatLatLng(loc)` take the location. Migrate flat fields on load and on import; keep import accepting the flat shape and CSV columns.
- **Door**: one-way (stored shape and JSON export format). Blast radius:
  - **Hits**: saved options with coordinates or area; JSON exports shared with others.
  - **Worst case**: coordinates lost in migration; distance weighting silently stops for those options.
  - **Way back**: none once saved.
  - **Make it two-way?**: do it in the same `randomizer_picker_v2` migration as the ids work, keeping `v1` untouched; keep reading flat fields on import.
- **Risks / open questions**: Is `area` really a location field, or a free-form group label? If the latter, leave it flat.
- **Suggested scope**: In: options and saved origins, migration, import/export. Out: UI changes.

## Move picker JS into its own file

- **Why**: `src/picker.php` is ~930 lines mixing geo math, CSV parsing, settings normalization, weighting and rendering. Hard to read and impossible to unit test while it lives in an inline `<script>`.
- **Where**: `src/picker.php` inline script; possibly `src/assets/` for the new file; `src/includes/header.php` for shared helpers it depends on (`escHtml`, `showToast`, `loadJSON`, `saveJSON`, `pushCapped`, `promptText`, `confirmAction`, `downloadBlob`, `bindActionKey`).
- **Proposed approach**: Move pure logic (`toNum`, `toCoord`, `parseLatLng`, `normalizeSettings`, `haversineMiles`, `decayFactor`-style math, `parseCsvLine`, `parsePickerCsv`, `normalizeImportedOption`) into `src/assets/picker-core.js`; keep DOM/render code in the page or `picker.js`. This also unlocks the test plan (pure functions testable with Node's built-in `node --test`, no new tooling).
- **Door**: two-way. Internal move; same behavior and stored format. Check Apache/Docker serve the new file (`COPY src/` already covers `src/assets/`).
- **Risks / open questions**: Inline `onclick="..."` handlers need the functions on `window`; plain non-module scripts keep that working.
- **Suggested scope**: In: file split, no behavior change. Out: bundler, ES modules, framework.
