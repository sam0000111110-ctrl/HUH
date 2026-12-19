// Who may write a translation.
//
// A private-chat message carries two different things a translation can be: the author's own
// translation of their own text (`translatedText`), and the translation each reader asked to see
// (`translatedTextFor`, a map keyed by reader uid). Before this, one shared field was writable by
// either participant, so the person a message was sent to could change what its author said - in the
// language the author may not read, on the copy both sides render.
//
// These are the four claims the rule makes, and the control that a reader can still use the feature.
const { initializeTestEnvironment, assertFails, assertSucceeds } = require("@firebase/rules-unit-testing");
const { doc, setDoc, updateDoc, getDoc } = require("firebase/firestore");
const { test, before, after } = require("node:test");
const fs = require("node:fs");
const assert = require("node:assert/strict");

const ALICE = "alice_123";   // the author
const BOB = "bob_456";       // the reader
const EVE = "eve_789";       // a third party, for the size bound only
const CHAT = [ALICE, BOB].sort().join("_");
const MSG = ["private_chats", CHAT, "messages", "m1"];
const WIDE = ["private_chats", "alice_123_bob_456", "messages", "m_wide"];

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
      senderId: ALICE, recipientId: BOB, participantIds: [ALICE, BOB], text: "hello", timestamp: new Date(),
    });
    // A message whose map already carries more keys than the chat has participants: the size bound is
    // the only thing standing between that document and one more write.
    await setDoc(doc(s, ...WIDE), {
      senderId: ALICE, recipientId: BOB, participantIds: [ALICE, BOB], text: "hello", timestamp: new Date(),
      translatedTextFor: { [ALICE]: "a", [BOB]: "b", [EVE]: "c" },
    });
  });
});
after(async () => {
  if (env) await env.cleanup();
});

const db = (uid) => env.authenticatedContext(uid).firestore();

test("a reader can store a translation under their own key and read it back", async () => {
  await assertSucceeds(updateDoc(doc(db(BOB), ...MSG), { ["translatedTextFor." + BOB]: "bonjour" }));
  const snap = await getDoc(doc(db(BOB), ...MSG));
  assert.equal(snap.data().translatedTextFor[BOB], "bonjour");
  // And the other side of the conversation reads the same document, including that entry.
  const asAuthor = await getDoc(doc(db(ALICE), ...MSG));
  assert.equal(asAuthor.data().translatedTextFor[BOB], "bonjour");
});

test("a reader cannot write another reader's key", async () => {
  await assertFails(updateDoc(doc(db(BOB), ...MSG), { ["translatedTextFor." + ALICE]: "rewritten" }));
});

test("a reader cannot change what the message says, in any language", async () => {
  await assertFails(updateDoc(doc(db(BOB), ...MSG), { text: "something else" }));
  await assertFails(updateDoc(doc(db(BOB), ...MSG), { translatedText: "something else" }));
});

test("the author cannot rewrite a reader's translation", async () => {
  await assertSucceeds(updateDoc(doc(db(BOB), ...MSG), { ["translatedTextFor." + BOB]: "bonjour" }));
  await assertFails(updateDoc(doc(db(ALICE), ...MSG), { ["translatedTextFor." + BOB]: "not what he read" }));
});

test("the author may still write their own translation of their own message", async () => {
  await assertSucceeds(updateDoc(doc(db(ALICE), ...MSG), { translatedText: "hello in english" }));
});

test("a translation value is bounded like the text it translates", async () => {
  await assertFails(updateDoc(doc(db(BOB), ...MSG), { ["translatedTextFor." + BOB]: "x".repeat(4001) }));
  await assertFails(updateDoc(doc(db(ALICE), ...MSG), { translatedText: "x".repeat(4001) }));
});

test("the map cannot grow past the number of participants", async () => {
  // The caller's own key, on a document that already carries three entries for a two-person chat:
  // refused by the size bound, not by the key check.
  await assertFails(updateDoc(doc(db(ALICE), ...WIDE), { ["translatedTextFor." + ALICE]: "a2" }));
});

test("a stranger cannot write any key", async () => {
  await assertFails(updateDoc(doc(db(EVE), ...MSG), { ["translatedTextFor." + EVE]: "hi" }));
});
