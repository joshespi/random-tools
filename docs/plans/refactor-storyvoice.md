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
