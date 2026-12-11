> Delete this file once every section below is done (or moved elsewhere). Remove a section as soon as it's completed.

# Storyvoice refactors

Follow-ups found while reviewing the Storyvoice sidecar (`storyvoice/`, `src/storyvoice.php`, `apache/storyvoice-proxy.conf`) and the CI deploy setup. Each section is independent.

## Split job status into state + phase

- **Why:** `job.status` carries both machine state (`ready`, `error`, `cancelled`) and display text (`Speaking your story`, `Creating your MP3`). The page string-compares the sentinels and shows everything else as `status + '…'`, so renaming a phase label can silently break polling. `job.cancelled` also duplicates the `cancelled` status.
- **Where:** `storyvoice/server.mjs` (`generate`, job creation in `/api/generate`, `/api/jobs/:id` response); `src/storyvoice.php` (`check()`).
- **Proposed approach:** job gets `state: 'running'|'ready'|'error'|'cancelled'` and `phase: string` (display only). `/api/jobs/:id` returns both. Page branches on `state`, displays `phase`. Keep `job.cancelled` only if it's needed as the cancel request flag between `run()` and `generate()`; otherwise derive it.
- **Door:** two-way. Server and page live in the same repo and ship in the same deploy. Only risk is a browser holding an old page while the server updates; the page is network-first in `src/sw.js`, so a reload fixes it. Optionally have the server still send `status` for one release.
- **Risks / open questions:** keep the old `status` field for one deploy, or cut over at once?
- **Suggested scope:** in: server job shape, jobs endpoint, page polling. Out: any new states or progress percentages.

## Stream TTS output into ffmpeg

- **Why:** `generate()` writes a full WAV to disk with Piper or Kokoro, then runs ffmpeg on it, strictly one after the other. That is ~10 MB of temp I/O per minute of audio and doubles wall time on long chapters.
- **Where:** `storyvoice/server.mjs` `run()` and `generate()`; `storyvoice/kokoro_tts.py` (writes the WAV via `soundfile`).
- **Proposed approach:** run piper with raw output to stdout (`--output-raw` / `--output_file -`, check piper-tts 1.8.0 flags) and pipe it into `ffmpeg -f s16le -ar <rate> -ac 1 -i - ... out.mp3`. Read the sample rate per voice from `voices/<id>.onnx.json` (`audio.sample_rate`; lessac-medium is 22050, alan-low 16000) once at startup. For Kokoro (24000 Hz), give `kokoro_tts.py` an option to write raw s16le PCM to stdout instead of a WAV; it already streams sentence by sentence, so this keeps memory flat. Note `run()` currently ignores child stdout. `run()` needs to manage two children: kill both on cancel/timeout, reject if either exits non-zero, keep the "Speaking"/"Creating" phase text (or merge into one phase).
- **Door:** two-way. Internal to the sidecar; output format unchanged.
- **Risks / open questions:** stderr from both processes; backpressure; a partial MP3 left behind on failure must still be deleted. Verify output quality matches the WAV route.
- **Suggested scope:** in: server pipeline + cancel/error handling. Out: changing codec settings or voices.

## Cache the CI Docker build

- **Why:** the `docker-build` job in `.github/workflows/ci.yml` runs `docker compose build` cold on every push and PR: apt-get, `pip install piper-tts kokoro-onnx soundfile`, and ~470 MB of voice-model downloads (Piper from Hugging Face, Kokoro ~350 MB from GitHub releases). Minutes of runner time for nothing when `storyvoice/` didn't change.
- **Where:** `.github/workflows/ci.yml` (`docker-build` job; `deploy` has `needs: docker-build`).
- **Proposed approach:** either add `docker/setup-buildx-action` + `docker/bake-action` (reads the compose file) with `cache-from/cache-to: type=gha,mode=max`, or gate the job with a paths filter (`storyvoice/**`, `apache/**`, `Dockerfile`, `docker-compose.yml`). Caching is the safer choice; a paths filter means `deploy` must tolerate a skipped `docker-build` (`if: always() && ...` with explicit result checks).
- **Door:** two-way. CI-only.
- **Risks / open questions:** GHA cache is 10 GB per repo; voice layers are large but stable. Pin action versions.
- **Suggested scope:** in: docker-build job. Out: changes to the deploy job beyond what the chosen route needs.

## Gate deploys on the storyvoice healthcheck

- **Why:** `scripts/deploy.sh` only curls the web container after `docker compose up`. The storyvoice image has a `HEALTHCHECK`, but a broken storyvoice container still reports a successful deploy.
- **Where:** `scripts/deploy.sh` (the `up -d` call and the health-check loop); `docs/deploy-runner.md` describes the health check.
- **Proposed approach:** use `docker compose up -d --wait` (optionally `--wait-timeout 120`) so compose blocks until every service with a healthcheck is healthy, and treat failure like the current failed curl (roll back). Keep the web curl or drop it if web gets its own healthcheck.
- **Door:** two-way in code, but it changes deploy behavior: a deploy that "succeeded" before will now fail and roll back if storyvoice is unhealthy. Check the runner's Docker Compose version supports `--wait` (v2.1.1+).
- **Risks / open questions:** storyvoice `start-period` is 15s; first boot after a rebuild may need a longer timeout. Should an unhealthy storyvoice roll back the whole site, or only warn?
- **Suggested scope:** in: deploy.sh health gating + docs. Out: adding a healthcheck to the web image (separate decision).

## Move deploys off a persistent self-hosted runner

- **Why:** the repo is public and `.github/workflows/ci.yml` runs on `pull_request`. A fork PR runs its own copy of the workflow, so it can add a job with `runs-on: [self-hosted, homelab, random-tools]` and execute code as the `runner` user, which holds `/home/runner/.ssh/deploy` and reaches the LAN. The runner is persistent, so a compromise can also tamper with later real deploys. The only guard today is GitHub's fork-PR approval setting (as of 2026-12-07 it was `first_time_contributors`; it should be "Require approval for all external contributors" — the owner changes that in GitHub, not in code).
- **Where:** `.github/workflows/ci.yml` (`deploy` job), `docs/deploy-runner.md`, the homelab runner host, `/usr/local/bin/deploy-app` on core-services.
- **Proposed approach:** pick one:
  1. Server pulls: a small timer/webhook on core-services that deploys only `v*` tags on main (verify the webhook signature, or poll `git ls-remote --tags`). No runner at all.
  2. GitHub-hosted runner reaching the server over Tailscale/WireGuard, with the SSH key as a `production` environment secret restricted to `main` and `v*` tags.
  3. Minimum: an ephemeral/JIT runner (fresh per job), running as an account that only gets the key for the deploy job.
  Shared with tvtime, omnigeek, the ledger and joshespi-site (same runner pattern per `docs/deploy-runner.md`), so solve it once for all of them.
- **Door:** one-way-ish. **Hits:** how production deploys for this and the sibling repos. **Worst case:** deploys stop working until the new path is set up; noticed when a tag doesn't go live. **Way back:** keep the current runner registered (but idle) until the new path has deployed successfully a few times. **Make it two-way:** run the new path in parallel first, then remove the old runner.
- **Risks / open questions:** which option fits the homelab; whether the other repos are public too; where the deploy-label path (merged PR with `deploy` label) fits a server-pull model.
- **Suggested scope:** in: deploy trigger path and docs for this repo, with a note for the sibling repos. Out: changing `scripts/deploy.sh` itself.

## Re-measure Kokoro memory and right-size the cap

- **Why:** `SV_MEM_LIMIT` was raised from 1g to 3g because a 20,000-character Kokoro narration peaked around 820 MB when `kokoro_tts.py` held every sentence in RAM. It now streams each sentence to the WAV, so the real peak should be roughly the model plus one sentence. The 3g default may be far more than needed on a shared host.
- **Where:** `docker-compose.yml` (`mem_limit`), `README.md` (env var table, `SV_MEM_LIMIT` row), `storyvoice/kokoro_tts.py`.
- **Proposed approach:** build the image, run a 20,000-character narration with each Kokoro voice under `docker stats` (or read `memory.peak` from the container's cgroup), and do the same with Piper. Set the default to the measured peak plus ~50% headroom, and update the README note with the new figure. While measuring, also record wall time against `JOB_TIMEOUT_MS` (20 min) at `SV_CPUS=2`, since Kokoro is now the default voice.
- **Door:** two-way. A compose default; `.env` can override it. Too low a cap shows up as OOM-killed jobs ("Audio engine failed (null)").
- **Risks / open questions:** onnxruntime's arena can hold memory after peaks; measure the full run, not one sentence. If 20k chars exceeds the timeout, lower `SV_MAX_CHARS` for Kokoro or raise the timeout.
- **Suggested scope:** in: measurement, compose default, README note. Out: changing engines or models.
