# Deploys: server-pull timer (optional)

The main deploy path is CI's `deploy` job on the self-hosted runner; see
[deploy-runner.md](deploy-runner.md). This timer is an alternative, not
installed today: a systemd timer on core-services runs `scripts/deploy-pull.sh` every 2
minutes as the deploy user, in the prod checkout.

## How to deploy

Push a `v*` tag whose commit is on main:
`git tag v<version> && git push origin v<version>`. The timer picks it up within
a couple of minutes. Merging to main, or labelling a PR `deploy`, deploys
nothing. Watch it with `journalctl -u random-tools-deploy`.

## What the timer does

`scripts/deploy-pull.sh`:

1. takes its own lock (`.deploy-pull.lock`; a tick that finds the last one
   still running skips),
2. `git fetch --force --tags --prune origin`,
3. picks the highest `v*` tag by version sort whose commit is on
   `origin/main` (`v1.2.0-rc1` sorts below `v1.2.0`),
4. stops quietly if that tag and commit are already in `.deploy-pull-state`,
5. if that commit is already checked out, records it as `live` and stops,
6. otherwise runs `DEPLOY_REF=<tag's commit> scripts/deploy.sh`; on failure
   runs `scripts/deploy.sh --rollback`.

`scripts/deploy.sh` takes a lock (`.deploy.lock`), refuses to run over edited
tracked files, fetches and checks out the ref (detached HEAD), records
`<from> <to> <state>` in `.deploy-previous`, runs `docker compose up -d
--build` (layer-cached; the short hash goes in as the web image's `VERSION`
build arg via `APP_VERSION`), and health-checks `http://localhost:<web port>/`
and `/storyvoice/api/status` through the web proxy. The status must list at
least one voice. Either check can fail the deploy and leave it pending for
rollback. Once both pass, the script also waits for the storyvoice container's
Docker healthcheck (up to `SV_HEALTH_TIMEOUT` seconds, default 120). If
storyvoice is still not healthy it prints a `WARNING` with the last 30 log
lines and carries on: the deploy still succeeds and is not rolled back. A
rollback rebuilds the same way, so the image matches the checkout. The deploy
user needs to run docker and reach `origin` (`git remote -v` must point at
GitHub).

`.deploy-pull-state` (gitignored) is one line, `<tag> <commit> <result>`,
result being `ok`, `failed`, `live`, `rejected` or `deploying` (left there
only if the run was killed). A tag already recorded is never tried again,
whatever the result, so a broken tag deploys and rolls back once, not every 2
minutes. A tag moved to another commit counts as new. Logs go to journald; a
tick with nothing to do prints nothing.

Set `DEPLOY_REQUIRE_SIGNED=1` (an `Environment=` line in the service) to
deploy only tags that pass `git verify-tag`; the deploy user then needs your
public key in its GPG keyring (or `gpg.format=ssh` plus an allowed-signers
file). An unsigned newest tag is recorded as `rejected` and nothing older is
deployed in its place.

## When a deploy fails

The script rolls back the code to the previous commit, and only when the
failed deploy had already checked out new code (`.deploy-previous` reads
`<from> <to> pending`). A deploy that failed earlier (lock, dirty tree, bad
ref) left the live commit alone, so the rollback refuses and says so. There is
no database to restore: the rollback is code only. The failed tag is not
retried. To retry it, push a newer tag (`v1.2.1`) or delete
`.deploy-pull-state`. To undo a deploy that succeeded, deploy the older commit
by hand: `DEPLOY_REF=<sha> scripts/deploy.sh`.

## Install (core-services)

```bash
cd /path/to/random-tools                    # the prod checkout
git status --untracked-files=no             # must be clean
docker compose ps                           # the deploy user can run docker
for f in random-tools-deploy.service random-tools-deploy.timer; do
  sed -e "s|@REPO_DIR@|$PWD|g" -e "s|@DEPLOY_USER@|joshe|g" \
    deploy/systemd/$f | sudo tee /etc/systemd/system/$f > /dev/null
done
sudo systemctl daemon-reload
sudo systemctl start random-tools-deploy.service   # one run now; check it
journalctl -u random-tools-deploy -n 50
cat .deploy-pull-state                     # likely "<tag> <commit> live"
sudo systemctl enable --now random-tools-deploy.timer
systemctl list-timers random-tools-deploy.timer
```

The unit's `ExecStart` runs the script from the checkout, so each deploy also
updates the deploy-pull script itself. The service keeps hardening modest
(`NoNewPrivileges`, `ProtectSystem=full` and a few more) because it must reach
the docker socket and write to the checkout in the user's home.

A `src/VERSION` left by an old `deploy.sh` is gitignored and kept out of the
image by `.dockerignore`; delete it at leisure.

## Switching from the CI runner to this timer

CI's `gate` and `deploy` jobs are the path in use today: on a `v*` tag or a
merged PR labelled `deploy`, the self-hosted runner SSHes to core-services and
calls `deploy-app random-tools <ref>`. The reason to switch is that the repo is
public: a fork PR runs its own copy of `ci.yml`, so it can ask for the runner's
labels and run code as `runner`, which holds the deploy key and reaches the LAN.

### Cleanup checklist (owner)

Only after the timer is installed and has deployed a few tags cleanly:

- [ ] Delete the `gate` and `deploy` jobs from `.github/workflows/ci.yml`.
- [ ] Unregister and remove the runner: in
  `/home/runner/actions-runner-random-tools`, `sudo ./svc.sh stop && sudo
  ./svc.sh uninstall`, then `./config.sh remove --token <TOKEN>` (token from
  **Settings → Actions → Runners**), then delete the directory.
- [ ] Remove the `random-tools` case from `/usr/local/bin/deploy-app`.
- [ ] Once no sibling repo uses it either, remove the deploy key's line from
  `authorized_keys` and delete `/home/runner/.ssh/deploy`.
- [ ] Delete the GitHub `production` environment and `deploy` label if nothing
  else uses them.
- [ ] Only after the runner is gone: **Actions → General → Require approval for
  all external contributors** can be relaxed.

### Going back

To return to CI deploys after that cleanup, restore the `gate` and `deploy` jobs from git history
of `.github/workflows/ci.yml`, re-register the runner and `deploy-app` case,
recreate the `production` environment and `deploy` label, and `sudo systemctl
disable --now random-tools-deploy.timer`. (While both paths are active, each
tag is deployed by whichever gets there first; the other finds the commit live,
and `deploy.sh`'s lock keeps them from overlapping.)

## Sibling repos (tvtime, omnigeek, the ledger, joshespi-site)

`deploy-pull.sh` is generic. It works in any checkout whose deploy script
takes `DEPLOY_REF=<commit>` for a deploy and `--rollback` to undo a failed one,
the way `scripts/deploy.sh` here does:

- copy `scripts/deploy-pull.sh` into the sibling (preferred, so it deploys with
  its own repo), or point at this one with the checkout as an argument:
  `ExecStart=/bin/bash /path/to/random-tools/scripts/deploy-pull.sh /path/to/tvtime`;
- `DEPLOY_SCRIPT=` (relative to the repo, default `scripts/deploy.sh`) and
  `DEPLOY_BRANCH=` (default `main`) go in `Environment=` lines;
- copy the two units under a new name (`tvtime-deploy.service`/`.timer`), and
  add `.deploy-pull*` to that repo's `.gitignore`;
- check what the sibling's rollback actually undoes before relying on it: a
  repo with a database (the ledger) needs its own answer for migrations.
