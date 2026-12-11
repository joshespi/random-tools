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
