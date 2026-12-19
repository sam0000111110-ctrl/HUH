#!/usr/bin/env bash
# Keep the same isolation as fresh emulator processes: a separate Node process for every
# suite, and empty Firestore and Storage data before each test step's replacement starts.
set -eu

# The reset endpoints below erase data. Only ever use the loopback endpoints supplied by
# the emulator, with this repository's demo project. The probe and suites share this ID.
case "${FIRESTORE_EMULATOR_HOST:-}" in 127.0.0.1:8085) ;; *) echo 'Expected loopback Firestore emulator on port 8085' >&2; exit 1 ;; esac
case "${FIREBASE_STORAGE_EMULATOR_HOST:-}" in 127.0.0.1:9199) ;; *) echo 'Expected loopback Storage emulator on port 9199' >&2; exit 1 ;; esac
if [ "${GCLOUD_PROJECT:-}" != 'demo-no-project' ]; then
  echo 'Run via firebase emulators:exec --project demo-no-project' >&2
  exit 1
fi
export GCP_PROJECT=demo-no-project

reset_data() {
  curl --fail --silent --show-error --max-time 10 -X DELETE \
    http://127.0.0.1:8085/emulator/v1/projects/demo-no-project/databases/'(default)'/documents
  # Firebase CLI Storage emulator reset clears buckets, files and upload sessions; unlike
  # RulesTestEnvironment.clearStorage(), it also clears objects under nested prefixes.
  curl --fail --silent --show-error --max-time 10 -X POST http://127.0.0.1:9199/internal/reset
}

# Red/green isolation control uses exactly the reset path all suites use. Seed and check
# in different processes so a singleton, client cache, or SDK cleanup cannot hide leakage.
reset_data
node scripts/rules-isolation-probe.cjs seed
reset_data
node scripts/rules-isolation-probe.cjs check

for f in firestore.test.js ageVerificationRule.test.js dmRuleBypass.test.js storage.test.js rules3.test.js rules.translationOwnership.test.js rules.surprises.test.js rules.report23.test.js \
  profilesAllowlist.test.js profilesAllowlistRedBefore.test.js \
  rules.updateAllowlists.test.js; do
  reset_data
  node --test "$f"
done
reset_data
node probe-client.js
