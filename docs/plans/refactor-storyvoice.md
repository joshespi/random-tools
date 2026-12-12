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

## Stream TTS output into ffmpeg: listen check

Code done and machine-checked 2026-12-11 against the real image: stdout is PCM-only for Piper and Kokoro, cancel and timeout kill every child and leave no MP3, Piper is ~13% faster at 20k chars (Kokoro unchanged). Left: a human listens to the streaming samples against the old WAV-then-ffmpeg samples (same text) and confirms they sound the same. Samples (gitignored, local only): `localonly/storyvoice-samples/*.mp3` (streaming) vs `localonly/storyvoice-samples/before/*.mp3` (old path); 20k/5k narrations in `localonly/storyvoice-samples/long/`. Runs are not bit-exact (Piper adds random noise, Kokoro varies run to run), so compare by ear.

## Decide how cancelled narration counts toward quotas

- **Why.** `working` refunds every cancelled start. A cancellation late in a job gives back the same quota as an immediate cancellation, even though the job already used the sidecar's single narration slot.
- **Where.** `storyvoice/server.mjs`, especially `refundStart` and `generate`, and `docs/specs/storyvoice.md` under Limits and timing. The local `origin/main` implementation counts cancelled starts.
- **Proposed approach.** Agree whether to count all cancellations or refund only early cancellations. Consider shipping a default-off setting first if the policy needs a trial.
- **Door.** One-way once enabled because the policy affects live per-IP and global quotas. Users who cancel late may get `429` on a retry. Reverting restores future refunds, and already-counted starts age out within an hour.
- **Risks and open questions.** Decide what counts as an early cancellation and how to handle multiple users behind one IP. Verify the policy against existing cancellation tests before rollout.
- **Suggested scope.** Limit this decision to cancellation accounting and its documented behavior. Keep the job slot and timeout rules as they are.

## Check job polling across a mixed-version deploy

- **Why.** An open Storyvoice tab on the original client still reads `status`. `working` sends `state` and `phase`. The merged client reads `audio`, while earlier working-branch tabs read `url` for the finished MP3.
- **Where.** `storyvoice/server.mjs`, `GET /api/jobs/:id`, and `src/storyvoice.php`, `check` and `showResult`.
- **Proposed approach.** Identify the deployed polling contract before integrating. If old tabs must keep working, add a compatibility response for that contract and exercise both client versions against it.
- **Door.** Two-way for an additive compatibility response during a staged rollout. Removing a field after clients rely on it affects existing tabs and needs a separate decision.
- **Risks and open questions.** Confirm which clients are live, which URL field they expect, and whether they must survive a rollback as well as an upgrade.
- **Suggested scope.** Cover polling and playback across the deployment boundary. Keep the new job lifecycle and rate-limit policy outside this change.
