// The deploy path, checked where it broke.
//
// Four defects in the way this project ships itself, found by audit pass 9 on 12 December 2026, each
// one proved by running the code. They have nothing in common except that nothing had looked at the
// deploy path before, so the cases live together here:
//
//   1. deploy/backup.sh deleted every valid dump larger than 2MB. `gunzip -c | head -c 2000000 |
//      grep -q` makes grep exit at the first match, head exit after 2MB, and gunzip die of SIGPIPE
//      with 141; under `set -o pipefail` the leading `!` read that 141 as "the dump looks empty", so
//      the script removed the dump and exited 1. The nightly run kept no backups at all.
//   2. deploy/docker-compose.prod.yml and scripts/deploy.sh produced an .env that
//      backend/src/hardening.js:143-151 refuses: no moderation provider reached the container, so
//      the documented deploy path exited 1 at boot with a message that reads like a Caddy problem.
//   3. /live answers 200 before the ledger or the call store is touched, and both the image
//      healthcheck and scripts/deploy.sh waited on it, so a dead database was a healthy container.
//   4. TRUST_PROXY was not set in the compose that actually deploys, so every request carried the
//      Caddy container IP and the whole platform shared one rate-limit bucket of 120 a minute.
//
// The deploy files are read rather than restated: a compose that stops forwarding a variable, a
// deploy script that stops writing one, or a healthcheck that goes back to /live fails here instead
// of on the server.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { validateProductionEnv, getClientIp } from '../../backend/src/hardening.js';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const COMPOSE = 'deploy/docker-compose.prod.yml';

// ---------------------------------------------------------------------------
// Reading the production compose the way docker compose reads it.
// ---------------------------------------------------------------------------

/**
 * Resolve one `KEY: value` from a service's environment block. The three forms this compose uses are
 * `${VAR:?message}` (required), `${VAR:-default}` (defaulted) and a plain string that may embed
 * `${VAR}`. A required variable with nothing in the environment throws the compose file's own
 * message, which is what `docker compose up` does.
 */
function resolveComposeValue(raw, env) {
  // YAML quoting comes off first: a value with a colon-space in its required-variable message has to
  // be quoted for the file to parse, and the interpolation below is the same either way.
  const value = raw.trim().replace(/^["'](.*)["']$/, '$1');
  const required = /^\$\{([A-Za-z_][A-Za-z0-9_]*):\?(.*)\}$/.exec(value);
  if (required) {
    const [, name, message] = required;
    const provided = String(env[name] ?? '').trim();
    if (!provided) throw new Error(`compose refuses to start: ${message.trim()}`);
    return provided;
  }
  const defaulted = /^\$\{([A-Za-z_][A-Za-z0-9_]*):-(.*)\}$/.exec(value);
  if (defaulted) {
    const [, name, fallback] = defaulted;
    return String(env[name] ?? '').trim() || fallback;
  }
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => String(env[name] ?? ''));
}

/** The environment a compose service would be started with, given the values from deploy/.env. */
function serviceEnvironment(service, env) {
  const lines = read(COMPOSE).split('\n');
  const start = lines.findIndex((line) => line.trim() === `${service}:` && /^ {2}\S/.test(line));
  assert.notEqual(start, -1, `${COMPOSE} has no ${service} service`);
  const block = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() !== '' && /^ {0,2}\S/.test(line)) break;
    block.push(line);
  }
  const envStart = block.findIndex((line) => /^ {4}environment:\s*$/.test(line));
  assert.notEqual(envStart, -1, `the ${service} service in ${COMPOSE} has no environment block`);
  const out = {};
  for (const line of block.slice(envStart + 1)) {
    if (line.trim() === '' || /^\s*#/.test(line)) continue;
    const entry = /^ {6}([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line);
    if (!entry) {
      if (/^ {0,5}\S/.test(line)) break;
      continue;
    }
    out[entry[1]] = resolveComposeValue(entry[2], env);
  }
  return out;
}

/**
 * The .env that scripts/deploy.sh writes on the server on its first run, read out of the script
 * itself. The shell variables it interpolates stand in for what the script generates there.
 */
function generatedEnvFromDeployScript() {
  const script = read('scripts/deploy.sh');
  const heredoc = /cat > "\$ENV_FILE" <<ENVEOF\n([\s\S]*?)\nENVEOF/.exec(script);
  assert.ok(heredoc, 'scripts/deploy.sh no longer writes .env in a block this test can read');
  const generated = { $DOMAIN: 'api.example.com', $DB_PASSWORD: 'generated-db-password', $ADMIN_KEY: 'generated-admin-key' };
  const env = {};
  for (const line of heredoc[1].split('\n')) {
    const entry = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (!entry) continue;
    env[entry[1]] = entry[2].replace(/\$[A-Z_]+/g, (name) => generated[name] ?? '');
  }
  return env;
}

/**
 * What the operator fills into that .env before the stack can start: the blanks the deploy script
 * leaves and the docs tell Sam to complete, plus a moderation provider, which he supplies.
 */
const OPERATOR_FILLS = {
  LIVEKIT_URL: 'wss://livekit.example.net',
  LIVEKIT_API_KEY: 'lk-key-1',
  LIVEKIT_API_SECRET: 'lk-secret-1',
  ADMIN_UIDS: 'admin-uid-1',
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: '{"type":"service_account","project_id":"huh-2026"}',
  MODERATION_PROVIDER: 'vision_safesearch',
  GOOGLE_VISION_API_KEY: 'vision-key-1'
};

const filledDeployEnv = () => ({ ...generatedEnvFromDeployScript(), ...OPERATOR_FILLS });

// ---------------------------------------------------------------------------
// 1. A valid dump larger than the probe must survive, and an empty one must not.
// ---------------------------------------------------------------------------

const fakeDocker = (body) => `#!/usr/bin/env bash
set -euo pipefail
for arg in "$@"; do
  if [ "$arg" = "pg_dump" ]; then
${body}
    exit 0
  fi
done
exit 0
`;

// 120,000 rows is roughly 6MB of SQL, which is the size the audit used to watch the old check
// delete a good dump: anything past 2MB of decompressed output made gunzip die of SIGPIPE.
const BIG_DUMP = `    printf -- '--\\n-- PostgreSQL database dump\\n--\\n\\n'
    printf 'SET statement_timeout = 0;\\n'
    printf 'CREATE TABLE public.ledger_entries (id text);\\n'
    awk 'BEGIN { for (i = 1; i <= 120000; i++) printf "INSERT INTO public.ledger_entries (id) VALUES (\\047row-%06d\\047);\\n", i }'`;

function runBackup(dockerBody) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'huh-backup-'));
  const bin = path.join(dir, 'bin');
  const backups = path.join(dir, 'backups');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'docker'), fakeDocker(dockerBody), { mode: 0o755 });
  const result = spawnSync('bash', [path.join(ROOT, 'deploy', 'backup.sh')], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      HUH_BACKUP_DIR: backups,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`
    }
  });
  const kept = fs.existsSync(backups)
    ? fs.readdirSync(backups).filter((name) => name.endsWith('.sql.gz'))
    : [];
  return { result, kept: kept.map((name) => path.join(backups, name)) };
}

test('deploy/backup.sh keeps a valid dump larger than 2MB', () => {
  const { result, kept } = runBackup(BIG_DUMP);
  assert.equal(result.status, 0, `backup.sh exited ${result.status}\n${result.stderr}`);
  assert.doesNotMatch(result.stderr, /backup looks empty/);
  assert.equal(kept.length, 1, 'the dump the script just wrote is gone');
  const decompressed = zlib.gunzipSync(fs.readFileSync(kept[0])).length;
  assert.ok(
    decompressed > 2_000_000,
    `this case only means something above the 2MB probe and the dump is ${decompressed} bytes`
  );
});

test('deploy/backup.sh still refuses a dump with nothing in it', () => {
  const { result, kept } = runBackup('    true');
  assert.notEqual(result.status, 0, 'an empty dump was accepted as a backup');
  assert.match(result.stderr, /backup looks empty/);
  assert.deepEqual(kept, [], 'an empty dump was left on disk as if it were a backup');
});

// ---------------------------------------------------------------------------
// 2. The documented deploy path boots: the .env it writes passes the production gate.
// ---------------------------------------------------------------------------

test('the production compose boots with the .env scripts/deploy.sh writes once filled in', () => {
  const composeEnv = serviceEnvironment('backend', filledDeployEnv());
  assert.equal(composeEnv.NODE_ENV, 'production');
  assert.deepEqual(validateProductionEnv(composeEnv), []);
});

test('the compose refuses to start without a moderation provider rather than picking one', () => {
  const env = filledDeployEnv();
  delete env.MODERATION_PROVIDER;
  assert.throws(() => serviceEnvironment('backend', env), /MODERATION_PROVIDER/);
});

test('a moderation key set in .env reaches the container', () => {
  const env = { ...filledDeployEnv(), GOOGLE_VISION_API_KEY: 'vision-key-9' };
  assert.equal(serviceEnvironment('backend', env).GOOGLE_VISION_API_KEY, 'vision-key-9');
});

// ---------------------------------------------------------------------------
// 3. The healthcheck and the deploy wait ask the readiness question.
// ---------------------------------------------------------------------------

test('the image healthcheck asks /ready, not /live', () => {
  const dockerfile = read('backend/Dockerfile');
  const healthcheck = /HEALTHCHECK[\s\S]*?CMD\s+([^\n]*)/.exec(dockerfile);
  assert.ok(healthcheck, 'backend/Dockerfile has no HEALTHCHECK CMD');
  const url = /http:\/\/[^\s"'/]+\/([a-z]+)/.exec(healthcheck[1]);
  assert.ok(url, `the healthcheck command carries no http path: ${healthcheck[1].trim()}`);
  assert.equal(url[1], 'ready', '/live answers before the ledger is touched, so a dead database is a healthy container');
});

test('scripts/deploy.sh waits on /ready, not /live', () => {
  const script = read('scripts/deploy.sh');
  const waits = [...script.matchAll(/curl -fsS --max-time 5 "https:\/\/\$DOMAIN\/([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(waits, ['ready']);
  // /live may still be *asked*, as one line of the failure diagnostics: "the process answers, so the
  // problem is behind it". What it must never be is a gate, so no failing (`-f`) request may go
  // there - a 200 from /live says nothing about the ledger, which is the defect this test was
  // written for.
  const liveRequests = [...script.matchAll(/curl ([^"\n]*)"https:\/\/\$DOMAIN\/live"/g)].map((m) => m[1]);
  for (const flags of liveRequests) {
    assert.doesNotMatch(flags, /(^|\s)-[a-zA-Z]*f/, `deploy.sh gates on /live: curl ${flags.trim()} /live`);
  }
});

// ---------------------------------------------------------------------------
// 4. The backend sees the caller, not the proxy.
// ---------------------------------------------------------------------------

test('the compose sets TRUST_PROXY so each caller keeps its own rate-limit bucket', () => {
  const composeEnv = serviceEnvironment('backend', filledDeployEnv());
  assert.equal(composeEnv.TRUST_PROXY, 'true');
  // Caddy replaces the header with the address it saw, so what arrives is one entry. A client that
  // sends its own X-Forwarded-For has it dropped: the forged entry is on the left and the hop count
  // is read from the right.
  const request = (client, forged = '') => ({
    headers: { 'x-forwarded-for': `${forged}${client}` },
    socket: { remoteAddress: '172.18.0.5' }
  });
  assert.equal(getClientIp(request('198.51.100.9'), composeEnv), '198.51.100.9');
  assert.equal(getClientIp(request('198.51.100.9', '10.0.0.1, '), composeEnv), '198.51.100.9');
  assert.notEqual(
    getClientIp(request('198.51.100.10'), composeEnv),
    getClientIp(request('198.51.100.11'), composeEnv),
    'two callers share one bucket'
  );
});
