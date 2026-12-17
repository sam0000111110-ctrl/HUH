// A store that cannot initialise must not leave a process that looks alive.
//
// Both stores cache the promise that initialised them, so a failure at boot is cached too: nothing
// retries it, every data route answers 500 for the life of the process, `/live` keeps answering 200,
// and `restart: unless-stopped` never fires because the process never exits. That is the state
// docs/RUNBOOK.md had to teach an operator to recognise by hand.
//
// BOOT_EXIT_ON_STORE_FAILURE changes it: on, the process exits non-zero and the restart policy is the
// retry. Off, the behaviour is exactly today's, which is what these two tests pin down - one for each
// side of the flag, because a flag nobody proved is off-by-default-identical is a flag that changed
// production.
//
// The failure is real rather than mocked: DATABASE_URL points at a closed port, so the ledger's own
// init() (which runs the migrations) fails the way it fails when the database is not up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.join(here, '..', 'src', 'server.js');

// Port 1 on the loopback is closed on every sane host: nothing listens there, so the connection is
// refused rather than hanging, and the failure arrives in milliseconds instead of after a timeout.
const CLOSED_DATABASE = 'postgres://huh:not-a-real-password@127.0.0.1:1/huh';

function start({ exitOnStoreFailure }) {
  const child = spawn(process.execPath, [serverPath], {
    env: {
      ...process.env,
      PORT: '0',
      NODE_ENV: 'development',
      DATA_FILE: '',
      DATABASE_URL: CLOSED_DATABASE,
      PG_CONNECT_TIMEOUT_MS: '2000',
      BOOT_EXIT_ON_STORE_FAILURE: exitOnStoreFailure ? 'true' : '',
      // Nothing else in this file needs a real provider.
      LIVEKIT_URL: 'wss://test.livekit.local',
      LIVEKIT_API_KEY: 'lk_test_key',
      LIVEKIT_API_SECRET: 'lk-test',
      ALLOW_DEV_AUTH: 'false'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += String(d); });
  child.stderr.on('data', (d) => { stderr += String(d); });
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  return { child, exited, output: () => `${stdout}${stderr}` };
}

function waitFor(predicate, { timeoutMs = 20000, stepMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const tick = () => {
      if (predicate()) return resolve(true);
      if (Date.now() > deadline) return resolve(false);
      setTimeout(tick, stepMs);
    };
    tick();
  });
}

test('with the flag on, a store that cannot initialise exits non-zero instead of serving', { timeout: 40000 }, async () => {
  const run = start({ exitOnStoreFailure: true });
  try {
    // Bounded, so a process that decides to keep serving fails this in seconds with a message that
    // names the defect instead of hanging until the test timeout.
    const result = await Promise.race([
      run.exited,
      new Promise((resolve) => setTimeout(() => resolve(null), 8000))
    ]);
    assert.ok(result, 'the process was still serving 8 s after a store failed to initialise: that is the defect this flag closes');
    assert.notEqual(result.code, 0, `the process must not exit 0 when a store failed to initialise; it exited ${result.code}`);
    assert.equal(result.signal, null, 'the process should exit on its own, not be killed');
    const output = run.output();
    assert.match(output, /store_init_failed/, `the fatal line is missing. Output: ${output.slice(-800)}`);
    // The operator reads this line at 2am: it has to say what failed and what happens next.
    assert.match(output, /127\.0\.0\.1:1|ECONNREFUSED|connect/i, 'the log line does not say what failed');
    assert.match(output, /restart policy/i, 'the log line does not say what happens next');
  } finally {
    if (run.child.exitCode === null && run.child.signalCode === null) run.child.kill('SIGKILL');
  }
});

test('with the flag off, the process serves exactly as it does today', { timeout: 40000 }, async () => {
  const run = start({ exitOnStoreFailure: false });
  try {
    const listened = await waitFor(() => /Listening on port \d+/.test(run.output()));
    assert.ok(listened, `the server never listened. Output: ${run.output().slice(-800)}`);
    // The failure it is supposed to log, and then keep running: this is the behaviour the flag keeps.
    const logged = await waitFor(() => /Initialization failed/.test(run.output()));
    assert.ok(logged, `the initialisation failure was not logged. Output: ${run.output().slice(-800)}`);
    assert.equal(run.child.exitCode, null, 'with the flag off the process must keep running, as it does today');
    assert.doesNotMatch(run.output(), /store_init_failed/, 'the fatal line belongs to the flag being on');
    const port = /Listening on port (\d+)/.exec(run.output())?.[1];
    assert.ok(port, 'no port in the log');
    const live = await fetch(`http://127.0.0.1:${port}/live`);
    assert.equal(live.status, 200, '/live still answers 200 with a dead database: that is the trap the flag closes, and today it is the behaviour');
  } finally {
    run.child.kill('SIGTERM');
    await run.exited;
  }
});
