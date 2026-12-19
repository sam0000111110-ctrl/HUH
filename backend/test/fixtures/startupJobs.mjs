// --import preload for the real CLI. Provider responses and wallet data are synthetic.
// All outbound HTTP is intercepted, and any request not listed here fails closed.
import { generateKeyPairSync } from 'node:crypto';
import { setInterval as realInterval, setTimeout as realTimeout } from 'node:timers';
import { MemoryLedgerStore } from '../../src/ledgerStore.js';
import { RealtimeBroadcastAndMatchEngine } from '../../src/realtimeEngine.js';

const fakeNow = process.env.HUH_STARTUP_REAL_TIME !== '1';
if (fakeNow) {
  const wallStart = Date.now();
  const now = Date.now;
  Date.now = () => wallStart + (now() - wallStart) * 100;
}
// Keep the production schedule intact and scale only the named boot jobs in the subprocess.
// The boot passes are named after their spec id in `src/backgroundWork.js`.
const timeoutNames = new Set(['play-reconcile', 'ledger-reconcile', 'media-quota-sweep', 'unlock-revoke-sweep']);
globalThis.setTimeout = (fn, ms, ...args) => realTimeout(fn, timeoutNames.has(fn.name) ? (fakeNow ? ms / 100 : Math.min(ms, 85_000)) : ms, ...args);
globalThis.setInterval = (fn, ms, ...args) => realInterval(fn, fakeNow && ms === 30_000 ? ms / 100 : ms, ...args);

const peers = ['checked', 'unchecked'];
const ensureUser = MemoryLedgerStore.prototype._ensureUserSync;
MemoryLedgerStore.prototype._ensureUserSync = function (...args) {
  const result = ensureUser.apply(this, args);
  if (peers.includes(result.user.uid)) result.user.ageVerified = true;
  return result;
};
const flags = MemoryLedgerStore.prototype.flagMediaQuota;
MemoryLedgerStore.prototype.flagMediaQuota = async function (input) {
  const result = await flags.call(this, input);
  process.stdout.write(`fixture quota report ${input.uid}\n`);
  return result;
};
// Only the snapshot is synthetic. The actual CLI reconciler computes the drift and logs it.
MemoryLedgerStore.prototype.exportReconciliationSnapshot = async function () {
  return { wallets: [{ uid: 'drift', pointsBalance: 5 }], holds: [], payoutRequests: [], ledgerEntries: [] };
};

// In accelerated mode, pin room time to sample activity rather than wall-clock jitter. The
// production watchdog still decides from the real engine and the real timestamps it receives.
if (fakeNow) {
  const original = RealtimeBroadcastAndMatchEngine.prototype.sweepUnsampledStreams;
  RealtimeBroadcastAndMatchEngine.prototype.sweepUnsampledStreams = function (options) {
    if (this.streams.size < 2) return [];
    const initial = this.now;
    const rooms = [...this.streams.values()];
    const checked = rooms.find((room) => room.hostUid === 'checked');
    if (!checked?.lastModerationSampleAtMs) return [];
    // The unchecked room started outside the grace window; the checked room's sample is fresh.
    const unchecked = rooms.find((room) => room.hostUid === 'unchecked');
    unchecked.startedAtMs = checked.lastModerationSampleAtMs - options.graceMs;
    this.now = () => checked.lastModerationSampleAtMs + 1;
    try { return original.call(this, options); }
    finally { this.now = initial; }
  };
}

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
process.env.FIREBASE_SERVICE_ACCOUNT_JSON = JSON.stringify({
  project_id: 'startup-fixture', client_email: 'test@example.invalid',
  private_key: privateKey.export({ format: 'pem', type: 'pkcs8' })
});
let uploadPresent = false;
// Track a rules-shaped fixture uploaded via the fake provider. No provider or production data.
const legitUpload = 'private_chats/alice_bob/alice/legit.jpg';
const objects = [
  { name: 'private_chats/alice_bob/bob/first.jpg', size: '10' },
  { name: 'paid_media/alice_bob/bob/second.jpg', size: '10' }
];
for (const object of objects) object.timeCreated = '2026-01-01T00:00:00Z';

process.on('message', (msg) => {
  if (msg === 'upload') {
    uploadPresent = true;
    process.send({ stored: legitUpload });
  }
  if (msg === 'read-upload') process.send({ stored: uploadPresent ? legitUpload : null });
});

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input);
  const method = init.method || 'GET';
  if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'fixture', expires_in: 3600 });
  if (url.hostname === 'firestore.googleapis.com') {
    if (url.pathname.endsWith('/config/paidVideo')) {
      if (method === 'GET') return new Response(null, { status: 404 });
      if (method === 'PATCH') {
        process.stdout.write(`fixture paid-video publish ${init.body}\n`);
        return Response.json({});
      }
    }
    if (url.pathname.endsWith('documents:runQuery')) {
      const { structuredQuery: query } = JSON.parse(init.body);
      if (query.where?.fieldFilter?.field?.fieldPath === 'unlockRevokePendingState') {
        process.stdout.write('fixture refund revocation query\n');
      }
      return Response.json([]);
    }
    if (method === 'GET') return new Response(null, { status: 404 });
    if (method === 'PATCH' && url.pathname.includes('/documents/streams/')) return Response.json({});
  }
  if (url.hostname === 'androidpublisher.googleapis.com' && url.pathname.endsWith('/voidedpurchases')) {
    return new Response(null, { status: 503 });
  }
  if (url.hostname === 'vision.googleapis.com' && url.pathname === '/v1/images:annotate') {
    return Response.json({ responses: [{ safeSearchAnnotation: { adult: 'VERY_UNLIKELY', violence: 'VERY_UNLIKELY' } }] });
  }
  if (url.hostname === 'storage.googleapis.com' && url.pathname.startsWith('/storage/v1/b/startup-fixture.appspot.com/o')) {
    if (method === 'DELETE') {
      const name = decodeURIComponent(url.pathname.split('/o/')[1]);
      if (name === legitUpload) uploadPresent = false;
      process.stdout.write(`fixture deleted ${name}\n`);
      return new Response(null, { status: 204 });
    }
    const listPrefix = url.searchParams.get('prefix');
    process.stdout.write(`fixture bucket listed ${listPrefix}\n`);
    const items = uploadPresent ? [...objects, { name: legitUpload, size: '10' }] : objects;
    return Response.json({ items: items.filter(({ name }) => name.startsWith(listPrefix)) });
  }
  process.stderr.write(`unexpected fixture request ${method} ${url.origin}${url.pathname}\n`);
  throw new Error('unexpected fixture request');
};
