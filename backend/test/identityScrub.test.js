import test from 'node:test';
import assert from 'node:assert/strict';
import { findProfilesToScrub, applyIdentityScrub, runIdentityScrub, IDENTITY_SCRUB_FIELDS } from '../src/identityScrub.js';

// A bridge that serves pages from a fixed list and records every write.
function fakeBridge(pages, { configured = true, failOn = new Set() } = {}) {
  const writes = [];
  const calls = [];
  return {
    writes,
    calls,
    async listDocuments({ collectionId, fieldPaths, pageSize, pageToken }) {
      calls.push({ collectionId, fieldPaths, pageSize, pageToken });
      if (!configured) return { configured: false, skipped: true, documents: [], nextPageToken: null };
      const index = pageToken ? Number(pageToken) : 0;
      const page = pages[index] || [];
      return { configured: true, documents: page, nextPageToken: index + 1 < pages.length ? String(index + 1) : null };
    },
    async deleteDocumentFields({ path, fieldPaths }) {
      if (failOn.has(path)) throw new Error('permission denied');
      writes.push({ path, fieldPaths });
      return { configured: true, ok: true, existed: true, cleared: fieldPaths };
    }
  };
}

test('it reads only the two fields it is allowed to touch', async () => {
  const bridge = fakeBridge([[{ path: 'users/a', fields: { email: 'a@x' } }]]);
  await findProfilesToScrub({ adminBridge: bridge });
  assert.deepEqual(bridge.calls[0].fieldPaths, IDENTITY_SCRUB_FIELDS);
  assert.equal(bridge.calls[0].collectionId, 'users');
});

test('it finds the profiles that still carry email or dob, across pages', async () => {
  const bridge = fakeBridge([
    [{ path: 'users/a', fields: { email: 'a@x', dob: '1990-01-01' } }, { path: 'users/b', fields: {} }],
    [{ path: 'users/c', fields: { dob: '1995-05-05' } }, { path: 'users/d', fields: { email: '' } }]
  ]);
  const plan = await findProfilesToScrub({ adminBridge: bridge });
  assert.equal(plan.ok, true);
  assert.equal(plan.scanned, 4);
  assert.deepEqual(plan.targets.map((t) => t.path), ['users/a', 'users/c']);
  assert.deepEqual(plan.targets[0].fields, ['email', 'dob']);
  assert.deepEqual(plan.targets[1].fields, ['dob']);
});

test('a dry run writes nothing, and says what it would have written', async () => {
  const bridge = fakeBridge([[{ path: 'users/a', fields: { email: 'a@x' } }]]);
  const result = await runIdentityScrub({ adminBridge: bridge, apply: false });
  assert.equal(result.applied, false);
  assert.equal(result.found, 1);
  assert.equal(bridge.writes.length, 0);
});

test('apply removes exactly the fields that were there', async () => {
  const bridge = fakeBridge([[{ path: 'users/a', fields: { email: 'a@x' } }, { path: 'users/b', fields: { dob: '1990-01-01' } }]]);
  const result = await runIdentityScrub({ adminBridge: bridge, apply: true });
  assert.equal(result.applied, true);
  assert.equal(result.cleared, 2);
  assert.deepEqual(bridge.writes, [
    { path: 'users/a', fieldPaths: ['email'] },
    { path: 'users/b', fieldPaths: ['dob'] }
  ]);
});

test('one refused document does not stop the pass, and is reported', async () => {
  const bridge = fakeBridge([[{ path: 'users/a', fields: { email: 'a@x' } }, { path: 'users/b', fields: { email: 'b@x' } }]], { failOn: new Set(['users/a']) });
  const result = await runIdentityScrub({ adminBridge: bridge, apply: true });
  assert.equal(result.cleared, 1);
  assert.equal(result.errors, 1);
  assert.equal(result.ok, false);
  assert.equal(result.failures[0].path, 'users/a');
  assert.deepEqual(bridge.writes.map((w) => w.path), ['users/b']);
});

test('a configured limit stops the scan early and still reports it as ok', async () => {
  const bridge = fakeBridge([
    [{ path: 'users/a', fields: { email: 'a@x' } }, { path: 'users/b', fields: { email: 'b@x' } }, { path: 'users/c', fields: { email: 'c@x' } }]
  ]);
  const plan = await findProfilesToScrub({ adminBridge: bridge, limit: 2 });
  assert.equal(plan.ok, true);
  assert.equal(plan.reason, 'LIMIT_REACHED');
  assert.equal(plan.targets.length, 2);
});

test('an unconfigured project is reported, never treated as a clean pass', async () => {
  const bridge = fakeBridge([[]], { configured: false });
  const result = await runIdentityScrub({ adminBridge: bridge, apply: true });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'NOT_CONFIGURED');
  assert.equal(result.cleared, 0);
});

test('a list failure is reported instead of looking like "nothing to scrub"', async () => {
  const bridge = {
    async listDocuments() { throw new Error('firestore unavailable'); },
    async deleteDocumentFields() { throw new Error('should not be called'); }
  };
  const result = await runIdentityScrub({ adminBridge: bridge, apply: true });
  assert.equal(result.ok, false);
  assert.equal(result.errors, 1);
  assert.match(result.reason, /firestore unavailable/);
});
