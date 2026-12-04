import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DAILY_BONUS_COINS,
  DAILY_FREE_REWARD_CAP_COINS,
  DEFAULT_ECONOMY_CONFIG,
  SERVER_MISSION_CATALOG
} from '../src/ledgerStore.js';

test('the daily free cap is 30 and the economy default carries it', () => {
  assert.equal(DAILY_FREE_REWARD_CAP_COINS, 30);
  assert.equal(DEFAULT_ECONOMY_CONFIG.dailyFreeRewardCapCoins, DAILY_FREE_REWARD_CAP_COINS);
});

test('the daily bonus and the three missions share one cap', () => {
  const missionTotal = Object.values(SERVER_MISSION_CATALOG)
    .reduce((sum, mission) => sum + mission.rewardCoins, 0);
  assert.equal(missionTotal, 25);
  assert.equal(DAILY_BONUS_COINS, 10);
  // Pinned on purpose: the bonus is drawn from the same cap as the missions, so
  // bonus + missions (35) still exceeds the cap (30) for a user who does everything.
  // Raising the cap above 35 is an owner decision, not a silent code change.
  assert.equal(DAILY_BONUS_COINS + missionTotal, 35);
});
