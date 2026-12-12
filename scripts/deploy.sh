#!/usr/bin/env bash
# Ship the HUH backend to a fresh VPS in one command.
#
#   ./scripts/deploy.sh root@203.0.113.10 api.yourdomain.com
#
# What it does:
#   1. copies this repo (backend + deploy files only) to /opt/huh on the server
#   2. creates /opt/huh/deploy/.env once, with a generated database password and
#      admin key, and empty blanks for Firebase/LiveKit values
#   3. builds and starts PostgreSQL, runs migrations, then the backend behind Caddy
#   4. waits for https://<domain>/ready to answer and prints the result. /ready, not /live:
#      /live answers before the ledger is touched, so a stack whose database never came up
#      passed the old wait and the script called it a success.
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
ENVEOF
	chmod 600 "$ENV_FILE"
	echo "    created $ENV_FILE (mode 600)"
fi
REMOTE

echo "==> building and starting the stack"
if [ "$SKIP_BUILD" = "1" ]; then
	ssh "$TARGET" "cd '$REMOTE_DIR/deploy' && docker compose --env-file .env -f docker-compose.prod.yml up -d"
else
	ssh "$TARGET" "cd '$REMOTE_DIR/deploy' && docker compose --env-file .env -f docker-compose.prod.yml up -d --build"
fi

echo "==> waiting for https://$DOMAIN/ready"
for attempt in $(seq 1 30); do
	if curl -fsS --max-time 5 "https://$DOMAIN/ready" >/dev/null 2>&1; then
		echo "==> backend is ready at https://$DOMAIN"
		curl -fsS "https://$DOMAIN/ready" || true
		echo
		echo "Next: fill the blanks in $TARGET:$REMOTE_DIR/deploy/.env"
		echo "      (LiveKit keys, ADMIN_UIDS, Firebase service account, and a moderation provider:"
		echo "      MODERATION_PROVIDER plus its key, or heuristic_local to accept keyword-only moderation), then run:"
		echo "      ssh $TARGET \"cd $REMOTE_DIR/deploy && docker compose --env-file .env -f docker-compose.prod.yml up -d\""
		exit 0
	fi
	sleep 5
done

echo "the stack started but https://$DOMAIN/ready did not answer yet." >&2
echo "check: ssh $TARGET \"cd $REMOTE_DIR/deploy && docker compose -f docker-compose.prod.yml logs --tail=80 caddy backend\"" >&2
exit 1
