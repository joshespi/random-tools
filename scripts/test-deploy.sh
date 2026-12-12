#!/usr/bin/env bash
# Tests scripts/deploy.sh against a throwaway git repo, with fake docker, curl
# and sleep first on PATH. Needs bash, git and flock; writes only under a
# mktemp dir, so it runs from a read-only checkout too.
#
# Usage: bash scripts/test-deploy.sh
#
# Fakes are steered by env vars:
#   FAKE_UP_FAIL=1     docker compose up exits 1
#   FAKE_PORT_FAIL=1   docker compose port exits 1 (prints nothing)
#   FAKE_CURL_FAIL=1   every curl exits 22
#   FAKE_EMPTY_VOICES=1 Storyvoice responds with an empty voice list
#   FAKE_SV_STATUS=x   docker inspect prints x (default healthy)
set -u

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/deploy.sh"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT

export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.com
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.com
export GIT_CONFIG_NOSYSTEM=1 HOME="$T/home"
mkdir -p "$HOME"

# --- Fakes --------------------------------------------------------------------
FAKEBIN="$T/bin"
mkdir -p "$FAKEBIN"
DOCKER_LOG="$T/docker.log"
CURL_LOG="$T/curl.log"
export DOCKER_LOG CURL_LOG

cat > "$FAKEBIN/docker" <<'EOF'
#!/usr/bin/env bash
echo "APP_VERSION=${APP_VERSION:-} docker $*" >> "$DOCKER_LOG"
case "$1 ${2:-}" in
    "compose up") [ "${FAKE_UP_FAIL:-0}" = 1 ] && exit 1 ;;
    "compose port")
        [ "${FAKE_PORT_FAIL:-0}" = 1 ] && exit 1
        echo "0.0.0.0:8080" ;;
    "compose ps") echo "fakesvid" ;;
    "compose logs") echo "fake compose logs" ;;
    inspect*) echo "${FAKE_SV_STATUS:-healthy}" ;;
esac
exit 0
EOF

cat > "$FAKEBIN/curl" <<'EOF'
#!/usr/bin/env bash
echo "curl $*" >> "$CURL_LOG"
[ "${FAKE_CURL_FAIL:-0}" = 1 ] && exit 22
url="${!#}"
# An empty published port (docker compose port failed) can't connect.
case "$url" in http://localhost:/*) exit 7 ;; esac
case "$url" in
    *storyvoice/api/status)
        if [ "${FAKE_EMPTY_VOICES:-0}" = 1 ]; then
            echo '{"voices":[]}'
        else
            echo '{"voices":[{"id":"fake"}]}'
        fi ;;
esac
exit 0
EOF

# deploy.sh sleeps between health-check tries; don't wait for real.
printf '#!/bin/sh\nexit 0\n' > "$FAKEBIN/sleep"
chmod +x "$FAKEBIN/docker" "$FAKEBIN/curl" "$FAKEBIN/sleep"

# --- Fixture ------------------------------------------------------------------
# origin: bare repo whose main has commits A then B. work: clone of it, with
# deploy.sh copied in untracked (as scripts/deploy.sh, so its cd lands in work).
ORIGIN="$T/origin.git" WORK="$T/work" A="" B=""
setup_repo() {
    rm -rf "$ORIGIN" "$WORK" "$T/seed" "$DOCKER_LOG" "$CURL_LOG"
    git init -q --bare -b main "$ORIGIN"
    git init -q -b main "$T/seed"
    (
        cd "$T/seed" || exit 1
        echo one > app.txt
        git add app.txt && git commit -q -m A
        echo two > app.txt
        git commit -q -am B
        git push -q "$ORIGIN" main
    )
    A="$(git -C "$T/seed" rev-parse HEAD~1)"
    B="$(git -C "$T/seed" rev-parse HEAD)"
    git clone -q "$ORIGIN" "$WORK"
    git -C "$WORK" reset -q --hard "$A"
    mkdir -p "$WORK/scripts"
    cp "$SRC" "$WORK/scripts/deploy.sh"
    : > "$DOCKER_LOG"
    : > "$CURL_LOG"
}

# Runs deploy.sh in $WORK; extra env as leading VAR=x words. Sets RC and OUT.
OUT="$T/out.txt" RC=0
run_deploy() {
    local envs=()
    while [ $# -gt 0 ] && [[ "$1" == *=* ]]; do envs+=("$1"); shift; done
    (cd "$WORK" && env PATH="$FAKEBIN:$PATH" "${envs[@]}" bash scripts/deploy.sh "$@") > "$OUT" 2>&1
    RC=$?
}

head_of() { git -C "$WORK" rev-parse HEAD; }
short() { git -C "$WORK" rev-parse --short "$1"; }
state() { cat "$WORK/.deploy-previous" 2>/dev/null || echo "<missing>"; }

# --- Asserts ------------------------------------------------------------------
CASE_FAILED=0
fail() { CASE_FAILED=1; echo "    $*"; }
assert_eq() { # expected actual label
    [ "$1" = "$2" ] || fail "$3: expected [$1], got [$2]"
}
assert_contains() { # file needle label
    grep -qF -- "$2" "$1" || fail "$3: [$2] not found in $(basename "$1")"
}
assert_not_contains() {
    ! grep -qF -- "$2" "$1" || fail "$3: [$2] unexpectedly in $(basename "$1")"
}
assert_file_eq() { # file expected-content label
    assert_eq "$2" "$(cat "$1" 2>/dev/null || echo "<missing>")" "$3"
}
# Every compose up was a rebuild stamped with the expected short hash.
assert_up_build() { # expected-short-hash
    local ups
    ups="$(grep ' compose up' "$DOCKER_LOG")"
    [ -n "$ups" ] || { fail "no docker compose up call"; return; }
    while IFS= read -r line; do
        assert_eq "APP_VERSION=$1 docker compose up -d --build --remove-orphans" "$line" "up call"
    done <<< "$ups"
}

PASSED=0 FAILED=0 KNOWN=0
# run_case name func [known-fail]
run_case() {
    CASE_FAILED=0
    setup_repo
    "$2" > "$T/case.txt"
    if [ "$CASE_FAILED" = 0 ]; then
        PASSED=$((PASSED + 1))
        if [ "${3:-}" = known ]; then
            echo "PASS (was KNOWN-FAIL; drop the marker)  $1"
        else
            echo "PASS  $1"
        fi
    elif [ "${3:-}" = known ]; then
        KNOWN=$((KNOWN + 1))
        echo "KNOWN-FAIL  $1"
        cat "$T/case.txt"
    else
        FAILED=$((FAILED + 1))
        echo "FAIL  $1"
        cat "$T/case.txt"
        echo "    --- deploy output:"
        sed 's/^/    /' "$OUT"
    fi
}

# --- Cases --------------------------------------------------------------------
MSG_DIRTY="ERROR: tracked files were edited on this server"
MSG_ROLLBACK_HINT="To roll back:  scripts/deploy.sh --rollback"

case_deploy_ok() {
    run_deploy
    assert_eq 0 "$RC" "exit"
    assert_eq "$B" "$(head_of)" "HEAD"
    assert_file_eq "$WORK/.deploy-previous" "$A $B ok" "state"
    assert_up_build "$(short "$B")"
    assert_contains "$OUT" "Deployed $(short "$B")." "output"
}

case_noop_deploy() {
    git -C "$WORK" reset -q --hard "$B"
    echo "x y ok" > "$WORK/.deploy-previous"
    run_deploy
    assert_eq 0 "$RC" "exit"
    assert_file_eq "$WORK/.deploy-previous" "x y ok" "state untouched"
    assert_up_build "$(short "$B")"
}

case_health_fail() {
    run_deploy FAKE_CURL_FAIL=1
    assert_eq 1 "$RC" "exit"
    assert_eq "$B" "$(head_of)" "HEAD"
    assert_file_eq "$WORK/.deploy-previous" "$A $B pending" "state"
    assert_contains "$OUT" "ERROR: health check http://localhost:8080/ failed" "output"
    assert_contains "$OUT" "$MSG_ROLLBACK_HINT" "output"
    assert_up_build "$(short "$B")"
}

case_empty_voices_pending() {
    run_deploy FAKE_EMPTY_VOICES=1
    assert_eq 1 "$RC" "deploy exit"
    assert_file_eq "$WORK/.deploy-previous" "$A $B pending" "state"
    assert_contains "$OUT" "ERROR: health check http://localhost:8080/storyvoice/api/status failed" "output"
    assert_contains "$OUT" "$MSG_ROLLBACK_HINT" "rollback hint"
}

case_rollback_after_fail() {
    run_deploy FAKE_CURL_FAIL=1
    assert_eq 1 "$RC" "failed deploy exit"
    : > "$DOCKER_LOG"
    run_deploy --rollback
    assert_eq 0 "$RC" "rollback exit"
    assert_eq "$A" "$(head_of)" "HEAD after rollback"
    assert_file_eq "$WORK/.deploy-previous" "$A $B rolled-back" "state"
    assert_contains "$OUT" "==> rolling back to ${A:0:7}" "output"
    assert_up_build "$(short "$A")"
    : > "$DOCKER_LOG"
    run_deploy --rollback
    assert_eq 1 "$RC" "second rollback exit"
    assert_contains "$OUT" "ERROR: nothing to roll back; no failed deploy left ${A:0:7} live" "second rollback output"
    assert_eq "$A" "$(head_of)" "HEAD after second rollback"
    assert_file_eq "$WORK/.deploy-previous" "$A $B rolled-back" "state after second rollback"
    assert_eq "" "$(cat "$DOCKER_LOG")" "no docker calls on refusal"
}

case_rollback_when_ok() {
    run_deploy
    assert_eq 0 "$RC" "deploy exit"
    : > "$DOCKER_LOG"
    run_deploy --rollback
    assert_eq 1 "$RC" "rollback exit"
    assert_contains "$OUT" "ERROR: nothing to roll back; no failed deploy left ${B:0:7} live" "output"
    assert_contains "$OUT" "To go back anyway:  DEPLOY_REF=$A scripts/deploy.sh" "output"
    assert_eq "$B" "$(head_of)" "HEAD"
    assert_file_eq "$WORK/.deploy-previous" "$A $B ok" "state"
    assert_eq "" "$(cat "$DOCKER_LOG")" "no docker calls"
}

case_rollback_head_mismatch() {
    # Record says B failed, but A is what's checked out.
    echo "$A $B pending" > "$WORK/.deploy-previous"
    run_deploy --rollback
    assert_eq 1 "$RC" "exit"
    assert_contains "$OUT" "ERROR: nothing to roll back; no failed deploy left ${A:0:7} live" "output"
    assert_eq "$A" "$(head_of)" "HEAD"
    assert_file_eq "$WORK/.deploy-previous" "$A $B pending" "state"
    assert_eq "" "$(cat "$DOCKER_LOG")" "no docker calls"
}

case_dirty_tree() {
    echo hotfix > "$WORK/app.txt"
    run_deploy
    assert_eq 1 "$RC" "pulling deploy exit"
    assert_contains "$OUT" "$MSG_DIRTY" "pulling deploy output"
    assert_eq "$A" "$(head_of)" "HEAD after refusal"
    assert_eq "" "$(cat "$DOCKER_LOG")" "no docker calls on refusal"
    run_deploy --no-pull
    assert_eq 0 "$RC" "--no-pull exit"
    assert_eq "$A" "$(head_of)" "HEAD after --no-pull"
    assert_eq hotfix "$(cat "$WORK/app.txt")" "edit kept"
    assert_up_build "$(short "$A")"
}

case_rollback_no_pull_dirty() {
    git -C "$WORK" reset -q --hard "$B"
    echo "$A $B pending" > "$WORK/.deploy-previous"
    echo hotfix > "$WORK/app.txt"
    run_deploy --rollback --no-pull
    assert_eq 1 "$RC" "exit"
    assert_contains "$OUT" "$MSG_DIRTY" "output"
    assert_eq "$B" "$(head_of)" "HEAD (no checkout)"
    assert_eq hotfix "$(cat "$WORK/app.txt")" "edit kept"
    assert_file_eq "$WORK/.deploy-previous" "$A $B pending" "state"
    assert_eq "" "$(cat "$DOCKER_LOG")" "no docker calls"
}

case_port_fail() {
    run_deploy FAKE_PORT_FAIL=1
    assert_eq 1 "$RC" "exit"
    assert_contains "$OUT" "ERROR: health check http://localhost:/ failed" "output"
    assert_contains "$DOCKER_LOG" "docker compose logs --tail 50 web storyvoice" "logs call"
    assert_contains "$OUT" "fake compose logs" "logs printed"
    assert_contains "$OUT" "$MSG_ROLLBACK_HINT" "output"
    assert_file_eq "$WORK/.deploy-previous" "$A $B pending" "state"
}

case_up_fail() {
    run_deploy FAKE_UP_FAIL=1
    assert_eq 1 "$RC" "exit"
    assert_file_eq "$WORK/.deploy-previous" "$A $B pending" "state"
    assert_not_contains "$DOCKER_LOG" "compose port" "no health check after failed up"
}

case_retry_after_fail() {
    git -C "$WORK" reset -q --hard "$B"
    echo "$A $B pending" > "$WORK/.deploy-previous"
    run_deploy --no-pull
    assert_eq 0 "$RC" "exit"
    assert_up_build "$(short "$B")"
    assert_file_eq "$WORK/.deploy-previous" "$A $B ok" "state"
}

case_sv_unhealthy() {
    run_deploy FAKE_SV_STATUS=unhealthy SV_HEALTH_TIMEOUT=0
    assert_eq 0 "$RC" "exit"
    assert_contains "$OUT" "WARNING: storyvoice is not healthy after 0s (status: unhealthy); deploy continues" "output"
    assert_contains "$DOCKER_LOG" "docker compose logs --tail 30 storyvoice" "logs call"
    assert_contains "$DOCKER_LOG" "docker inspect --format {{.State.Health.Status}} fakesvid" "inspect call"
    assert_file_eq "$WORK/.deploy-previous" "$A $B ok" "state"
}

case_sv_healthy_no_warning() {
    run_deploy SV_HEALTH_TIMEOUT=0
    assert_eq 0 "$RC" "exit"
    assert_not_contains "$OUT" "WARNING" "output"
    assert_not_contains "$DOCKER_LOG" "logs" "no logs call"
}

run_case "successful deploy writes <before> <after> ok" case_deploy_ok
run_case "no-op deploy leaves .deploy-previous untouched" case_noop_deploy
run_case "failed health check leaves pending, exits 1" case_health_fail
run_case "healthy web with no Storyvoice voices still fails deploy" case_empty_voices_pending
run_case "--rollback after failure rolls back; second refuses" case_rollback_after_fail
run_case "--rollback when state is ok refuses" case_rollback_when_ok
run_case "--rollback when HEAD isn't <to> refuses" case_rollback_head_mismatch
run_case "edited tracked file blocks pull; --no-pull allows" case_dirty_tree
run_case "--rollback --no-pull with edits refuses, no checkout" case_rollback_no_pull_dirty
run_case "compose port failure fails health check" case_port_fail
run_case "compose up failure exits before health check" case_up_fail
run_case "retry after failed deploy ends <A> <B> ok" case_retry_after_fail
run_case "unhealthy storyvoice warns, deploy ok" case_sv_unhealthy
run_case "healthy storyvoice prints no warning" case_sv_healthy_no_warning

echo
echo "$PASSED passed, $FAILED failed, $KNOWN known failures"
[ "$FAILED" = 0 ]
