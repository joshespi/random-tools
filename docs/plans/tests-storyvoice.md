> Delete this file once every section below is done (or moved elsewhere). Remove a section as soon as it's completed.

# Run the new tests in CI

## Add the new test suites to ci.yml

- **Why:** the repo now has four test suites (picker and read-aloud unit tests, Storyvoice server tests, Kokoro script tests, deploy.sh rollback tests), but CI runs none of them. The owner edits `.github/workflows/ci.yml` by hand (Claude's edits are blocked by permission settings; retried 2026-12-11).
- **Where:** `.github/workflows/ci.yml`, `check` and `docker-build` jobs.
- **Proposed approach:** paste these steps.
  - At the end of the `check` job (after "Check Kokoro script syntax"):
    ```yaml
          - name: JS unit tests (picker, read aloud)
            run: node --test tests/js

          - name: Test Storyvoice server
            working-directory: storyvoice
            run: node --test

          # main() tests skip here (no numpy/soundfile); they run in docker-build.
          - name: Test Kokoro sentence splitting
            working-directory: storyvoice
            run: python3 -m unittest discover -s test

          - name: Test deploy script rollback logic
            run: bash scripts/test-deploy.sh
    ```
  - The `docker-build` step ("Test Kokoro script in the image") is folded into the replacement job in `refactor-storyvoice.md` ("Cache the CI Docker build"); paste that instead.
- **Door:** two-way. CI-only.
- **Risks / open questions:** `scripts/test-deploy.sh` needs `flock` (present on ubuntu runners). Confirm the `docker compose run` step doesn't start the storyvoice server (the explicit command replaces `CMD`).
- **Suggested scope:** in: the four `check` steps. Out: the docker-build job (see `refactor-storyvoice.md`).

## Shared sentence-splitter cases for JS and Python

- **Why:** `splitSentences` in `src/assets/readaloud-core.js` is a hand port of `split_sentences` in `storyvoice/kokoro_tts.py` (the browser and the Kokoro container can't share code). Both files carry a "change both together" comment, but nothing fails if they drift, and then read-aloud sentence boundaries stop matching MP3 pauses.
- **Where:** `tests/js/readaloud-core.test.js` (the `split(...)` cases), `storyvoice/test/test_kokoro_tts.py` (its splitter cases), and the Docker build context in `docker-compose.yml` / `storyvoice/Dockerfile` (Kokoro tests also run inside the image).
- **Proposed approach:** move the input → expected-sentences cases into one JSON file (for example `storyvoice/test/sentence-cases.json`, inside the storyvoice build context so the image test can read it). The JS test reads it with `fs` and compares `splitSentences(input).map(s => s.text)`; the Python test compares `split_sentences(input)`. Keep the one known difference out of the shared file: Python joins abbreviation pieces with a single space, JS keeps the original whitespace (cases with runs of spaces after an abbreviation stay runtime-specific).
- **Door:** two-way. Tests only.
- **Risks / open questions:** confirm the fixture path is in the image (check `.dockerignore`). Decide whether each suite keeps its runtime-specific cases (offsets in JS, `main()` in Python) next to the shared ones.
- **Suggested scope:** in: shared cases + both loaders. Out: changing either splitter.
- **Cases to cover:** every current `split(...)` case in the JS test that also exists or should exist in Python (sentence ends, closing quotes/brackets, paragraph breaks, decimals, abbreviations, initials, unspeakable pieces, empty/blank input, non-ASCII letters).
- **Verify:** `node --test tests/js` and `cd storyvoice && python3 -m unittest discover -s test`.

## Unit test the read-aloud reader state

- **Why:** pause/resume, the silence between sentences, pausing just as a piece ends (the gap is parked until Resume), the `onerror` filter (pause-caused `interrupted`/`canceled` ignored, anything else stops with a toast) and the run counter guarding stale callbacks all live inline in `src/storyvoice.php` and have no test. These are the parts most likely to break across browsers.
- **Where:** `src/storyvoice.php`, functions `stopReading`, `speakItem`, `nextItem`, `waitGap`, `startReading`, `togglePause` (about lines 326-405).
- **Proposed approach:** move the reader into `src/assets/readaloud-core.js` as a small factory, e.g. `createReader({ speak, cancel, pause, resume, setTimeout, clearTimeout, now, getRate, getPauseMs, onChange })`, returning `{ start(items, sentences, voice), togglePause(), stop() }`. The page wires it to `speechSynthesis`, the DOM and real timers; tests pass fakes (a fake `speak` that records utterances and lets the test fire `onend`/`onerror`, fake timers and clock). Keep `speak` for the first piece synchronous inside `start()` (Safari needs speech started from the click).
- **Door:** two-way. Internal refactor plus tests; behavior must stay as the spec's "Read aloud (device voices)" section says.
- **Risks / open questions:** easy to change timing semantics while moving; check by hand in Safari and Chrome after the move (first piece from the click, Chrome resume after cancel, pause in gap).
- **Suggested scope:** in: the factory, page wiring, tests. Out: voice list loading (`fillDeviceVoices`) and UI markup.
- **Cases to cover:** gap only after `isSentenceEnd` pieces and none after the last; pause during speech calls `pause()`, resume calls `resume()`; pause during gap holds the remaining time and resume waits it out; pause landing as a piece ends parks the gap and resume continues once (no double speak); stop or a new start makes old `onend`/timer callbacks no-ops; `interrupted` while paused ignored, while playing stops and reports; rate read per piece.
- **Verify:** `node --test tests/js`.
