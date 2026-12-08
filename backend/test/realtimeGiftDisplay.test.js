// The diamond count on the host's screen is display only: the coins and the split are recorded by the
// ledger. But recordStreamGift refused to count anything once the stream was no longer LIVE, so a gift
// that landed in the same moment the broadcast ended was charged and split and never appeared in the
// host's total. The money was right and the number was short.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallServer } from '../src/server.js';
import { MemoryLedgerStore } from '../src/ledgerStore.js';

const MIN = 60000;

function setup() {
  const ledger = new MemoryLedgerStore({ nowProvider: () => 1_760_000_000_000 });
  const srv = createCallServer({
    env: {
      NODE_ENV: 'test',
      LIVEKIT_URL: 'wss://livekit.test.invalid',
      LIVEKIT_API_KEY: 'lk_key',
      LIVEKIT_API_SECRET: 'lk_secret_12345678901234567890'
    },
    ledger
  });
  return { srv, rt: srv.realtimeEngine };
}

test('a gift that lands just as the broadcast ends still counts on the host screen', async () => {
  const { rt } = setup();
  const started = rt.startBroadcast({ hostUid: 'host_late', hostName: 'H', title: 'بث' });
  const streamId = started.stream.id;
  await rt.endBroadcast({ streamId, actorUid: 'host_late' });
  const counted = rt.recordStreamGift({ streamId, coinsCost: 50 });
  assert.ok(counted, 'the gift is counted');
  assert.equal(counted.diamondsReceived, 50);
});

test('a gift long after the broadcast ended is not counted, and the total does not drift', async () => {
  const { rt } = setup();
  const started = rt.startBroadcast({ hostUid: 'host_old', hostName: 'H', title: 'بث' });
  const streamId = started.stream.id;
  rt.recordStreamGift({ streamId, coinsCost: 20 });
  await rt.endBroadcast({ streamId, actorUid: 'host_old' });
  const stream = rt.streams.get(streamId);
  stream.endedAtMs = rt.now() - 10 * MIN;
  assert.equal(rt.recordStreamGift({ streamId, coinsCost: 50 }), null);
  assert.equal(rt.streams.get(streamId).diamondsReceived, 20);
});

test('a gift during a live broadcast counts as it always did', () => {
  const { rt } = setup();
  const started = rt.startBroadcast({ hostUid: 'host_live', hostName: 'H', title: 'بث' });
  const counted = rt.recordStreamGift({ streamId: started.stream.id, coinsCost: 30 });
  assert.equal(counted.diamondsReceived, 30);
});
