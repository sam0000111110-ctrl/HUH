// The DM clause is only as strong as the fields the create rule pins around it, and the sender
// writes those fields. These cases are the reader's three probes from #793, kept together because
// they share one shape: a modified client, not the app. The one that matters is the self-recipient
// injection - it handed a message to a third party whose own settings said NOBODY and PRIVATE_HIDDEN,
// because hasAll([senderId, recipientId]) is satisfied by [senderId, anybody] when the two ids are
// equal, and canReceiveDirectMessage then read the sender's own document.
const { initializeTestEnvironment, assertFails, assertSucceeds } = require("@firebase/rules-unit-testing");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

let testEnv;
const [host, portStr] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085").split(":");

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: process.env.GCP_PROJECT || "demo-no-project",
    firestore: { rules: fs.readFileSync("./firestore.rules", "utf8"), host, port: parseInt(portStr, 10) },
  });
});
after(async () => { await testEnv.cleanup(); });

const SENDER = "sender_1", RECIPIENT = "recipient_1", VICTIM = "victim_1";
const now = () => new Date(Date.now() - 1000).getTime();

async function seed(users, friends = []) {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (const [uid, fields] of Object.entries(users)) {
      await db.collection("users").doc(uid).set({ uid, displayName: uid, underageLocked: false, ...fields });
    }
    for (const [owner, other, status] of friends) {
      await db.collection("users").doc(owner).collection("friends").doc(other).set({ uid: other, status });
    }
  });
}

const msg = (over = {}) => ({
  senderId: SENDER, recipientId: RECIPIENT, participantIds: [SENDER, RECIPIENT],
  text: "hello", timestamp: now(), ...over,
});
const db = (uid, claims) => testEnv.authenticatedContext(uid, claims).firestore();
const send = (chatId, payload) =>
  db(SENDER).collection("private_chats").doc(chatId).collection("messages").doc("m1").set(payload);

test("controls: EVERYONE lands, NOBODY and a hidden profile refuse", async () => {
  await seed({ [SENDER]: {}, [RECIPIENT]: { directMessagePermission: "EVERYONE", profileVisibility: "PUBLIC" } });
  await assertSucceeds(send(`${SENDER}_${RECIPIENT}`, msg()));

  await seed({ [SENDER]: {}, [RECIPIENT]: { directMessagePermission: "NOBODY", profileVisibility: "PUBLIC" } });
  await assertFails(send(`${SENDER}_${RECIPIENT}`, msg()));

  await seed({ [SENDER]: {}, [RECIPIENT]: { directMessagePermission: "EVERYONE", profileVisibility: "PRIVATE_HIDDEN" } });
  await assertFails(send(`${SENDER}_${RECIPIENT}`, msg()));
});

test("a sender cannot forge the friendship the rule reads", async () => {
  await seed({ [SENDER]: {}, [RECIPIENT]: { directMessagePermission: "FRIENDS_ONLY", profileVisibility: "PUBLIC" } });
  await assertFails(db(SENDER).collection("users").doc(RECIPIENT).collection("friends").doc(SENDER)
    .set({ uid: SENDER, status: "ACCEPTED" }));
  await assertFails(send(`${SENDER}_${RECIPIENT}`, msg()));
});

test("a message into a chat id that pairs two other people is refused", async () => {
  await seed({ [SENDER]: {}, [RECIPIENT]: { directMessagePermission: "EVERYONE" }, [VICTIM]: {} });
  await assertFails(send(`${RECIPIENT}_${VICTIM}`, msg()));
});

// Before the fix this write succeeded and the third party could then read the message, because
// participantIds is the read authorization. Now the pair is pinned and the self-recipient shape is
// refused outright, so there is nothing for the victim to read.
test("a message naming the sender as its own recipient, with a third party in participantIds, is refused", async () => {
  await seed({
    [SENDER]: { directMessagePermission: "EVERYONE" },
    [VICTIM]: { directMessagePermission: "NOBODY", profileVisibility: "PRIVATE_HIDDEN" }
  });
  const chatId = `${SENDER}_${SENDER}`;
  const payload = msg({ recipientId: SENDER, participantIds: [SENDER, VICTIM], text: "you cannot block this" });
  await assertFails(send(chatId, payload));
  await assertFails(db(VICTIM).collection("private_chats").doc(chatId).collection("messages").doc("m1").get());
});

test("an ordinary message between two people still lands", async () => {
  await seed({ [SENDER]: {}, [RECIPIENT]: { directMessagePermission: "EVERYONE", profileVisibility: "PUBLIC" } });
  await assertSucceeds(send(`${SENDER}_${RECIPIENT}`, msg({ text: "hello" })));
});

test("the modified client's other shapes are all refused", async () => {
  await seed({
    [SENDER]: {},
    [RECIPIENT]: { directMessagePermission: "EVERYONE", profileVisibility: "PUBLIC" },
    [VICTIM]: { directMessagePermission: "EVERYONE" }
  });
  const chat = `${SENDER}_${RECIPIENT}`;
  // a parent chat document, which no rule allows anyone to write
  await assertFails(db(SENDER).collection("private_chats").doc(chat).set({ participantIds: [SENDER, RECIPIENT], recipientId: RECIPIENT }));
  // a message claiming to be from someone else
  await assertFails(db(SENDER).collection("private_chats").doc(chat).collection("messages").doc("m1").set(msg({ senderId: VICTIM })));
  // a third party smuggled into participantIds
  await assertFails(db(SENDER).collection("private_chats").doc(chat).collection("messages").doc("m2").set(msg({ participantIds: [SENDER, RECIPIENT, VICTIM] })));
  // a paid payload claiming another seller
  await assertFails(db(SENDER).collection("private_chats").doc(chat).collection("protected").doc("p1").set({
    senderId: VICTIM, recipientId: RECIPIENT, participantIds: [VICTIM, RECIPIENT], mediaUri: "x", mediaPriceCoins: 5,
  }));
});

// The DM clause now covers the paid-media document as well as the message, and this is the case
// that holds it: sendPrivateMessage writes the payload first and the message second, so with the
// clause only on the message a refused message left its payload stored for a recipient who will
// never receive anything. The assertion is the document, read back with the rules off, not the
// client's error: an error alone says the write failed, not that nothing was stored.
// The other gap this case used to pin - an unpaid message carrying any mediaUri at all
// (todo-01M9DPZBE4GKCYNYV5PRCTH6F2) - is closed: a message create now refuses mediaUri outright, so
// the last part asserts the refusal, and the same message without the field still lands.
test("a refused message leaves no paid-media document behind, and an accepted one still writes its payload", async () => {
  const chat = `${SENDER}_${RECIPIENT}`;
  const sendAt = (id, payload) =>
    db(SENDER).collection("private_chats").doc(chat).collection("messages").doc(id).set(payload);
  const protectedDoc = (id) => db(SENDER).collection("private_chats").doc(chat).collection("protected").doc(id);
  const payload = (id) => ({
    senderId: SENDER, recipientId: RECIPIENT, participantIds: [SENDER, RECIPIENT],
    mediaUri: "https://firebasestorage.googleapis.com/v0/b/demo-no-project/o/paid_media%2F" +
      chat + "%2F" + SENDER + "%2F" + id + ".jpg",
    mediaPriceCoins: 10,
  });

  // The recipient refuses this sender. The writes go in the app's order, payload first.
  await seed({ [SENDER]: {}, [RECIPIENT]: { directMessagePermission: "NOBODY", profileVisibility: "PUBLIC" } });
  let payloadRefused = false;
  try { await protectedDoc("p1").set(payload("p1")); } catch { payloadRefused = true; }
  let messageRefused = false;
  try { await sendAt("m1", msg({ hasPaidMedia: true, mediaPriceCoins: 10 })); } catch { messageRefused = true; }
  assert.strictEqual(messageRefused, true, "the message create must be refused for a recipient who refuses this sender");
  // The point of the case: the document itself is absent, read back with the rules off. The read
  // is written into a closure because withSecurityRulesDisabled resolves to void, not to the
  // callback's value - returning it would make this assertion pass on undefined.
  let stored = true;
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const snap = await ctx.firestore().collection("private_chats").doc(chat).collection("protected").doc("p1").get();
    stored = snap.exists;
  });
  assert.strictEqual(stored, false, "a refused message must leave no protected payload document");
  assert.strictEqual(payloadRefused, true, "the payload write must be refused for a recipient who refuses this sender");

  // The case that must not break when the write is gated: an accepted message still stores its
  // payload, and the recipient still reads the message.
  await seed({ [SENDER]: {}, [RECIPIENT]: { directMessagePermission: "EVERYONE", profileVisibility: "PUBLIC" } });
  await assertSucceeds(protectedDoc("p2").set(payload("p2")));
  await assertSucceeds(sendAt("m1", msg({ hasPaidMedia: true, mediaPriceCoins: 10 })));
  const delivered = await db(RECIPIENT).collection("private_chats").doc(chat).collection("messages").doc("m1").get();
  assert.strictEqual(delivered.exists, true, "the recipient must still read an accepted message");

  await assertFails(sendAt("m2", msg({ mediaUri: "https://example.invalid/anything.jpg" })));
  await assertSucceeds(sendAt("m3", msg()));
});

// The permission clause is one of the four things the payload rule now reads, and it is not the
// only one a refused message needs: the message create also refuses a shape it can never accept, and
// a payload stored for one of those is the same orphan. Each case below is a shape the message rule
// refuses at firestore.rules:364-365 or a field it types, asserted the same way - the document is
// read back with the rules off and has to be absent.
test("the shapes a message create refuses leave no payload either", async () => {
  const chat = `${SENDER}_${RECIPIENT}`;
  await seed({ [SENDER]: {}, [RECIPIENT]: { directMessagePermission: "EVERYONE", profileVisibility: "PUBLIC" } });

  const attempt = async (label, docId, payloadOver, chatId = chat) => {
    let landed = false;
    try {
      await db(SENDER).collection("private_chats").doc(chatId).collection("protected").doc(docId).set({
        senderId: SENDER, recipientId: RECIPIENT, participantIds: [SENDER, RECIPIENT],
        mediaUri: "https://firebasestorage.googleapis.com/v0/b/demo-no-project/o/paid_media%2F" +
          chatId + "%2F" + SENDER + "%2F" + docId + ".jpg",
        mediaPriceCoins: 10, ...payloadOver,
      });
      landed = true;
    } catch { /* refused, which is the point of the case */ }
    let stored = true;
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const snap = await ctx.firestore().collection("private_chats").doc(chatId).collection("protected").doc(docId).get();
      stored = snap.exists;
    });
    assert.strictEqual(landed, false, `${label}: the payload write must be refused`);
    assert.strictEqual(stored, false, `${label}: no protected payload document may be stored`);
  };

  // The list does not name the recipient the document names: the pair is not this payload's
  // conversation. This is the shape that isolates `recipientId in participantIds`, and the message
  // create refuses it too, through hasAll.
  await attempt("recipient not in participantIds", "x1", { participantIds: [SENDER, SENDER] });
  // A third person in participantIds, which is the read authorization for every message: the message
  // create refuses it, so the payload may not be stored for it either.
  await attempt("third participant", "x2", { participantIds: [SENDER, RECIPIENT, VICTIM] });
  // A self-chat: the message create refuses senderId == recipientId outright, and the payload used to
  // land for it.
  await attempt("self-chat", "x3", { recipientId: SENDER, participantIds: [SENDER, SENDER] }, `${SENDER}_${SENDER}`);
  // A recipientId that is not a string, refused before any lookup could be made with it.
  await attempt("non-string recipient", "x4", { recipientId: 12345, participantIds: [SENDER, 12345] });
});


// The delivery-failure count is the server's record: the unlock route writes it with the admin SDK
// after a charged stage could not be delivered, and this document has no update rule at all, so
// after creation no client write reaches those fields. The create is the sender's, though, and a
// client-writable field on a server-owned document is the shape the message rule already refuses for
// deliveredStage and unlockedAt. Only the sender can read this document, so a forged count misleads
// nobody but them - it is refused anyway, because "harmless in this instance" is not a property that
// survives the next reader of the rule.
test("a paid payload cannot be created carrying the server's delivery-failure fields", async () => {
  const chat = `${SENDER}_${RECIPIENT}`;
  const protectedDoc = (id) => db(SENDER).collection("private_chats").doc(chat).collection("protected").doc(id);
  const payload = (id, over = {}) => ({
    senderId: SENDER, recipientId: RECIPIENT, participantIds: [SENDER, RECIPIENT],
    mediaUri: "https://firebasestorage.googleapis.com/v0/b/demo-no-project/o/paid_media%2F" +
      chat + "%2F" + SENDER + "%2F" + id + ".jpg",
    mediaPriceCoins: 10,
    ...over,
  });
  await seed({ [SENDER]: {}, [RECIPIENT]: { directMessagePermission: "EVERYONE", profileVisibility: "PUBLIC" } });
  await assertFails(protectedDoc("p1").set(payload("p1", { deliveryFailureCount: 0 })));
  await assertFails(protectedDoc("p2").set(payload("p2", { lastDeliveryFailureAtMs: 1 })));
  // And the payload the app actually sends, without them, still lands.
  await assertSucceeds(protectedDoc("p3").set(payload("p3")));
});
