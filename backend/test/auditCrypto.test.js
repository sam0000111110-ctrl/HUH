import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

import { encryptSensitiveField, decryptSensitiveField, isEncryptedEnvelope } from '../src/cryptoFields.js';
import { buildPostgresSsl } from '../src/postgresSsl.js';

test('bank field encryption: round trip, tamper detection, and a typed value that mimics the prefix', () => {
  const key = crypto.randomBytes(32);
  const enc = encryptSensitiveField('SA4420000001234567891234', key);
  assert.ok(isEncryptedEnvelope(enc));
  assert.equal(decryptSensitiveField(enc, key), 'SA4420000001234567891234');
  assert.equal(encryptSensitiveField(enc, key), enc, 'an existing envelope is not encrypted twice');
  // A flipped ciphertext byte must fail authentication.
  const parts = enc.split(':');
  const bad = Buffer.from(parts[4], 'base64');
  bad[0] ^= 1;
  assert.throws(() => decryptSensitiveField([...parts.slice(0, 4), bad.toString('base64')].join(':'), key));
  // A truncated tag must be refused, not accepted.
  const shortTag = Buffer.from(parts[3], 'base64').subarray(0, 4).toString('base64');
  assert.throws(() => decryptSensitiveField([...parts.slice(0, 3), shortTag, parts[4]].join(':'), key), /Malformed/);
  // A user-typed value that only starts with the prefix is still encrypted like any other value.
  const mimic = 'enc:v1:abc:def:ghi';
  assert.equal(isEncryptedEnvelope(mimic), false);
  const stored = encryptSensitiveField(mimic, key);
  assert.notEqual(stored, mimic);
  assert.equal(decryptSensitiveField(stored, key), mimic);
});

test('postgres TLS: verified unless explicitly opted out', () => {
  assert.equal(buildPostgresSsl({ PG_SSL: 'true' }).rejectUnauthorized, true);
  assert.equal(buildPostgresSsl({}), undefined);
});
