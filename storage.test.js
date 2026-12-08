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
const [fsHost, fsPortStr] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080").split(":");

// The upload rules now read Firestore: a chat id has to name an account the caller is actually
// connected to, and the proof is the server-written friendship row. So this file needs both
// emulators, and it seeds the friendship rows the way the backend writes them.
const NOT_FRIENDS = [ALICE, EVE].sort().join("_");

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: fs.readFileSync("./firestore.rules", "utf8"),
      host: fsHost,
      port: parseInt(fsPortStr, 10),
    },
    storage: { rules: fs.readFileSync("./storage.rules", "utf8"), host, port: parseInt(portStr, 10) },
  });
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const s = ctx.storage();
    await s.ref(`private_chats/${CHAT}/${ALICE}/photo.jpg`).putString("x", "raw", { contentType: "image/jpeg" });
    await s.ref(`delivered_paid/${CHAT}/msg1.jpg`).putString("x", "raw", { contentType: "image/jpeg" });
    await s.ref(`paid_media/${CHAT}/${ALICE}/locked.jpg`).putString("x", "raw", { contentType: "image/jpeg" });
    // Written by the backend on a friend request, in both directions; a client cannot create these.
    const db = ctx.firestore();
    await db.doc(`users/${ALICE}/friends/${BOB}`).set({ status: "ACCEPTED" });
    await db.doc(`users/${BOB}/friends/${ALICE}`).set({ status: "ACCEPTED" });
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

test("an upload to a chat id the caller invented is refused", async () => {
  // `myUid_someone` satisfies the participant check on the id alone, so this used to be a place to
  // put objects in a conversation that does not exist: no backend limiter sees it, and the bucket
  // is the only thing that grows.
  const invented = `private_chats/${ALICE}_stranger/${ALICE}/invented.jpg`;
  await assertFails(
    testEnv.authenticatedContext(ALICE).storage().ref(invented).putString("x", "raw", { contentType: "image/jpeg" })
  );
  const inventedPaid = `paid_media/${ALICE}_stranger/${ALICE}/invented.jpg`;
  await assertFails(
    testEnv.authenticatedContext(ALICE).storage().ref(inventedPaid).putString("x", "raw", { contentType: "image/jpeg" })
  );
});

test("an upload into a real chat id with someone who is not a friend is refused", async () => {
  // The id is well formed and names the caller, but there is no friendship row, so it is still not
  // a conversation the caller is in.
  const path = `private_chats/${NOT_FRIENDS}/${EVE}/nope.jpg`;
  await assertFails(
    testEnv.authenticatedContext(EVE).storage().ref(path).putString("x", "raw", { contentType: "image/jpeg" })
  );
});
