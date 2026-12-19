#!/usr/bin/env bash
# Go back one version, in one command.
#
#   ./scripts/rollback.sh root@203.0.113.10            # back to the tag the last deploy replaced
#   ./scripts/rollback.sh root@203.0.113.10 <tag>      # back to a tag that is on the machine
#   ./scripts/rollback.sh root@203.0.113.10 --list     # what is on the machine and what is serving
#
# This is a tag switch, not a rebuild: the image from the previous deploy is still on disk, so a
# rollback takes the same time as a restart and does not need a checkout, a build or a migration.
#
# What it does, in this order:
#   1. resolves the tag: the one you named, or PREVIOUS_TAG from /opt/huh/deploy/.deploy-state
#   2. refuses if huh-backend:<tag> is not on the machine. A pruned image is not a rollback target,
#      and starting a tag that is not there would leave the stack with no backend at all.
#   3. drains the running backend: SIGTERM, wait for the container to exit. In-flight requests
#      finish. Live streams, live calls and the match queue are lost, exactly as in any restart:
#      those live in the process, and no version of this script can carry them across.
#   4. starts huh-backend:<tag>. The migrate service does not run: migrations are applied forward
#      and there is no down file, so the schema stays where the newer version left it.
#   5. waits for https://<domain>/ready, and only then rewrites .deploy-state, so CURRENT_TAG is the
#      tag that is actually serving and the same command again goes back to where you came from.
#
# What it does not restore: the schema, the data the newer version wrote, deploy/.env, Firestore.
# docs/DEPLOY_ROLLOUT.md section 5 is the list.
set -euo pipefail

TARGET="${1:-}"
WANTED="${2:-}"
REMOTE_DIR="${HUH_REMOTE_DIR:-/opt/huh}"
READY_TIMEOUT="${HUH_READY_TIMEOUT:-120}"
DRAIN_TIMEOUT="${HUH_DRAIN_TIMEOUT:-45}"

if [ -z "$TARGET" ]; then
	echo "usage: $0 <user@host> [tag|--list]" >&2
	echo "example: $0 root@203.0.113.10" >&2
	exit 2
fi
if ! command -v ssh >/dev/null 2>&1; then
	echo "ssh is required on this machine" >&2
	exit 2
fi

if [ "$WANTED" = "--list" ]; then
	ssh "$TARGET" "REMOTE_DIR='$REMOTE_DIR' bash -s" <<'LIST'
set -euo pipefail
cd "$REMOTE_DIR/deploy"
echo "serving now:  $(docker inspect -f '{{.Config.Image}}' huh-prod-backend 2>/dev/null || echo 'nothing')"
echo "state file:"
sed -n 's/^/  /p' .deploy-state 2>/dev/null || echo "  none (a deploy writes it)"
echo "tags on this machine, newest first:"
docker images huh-backend --format '  {{.Tag}}\t{{.CreatedAt}}\t{{.Size}}' | sort -k2 -r || true
LIST
	exit 0
fi

echo "==> reading the version this host is on"
STATE="$(ssh "$TARGET" "cd '$REMOTE_DIR/deploy' && cat .deploy-state 2>/dev/null || true")"
CURRENT="$(printf '%s\n' "$STATE" | sed -n 's/^CURRENT_TAG=//p' | tail -n 1)"
PREVIOUS="$(printf '%s\n' "$STATE" | sed -n 's/^PREVIOUS_TAG=//p' | tail -n 1)"
SCHEMA="$(printf '%s\n' "$STATE" | sed -n 's/^SCHEMA_MAX_VERSION=//p' | tail -n 1)"
RUNNING_IMAGE="$(ssh "$TARGET" "docker inspect -f '{{.Config.Image}}' huh-prod-backend 2>/dev/null || true" || true)"
RUNNING=""
case "$RUNNING_IMAGE" in
	huh-backend:*) RUNNING="${RUNNING_IMAGE#huh-backend:}" ;;
	*) RUNNING="" ;;
esac

TAG="${WANTED:-$PREVIOUS}"
if [ -z "$TAG" ]; then
	echo "no tag to go back to: the state file has no PREVIOUS_TAG and none was named." >&2
	echo "what is on the machine:" >&2
	ssh "$TARGET" "docker images huh-backend --format '  {{.Tag}} {{.CreatedAt}}'" >&2 || true
	echo "run this again with one of those tags." >&2
	exit 1
fi
if [ -n "$RUNNING" ] && [ "$TAG" = "$RUNNING" ]; then
	echo "huh-backend:$TAG is already the version serving. Nothing to do." >&2
	exit 0
fi

echo "    serving now: huh-backend:${RUNNING:-unknown}"
echo "    going back to: huh-backend:$TAG"
if [ -n "$SCHEMA" ]; then
	echo "    schema stays at version $SCHEMA: a rollback moves the code, not the database"
fi

echo "==> switching to huh-backend:$TAG"
if ! ssh "$TARGET" "REMOTE_DIR='$REMOTE_DIR' TAG='$TAG' DRAIN_TIMEOUT='$DRAIN_TIMEOUT' bash -s" <<'REMOTE'
set -euo pipefail
cd "$REMOTE_DIR/deploy"

if ! docker image inspect "huh-backend:$TAG" >/dev/null 2>&1; then
	echo "!! huh-backend:$TAG is not on this machine, so there is nothing to go back to."
	echo "!! what is here:"
	docker images huh-backend --format '     {{.Tag}}  {{.CreatedAt}}' || true
	echo "!! pick one of those, or fix forward with scripts/deploy.sh. Nothing was stopped or started."
	exit 7
fi

RUNNING="$(docker inspect -f '{{.Config.Image}}' huh-prod-backend 2>/dev/null || true)"
if [ -n "$RUNNING" ]; then
	echo "    draining $RUNNING"
	docker kill -s TERM huh-prod-backend >/dev/null 2>&1 || true
	waited=0
	while [ "$waited" -lt "$DRAIN_TIMEOUT" ]; do
		if [ "$(docker inspect -f '{{.State.Running}}' huh-prod-backend 2>/dev/null || echo false)" != "true" ]; then
			break
		fi
		sleep 1
		waited=$((waited + 1))
	done
	if [ "$(docker inspect -f '{{.State.Running}}' huh-prod-backend 2>/dev/null || echo false)" = "true" ]; then
		echo "!! the running backend did not exit within ${DRAIN_TIMEOUT}s of SIGTERM. Nothing was started."
		docker logs --tail=20 huh-prod-backend 2>&1 || true
		echo "!! it is still serving. Look at it, or force it with: docker kill huh-prod-backend"
		exit 6
	fi
	echo "    the old backend has exited: its last in-flight request answered"
fi

# --no-deps: the database keeps running and the migrate service does not. A migration is applied
# forward and there is no down file; running an older image's migrator would at best do nothing.
echo "    starting huh-backend:$TAG"
HUH_IMAGE_TAG="$TAG" ./compose.sh up -d --no-deps backend >/dev/null
docker inspect -f '    {{.Name}} is {{.State.Status}} on {{.Config.Image}}' huh-prod-backend || true
REMOTE
then
	echo "==> the switch did not complete. The line above that starts with !! says which step." >&2
	exit 1
fi

DOMAIN="$(ssh "$TARGET" "sed -n 's/^HUH_DOMAIN=//p' '$REMOTE_DIR/deploy/.env' | tail -n 1")"
echo "==> waiting for https://$DOMAIN/ready (up to ${READY_TIMEOUT}s)"
READY=0
deadline=$((SECONDS + READY_TIMEOUT))
while [ "$SECONDS" -lt "$deadline" ]; do
	if curl -fsS --max-time 5 "https://$DOMAIN/ready" >/dev/null 2>&1; then
		READY=1
		break
	fi
	sleep 3
done

if [ "$READY" != "1" ]; then
	echo "==> ROLLBACK FAILED: huh-backend:$TAG is running and https://$DOMAIN/ready did not answer 200 within ${READY_TIMEOUT}s" >&2
	echo "    the log usually says why in one line:" >&2
	ssh "$TARGET" "docker logs --tail=40 huh-prod-backend 2>&1 | sed 's/^/      /'" >&2 || true
	echo "    the version you came from is still on this machine. If this one cannot serve either," >&2
	echo "    fix forward: the schema is at ${SCHEMA:-unknown} and no rollback changes that." >&2
	exit 1
fi

echo "==> huh-backend:$TAG is ready at https://$DOMAIN"
ssh "$TARGET" "REMOTE_DIR='$REMOTE_DIR' TAG='$TAG' PREV='$RUNNING' bash -s" <<'STATE'
set -euo pipefail
cd "$REMOTE_DIR/deploy"
SCHEMA="$(./compose.sh exec -T db psql -U huh -d huh -tAc 'select max(version) from schema_migrations' 2>/dev/null | tr -d '[:space:]' || true)"
cat > .deploy-state <<STATEEOF
# Written by scripts/deploy.sh and scripts/rollback.sh on every switch; this is what the next
# rollback reads. One KEY=value per line, no quotes. Do not edit by hand: a CURRENT_TAG that is not
# what is running makes every later rollback go somewhere else.
CURRENT_TAG=$TAG
PREVIOUS_TAG=$PREV
CURRENT_GIT_SHA=rolled-back
CURRENT_DEPLOYED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
SCHEMA_MAX_VERSION=${SCHEMA:-unknown}
STATEEOF
chmod 644 .deploy-state
echo "    current huh-backend:$TAG, previous ${PREV:-none}, schema at ${SCHEMA:-unknown}"
STATE

echo
echo "Rolled back to huh-backend:$TAG."
echo "  - the same command again goes forward to huh-backend:${RUNNING:-none}, because the state file"
echo "    now records it as PREVIOUS_TAG"
echo "  - the schema was not touched: it is at ${SCHEMA:-unknown}, which is where the newer version left it"
echo "  - data the newer version wrote is still there: a rollback is not an undo"
exit 0
