// Who may file a moderation sample, and what may end a broadcast.
//
// POST /api/moderation/samples took any streamId and scored text the caller supplied, and a
// BLOCKED verdict ended the named broadcast and filed an AUTO_MODERATION_BLOCK against its host.
// So any signed-in user could end any live broadcast by typing a word.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MODERATION_STATUS } from '../src/moderationService.js';

// A real 1x1 PNG: the sample route now refuses a payload that is not an image.
const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC';

async function approveAdult(ledger, uid) {
  await ledger.submitAgeVerification({
    uid, displayName: uid, email: `${uid}@example.com`, dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1
  });
  await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: uid, decision: 'APPROVED' });
}

async function start({ providerCalls = [], verdict = MODERATION_STATUS.CLEAN } = {}) {
  const state = { verdict, providerCalls };
  const provider = {
    name: 'mock_moderation',
    estimatedCostPerSampleUsd: 0,
    async inspect(args) {
      state.providerCalls.push(args);
      return { verdict: state.verdict, riskScore: 0.95, labels: ['mock'], details: 'mock' };
    }
  };
  const env = {
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'lk_key',
    LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
    ANDROID_PACKAGE_NAME: 'com.aistudio.ayer.live',
    MODERATION_DAILY_BUDGET_USD: '0',
    MODERATION_DAILY_MAX_SAMPLES: '100'
  };
  const tokenVerifier = async (token) => {
    if (!token.startsWith('u:')) return null;
    const uid = token.slice(2);
    return { uid, name: uid, email: `${uid}@example.com`, isAdmin: false };
  };
  const { server, getLedger, realtimeEngine } = createCallServer({ env, tokenVerifier, moderationProvider: provider });
  // A fake LiveKit host: the closer has to answer like a reachable room or "the stream ended" is
  // really "the close could not be confirmed".
  realtimeEngine.roomCloser = async () => ({ ok: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const ledger = await getLedger();
  const api = (method, path, actor, body) => fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer u:${actor}` },
    body: body ? JSON.stringify(body) : undefined
  }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) }));
  return {
    baseUrl, ledger, api, state,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

test('a stranger cannot file a sample against a broadcast it is not in', async () => {
  const s = await start();
  try {
    await approveAdult(s.ledger, 'host_1');
    const created = await s.api('POST', '/api/streams', 'host_1', { title: 'بث' });
    assert.equal(created.status, 201);
    const streamId = created.json.stream.id;

    const refused = await s.api('POST', '/api/moderation/samples', 'stranger_1', {
      streamId,
      textContent: 'csam porn',
      imageBase64: PNG_1X1
    });
    assert.equal(refused.status, 403);
    assert.equal(refused.json.error, 'NOT_IN_STREAM');
    // Nothing was scored, so the broadcast was never touched.
    assert.equal(s.state.providerCalls.length, 0);
  } finally { await s.close(); }
});

test('text the caller typed is never scored and cannot end a broadcast', async () => {
  const s = await start();
  try {
    await approveAdult(s.ledger, 'host_2');
    const created = await s.api('POST', '/api/streams', 'host_2', { title: 'بث' });
    const streamId = created.json.stream.id;

    const res = await s.api('POST', '/api/moderation/samples', 'host_2', {
      streamId,
      textContent: 'csam',
      clientSignalHint: 'porn',
      imageBase64: PNG_1X1
    });
    assert.equal(res.status, 201);
    // The provider never saw the caller's text...
    assert.equal(s.state.providerCalls.length, 1);
    assert.equal('textContent' in s.state.providerCalls[0], false);
    assert.equal('clientSignalHint' in s.state.providerCalls[0], false);
    // ...and the sample stops at a human instead of ending the stream.
    assert.equal(res.json.sample.status, MODERATION_STATUS.PENDING_MANUAL_REVIEW);
    assert.equal(res.json.streamEnded, false);
  } finally { await s.close(); }
});

test("a viewer's BLOCKED sample is recorded but does not end the host's broadcast", async () => {
  const s = await start({ verdict: MODERATION_STATUS.BLOCKED });
  try {
    await approveAdult(s.ledger, 'host_3');
    await approveAdult(s.ledger, 'viewer_3');
    const created = await s.api('POST', '/api/streams', 'host_3', { title: 'بث' });
    const streamId = created.json.stream.id;
    const joined = await s.api('POST', `/api/streams/${streamId}/join`, 'viewer_3', {});
    assert.equal(joined.status, 200);

    const res = await s.api('POST', '/api/moderation/samples', 'viewer_3', { streamId, imageBase64: PNG_1X1 });
    assert.equal(res.status, 201);
    assert.equal(res.json.streamEnded, false);
  } finally { await s.close(); }
});

test("the host's own BLOCKED sample still ends the broadcast", async () => {
  const s = await start({ verdict: MODERATION_STATUS.BLOCKED });
  try {
    await approveAdult(s.ledger, 'host_4');
    const created = await s.api('POST', '/api/streams', 'host_4', { title: 'بث' });
    const streamId = created.json.stream.id;

    const res = await s.api('POST', '/api/moderation/samples', 'host_4', { streamId, imageBase64: PNG_1X1 });
    assert.equal(res.status, 201);
    assert.equal(res.json.sample.status, MODERATION_STATUS.BLOCKED);
    assert.equal(res.json.streamEnded, true);
  } finally { await s.close(); }
});
