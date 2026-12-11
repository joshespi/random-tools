> Delete this file once every section below is done (or moved elsewhere). Remove a section as soon as it's completed.

# Storyvoice and deploy tests

The repo has no tests. CI (`.github/workflows/ci.yml`) only lints PHP, runs `bash -n scripts/deploy.sh`, `node --check storyvoice/server.mjs`, `python3 -m py_compile storyvoice/kokoro_tts.py`, checks the built CSS is fresh, and builds the Docker images. The sections below add the first tests, aimed at the logic most likely to break quietly.

## Test harness for the Storyvoice server

- **Why:** `storyvoice/server.mjs` holds all the security and abuse logic (Host allowlist, Origin/CSRF check, rate limits, input validation, cleanup) and none of it is tested. It can't be imported in a test today because it runs `mkdir`, starts a `setInterval`, and calls `server.listen()` at module load.
- **Where:** `storyvoice/server.mjs`; new `storyvoice/test/` folder; `storyvoice/package.json` (new, `"type": "module"`, a `test` script; no dependencies needed).
- **Proposed approach:** use Node's built-in `node:test` + `node:assert` (no new tooling). Make the module testable with the smallest change: export a `createServer()` (returns the `http.Server` without listening) and only call `listen()`/start the cleanup interval when run as the entry point (`import.meta.url === pathToFileURL(process.argv[1]).href`). Point the audio dir at a temp folder via env (e.g. `SV_AUDIO_DIR`) so tests don't touch the repo. In tests, listen on port 0 and send requests with `fetch`, setting `Host`, `Origin`, `X-Forwarded-Host`, `X-Forwarded-For` headers explicitly. Stub Piper/ffmpeg by setting `PYTHON_BIN` to a tiny fake script (or test only paths that fail before spawning).
- **Door:** two-way. Internal refactor plus new test files; the container still runs `node server.mjs`.
- **Risks / open questions:** keep the export surface minimal so the Dockerfile and healthcheck don't change. Decide whether `storyvoice/test/` should be excluded from the image via `.dockerignore` (yes).
- **Suggested scope:** in: harness + the cases below. Out: end-to-end tests that run real Piper (slow, needs voices).
- **Cases to cover:**
  - Host allowlist: request with `Host: evil.test` → 403; `Host: storyvoice:43188` → passes.
  - CSRF: POST `/api/generate` with no `Origin` → 403; `Origin: http://evil.test` with `X-Forwarded-Host: example.com` → 403; matching origin → passes the check; a client-sent `X-Forwarded-Host: evil.test, example.com` only trusts the last entry.
  - Content type: POST without `application/json` → 415. Body over `rawBodyLimit` → 413. Invalid JSON → 400.
  - Validation → 400: empty/whitespace text, text over `SV_MAX_CHARS`, unknown voice, speed outside 0.65–1.5, pause outside 0–2, non-string or >150-char title.
  - Busy: a second generate while one is active → 409.
  - Rate limits: with `SV_PER_IP_PER_HOUR=2`, the third request from the same last `X-Forwarded-For` entry → 429 with a minutes message; a different IP still passes until `SV_GLOBAL_PER_HOUR`; a spoofed first `X-Forwarded-For` entry doesn't change the counted IP.
  - `/api/status` returns `voices`, `busy`, `maxChars`, `ttlHours`, honoring env overrides.
  - `/api/jobs/<unknown>` → 404. `/audio/<bad name>` → 404; `/audio/../x` style paths never reach the filesystem.
  - Cleanup: an MP3 older than `SV_AUDIO_TTL_HOURS` is deleted and its job forgotten; a fresh one stays; idle IPs are dropped from the rate-limit map (export `cleanup` or trigger it via the test hook).
  - Cancel: `/api/cancel` for the active job marks it cancelled; for an unknown id returns `{ok:true}` and changes nothing.
  - Voices: with only some model files present under the test voices dir, `/api/status` lists only installed voices, and each entry has exactly `id`, `name`, `description` (no `engine`, `lang`, `files`). A generate request for a known but uninstalled voice → 400.
  - Engine args: with `PYTHON_BIN` pointing at a fake script that logs its argv, a Kokoro voice runs `kokoro_tts.py` with `--voice <id> --lang <lang> --speed <speed> --pause <pause> --output <job>.wav`; a Piper voice runs `-m piper` with `--length_scale 1/speed` and `--sentence_silence <pause>`.
- **Test command:** `cd storyvoice && node --test` (then add a `Test Storyvoice server` step to the `check` job in `ci.yml`).

## deploy.sh rollback logic

- **Why:** `scripts/deploy.sh` decides whether `--rollback` is allowed from `.deploy-previous` (`<from> <to> <state>`). A mistake there either refuses a needed rollback or rolls a healthy site back a version. Today only `bash -n` checks it.
- **Where:** `scripts/deploy.sh` (rollback branch, the `.deploy-previous` writes, the rebuild-path check).
- **Proposed approach:** a bash test script (plain bash with asserts, or `bats` if the user is OK adding it — ask first) that builds a throwaway git repo with two commits, copies `deploy.sh` in, and puts fake `docker` and `curl` scripts first on `PATH` (exit 0 or 1 on demand, and log their args). Run with `--no-pull` / `DEPLOY_REF` against the local repo as `origin`.
- **Door:** two-way. Test-only.
- **Risks / open questions:** needs `flock` (Linux; run in CI on ubuntu, not on Windows). Bats adds a dev dependency; plain bash keeps it zero-install.
- **Suggested scope:** in: the cases below. Out: testing the real `deploy-app` forced command on the server.
- **Cases to cover:**
  - Successful deploy writes `<before> <after> ok`; a no-op deploy (same commit) leaves `.deploy-previous` untouched.
  - Failed health check leaves `<before> <after> pending` and exits 1.
  - `--rollback` after a pending failure checks out `<from>` and writes `rolled-back`; a second `--rollback` refuses.
  - `--rollback` when state is `ok`, or when HEAD isn't `<to>`, refuses with the "nothing to roll back" message.
  - Edited tracked file blocks a pulling deploy; `--no-pull` allows it.
  - Changes under `storyvoice/`, `apache/`, `Dockerfile`, `docker-compose.yml` trigger `up -d --build`; a `src/`-only change doesn't.
- **Test command:** `bash scripts/test-deploy.sh` (add as a CI step in the `check` job).

## Kokoro script tests

- **Why:** `storyvoice/kokoro_tts.py` decides where pauses go (sentence splitting, with a merge after abbreviations and initials) and writes the WAV atomically via a `.part` file. A regex change can silently put pauses mid-sentence or drop text, and none of it is tested.
- **Where:** `storyvoice/kokoro_tts.py` (`split_sentences`, `ABBREVIATION`, `main`); new `storyvoice/test/test_kokoro_tts.py`.
- **Proposed approach:** Python stdlib `unittest`, no new tooling. `split_sentences` is importable without numpy/onnxruntime (those imports are inside `main`), so its tests run anywhere. For `main`, either run it inside the built image, or inject a fake `kokoro_onnx.Kokoro` via `sys.modules` and skip when numpy/soundfile are missing (`unittest.skipUnless`).
- **Door:** two-way. Test-only. Keep `storyvoice/test/` out of the image (the `.dockerignore` allowlist already excludes it).
- **Risks / open questions:** CI's `check` job has python3 but not numpy/soundfile; decide whether the `main` tests run in the `docker-build` job (`docker compose run --rm storyvoice python -m unittest ...`) or stay skipped in CI.
- **Suggested scope:** in: the cases below. Out: audio-quality checks or running the real Kokoro model.
- **Cases to cover:**
  - Splits on `.`, `!`, `?`, `…`, closing quotes/brackets after punctuation, and blank-line paragraph breaks.
  - Does not split after `Mr.`, `Mrs.`, `Dr.`, `St.`, `e.g.`, `i.e.`, or single initials (`J. R. R. Tolkien`); does split after a normal word.
  - Drops pieces with no word characters (`...`, `—`); empty or whitespace-only input → no sentences, and `main` exits 1 with `no speakable text in input`.
  - `main` with a fake engine: output WAV is mono PCM_16 at the engine's sample rate, length = sum of sentence samples + one pause per sentence; no `.part` file is left behind.
  - `main` when the fake engine raises on the second sentence: exit 1, stderr starts with `kokoro_tts:`, neither `--output` nor `.part` exists.
- **Test command:** `cd storyvoice && python -m unittest discover -s test` (add a CI step once it exists).
