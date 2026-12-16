> Delete this file once every section below is done (or moved elsewhere). Remove a section as soon as it's completed.

# Storyvoice and Picker test follow-ups

## Cover Picker reel timing and Storyvoice Unicode previews in the browser

- **Why.** The Picker unit suite covers IDs and decay, and the Storyvoice server suite covers character limits. Neither exercises the browser code that records a pick after the reel or trims an opening preview.
- **Where.** `src/assets/picker.js`, `doPick`, and `src/storyvoice.php`, `openingOf` and `generate`.
- **Proposed approach.** Start with a browser smoke check. Add automated cases if the branch gains a browser harness. Reuse an existing harness if the branch is integrated into another checkout first.
- **Door.** Two-way. Test coverage only.
- **Risks and open questions.** Use a fixed Picker choice so the test does not depend on randomness. Intercept Storyvoice's generate request so the preview check does not require a real narration.
- **Suggested scope.** Switch sets while a pick animates and verify the history belongs to the starting set. Reset while a pick animates and verify the cleared history stays empty. Preview 500 and 501 emoji and text with punctuation around the cutoff. Verify short previews remain intact, long previews contain whole code points, and the punctuation breakpoint is measured in code points.
- **Verification.** Run `docker compose up -d --build`, then check Picker and Storyvoice at `http://localhost:8083` using the cases above.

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
