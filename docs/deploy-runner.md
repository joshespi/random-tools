# CI deploys: runner and server

`.github/workflows/ci.yml` checks every PR and push on GitHub's runners. A `v*`
tag on main, or a merged PR labelled `deploy`, then runs the `deploy` job on a
self-hosted runner in the homelab. That job SSHes to core-services
(`joshe@192.168.86.42`) and calls `deploy-app random-tools <ref>`. If that
fails, the job calls `deploy-app random-tools rollback`, which puts the code
back on the previous commit if that deploy got as far as checking out new code.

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
`<from> <to> <state>` in `.deploy-previous`, stamps `src/VERSION` with the
short hash, rebuilds images only if the Dockerfile, docker-compose.yml,
`storyvoice/` or `apache/` changed, restarts the stack, and health-checks `http://localhost:<web port>/` plus
`/storyvoice/api/status` through the web proxy (it must list at least one voice).
A failed check exits 1 and leaves the state `pending`, so `--rollback` can undo it.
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

`src/VERSION` is gitignored, so the first switch from the old `deploy.sh` does
not leave it as an edited tracked file.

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
