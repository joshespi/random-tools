#!/usr/bin/env bash
# Tests the git/state logic of scripts/deploy.sh (.deploy-previous, --rollback,
# dirty-tree check, rebuild-path check) against a throwaway repo. docker, curl
# and sleep are faked on PATH; nothing touches real containers or this checkout.
#
# Usage: bash scripts/test-deploy.sh
set -uo pipefail

DEPLOY_SH="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/deploy.sh"
WORK="$(mktemp -d)" || exit 1
trap 'rm -rf "$WORK"' EXIT

export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.invalid
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.invalid
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null

# --- Fakes on PATH -------------------------------------------------------------
BIN="$WORK/bin"
mkdir -p "$BIN"
export DOCKER_LOG="$WORK/docker.log"

cat > "$BIN/docker" <<'EOF'
#!/usr/bin/env bash
echo "$*" >> "$DOCKER_LOG"
if [ "$*" = "compose port web 80" ]; then echo "0.0.0.0:8083"; fi
exit 0
EOF

# FAKE_HEALTH=ok answers both health URLs; anything else fails like curl -f on a 5xx.
cat > "$BIN/curl" <<'EOF'
#!/usr/bin/env bash
[ "${FAKE_HEALTH:-ok}" = ok ] || exit 22
for a in "$@"; do
    case "$a" in
        *storyvoice/api/status)
            if [ "${FAKE_STORYVOICE:-ok}" = empty ]; then
                echo '{"voices":[]}'
            else
                echo '{"voices":[{"id":"af_heart"}]}'
            fi
            ;;
    esac
done
exit 0
EOF

printf '#!/usr/bin/env bash\nexit 0\n' > "$BIN/sleep"

FLOCK_NOTE="real flock"
if ! command -v flock >/dev/null 2>&1; then
    # macOS has no flock; the lock isn't under test, so a no-op stands in.
    printf '#!/usr/bin/env bash\nexit 0\n' > "$BIN/flock"
    FLOCK_NOTE="fake flock (none installed)"
fi
chmod +x "$BIN"/*
export PATH="$BIN:$PATH"

# --- Helpers -------------------------------------------------------------------
FAILS=0
CASE_OK=1
note_fail() { echo "    $*"; CASE_OK=0; }

assert_eq() { # expected actual label
    [ "$1" = "$2" ] || note_fail "$3: expected '$1', got '$2'"
}
assert_contains() { # haystack needle label
    [[ "$1" == *"$2"* ]] || note_fail "$3: missing '$2'"
}
assert_not_contains() {
    [[ "$1" != *"$2"* ]] || note_fail "$3: unexpected '$2'"
}

run_case() { # name function
    CASE_OK=1
    "$2"
    if [ "$CASE_OK" = 1 ]; then echo "PASS  $1"; else echo "FAIL  $1"; FAILS=$((FAILS + 1)); fi
}

# Builds origin (bare) with commits A and B, B changing $1, and a clone at A.
# Sets REPO, A, B.
setup() {
    local changed="${1:-src/index.php}" dir
    dir="$(mktemp -d "$WORK/case.XXXX")" || exit 1
    local seed="$dir/seed"
    git init -q -b main "$seed"
    mkdir -p "$seed/scripts" "$seed/src" "$seed/storyvoice" "$seed/apache"
    cp "$DEPLOY_SH" "$seed/scripts/deploy.sh"
    echo "FROM php" > "$seed/Dockerfile"
    echo "services: {}" > "$seed/docker-compose.yml"
    echo "v1" > "$seed/src/index.php"
    echo "v1" > "$seed/storyvoice/app.py"
    echo "v1" > "$seed/apache/site.conf"
    git -C "$seed" add -A && git -C "$seed" commit -q -m A
    A="$(git -C "$seed" rev-parse HEAD)"
    echo "v2" >> "$seed/$changed"
    git -C "$seed" commit -q -am B
    B="$(git -C "$seed" rev-parse HEAD)"

    git clone -q --bare "$seed" "$dir/origin.git"
    git clone -q "$dir/origin.git" "$dir/repo"
    REPO="$dir/repo"
    git -C "$REPO" reset -q --hard "$A"
    : > "$DOCKER_LOG"
}

# Runs deploy.sh in $REPO; sets RC and OUT (stdout+stderr).
deploy() {
    OUT="$(cd "$REPO" && bash scripts/deploy.sh "$@" 2>&1)"
    RC=$?
}

state() { cat "$REPO/.deploy-previous" 2>/dev/null; }
head_sha() { git -C "$REPO" rev-parse HEAD; }

# --- Cases ---------------------------------------------------------------------
t_success_writes_ok() {
    setup
    deploy
    assert_eq 0 "$RC" "exit code"
    assert_eq "$A $B ok" "$(state)" ".deploy-previous"
    assert_eq "$B" "$(head_sha)" "HEAD"
}

t_noop_leaves_record() {
    setup
    git -C "$REPO" reset -q --hard "$B"
    echo "sentinel1 sentinel2 ok" > "$REPO/.deploy-previous"
    deploy
    assert_eq 0 "$RC" "exit code"
    assert_eq "sentinel1 sentinel2 ok" "$(state)" ".deploy-previous"
}

t_failed_health_pending() {
    setup
    FAKE_HEALTH=fail deploy
    assert_eq 1 "$RC" "exit code"
    assert_eq "$A $B pending" "$(state)" ".deploy-previous"
    assert_contains "$OUT" "ERROR: health check" "output"
}

t_empty_voices_pending() {
    setup
    FAKE_STORYVOICE=empty deploy
    assert_eq 1 "$RC" "exit code"
    assert_eq "$A $B pending" "$(state)" ".deploy-previous"
    assert_contains "$OUT" "ERROR: health check http://localhost:8083/storyvoice/api/status failed" "output"
}

t_rollback_after_failure() {
    setup
    FAKE_HEALTH=fail deploy
    deploy --rollback
    assert_eq 0 "$RC" "rollback exit code"
    assert_eq "$A" "$(head_sha)" "HEAD after rollback"
    assert_eq "$A $B rolled-back" "$(state)" ".deploy-previous"
    deploy --rollback
    assert_eq 1 "$RC" "second rollback exit code"
    assert_contains "$OUT" "nothing to roll back" "second rollback output"
    assert_eq "$A" "$(head_sha)" "HEAD after second rollback"
    assert_eq "$A $B rolled-back" "$(state)" ".deploy-previous after second rollback"
}

t_rollback_refuses_when_ok() {
    setup
    deploy
    deploy --rollback
    assert_eq 1 "$RC" "exit code"
    assert_contains "$OUT" "nothing to roll back" "output"
    assert_eq "$B" "$(head_sha)" "HEAD"
    assert_eq "$A $B ok" "$(state)" ".deploy-previous"
}

t_rollback_refuses_head_not_to() {
    setup
    echo "$A $B pending" > "$REPO/.deploy-previous"
    deploy --rollback
    assert_eq 1 "$RC" "exit code"
    assert_contains "$OUT" "nothing to roll back" "output"
    assert_eq "$A" "$(head_sha)" "HEAD"
    assert_eq "$A $B pending" "$(state)" ".deploy-previous"
}

t_dirty_blocks_pull() {
    setup
    echo "hotfix" >> "$REPO/src/index.php"
    deploy
    assert_eq 1 "$RC" "exit code"
    assert_contains "$OUT" "tracked files were edited" "output"
    assert_eq "$A" "$(head_sha)" "HEAD"
}

t_dirty_allowed_no_pull() {
    setup
    echo "hotfix" >> "$REPO/src/index.php"
    deploy --no-pull
    assert_eq 0 "$RC" "exit code"
    assert_eq "$A" "$(head_sha)" "HEAD"
}

check_rebuild() { # path
    setup "$1"
    DEPLOY_REF="$B" deploy
    assert_eq 0 "$RC" "$1 exit code"
    assert_contains "$(cat "$DOCKER_LOG")" "compose up -d --build" "$1 docker log"
}

t_rebuild_paths() {
    local p
    for p in storyvoice/app.py apache/site.conf Dockerfile docker-compose.yml; do
        check_rebuild "$p"
    done
}

t_src_only_no_rebuild() {
    setup src/index.php
    DEPLOY_REF="$B" deploy
    assert_eq 0 "$RC" "exit code"
    local log; log="$(cat "$DOCKER_LOG")"
    assert_contains "$log" "compose up -d --remove-orphans" "docker log"
    assert_not_contains "$log" "--build" "docker log"
}

echo "test-deploy.sh ($FLOCK_NOTE)"
run_case "successful deploy writes '<before> <after> ok'"              t_success_writes_ok
run_case "no-op deploy leaves .deploy-previous untouched"              t_noop_leaves_record
run_case "failed health check leaves pending, exits 1"                 t_failed_health_pending
run_case "healthy web with no Storyvoice voices still fails deploy"     t_empty_voices_pending
run_case "rollback after failure checks out <from>; second refuses"    t_rollback_after_failure
run_case "rollback refuses when state is ok"                           t_rollback_refuses_when_ok
run_case "rollback refuses when HEAD isn't <to>"                       t_rollback_refuses_head_not_to
run_case "edited tracked file blocks a pulling deploy"                 t_dirty_blocks_pull
run_case "edited tracked file allowed with --no-pull"                  t_dirty_allowed_no_pull
run_case "storyvoice/ apache/ Dockerfile docker-compose.yml rebuild"   t_rebuild_paths
run_case "src/-only change does not rebuild"                           t_src_only_no_rebuild

if [ "$FAILS" -gt 0 ]; then
    echo "$FAILS case(s) failed"
    exit 1
fi
echo "all cases passed"
