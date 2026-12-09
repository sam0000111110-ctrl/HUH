// The daily moderation sample cap is one number for the whole day, and the 45 second sampling
// interval is only published to the client. So the only bound on how fast frames arrive is the
// 300/min limiter, and one account can spend the entire day's allowance - after which every live
// room in the app falls back to manual review with nothing checking it. These tests cover the
// per-account allowance and the server-side interval; the coverage tests cover the second half:
// a sample that no provider ever scored must not read as coverage.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

// A real 1x1 PNG: the sample route now refuses a payload that is not an image.
const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC';

const BASE_ENV = {
  LIVEKIT_URL: 'wss://livekit.test.invalid',
  LIVEKIT_API_KEY: 'lk_key',
  LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890'
};

function countingProvider({ verdict = 'CLEAN' } = {}) {
  const calls = [];
  return {
    calls,
    name: 'test_provider',
    estimatedCostPerSampleUsd: 0.002,
    async inspect(payload) {
      calls.push(payload);
      return {
        verdict,
        riskScore: verdict === 'CLEAN' ? 0 : 0.9,
        labels: verdict === 'CLEAN' ? [] : ['VIOLENCE'],
        details: 'test_annotation'
      };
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
  const started = engine.startBroadcast({
    hostUid,
    hostName: hostUid,
    hostCountry: 'SA',
    hostCountryCode: 'SA',
    title: 'live',
    category: 'talk'
  });
  return started.stream.id;
}

async function postSample(srv, uid, body) {
  const res = await fetch(`${srv.baseUrl}/api/moderation/samples`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer u:${uid}` },
    body: JSON.stringify(body)
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

test('a second frame inside the interval answers from the last verdict and never reaches the provider', async () => {
  const provider = countingProvider();
  const srv = await boot({ moderationProvider: provider });
  try {
    const streamId = goLive(srv.realtimeEngine, 'host_1');
    const first = await postSample(srv, 'host_1', { streamId, imageBase64: PNG_1X1 });
    assert.equal(first.status, 201);
    assert.equal(provider.calls.length, 1, 'the first frame is checked');

    // Same stream, 5 seconds later: the published interval is 45 seconds.
    srv.nowMsRef.value += 5_000;
    const second = await postSample(srv, 'host_1', { streamId, imageBase64: PNG_1X1 });
    assert.equal(second.status, 200);
    assert.equal(second.json.cached, true, 'the answer is the last verdict, not a new sample');
    assert.equal(second.json.sample.status, first.json.sample.status);
    assert.equal(second.json.countedAsCoverage, false, 'a replayed verdict is not a new sample');
    assert.equal(second.json.coverageReason, 'interval_cached');
    assert.equal(provider.calls.length, 1, 'the provider is not called twice inside the interval');

    // The frame did arrive, even though nothing was scored for it. Without its own counter the row
    // reads `framesReceived: 0, sampleCount: 1`, which is also what a room that never sent a frame
    // reads, and an operator cannot tell the two apart.
    const watch = srv.realtimeEngine.getModerationWatchSnapshot();
    assert.equal(watch[0].cachedFrames, 1, 'the replayed frame is counted as a frame');
    assert.equal(watch[0].framesReceived, 0, 'a replayed frame is not an unscored frame');
    assert.equal(watch[0].sampleCount, 1, 'a replayed frame is not a sample');

    // Past the interval the next frame is checked again.
    srv.nowMsRef.value += 46_000;
    const third = await postSample(srv, 'host_1', { streamId, imageBase64: PNG_1X1 });
    assert.equal(third.status, 201);
    assert.equal(provider.calls.length, 2, 'a frame past the interval is checked');
    const afterThird = srv.realtimeEngine.getModerationWatchSnapshot();
    assert.equal(afterThird[0].cachedFrames, 1, 'a scored frame does not add to the cached count');
    assert.equal(afterThird[0].sampleCount, 2);
  } finally {
    await srv.close();
  }
});

test("a viewer's frame inside the interval does not answer the host's", async () => {
  // The interval slot belongs to the caller. If it were keyed by stream, a viewer's frame five
  // seconds before the host's would answer the host's own frame with the viewer's verdict, and the
  // host's content would never be inspected while the room read as covered.
  const provider = countingProvider();
  const srv = await boot({ moderationProvider: provider });
  try {
    const streamId = goLive(srv.realtimeEngine, 'host_1');
    srv.realtimeEngine.joinBroadcast({ streamId, viewerUid: 'viewer_1', viewerName: 'Viewer' });
    const viewerFrame = await postSample(srv, 'viewer_1', { streamId, imageBase64: 'ZmFrZV9mcmFtZQ==' });
    assert.equal(viewerFrame.status, 201);
    assert.equal(provider.calls.length, 1);

    srv.nowMsRef.value += 5_000;
    const hostFrame = await postSample(srv, 'host_1', { streamId, imageBase64: 'ZmFrZV9mcmFtZQ==' });
    assert.equal(hostFrame.status, 201, 'the host is not answered with the viewer\'s verdict');
    assert.equal(hostFrame.json.countedAsCoverage, true);
    assert.equal(provider.calls.length, 2, 'the host frame reaches the provider');
  } finally {
    await srv.close();
  }
});

test('an account past its own daily allowance falls back, and another account still gets a verdict', async () => {
  const provider = countingProvider();
  const srv = await boot({
    moderationProvider: provider,
    env: { MODERATION_DAILY_MAX_SAMPLES: '50', MODERATION_DAILY_MAX_SAMPLES_PER_ACCOUNT: '2' }
  });
  try {
    const streamId = goLive(srv.realtimeEngine, 'host_1');
    const first = await postSample(srv, 'host_1', { streamId, imageBase64: PNG_1X1 });
    assert.equal(first.status, 201);
    srv.nowMsRef.value += 46_000;
    const second = await postSample(srv, 'host_1', { streamId, imageBase64: PNG_1X1 });
    assert.equal(second.status, 201);
    assert.equal(provider.calls.length, 2);

    srv.nowMsRef.value += 46_000;
    const third = await postSample(srv, 'host_1', { streamId, imageBase64: PNG_1X1 });
    assert.equal(third.status, 201);
    assert.equal(provider.calls.length, 2, 'the account past its allowance does not reach the provider');
    assert.equal(third.json.fallbackReason, 'ACCOUNT_MODERATION_SAMPLE_CAP_REACHED');
    assert.equal(third.json.sample.status, 'PENDING_MANUAL_REVIEW');
    assert.equal(third.json.dailyUsage.sampleCount, 2, 'a fallback spends nothing');

    // The point of the per-account allowance: the next account is unaffected.
    const otherStream = goLive(srv.realtimeEngine, 'host_2');
    const other = await postSample(srv, 'host_2', { streamId: otherStream, imageBase64: PNG_1X1 });
    assert.equal(other.status, 201);
    assert.equal(other.json.fallbackReason, null);
    assert.equal(other.json.sample.status, 'CLEAN');
    assert.equal(provider.calls.length, 3, 'another account still gets its frame checked');

    // And a fallback sample is not coverage, so the room it came from stays unsampled.
    const watch = srv.realtimeEngine.getModerationWatchSnapshot().find((r) => r.streamId === streamId);
    assert.equal(watch.sampleCount, 2, 'the fallback sample is not counted as a sample for the room');
  } finally {
    await srv.close();
  }
});

test('an empty sample is not coverage: it spends no budget and leaves the room unsampled', async () => {
  // No provider configured, so the local heuristic answers - and with no image payload it answers
  // NO_IMAGE_PAYLOAD without inspecting anything.
  const srv = await boot();
  try {
    const streamId = goLive(srv.realtimeEngine, 'host_1');
    srv.nowMsRef.value += 60_000;
    const empty = await postSample(srv, 'host_1', { streamId });
    assert.equal(empty.status, 201);
    assert.equal(empty.json.sample.details, 'NO_IMAGE_PAYLOAD');
    assert.equal(
      empty.json.coverageReason,
      'no_payload',
      'an empty frame names the empty payload, not a missing provider key'
    );
    const dayKey = empty.json.dailyUsage.dayKey;

    assert.equal(
      (await srv.ledger.getModerationDailyUsage(dayKey)).sampleCount,
      0,
      'a sample with nothing in it does not spend the day budget'
    );
    const degraded = srv.realtimeEngine.sweepUnsampledStreams({ graceMs: 30_000 });
    assert.equal(degraded.length, 1, 'the room is still reported as unsampled');
    assert.equal(degraded[0].streamId, streamId);
  } finally {
    await srv.close();
  }
});

test('a frame the local heuristic scored is not coverage, and the room says why', async () => {
  // No provider key: the heuristic answers CLEAN without looking at the frame. The verdict is kept
  // (refusing every frame would be worse) but the room must not read as sampled, and the sweep has
  // to be able to name the misconfiguration rather than just calling the room unsampled.
  const srv = await boot();
  try {
    const streamId = goLive(srv.realtimeEngine, 'host_1');
    srv.nowMsRef.value += 60_000;
    const frame = await postSample(srv, 'host_1', { streamId, imageBase64: PNG_1X1 });
    assert.equal(frame.status, 201);
    assert.equal(frame.json.countedAsCoverage, false);
    assert.equal(frame.json.coverageReason, 'unverified_key_unset');

    const degraded = srv.realtimeEngine.sweepUnsampledStreams({ graceMs: 30_000 });
    assert.equal(degraded.length, 1, 'the room is still reported as unchecked');
    assert.equal(degraded[0].coverageReason, 'unverified_key_unset');
    assert.equal(degraded[0].framesReceived, 1, 'the frame arrived, it just was not scored');

    const watch = srv.realtimeEngine.getModerationWatchSnapshot()[0];
    assert.equal(watch.sampled, false, 'no provider annotation means not sampled');
    assert.equal(watch.coverageReason, 'unverified_key_unset');
  } finally {
    await srv.close();
  }
});

test('a room with no frames at all says nothing rather than naming a reason', async () => {
  const srv = await boot();
  try {
    goLive(srv.realtimeEngine, 'host_1');
    srv.nowMsRef.value += 60_000;
    const degraded = srv.realtimeEngine.sweepUnsampledStreams({ graceMs: 30_000 });
    assert.equal(degraded.length, 1);
    assert.equal(degraded[0].coverageReason, null, 'silence is not the same fault as an unkeyed deployment');
    assert.equal(degraded[0].framesReceived, 0);
  } finally {
    await srv.close();
  }
});

test('a real provider annotation clears the reason and counts the room as sampled', async () => {
  const provider = countingProvider();
  const srv = await boot({ moderationProvider: provider });
  try {
    const streamId = goLive(srv.realtimeEngine, 'host_1');
    const res = await postSample(srv, 'host_1', { streamId, imageBase64: PNG_1X1 });
    assert.equal(res.status, 201);
    assert.equal(res.json.countedAsCoverage, true);
    assert.equal(res.json.coverageReason, null);
    const watch = srv.realtimeEngine.getModerationWatchSnapshot()[0];
    assert.equal(watch.sampled, true);
    assert.equal(watch.coverageReason, null);
    assert.deepEqual(srv.realtimeEngine.sweepUnsampledStreams({ graceMs: 60_000 }), []);
  } finally {
    await srv.close();
  }
});

test('boot says out loud that the sampler has no provider key', async () => {
  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    const srv = await boot();
    await srv.close();
  } finally {
    console.warn = original;
  }
  const line = warnings.find((w) => w.includes('heuristic_local'));
  assert.ok(line, `expected a boot warning naming the misconfiguration, got: ${JSON.stringify(warnings.slice(0, 5))}`);
  assert.ok(line.includes('unverified_key_unset'), 'the warning names what every frame will be recorded as');
});

test('boot says nothing when a provider key is configured', async () => {
  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    const srv = await boot({ moderationProvider: countingProvider() });
    await srv.close();
  } finally {
    console.warn = original;
  }
  assert.equal(warnings.filter((w) => w.includes('heuristic_local')).length, 0);
});

test('the Postgres store keeps the per-account counter in its own row', {
  skip: (process.env.AUDIT_PG_URL || process.env.DATABASE_URL) ? false : 'no Postgres configured (set AUDIT_PG_URL)'
}, async () => {
  const url = process.env.AUDIT_PG_URL || process.env.DATABASE_URL;
  const { createLedgerStore } = await import('../src/ledgerStore.js');
  // The factory is async: without the await this is a Promise, and every method on it is missing.
  // Only a real database runs this test, which is why CI found it and the local suite did not.
  const store = await createLedgerStore({ ...process.env, DATABASE_URL: url });
  try {
    const dayKey = `pgacct_${Date.now()}`;
    const before = await store.getModerationDailyUsageForUser(dayKey, 'pg_acct_1');
    assert.equal(before.sampleCount, 0);
    await store.createModerationSample({
      userUid: 'pg_acct_1',
      provider: 'test_provider',
      status: 'CLEAN',
      estimatedCostUsd: 0.002,
      dayKey,
      incrementUsage: true
    });
    const after = await store.getModerationDailyUsageForUser(dayKey, 'pg_acct_1');
    assert.equal(after.sampleCount, 1);
    const other = await store.getModerationDailyUsageForUser(dayKey, 'pg_acct_2');
    assert.equal(other.sampleCount, 0, 'another account has its own row');
    const global = await store.getModerationDailyUsage(dayKey);
    assert.equal(global.sampleCount, 1, 'the global counter still moves with the account one');
  } finally {
    await store.close?.();
  }
});
