// What a caller may file a sample as.
//
// The type on a sample row decides what an approval of it does. CHAT_MEDIA is reviewed against the
// chat and message the upload path writes into the row's details (chatMediaClearance.js:270-280),
// and only that path can supply them; EMERGENCY_STOP is filed by the emergency-stop route. This
// route passed body.sampleType straight through, so a signed-in caller could file a row typed
// CHAT_MEDIA with no stream, have it scored on the deployment's moderation budget, and a moderator
// who approved it would record a decision that clears nothing while the screen read as handled.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MODERATION_STATUS } from '../src/moderationService.js';

const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC';

async function approveAdult(ledger, uid) {
  await ledger.submitAgeVerification({
    uid, displayName: uid, email: `${uid}@example.com`, dob: '1990-01-01', acceptedTermsAt: 1, acceptedPrivacyAt: 1
  });
  await ledger.reviewAgeVerification({ reviewerUid: 'admin_1', targetUid: uid, decision: 'APPROVED' });
}

async function start() {
  const providerCalls = [];
  const provider = {
    name: 'mock_moderation',
    estimatedCostPerSampleUsd: 0,
    async inspect(args) {
      providerCalls.push(args);
      return { verdict: MODERATION_STATUS.CLEAN, riskScore: 0, labels: [], details: 'mock' };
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
  realtimeEngine.roomCloser = async () => ({ ok: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const ledger = await getLedger();
  const api = (method, path, actor, body) => fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer u:${actor}` },
    body: body ? JSON.stringify(body) : undefined
  }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) }));
  return { baseUrl, ledger, api, providerCalls, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('a caller cannot file a CHAT_MEDIA sample, and the refusal names the type it refused', async () => {
  const s = await start();
  try {
    const res = await s.api('POST', '/api/moderation/samples', 'caller_1', {
      sampleType: 'CHAT_MEDIA',
      imageBase64: PNG_1X1
    });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.json.error, 'SAMPLE_TYPE_NOT_ALLOWED');
    assert.equal(res.json.sampleType, 'CHAT_MEDIA', 'the answer names the type that was refused, not a coerced one');

    const samples = await s.ledger.listModerationSamples('ALL', { limit: 50 });
    assert.equal(samples.length, 0, 'no row is written for a type this route cannot review');
    assert.equal(s.providerCalls.length, 0, 'and nothing is spent scoring it');
  } finally {
    await s.close();
  }
});

test('a frame with no stream is refused instead of being defaulted into one', async () => {
  const s = await start();
  try {
    const implicit = await s.api('POST', '/api/moderation/samples', 'caller_1', { imageBase64: PNG_1X1 });
    assert.equal(implicit.status, 400, JSON.stringify(implicit.json));
    assert.equal(implicit.json.error, 'SAMPLE_STREAM_REQUIRED');

    const explicit = await s.api('POST', '/api/moderation/samples', 'caller_1', {
      sampleType: 'STREAM_FRAME',
      imageBase64: PNG_1X1
    });
    assert.equal(explicit.status, 400, JSON.stringify(explicit.json));
    assert.equal(explicit.json.error, 'SAMPLE_STREAM_REQUIRED');

    const samples = await s.ledger.listModerationSamples('ALL', { limit: 50 });
    assert.equal(samples.length, 0);
  } finally {
    await s.close();
  }
});

test('a host sampling its own broadcast still records a frame', async () => {
  const s = await start();
  try {
    await approveAdult(s.ledger, 'host_1');
    const created = await s.api('POST', '/api/streams', 'host_1', { title: 'بث' });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const streamId = created.json.stream.id;

    const res = await s.api('POST', '/api/moderation/samples', 'host_1', {
      streamId,
      sampleType: 'STREAM_FRAME',
      imageBase64: PNG_1X1
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.json.sample.sampleType, 'STREAM_FRAME');
    const samples = await s.ledger.listModerationSamples('ALL', { limit: 50 });
    assert.equal(samples.length, 1);
  } finally {
    await s.close();
  }
});

test('a text sample still needs no stream, because text is not a frame of anything', async () => {
  const s = await start();
  try {
    const res = await s.api('POST', '/api/moderation/samples', 'caller_1', {
      sampleType: 'CHAT_TEXT',
      textContent: 'مرحبا بالجميع'
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.json.sample.sampleType, 'CHAT_TEXT');
  } finally {
    await s.close();
  }
});
