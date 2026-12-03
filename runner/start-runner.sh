#!/usr/bin/env bash
# Registers this container as an ephemeral self-hosted runner, runs one job,
# exits, and lets docker compose start a fresh container for the next job.
# Needs GITHUB_PAT (fine-grained PAT, repo Administration: read/write) so it
# can mint a fresh registration token on every start - registration tokens
# expire after 1 hour, so a stored one cannot survive restarts.
set -euo pipefail

REPO="${REPO:-sam0000111110-ctrl/HUH}"
RUNNER_NAME="${RUNNER_NAME:-huh-wsl-runner}"
RUNNER_LABELS="${RUNNER_LABELS:-self-hosted,linux,x64,huh-ci}"

if [ -z "${GITHUB_PAT:-}" ]; then
  echo "ERROR: GITHUB_PAT is not set. Put it in runner/.env (see runner/.env.example)."
  exit 1
fi

api() {
  curl -fsSL -H "Authorization: Bearer ${GITHUB_PAT}" \
       -H "Accept: application/vnd.github+json" \
       -H "X-GitHub-Api-Version: 2022-11-28" "$@"
}

registration_token() {
  api -X POST "https://api.github.com/repos/${REPO}/actions/runners/registration-token" | jq -r .token
}

removal_token() {
  api -X POST "https://api.github.com/repos/${REPO}/actions/runners/remove-token" | jq -r .token
}

cleanup() {
  echo "Removing runner registration..."
  TOKEN="$(removal_token || true)"
  if [ -n "${TOKEN:-}" ] && [ "${TOKEN}" != "null" ]; then
    ./config.sh remove --token "${TOKEN}" || true
  fi
}
trap cleanup EXIT INT TERM

TOKEN="$(registration_token)"
if [ -z "${TOKEN}" ] || [ "${TOKEN}" = "null" ]; then
  echo "ERROR: could not get a registration token. Check GITHUB_PAT permissions (Administration: read/write on ${REPO})."
  exit 1
fi

./config.sh --unattended --replace --ephemeral \
  --url "https://github.com/${REPO}" \
  --token "${TOKEN}" \
  --name "${RUNNER_NAME}" \
  --labels "${RUNNER_LABELS}" \
  --work /home/runner/work

echo "Runner online as ${RUNNER_NAME} (labels: ${RUNNER_LABELS}). Waiting for one job..."
./run.sh

# Ephemeral job done: wipe the job workspace so checkouts, build outputs and
# downloaded dependencies do not pile up in the huh-runner-work volume across
# jobs. Only the volume's contents are removed; caches that must survive
# (gradle, toolcache) live in their own volumes and are untouched.
echo "Job finished. Cleaning the job workspace volume..."
rm -rf /home/runner/work/* /home/runner/work/.[!.]* /home/runner/work/..?* 2>/dev/null || true
