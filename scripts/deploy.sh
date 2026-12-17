#!/usr/bin/env bash
# Ship the HUH backend to a fresh VPS in one command.
#
#   ./scripts/deploy.sh root@203.0.113.10 api.yourdomain.com
#
# What it does:
#   1. copies this repo (backend + deploy files only) to /opt/huh on the server
#   2. creates /opt/huh/deploy/.env once, with a generated database password, admin key and metrics
#      token, and empty blanks for the values only the owner can supply
#   3. checks those blanks before anything is built. deploy/check-env.sh prints every value still
#      missing in one pass and this script stops there, instead of letting compose refuse the first
#      empty variable it reaches and saying nothing about the other four. `compose config -q` then
#      validates the rest of the file.
#   4. builds and starts PostgreSQL, runs migrations, then the backend behind Caddy
#   5. installs /etc/cron.d/huh from deploy/crontab.example: the nightly dump, the hourly ledger
#      reconcile and the Monday restore drill. Nothing installed those before, so a fresh deploy had
#      no backup at all.
#   6. waits for https://<domain>/ready. /ready asks the database as well as the two stores, so a 200
#      here means PostgreSQL answered too, not only that the process is listening.
#
# Re-running it deploys the current code again and keeps the existing .env and
# database volume. It never touches a domain's DNS for you and never stores a
# secret in the repo.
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
rsync -az --delete \
	--exclude '.env' \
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
	echo "    Fill the values listed above in $TARGET:$REMOTE_DIR/deploy/.env, then run:" >&2
	echo "      ssh $TARGET \"cd $REMOTE_DIR/deploy && docker compose --env-file .env -f docker-compose.prod.yml up -d --build\"" >&2
	exit 1
fi

echo "==> validating the compose file with the values now in .env"
ssh "$TARGET" "cd '$REMOTE_DIR/deploy' && docker compose --env-file .env -f docker-compose.prod.yml config -q"

echo "==> building and starting the stack"
if [ "$SKIP_BUILD" = "1" ]; then
	ssh "$TARGET" "cd '$REMOTE_DIR/deploy' && docker compose --env-file .env -f docker-compose.prod.yml up -d"
else
	ssh "$TARGET" "cd '$REMOTE_DIR/deploy' && docker compose --env-file .env -f docker-compose.prod.yml up -d --build"
fi

echo "==> installing the backup, reconcile and restore-drill schedules"
ssh "$TARGET" "REMOTE_DIR='$REMOTE_DIR' bash -s" <<'REMOTE'
set -euo pipefail
CRON_FILE=/etc/cron.d/huh
# cron.d is read only when cron itself is installed; a minimal image can be missing it, and a
# schedule that silently never runs is worse than one that says it is not installed.
if ! command -v cron >/dev/null 2>&1 && ! systemctl is-active --quiet cron 2>/dev/null; then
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
5 * * * * root cd $REMOTE_DIR && docker compose -f deploy/docker-compose.prod.yml exec -T backend node scripts/reconcile.mjs >> /var/log/huh-reconcile.log 2>&1

# Monday 04:00 UTC: restore the newest dump into a throwaway database, which proves the backup is
# readable without touching production data.
0 4 * * 1 root cd $REMOTE_DIR && set -a && . deploy/.env && set +a && ./deploy/backup.sh --drill "\$(ls -1t /var/backups/huh/huh-*.sql.gz 2>/dev/null | head -1)" >> /var/log/huh-backup.log 2>&1
CRONEOF
chmod 644 "$CRON_FILE"
echo "    wrote $CRON_FILE (03:15 UTC dump, hourly reconcile, Monday restore drill)"
REMOTE

echo "==> waiting for https://$DOMAIN/ready"
for attempt in $(seq 1 30); do
	if curl -fsS --max-time 5 "https://$DOMAIN/ready" >/dev/null 2>&1; then
		echo "==> backend is ready at https://$DOMAIN"
		curl -fsS "https://$DOMAIN/ready" || true
		echo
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
		echo "  - /ready asks the database now: a 200 here means PostgreSQL answered as well."
		echo "  - the configuration summary: curl -fsS https://$DOMAIN/health   (every flag should be false)"
		echo "  - the app reads its server address at build time: set CALL_BACKEND_URL=https://$DOMAIN"
		echo "    in the repo-root .env, then rebuild the APK."
		exit 0
	fi
	sleep 5
done

echo "the stack started but https://$DOMAIN/ready did not answer yet." >&2
echo "check: ssh $TARGET \"cd $REMOTE_DIR/deploy && docker compose -f docker-compose.prod.yml logs --tail=80 caddy backend\"" >&2
echo "if the backend log says CONFIG ERROR, a value in deploy/.env is still wrong: run" >&2
echo "  ssh $TARGET \"cd $REMOTE_DIR && ./deploy/check-env.sh deploy/.env deploy\"" >&2
exit 1
