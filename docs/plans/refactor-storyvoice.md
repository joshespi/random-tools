> Delete this file once every section below is done (or moved elsewhere). Remove a section as soon as it's completed.

# Storyvoice refactors

Follow-ups found while reviewing the Storyvoice sidecar (`storyvoice/`, `src/storyvoice.php`, `apache/storyvoice-proxy.conf`) and the CI deploy setup. Each section is independent.

## Move deploys off a persistent self-hosted runner

- **Why:** the repo is public; a fork PR can add a job on the self-hosted runner and run code as the user that holds the deploy SSH key. The repo side of the fix is done: `scripts/deploy-pull.sh` (tested by `scripts/test-deploy-pull.sh`) and `deploy/systemd/random-tools-deploy.{service,timer}`.
- **Where:** core-services host, GitHub repo settings, `.github/workflows/ci.yml` (`gate`/`deploy` jobs), `docs/deploy-runner.md` section 6.
- **Proposed approach:** follow `docs/deploy-runner.md` section 6: deploy a tag that includes the script, install and enable the timer, run both paths in parallel for a few tag releases, switch to tag-only deploys, then remove the `gate`/`deploy` CI jobs, unregister the runner, drop the `random-tools` case from `deploy-app` and (once no sibling repo needs it) the deploy key. Keep GitHub "Require approval for all external contributors" on until then. Repeat for tvtime, omnigeek, the ledger and joshespi-site.
- **Door:** one-way-ish (changes how production deploys). Two-way while both paths run in parallel.
- **Risks / open questions:** needs the owner on the host; can't be done from the repo.
- **Suggested scope:** host switchover and CI cleanup only.

## Re-measure Kokoro memory and right-size the cap

- **Why:** `SV_MEM_LIMIT` was raised from 1g to 3g because a 20,000-character Kokoro narration peaked around 820 MB when `kokoro_tts.py` held every sentence in RAM. It now streams each sentence into ffmpeg, so the real peak should be roughly the model plus one sentence. The 3g default may be far more than needed on a shared host.
- **Where:** `docker-compose.yml` (`mem_limit`), `README.md` (env var table, `SV_MEM_LIMIT` row), `storyvoice/kokoro_tts.py`.
- **Proposed approach:** build the image, run a 20,000-character narration with each Kokoro voice under `docker stats` (or read `memory.peak` from the container's cgroup), and do the same with Piper. Set the default to the measured peak plus ~50% headroom, and update the README note with the new figure. While measuring, also record wall time against `JOB_TIMEOUT_MS` (20 min) at `SV_CPUS=2`, since Kokoro is now the default voice.
- **Door:** two-way. A compose default; `.env` can override it. Too low a cap shows up as OOM-killed jobs ("Audio engine failed (null)").
- **Risks / open questions:** onnxruntime's arena can hold memory after peaks; measure the full run, not one sentence. If 20k chars exceeds the timeout, lower `SV_MAX_CHARS` for Kokoro or raise the timeout.
- **Suggested scope:** in: measurement, compose default, README note. Out: changing engines or models.
