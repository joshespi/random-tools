> Delete this file once every section below is done (or moved elsewhere). Remove a section as soon as it's completed.

# Storyvoice refactors

Follow-ups found while reviewing the Storyvoice sidecar (`storyvoice/`, `src/storyvoice.php`, `apache/storyvoice-proxy.conf`) and the CI deploy setup. Each section is independent.

## Stream TTS output into ffmpeg: listen check

Code done and machine-checked 2026-12-11 against the real image: stdout is PCM-only for Piper and Kokoro, cancel and timeout kill every child and leave no MP3, Piper is ~13% faster at 20k chars (Kokoro unchanged). Left: a human listens to the streaming samples against the old WAV-then-ffmpeg samples (same text) and confirms they sound the same. Samples (gitignored, local only): `localonly/storyvoice-samples/*.mp3` (streaming) vs `localonly/storyvoice-samples/before/*.mp3` (old path); 20k/5k narrations in `localonly/storyvoice-samples/long/`. Runs are not bit-exact (Piper adds random noise, Kokoro varies run to run), so compare by ear.

## Cache the CI Docker build

- **Why:** the `docker-build` job in `.github/workflows/ci.yml` runs `docker compose build` cold on every push and PR (apt-get, pip installs, ~470 MB of voice models). Minutes of runner time for nothing when `storyvoice/` didn't change.
- **Where:** `.github/workflows/ci.yml`, `docker-build` job.
- **Status:** route chosen (GHA layer cache via bake). Claude's edit to ci.yml is blocked by permission settings, so the owner pastes it. Replace the whole `docker-build` job with the block below. It already includes the "Test Kokoro script in the image" step from `tests-storyvoice.md`, so skip that step there.
  ```yaml
    docker-build:
      name: Docker image builds
      runs-on: ubuntu-latest
      env:
        # Pins the image names compose expects, so `compose run` below reuses the baked images.
        COMPOSE_PROJECT_NAME: random-tools
      steps:
        - uses: actions/checkout@v7

        - uses: docker/setup-buildx-action@v4

        # Builds every service in docker-compose.yml. Layers (apt, pip, ~470 MB of
        # voice models) come from the GitHub Actions cache unless their inputs change.
        - uses: docker/bake-action@v7
          with:
            source: .
            files: docker-compose.yml
            load: true
            set: |
              web.tags=random-tools-web:latest
              web.cache-from=type=gha,scope=web
              web.cache-to=type=gha,scope=web,mode=max
              storyvoice.tags=random-tools-storyvoice:latest
              storyvoice.cache-from=type=gha,scope=storyvoice
              storyvoice.cache-to=type=gha,scope=storyvoice,mode=max

        # The explicit command replaces CMD, so the storyvoice server never starts.
        - name: Test Kokoro script in the image
          run: docker compose run --rm --no-deps -v "$PWD/storyvoice/test:/app/test:ro" storyvoice /opt/tts/bin/python -m unittest discover -s test -v
  ```
- **Door:** two-way. CI-only.
- **Check after pasting:** first run fills the cache (slow); a second run with no `storyvoice/` change should show `CACHED` layers. The Kokoro test step must not rebuild (if it does, the image tags don't match compose's `random-tools-<service>` names). GHA cache limit is 10 GB per repo.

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

## Decide how cancelled narration counts toward quotas

- **Why.** `working` refunds every cancelled start. A cancellation late in a job gives back the same quota as an immediate cancellation, even though the job already used the sidecar's single narration slot.
- **Where.** `storyvoice/server.mjs`, especially `refundStart` and `generate`, and `docs/specs/storyvoice.md` under Limits and timing. The local `origin/main` implementation counts cancelled starts.
- **Proposed approach.** Agree whether to count all cancellations or refund only early cancellations. Consider shipping a default-off setting first if the policy needs a trial.
- **Door.** One-way once enabled because the policy affects live per-IP and global quotas. Users who cancel late may get `429` on a retry. Reverting restores future refunds, and already-counted starts age out within an hour.
- **Risks and open questions.** Decide what counts as an early cancellation and how to handle multiple users behind one IP. Verify the policy against existing cancellation tests before rollout.
- **Suggested scope.** Limit this decision to cancellation accounting and its documented behavior. Keep the job slot and timeout rules as they are.

## Check job polling across a mixed-version deploy

- **Why.** An open Storyvoice tab on the original client still reads `status`. `working` sends `state` and `phase`. The local `origin/main` also uses `audio` where `working` uses `url` for the finished MP3.
- **Where.** `storyvoice/server.mjs`, `GET /api/jobs/:id`, and `src/storyvoice.php`, `check` and `showResult`.
- **Proposed approach.** Identify the deployed polling contract before integrating. If old tabs must keep working, add a compatibility response for that contract and exercise both client versions against it.
- **Door.** Two-way for an additive compatibility response during a staged rollout. Removing a field after clients rely on it affects existing tabs and needs a separate decision.
- **Risks and open questions.** Confirm which clients are live, which URL field they expect, and whether they must survive a rollback as well as an upgrade.
- **Suggested scope.** Cover polling and playback across the deployment boundary. Keep the new job lifecycle and rate-limit policy outside this change.
