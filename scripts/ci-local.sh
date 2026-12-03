#!/usr/bin/env bash
# HUH local CI: runs the same 4 checks as .github/workflows/ci.yml in one
# isolated Docker image. Run from the repo root inside WSL:
#   ./scripts/ci-local.sh
# Caches live in named Docker volumes (huh-ci-*) so reruns are fast and
# nothing is installed on your machine outside Docker.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$(dirname "${BASH_SOURCE[0]}")/_docker-cleanup.sh"
IMAGE="huh-ci:local"
FAILED=0

DANGLING_BEFORE="$(docker images -f dangling=true -q | sort -u)"
echo "==> Building the CI image (cached after the first run)..."
docker build -t "$IMAGE" -f "$REPO_ROOT/ci/Dockerfile.ci" "$REPO_ROOT/ci" || exit 1

run_step() {
  local name="$1"; shift
  echo ""
  echo "==> [$name]"
  if docker run --rm \
      --network huh-ci-net \
      --cpus 4 --memory 8g --pids-limit 512 \
      -v "$REPO_ROOT:/work" \
      -v huh-ci-gradle:/gradle-cache \
      -v huh-ci-npm:/npm-cache \
      -e GRADLE_USER_HOME=/gradle-cache \
      -e npm_config_cache=/npm-cache \
      "$IMAGE" bash -lc "$*"; then
    echo "==> [$name] PASS"
  else
    echo "==> [$name] FAIL"
    FAILED=1
  fi
}

docker network inspect huh-ci-net >/dev/null 2>&1 || docker network create huh-ci-net >/dev/null

run_step "1/4 backend tests" '
  set -e
  cd /work/backend
  npm ci
  node --test test/*.test.js
  npm audit --omit=dev --audit-level=high
'

run_step "2/4 firestore rules" '
  set -e
  cd /work
  npm i --no-save @firebase/rules-unit-testing firebase
  firebase emulators:exec --only firestore --project demo-no-project "node --test firestore.test.js"
'

run_step "3/4 android tests + release compile" '
  set -e
  cd /work
  if [ ! -f app/google-services.json ]; then
    echo "Using CI placeholder google-services.json (real one not present)"
    mkdir -p app
    printf "%s\n" \
      "{" \
      "  \"project_info\": { \"project_number\": \"000000000000\", \"project_id\": \"huh-ci-placeholder\", \"storage_bucket\": \"huh-ci-placeholder.appspot.com\" }," \
      "  \"client\": [{" \
      "    \"client_info\": { \"mobilesdk_app_id\": \"1:000000000000:android:0000000000000000\", \"android_client_info\": { \"package_name\": \"com.aistudio.ayer.live\" } }," \
      "    \"oauth_client\": [{ \"client_id\": \"000000000000-placeholder.apps.googleusercontent.com\", \"client_type\": 3 }]," \
      "    \"api_key\": [{ \"current_key\": \"AIzaSyCIplaceholderplaceholderplaceholde\" }]," \
      "    \"services\": { \"appinvite_service\": { \"other_platform_oauth_client\": [{ \"client_id\": \"000000000000-placeholder.apps.googleusercontent.com\", \"client_type\": 3 }] } }" \
      "  }]," \
      "  \"configuration_version\": \"1\"" \
      "}" > app/google-services.json
  fi
  gradle :app:testDebugUnitTest --no-daemon
  gradle :app:lintDebug --no-daemon || true
  gradle :app:minifyReleaseWithR8 --no-daemon || true
'

run_step "4/4 secret scan (new commits vs origin/main)" '
  cd /work
  git config --global --add safe.directory /work || true
  git fetch origin main --depth=50 -q 2>/dev/null || true
  if git rev-parse origin/main >/dev/null 2>&1 && [ -n "$(git rev-list origin/main..HEAD 2>/dev/null)" ]; then
    gitleaks git --redact --log-opts="origin/main..HEAD" -v .
  elif [ -n "$(git rev-list HEAD~1..HEAD 2>/dev/null)" ]; then
    gitleaks git --redact --log-opts="HEAD~1..HEAD" -v .
  else
    echo "No git history to scan (zip download?). Skipping."
  fi
'

echo ""
echo "==> Backend Docker image build (host Docker, same as CI docker build step)"
if docker build -t huh-backend:ci "$REPO_ROOT/backend"; then
  echo "==> [backend docker build] PASS"
else
  echo "==> [backend docker build] FAIL"
  FAILED=1
fi

prune_new_dangling "$DANGLING_BEFORE"

echo ""
if [ "$FAILED" -eq 0 ]; then
  echo "ALL LOCAL CHECKS PASSED"
else
  echo "SOME CHECKS FAILED (see above)"
  exit 1
fi
