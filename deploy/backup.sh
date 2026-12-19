#!/usr/bin/env bash
# Nightly logical backup of the production ledger database.
#
#   ./deploy/backup.sh                 write a dump into $HUH_BACKUP_DIR
#   ./deploy/backup.sh --list          show the dumps that are kept
#   ./deploy/backup.sh --drill FILE    restore a dump into a throwaway database
#                                      and count the ledger rows (a backup nobody
#                                      restored is a backup nobody has)
#
# Run it from the repository root, on the server that runs deploy/docker-compose.prod.yml.
# The dump is taken with pg_dump inside the database container, so the host needs no
# PostgreSQL client of its own.
#
# Retention keeps the last HUH_BACKUP_KEEP_DAYS (default 14) days. Point
# HUH_BACKUP_OFFBOX_CMD at a command that copies "$1" somewhere else (rclone, scp,
# aws s3 cp) and the newest dump leaves the machine on every run: a backup on the
# same disk as the database does not survive the disk.
set -euo pipefail

BACKUP_DIR="${HUH_BACKUP_DIR:-/var/backups/huh}"
KEEP_DAYS="${HUH_BACKUP_KEEP_DAYS:-14}"
COMPOSE_FILE="${HUH_COMPOSE_FILE:-deploy/docker-compose.prod.yml}"
SERVICE="${HUH_DB_SERVICE:-db}"
DB_USER="${HUH_DB_USER:-huh}"
DB_NAME="${HUH_DB_NAME:-huh}"
OFFBOX_CMD="${HUH_BACKUP_OFFBOX_CMD:-}"

# The production compose names its image by tag and refuses to interpolate without one, so every
# compose call here has to carry the tag that is serving. On the server that is
# deploy/.deploy-state, written by scripts/deploy.sh and scripts/rollback.sh; anywhere else `local`
# is enough, because the call is an exec into a container that is already running.
compose() {
  if [ -z "${HUH_IMAGE_TAG:-}" ]; then
    local state
    state="$(dirname "$COMPOSE_FILE")/.deploy-state"
    if [ -f "$state" ]; then
      HUH_IMAGE_TAG="$(sed -n 's/^CURRENT_TAG=//p' "$state" | tail -n 1)"
    fi
  fi
  HUH_IMAGE_TAG="${HUH_IMAGE_TAG:-local}" docker compose -f "$COMPOSE_FILE" "$@"
}

list_dumps() {
  ls -1t "$BACKUP_DIR"/huh-*.sql.gz 2>/dev/null || true
  # A list of dumps that says nothing about where they are invites exactly the wrong conclusion.
  if [ -n "$OFFBOX_CMD" ]; then
    echo "off-box copy: enabled ($OFFBOX_CMD)"
  else
    echo "off-box copy: DISABLED (HUH_BACKUP_OFFBOX_CMD is empty: every dump is on this machine only)"
  fi
}

drill() {
  local file="$1"
  [ -f "$file" ] || { echo "no such dump: $file" >&2; exit 1; }
  local scratch="huh_restore_drill_$$"
  echo "restoring $file into $scratch"
  compose exec -T "$SERVICE" psql -U "$DB_USER" -d postgres -v ON_ERROR_STOP=1 \
    -c "CREATE DATABASE $scratch;"
  gunzip -c "$file" | compose exec -T "$SERVICE" psql -U "$DB_USER" -d "$scratch" -v ON_ERROR_STOP=1 >/dev/null
  local rows
  rows=$(compose exec -T "$SERVICE" psql -U "$DB_USER" -d "$scratch" -tAc \
    "select coalesce(sum(n_live_tup),0) from pg_stat_user_tables;")
  echo "restored ok: $rows rows across the ledger tables"
  compose exec -T "$SERVICE" psql -U "$DB_USER" -d postgres -v ON_ERROR_STOP=1 \
    -c "DROP DATABASE $scratch;" >/dev/null
  echo "scratch database dropped"
}

case "${1:-}" in
  --list) list_dumps; exit 0 ;;
  --drill) drill "${2:?usage: backup.sh --drill FILE}"; exit 0 ;;
  "") ;;
  *) echo "unknown option: $1" >&2; exit 2 ;;
esac

mkdir -p "$BACKUP_DIR"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
target="$BACKUP_DIR/huh-$stamp.sql.gz"

compose exec -T "$SERVICE" pg_dump -U "$DB_USER" -d "$DB_NAME" \
  --clean --if-exists --no-owner --no-privileges | gzip -9 > "$target"

# A dump that cannot be read back is not a backup, and a full disk produces exactly
# that: a tiny gzip file. Fail loudly and keep nothing.
#
# Both checks read the gzip stream to the end on purpose. `gunzip -c | head -c N | grep -q` looks
# like a cheaper version of this and is not one: grep -q exits at the first match, head exits after
# N bytes, and gunzip dies of SIGPIPE with 141. Under `set -o pipefail` that 141 is the pipeline's
# status, and the leading `!` read it as "the dump looks empty" - so every valid dump larger than
# those N bytes was deleted here, and the nightly run reported "backup looks empty" every night.
# grep without -q consumes its whole input, so nothing upstream is cut off early, and `gunzip -t`
# is a second pass over the whole stream that fails on a truncated or corrupt archive, which the
# grep on its own would report as an empty dump.
if ! gunzip -t "$target" 2>/dev/null; then
  echo "backup is not a readable gzip archive: $target" >&2
  rm -f "$target"
  exit 1
fi
if ! gunzip -c "$target" | grep -E '^(CREATE|SET|DROP|--)' >/dev/null; then
  echo "backup looks empty: $target" >&2
  rm -f "$target"
  exit 1
fi
echo "wrote $target ($(du -h "$target" | cut -f1))"

if [ -n "$OFFBOX_CMD" ]; then
  # shellcheck disable=SC2086
  $OFFBOX_CMD "$target"
  echo "copied off-box with: $OFFBOX_CMD"
else
  # Not an error - the dump above is good - but it must not read like success. A backup on the same
  # disk as the database is lost with the disk, which is the failure this line exists to name.
  {
    echo "WARNING: no off-box copy. HUH_BACKUP_OFFBOX_CMD is not set, so the only copy of this dump"
    echo "         is on the same machine as the database. Set it in deploy/.env to a command that"
    echo "         receives the dump path as its first argument, for example:"
    echo "           HUH_BACKUP_OFFBOX_CMD='rclone copy --bwlimit 8M'"
    echo "           HUH_BACKUP_OFFBOX_CMD='aws s3 cp --storage-class STANDARD_IA s3://huh-backups/'"
  } >&2
fi

find "$BACKUP_DIR" -name 'huh-*.sql.gz' -type f -mtime "+$KEEP_DAYS" -print -delete
