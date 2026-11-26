#!/bin/sh
# Pulls the repo, stamps src/VERSION with the deployed commit, and brings the stack up to date.
# The stamp drives the CSS cache-buster and the service worker cache, so clients update on every deploy.
# Rebuilds the image only when Docker files changed.
# Usage: scripts/deploy.sh [--no-pull] [--rebuild]
set -eu

cd "$(dirname "$0")/.."

pull=1
force_build=0
for arg in "$@"; do
    case "$arg" in
        --no-pull) pull=0 ;;
        --rebuild) force_build=1 ;;
        *) echo "Usage: $0 [--no-pull] [--rebuild]" >&2; exit 2 ;;
    esac
done

# Paths whose change means the image or service definitions need rebuilding.
BUILD_PATHS="Dockerfile docker-compose.yml"

before=$(git rev-parse HEAD)
if [ "$pull" = 1 ]; then
    echo "==> git pull"
    git pull --ff-only
fi
after=$(git rev-parse HEAD)

echo "==> stamp version"
git rev-parse --short HEAD > src/VERSION

rebuild=$force_build
# shellcheck disable=SC2086
if [ "$before" != "$after" ] && ! git diff --quiet "$before" "$after" -- $BUILD_PATHS; then
    echo "==> Docker files changed since $(git rev-parse --short "$before")"
    rebuild=1
fi

if [ "$rebuild" = 1 ]; then
    echo "==> docker compose up -d --build"
    docker compose up -d --build
else
    echo "==> docker compose up -d"
    docker compose up -d
fi

echo "Deployed $(cat src/VERSION)."
