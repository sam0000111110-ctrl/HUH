// The deployment boundary, held by a test instead of by review.
//
// deploy/docker-compose.prod.yml was an allowlist of 22 variable names against the 160 the backend
// reads. Everything else was dropped at the container boundary, so a deployment that set a value in
// deploy/.env changed nothing and had no way to notice: PAID_MEDIA_ENABLED, the whole PLAY_RTDN_*
// set, APP_CHECK_MODE, ADMIN_ROLE_MAP and METRICS_TOKEN were all silently ignored, and six of them
// are written into deploy/.env.production.example with instructions to set them there.
//
// These assertions are about the files, not about a running container: they cannot prove compose
// loads the file, and they are not meant to. They prove that the pass-through exists, that nothing
// shadows it, that the log limit is on every service, and that the preflight script the deploy runs
// still checks what the app itself refuses to boot without.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateProductionEnv } from '../src/hardening.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const composePath = path.join(repoRoot, 'deploy', 'docker-compose.prod.yml');
const envExamplePath = path.join(repoRoot, 'deploy', '.env.production.example');
const deployScriptPath = path.join(repoRoot, 'scripts', 'deploy.sh');
const checkEnvPath = path.join(repoRoot, 'deploy', 'check-env.sh');
const crontabExamplePath = path.join(repoRoot, 'deploy', 'crontab.example');

const read = (p) => fs.readFileSync(p, 'utf8');

/** The lines of one compose service, up to the next key at the same depth. */
function serviceBlock(name) {
  const lines = read(composePath).split('\n');
  const start = lines.findIndex((line) => line === `  ${name}:`);
  assert.ok(start >= 0, `deploy/docker-compose.prod.yml has no ${name} service`);
  const block = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^ {2}[A-Za-z]/.test(lines[i])) break;
    block.push(lines[i]);
  }
  return block;
}

/** The keys under a service's `environment:` mapping. */
function environmentKeys(block) {
  const keys = [];
  let inside = false;
  for (const line of block) {
    if (/^ {4}environment:\s*$/.test(line)) {
      inside = true;
      continue;
    }
    if (!inside) continue;
    if (/^ {4}[^ ]/.test(line)) break; // the next sibling key of the service
    const match = /^ {6}([A-Z][A-Z0-9_]*):/.exec(line);
    if (match) keys.push(match[1]);
  }
  return keys;
}

/** Keys the backend source reads from the environment, as `env.NAME` or `process.env.NAME`. */
function variablesTheBackendReads() {
  const dir = path.join(repoRoot, 'backend', 'src');
  const found = new Set();
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.name.endsWith('.js')) continue;
      const text = read(full);
      for (const match of text.matchAll(/\benv\.([A-Z][A-Z0-9_]+)/g)) found.add(match[1]);
      for (const match of text.matchAll(/process\.env\.([A-Z][A-Z0-9_]+)/g)) found.add(match[1]);
    }
  };
  walk(dir);
  return found;
}

test('the backend service passes deploy/.env through, so a value set there reaches the process', () => {
  const block = serviceBlock('backend');
  const envFileAt = block.findIndex((line) => /^ {4}env_file:\s*$/.test(line));
  assert.ok(envFileAt >= 0, 'the backend service has no env_file: a variable set in deploy/.env is dropped');
  assert.ok(
    block.slice(envFileAt + 1, envFileAt + 3).some((line) => /^\s+- \.env\s*$/.test(line)),
    'env_file does not list .env'
  );
});

// A name listed under `environment:` wins over `env_file:`. That is how the production gate stays on
// (ALLOW_DEV_AUTH, NODE_ENV) - and also how a feature flag could be pinned off while .env says on.
// These must come from .env only.
const MUST_COME_FROM_ENV_FILE = [
  'PAID_MEDIA_ENABLED',
  'PAID_MEDIA_TAKEDOWN_REFUND_ENABLED',
  'PLAY_RTDN_SECRET',
  'PLAY_RTDN_AUTH',
  'PLAY_RTDN_OIDC_AUDIENCE',
  'PLAY_RTDN_OIDC_EMAIL',
  'APP_CHECK_MODE',
  'APP_CHECK_MONEY_MODE',
  'MIN_SUPPORTED_VERSION_CODE',
  'PUBLIC_SHARE_BASE_URL',
  'AUTH_REVOKE_ON_LOGOUT',
  'ALERT_WEBHOOK_URL',
  'ADMIN_ROLE_MAP',
  'METRICS_TOKEN',
  'METRICS_PUBLIC',
  'FIREBASE_STORAGE_BUCKET',
  'CHAT_MEDIA_MODERATION_ENABLED',
  'HUH_BACKUP_OFFBOX_CMD'
];

test('no environment: entry shadows a variable that has to come from deploy/.env', () => {
  const shadowed = environmentKeys(serviceBlock('backend'))
    .filter((key) => MUST_COME_FROM_ENV_FILE.includes(key));
  assert.deepEqual(shadowed, [], `these are pinned in environment: and can never be changed from .env: ${shadowed.join(', ')}`);
});

test('the values the deployment forces are still forced', () => {
  const keys = environmentKeys(serviceBlock('backend'));
  for (const key of ['NODE_ENV', 'PORT', 'DATABASE_URL', 'PG_SSL', 'TRUST_PROXY', 'TRUST_PROXY_HOPS', 'ALLOW_DEV_AUTH']) {
    assert.ok(keys.includes(key), `${key} is no longer set by the compose file, so .env decides it`);
  }
  const block = serviceBlock('backend').join('\n');
  assert.match(block, /^\s+NODE_ENV: production$/m);
  assert.match(block, /^\s+ALLOW_DEV_AUTH: "false"$/m, 'production must never allow the dev auth shortcut');
});

test('every service caps its log, so a full disk cannot stop the database', () => {
  for (const service of ['db', 'migrate', 'backend', 'caddy']) {
    const block = serviceBlock(service).join('\n');
    assert.match(block, /^\s+logging:\s*$/m, `${service} has no logging block: docker json-file grows without limit`);
    assert.match(block, /max-size:/, `${service} has no log size cap`);
    assert.match(block, /max-file:/, `${service} has no log file cap`);
  }
});

// The preflight is only worth running if it checks the same list the app exits on. Deriving the list
// from validateProductionEnv means the two cannot drift apart in silence.
test('deploy/check-env.sh requires every variable validateProductionEnv refuses to boot without', () => {
  const problems = validateProductionEnv({ NODE_ENV: 'production' });
  const required = problems
    .map((problem) => /^([A-Z][A-Z0-9_]+) is required in production$/.exec(problem))
    .filter(Boolean)
    .map((match) => match[1]);
  assert.ok(required.length >= 5, `expected the production gate to name its required variables, got: ${problems.join(' | ')}`);
  const script = read(checkEnvPath);
  // A required variable is satisfied one of two ways: the preflight asks for it, or the compose file
  // builds it from something the preflight does ask for. DATABASE_URL is the second case: the compose
  // assembles it from HUH_DB_PASSWORD and the service name, so nobody types it into .env.
  const composed = environmentKeys(serviceBlock('backend'));
  for (const key of required) {
    assert.ok(
      script.includes(key) || composed.includes(key),
      `nothing supplies ${key}: the backend refuses to start without it, and neither deploy/check-env.sh checks it nor does the compose file set it`
    );
  }
  // And the moderation rule, which is a key rather than a name.
  assert.ok(script.includes('MODERATION_PROVIDER'), 'deploy/check-env.sh does not check MODERATION_PROVIDER');
  assert.ok(script.includes('heuristic_local'), 'deploy/check-env.sh does not know the keyword-only opt-out');
});

// The other direction of the agreement. The test above catches a value the app needs and the script
// forgets; this catches a value the compose refuses to start without and the script forgets, which is
// how the first deploy used to end: one interpolation error, one variable at a time.
test('every value the compose refuses to start without is one the preflight asks for', () => {
  const markers = [...read(composePath).matchAll(/^\s+[A-Za-z_]+: "?\$\{([A-Z][A-Z0-9_]*):\?/gm)].map((match) => match[1]);
  assert.ok(markers.length >= 7, `expected the compose to mark its required values, found: ${markers.join(', ') || 'none'}`);
  const script = read(checkEnvPath);
  for (const key of markers) {
    assert.ok(
      script.includes(key),
      `deploy/docker-compose.prod.yml requires ${key} but deploy/check-env.sh does not check it, so the deploy stops at a compose interpolation error instead of listing every missing value`
    );
  }
});

test('the deploy script checks the environment before it builds, and installs the schedules', () => {
  const script = read(deployScriptPath);
  const checkAt = script.indexOf('check-env.sh');
  const upAt = script.indexOf('up -d');
  assert.ok(checkAt > 0, 'scripts/deploy.sh never runs deploy/check-env.sh');
  assert.ok(upAt > 0 && checkAt < upAt, 'the environment check must run before the stack is started');
  // The validation goes through deploy/compose.sh, which is what carries the image tag the compose
  // file now demands. Both halves are checked: the deploy asks for the validation, and the wrapper
  // is the thing that names the project file and its env file.
  assert.ok(script.includes('compose.sh config -q'), 'the compose file is not validated before it is used');
  const wrapper = read(path.join(repoRoot, 'deploy', 'compose.sh'));
  assert.ok(
    wrapper.includes('compose --env-file .env -f docker-compose.prod.yml'),
    'deploy/compose.sh does not name the production compose file and its env file'
  );
  assert.ok(script.includes('/etc/cron.d/huh'), 'scripts/deploy.sh does not install the backup schedules');
  assert.ok(script.includes('HUH_BACKUP_OFFBOX_CMD'), 'scripts/deploy.sh never mentions the off-box copy, so its absence stays silent');
});

test('every schedule the deploy installs is one the crontab example documents', () => {
  const script = read(deployScriptPath);
  const example = read(crontabExamplePath);
  for (const schedule of ['15 3 * * *', '5 * * * *', '0 4 * * 1']) {
    assert.ok(example.includes(schedule), `deploy/crontab.example no longer documents the "${schedule}" schedule`);
    assert.ok(script.includes(schedule), `scripts/deploy.sh does not install the "${schedule}" schedule`);
  }
});

test('the template documents the knobs the review found dropped', () => {
  const example = read(envExamplePath);
  for (const key of ['METRICS_TOKEN', 'HUH_BACKUP_OFFBOX_CMD', 'PAID_MEDIA_ENABLED', 'PLAY_RTDN_SECRET']) {
    assert.ok(new RegExp(`^${key}=`, 'm').test(example), `deploy/.env.production.example does not mention ${key}`);
  }
});

// A guard on the guard: the scan the compose test relies on has to actually see the variables, or
// every assertion above passes for the wrong reason.
test('the scan finds the variables the backend reads', () => {
  const read_ = variablesTheBackendReads();
  for (const key of ['DATABASE_URL', 'LIVEKIT_URL', 'PAID_MEDIA_ENABLED', 'METRICS_TOKEN']) {
    assert.ok(read_.has(key), `the source scan did not find ${key}; the assertions above would be vacuous`);
  }
  assert.ok(read_.size > 100, `the scan found only ${read_.size} variables, which is too few to be the real set`);
});
