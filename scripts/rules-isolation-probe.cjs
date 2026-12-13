const assert = require('node:assert/strict');
const { initializeTestEnvironment } = require('@firebase/rules-unit-testing');

async function main(mode) {
  assert.ok(['seed', 'check'].includes(mode), 'expected seed or check');
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-no-project');
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:8085');
  assert.equal(process.env.FIREBASE_STORAGE_EMULATOR_HOST, '127.0.0.1:9199');
  const env = await initializeTestEnvironment({
    projectId: 'demo-no-project',
    firestore: { host: '127.0.0.1', port: 8085 },
    storage: { host: '127.0.0.1', port: 9199 },
  });
  try {
    await env.withSecurityRulesDisabled(async (context) => {
      const doc = context.firestore().doc('ci_isolation/sentinel/children/nested');
      const object = context.storage().ref('ci_isolation/deep/prefix/sentinel.txt');
      if (mode === 'seed') {
        await doc.set({ fixture: true });
        await object.putString('isolation fixture', 'raw');
        // A seed must really land; otherwise the absence check proves nothing.
        assert.equal((await doc.get({ source: 'server' })).exists, true, 'Firestore sentinel was created');
        assert.equal((await object.getMetadata()).size, 17, 'nested Storage sentinel was created');
      } else {
        const [firestore, storage] = await Promise.allSettled([
          doc.get({ source: 'server' }), object.getMetadata(),
        ]);
        const missingDocument = firestore.status === 'fulfilled' && !firestore.value.exists;
        const missingObject = storage.status === 'rejected' && storage.reason.code === 'storage/object-not-found';
        assert.ok(missingDocument && missingObject,
          `emulator isolation failed: Firestore sentinel absent=${missingDocument}, Storage sentinel absent=${missingObject}`);
        console.log('Isolation verified: the preceding process wrote fixtures, both are now absent.');
      }
    });
  } finally {
    await env.cleanup();
  }
}

main(process.argv[2]).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
