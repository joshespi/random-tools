#!/usr/bin/env bash
# Tests scripts/deploy-pull.sh against a throwaway git repo. The real
# scripts/deploy.sh does the deploying, with fake docker, curl and sleep first
# on PATH (the same fakes as scripts/test-deploy.sh). Needs bash, git and
# flock; writes only under a mktemp dir, so it runs from a read-only checkout.
#
# Usage: bash scripts/test-deploy-pull.sh
#
# Fakes are steered by env vars:
#   FAKE_UP_FAIL=1     docker compose up exits 1
#   FAKE_CURL_FAIL=1   every curl exits 22
set -u

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_PULL="$DIR/deploy-pull.sh"
SRC_DEPLOY="$DIR/deploy.sh"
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
    "compose port") echo "0.0.0.0:8080" ;;
    "compose ps") echo "fakesvid" ;;
    "compose logs") echo "fake compose logs" ;;
    inspect*) echo "healthy" ;;
esac
exit 0
EOF

cat > "$FAKEBIN/curl" <<'EOF'
#!/usr/bin/env bash
echo "curl $*" >> "$CURL_LOG"
[ "${FAKE_CURL_FAIL:-0}" = 1 ] && exit 22
url="${!#}"
case "$url" in *storyvoice/api/status) echo '{"voices":[{"id":"fake"}]}' ;; esac
exit 0
EOF

# deploy.sh sleeps between health-check tries; don't wait for real.
printf '#!/bin/sh\nexit 0\n' > "$FAKEBIN/sleep"
chmod +x "$FAKEBIN/docker" "$FAKEBIN/curl" "$FAKEBIN/sleep"

# --- Fixture ------------------------------------------------------------------
# origin: bare repo whose main has commits A, B, C, plus X on a side branch
# that is never pushed (a tag on X brings it along). work: clone of origin on
# A, with deploy.sh and deploy-pull.sh copied in untracked. No tags until a
# case pushes them with tag_on.
ORIGIN="$T/origin.git" WORK="$T/work" SEED="$T/seed" A="" B="" C="" X=""
setup_repo() {
    rm -rf "$ORIGIN" "$WORK" "$SEED" "$DOCKER_LOG" "$CURL_LOG"
    git init -q --bare -b main "$ORIGIN"
    git init -q -b main "$SEED"
    (
        cd "$SEED" || exit 1
        echo one > app.txt
        git add app.txt && git commit -q -m A
        echo two > app.txt
        git commit -q -am B
        echo three > app.txt
        git commit -q -am C
        git push -q "$ORIGIN" main
        git checkout -q -b side HEAD~2
        echo side > app.txt
        git commit -q -am X
    )
    A="$(git -C "$SEED" rev-parse main~2)"
    B="$(git -C "$SEED" rev-parse main~1)"
    C="$(git -C "$SEED" rev-parse main)"
    X="$(git -C "$SEED" rev-parse side)"
    git clone -q "$ORIGIN" "$WORK"
    git -C "$WORK" reset -q --hard "$A"
    mkdir -p "$WORK/scripts"
    cp "$SRC_DEPLOY" "$WORK/scripts/deploy.sh"
    cp "$SRC_PULL" "$WORK/scripts/deploy-pull.sh"
    : > "$DOCKER_LOG"
    : > "$CURL_LOG"
}

# tag_on name commit [annotated]: tags in seed and pushes just the tag.
tag_on() {
    if [ "${3:-}" = annotated ]; then
        git -C "$SEED" tag -a -m "$1" "$1" "$2"
    else
        git -C "$SEED" tag "$1" "$2"
    fi
    git -C "$SEED" push -q "$ORIGIN" "refs/tags/$1"
}

# Runs $WORK's deploy-pull.sh from outside $WORK (it must find its own repo);
# extra env as leading VAR=x words. Sets RC and OUT.
OUT="$T/out.txt" RC=0
run_pull() {
    local envs=()
    while [ $# -gt 0 ] && [[ "$1" == *=* ]]; do envs+=("$1"); shift; done
    (cd "$T" && env PATH="$FAKEBIN:$PATH" "${envs[@]}" bash "$WORK/scripts/deploy-pull.sh" "$@") > "$OUT" 2>&1
    RC=$?
}

head_of() { git -C "$WORK" rev-parse HEAD; }
short() { git -C "$WORK" rev-parse --short "$1"; }

# --- Asserts ------------------------------------------------------------------
CASE_FAILED=0
fail() { CASE_FAILED=1; echo "    $*"; }
assert_eq() { # expected actual label
    [ "$1" = "$2" ] || fail "$3: expected [$1], got [$2]"
}
assert_contains() { # file needle label
    grep -qF -- "$2" "$1" || fail "$3: [$2] not found in $(basename "$1")"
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
assert_no_docker() { # label
    assert_eq "" "$(cat "$DOCKER_LOG")" "$1"
}
assert_quiet() { # label
    assert_eq "" "$(cat "$OUT")" "$1"
}

PASSED=0 FAILED=0
# run_case name func
run_case() {
    CASE_FAILED=0
    setup_repo
    "$2" > "$T/case.txt"
    if [ "$CASE_FAILED" = 0 ]; then
        PASSED=$((PASSED + 1))
        echo "PASS  $1"
    else
        FAILED=$((FAILED + 1))
        echo "FAIL  $1"
        cat "$T/case.txt"
        echo "    --- last deploy-pull output:"
        sed 's/^/    /' "$OUT"
    fi
}

# --- Cases --------------------------------------------------------------------
STATE="$T/work/.deploy-pull-state"

case_no_tags() {
    run_pull
    assert_eq 0 "$RC" "exit"
    assert_quiet "output"
    assert_eq "$A" "$(head_of)" "HEAD"
    assert_no_docker "no docker calls"
    assert_file_eq "$STATE" "<missing>" "state"
}

case_new_tag_deploys() {
    tag_on v1.0.0 "$B"
    run_pull
    assert_eq 0 "$RC" "exit"
    assert_eq "$B" "$(head_of)" "HEAD"
    assert_file_eq "$STATE" "v1.0.0 $B ok" "state"
    # deploy.sh ran and recorded its own move from A to the tag.
    assert_file_eq "$WORK/.deploy-previous" "$A $B ok" "deploy.sh state"
    assert_up_build "$(short "$B")"
    assert_contains "$OUT" "==> deploying v1.0.0 (${B:0:7})" "output"
    assert_contains "$OUT" "==> deployed v1.0.0" "output"
}

case_same_tag_noop() {
    tag_on v1.0.0 "$B"
    run_pull
    assert_eq 0 "$RC" "first exit"
    : > "$DOCKER_LOG"
    run_pull
    assert_eq 0 "$RC" "second exit"
    assert_quiet "second output"
    assert_no_docker "no docker calls on second run"
    assert_file_eq "$STATE" "v1.0.0 $B ok" "state"
}

case_tag_off_main_ignored() {
    tag_on v9.0.0 "$X"
    run_pull
    assert_eq 0 "$RC" "exit with only an off-main tag"
    assert_quiet "output"
    assert_eq "$A" "$(head_of)" "HEAD"
    assert_no_docker "no docker calls"
    assert_file_eq "$STATE" "<missing>" "state"
    # A lower tag on main still deploys; the higher off-main one is skipped.
    tag_on v1.0.0 "$B"
    run_pull
    assert_eq 0 "$RC" "exit with a tag on main too"
    assert_eq "$B" "$(head_of)" "HEAD"
    assert_file_eq "$STATE" "v1.0.0 $B ok" "state"
}

case_version_sort() {
    tag_on v1.9.0 "$B"
    tag_on v1.10.0 "$C"
    tag_on v1.10.0-rc1 "$B"
    run_pull
    assert_eq 0 "$RC" "exit"
    assert_eq "$C" "$(head_of)" "HEAD"
    assert_file_eq "$STATE" "v1.10.0 $C ok" "state"
}

case_failure_rolls_back_once() {
    tag_on v1.0.0 "$B"
    run_pull FAKE_CURL_FAIL=1
    assert_eq 1 "$RC" "exit"
    assert_eq "$A" "$(head_of)" "HEAD after rollback"
    assert_file_eq "$STATE" "v1.0.0 $B failed" "state"
    assert_file_eq "$WORK/.deploy-previous" "$A $B rolled-back" "deploy.sh state"
    assert_contains "$OUT" "ERROR: deploy of v1.0.0 failed; rolling back" "output"
    assert_contains "$OUT" "==> rolling back to ${A:0:7}" "rollback output"
    assert_contains "$OUT" "Not retrying v1.0.0." "output"
    # Next tick, now healthy: the same tag is not tried again.
    : > "$DOCKER_LOG"
    run_pull
    assert_eq 0 "$RC" "retry exit"
    assert_quiet "retry output"
    assert_no_docker "no docker calls on retry"
    assert_eq "$A" "$(head_of)" "HEAD after retry"
    assert_file_eq "$STATE" "v1.0.0 $B failed" "state after retry"
}

case_failure_before_checkout() {
    # deploy.sh refuses over an edited tracked file, so the rollback refuses
    # too; the tag is still recorded as failed.
    tag_on v1.0.0 "$B"
    echo hotfix > "$WORK/app.txt"
    run_pull
    assert_eq 1 "$RC" "exit"
    assert_eq "$A" "$(head_of)" "HEAD"
    assert_file_eq "$STATE" "v1.0.0 $B failed" "state"
    assert_contains "$OUT" "ERROR: rollback did not run (see above)" "output"
    assert_no_docker "no docker calls"
}

case_newer_tag_after_failure() {
    tag_on v1.0.0 "$B"
    run_pull FAKE_UP_FAIL=1
    assert_eq 1 "$RC" "failed exit"
    assert_file_eq "$STATE" "v1.0.0 $B failed" "state after failure"
    : > "$DOCKER_LOG"
    tag_on v1.0.1 "$C"
    run_pull
    assert_eq 0 "$RC" "exit"
    assert_eq "$C" "$(head_of)" "HEAD"
    assert_file_eq "$STATE" "v1.0.1 $C ok" "state"
    assert_up_build "$(short "$C")"
}

case_already_live() {
    git -C "$WORK" reset -q --hard "$B"
    tag_on v1.0.0 "$B"
    run_pull
    assert_eq 0 "$RC" "exit"
    assert_no_docker "no docker calls"
    assert_file_eq "$STATE" "v1.0.0 $B live" "state"
    assert_contains "$OUT" "v1.0.0 (${B:0:7}) is already checked out" "output"
}

case_unsigned_rejected() {
    tag_on v1.0.0 "$B" annotated
    run_pull DEPLOY_REQUIRE_SIGNED=1
    assert_eq 1 "$RC" "exit"
    assert_eq "$A" "$(head_of)" "HEAD"
    assert_no_docker "no docker calls"
    assert_file_eq "$STATE" "v1.0.0 $B rejected" "state"
    assert_contains "$OUT" "ERROR: v1.0.0 did not verify" "output"
}

case_locked_skips() {
    tag_on v1.0.0 "$B"
    exec 7>"$WORK/.deploy-pull.lock"
    flock -n 7
    run_pull
    exec 7>&-
    assert_eq 0 "$RC" "exit"
    assert_contains "$OUT" "skipping this tick" "output"
    assert_eq "$A" "$(head_of)" "HEAD"
    assert_no_docker "no docker calls"
}

case_repo_dir_arg() {
    # How a sibling repo uses it: this repo's script, the other repo's
    # checkout and deploy script.
    tag_on v1.0.0 "$B"
    (cd "$T" && env PATH="$FAKEBIN:$PATH" bash "$SRC_PULL" "$WORK") > "$OUT" 2>&1
    RC=$?
    assert_eq 0 "$RC" "exit"
    assert_eq "$B" "$(head_of)" "HEAD"
    assert_file_eq "$STATE" "v1.0.0 $B ok" "state"
}

run_case "no tags: nothing happens" case_no_tags
run_case "new tag on main deploys and is recorded ok" case_new_tag_deploys
run_case "same tag again is a quiet no-op" case_same_tag_noop
run_case "tag not on main is ignored" case_tag_off_main_ignored
run_case "highest tag by version sort wins, rc below release" case_version_sort
run_case "failed deploy rolls back, is not retried" case_failure_rolls_back_once
run_case "failure before checkout is recorded, rollback refuses" case_failure_before_checkout
run_case "newer tag after a failure deploys" case_newer_tag_after_failure
run_case "tag already checked out is recorded live" case_already_live
run_case "DEPLOY_REQUIRE_SIGNED=1 rejects an unsigned tag" case_unsigned_rejected
run_case "a held lock skips the tick" case_locked_skips
run_case "repo dir as argument" case_repo_dir_arg

echo
echo "$PASSED passed, $FAILED failed"
[ "$FAILED" = 0 ]
