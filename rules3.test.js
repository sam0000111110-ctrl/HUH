// The message update rule is an allowlist now, and this is the case that forced it.
//
// The old rule named the fields a client could not change. Every server-owned field added later
// was therefore writable by a participant the moment it existed, and three had already slipped
// through: a buyer clearing unlockRevoked re-rendered a refunded image, a buyer setting deleted
// turned a refund into an automatic payout, and deliveredStage let a buyer claim a staged reveal
// they had not paid for. The first three checks below are those three fields; the next three are
// the controls the denylist did cover, and the last two are the documents the server owns.
const { initializeTestEnvironment, assertFails, assertSucceeds } = require("@firebase/rules-unit-testing");
const { doc, setDoc, updateDoc } = require("firebase/firestore");
const { test, before, after } = require("node:test");
const fs = require("node:fs");

const ALICE = "alice_123";
const BOB = "bob_456";
const CHAT = [ALICE, BOB].sort().join("_");
const MSG = ["private_chats", CHAT, "messages", "m1"];
const LOCKED = ["private_chats", CHAT, "messages", "m2"];

let env;
before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-no-project",
    firestore: { rules: fs.readFileSync("./firestore.rules", "utf8"), host: "127.0.0.1", port: 8085 },
  });
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (c) => {
    const s = c.firestore();
    await setDoc(doc(s, "users", ALICE), { uid: ALICE, displayName: "Alice", profileVisibility: "PUBLIC" });
    await setDoc(doc(s, "users", BOB), { uid: BOB, displayName: "Bob", profileVisibility: "PUBLIC" });
    await setDoc(doc(s, ...MSG), {
      senderId: ALICE, recipientId: BOB, participantIds: [ALICE, BOB], text: "x",
      timestamp: new Date(),
      mediaUri: "https://firebasestorage.googleapis.com/v0/b/x/o/delivered_paid%2Fc%2Fm1.jpg?alt=media&token=t",
      mediaPriceCoins: 100, hasPaidMedia: true, isUnlocked: true, unlockRevoked: true,
    });
    await setDoc(doc(s, ...LOCKED), {
      senderId: ALICE, recipientId: BOB, participantIds: [ALICE, BOB], text: "x",
      timestamp: new Date(), mediaPriceCoins: 100, hasPaidMedia: true, isUnlocked: false,
    });
  });
});

after(async () => {
  if (env) await env.cleanup();
});

const db = (uid) => env.authenticatedContext(uid).firestore();

test("a buyer cannot clear unlockRevoked on a refunded paid message", async () => {
  await assertFails(updateDoc(doc(db(BOB), ...MSG), { unlockRevoked: false }));
});

test("a buyer cannot set deleted to turn a refund into an automatic payout", async () => {
  await assertFails(updateDoc(doc(db(BOB), ...MSG), { deleted: true }));
});

test("a buyer cannot claim a delivered stage", async () => {
  await assertFails(updateDoc(doc(db(BOB), ...MSG), { deliveredStage: 4 }));
});

test("the fields the old rule did name are still refused", async () => {
  await assertFails(updateDoc(doc(db(BOB), ...LOCKED), { isUnlocked: true }));
  await assertFails(updateDoc(doc(db(BOB), ...MSG), { mediaUri: "https://evil/x.jpg" }));
  await assertFails(updateDoc(doc(db(ALICE), ...MSG), { mediaRemovedByModeration: false }));
  await assertFails(updateDoc(doc(db(BOB), ...MSG), { hasPaidMedia: false }));
});

test("a translation is written by its own side: the author's field, or the reader's own key", async () => {
  await assertFails(updateDoc(doc(db(BOB), ...MSG), { translatedText: "bonjour" }));
  await assertSucceeds(updateDoc(doc(db(ALICE), ...MSG), { translatedText: "bonjour" }));
  await assertSucceeds(updateDoc(doc(db(BOB), ...MSG), { ["translatedTextFor." + BOB]: "bonjour" }));
  await assertFails(updateDoc(doc(db(BOB), ...MSG), { ["translatedTextFor." + ALICE]: "bonjour" }));
});

test("the server-only documents refuse client writes", async () => {
  await assertFails(setDoc(doc(db(BOB), "private_chats", CHAT, "unlocks", `m1_${BOB}`), { buyerUid: BOB, undeliveredCoins: 999 }));
  await assertFails(setDoc(doc(db(ALICE), "private_chats", CHAT, "media_cleared", "m1"), { cleared: true, verdict: "CLEAN" }));
});
