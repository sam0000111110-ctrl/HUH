import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const realTime = process.env.HUH_STARTUP_REAL_TIME === '1';
const server = fileURLToPath(new URL('../src/server.js', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/startupJobs.mjs', import.meta.url));
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC';

test('CLI startup jobs use the HTTP server dependencies and preserve healthy content', { timeout: realTime ? 115_000 : 20_000 }, async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'huh-startup-'));
  const child = fork(server, { cwd, execArgv: ['--import', fixture], stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: {
    HUH_STARTUP_REAL_TIME: realTime ? '1' : '0',
    NODE_ENV: 'test', PORT: '0', ALLOW_DEV_AUTH: 'true', LOG_LEVEL: 'warn',
    FIREBASE_PROJECT_ID: 'startup-fixture',
    LIVEKIT_URL: 'wss://livekit.test.invalid', LIVEKIT_API_KEY: 'fixture', LIVEKIT_API_SECRET: 'fixture',
    GOOGLE_VISION_API_KEY: 'fixture', MODERATION_SAMPLE_INTERVAL_SEC: '10',
    GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: '{}', GOOGLE_PLAY_ACCESS_TOKEN: 'fixture',
    PAID_VIDEO_MIN_PRICE_COINS: '75', PAID_VIDEO_MAX_PRICE_COINS: '450', MEDIA_QUOTA_MAX_OBJECTS: '1',
    STREAM_MODERATION_GRACE_MS: '30000'
  } });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', (text) => { stdout += text; });
  child.stderr.setEncoding('utf8').on('data', (text) => { stderr += text; });
  const done = once(child, 'exit');
  const describe = () => `stdout:\n${stdout}\nstderr:\n${stderr}`;
  const until = async (condition, label, timeout = 10_000) => {
    const expires = Date.now() + timeout;
    while (!condition() && child.exitCode === null && Date.now() < expires) await wait(50);
    assert.ok(condition(), `${label}\n${describe()}`);
  };
  const message = async (command) => {
    const received = once(child, 'message');
    child.send(command);
    return (await received)[0];
  };
  const start = Date.now();
  const sampling = new AbortController();
  let samples;
  try {
    await until(() => /Listening on port \d+/.test(stdout), 'CLI listens');
    const url = `http://127.0.0.1:${/Listening on port (\d+)/.exec(stdout)[1]}`;
    const request = (path, { uid, body } = {}) => fetch(url + path, {
      method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(3000),
      headers: { 'Content-Type': 'application/json', ...(uid ? { Authorization: `Bearer dev:${uid}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    assert.equal((await request('/live')).status, 200);
    const upload = await message('upload');
    assert.equal(upload.stored, 'private_chats/alice_bob/alice/legit.jpg');
    const streams = {};
    for (const uid of ['checked', 'unchecked']) {
      const res = await request('/api/streams', { uid, body: { title: uid } });
      const data = await res.json();
      assert.equal(res.status, 201, JSON.stringify(data));
      streams[uid] = data.stream.id;
    }
    const sendFrame = async () => {
      const res = await request('/api/moderation/samples', { uid: 'checked', body: { streamId: streams.checked, imageBase64: pixel } });
      const sample = await res.json();
      assert.equal(res.status, 201, JSON.stringify(sample));
      assert.equal(sample.countedAsCoverage, true);
    };
    await sendFrame();
    // Refresh the healthy sample during the real-wall-clock soak. In accelerated CI mode the
    // fixture pins engine clock inputs, so scheduler contention cannot create a false alert.
    if (realTime) {
      samples = (async () => {
        while (!sampling.signal.aborted) {
          await wait(12_000, null, { signal: sampling.signal });
          await sendFrame();
        }
      })().catch((err) => { if (err.name !== 'AbortError') throw err; });
      samples.catch(() => {}); // surfaced via finally, never as an unhandled rejection
    }
    const metrics = async () => (await request('/metrics')).text();
    await until(() => /fixture paid-video publish/.test(stdout), 'paid-video bounds reached Firestore fixture', 1500);
    assert.match(stdout, /"minPriceCoins":\{"integerValue":"75"\},"maxPriceCoins":\{"integerValue":"450"\}/);
    await until(() => stderr.includes(`stream ${streams.unchecked} (host unchecked)`), 'moderation watch published alert', realTime ? 68_000 : 3000);
    await until(() => /"msg":"ledger_reconciliation_drift"/.test(stderr), 'ledger drift structured log', realTime ? 90_000 : 5500);
    await until(() => /fixture refund revocation query/.test(stdout), 'refund revocation query ran', realTime ? 5000 : 2500);
    await until(() => /fixture quota report bob/.test(stdout), 'media sweep listed and reported an over-quota account', realTime ? 5000 : 8500);
    const exposed = await metrics();
    for (const name of ['stream_moderation_unsampled_total', 'ledger_reconciliation_drift_total', 'play_reconcile_failed_total']) {
      assert.match(exposed, new RegExp(`^${name} 1$`, 'm'), describe());
    }
    assert.match(stderr, /PLAY_VOIDED_PURCHASES_HTTP_503/);
    assert.doesNotMatch(stderr, /is not defined|"msg":"unhandled_rejection"|unexpected fixture request/);
    assert.doesNotMatch(stderr, new RegExp(`stream ${streams.checked} \\(host checked\\)`));
    // The quota line reports named counters, not the summary object: one account over quota, one flagged.
    // The uid itself is not printed by the sweep any more (js/clear-text-logging on an env-tainted summary).
    assert.match(stderr, /"flagged":1/);
    assert.doesNotMatch(stdout, /fixture quota report alice|fixture deleted/);
    assert.deepEqual(await message('read-upload'), upload);
    const list = await (await request('/api/streams', { uid: 'checked' })).json();
    assert.ok(list.streams.some(({ id }) => id === streams.checked), 'sampled stream remains live');
    assert.ok(list.streams.some(({ id }) => id === streams.unchecked), 'the alert does not terminate the unsampled stream');
    if (realTime) {
      await wait(Math.max(0, 106_000 - (Date.now() - start)));
      assert.doesNotMatch(stderr, new RegExp(`stream ${streams.checked} \\(host checked\\)`));
      assert.match(await metrics(), /^stream_moderation_unsampled_total 1$/m);
      console.log(`Wall-clock soak ${Date.now() - start} ms\n${describe()}`);
    }
  } finally {
    sampling.abort();
    try { await samples; }
    finally {
      child.kill('SIGTERM');
      await done;
      await rm(cwd, { recursive: true, force: true });
    }
  }
});
