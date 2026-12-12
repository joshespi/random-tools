#!/usr/bin/env bash
# Server-pull deploys: a systemd timer on the server runs this as the deploy
# user (units in deploy/systemd/). It deploys the newest v* tag whose commit is
# on origin/main through scripts/deploy.sh, so no CI runner has to reach the
# server. See docs/deploy-runner.md.
#
#   scripts/deploy-pull.sh              # the checkout this script lives in
#   scripts/deploy-pull.sh /srv/tvtime  # another repo's checkout
#
# Env:
#   DEPLOY_SCRIPT=scripts/deploy.sh  the repo's deploy script, relative to the
#                                    repo; it must take DEPLOY_REF=<commit>
#                                    and --rollback like ours does
#   DEPLOY_BRANCH=main               a tag deploys only if its commit is on
#                                    origin/<branch> (the same gate as CI)
#   DEPLOY_REQUIRE_SIGNED=1          deploy only tags that pass git verify-tag
#
# .deploy-pull-state (gitignored) is one line, "<tag> <commit> <result>", for
# the last tag this script acted on. result is:
#   deploying  set before deploy.sh runs; left there if this run was killed
#   ok         deploy.sh passed
#   failed     deploy.sh failed; --rollback was run
#   live       the tag's commit was already checked out (CI deployed it)
#   rejected   DEPLOY_REQUIRE_SIGNED=1 and the tag did not verify
# A tag and commit already in the state are never tried again, whatever the
# result, so a broken tag doesn't deploy and roll back every tick. To retry,
# push a newer tag, or delete .deploy-pull-state. A tag moved to another commit
# counts as new.
#
# Prints nothing when there is nothing to do, so journald only shows deploys.
#
# Everything is inside main() so bash parses it up front: deploy.sh's checkout
# can rewrite this very script mid-run (see the same note in deploy.sh).
set -euo pipefail

main() {
    cd "${1:-$(dirname "${BASH_SOURCE[0]}")/..}"
    local script="${DEPLOY_SCRIPT:-scripts/deploy.sh}" branch="${DEPLOY_BRANCH:-main}"
    local state_file=.deploy-pull-state

    # Its own lock: deploy.sh holds .deploy.lock itself, and a tick that finds
    # the last one still running just skips. Overlap is already unlikely, as
    # systemd won't start the service again while it runs.
    exec 8>.deploy-pull.lock
    if ! flock -n 8; then
        echo "another deploy-pull run is still going; skipping this tick"
        return 0
    fi

    # --force: a tag moved on GitHub would otherwise fail the fetch on every
    # tick ("would clobber existing tag"); deploy.sh fetches with --force too.
    git fetch --quiet --force --tags --prune origin

    # Newest tag first; versionsort.suffix=- sorts v1.2.0-rc1 below v1.2.0.
    # Names are only compared and passed as arguments, never evaluated.
    local tag="" commit="" t c
    while IFS= read -r t; do
        [[ "$t" =~ ^v[A-Za-z0-9._-]+$ ]] || continue
        c="$(git rev-parse --verify --quiet "refs/tags/$t^{commit}")" || continue
        if git merge-base --is-ancestor "$c" "refs/remotes/origin/$branch"; then
            tag=$t commit=$c
            break
        fi
    done < <(git -c versionsort.suffix=- tag -l 'v*' --sort=-v:refname)
    [ -n "$tag" ] || return 0

    local s_tag="" s_commit=""
    if [ -s "$state_file" ]; then
        read -r s_tag s_commit _ < "$state_file" || true
    fi
    if [ "$tag" = "$s_tag" ] && [ "$commit" = "$s_commit" ]; then
        return 0
    fi

    # While CI still deploys too, it usually gets there first.
    if [ "$commit" = "$(git rev-parse HEAD)" ]; then
        echo "$tag (${commit:0:7}) is already checked out; nothing to deploy"
        echo "$tag $commit live" > "$state_file"
        return 0
    fi

    if [ "${DEPLOY_REQUIRE_SIGNED:-0}" = 1 ] && ! git verify-tag "$tag"; then
        echo "ERROR: $tag did not verify (DEPLOY_REQUIRE_SIGNED=1); not deploying it" >&2
        echo "$tag $commit rejected" > "$state_file"
        return 1
    fi

    # DEPLOY_REF is the commit checked above, not the tag name: deploy.sh
    # fetches again, and a tag moved in between must not slip past the gate.
    echo "==> deploying $tag (${commit:0:7})"
    echo "$tag $commit deploying" > "$state_file"
    if DEPLOY_REF="$commit" bash "$script"; then
        echo "$tag $commit ok" > "$state_file"
        echo "==> deployed $tag"
        return 0
    fi

    # Same as CI's rollback step: deploy.sh refuses (and says so) when the
    # failed deploy never got as far as its checkout.
    echo "$tag $commit failed" > "$state_file"
    echo "ERROR: deploy of $tag failed; rolling back" >&2
    bash "$script" --rollback || echo "ERROR: rollback did not run (see above)" >&2
    echo "Not retrying $tag. Push a newer tag, or delete $state_file to retry." >&2
    return 1
}

# One line: bash resumes reading at a byte offset after main returns, and the
# checkout may have rewritten this file, so nothing may follow on a new line.
main "$@"; exit
