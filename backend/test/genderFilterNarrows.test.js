import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';

// H146, at the engine rather than at the wallet. The refund path is pinned elsewhere
// (matchGenderFilterRefund.test.js, genderFieldFlag.test.js): the surcharge comes back when the
// filter could not be applied. Nothing pinned the other half - that a declared candidate is
// actually excluded - so deleting the clause at realtimeEngine.js:258 left every test green while
// the filter narrowed nothing at all.
//
// These call `_areCompatible` directly: it is the rule, and a route test reaches it only through
// the queue, where a no-match is an empty deck rather than a false.

const { realtimeEngine } = createCallServer({
  env: { LIVEKIT_URL: 'wss://test.livekit.local', LIVEKIT_API_KEY: 'lk_test_key', LIVEKIT_API_SECRET: 'lk-test' },
  tokenVerifier: async () => null
});

function entry(overrides) {
  return {
    uid: 'uid',
    blockedUids: new Set(),
    chatType: 'VIDEO',
    genderFilter: 'ANY',
    userGender: 'ANY',
    countryCode: 'SA',
    countryFilter: 'ANY',
    ...overrides
  };
}

const caller = (overrides) => entry({ uid: 'caller', userGender: 'FEMALE', ...overrides });
const candidate = (overrides) => entry({ uid: 'candidate', ...overrides });

test('a FEMALE filter excludes a candidate who declared MALE', () => {
  const verdict = realtimeEngine._areCompatible(
    caller({ genderFilter: 'FEMALE' }),
    candidate({ userGender: 'MALE' })
  );
  assert.equal(verdict, false, 'the filter has to exclude a candidate whose declared gender differs');
});

test('the same candidate declared FEMALE still matches', () => {
  const verdict = realtimeEngine._areCompatible(
    caller({ genderFilter: 'FEMALE' }),
    candidate({ userGender: 'FEMALE' })
  );
  assert.equal(verdict, true, 'a matching declared gender must not be excluded');
});

test('a candidate who declared nothing still matches, which is what keeps the refund honest', () => {
  const verdict = realtimeEngine._areCompatible(
    caller({ genderFilter: 'FEMALE' }),
    candidate({ userGender: '' })
  );
  assert.equal(verdict, true, 'an undeclared candidate matches, so the surcharge is refunded as GENDER_FILTER_UNAVAILABLE');
});
