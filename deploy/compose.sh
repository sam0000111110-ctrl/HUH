#!/usr/bin/env bash
# Run docker compose for the production stack at the version this host is on.
#
#   ./deploy/compose.sh ps
#   ./deploy/compose.sh logs --tail=100 backend
#   ./deploy/compose.sh up -d --no-deps backend
#
# The image tag is not a constant: deploy/docker-compose.prod.yml refuses to run without
# HUH_IMAGE_TAG, and scripts/deploy.sh and scripts/rollback.sh write the tag that is serving into
# deploy/.deploy-state. This reads it, so a by-hand command names the same version the deploy does
# instead of guessing or running whatever `latest` happens to be.
#
# An explicit HUH_IMAGE_TAG in the environment wins, which is how a rollback switches versions.
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -f .env ]; then
	echo "no .env here: this is not a deployed stack, or the deploy never got this far." >&2
	exit 2
fi

TAG="${HUH_IMAGE_TAG:-}"
if [ -z "$TAG" ] && [ -f .deploy-state ]; then
	TAG="$(sed -n 's/^CURRENT_TAG=//p' .deploy-state | tail -n 1)"
fi
# No state file means a first run or a by-hand build: name it something that is visibly not a
# commit, so `docker images` never shows a tag that could be mistaken for a version.
export HUH_IMAGE_TAG="${TAG:-local}"

exec docker compose --env-file .env -f docker-compose.prod.yml "$@"
