#!/usr/bin/env bash
# One command that runs the mixed load test: database, migrations, seed, server, load, invariants.
#
#   backend/load/run.sh
#
# What it does, in order:
#   1. finds a database - DATABASE_URL if you set one, otherwise the repo's docker compose `db`
#      service (postgres:16 on 127.0.0.1:55434)
#   2. runs the real migrations (scripts/migrate.mjs)
#   3. seeds 20,000 accounts, 1.8M activity rows, 600k ledger rows (load/seed.mjs)
#   4. starts the real server (src/server.js) with dev auth, and waits for /live
#   5. runs the mixed load (load/mixed-load.mjs), then the ledger invariants (load/verify.mjs)
#   6. stops the server it started and leaves the database in place
#
# Env overrides: MODE (mixed), LEVELS (default 50), DURATION_S (10), WARMUP_S (3), LOAD_ACCOUNTS (2000),
#                PORT (8480), DATABASE_URL, LOAD_SKIP_SEED=1, LOAD_RESET_DB=1,
#                BASE_URLS (a comma-separated list of server processes to spread the client across; this
#                script starts one, so the others are yours to start, and with it unset every request
#                goes to the one server here).
#
# The server flags this script sets, and that every result file records: the four feature flags
# LEADERBOARD_SNAPSHOT_ENABLED, LEADERBOARD_SNAPSHOT_INTERVAL_MS, MONEY_ACCOUNT_READONLY,
# MONEY_BATCHED_GIFT_READS, and the three sizing values PG_POOL_MAX, GATE_CACHE_TTL_MS,
# RATE_LIMIT_PER_IP_AUTH_PER_MINUTE.
#
# Exit code is the load client's: 0 pass, 1 fail, 2 setup problem.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
backend="$(cd "$here/.." && pwd)"
repo="$(cd "$backend/.." && pwd)"

PORT="${PORT:-8480}"
BASE_URL="http://127.0.0.1:${PORT}"
LEVELS="${LEVELS:-50}"
DURATION_S="${DURATION_S:-10}"
WARMUP_S="${WARMUP_S:-3}"
LOAD_ACCOUNTS="${LOAD_ACCOUNTS:-2000}"
RESULT_FILE="${RESULT_FILE:-/tmp/huh-load-result.json}"
SERVER_LOG="${SERVER_LOG:-/tmp/huh-load-server.log}"

started_db=0
server_pid=""

cleanup() {
  if [[ -n "$server_pid" ]] && kill -0 "$server_pid" 2>/dev/null; then
    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
  fi
  if [[ "$started_db" == "1" ]]; then
    echo "stopping the database this script started (docker compose stop db)"
    (cd "$repo" && docker compose stop db >/dev/null 2>&1) || true
  fi
}
trap cleanup EXIT

if [[ -z "${DATABASE_URL:-}" ]]; then
  if ! command -v docker >/dev/null 2>&1; then
    echo "No DATABASE_URL and no docker. Either:" >&2
    echo "  - start PostgreSQL yourself and export DATABASE_URL=postgres://user:pass@127.0.0.1:5432/db, or" >&2
    echo "  - install docker and let this script start the repo's db service." >&2
    exit 2
  fi
  echo "starting the repo's postgres (docker compose up -d db)"
  (cd "$repo" && docker compose up -d db >/dev/null)
  started_db=1
  export DATABASE_URL="postgres://huh:${HUH_DB_PASSWORD:-huh_local_dev_password}@127.0.0.1:55434/huh"
  for _ in $(seq 1 60); do
    if (cd "$repo" && docker compose exec -T db pg_isready -U huh -d huh >/dev/null 2>&1); then break; fi
    sleep 1
  done
  if ! (cd "$repo" && docker compose exec -T db pg_isready -U huh -d huh >/dev/null 2>&1); then
    echo "the database did not become ready" >&2
    exit 2
  fi
fi
echo "database: ${DATABASE_URL%%\?*}"

export PG_SSL="${PG_SSL:-false}"

echo "migrations"
(cd "$backend" && node scripts/migrate.mjs >/dev/null)

if [[ "${LOAD_SKIP_SEED:-0}" != "1" ]]; then
  echo "seed"
  seed_args=()
  if [[ "${LOAD_RESET_DB:-0}" == "1" ]]; then seed_args+=(--reset); fi
  (cd "$backend" && node load/seed.mjs "${seed_args[@]}")
else
  echo "seed skipped (LOAD_SKIP_SEED=1)"
fi

# The server, configured the way a developer machine runs it. Two deliberate differences from
# production, both stated in docs/LOAD_TEST_HARNESS.md:
#   ALLOW_DEV_AUTH=true  - dev: tokens instead of Firebase, so no real project is touched.
#   RATE_LIMIT_PER_IP_AUTH_PER_MINUTE raised - every request in a loopback test comes from one IP,
#   so the per-IP limiter would otherwise answer 429 for almost everything. Per-user and money
#   limits stay at their production defaults and the client rotates accounts to respect them.
echo "starting the server on ${BASE_URL} (log: ${SERVER_LOG})"
(
  cd "$backend"
  NODE_ENV=development \
  PORT="$PORT" \
  PG_SSL="$PG_SSL" \
  PG_POOL_MAX="${PG_POOL_MAX:-40}" \
  ALLOW_DEV_AUTH=true \
  FIREBASE_PROJECT_ID="huh-load-local" \
  LIVEKIT_URL="wss://load.invalid" \
  LIVEKIT_API_KEY="load-key" \
  LIVEKIT_API_SECRET="load-secret" \
  MODERATION_PROVIDER="heuristic_local" \
  PUSH_ENABLED=false \
  GATE_CACHE_TTL_MS="${GATE_CACHE_TTL_MS:-10000}" \
  RATE_LIMIT_PER_IP_AUTH_PER_MINUTE="${RATE_LIMIT_PER_IP_AUTH_PER_MINUTE:-10000000}" \
  CALL_RELIABILITY_STREAM_HEARTBEAT=true \
  LEADERBOARD_SNAPSHOT_ENABLED="${LEADERBOARD_SNAPSHOT_ENABLED:-false}" \
  LEADERBOARD_SNAPSHOT_INTERVAL_MS="${LEADERBOARD_SNAPSHOT_INTERVAL_MS:-30000}" \
  MONEY_ACCOUNT_READONLY="${MONEY_ACCOUNT_READONLY:-false}" \
  MONEY_BATCHED_GIFT_READS="${MONEY_BATCHED_GIFT_READS:-false}" \
  node src/server.js
) >"$SERVER_LOG" 2>&1 &
server_pid=$!

for _ in $(seq 1 60); do
  if curl -fsS --max-time 2 "${BASE_URL}/live" >/dev/null 2>&1; then break; fi
  if ! kill -0 "$server_pid" 2>/dev/null; then
    echo "the server exited during startup; last lines of ${SERVER_LOG}:" >&2
    tail -30 "$SERVER_LOG" >&2
    exit 2
  fi
  sleep 1
done
if ! curl -fsS --max-time 2 "${BASE_URL}/live" >/dev/null 2>&1; then
  echo "the server never answered /live; last lines of ${SERVER_LOG}:" >&2
  tail -30 "$SERVER_LOG" >&2
  exit 2
fi
echo "server up"

echo "load"
set +e
(cd "$backend" && BASE_URL="$BASE_URL" LEVELS="$LEVELS" DURATION_S="$DURATION_S" WARMUP_S="$WARMUP_S" \
  LOAD_ACCOUNTS="$LOAD_ACCOUNTS" MODE="${MODE:-mixed}" BASE_URLS="${BASE_URLS:-}" \
  LEADERBOARD_SNAPSHOT_ENABLED="${LEADERBOARD_SNAPSHOT_ENABLED:-false}" \
  LEADERBOARD_SNAPSHOT_INTERVAL_MS="${LEADERBOARD_SNAPSHOT_INTERVAL_MS:-30000}" \
  MONEY_ACCOUNT_READONLY="${MONEY_ACCOUNT_READONLY:-false}" MONEY_BATCHED_GIFT_READS="${MONEY_BATCHED_GIFT_READS:-false}" \
  PG_POOL_MAX="${PG_POOL_MAX:-40}" GATE_CACHE_TTL_MS="${GATE_CACHE_TTL_MS:-10000}" \
  RATE_LIMIT_PER_IP_AUTH_PER_MINUTE="${RATE_LIMIT_PER_IP_AUTH_PER_MINUTE:-10000000}" \
  node load/mixed-load.mjs --out "$RESULT_FILE")
load_status=$?
set -e

echo "invariants"
set +e
(cd "$backend" && node load/verify.mjs --result "$RESULT_FILE")
verify_status=$?
set -e

if [[ $load_status -ne 0 || $verify_status -ne 0 ]]; then
  echo ""
  echo "run failed (load exit ${load_status}, invariants exit ${verify_status}); server log: ${SERVER_LOG}"
  exit 1
fi
echo ""
echo "run passed; result: ${RESULT_FILE}, server log: ${SERVER_LOG}"
