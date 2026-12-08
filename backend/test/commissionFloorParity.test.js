import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createLedgerStore,
  normalizeMinPlatformPercent,
  computeRevenueSplit,
  MIN_PLATFORM_PERCENT
} from '../src/ledgerStore.js';

// H155: the commission ceiling the console computes comes from `economy_config.min_platform_percent`,
// while the split check used to enforce the code's own MIN_PLATFORM_PERCENT. Two numbers for one
// rule: the console offered a split the server refused. These tests pin the agreement in both
// directions - the configured floor is the one enforced, and a floor that disagrees with the code's
// constant fails here rather than on an operator's screen.
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const migration = fs.readFileSync(
  path.join(repo, 'backend/migrations/019_min_platform_percent_floor.sql'),
  'utf8'
);

async function memoryStore() {
  return createLedgerStore({ ...process.env, DATABASE_URL: '' });
}

test('a floor below the code constant reads as the constant', () => {
  assert.equal(normalizeMinPlatformPercent(MIN_PLATFORM_PERCENT), MIN_PLATFORM_PERCENT);
  assert.equal(normalizeMinPlatformPercent(20), 20);
  assert.equal(normalizeMinPlatformPercent(100), 100);
  assert.equal(normalizeMinPlatformPercent(MIN_PLATFORM_PERCENT - 1), MIN_PLATFORM_PERCENT);
  assert.equal(normalizeMinPlatformPercent(0), MIN_PLATFORM_PERCENT);
  assert.equal(normalizeMinPlatformPercent(-5), MIN_PLATFORM_PERCENT);
  assert.equal(normalizeMinPlatformPercent(101), MIN_PLATFORM_PERCENT);
  assert.equal(normalizeMinPlatformPercent('abc'), MIN_PLATFORM_PERCENT);
  assert.equal(normalizeMinPlatformPercent(null), MIN_PLATFORM_PERCENT);
  assert.equal(normalizeMinPlatformPercent(undefined), MIN_PLATFORM_PERCENT);
});

test('the configured floor is the one the split is checked against', async () => {
  const store = await memoryStore();
  // 70 + 15 = 85, which the code's floor allows (85 = 100 - 15) and a floor of 20 does not.
  const accepted = await store.updateEconomyConfig({
    reviewerUid: 'test_admin',
    hostCommissionPercent: 70,
    agentCommissionPercent: 15
  });
  assert.equal(accepted.platformCommissionPercent, MIN_PLATFORM_PERCENT);

  // Now the operator raises the floor: the same pair must be refused, and the refusal must be the
  // split check rather than something else.
  store.economyConfig.minPlatformPercent = 20;
  const published = await store.getEconomyConfig();
  assert.equal(published.minPlatformPercent, 20, 'the published floor is the configured one');
  await assert.rejects(
    store.updateEconomyConfig({ reviewerUid: 'test_admin', hostCommissionPercent: 70, agentCommissionPercent: 15 }),
    (e) => e.code === 'INVALID_COMMISSION_SPLIT',
    'a split that leaves the platform less than the configured floor is refused'
  );
  // 65 + 15 = 80, exactly the ceiling a floor of 20 allows.
  const atCeiling = await store.updateEconomyConfig({
    reviewerUid: 'test_admin',
    hostCommissionPercent: 65,
    agentCommissionPercent: 15
  });
  assert.equal(atCeiling.platformCommissionPercent, 20);
});

test('the revenue split keeps the configured floor for the platform', () => {
  // host 75 + agent 50 would leave the platform nothing; the agent share is clamped so the platform
  // keeps at least the floor.
  const atFloor15 = computeRevenueSplit({
    cost: 1000,
    hostCommissionPercent: 75,
    agentCommissionPercent: 50,
    hasAgent: true,
    minPlatformPercent: 15
  });
  assert.equal(atFloor15.hostShare, 750);
  assert.equal(atFloor15.agentShare, 100);
  assert.equal(atFloor15.platformShare, 150);

  const atFloor20 = computeRevenueSplit({
    cost: 1000,
    hostCommissionPercent: 75,
    agentCommissionPercent: 50,
    hasAgent: true,
    minPlatformPercent: 20
  });
  assert.equal(atFloor20.hostShare, 750);
  assert.equal(atFloor20.agentShare, 50);
  assert.equal(atFloor20.platformShare, 200);

  // Default behaviour is unchanged: no floor passed means the code's constant.
  const byDefault = computeRevenueSplit({ cost: 1000, hostCommissionPercent: 75, agentCommissionPercent: 50, hasAgent: true });
  assert.deepEqual(byDefault, atFloor15);
});

test('the migration holds the column to the code constant', () => {
  const check = migration.match(/CHECK \(min_platform_percent >= (\d+) AND min_platform_percent <= (\d+)\)/);
  assert.ok(check, 'migration 019 carries the CHECK constraint');
  assert.equal(
    Number(check[1]),
    MIN_PLATFORM_PERCENT,
    'the column floor in the migration and MIN_PLATFORM_PERCENT disagree; move both or neither'
  );
  assert.equal(Number(check[2]), 100);
  assert.match(migration, /UPDATE economy_config[\s\S]*min_platform_percent < 15/, 'existing rows below the floor are raised to it');
});
