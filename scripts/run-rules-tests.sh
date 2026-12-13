#!/usr/bin/env bash
# These suites clear or seed the same demo project's database. They must never run together
# in one concurrent node --test invocation. A new Node process also isolates test/SDK state.
set -eu
for f in firestore.test.js ageVerificationRule.test.js dmRuleBypass.test.js storage.test.js rules3.test.js rules.surprises.test.js rules.report23.test.js; do
  node --test "$f"
done
node probe-client.js
