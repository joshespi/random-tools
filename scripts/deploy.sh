#!/usr/bin/env bash
# Brings the running stack up to date. Run from the repo root on the server:
#
#   scripts/deploy.sh                    # tip of main
#   DEPLOY_REF=v1.2.0 scripts/deploy.sh  # an exact tag or commit (what deploy-pull.sh does)
#   scripts/deploy.sh --rollback         # undo the last deploy, if it failed
#
# scripts/deploy-pull.sh runs this from a systemd timer on the server; see
# docs/deploy.md. A DEPLOY_REF or --rollback leaves the checkout on a
# detached HEAD, which is expected.
#
# Order: pick the code, rebuild the images (layer-cached) with the short
# commit hash baked in as the app version (the footer, CSS cache-buster and
# service worker read it, so clients update on every deploy), then (re)start
# the stack and check web answers on its published port.
#
# Usage: scripts/deploy.sh [--no-pull] [--rollback]
#
# Everything is inside main() so bash parses it up front: the git checkout
# below can rewrite this very script mid-run, and bash otherwise reads scripts
# lazily line by line.
set -euo pipefail

# Two deploys at once would race on git and compose. A second invocation waits
# for the lock for up to 10 minutes, then gives up. The lock lives in the
# checkout (gitignored), not a shared /tmp another user may own.
cd "$(dirname "${BASH_SOURCE[0]}")/.."
exec 9>.deploy.lock
if ! flock -w 600 9; then
    echo "ERROR: another deploy is still running" >&2
    exit 1
fi

main() {
    local pull=1 rollback=0
    for arg in "$@"; do
        case "$arg" in
            --no-pull) pull=0 ;;
            --rollback) rollback=1 ;;
            *) echo "Usage: $0 [--no-pull] [--rollback]" >&2; exit 2 ;;
        esac
    done

    # --- 1. Pick the code -----------------------------------------------------
    # Refuse to deploy over hand-edits to tracked files; a checkout would either
    # fail halfway or silently keep a stale hotfix. Untracked files (the lock,
    # .deploy-previous) are fine. --no-pull moves no code, so edits
    # are allowed there, unless --rollback is about to check out another commit.
    if { [ "$pull" = 1 ] || [ "$rollback" = 1 ]; } && [ -n "$(git status --porcelain --untracked-files=no)" ]; then
        echo "ERROR: tracked files were edited on this server — commit or discard them first:" >&2
        git status --short --untracked-files=no >&2
        exit 1
    fi

    local before after ref="${DEPLOY_REF:-}"
    before="$(git rev-parse HEAD)"

    # .deploy-previous is one line, "<from> <to> <state>", written by the last
    # deploy that moved the code. state is "pending" from the checkout until
    # the health check passes, then "ok"; a rollback sets it to "rolled-back".
    if [ "$rollback" = 1 ]; then
        # Undo only a deploy that moved the code and then failed. deploy-pull.sh calls this
        # after any failed deploy step, including one that died before its
        # checkout (lock, dirty tree, bad ref); rolling back then would take
        # the healthy live commit back a version.
        local prev_from="" prev_to="" prev_state=""
        if [ -s .deploy-previous ]; then
            read -r prev_from prev_to prev_state < .deploy-previous || true
        fi
        if [ "$prev_state" != pending ] || [ "$prev_to" != "$before" ]; then
            echo "ERROR: nothing to roll back; no failed deploy left ${before:0:7} live" >&2
            if [ -n "$prev_from" ]; then
                echo "To go back anyway:  DEPLOY_REF=$prev_from scripts/deploy.sh" >&2
            fi
            exit 1
        fi
        echo "==> rolling back to ${prev_from:0:7}"
        git checkout --quiet --detach "$prev_from"
        # Recorded before anything else can fail, so a second rollback can't
        # bounce back onto the broken commit.
        echo "$prev_from $prev_to rolled-back" > .deploy-previous
    elif [ "$pull" = 1 ]; then
        echo "==> git fetch"
        git fetch --quiet --force --tags origin
        if [ -n "$ref" ]; then
            git checkout --quiet --detach "$ref"
        else
            git merge --ff-only --quiet origin/main
        fi
    fi
    after="$(git rev-parse HEAD)"
    echo "==> ${before:0:7} -> ${after:0:7}"

    # Remember where we came from, so --rollback (and deploy-pull.sh after a failure) can
    # undo this deploy if it fails from here on. A deploy that changed no code
    # leaves the record alone: it has nothing of its own to undo.
    local recorded=0
    if [ "$rollback" = 0 ] && [ "$before" != "$after" ]; then
        echo "$before $after pending" > .deploy-previous
        recorded=1
    fi

    # --- 2. Containers --------------------------------------------------------
    # src/ and the built CSS are baked into the web image, so every deploy
    # (rollback included) rebuilds; unchanged layers come from the cache. The
    # short hash goes in as the VERSION build arg (see docker-compose.yml).
    echo "==> docker compose up -d --build"
    APP_VERSION="$(git rev-parse --short HEAD)" BUILDX_NO_DEFAULT_ATTESTATIONS=1 \
        docker compose up -d --build --remove-orphans

    # --- 3. Smoke test --------------------------------------------------------
    # The host port is whatever compose published for web:80, so ask it.
    # Storyvoice is checked through web's proxy, so this also covers the Apache
    # proxy config; it must answer with at least one voice.
    local hostport url sv_url failed tries=0 healthy=0
    # No "|| true" would let set -e exit before the logs and rollback hint print.
    hostport="$(docker compose port web 80 || true)"
    url="http://localhost:${hostport##*:}/"
    sv_url="${url}storyvoice/api/status"
    failed=$url
    while [ "$tries" -lt 10 ]; do
        tries=$((tries + 1))
        if ! curl -fsS -o /dev/null --max-time 15 "$url"; then
            failed=$url
        elif ! [[ "$(curl -fsS --max-time 5 "$sv_url" || true)" == *'"voices":[{'* ]]; then
            failed=$sv_url
        else
            healthy=1
            break
        fi
        sleep 3
    done

    if [ "$healthy" = 1 ]; then
        if [ "$recorded" = 1 ]; then
            echo "$before $after ok" > .deploy-previous
        elif [ "$rollback" = 0 ] && [ -s .deploy-previous ]; then
            # A retry of a deploy that failed after its checkout (HEAD already at
            # <to>) changes no code, but it is now healthy: mark it ok so a later
            # --rollback doesn't undo a good deploy.
            local prev_from prev_to prev_state
            read -r prev_from prev_to prev_state < .deploy-previous || true
            if [ "$prev_to" = "$after" ] && [ "$prev_state" = pending ]; then
                echo "$prev_from $prev_to ok" > .deploy-previous
            fi
        fi
        # Storyvoice's own HEALTHCHECK is advisory: web already passed, so an
        # unhealthy storyvoice only warns and never fails or rolls back the
        # deploy. First boot after a rebuild can be slow, hence the wait.
        local sv_timeout="${SV_HEALTH_TIMEOUT:-120}" sv_waited=0 sv_status="" sv_id
        sv_id="$(docker compose ps -q storyvoice || true)"
        while :; do
            sv_status=""
            if [ -n "$sv_id" ]; then
                sv_status="$(docker inspect --format '{{.State.Health.Status}}' "$sv_id" 2>/dev/null || true)"
            fi
            [ "$sv_status" = healthy ] && break
            [ "$sv_waited" -ge "$sv_timeout" ] && break
            sleep 3
            sv_waited=$((sv_waited + 3))
        done
        if [ "$sv_status" != healthy ]; then
            echo "WARNING: storyvoice is not healthy after ${sv_timeout}s (status: ${sv_status:-unknown}); deploy continues" >&2
            docker compose logs --tail 30 storyvoice >&2 || true
        fi
        echo "Deployed $(git rev-parse --short HEAD)."
    else
        echo "ERROR: health check $failed failed" >&2
        docker compose logs --tail 50 web storyvoice >&2
        echo "To roll back:  scripts/deploy.sh --rollback" >&2
        exit 1
    fi
}

# One line: bash resumes reading at a byte offset after main returns, and the
# checkout may have rewritten this file, so nothing may follow on a new line.
main "$@"; exit
