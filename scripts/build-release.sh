#!/usr/bin/env bash
# Local signed release build (AAB + APK).
#
# Reads storeFile/keyAlias from keystore.properties (repo root, gitignored).
# Passwords are NEVER stored: you type them when prompted, they are passed to
# Gradle as STORE_PASSWORD / KEY_PASSWORD env vars for this process only, and
# discarded afterwards. Nothing is printed or logged.
#
# Outputs land in releases/<timestamp>/ : app-release.aab + app-release.apk.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

PROPS="$REPO_ROOT/keystore.properties"
if [ ! -f "$PROPS" ]; then
  echo "ERROR: keystore.properties not found (see keystore.properties.example)." >&2
  exit 1
fi

KS_PATH="$(grep '^storeFile=' "$PROPS" | tail -1 | cut -d= -f2- | sed 's/\\\\/\\/g')"
if [ -z "$KS_PATH" ] || [ ! -f "$KS_PATH" ]; then
  echo "ERROR: keystore file not found at storeFile='$KS_PATH' (from keystore.properties)." >&2
  exit 1
fi
if [ -w "$KS_PATH" ]; then
  echo "NOTE: $KS_PATH is writable. Recommended: chmod 444 on it so builds can never modify it." >&2
fi

read -rs -p "Keystore store password: " STORE_PASSWORD; echo
read -rs -p "Key password (Enter = same as store password): " KEY_PASSWORD; echo
: "${KEY_PASSWORD:=$STORE_PASSWORD}"
export STORE_PASSWORD KEY_PASSWORD
trap 'unset STORE_PASSWORD KEY_PASSWORD' EXIT

./gradlew bundleRelease assembleRelease

TS="$(date +%Y%m%d-%H%M%S)"
OUT="$REPO_ROOT/releases/$TS"
mkdir -p "$OUT"
cp app/build/outputs/bundle/release/app-release.aab "$OUT/"
cp app/build/outputs/apk/release/app-release.apk "$OUT/"

# Best-effort signature verification (apksigner ships with the Android SDK build-tools).
APKSIGNER="$(ls "${ANDROID_HOME:-$HOME/Android/Sdk}"/build-tools/*/apksigner 2>/dev/null | sort -V | tail -1 || true)"
if [ -n "$APKSIGNER" ]; then
  "$APKSIGNER" verify --print-certs "$OUT/app-release.apk" | head -3
  "$APKSIGNER" verify --print-certs "$OUT/app-release.aab" | head -3
else
  echo "(apksigner not found, skipping signature verification)"
fi

echo "Signed release artifacts:"
echo "  $OUT/app-release.aab"
echo "  $OUT/app-release.apk"
