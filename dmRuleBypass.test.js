// The DM clause is only as strong as the fields the create rule pins around it, and the sender
// writes those fields. These cases are the reader's three probes from #793, kept together because
// they share one shape: a modified client, not the app. The one that matters is the self-recipient
// injection - it handed a message to a third party whose own settings said NOBODY and PRIVATE_HIDDEN,
// because hasAll([senderId, recipientId]) is satisfied by [senderId, anybody] when the two ids are
// equal, and canReceiveDirectMessage then read the sender's own document.
const { initializeTestEnvironment, assertFails, assertSucceeds } = require("@firebase/rules-unit-testing");
const { test, before, after } = require("node:test");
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

// The DM clause covers the message create rule; the paid-media document is governed by its own rule,
// and closing that gap is separate work with its own row:
//   the paid-media document is written for a recipient who refuses messages - todo-01M9DQ2PV2AN6ZD6HRB0G3SCNT
// The other gap this case used to pin - an unpaid message carrying any mediaUri at all
// (todo-01M9DPZBE4GKCYNYV5PRCTH6F2) - is closed: a message create now refuses mediaUri outright, so
// the second half asserts the refusal, and the same message without the field still lands.
test("documented gap: the paid-media document is not gated by the DM clause, and a message no longer carries a mediaUri", async () => {
  await seed({ [SENDER]: {}, [RECIPIENT]: { directMessagePermission: "NOBODY", profileVisibility: "PUBLIC" } });
  await assertSucceeds(db(SENDER).collection("private_chats").doc(`${SENDER}_${RECIPIENT}`)
    .collection("protected").doc("p1").set({
      senderId: SENDER, recipientId: RECIPIENT, participantIds: [SENDER, RECIPIENT],
      mediaUri: "https://firebasestorage.googleapis.com/v0/b/demo-no-project/o/paid_media%2F" +
        `${SENDER}_${RECIPIENT}` + "%2F" + SENDER + "%2Fp1.jpg",
      mediaPriceCoins: 10,
    }));

  await seed({ [SENDER]: {}, [RECIPIENT]: { directMessagePermission: "EVERYONE" } });
  await assertFails(send(`${SENDER}_${RECIPIENT}`, msg({ mediaUri: "https://example.invalid/anything.jpg" })));
  await assertSucceeds(send(`${SENDER}_${RECIPIENT}`, msg()));
});
