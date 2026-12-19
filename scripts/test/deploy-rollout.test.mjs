// The rollout, run rather than read.
//
// scripts/deploy.sh and scripts/rollback.sh are the two things that stand between a bad build and
// an outage, and until this file existed nothing executed either of them: the deploy path test next
// to this one reads the compose file and the Dockerfile, which catches a variable that stopped
// reaching a container and not a sequence that runs in the wrong order.
//
// So these cases run the real scripts against a stand-in for the server. `ssh`, `rsync`, `docker`
// and `curl` are small node programs on PATH that record what they were asked to do and answer the
// way the real ones do, and the assertions are on the order of those calls. What that proves: the
// order of the steps, what stops the run, what is written to .deploy-state and what is left alone
// when a step fails. What it does not prove: that Docker, Caddy or the backend behave as the stubs
// say. That needs a host, and docs/DEPLOY_ROLLOUT.md marks it غير متحقق for the same reason.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const FAKE_SSH = `#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
const command = args.slice(1).join(' ');
const result = spawnSync('bash', ['-c', command], { stdio: 'inherit' });
process.exit(result.status === null ? 1 : result.status);
`;

const FAKE_RSYNC = `#!/usr/bin/env node
// rsync -az --delete --exclude X src/ host:dest/ - enough of it to copy a tree and honour the two
// flags the deploy depends on.
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const exclude = [];
const positional = [];
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--exclude') { exclude.push(args[i + 1]); i += 1; continue; }
  if (arg.startsWith('-')) continue;
  positional.push(arg);
}
const [src, destArg] = positional.slice(-2);
const dest = destArg.includes(':') ? destArg.slice(destArg.indexOf(':') + 1) : destArg;
fs.mkdirSync(dest, { recursive: true });
fs.cpSync(src, dest, { recursive: true, force: true });
if (args.includes('--delete')) {
  const walk = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const childRel = rel ? rel + '/' + entry.name : entry.name;
      if (exclude.some((pattern) => childRel === pattern || entry.name === pattern)) continue;
      const child = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(child, childRel); continue; }
      if (!fs.existsSync(path.join(src, childRel))) fs.rmSync(child, { force: true });
    }
  };
  walk(dest, '');
}
process.exit(0);
`;

const FAKE_CURL = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const url = args.find((arg) => arg.startsWith('http')) || '';
const fail = Boolean(args.find((arg) => arg.startsWith('-') && arg.includes('f')));
if (!url.endsWith('/ready')) {
  // /live and anything else: answer, so the failure diagnostics have something to print.
  process.stdout.write('000');
  process.exit(0);
}
const mode = process.env.SIM_READY || 'ok';
const counterFile = path.join(process.env.SIM_DIR, 'ready-calls');
const calls = fs.existsSync(counterFile) ? Number(fs.readFileSync(counterFile, 'utf8')) : 0;
fs.writeFileSync(counterFile, String(calls + 1));
let ok = mode === 'ok';
if (mode.startsWith('after:')) ok = calls + 1 >= Number(mode.slice('after:'.length));
if (!ok) process.exit(fail ? 22 : 0);
process.stdout.write('{"status":"ready"}');
process.exit(0);
`;

const FAKE_DOCKER = `#!/usr/bin/env node
// Stands in for docker: records every call, answers the calls the scripts make.
const fs = require('node:fs');
const args = process.argv.slice(2);
const log = (entry) => fs.appendFileSync(process.env.DOCKER_LOG, JSON.stringify(entry) + '\\n');
const env = process.env;
const fail = (message) => { if (message) process.stderr.write(message + '\\n'); process.exit(1); };

if (args[0] === 'compose') {
  let i = 1;
  while (i < args.length && args[i].startsWith('-')) {
    if (args[i] === '--env-file' || args[i] === '-f') i += 2; else i += 1;
  }
  const rest = args.slice(i);
  log(rest);
  const sub = rest[0];
  if (sub === 'version') { process.stdout.write('Docker Compose version v2.30.0\\n'); process.exit(0); }
  if (sub === 'config') process.exit(0);
  if (sub === 'build') process.exit(env.SIM_BUILD === 'fail' ? 1 : 0);
  if (sub === 'run') {
    const status = Number(env.SIM_MIGRATE || 0);
    if (status !== 0) process.stderr.write('migrator: 057_something.sql failed\\n');
    process.exit(status);
  }
  if (sub === 'up') process.exit(0);
  if (sub === 'exec') {
    if (rest.includes('psql')) process.stdout.write('057\\n');
    process.exit(0);
  }
  if (sub === 'logs') { process.stdout.write('backend log line\\n'); process.exit(0); }
  if (sub === 'ps') { process.stdout.write('huh-prod-backend running\\n'); process.exit(0); }
  process.exit(0);
}

if (args[0] === 'inspect') {
  log(args);
  const format = args[args.indexOf('-f') + 1] || '';
  const image = env.SIM_IMAGE || '';
  if (format.includes('.Config.Image')) {
    if (!image) fail('Error: No such object: huh-prod-backend');
    process.stdout.write(image + '\\n');
    process.exit(0);
  }
  if (format.includes('.State.Running')) { process.stdout.write('false\\n'); process.exit(0); }
  if (format.includes('.RestartCount')) { process.stdout.write('      huh-backend:x status=running restarts=0 health=starting\\n'); process.exit(0); }
  process.stdout.write('    /huh-prod-backend is running on huh-backend:x\\n');
  process.exit(0);
}

if (args[0] === 'kill') { log(args); process.exit(0); }

if (args[0] === 'run') {
  log(args);
  process.exit(env.SIM_CADDY === 'fail' ? 1 : 0);
}

if (args[0] === 'images') {
  log(args);
  process.stdout.write('abc123\\t2026-12-20 00:00:00 +0000\\n');
  process.stdout.write('def456\\t2026-12-19 00:00:00 +0000\\n');
  process.exit(0);
}

if (args[0] === 'image') {
  log(args);
  if (args[1] === 'inspect') process.exit(env.SIM_IMAGE_PRESENT === 'no' ? 1 : 0);
  process.exit(0);
}

if (args[0] === 'logs') {
  log(args);
  process.stdout.write('backend log line\\n');
  process.exit(0);
}

log(args);
process.exit(0);
`;

const FULL_ENV = {
  HUH_DOMAIN: 'api.huhrollout.net',
  HUH_DB_PASSWORD: 'generated-db-password',
  FIREBASE_PROJECT_ID: 'huh-2026',
  LIVEKIT_URL: 'wss://livekit.example.net',
  LIVEKIT_API_KEY: 'lk-key-1',
  LIVEKIT_API_SECRET: 'lk-secret-1',
  ADMIN_UIDS: 'admin-uid-1',
  ADMIN_API_KEY: 'generated-admin-key',
  MODERATION_PROVIDER: 'vision_safesearch',
  GOOGLE_VISION_API_KEY: 'vision-key-1',
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: '{"type":"service_account"}',
  METRICS_TOKEN: 'metrics-token-1',
  HUH_BACKUP_OFFBOX_CMD: ''
};

/**
 * A stand-in server: a temp directory that plays /opt/huh, the four fake binaries, and the
 * environment switches the stubs read.
 */
function server({ state, env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'huh-rollout-'));
  const bin = path.join(dir, 'bin');
  const remote = path.join(dir, 'remote');
  fs.mkdirSync(bin, { recursive: true });
  // The deploy directory as the server would have it after a copy: the real files, then the two
  // that only exist there.
  fs.mkdirSync(remote, { recursive: true });
  fs.cpSync(path.join(ROOT, 'deploy'), path.join(remote, 'deploy'), { recursive: true });
  const write = (name, body) => {
    fs.writeFileSync(path.join(bin, name), body, { mode: 0o755 });
  };
  write('ssh', FAKE_SSH);
  write('rsync', FAKE_RSYNC);
  write('curl', FAKE_CURL);
  write('docker', FAKE_DOCKER);
  const envFile = path.join(remote, 'deploy', '.env');
  fs.writeFileSync(envFile, Object.entries(FULL_ENV).map(([key, value]) => `${key}=${value}`).join('\n') + '\n');
  if (state) fs.writeFileSync(path.join(remote, 'deploy', '.deploy-state'), state);
  const dockerLog = path.join(dir, 'docker.log');
  fs.writeFileSync(dockerLog, '');
  // The cron install writes to /etc/cron.d/huh in production. A test must not touch the host, so the
  // script takes the path as CRON_FILE and this points it at the temporary root: the test then reads
  // the schedules back from the file the deploy actually wrote.
  const cronDir = path.join(dir, 'cron.d');
  fs.mkdirSync(cronDir, { recursive: true });
  return {
    dir,
    remote,
    dockerLog,
    envFile,
    env: {
      ...process.env,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      HUH_REMOTE_DIR: remote,
      HUH_READY_TIMEOUT: '3',
      HUH_DRAIN_TIMEOUT: '2',
      DOCKER_LOG: dockerLog,
      SIM_DIR: dir,
      HUH_CRON_FILE: path.join(cronDir, 'huh'),
      ...env
    },
    calls() {
      return fs
        .readFileSync(dockerLog, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    },
    stateFile() {
      const file = path.join(remote, 'deploy', '.deploy-state');
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    }
  };
}

const run = (script, args, options) =>
  spawnSync('bash', [path.join(ROOT, script), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: options.env,
    timeout: 60_000
  });

const indexOfCall = (calls, predicate) => calls.findIndex(predicate);
const hasCall = (calls, predicate) => calls.some(predicate);

// ---------------------------------------------------------------------------
// The happy path: build, migrate, drain, start, record.
// ---------------------------------------------------------------------------

test('a deploy builds the commit, migrates before the swap, drains, starts and records both tags', () => {
  const s = server({ state: 'CURRENT_TAG=old111\nPREVIOUS_TAG=older0\nSCHEMA_MAX_VERSION=056\n', env: { SIM_IMAGE: 'huh-backend:old111', HUH_IMAGE_TAG: 'new222' } });
  const result = run('scripts/deploy.sh', ['root@host', 'api.huhrollout.net'], { env: s.env });
  assert.equal(result.status, 0, `deploy.sh exited ${result.status}\n${result.stdout}\n${result.stderr}`);

  const calls = s.calls();
  const build = indexOfCall(calls, (c) => c[0] === 'build');
  const migrate = indexOfCall(calls, (c) => c[0] === 'run' && c.includes('migrate'));
  const caddyReload = indexOfCall(calls, (c) => c[0] === 'exec' && c.includes('reload'));
  const drain = indexOfCall(calls, (c) => c[0] === 'kill');
  const start = indexOfCall(calls, (c) => c[0] === 'up' && c.includes('backend'));
  assert.ok(build >= 0, 'nothing was built');
  assert.ok(migrate > build, 'the migrations ran before the image was built');
  assert.ok(drain > migrate, 'the old backend was drained before the migration ran');
  assert.ok(start > drain, 'the new backend was started before the old one was drained');
  assert.ok(caddyReload > 0 && caddyReload < drain, 'Caddy was reloaded after the old backend was drained');

  const state = s.stateFile();
  assert.match(state, /^CURRENT_TAG=new222$/m);
  assert.match(state, /^PREVIOUS_TAG=old111$/m);
  assert.match(state, /^SCHEMA_MAX_VERSION=057$/m);
  assert.match(result.stdout, /backend is ready at https:\/\/api\.huhrollout\.net/);

  // The schedules were installed into the path the deploy was given, and they are the three the
  // crontab example documents. This is the assertion that used to reach /etc/cron.d and fail on a
  // runner where cron is installed.
  const cron = fs.readFileSync(path.join(s.dir, 'cron.d', 'huh'), 'utf8');
  for (const schedule of ['15 3 * * *', '5 * * * *', '0 4 * * 1']) {
    assert.ok(cron.includes(schedule), `the installed crontab is missing the "${schedule}" schedule`);
  }
  assert.match(cron, /deploy\/compose\.sh exec -T backend node scripts\/reconcile\.mjs/, 'the hourly reconcile does not carry the image tag');
});

test('the deploy waits for /ready and rides out a slow start instead of failing', () => {
  const s = server({ env: { SIM_IMAGE: '', HUH_IMAGE_TAG: 'new222', SIM_READY: 'after:2', HUH_READY_TIMEOUT: '12' } });
  const result = run('scripts/deploy.sh', ['root@host', 'api.huhrollout.net'], { env: s.env });
  assert.equal(result.status, 0, `deploy.sh exited ${result.status}\n${result.stdout}\n${result.stderr}`);
  const calls = fs.readFileSync(path.join(s.dir, 'ready-calls'), 'utf8');
  assert.ok(Number(calls) >= 2, `the readiness poll ran ${calls} time(s), so the slow start was not exercised`);
});

test('the first deploy records no previous tag rather than inventing one', () => {
  const s = server({ env: { SIM_IMAGE: '', HUH_IMAGE_TAG: 'first1' } });
  const result = run('scripts/deploy.sh', ['root@host', 'api.huhrollout.net'], { env: s.env });
  assert.equal(result.status, 0, `deploy.sh exited ${result.status}\n${result.stderr}`);
  const state = s.stateFile();
  assert.match(state, /^CURRENT_TAG=first1$/m);
  assert.match(state, /^PREVIOUS_TAG=$/m);
});

test('the deploy copies the tree without deleting .env or .deploy-state', () => {
  const s = server({ state: 'CURRENT_TAG=old111\nPREVIOUS_TAG=older0\n', env: { SIM_IMAGE: 'huh-backend:old111', HUH_IMAGE_TAG: 'new222' } });
  const result = run('scripts/deploy.sh', ['root@host', 'api.huhrollout.net'], { env: s.env });
  assert.equal(result.status, 0, `deploy.sh exited ${result.status}\n${result.stderr}`);
  assert.ok(fs.existsSync(s.envFile), 'the deploy deleted deploy/.env');
  assert.match(s.stateFile(), /CURRENT_TAG=new222/);
  const script = read('scripts/deploy.sh');
  assert.match(script, /--exclude '\.deploy-state'/, 'the rsync would delete the rollback target on every deploy');
});

// ---------------------------------------------------------------------------
// A failed step stops the run, and says which one.
// ---------------------------------------------------------------------------

test('a failed migration stops the deploy before anything is swapped', () => {
  const s = server({ state: 'CURRENT_TAG=old111\nPREVIOUS_TAG=older0\n', env: { SIM_IMAGE: 'huh-backend:old111', HUH_IMAGE_TAG: 'new222', SIM_MIGRATE: '1' } });
  const result = run('scripts/deploy.sh', ['root@host', 'api.huhrollout.net'], { env: s.env });
  assert.notEqual(result.status, 0, 'a failed migration was treated as a successful deploy');
  assert.match(result.stderr + result.stdout, /migration exited 1/);
  assert.match(result.stderr + result.stdout, /the version that was serving before this script ran still is/);
  const calls = s.calls();
  assert.equal(hasCall(calls, (c) => c[0] === 'up' && c.includes('backend')), false, 'the new backend was started after a failed migration');
  assert.equal(hasCall(calls, (c) => c[0] === 'kill'), false, 'the old backend was drained after a failed migration');
  assert.match(s.stateFile(), /CURRENT_TAG=old111/, 'a failed deploy rewrote the state file');
});

test('an invalid Caddyfile stops the deploy before the build', () => {
  const s = server({ env: { SIM_IMAGE: 'huh-backend:old111', HUH_IMAGE_TAG: 'new222', SIM_CADDY: 'fail' } });
  const result = run('scripts/deploy.sh', ['root@host', 'api.huhrollout.net'], { env: s.env });
  assert.notEqual(result.status, 0, 'an invalid Caddyfile was accepted');
  assert.match(result.stderr + result.stdout, /Caddyfile is not valid/);
  const calls = s.calls();
  assert.equal(hasCall(calls, (c) => c[0] === 'build'), false, 'the image was built with a Caddyfile that cannot start');
});

test('a backend that never becomes ready fails the deploy and names the rollback', () => {
  const s = server({ state: 'CURRENT_TAG=old111\nPREVIOUS_TAG=older0\n', env: { SIM_IMAGE: 'huh-backend:old111', HUH_IMAGE_TAG: 'new222', SIM_READY: 'never' } });
  const result = run('scripts/deploy.sh', ['root@host', 'api.huhrollout.net'], { env: s.env });
  assert.notEqual(result.status, 0, 'a backend that never answered /ready was reported as a deploy');
  assert.match(result.stderr, /DEPLOY FAILED/);
  assert.match(result.stderr, /ready did not answer 200/);
  assert.match(result.stderr, /rollback\.sh root@host old111/, 'the failure did not name the command that goes back');
  assert.match(result.stderr, /what failed/);
  assert.match(s.stateFile(), /CURRENT_TAG=old111/, 'a failed deploy rewrote the state file, so the rollback target is lost');
});

test('a dirty tree is refused, because the tag would not be the code', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'huh-dirty-'));
  spawnSync('git', ['init', '-q'], { cwd: dir });
  spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  spawnSync('git', ['config', 'user.name', 'test'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'tracked.txt'), 'one\n');
  spawnSync('git', ['add', '.'], { cwd: dir });
  spawnSync('git', ['commit', '-qm', 'one'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'tracked.txt'), 'two\n');
  const s = server();
  const result = spawnSync('bash', [path.join(ROOT, 'scripts', 'deploy.sh'), 'root@host', 'api.huhrollout.net'], {
    cwd: dir,
    encoding: 'utf8',
    env: s.env,
    timeout: 60_000
  });
  assert.equal(result.status, 2, `a dirty tree was accepted\n${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /working tree is not the commit/);
});

// ---------------------------------------------------------------------------
// Rollback: one command, no build, no migration, and the state file turns around.
// ---------------------------------------------------------------------------

test('a rollback switches to the previous tag without building or migrating, and flips the state', () => {
  const s = server({ state: 'CURRENT_TAG=new222\nPREVIOUS_TAG=old111\nSCHEMA_MAX_VERSION=057\n', env: { SIM_IMAGE: 'huh-backend:new222' } });
  const result = run('scripts/rollback.sh', ['root@host'], { env: s.env });
  assert.equal(result.status, 0, `rollback.sh exited ${result.status}\n${result.stdout}\n${result.stderr}`);
  const calls = s.calls();
  const drain = indexOfCall(calls, (c) => c[0] === 'kill');
  const start = indexOfCall(calls, (c) => c[0] === 'up' && c.includes('backend'));
  assert.ok(drain >= 0 && start > drain, 'the rollback started the old version before draining the new one');
  assert.equal(hasCall(calls, (c) => c[0] === 'build'), false, 'the rollback rebuilt something');
  assert.equal(hasCall(calls, (c) => c[0] === 'run' && c.includes('migrate')), false, 'the rollback ran migrations');
  const state = s.stateFile();
  assert.match(state, /^CURRENT_TAG=old111$/m, 'the rollback did not record the version now serving');
  assert.match(state, /^PREVIOUS_TAG=new222$/m, 'the rollback cannot be reversed, because the version it came from was not recorded');
  assert.match(result.stdout, /Rolled back to huh-backend:old111/);
});

test('a rollback to a tag that is not on the machine stops before stopping anything', () => {
  const s = server({ state: 'CURRENT_TAG=new222\nPREVIOUS_TAG=gone999\n', env: { SIM_IMAGE: 'huh-backend:new222', SIM_IMAGE_PRESENT: 'no' } });
  const result = run('scripts/rollback.sh', ['root@host'], { env: s.env });
  assert.notEqual(result.status, 0, 'a rollback to a missing image was reported as done');
  assert.match(result.stdout + result.stderr, /gone999 is not on this machine/);
  const calls = s.calls();
  assert.equal(hasCall(calls, (c) => c[0] === 'kill'), false, 'the running backend was stopped for a tag that is not there');
  assert.equal(hasCall(calls, (c) => c[0] === 'up' && c.includes('backend')), false, 'something was started');
});

test('a rollback with no previous tag and none named lists what is on the machine instead of guessing', () => {
  const s = server({ state: 'CURRENT_TAG=new222\nPREVIOUS_TAG=\n', env: { SIM_IMAGE: 'huh-backend:new222' } });
  const result = run('scripts/rollback.sh', ['root@host'], { env: s.env });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /no tag to go back to/);
  assert.match(result.stderr, /abc123/, 'the failure did not list the tags that are on the machine');
});

// ---------------------------------------------------------------------------
// The files themselves: what makes the tag a version and the proxy readiness-aware.
// ---------------------------------------------------------------------------

test('the backend and the migrate service are tagged with the commit, never a floating tag', () => {
  const compose = read('deploy/docker-compose.prod.yml');
  const lines = compose.split('\n');
  for (const service of ['migrate', 'backend']) {
    const start = lines.findIndex((line) => line === `  ${service}:`);
    assert.notEqual(start, -1, `the compose has no ${service} service`);
    const block = [];
    for (const line of lines.slice(start + 1)) {
      if (line.trim() !== '' && !line.startsWith('    ')) break;
      block.push(line);
    }
    const image = block.map((line) => /^ {4}image: (.+)$/.exec(line)).find(Boolean);
    assert.ok(image, `${service} has no image:, so compose would build an untagged local image`);
    assert.match(image[1], /^huh-backend:\$\{HUH_IMAGE_TAG:\?/, `${service} runs a tag that is not the commit`);
  }
});

test('every compose call in the deploy files carries the image tag', () => {
  // The production compose names its image as ${HUH_IMAGE_TAG:?} and stops on a missing value, so a
  // `docker compose` call that does not carry the tag fails at the moment it is needed - the hourly
  // reconcile at 05:00, the nightly dump at 03:15, or an operator at 2am. Either go through
  // deploy/compose.sh, which reads the tag, or set it inline.
  for (const file of ['deploy/backup.sh', 'deploy/crontab.example', 'deploy/check-env.sh', 'scripts/deploy.sh']) {
    for (const line of read(file).split('\n')) {
      if (!/docker compose/.test(line)) continue;
      if (/^\s*#/.test(line)) continue;
      if (/HUH_IMAGE_TAG|compose\.sh|compose version|compose config/.test(line)) continue;
      assert.fail(`${file}: "${line.trim()}" calls docker compose without the image tag`);
    }
  }
});

test('the Caddyfile asks /ready before it sends anything to the backend', () => {
  const caddyfile = read('deploy/Caddyfile');
  const proxies = [...caddyfile.matchAll(/reverse_proxy backend:8080 \{([\s\S]*?)\n\t\t\}/g)];
  assert.ok(proxies.length >= 1, 'the Caddyfile no longer proxies to the backend in a block this test can read');
  for (const [, body] of proxies) {
    assert.match(body, /health_uri \/ready/, 'a proxy path does not consult /ready, so a draining backend keeps taking traffic');
  }
  assert.doesNotMatch(caddyfile, /health_uri \/live/, '/live answers before the ledger is touched');
  assert.match(caddyfile, /handle_errors/, 'the swap window answers Caddy\'s bare 502 instead of a retryable 503');
});
