// A gift's stream attribution was whatever the client put in the body: the route used `streamId`
// only to default the recipient and handed it to the ledger verbatim, so a gift could be filed
// against another host's stream (poisoning every per-stream total) and a live room's diamond
// counter could be credited for coins its host never received. The server now decides the room.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';

process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

const env = {
  LIVEKIT_URL: 'wss://test.livekit.local',
  LIVEKIT_API_KEY: 'lk_test_key',
  LIVEKIT_API_SECRET: 'lk-test',
  FIRST_PURCHASE_BONUS_PERCENT: '0',
  RANK_GIFT_DISCOUNT_ENABLED: 'false'
};

const tokens = {
  host_tok: { uid: 'host_1', name: 'Host', email: 'h@huh.app', isAdmin: false },
  sender_tok: { uid: 'sender_1', name: 'Sender', email: 's@huh.app', isAdmin: false },
  other_tok: { uid: 'other_1', name: 'Other', email: 'o@huh.app', isAdmin: false }
};

async function startServer() {
  const { server, realtimeEngine, getLedger } = createCallServer({
    env,
    tokenVerifier: async (token) => tokens[token] || null
  });
  realtimeEngine.roomCloser = async () => ({ ok: true });
  const ledger = await getLedger();
  for (const uid of ['host_1', 'sender_1', 'other_1']) {
    await ledger.ensureUser({ uid, displayName: uid, email: `${uid}@huh.app` });
    await ledger.submitAgeVerification({
      uid, displayName: uid, email: `${uid}@huh.app`, dob: '1999-03-15',
      acceptedTermsAt: 1000, acceptedPrivacyAt: 1000
    });
    await ledger.reviewAgeVerification({ reviewerUid: 'host_1', targetUid: uid, decision: 'APPROVED' });
  }
  await ledger.creditPlayPurchase({
    uid: 'sender_1', packageId: 'pkg_test', productId: 'ayer_coins_100', coinsCredited: 5000,
    priceUsd: 20, purchaseToken: 'pt_seed_sender_1'
  });
  const baseUrl = await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
  });
  return { baseUrl, ledger, realtimeEngine, close: () => new Promise((r) => server.close(r)) };
}

async function api(baseUrl, path, { method = 'GET', token = null, body = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

async function startStream(srv) {
  const started = await api(srv.baseUrl, '/api/streams', {
    method: 'POST', token: 'host_tok', body: { title: 'بث', category: 'تعارف وسوالف' }
  });
  assert.equal(started.status, 201, JSON.stringify(started.json));
  return started.json.stream.id;
}

function giftBody(extra = {}) {
  return {
    giftId: 'gift_rose',
    giftName: 'وردة حمراء',
    idempotencyKey: `k_${Math.random().toString(36).slice(2)}`,
    ...extra
  };
}

test('a gift in a live room is filed against that stream and credits its counter', async () => {
  const srv = await startServer();
  try {
    const streamId = await startStream(srv);
    const sent = await api(srv.baseUrl, '/api/wallet/gift', {
      method: 'POST', token: 'sender_tok', body: giftBody({ streamId })
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.json));
    const events = srv.ledger.giftEvents;
    assert.equal(events.length, 1);
    assert.equal(events[0].streamId, streamId, 'the gift is filed against the room it was sent in');
    assert.equal(events[0].recipientUid, 'host_1', 'the room host is the recipient when none is named');
    assert.ok(srv.realtimeEngine.streams.get(streamId).diamondsReceived > 0, 'the host counter moved');
  } finally {
    await srv.close();
  }
});

test('a gift naming a stream that is not live is refused before any charge', async () => {
  const srv = await startServer();
  try {
    const before = (await srv.ledger.getWalletSummary('sender_1')).wallet.pointsBalance;
    const refused = await api(srv.baseUrl, '/api/wallet/gift', {
      method: 'POST', token: 'sender_tok', body: giftBody({ streamId: 'stream_that_never_existed' })
    });
    assert.equal(refused.status, 409, JSON.stringify(refused.json));
    assert.equal(refused.json.error, 'STREAM_NOT_LIVE');
    const after = (await srv.ledger.getWalletSummary('sender_1')).wallet.pointsBalance;
    assert.equal(after, before, 'nothing was charged');
    assert.equal(srv.ledger.giftEvents.length, 0, 'and nothing was filed');
  } finally {
    await srv.close();
  }
});

test('a gift naming an ended stream is refused the same way', async () => {
  const srv = await startServer();
  try {
    const streamId = await startStream(srv);
    const ended = await api(srv.baseUrl, `/api/streams/${streamId}/end`, { method: 'POST', token: 'host_tok' });
    assert.equal(ended.status, 200, JSON.stringify(ended.json));
    const refused = await api(srv.baseUrl, '/api/wallet/gift', {
      method: 'POST', token: 'sender_tok', body: giftBody({ streamId })
    });
    assert.equal(refused.status, 409, JSON.stringify(refused.json));
    assert.equal(refused.json.error, 'STREAM_NOT_LIVE');
    assert.equal(srv.ledger.giftEvents.length, 0);
  } finally {
    await srv.close();
  }
});

test('a gift to someone other than the host does not credit the host counter', async () => {
  const srv = await startServer();
  try {
    const streamId = await startStream(srv);
    const sent = await api(srv.baseUrl, '/api/wallet/gift', {
      method: 'POST', token: 'sender_tok', body: giftBody({ streamId, recipientUid: 'other_1' })
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.json));
    const events = srv.ledger.giftEvents;
    assert.equal(events.length, 1);
    assert.equal(events[0].recipientUid, 'other_1');
    assert.equal(events[0].streamId, streamId, 'still filed against the room, but as a gift to a third party');
    assert.equal(srv.realtimeEngine.streams.get(streamId).diamondsReceived, 0, 'the host counter is untouched');
  } finally {
    await srv.close();
  }
});

test('a gift with no stream id is untouched by the attribution rule', async () => {
  const srv = await startServer();
  try {
    const sent = await api(srv.baseUrl, '/api/wallet/gift', {
      method: 'POST', token: 'sender_tok', body: giftBody({ recipientUid: 'other_1' })
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.json));
    assert.equal(srv.ledger.giftEvents[0].streamId, null, 'a gift outside a room has no stream');
  } finally {
    await srv.close();
  }
});
