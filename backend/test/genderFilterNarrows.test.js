import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';

// H146, at the engine rather than at the wallet. The refund path is pinned elsewhere
// (matchGenderFilterRefund.test.js, genderFieldFlag.test.js): the surcharge comes back when the
// filter could not be applied. Nothing pinned the other half - that a declared gender is actually
// excluded - so deleting either gender clause in `_areCompatible` left every test green while the
// filter narrowed nothing at all.
//
// There are two clauses, and they are mirrors. `:258` excludes a candidate the caller's filter
// rejects; `:261` excludes the caller when the candidate's filter rejects them. Each has its own
// three cases below, because a fixture that leaves one side's filter at 'ANY' cannot reach the
// other clause.
//
// These call `_areCompatible` directly: it is the rule, and it is the method `joinMatchQueue`
// calls at :342, so this sits one level below the route rather than beside it.

const { realtimeEngine } = createCallServer({
  env: { LIVEKIT_URL: 'wss://test.livekit.local', LIVEKIT_API_KEY: 'lk_test_key', LIVEKIT_API_SECRET: 'lk-test' },
  tokenVerifier: async () => null
});

// A faithful subset of the entry the queue builds at :311-328. 'ANY' is how "declared nothing"
// actually arrives: joinMatchQueue stores String(userGender || 'ANY'), so '' is never a stored
// value and a fixture built on '' would be testing a state production cannot produce.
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
    candidate({ userGender: 'ANY' })
  );
  assert.equal(verdict, true, 'an undeclared candidate matches, so the surcharge is refunded as GENDER_FILTER_UNAVAILABLE');
});

test('the mirror: a candidate filtering FEMALE excludes a caller who declared MALE', () => {
  const verdict = realtimeEngine._areCompatible(
    caller({ userGender: 'MALE', genderFilter: 'ANY' }),
    candidate({ userGender: 'FEMALE', genderFilter: 'FEMALE' })
  );
  assert.equal(verdict, false, 'the other side pays for the filter too, so its rejection has to exclude the caller');
});

test('the mirror control: the same caller declared FEMALE still matches', () => {
  const verdict = realtimeEngine._areCompatible(
    caller({ userGender: 'FEMALE', genderFilter: 'ANY' }),
    candidate({ userGender: 'FEMALE', genderFilter: 'FEMALE' })
  );
  assert.equal(verdict, true, 'a caller whose declared gender matches the candidate filter must not be excluded');
});

test('the mirror control: a caller who declared nothing still matches, which is the candidate side of the refund', () => {
  const verdict = realtimeEngine._areCompatible(
    caller({ userGender: 'ANY', genderFilter: 'ANY' }),
    candidate({ userGender: 'FEMALE', genderFilter: 'FEMALE' })
  );
  assert.equal(verdict, true, 'an undeclared caller matches, so their filter surcharge is refunded rather than their match refused');
});
