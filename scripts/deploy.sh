#!/usr/bin/env bash
# Ship the HUH backend to a VPS, one version at a time, and leave the previous version on disk.
#
#   ./scripts/deploy.sh root@203.0.113.10 api.yourdomain.com
#
# The image is tagged with the commit it was built from, so what is on the machine is the version
# that runs, the version before it stays there, and going back is one command (scripts/rollback.sh)
# with no rebuild and no checkout. docs/DEPLOY_ROLLOUT.md is the long form, including what a deploy
# does not make seamless: live streams, live calls and the match queue live in the process.
#
# What it does, in this order, stopping at the first step that fails:
#   1. refuses to run on a dirty tree: the tag is the commit, and the deploy copies the tree
#   2. copies backend/ and deploy/ to /opt/huh on the server
#   3. creates /opt/huh/deploy/.env once, with a generated database password, admin key and metrics
#      token, and empty blanks for the values only the owner can supply
#   4. checks those blanks before anything is built (deploy/check-env.sh prints every one in a pass)
#   5. validates the compose file, and validates the Caddyfile in a throwaway container, because a
#      Caddyfile that does not parse takes the site down when Caddy restarts
#   6. builds huh-backend:<commit> and runs the migrations from that image, while the old backend is
#      still serving. A failed migration stops here and nothing is swapped.
#   7. drains the old backend: SIGTERM, then wait for the container to exit, which is the point its
#      last in-flight request has answered and Caddy has stopped routing to it
#   8. starts huh-backend:<commit> and waits for https://<domain>/ready. If it never answers, the
#      deploy stops, prints what failed and the one command that goes back.
#   9. records the new tag and the previous one in deploy/.deploy-state, which is what rollback reads
#  10. installs /etc/cron.d/huh: the nightly dump, the hourly ledger reconcile, the Monday drill
#
# Re-running it deploys the current commit again and keeps the existing .env, database volume and
# .deploy-state. It never touches DNS and never stores a secret in the repo.
#
# Before the first run:
#   - point the domain's A record at the server IP
#   - make sure ports 22, 80 and 443 are open on the server
#   - have SSH access as root (or a user that can run docker)
set -euo pipefail

TARGET="${1:-}"
DOMAIN="${2:-}"
REMOTE_DIR="${HUH_REMOTE_DIR:-/opt/huh}"
SKIP_BUILD="${SKIP_BUILD:-0}"
KEEP_IMAGES="${HUH_KEEP_IMAGES:-5}"
READY_TIMEOUT="${HUH_READY_TIMEOUT:-120}"
DRAIN_TIMEOUT="${HUH_DRAIN_TIMEOUT:-45}"

if [ -z "$TARGET" ] || [ -z "$DOMAIN" ]; then
	echo "usage: $0 <user@host> <domain>" >&2
	echo "example: $0 root@203.0.113.10 api.yourdomain.com" >&2
	exit 2
fi

if ! command -v rsync >/dev/null 2>&1; then
	echo "rsync is required on this machine" >&2
	exit 2
fi
if ! command -v ssh >/dev/null 2>&1; then
	echo "ssh is required on this machine" >&2
	exit 2
fi

# --- the tag is the commit ---------------------------------------------------
# A tag that is not the commit turns the rollback into a guess: "the previous version" would be
# whatever image happened to be built from an uncommitted tree. So the tree has to be the commit.
GIT_SHA=""
if [ -n "${HUH_IMAGE_TAG:-}" ]; then
	echo "==> tag: huh-backend:$HUH_IMAGE_TAG (HUH_IMAGE_TAG)"
else
	if ! git rev-parse --git-dir >/dev/null 2>&1; then
		echo "this is not a git checkout, so there is no commit to name the image after." >&2
		echo "run it from a checkout, or set HUH_IMAGE_TAG to the tag you mean to build." >&2
		exit 2
	fi
	GIT_SHA="$(git rev-parse HEAD)"
	HUH_IMAGE_TAG="$(git rev-parse --short=12 HEAD)"
	if [ -n "$(git status --porcelain)" ] && [ "${HUH_ALLOW_DIRTY:-0}" != "1" ]; then
		echo "the working tree is not the commit the image would be tagged with:" >&2
		git status --porcelain | sed -n '1,20p' >&2
		echo "the deploy copies the working tree, so this tag would name code that is not what runs." >&2
		echo "commit the changes, or set HUH_ALLOW_DIRTY=1 to ship them under this commit's tag anyway." >&2
		exit 2
	fi
	echo "==> tag: huh-backend:$HUH_IMAGE_TAG (commit ${GIT_SHA})"
fi

echo "==> checking docker on $TARGET"
if ! ssh "$TARGET" 'command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1'; then
	echo "docker with the compose plugin is missing on the server." >&2
	echo "install it first: https://docs.docker.com/engine/install/" >&2
	exit 1
fi

echo "==> copying the backend to $TARGET:$REMOTE_DIR"
ssh "$TARGET" "mkdir -p '$REMOTE_DIR'"
rsync -az --delete \
	--exclude 'node_modules' \
	--exclude '.env' \
	--exclude 'test' \
	./backend/ "$TARGET:$REMOTE_DIR/backend/"
# .env and .deploy-state are the two files on the server that must survive a copy: .env holds the
# secrets, and .deploy-state is the rollback target. `--delete` would take both with it.
rsync -az --delete \
	--exclude '.env' \
	--exclude '.deploy-state' \
	./deploy/ "$TARGET:$REMOTE_DIR/deploy/"

echo "==> preparing deploy/.env on the server"
ssh "$TARGET" "REMOTE_DIR='$REMOTE_DIR' DOMAIN='$DOMAIN' bash -s" <<'REMOTE'
set -euo pipefail
ENV_FILE="$REMOTE_DIR/deploy/.env"
if [ -f "$ENV_FILE" ]; then
	echo "    keeping the existing $ENV_FILE"
else
	DB_PASSWORD="$(head -c 32 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 32)"
	ADMIN_KEY="$(head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 48)"
	METRICS_TOKEN="$(head -c 32 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 32)"
	cat > "$ENV_FILE" <<ENVEOF
HUH_DOMAIN=$DOMAIN
HUH_DB_PASSWORD=$DB_PASSWORD
FIREBASE_PROJECT_ID=huh-2026
ANDROID_PACKAGE_NAME=com.aistudio.ayer.live
LIVEKIT_URL=
LIVEKIT_API_KEY=
LIVEKIT_API_SECRET=
ADMIN_UIDS=
ADMIN_API_KEY=$ADMIN_KEY
PUSH_ENABLED=false
FIREBASE_SERVICE_ACCOUNT_JSON=
GOOGLE_PLAY_SERVICE_ACCOUNT_JSON=
MODERATION_PROVIDER=
GOOGLE_VISION_API_KEY=
SIGHTENGINE_API_USER=
SIGHTENGINE_API_SECRET=
OPENAI_API_KEY=
# Generated on first run. /metrics answers 403 in production without it, so the alert rules in
# deploy/alerts cannot scrape until this value is in the scraper's x-metrics-token header.
METRICS_TOKEN=$METRICS_TOKEN
# Empty until there is somewhere off this machine to put the nightly dump: rclone, aws s3 cp, scp.
# A dump on the same disk as the database does not survive losing the box.
HUH_BACKUP_OFFBOX_CMD=
ENVEOF
	chmod 600 "$ENV_FILE"
	echo "    created $ENV_FILE (mode 600)"
fi
REMOTE

# The check runs on the server, where the file is, and before the build: a compose interpolation
# failure names one variable and stops, which is how a first deploy used to end with no idea what the
# other four were.
echo "==> checking deploy/.env before anything is built"
if ! ssh "$TARGET" "cd '$REMOTE_DIR' && ./deploy/check-env.sh deploy/.env deploy"; then
	echo "==> stopping here: nothing was built or started." >&2
	echo "    Fill the values listed above in $TARGET:$REMOTE_DIR/deploy/.env, then run this script again." >&2
	exit 1
fi

echo "==> validating the compose file with the values now in .env"
ssh "$TARGET" "cd '$REMOTE_DIR/deploy' && ./compose.sh config -q"

# What is serving right now, read from the container rather than from a file: the state file is
# written after a successful swap, and a container someone started by hand is still the thing that
# has to be replaced and rolled back to.
PREV_IMAGE="$(ssh "$TARGET" "docker inspect -f '{{.Config.Image}}' huh-prod-backend 2>/dev/null || true" || true)"
PREV_TAG=""
case "$PREV_IMAGE" in
	huh-backend:*) PREV_TAG="${PREV_IMAGE#huh-backend:}" ;;
	*) PREV_TAG="" ;;
esac
if [ -n "$PREV_TAG" ]; then
	echo "==> serving now: huh-backend:$PREV_TAG (kept on disk for a rollback)"
else
	echo "==> serving now: nothing (first deploy)"
fi

echo "==> validating the Caddyfile, building huh-backend:$HUH_IMAGE_TAG, running migrations"
if ! ssh "$TARGET" "REMOTE_DIR='$REMOTE_DIR' TAG='$HUH_IMAGE_TAG' SKIP_BUILD='$SKIP_BUILD' bash -s" <<'REMOTE'
set -euo pipefail
cd "$REMOTE_DIR/deploy"
export HUH_IMAGE_TAG="$TAG"

# Before anything is swapped. A Caddyfile that does not parse takes the whole domain down when Caddy
# restarts, and every check in this script is behind Caddy, so that failure would look like a
# backend problem from here and a DNS problem from a browser.
if ! docker run --rm -v "$PWD/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2-alpine \
	caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/tmp/huh-caddy-validate.log 2>&1; then
	echo "!! the Caddyfile is not valid Caddy configuration. Nothing was built or swapped."
	sed -n '1,20p' /tmp/huh-caddy-validate.log
	exit 4
fi
echo "    Caddyfile: valid"

if [ "$SKIP_BUILD" = "1" ]; then
	echo "    skipping the build (SKIP_BUILD=1): huh-backend:$TAG must already be on this machine"
else
	./compose.sh build backend migrate
fi

echo "    starting the database"
./compose.sh up -d db >/dev/null

# The new version's migrations, applied while the old version is still serving. A migration runs in
# its own transaction, so a failure leaves the schema where the last committed migration left it.
echo "    migrations from huh-backend:$TAG"
set +e
./compose.sh run --rm migrate
migrate_status=$?
set -e
if [ "$migrate_status" -ne 0 ]; then
	echo "!! the migration exited $migrate_status. Nothing was swapped: huh-backend:$TAG is not serving,"
	echo "!! and the version that was serving before this script ran still is."
	echo "!! the output above names the migration file that failed."
	exit 3
fi
REMOTE
then
	echo "==> stopping: the build or the migration failed, so the version that is serving is unchanged." >&2
	echo "    nothing to roll back: the swap never happened." >&2
	exit 1
fi

echo "==> draining the old backend, then starting huh-backend:$HUH_IMAGE_TAG"
if ! ssh "$TARGET" "REMOTE_DIR='$REMOTE_DIR' TAG='$HUH_IMAGE_TAG' DRAIN_TIMEOUT='$DRAIN_TIMEOUT' bash -s" <<'REMOTE'
set -euo pipefail
cd "$REMOTE_DIR/deploy"
export HUH_IMAGE_TAG="$TAG"

# Caddy is what decides when the backend takes traffic, so it runs this Caddyfile before the swap.
# `up` does not notice that a bind-mounted file changed, which is why the reload is explicit: it
# validates the new configuration and keeps the old one if it does not.
./compose.sh up -d --no-deps caddy >/dev/null
reloaded=0
for attempt in 1 2 3 4 5; do
	if ./compose.sh exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1; then
		reloaded=1
		break
	fi
	sleep 1
done
if [ "$reloaded" != "1" ]; then
	echo "!! Caddy would not reload the Caddyfile, so the swap did not start and the old backend is serving."
	./compose.sh logs --tail=20 caddy || true
	exit 5
fi
echo "    Caddy is running the Caddyfile in this checkout"

# Stop taking traffic before stopping the process: SIGTERM makes /ready answer 503, Caddy's health
# check takes the upstream out of rotation, and the process finishes what it already accepted and
# exits 0. Waiting for the exit is the proof the drain finished; the timeout is the proof it did not
# hang, and it is named rather than guessed.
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
		echo "!! the old backend did not exit within ${DRAIN_TIMEOUT}s of SIGTERM. Nothing was started."
		echo "!! its log says which request it is still finishing:"
		docker logs --tail=20 huh-prod-backend 2>&1 || true
		echo "!! the old backend is still the one serving. Look at it, or force it with: docker kill huh-prod-backend"
		exit 6
	fi
	echo "    the old backend has exited: its last in-flight request answered"
fi

echo "    starting huh-backend:$TAG"
./compose.sh up -d --no-deps backend >/dev/null
docker inspect -f '    {{.Name}} is {{.State.Status}} on {{.Config.Image}}' huh-prod-backend || true
REMOTE
then
	echo "==> stopping: the swap did not complete. The line above that starts with !! says which step." >&2
	exit 1
fi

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
	echo "==> DEPLOY FAILED: huh-backend:$HUH_IMAGE_TAG is running and https://$DOMAIN/ready did not answer 200 within ${READY_TIMEOUT}s" >&2
	echo "    what failed, in the order that decides what to do about it:" >&2
	ssh "$TARGET" "REMOTE_DIR='$REMOTE_DIR' DOMAIN='$DOMAIN' bash -s" <<'DIAG' >&2 || true
set -uo pipefail
cd "$REMOTE_DIR/deploy"
echo "    the container:"
docker inspect -f '      {{.Config.Image}} status={{.State.Status}} restarts={{.RestartCount}} health={{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' huh-prod-backend 2>&1 | sed 's/^/  /'
echo "    /live through the proxy (is the process answering at all?):"
curl -s -o /dev/null -w '      /live -> %{http_code}\n' --max-time 5 "https://$DOMAIN/live" || echo "      /live -> no answer"
echo "    the last 40 log lines of the backend:"
docker logs --tail=40 huh-prod-backend 2>&1 | sed 's/^/      /'
echo "    a log line saying CONFIG ERROR means a value in deploy/.env is wrong, not the code:"
echo "      ./deploy/check-env.sh deploy/.env deploy"
DIAG
	echo "    the previous version is on this machine. Go back with one command:" >&2
	echo "      ./scripts/rollback.sh $TARGET${PREV_TAG:+ $PREV_TAG}" >&2
	echo "    or forward: fix it, commit, and run this script again. The schema stays where it is either way." >&2
	exit 1
fi

echo "==> backend is ready at https://$DOMAIN"
curl -fsS "https://$DOMAIN/ready" || true
echo

echo "==> recording the version this host is on"
ssh "$TARGET" "REMOTE_DIR='$REMOTE_DIR' TAG='$HUH_IMAGE_TAG' PREV='$PREV_TAG' SHA='$GIT_SHA' KEEP='$KEEP_IMAGES' bash -s" <<'STATE'
set -euo pipefail
cd "$REMOTE_DIR/deploy"
SCHEMA="$(./compose.sh exec -T db psql -U huh -d huh -tAc 'select max(version) from schema_migrations' 2>/dev/null | tr -d '[:space:]' || true)"
cat > .deploy-state <<STATEEOF
# Written by scripts/deploy.sh and scripts/rollback.sh on every switch; this is what the next
# rollback reads. One KEY=value per line, no quotes. Do not edit by hand: a CURRENT_TAG that is not
# what is running makes every later rollback go somewhere else.
CURRENT_TAG=$TAG
PREVIOUS_TAG=$PREV
CURRENT_GIT_SHA=$SHA
CURRENT_DEPLOYED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
SCHEMA_MAX_VERSION=${SCHEMA:-unknown}
STATEEOF
chmod 644 .deploy-state

# The tags behind this one are what a rollback goes back to, so they stay on disk. This keeps the
# newest $KEEP and never removes the tag recorded as PREVIOUS_TAG, which can be older than that.
if [ "$KEEP" -gt 0 ] 2>/dev/null; then
	old_tags="$(docker images huh-backend --format '{{.CreatedAt}}\t{{.Tag}}' | sort -r | tail -n +$((KEEP + 1)) | cut -f2)"
	for t in $old_tags; do
		[ "$t" = "$PREV" ] && continue
		[ "$t" = "$TAG" ] && continue
		docker image rm "huh-backend:$t" >/dev/null 2>&1 || true
	done
fi
echo "    current huh-backend:$TAG, previous ${PREV:-none}, schema at ${SCHEMA:-unknown}"
STATE

echo "==> installing the backup, reconcile and restore-drill schedules"
ssh "$TARGET" "REMOTE_DIR='$REMOTE_DIR' CRON_FILE='${HUH_CRON_FILE:-}' bash -s" <<'REMOTE'
set -euo pipefail
CRON_FILE="${CRON_FILE:-/etc/cron.d/huh}"
# cron.d is read only when cron itself is installed; a minimal image can be missing it, and a
# schedule that silently never runs is worse than one that says it is not installed. The question is
# asked only about the real path: an explicit CRON_FILE is someone else's file (a test's temporary
# root, a container image, another scheduler) and whether cron runs there is not this script's call.
if [ "$CRON_FILE" = "/etc/cron.d/huh" ] && ! command -v cron >/dev/null 2>&1 && ! systemctl is-active --quiet cron 2>/dev/null; then
	echo "    cron is not installed on this server, so none of these schedules will run."
	echo "    install it (apt-get install -y cron) and re-run this script, or add the lines from"
	echo "    $REMOTE_DIR/deploy/crontab.example to a crontab by hand."
	exit 0
fi
# deploy/.env is sourced so HUH_BACKUP_OFFBOX_CMD set there reaches the backup, and so the dump keeps
# the same database password the stack runs with.
cat > "$CRON_FILE" <<CRONEOF
# Written by scripts/deploy.sh on every deploy: edits here are overwritten. The lines are
# deploy/crontab.example; deploy/.env is sourced so HUH_BACKUP_* set there applies.
SHELL=/bin/bash
PATH=/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
HUH_BACKUP_DIR=/var/backups/huh
HUH_BACKUP_KEEP_DAYS=14

# 03:15 UTC daily: logical backup of the ledger.
15 3 * * * root cd $REMOTE_DIR && set -a && . deploy/.env && set +a && ./deploy/backup.sh >> /var/log/huh-backup.log 2>&1

# Hourly: compare the ledger against the balance snapshot and log any mismatch.
5 * * * * root cd $REMOTE_DIR && ./deploy/compose.sh exec -T backend node scripts/reconcile.mjs >> /var/log/huh-reconcile.log 2>&1

# Monday 04:00 UTC: restore the newest dump into a throwaway database, which proves the backup is
# readable without touching production data.
0 4 * * 1 root cd $REMOTE_DIR && set -a && . deploy/.env && set +a && ./deploy/backup.sh --drill "\$(ls -1t /var/backups/huh/huh-*.sql.gz 2>/dev/null | head -1)" >> /var/log/huh-backup.log 2>&1
CRONEOF
chmod 644 "$CRON_FILE"
echo "    wrote $CRON_FILE (03:15 UTC dump, hourly reconcile, Monday restore drill)"
REMOTE

# A backup nobody can move off the machine is not a backup, and the absence of a destination is
# the owner's decision to make, not one to invent here. Say it once, where it will be read.
if ssh "$TARGET" "grep -qE '^HUH_BACKUP_OFFBOX_CMD=.+' '$REMOTE_DIR/deploy/.env'"; then
	echo "==> backup: nightly at 03:15 UTC, kept 14 days, copied off the machine"
else
	echo "==> backup: nightly at 03:15 UTC, kept 14 days, but it only exists on this machine"
	echo "    HUH_BACKUP_OFFBOX_CMD is empty in $REMOTE_DIR/deploy/.env, so losing the box loses"
	echo "    every dump. Set it to a command that receives the dump path as its first argument"
	echo "    (rclone, aws s3 cp, scp to a second host). The destination is your choice."
fi

echo
echo "Next:"
echo "  - go back one version, in one command: ./scripts/rollback.sh $TARGET"
echo "  - what is on this host: ssh $TARGET 'cd $REMOTE_DIR && ./deploy/compose.sh ps'"
echo "  - /ready asks the database now: a 200 here means PostgreSQL answered as well."
echo "  - the configuration summary: curl -fsS https://$DOMAIN/health   (every flag should be false)"
echo "  - the app reads its server address at build time: set CALL_BACKEND_URL=https://$DOMAIN"
echo "    in the repo-root .env, then rebuild the APK."
exit 0
