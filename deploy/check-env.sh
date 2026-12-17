#!/usr/bin/env bash
# Does this deploy environment file hold the values the stack cannot start without?
#
#   ./deploy/check-env.sh deploy/.env [deploy-dir]
#
# Exits 0 when nothing required is missing, 1 when something is, 2 when the file itself is not there.
# Every missing value is printed in one pass, each with the one line that says what belongs in it:
# the failure this replaces was `docker compose up` refusing on the first empty variable it reached,
# one run at a time, before anything was built.
#
# The required list is the intersection of two sources, and both have to agree:
#   - backend/src/hardening.js validateProductionEnv, which exits the process in production, and
#   - the ${VAR:?} markers in deploy/docker-compose.prod.yml, which stop compose before it starts.
# A value that only one of them requires still blocks the first deploy, so both are checked here.
#
# Warnings do not fail the run. They are the values whose absence does not stop the stack but leaves a
# feature off or broken, and saying so here is cheaper than finding out from a user.
set -euo pipefail

ENV_FILE="${1:-deploy/.env}"
DEPLOY_DIR="${2:-$(dirname "$ENV_FILE")}"

if [ ! -f "$ENV_FILE" ]; then
  echo "no such environment file: $ENV_FILE" >&2
  echo "usage: $0 <path to .env> [deploy directory]" >&2
  exit 2
fi

# The value of KEY, with surrounding quotes removed. The last assignment wins, as it does for compose.
value_of() {
  local key="$1" line value
  line="$(grep -E "^[[:space:]]*${key}=" "$ENV_FILE" | tail -n 1 || true)"
  [ -n "$line" ] || return 0
  value="${line#*=}"
  value="${value%\"}"; value="${value#\"}"
  value="${value%\'}"; value="${value#\'}"
  printf '%s' "$value"
}

missing=()
warnings=()
wrong=()

# A key is missing when it is absent, empty, or only whitespace. A placeholder is missing too: it is
# the value a template ships with, and compose accepts it happily.
require() {
  local key="$1" description="$2" value
  value="$(value_of "$key")"
  if [ -z "$(printf '%s' "$value" | tr -d '[:space:]')" ]; then
    missing+=("$(printf '%-32s %s' "$key" "$description")")
    return
  fi
  case "$value" in
    replace_with*|your_*|*_example_*|*placeholder*|admin_uid_1|example.com|*.example.com)
      missing+=("$(printf '%-32s %s (still the placeholder from the template: %s)' "$key" "$description" "$value")")
      ;;
  esac
}

warn_unless_set() {
  local key="$1" description="$2" value
  value="$(value_of "$key")"
  if [ -z "$(printf '%s' "$value" | tr -d '[:space:]')" ]; then
    warnings+=("$(printf '%-32s %s' "$key" "$description")")
  fi
}

# --- required by compose (it refuses to run without them) -------------------------------------
require HUH_DOMAIN               "the domain whose A record points at this server; Caddy gets https for it"
require HUH_DB_PASSWORD          "the database password; scripts/deploy.sh generates it on first run"
require FIREBASE_PROJECT_ID      "the Firebase project id the Android app is built against (huh-2026)"
require LIVEKIT_URL              "LiveKit websocket URL from the project's Keys page, must start with wss://"
require LIVEKIT_API_KEY          "LiveKit API key"
require LIVEKIT_API_SECRET       "LiveKit API secret (shown once, when the key is created)"
require ADMIN_UIDS               "the Firebase uid(s) allowed to use the admin endpoints, comma separated"
require ADMIN_API_KEY            "the shared admin console key; scripts/deploy.sh generates it on first run"
require MODERATION_PROVIDER      "vision_safesearch, sightengine, openai_moderation, or heuristic_local"

# --- required by the app (backend/src/hardening.js exits the process without it) ---------------
require GOOGLE_PLAY_SERVICE_ACCOUNT_JSON \
  "Play Developer API service account JSON, one line or base64: without it the backend exits at boot"

# --- format checks the app also makes, worth failing here where the message is cheap ----------
livekit_url="$(value_of LIVEKIT_URL)"
if [ -n "$livekit_url" ]; then
  case "$livekit_url" in
    wss://*) ;;
    *) wrong+=("$(printf '%-32s must start with wss://, not: %s' LIVEKIT_URL "$livekit_url")") ;;
  esac
fi

# The moderation provider needs its own key, and the app treats a key with no provider as configured.
moderation_provider="$(value_of MODERATION_PROVIDER)"
if [ -n "$moderation_provider" ] && [ "$moderation_provider" != "heuristic_local" ]; then
  has_moderation_key=0
  if [ -n "$(value_of GOOGLE_VISION_API_KEY)" ]; then has_moderation_key=1; fi
  if [ -n "$(value_of SIGHTENGINE_API_USER)" ] && [ -n "$(value_of SIGHTENGINE_API_SECRET)" ]; then
    has_moderation_key=1
  fi
  if [ -n "$(value_of OPENAI_API_KEY)" ]; then has_moderation_key=1; fi
  if [ "$has_moderation_key" = "0" ]; then
    case "$moderation_provider" in
      vision_safesearch) wanted=GOOGLE_VISION_API_KEY ;;
      sightengine) wanted="SIGHTENGINE_API_USER + SIGHTENGINE_API_SECRET" ;;
      openai_moderation) wanted=OPENAI_API_KEY ;;
      *) wanted="the key for $moderation_provider" ;;
    esac
    missing+=("$(printf '%-32s MODERATION_PROVIDER is %s and %s is empty' "$wanted" "$moderation_provider" "$wanted")")
  fi
fi

# --- warnings: the stack starts, the feature does not ----------------------------------------
warn_unless_set FIREBASE_SERVICE_ACCOUNT_JSON \
  "chat images and videos answer 503 without it (signing needs its private key); also push, claims and instant ban revocation"
warn_unless_set METRICS_TOKEN \
  "/metrics answers 403 to everyone in production without it, so the alert rules in deploy/alerts cannot scrape"
warn_unless_set HUH_BACKUP_OFFBOX_CMD \
  "the nightly dump stays on this machine's disk; a backup on the same disk as the database does not survive losing the box"
warn_unless_set PUBLIC_SHARE_BASE_URL \
  "the app offers no share action until this is a URL this deployment serves"

if [ "${#missing[@]}" -gt 0 ] || [ "${#wrong[@]}" -gt 0 ]; then
  echo "==> $ENV_FILE: the stack cannot start yet"
  if [ "${#missing[@]}" -gt 0 ]; then
    echo "    missing (${#missing[@]}):"
    for row in "${missing[@]}"; do echo "      $row"; done
  fi
  if [ "${#wrong[@]}" -gt 0 ]; then
    echo "    wrong:"
    for row in "${wrong[@]}"; do echo "      $row"; done
  fi
  if [ "${#warnings[@]}" -gt 0 ]; then
    echo "    also unset, and not blocking (the stack starts, the feature stays off or broken):"
    for row in "${warnings[@]}"; do echo "      $row"; done
  fi
  echo
  echo "    Fill the missing values in $ENV_FILE, then run:"
  echo "      cd $DEPLOY_DIR && docker compose --env-file .env -f docker-compose.prod.yml up -d --build"
  exit 1
fi

echo "==> $ENV_FILE: every value the first deploy needs is set"
if [ "${#warnings[@]}" -gt 0 ]; then
  echo "    unset, and not blocking (the stack starts, the feature stays off or broken):"
  for row in "${warnings[@]}"; do echo "      $row"; done
fi
exit 0
