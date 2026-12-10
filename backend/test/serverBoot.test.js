// The entry point itself must start. Every other test imports createCallServer, so a crash inside
// the "start server when executed directly" block (env undefined, a bad import, a throw at boot)
// reached main once and nothing failed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.join(here, '..', 'src', 'server.js');

test('node src/server.js boots, answers /live and shuts down cleanly', { timeout: 30000 }, async () => {
  // PORT=0 and read the port the server reports. Choosing a port here and hoping it is free is a
  // race: the band is shared with every other job on the runner and with sockets in TIME_WAIT from
  // earlier runs, and it failed that way once with EADDRINUSE.
  const child = spawn(process.execPath, [serverPath], {
    env: {
      ...process.env,
      PORT: '0',
      NODE_ENV: 'development',
      DATA_FILE: '',
      // No database: the in-memory stores. The point is the boot path, not the storage.
      DATABASE_URL: '',
      ALLOW_DEV_AUTH: 'true'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stderr = '';
  let stdout = '';
  child.stderr.on('data', (d) => { stderr += String(d); });
  child.stdout.on('data', (d) => { stdout += String(d); });
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));

  const boundPort = () => {
    const m = /Listening on port (\d+)/.exec(stdout);
    return m ? Number(m[1]) : null;
  };

  try {
    const deadline = Date.now() + 15000;
    let live = null;
    while (Date.now() < deadline) {
      if (await Promise.race([exited, Promise.resolve('running')]) !== 'running') {
        assert.fail(`the server exited during boot. stderr: ${stderr.slice(-800)}`);
      }
      const port = boundPort();
      if (port === null) {
        await new Promise((r) => setTimeout(r, 200));
        continue;
      }
      try {
        const res = await fetch(`http://127.0.0.1:${port}/live`);
        if (res.ok) { live = await res.json(); break; }
      } catch {
        // not listening yet
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(live, `the server never answered /live. stderr: ${stderr.slice(-800)}`);
    assert.equal(live.status, 'alive');
  } finally {
    child.kill('SIGTERM');
    await exited;
  }
});
