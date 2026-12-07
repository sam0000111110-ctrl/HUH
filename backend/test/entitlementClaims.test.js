import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entitlementClaimsFrom } from '../src/entitlementClaims.js';

test('an active subscription is an active entitlement', () => {
  assert.equal(entitlementClaimsFrom({ subscription: { active: true } }).vipActive, true);
});

test('a lapsed or missing subscription is not', () => {
  assert.equal(entitlementClaimsFrom({ subscription: { active: false } }).vipActive, false);
  assert.equal(entitlementClaimsFrom({ subscription: null }).vipActive, false);
});

test('a write that carries no subscription leaves vipActive out entirely', () => {
  assert.deepEqual(entitlementClaimsFrom({ badgeLevel: 2 }), { broadcastLevel: 2 });
});

test('a badge level is passed through, and a gone level is cleared to 0 rather than omitted', () => {
  assert.equal(entitlementClaimsFrom({ badgeLevel: 4 }).broadcastLevel, 4);
  assert.equal(entitlementClaimsFrom({ badgeLevel: 0 }).broadcastLevel, 0);
  assert.equal(entitlementClaimsFrom({ badgeLevel: null }).broadcastLevel, 0);
  assert.equal(entitlementClaimsFrom({ badgeLevel: -1 }).broadcastLevel, 0);
  assert.equal(entitlementClaimsFrom({ badgeLevel: 2.5 }).broadcastLevel, 0);
  assert.equal(entitlementClaimsFrom({ badgeLevel: undefined }).broadcastLevel, undefined);
});

test('a level write never touches the subscription claim and the reverse', () => {
  assert.deepEqual(entitlementClaimsFrom({ subscription: { active: true } }), { vipActive: true });
  assert.deepEqual(entitlementClaimsFrom({}), {});
});
