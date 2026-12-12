# Manual checks

Browser checks for flows the unit tests (`npm test`, `cd storyvoice && node --test`, `bash scripts/test-deploy.sh`, `bash scripts/test-deploy-pull.sh`) don't reach. Run them before a release against `docker compose up -d --build` (http://localhost:8083) or the dev stack (`docker compose -f docker-compose.yml -f compose.dev.yml up`). Start each page with cleared site data unless a step says otherwise.

## Weighted Picker

- Rename an option that has history with decay on: its chance stays reduced.
- Rename an option to another option's name: rejected with a toast, the old name stays.
- Rename a set: history and settings follow it.
- New/rename set: a blank or whitespace name does nothing; renaming a set to its own name does nothing and shows no toast; a taken name (including `__proto__`) is rejected with a toast.
- Delete a saved origin listed above the selected one: the selection stays on the same origin. Delete the selected origin: the origin resets to My location.
- Import JSON with `"lat": null`: the option shows no location.
- Import CSV with `./Area` rows, a blank weight (becomes 100) and a decimal weight (rounds).
- Switch set while the pick reel is spinning: the pick is logged under the set it was drawn from.
- Reset while the pick reel is spinning: the reset history stays empty.
- Focus the Settings `<summary>` and press Space: settings toggle, no pick.
- With old data only in `randomizer_picker_v1`: the page shows it after reload, `randomizer_picker_v2` is written and `randomizer_picker_v1` is unchanged.

## Other pages

- Dice: set `localStorage.randomizer_dice_v1 = {"config":{"sides":6}}` and reload: the page loads with empty history, count 1, modifier 0. Typing `-3` in Modifier shows `1d6-3`; clearing the field and tabbing away restores `0`.
- Coin: `randomizer_coin_v1 = {"heads":2}` loads with heads 2 and an empty streak. Clicking Reset while a flip animates does nothing.
- Passphrase/keygen: double-click a copy button within 1.5 s: the label returns to `copy`, not `copied`.
- Passphrase: after one online visit, the page still generates passphrases offline (word list served by the service worker).
- Storyvoice (needs the sidecar): click Cancel immediately after Generate: the job ends cancelled (status box closes, no error toast). Import .txt with text already present: a confirm dialog appears and Cancel keeps the text. A finished MP3 plays and seeks in Safari.
- Meme: drag text from elsewhere into the layer textarea: it inserts. Drop an image anywhere: it becomes the background. Drop a link outside a text field: the page does not navigate. Layer rows are reachable with Tab and selectable with Enter.
- Keyboard: Tab to any range slider: the copper focus ring is visible.
- Reduced motion (OS setting on): dice, coin and the picker reel show results without the long animation.
