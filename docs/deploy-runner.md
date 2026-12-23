# CI deploys: runner and server

`.github/workflows/ci.yml` checks every PR and push on GitHub's runners. A `v*`
tag on main, or a merged PR labelled `deploy`, then runs the `deploy` job on a
self-hosted runner in the homelab. That job SSHes to core-services
(`joshe@apps`) and calls `deploy-app random-tools <ref>`. If that
fails, the job calls `deploy-app random-tools rollback`, which puts the code
back on the previous commit (and rebuilds the images to match) if that deploy
got as far as checking out new code.

Same setup as tvtime, omnigeek, the ledger and joshespi-site. Only the repo,
runner name, labels and `deploy-app` case are new.

## 1. GitHub repo settings

- **Environments:** create `production`. Optional: limit it to `main` and `v*`
  tags, or add yourself as a required reviewer.
- **Labels:** create `deploy`.
- **Actions → General:** set fork PR workflows to **Require approval for all
  external contributors**. A fork PR runs its own copy of `ci.yml`, so it can
  ask for `[self-hosted, homelab, random-tools]` and run code as `runner`,
  which holds the deploy key and reaches the LAN. Approve only PRs you have
  read.

## 2. Runner (another instance, same machine as the others)

A runner on a personal account belongs to one repo, so this repo needs its own.
Run it as the same `runner` user so it reuses `/home/runner/.ssh/deploy`.

`apps` is the name the job uses for core-services. It must resolve on the
runner machine, and the `runner` user's `known_hosts` must hold its host key
under that name: the job runs SSH with `BatchMode=yes`, so it fails instead of
asking about an unknown host.

Get a registration token: repo **Settings → Actions → Runners → New
self-hosted runner** (Linux x64). It shows the current version and checksum;
use those.

```bash
sudo -iu runner
mkdir ~/actions-runner-random-tools && cd ~/actions-runner-random-tools
curl -fsSLo runner.tgz https://github.com/actions/runner/releases/download/v<VERSION>/actions-runner-linux-x64-<VERSION>.tar.gz
echo "<SHA256>  runner.tgz" | sha256sum -c
tar xzf runner.tgz && rm runner.tgz
./config.sh --unattended \
  --url https://github.com/joshespi/random-tools \
  --token <TOKEN> \
  --name homelab-random-tools \
  --labels homelab,random-tools
exit
cd /home/runner/actions-runner-random-tools
sudo ./svc.sh install runner
sudo ./svc.sh start
```

## 3. Server: `deploy-app random-tools`

The deploy key's `authorized_keys` line on core-services already runs
`/usr/local/bin/deploy-app` as a forced command. Add a `random-tools` case next
to the others (match how the script splits `$SSH_ORIGINAL_COMMAND` into app and
ref):

```bash
random-tools)
  cd /path/to/random-tools    # TODO: the existing prod checkout
  case "$ref" in
    rollback) exec bash scripts/deploy.sh --rollback ;;
    ''|-*|*[!A-Za-z0-9._-]*) echo "bad ref" >&2; exit 2 ;;
  esac
  DEPLOY_REF="$ref" exec bash scripts/deploy.sh
  ;;
```

`scripts/deploy.sh` takes a lock (`.deploy.lock`), refuses to run over edited
tracked files, fetches and checks out the ref (detached HEAD), records
`<from> <to> <state>` in `.deploy-previous`, runs `docker compose up -d
--build` (layer-cached; the short hash goes in as the web image's `VERSION`
build arg via `APP_VERSION`), and health-checks `http://localhost:<web port>/`
and `/storyvoice/api/status` through the web proxy. The status must list at least
one voice. Either check can fail the deploy and leave it pending for rollback.
Once both pass, the script also waits for the
storyvoice container's Docker healthcheck (up to `SV_HEALTH_TIMEOUT` seconds,
default 120). If storyvoice is still not healthy it prints a `WARNING` with the
last 30 log lines and carries on: the deploy still succeeds and is not rolled
back.
A rollback rebuilds the same way, so the image matches the checkout.
`joshe` needs to run docker and reach `origin` (`git remote -v` must point at
GitHub).

Checks on the existing checkout before the first CI deploy:

```bash
cd /path/to/random-tools           # the same prod checkout as above
git remote -v                      # deploy.sh fetches from origin
git status --untracked-files=no    # must be clean
docker compose ps                  # joshe can run docker
bash scripts/deploy.sh --no-pull   # deploy the current checkout end to end
```

A `src/VERSION` left by the old `deploy.sh` is gitignored and kept out of the
image by `.dockerignore`; delete it at leisure.

## 4. First deploy

Push a tag on main (`git tag v<version> && git push origin v<version>`) or
merge a PR with the `deploy` label, then watch the Actions tab.

## 5. When a deploy fails

The rollback step returns the code to the previous commit only, and only when
the failed deploy had already checked out new code (`.deploy-previous` reads
`<from> <to> pending`). A deploy that failed earlier (lock, dirty tree, bad
ref) left the live commit alone, so the rollback refuses and fails the step
too. There is no database to restore: the rollback is code only. To undo a
deploy that succeeded, deploy the older commit:
`DEPLOY_REF=<sha> scripts/deploy.sh`.

## 6. Server-pull deploys (replacing the self-hosted runner)

The runner above is the weak spot: the repo is public, a fork PR runs its own
copy of `ci.yml`, so it can ask for `[self-hosted, homelab, random-tools]` and
run code as `runner`, which holds the deploy key and reaches the LAN. The
runner is persistent, so one bad job can tamper with later deploys. Until the
switchover below is done, keep **Actions → General → Require approval for all
external contributors** set (section 1), and approve only PRs you have read.

The replacement has no runner at all. A systemd timer on core-services runs
`scripts/deploy-pull.sh` every 2 minutes as the deploy user, in the prod
checkout. It:

1. takes its own lock (`.deploy-pull.lock`; a tick that finds the last one
   still running skips),
2. `git fetch --force --tags --prune origin`,
3. picks the highest `v*` tag by version sort whose commit is on
   `origin/main` (the same gate as CI; `v1.2.0-rc1` sorts below `v1.2.0`),
4. stops quietly if that tag and commit are already in `.deploy-pull-state`,
5. if that commit is already checked out (CI deployed it), records it as
   `live` and stops,
6. otherwise runs `DEPLOY_REF=<tag's commit> scripts/deploy.sh`; on failure
   runs `scripts/deploy.sh --rollback`, like CI's rollback step.

`.deploy-pull-state` (gitignored) is one line, `<tag> <commit> <result>`,
result being `ok`, `failed`, `live`, `rejected` or `deploying` (left there
only if the run was killed). A tag already recorded is never tried again,
whatever the result, so a broken tag deploys and rolls back once, not every 2
minutes. To retry it, push a newer tag (`v1.2.1`) or delete the file. A tag
moved to another commit counts as new. Logs go to journald
(`journalctl -u random-tools-deploy`); a tick with nothing to do prints
nothing.

Set `DEPLOY_REQUIRE_SIGNED=1` (an `Environment=` line in the service) to
deploy only tags that pass `git verify-tag`; the deploy user then needs your
public key in its GPG keyring (or `gpg.format=ssh` plus an allowed-signers
file). An unsigned newest tag is recorded as `rejected` and nothing older is
deployed in its place.

### Deploys become tag-only

The pull model only sees tags. A merged PR with the `deploy` label has no tag
to poll for, so after the switchover tag instead:
`git tag v<version> && git push origin v<version>`. Until then the label path
keeps working through CI.

### Install (core-services)

```bash
cd /path/to/random-tools                    # the prod checkout from section 3
git status --untracked-files=no             # must be clean
# The script arrives with the first deploy that includes it; until then,
# git fetch && git checkout --detach <a commit that has it>, or deploy a tag.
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

### Switch over in two steps

1. **Run both.** Leave the CI deploy job and the runner as they are and enable
   the timer. Each tag is then deployed by whichever path gets there first;
   the other finds the commit live (`deploy.sh`'s lock keeps them from
   overlapping). For a few releases, push the tag and check
   `journalctl -u random-tools-deploy` and the site. To see the pull path do
   the deploy on its own, stop the runner service for one release
   (`sudo ./svc.sh stop` in `/home/runner/actions-runner-random-tools`); the CI
   job then just waits in the queue (cancel it).
2. **Remove the runner** once the pull path has deployed a few tags cleanly:
   - delete the `gate` and `deploy` jobs from `.github/workflows/ci.yml` (the
     checks stay), and the `production` environment and `deploy` label if
     nothing else uses them;
   - unregister and remove the runner: `sudo ./svc.sh stop && sudo ./svc.sh
     uninstall`, then `./config.sh remove --token <TOKEN>` (token from
     **Settings → Actions → Runners**), then delete the directory;
   - remove the `random-tools` case from `/usr/local/bin/deploy-app`. Once no
     sibling repo uses it either, remove the deploy key's line from
     `authorized_keys` and `/home/runner/.ssh/deploy`.

To go back, re-enable the CI job and runner, and `sudo systemctl disable --now
random-tools-deploy.timer`.

### Sibling repos (tvtime, omnigeek, the ledger, joshespi-site)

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
