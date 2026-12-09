// `POST /api/moderation/samples` hands whatever the caller put in the body to the provider: an
// arbitrary `imageUrl` is fetched by the provider from wherever it points, and an arbitrary
// `imageBase64` is decoded and sent as an image whatever it actually is. The route authenticates
// the caller, not the content, so the server has to bound what it will look at. These tests cover
// the interim rule: a URL only from the app's own bucket, and a payload that is really an image of
// a bounded size.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';
import { ModerationService } from '../src/moderationService.js';

// A real 1x1 PNG. The point of the type check is that a payload which is not an image is refused,
// so a fixture that only pretends to be one would test nothing.
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC';

const BASE_ENV = {
  LIVEKIT_URL: 'wss://livekit.test.invalid',
  LIVEKIT_API_KEY: 'lk_key',
  LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890',
  FIREBASE_PROJECT_ID: 'ayer-wp4-test'
};

function countingProvider() {
  const calls = [];
  return {
    calls,
    name: 'test_provider',
    estimatedCostPerSampleUsd: 0.002,
    async inspect(payload) {
      calls.push(payload);
      return { verdict: 'CLEAN', riskScore: 0, labels: [], details: 'test_annotation' };
    }
  };
}

async function boot({ env = {}, moderationProvider = null } = {}) {
  const nowMsRef = { value: Date.UTC(2026, 4, 10, 9, 0, 0) };
  const tokenVerifier = async (token) => {
    if (!String(token || '').startsWith('u:')) return null;
    const uid = token.slice(2);
    return { uid, name: uid, email: `${uid}@ayer.test`, isAdmin: false };
  };
  const ledger = new MemoryLedgerStore({ env: { ...BASE_ENV, ...env } });
  const { server, realtimeEngine } = createCallServer({
    env: { ...BASE_ENV, ...env },
    ledger,
    tokenVerifier,
    moderationProvider
  });
  realtimeEngine.now = () => nowMsRef.value;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    ledger,
    realtimeEngine,
    nowMsRef,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((r) => server.close(r))
  };
}

function goLive(engine, hostUid) {
  return engine.startBroadcast({
    hostUid,
    hostName: hostUid,
    hostCountry: 'SA',
    hostCountryCode: 'SA',
    title: 'live',
    category: 'talk'
  }).stream.id;
}

async function postSample(srv, uid, body) {
  const res = await fetch(`${srv.baseUrl}/api/moderation/samples`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer u:${uid}` },
    body: JSON.stringify(body)
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

test('an image URL from somewhere else is refused and never reaches the provider', async () => {
  const provider = countingProvider();
  const srv = await boot({ moderationProvider: provider });
  try {
    const streamId = goLive(srv.realtimeEngine, 'host_1');
    const res = await postSample(srv, 'host_1', { streamId, imageUrl: 'https://cdn.example.net/frame.jpg' });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'IMAGE_URL_NOT_ALLOWED');
    assert.equal(provider.calls.length, 0, 'the provider must not fetch a URL the caller chose');
  } finally {
    await srv.close();
  }
});

test('an image URL in the app bucket is accepted', async () => {
  const provider = countingProvider();
  const srv = await boot({ moderationProvider: provider });
  try {
    const streamId = goLive(srv.realtimeEngine, 'host_1');
    const url =
      'https://firebasestorage.googleapis.com/v0/b/ayer-wp4-test.appspot.com/o/stream_frames%2Ff1.jpg?alt=media';
    const res = await postSample(srv, 'host_1', { streamId, imageUrl: url });
    assert.equal(res.status, 201);
    assert.equal(provider.calls.length, 1);
    assert.equal(provider.calls[0].imageUrl, url);
  } finally {
    await srv.close();
  }
});

test('a URL in another project bucket is refused', async () => {
  const provider = countingProvider();
  const srv = await boot({ moderationProvider: provider });
  try {
    const streamId = goLive(srv.realtimeEngine, 'host_1');
    const url =
      'https://firebasestorage.googleapis.com/v0/b/someone-else.appspot.com/o/stream_frames%2Ff1.jpg?alt=media';
    const res = await postSample(srv, 'host_1', { streamId, imageUrl: url });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'IMAGE_URL_NOT_ALLOWED');
    assert.equal(provider.calls.length, 0);
  } finally {
    await srv.close();
  }
});

test('a URL with a malformed escape is refused, not answered with a 500', async () => {
  const provider = countingProvider();
  const srv = await boot({ moderationProvider: provider });
  try {
    const streamId = goLive(srv.realtimeEngine, 'host_1');
    const url =
      'https://firebasestorage.googleapis.com/v0/b/ayer-wp4-test.appspot.com/o/stream_frames%2Ff%zz.jpg?alt=media';
    const res = await postSample(srv, 'host_1', { streamId, imageUrl: url });
    assert.equal(res.status, 400, 'a URL the server cannot parse is a refusal');
    assert.equal(res.json.error, 'IMAGE_URL_NOT_ALLOWED');
    assert.equal(provider.calls.length, 0);
  } finally {
    await srv.close();
  }
});

test('a payload that is not an image is refused', async () => {
  const provider = countingProvider();
  const srv = await boot({ moderationProvider: provider });
  try {
    const streamId = goLive(srv.realtimeEngine, 'host_1');
    const res = await postSample(srv, 'host_1', {
      streamId,
      imageBase64: Buffer.from('this is not an image at all').toString('base64')
    });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'INVALID_IMAGE_PAYLOAD');
    assert.equal(provider.calls.length, 0);
  } finally {
    await srv.close();
  }
});

test('a real image is accepted, with or without a data URL prefix', async () => {
  const provider = countingProvider();
  const srv = await boot({ moderationProvider: provider });
  try {
    const streamId = goLive(srv.realtimeEngine, 'host_1');
    const plain = await postSample(srv, 'host_1', { streamId, imageBase64: PNG_1X1 });
    assert.equal(plain.status, 201);
    srv.nowMsRef.value += 46_000;
    const prefixed = await postSample(srv, 'host_1', {
      streamId,
      imageBase64: `data:image/png;base64,${PNG_1X1}`
    });
    assert.equal(prefixed.status, 201);
    assert.equal(provider.calls.length, 2);
  } finally {
    await srv.close();
  }
});

test('a payload over the size ceiling is refused before the provider sees it', async () => {
  const provider = countingProvider();
  const ledger = new MemoryLedgerStore({ env: BASE_ENV });
  const svc = new ModerationService({ env: BASE_ENV, provider });
  const oversized = Buffer.concat([Buffer.from('ffd8ff', 'hex'), Buffer.alloc(1_500_000, 7)]).toString('base64');
  await assert.rejects(
    () => svc.evaluateAndRecordSample({ ledger, userUid: 'host_1', streamId: 's1', imageBase64: oversized }),
    (err) => {
      assert.equal(err.code, 'INVALID_IMAGE_PAYLOAD');
      return true;
    }
  );
  assert.equal(provider.calls.length, 0, 'an oversized frame is not sent anywhere');
});
