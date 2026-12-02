import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FirebaseAdminBridge } from '../src/firebaseAdminBridge.js';

const fakeAccount = { type: 'service_account', project_id: 'huh-2026', client_email: 'x@huh-2026.iam.gserviceaccount.com', private_key: 'not-a-real-key' };

test('service account can be read from a mounted file path', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-'));
  const file = path.join(dir, 'sa.json');
  fs.writeFileSync(file, JSON.stringify(fakeAccount));
  const bridge = new FirebaseAdminBridge({ env: { FIREBASE_SERVICE_ACCOUNT_FILE: file } });
  assert.equal(bridge.isConfigured(), true);
  assert.equal(bridge._resolveProjectId(bridge._resolveServiceAccount()), 'huh-2026');
});

test('GOOGLE_APPLICATION_CREDENTIALS is also honoured, missing file means not configured', () => {
  const bridge = new FirebaseAdminBridge({ env: { GOOGLE_APPLICATION_CREDENTIALS: '/nonexistent/sa.json' } });
  assert.equal(bridge.isConfigured(), false);
});

test('inline JSON env still wins over a file', () => {
  const bridge = new FirebaseAdminBridge({ env: { FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify(fakeAccount), FIREBASE_SERVICE_ACCOUNT_FILE: '/nonexistent' } });
  assert.equal(bridge.isConfigured(), true);
});
