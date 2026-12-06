// Storage rules on the emulator: only the two participants of a chat can read its media.
const { initializeTestEnvironment, assertFails, assertSucceeds } = require("@firebase/rules-unit-testing");
const { test, before, after } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE = "alice123";
const BOB = "bob456";
const EVE = "eve789";
const CHAT = [ALICE, BOB].sort().join("_");

const [host, portStr] = (process.env.FIREBASE_STORAGE_EMULATOR_HOST || "127.0.0.1:9199").split(":");

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    storage: { rules: fs.readFileSync("./storage.rules", "utf8"), host, port: parseInt(portStr, 10) },
  });
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const s = ctx.storage();
    await s.ref(`private_chats/${CHAT}/${ALICE}/photo.jpg`).putString("x", "raw", { contentType: "image/jpeg" });
    await s.ref(`delivered_paid/${CHAT}/msg1.jpg`).putString("x", "raw", { contentType: "image/jpeg" });
    await s.ref(`paid_media/${CHAT}/${ALICE}/locked.jpg`).putString("x", "raw", { contentType: "image/jpeg" });
  });
});

after(async () => {
  if (testEnv) await testEnv.cleanup();
});

test("chat media: both participants can read, a signed-in stranger and a signed-out caller cannot", async () => {
  const path = `private_chats/${CHAT}/${ALICE}/photo.jpg`;
  await assertSucceeds(testEnv.authenticatedContext(ALICE).storage().ref(path).getMetadata());
  await assertSucceeds(testEnv.authenticatedContext(BOB).storage().ref(path).getMetadata());
  await assertFails(testEnv.authenticatedContext(EVE).storage().ref(path).getMetadata());
  await assertFails(testEnv.unauthenticatedContext().storage().ref(path).getMetadata());
});

test("delivered paid media is readable by the chat participants only, and never writable", async () => {
  const path = `delivered_paid/${CHAT}/msg1.jpg`;
  await assertSucceeds(testEnv.authenticatedContext(BOB).storage().ref(path).getMetadata());
  await assertFails(testEnv.authenticatedContext(EVE).storage().ref(path).getMetadata());
  await assertFails(
    testEnv.authenticatedContext(ALICE).storage().ref(path).putString("y", "raw", { contentType: "image/jpeg" })
  );
});

test("paid media before payment is unreadable to every client, even the seller", async () => {
  const path = `paid_media/${CHAT}/${ALICE}/locked.jpg`;
  await assertFails(testEnv.authenticatedContext(ALICE).storage().ref(path).getMetadata());
  await assertFails(testEnv.authenticatedContext(BOB).storage().ref(path).getMetadata());
});

test("a user can still upload their own chat media, and only under their own uid", async () => {
  const ok = `private_chats/${CHAT}/${BOB}/mine.jpg`;
  await assertSucceeds(
    testEnv.authenticatedContext(BOB).storage().ref(ok).putString("z", "raw", { contentType: "image/jpeg" })
  );
  const forged = `private_chats/${CHAT}/${ALICE}/forged.jpg`;
  await assertFails(
    testEnv.authenticatedContext(BOB).storage().ref(forged).putString("z", "raw", { contentType: "image/jpeg" })
  );
});
