import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPostgresSsl, decodePem, postgresSslWarning } from '../src/postgresSsl.js';

// A PEM that arrived as a real newline, and the same one escaped for a .env file.
const PEM = ['-----BEGIN CERTIFICATE-----', 'MIIB', '-----END CERTIFICATE-----'].join('\n');
const PEM_ESCAPED = ['-----BEGIN CERTIFICATE-----', 'MIIB', '-----END CERTIFICATE-----'].join('\\n');

test('TLS stays off unless PG_SSL is true', () => {
  assert.equal(buildPostgresSsl({}), undefined);
  assert.equal(buildPostgresSsl({ PG_SSL: 'false', PG_SSL_CA: PEM }), undefined);
});

test('PG_SSL=true verifies the certificate by default', () => {
  assert.deepEqual(buildPostgresSsl({ PG_SSL: 'true' }), { rejectUnauthorized: true });
});

test('PG_SSL_CA pins the provider CA', () => {
  const ssl = buildPostgresSsl({ PG_SSL: 'true', PG_SSL_CA: PEM });
  assert.equal(ssl.rejectUnauthorized, true);
  assert.equal(ssl.ca, PEM);
});

test('an escaped or base64 CA is decoded', () => {
  assert.equal(decodePem(PEM_ESCAPED), PEM);
  assert.equal(decodePem(Buffer.from(PEM, 'utf8').toString('base64')), PEM);
  assert.equal(decodePem('not a certificate'), null);
  assert.equal(decodePem(''), null);
});

test('the insecure opt-out is honoured outside production and warned about', () => {
  const env = { PG_SSL: 'true', PG_SSL_REJECT_UNAUTHORIZED: 'false' };
  assert.equal(buildPostgresSsl(env).rejectUnauthorized, false);
  assert.match(postgresSslWarning(env), /not verified/);
});

test('the insecure opt-out is refused in production unless it is explicitly allowed', () => {
  const env = { NODE_ENV: 'production', PG_SSL: 'true', PG_SSL_REJECT_UNAUTHORIZED: 'false' };
  assert.equal(buildPostgresSsl(env).rejectUnauthorized, true);
  const allowed = { ...env, PG_SSL_ALLOW_INSECURE: 'true' };
  assert.equal(buildPostgresSsl(allowed).rejectUnauthorized, false);
});

test('a verified connection produces no warning', () => {
  assert.equal(postgresSslWarning({ PG_SSL: 'true' }), null);
  assert.equal(postgresSslWarning({}), null);
});
