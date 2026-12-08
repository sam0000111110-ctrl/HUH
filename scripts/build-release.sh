#!/usr/bin/env bash
# Local signed release build (AAB + APK).
#
# The build runs inside the same Docker image as ./scripts/ci-local.sh, because the host has no
# Android SDK. The wrapper is committed now (gradlew + gradle-wrapper.jar), but this script still
# calls the image's own Gradle: a release build should not depend on downloading a distribution at
# build time. Only the repo and the keystore file are mounted (keystore read-only, at the SAME
# absolute path it has on the host so storeFile= in keystore.properties
# resolves unchanged inside the container).
#
# Passwords are NEVER stored: you type them when prompted, they enter the
# container as STORE_PASSWORD / KEY_PASSWORD env vars for this one run, and
# are discarded afterwards. Nothing is printed or logged.
#
# Outputs land in releases/<timestamp>/ : app-release.aab + app-release.apk.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"
source "$(dirname "${BASH_SOURCE[0]}")/_docker-cleanup.sh"
IMAGE="huh-ci:local"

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
  echo "NOTE: $KS_PATH is writable; it is mounted READ-ONLY into the build container, so the build cannot modify it." >&2
fi

if [ ! -f "$REPO_ROOT/app/google-services.json" ]; then
  echo "ERROR: app/google-services.json is missing. A real release needs the real" >&2
  echo "Firebase config file - put it at app/google-services.json first." >&2
  exit 1
fi

read -rs -p "Keystore store password: " STORE_PASSWORD; echo
read -rs -p "Key password (Enter = same as store password): " KEY_PASSWORD; echo
: "${KEY_PASSWORD:=$STORE_PASSWORD}"
trap 'unset STORE_PASSWORD KEY_PASSWORD' EXIT

docker network inspect huh-ci-net >/dev/null 2>&1 || docker network create huh-ci-net >/dev/null

DANGLING_BEFORE="$(docker images -f dangling=true -q | sort -u)"
echo "==> Ensuring the CI image exists (cached after the first run)..."
docker build -t "$IMAGE" -f "$REPO_ROOT/ci/Dockerfile.ci" "$REPO_ROOT/ci"

echo "==> Building signed AAB + APK inside Docker..."
docker run --rm \
  --network huh-ci-net \
  --cpus 4 --memory 8g --pids-limit 512 \
  -v "$REPO_ROOT:/work" \
  -v "$KS_PATH:$KS_PATH:ro" \
  -v huh-ci-gradle:/gradle-cache \
  -e GRADLE_USER_HOME=/gradle-cache \
  -e STORE_PASSWORD \
  -e KEY_PASSWORD \
  -e RELEASE_SIGNING_REQUIRED=1 \
  "$IMAGE" bash -lc 'cd /work && gradle :app:bundleRelease :app:assembleRelease --no-daemon'
unset STORE_PASSWORD KEY_PASSWORD

TS="$(date +%Y%m%d-%H%M%S)"
OUT="$REPO_ROOT/releases/$TS"
mkdir -p "$OUT"
cp app/build/outputs/bundle/release/app-release.aab "$OUT/"
cp app/build/outputs/apk/release/app-release.apk "$OUT/"

echo "==> Verifying signatures..."
# The verification must be able to fail the script. It used to pipe apksigner into head, so the
# pipeline's status was head's and a "DOES NOT VERIFY" line was followed by "Signed release
# artifacts:" and a zero exit. apksigner now runs unpiped and its status is the step's status.
if ! docker run --rm \
  -v "$OUT:/out:ro" \
  "$IMAGE" bash -lc '
    set -euo pipefail
    APKSIGNER="$(ls "$ANDROID_HOME"/build-tools/*/apksigner 2>/dev/null | sort -V | tail -1 || true)"
    if [ -z "$APKSIGNER" ]; then
      echo "ERROR: apksigner not found in the image; refusing to call an unverified build signed." >&2
      exit 1
    fi
    "$APKSIGNER" verify --print-certs /out/app-release.apk
    "$APKSIGNER" verify --print-certs /out/app-release.aab
  '; then
  echo "ERROR: signature verification failed. The artifacts in $OUT are NOT signed release builds." >&2
  prune_new_dangling "$DANGLING_BEFORE"
  exit 1
fi

prune_new_dangling "$DANGLING_BEFORE"

echo "Signed release artifacts (apksigner verified both):"
echo "  $OUT/app-release.aab"
echo "  $OUT/app-release.apk"
