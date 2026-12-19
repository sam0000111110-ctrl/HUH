// The LiveKit publish caps, and the promise that off means nothing changed.
//
// LiveKit is the largest cost in the product and a peak hour was never bounded or measured
// (docs/VETERAN_PRACTICES_AUDIT.md row 32). The cap is issued by the server so a client does not
// pick its own resolution, but it is off by default: the whole change has to be invisible until an
// operator turns it on. So the first test here is the one that matters most - with the flag off, the
// token a caller receives carries exactly the metadata it carried before this existed.
//
// What these tests do not prove: that a client honours the cap (the SFU cannot enforce a publish
// resolution - see livekitCost.js), or that the saving is real (it is bitrate arithmetic at
// published prices, not a bill). `livekit_publish_cap_exceeded_total` exists because of the first,
// and docs/LIVEKIT_COST.md says the second in as many words.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { RealtimeBroadcastAndMatchEngine } from '../src/realtimeEngine.js';
import { createParticipantToken, signHs256Jwt } from '../src/livekitJwt.js';
import {
  PUBLISH_CAPS,
  downstreamBpsFor,
  estimateCostUsd,
  publishCapBreach,
  publishCapFor,
  resolveLiveKitCostConfig,
  withPublishCap
} from '../src/livekitCost.js';

const API_KEY = 'lk_test_key';
const API_SECRET = 'lk_secret_0123456789abcdef0123456789';

function decodeToken(token) {
  const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
  return JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
}

function metadataOf(token) {
  return JSON.parse(decodeToken(token).metadata);
}

function baseEnv(extra = {}) {
  return {
    NODE_ENV: 'test',
    LIVEKIT_URL: 'wss://test.livekit.local',
    LIVEKIT_API_KEY: API_KEY,
    LIVEKIT_API_SECRET: API_SECRET,
    ...extra
  };
}

function startServer(env) {
  const created = createCallServer({ env });
  return new Promise((resolve) => {
    created.server.listen(0, '127.0.0.1', () => {
      const addr = created.server.address();
      resolve({
        ...created,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => created.server.close(r))
      });
    });
  });
}

// --- the flag itself -------------------------------------------------------------------------

test('the caps are off unless the flag says otherwise', () => {
  assert.equal(resolveLiveKitCostConfig({}).capsEnabled, false);
  assert.equal(resolveLiveKitCostConfig({ LIVEKIT_COST_CAPS_ENABLED: 'nonsense' }).capsEnabled, false);
  assert.equal(resolveLiveKitCostConfig({ LIVEKIT_COST_CAPS_ENABLED: 'true' }).capsEnabled, true);
  assert.equal(resolveLiveKitCostConfig({ LIVEKIT_COST_CAPS_ENABLED: '1' }).capsEnabled, true);
  assert.equal(resolveLiveKitCostConfig({ LIVEKIT_COST_CAPS_ENABLED: 'false' }).capsEnabled, false);
});

test('publishCapFor answers null for every kind while the flag is off', () => {
  const config = resolveLiveKitCostConfig({});
  for (const kind of ['call', 'match', 'stream']) {
    assert.equal(publishCapFor(kind, config), null);
  }
  // An unknown kind is not a cap either: a room this server does not recognise must not be priced.
  assert.equal(publishCapFor('egress', resolveLiveKitCostConfig({ LIVEKIT_COST_CAPS_ENABLED: 'true' })), null);
});

test('with the flag on, a call is capped at 540p and a stream at 720p', () => {
  const config = resolveLiveKitCostConfig({ LIVEKIT_COST_CAPS_ENABLED: 'true' });
  assert.deepEqual(publishCapFor('call', config), {
    maxWidth: 960,
    maxHeight: 540,
    maxBitrateBps: 900_000,
    maxFramerate: 30
  });
  assert.deepEqual(publishCapFor('stream', config), {
    maxWidth: 1280,
    maxHeight: 720,
    maxBitrateBps: 1_500_000,
    maxFramerate: 30
  });
  // Audio is not capped anywhere: the same object shape, no audio field.
  assert.equal('maxAudioBitrateBps' in PUBLISH_CAPS.call, false);
});

// --- the token -------------------------------------------------------------------------------

test('a token minted with no cap is the token from before: no publishCap key at all', () => {
  const metadata = { callId: 'call_1', role: 'caller', callType: 'VIDEO' };
  const { token } = createParticipantToken({
    apiKey: API_KEY,
    apiSecret: API_SECRET,
    identity: 'uid_1',
    roomName: 'ayer_1on1_call_1',
    metadata,
    nowSec: 1_700_000_000
  });
  assert.deepEqual(metadataOf(token), metadata);
});

test('a token minted with a cap carries it in metadata and changes nothing else', () => {
  const metadata = { callId: 'call_1', role: 'caller', callType: 'VIDEO' };
  const cap = publishCapFor('call', resolveLiveKitCostConfig({ LIVEKIT_COST_CAPS_ENABLED: 'true' }));
  const capped = createParticipantToken({
    apiKey: API_KEY,
    apiSecret: API_SECRET,
    identity: 'uid_1',
    roomName: 'ayer_1on1_call_1',
    metadata,
    publishCap: cap,
    nowSec: 1_700_000_000
  });
  const plain = createParticipantToken({
    apiKey: API_KEY,
    apiSecret: API_SECRET,
    identity: 'uid_1',
    roomName: 'ayer_1on1_call_1',
    metadata,
    nowSec: 1_700_000_000
  });

  assert.deepEqual(metadataOf(capped.token), { ...metadata, publishCap: cap });

  const cappedClaims = decodeToken(capped.token);
  const plainClaims = decodeToken(plain.token);
  // Everything that is not metadata is untouched: the grant, the subject, the room, the expiry.
  delete cappedClaims.metadata;
  delete plainClaims.metadata;
  delete cappedClaims.jti;
  delete plainClaims.jti;
  assert.deepEqual(cappedClaims, plainClaims);
  assert.equal(capped.expiresAtMs, plain.expiresAtMs);
});

test('withPublishCap leaves the caller\'s metadata object alone', () => {
  const metadata = { role: 'caller' };
  const out = withPublishCap(metadata, { maxWidth: 960, maxHeight: 540, maxBitrateBps: 900_000, maxFramerate: 30 });
  assert.deepEqual(metadata, { role: 'caller' });
  assert.equal(out.role, 'caller');
  assert.equal(out.publishCap.maxHeight, 540);
  assert.equal(withPublishCap(metadata, null), metadata);
});

// --- the wiring in server.js -----------------------------------------------------------------

test('flag off: the call token a caller gets is exactly what it was before', async () => {
  const srv = await startServer(baseEnv());
  try {
    const result = srv.callEngine.initiateCall({
      callerId: 'caller_a',
      callerName: 'A',
      calleeId: 'callee_b',
      calleeName: 'B',
      callType: 'VIDEO'
    });
    const metadata = metadataOf(result.token);
    assert.deepEqual(Object.keys(metadata).sort(), ['callId', 'callType', 'role']);
    assert.equal(metadata.publishCap, undefined);
    assert.equal(metadata.role, 'caller');
    assert.equal(metadata.callType, 'VIDEO');
  } finally {
    await srv.close();
  }
});

test('flag on: the same call token carries the 540p call cap', async () => {
  const srv = await startServer(baseEnv({ LIVEKIT_COST_CAPS_ENABLED: 'true' }));
  try {
    const result = srv.callEngine.initiateCall({
      callerId: 'caller_a',
      callerName: 'A',
      calleeId: 'callee_b',
      calleeName: 'B',
      callType: 'VIDEO'
    });
    const metadata = metadataOf(result.token);
    assert.deepEqual(metadata.publishCap, PUBLISH_CAPS.call);
    // The rest of the metadata is still what the call needs.
    assert.equal(metadata.callId, result.call.callId);
    assert.equal(metadata.role, 'caller');
  } finally {
    await srv.close();
  }
});

test('flag on: a stream host is capped at 720p and a viewer is not capped at all', async () => {
  const engine = new RealtimeBroadcastAndMatchEngine({
    livekitUrl: 'wss://test.livekit.local',
    apiKey: API_KEY,
    apiSecret: API_SECRET
  });
  engine.setPublishCaps({
    call: publishCapFor('call', resolveLiveKitCostConfig({ LIVEKIT_COST_CAPS_ENABLED: 'true' })),
    match: publishCapFor('match', resolveLiveKitCostConfig({ LIVEKIT_COST_CAPS_ENABLED: 'true' })),
    stream: publishCapFor('stream', resolveLiveKitCostConfig({ LIVEKIT_COST_CAPS_ENABLED: 'true' }))
  });

  const started = engine.startBroadcast({ hostUid: 'host_1', hostName: 'Host', title: 'بث' });
  assert.deepEqual(metadataOf(started.token).publishCap, PUBLISH_CAPS.stream);

  const joined = engine.joinBroadcast({ streamId: started.stream.id, viewerUid: 'viewer_1', viewerName: 'V' });
  const viewerMetadata = metadataOf(joined.token);
  assert.equal(viewerMetadata.publishCap, undefined, 'a viewer publishes nothing, so there is nothing to cap');
  assert.equal(viewerMetadata.role, 'VIEWER');
});

test('flag off: the same broadcast tokens carry no cap', async () => {
  const engine = new RealtimeBroadcastAndMatchEngine({
    livekitUrl: 'wss://test.livekit.local',
    apiKey: API_KEY,
    apiSecret: API_SECRET
  });
  engine.setPublishCaps({
    call: publishCapFor('call', resolveLiveKitCostConfig({})),
    match: publishCapFor('match', resolveLiveKitCostConfig({})),
    stream: publishCapFor('stream', resolveLiveKitCostConfig({}))
  });
  const started = engine.startBroadcast({ hostUid: 'host_2', hostName: 'Host', title: 'بث' });
  assert.equal(metadataOf(started.token).publishCap, undefined);
});

// --- what the provider says was actually published -------------------------------------------

test('a publication above the cap is a breach, at the cap or below is not, and no size is not', () => {
  const cap = PUBLISH_CAPS.call;
  assert.deepEqual(publishCapBreach(cap, { width: 1920, height: 1080 }), { width: 1920, height: 1080 });
  assert.equal(publishCapBreach(cap, { width: 960, height: 540 }), null);
  assert.equal(publishCapBreach(cap, { width: 640, height: 360 }), null);
  assert.deepEqual(publishCapBreach(cap, { width: 1280, height: 720 }), { width: 1280, height: 720 }, '720p is above a 540p call cap');
  // An audio track reports no size. Counting that as a breach would make the counter meaningless.
  assert.equal(publishCapBreach(cap, {}), null);
  assert.equal(publishCapBreach(cap, { width: 'wide', height: 'tall' }), null);
  assert.equal(publishCapBreach(null, { width: 1920, height: 1080 }), null, 'no cap, nothing to breach');
});

test('a signed track_published webhook above the cap is counted, and at the cap is not', async () => {
  const srv = await startServer(baseEnv({ LIVEKIT_COST_CAPS_ENABLED: 'true' }));
  try {
    const started = srv.realtimeEngine.startBroadcast({ hostUid: 'host_9', hostName: 'Host', title: 'بث' });
    const roomName = started.stream.roomName;

    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => { warnings.push(args.join(' ')); };
    const send = async (track) => {
      const body = JSON.stringify({ event: 'track_published', room: { name: roomName }, track });
      const auth = signHs256Jwt({
        iss: API_KEY,
        exp: Math.floor(Date.now() / 1000) + 120,
        sha256: (await import('node:crypto')).createHash('sha256').update(body, 'utf8').digest('base64')
      }, API_SECRET);
      const res = await fetch(`${srv.baseUrl}/api/webhooks/livekit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth}` },
        body
      });
      assert.equal(res.status, 200);
    };
    try {
      await send({ width: 1280, height: 720, type: 'VIDEO' });
      assert.equal(warnings.filter((line) => line.includes('publish above')).length, 0);
      await send({ width: 1920, height: 1080, type: 'VIDEO' });
      assert.equal(warnings.filter((line) => line.includes('publish above')).length, 1);
      assert.match(srv.metrics.render(), /livekit_publish_cap_exceeded_total\{kind="stream"\} 1/);
    } finally {
      console.warn = originalWarn;
    }
  } finally {
    await srv.close();
  }
});

// --- the arithmetic, stated as arithmetic ----------------------------------------------------

test('the downstream estimate never claims the call cap saves more than the model allows', () => {
  const off = resolveLiveKitCostConfig({});
  const on = resolveLiveKitCostConfig({ LIVEKIT_COST_CAPS_ENABLED: 'true' });
  // The audit's model has a call participant receiving 1.0 Mbps against a 0.9 Mbps publish cap,
  // so the smaller number is the honest one.
  assert.equal(downstreamBpsFor('call', off), 1_000_000);
  assert.equal(downstreamBpsFor('call', on), 900_000);
  // A stream viewer was already modelled at 1.5 Mbps, which is the 720p cap: no claimed saving.
  assert.equal(downstreamBpsFor('stream', off), 1_500_000);
  assert.equal(downstreamBpsFor('stream', on), 1_500_000);
});

test('the cost estimate is participant minutes plus downstream gigabytes at the published rates', () => {
  // 60,000 participant-seconds is 1,000 minutes at $0.0005 = $0.50.
  assert.equal(estimateCostUsd({ participantSeconds: 60_000 }), 0.5);
  // 1 GiB downstream at $0.12.
  const oneGib = 1024 * 1024 * 1024;
  assert.equal(Math.round(estimateCostUsd({ downstreamBytes: oneGib }) * 100) / 100, 0.12);
  assert.equal(estimateCostUsd({ participantSeconds: -5, downstreamBytes: -1 }), 0);
});
