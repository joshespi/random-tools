> Delete this file once every section below is done (or moved elsewhere). Remove a section as soon as it's completed.

# Run the new tests in CI

## Add the new test suites to ci.yml

- **Why:** the repo now has four test suites (picker unit tests, Storyvoice server tests, Kokoro script tests, deploy.sh rollback tests), but CI runs none of them. The owner edits `.github/workflows/ci.yml` by hand (Claude's edits are blocked by permission settings; retried 2026-12-11).
- **Where:** `.github/workflows/ci.yml`, `check` and `docker-build` jobs.
- **Proposed approach:** paste these steps.
  - At the end of the `check` job (after "Check Kokoro script syntax"):
    ```yaml
          - name: Test picker logic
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

## Cover Picker reel timing and Storyvoice Unicode previews in the browser

- **Why.** The Picker unit suite covers IDs and decay, and the Storyvoice server suite covers character limits. Neither exercises the browser code that records a pick after the reel or trims an opening preview.
- **Where.** `src/picker.php`, `doPick`, and `src/storyvoice.php`, `openingOf` and `generate`.
- **Proposed approach.** Start with a browser smoke check. Add automated cases if the branch gains a browser harness. Reuse an existing harness if the branch is integrated into another checkout first.
- **Door.** Two-way. Test coverage only.
- **Risks and open questions.** Use a fixed Picker choice so the test does not depend on randomness. Intercept Storyvoice's generate request so the preview check does not require a real narration.
- **Suggested scope.** Switch sets while a pick animates and verify the history belongs to the starting set. Reset while a pick animates and verify the cleared history stays empty. Preview 500 and 501 emoji and text with punctuation around the cutoff. Verify short previews remain intact, long previews contain whole code points, and the punctuation breakpoint is measured in code points.
- **Verification.** Run `docker compose up -d`, then check Picker and Storyvoice at `http://localhost:8083` using the cases above.
