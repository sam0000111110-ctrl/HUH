// The daily bonus has a per-device ceiling, and a missing device id used to skip it: leaving the
// header off was the cheapest way around the cap. The store fails closed now, on both halves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const fresh = () => {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000 });
  const { user } = ledger._ensureUserSync({ uid: 'claimer' });
  user.ageVerified = true;
  user.ageVerificationStatus = 'VERIFIED';
  return ledger;
};

test('a daily bonus with no device id is refused, not granted without a ceiling', async () => {
  const ledger = fresh();
  await assert.rejects(
    () => ledger.claimDailyBonus({ uid: 'claimer' }),
    (e) => e.code === 'DEVICE_ID_REQUIRED' && e.statusCode === 400
  );
  assert.equal(ledger._ensureUserSync({ uid: 'claimer' }).wallet.lastDailyClaimMs, 0, 'nothing was claimed');
});

test('an empty or blank device id is refused the same way', async () => {
  const ledger = fresh();
  for (const deviceId of ['', '   ', null]) {
    await assert.rejects(() => ledger.claimDailyBonus({ uid: 'claimer', deviceId }), (e) => e.code === 'DEVICE_ID_REQUIRED');
  }
});

test('with a device id the per-device ceiling still applies to a second account', async () => {
  const ledger = fresh();
  ledger._ensureUserSync({ uid: 'second' });
  await ledger.claimDailyBonus({ uid: 'claimer', deviceId: 'device-shared' });
  await assert.rejects(
    () => ledger.claimDailyBonus({ uid: 'second', deviceId: 'device-shared' }),
    (e) => e.code === 'DAILY_BONUS_DEVICE_COOLDOWN'
  );
  await ledger.claimDailyBonus({ uid: 'second', deviceId: 'device-other' });
});
