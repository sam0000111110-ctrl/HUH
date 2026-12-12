const { initializeTestEnvironment, assertFails, assertSucceeds } = require("@firebase/rules-unit-testing");
const { doc, setDoc, getDoc, updateDoc, deleteDoc, collection, query, orderBy, limitToLast, getDocs, where, serverTimestamp } = require("firebase/firestore");
const fs = require("node:fs");

let env;
const ALICE = "alice_123", BOB = "bob_456", CAROL = "carol_789";

function db(uid) { return env.authenticatedContext(uid).firestore(); }
async function seed(fn) { await env.withSecurityRulesDisabled(async (ctx) => { await fn(ctx.firestore()); }); }
const results = [];
async function check(label, expect, fn) {
  let ok = false, err = "";
  try { await fn(); ok = true; } catch (e) { ok = false; err = String(e.code || e.message || e).slice(0, 120); }
  const pass = (ok === expect);
  results.push({ label, expect: expect ? "ALLOW" : "DENY", got: ok ? "ALLOW" : "DENY", verdict: pass ? "as-expected" : "SURPRISE", err });
}

(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-no-project",
    firestore: { rules: fs.readFileSync("./firestore.rules", "utf8"), host: "127.0.0.1", port: 8085 },
  });
  await env.clearFirestore();

  // seed: alice+bob have a chat, both have profiles
  await seed(async (s) => {
    // Shaped like a document both creation paths write: the age-verification rule fails closed on a
    // missing underageLocked, so a seed without it is an account that cannot apply at all.
    await setDoc(doc(s, "users", ALICE), { uid: ALICE, displayName: "Alice", profileVisibility: "PUBLIC", underageLocked: false });
    await setDoc(doc(s, "users", BOB), { uid: BOB, displayName: "Bob", profileVisibility: "PUBLIC", underageLocked: false });
    await setDoc(doc(s, "users", CAROL), { uid: CAROL, displayName: "Carol", profileVisibility: "PUBLIC", underageLocked: false });
    await setDoc(doc(s, "users", ALICE, "friends", BOB), {
      friendUid: BOB, displayName: "Bob", status: "ACCEPTED", lastMessage: "تم قبول الصداقة الآن", updatedAt: new Date()
    });
    await setDoc(doc(s, "users", BOB, "friends", ALICE), {
      friendUid: ALICE, displayName: "Alice", status: "ACCEPTED", lastMessage: "تم قبول الصداقة الآن", updatedAt: new Date()
    });
    await setDoc(doc(s, "private_chats", [ALICE, BOB].sort().join("_"), "messages", "m1"), {
      senderId: ALICE, recipientId: BOB, participantIds: [ALICE, BOB], text: "hi", timestamp: new Date(),
    });
    await setDoc(doc(s, "streams", "s1"), { hostUid: ALICE, title: "Live", status: "LIVE" });
    await setDoc(doc(s, "users", ALICE, "activity", "a1"), { kind: "ONLINE", at: new Date() });
  });

  const chatId = [ALICE, BOB].sort().join("_");

  await check("stranger get a message in a chat they are not in", false, () =>
    getDoc(doc(db(CAROL), "private_chats", chatId, "messages", "m1")));
  await check("participant get their own message doc", true, () =>
    getDoc(doc(db(ALICE), "private_chats", chatId, "messages", "m1")));
  // The rule reads participantIds, so a query can only be proven against it if the query names that
  // field. The unfiltered shape stays refused on purpose: it is the shape that shipped a thread
  // nobody could open, and this row is what would catch a client that dropped the filter again.
  await check("participant LISTEN query on own thread (orderBy timestamp, limitToLast, no filter) - the old shape", false, () =>
    getDocs(query(collection(db(ALICE), "private_chats", chatId, "messages"), orderBy("timestamp"), limitToLast(200))));
  await check("participant LISTEN query on own thread (whereArrayContains participantIds, orderBy timestamp) - what the app does", true, () =>
    getDocs(query(
      collection(db(ALICE), "private_chats", chatId, "messages"),
      where("participantIds", "array-contains", ALICE),
      orderBy("timestamp"),
      limitToLast(200)
    )));
  // The pairing rule: the chat id has to be the two uids in the message, so a stranger cannot file
  // one into another pair's conversation.
  await check("stranger writes a message into ALICE_BOB chatId, listing themself + alice", false, () =>
    setDoc(doc(db(CAROL), "private_chats", chatId, "messages", "inject1"), {
      senderId: CAROL, recipientId: ALICE, participantIds: [CAROL, ALICE], text: "injected", timestamp: new Date(),
    }));
  // Nothing to read: the write above is refused, so the injection does not exist.
  await check("alice can read the injected message inside her thread with bob", false, () =>
    getDoc(doc(db(ALICE), "private_chats", chatId, "messages", "inject1")));
  await check("bob (the other half of the thread) cannot read it", false, () =>
    getDoc(doc(db(BOB), "private_chats", chatId, "messages", "inject1")));
  // The paid-media payload carries the same pairing check, so this is refused too.
  await check("stranger writes a protected/paid doc into ALICE_BOB chatId", false, () =>
    setDoc(doc(db(CAROL), "private_chats", chatId, "protected", "p1"), {
      senderId: CAROL, recipientId: ALICE, participantIds: [CAROL, ALICE], mediaUri: "x", mediaPriceCoins: 10,
    }));

  await check("stranger get a PUBLIC profile", true, () => getDoc(doc(db(CAROL), "users", ALICE)));
  await check("stranger list users with no filter", false, () => getDocs(collection(db(CAROL), "users")));
  await check("stranger list users filtered to PUBLIC", true, () =>
    getDocs(query(collection(db(CAROL), "users"), where("profileVisibility", "==", "PUBLIC"))));
  await check("owner sets vipActive on own profile", false, () =>
    updateDoc(doc(db(CAROL), "users", CAROL), { vipActive: true, updatedAt: serverTimestamp() }));
  await check("owner sets broadcastLevel on own profile", false, () =>
    updateDoc(doc(db(CAROL), "users", CAROL), { broadcastLevel: 9, updatedAt: serverTimestamp() }));
  await check("owner sets isAdmin on own profile", false, () =>
    updateDoc(doc(db(CAROL), "users", CAROL), { isAdmin: true, updatedAt: new Date() }));
  await check("owner changes profileVisibility", true, () =>
    updateDoc(doc(db(CAROL), "users", CAROL), { profileVisibility: "PRIVATE_HIDDEN", updatedAt: new Date() }));
  // The stream row is written by the backend; a client create is refused.
  await check("non-host creates a stream doc naming themself host", false, () =>
    setDoc(doc(db(CAROL), "streams", "s_carol"), { hostUid: CAROL, title: "Carol live", status: "LIVE" }));
  // Flipped: a call now needs the callee's users document, a callerName that matches the caller's own
  // profile, and no block in either direction. This row has none of them, so it is refused.
  await check("stranger creates a call doc ringing bob", false, () =>
    setDoc(doc(db(CAROL), "calls", "c1"), { callerId: CAROL, calleeId: BOB, callType: "AUDIO", roomName: "room_x", status: "DIALING" }));
  await check("callee's ring listener query (calleeId==me, status==DIALING)", true, () =>
    getDocs(query(collection(db(BOB), "calls"), where("calleeId", "==", BOB), where("status", "==", "DIALING"))));
  // The preview line is the one field the owner writes: private messages go client to Firestore, so
  // the server cannot fill it in and the row would say "friendship accepted" forever without this.
  await check("owner updates the preview on their own friends doc (lastMessage + server timestamp)", true, () =>
    updateDoc(doc(db(ALICE), "users", ALICE, "friends", BOB), { lastMessage: "hi", updatedAt: serverTimestamp() }));
  await check("owner writes the preview with a timestamp it chose itself", false, () =>
    setDoc(doc(db(ALICE), "users", ALICE, "friends", BOB), { lastMessage: "hi", updatedAt: new Date() }, { merge: true }));
  // A real change to status is refused. (Re-writing the value it already holds is a no-op, which
  // diff().affectedKeys() reports as unchanged, and nothing can be forged that way.)
  await check("owner flips status on their own friends doc", false, () =>
    updateDoc(doc(db(ALICE), "users", ALICE, "friends", BOB), { status: "BLOCKED", lastMessage: "hi", updatedAt: serverTimestamp() }));
  await check("owner writes the other party's friends copy", false, () =>
    updateDoc(doc(db(ALICE), "users", BOB, "friends", ALICE), { lastMessage: "hi", updatedAt: serverTimestamp() }));
  await check("reporter updates their own report (escalationFailed)", false, () =>
    setDoc(doc(db(ALICE), "reports", "r1"), { reporterId: ALICE, status: "PENDING_REVIEW", reason: "x" }).then(() =>
      updateDoc(doc(db(ALICE), "reports", "r1"), { escalationFailed: true })));
  await check("age_verifications: ageYears 18 with a dob of a 9-year-old", true, () =>
    setDoc(doc(db(CAROL), "age_verifications", CAROL), {
      userId: CAROL, status: "PENDING_REVIEW", dob: "2017-01-01", ageYears: 18,
      acceptedTermsAt: new Date(), acceptedPrivacyAt: new Date(), submittedAt: new Date(),
    }));
  // A payout request is created by the server, which owns the reserve, the hold and the balance.
  await check("payout_requests: 999,999,999 coins with no balance", false, () =>
    setDoc(doc(db(CAROL), "payout_requests", "pr1"), {
      userId: CAROL, status: "PENDING_ADMIN_REVIEW", coinsRequested: 999999999, createdAt: new Date(),
    }));
  await check("stream chat: senderLevel spoofed without the claim", false, () =>
    setDoc(doc(db(CAROL), "streams", "s1", "messages", "sm1"), {
      senderId: CAROL, senderName: "Carol", originalText: "hi", senderLevel: 99, timestamp: new Date(),
    }));
  // Flipped: a users document cannot be deleted by anyone. The server anonymises it in place through
  // the Admin SDK, and an admin-only delete would reopen the hole for that uid.
  await check("owner deletes own users doc", false, () => deleteDoc(doc(db(CAROL), "users", CAROL)));
  // Flipped: with the profile gone there is no name to post under, and the escape that let a missing
  // document through is what made this work.
  await check("after deleting it, carol posts a stream message under alice's name", false, () =>
    setDoc(doc(db(CAROL), "streams", "s1", "messages", "sm2"), {
      senderId: CAROL, senderName: "Alice", originalText: "I am alice", timestamp: new Date(),
    }));

  // Badges are public on purpose; activity is not. Nothing writes it yet, so this row is what keeps
  // the day something does from turning it into a public presence feed by accident.
  await check("stranger reads another user's activity", false, () =>
    getDoc(doc(db(CAROL), "users", ALICE, "activity", "a1")));
  await check("owner reads their own activity", true, () =>
    getDoc(doc(db(ALICE), "users", ALICE, "activity", "a1")));

  // participantIds is the read authorization for every message and the sender writes it, so its
  // shape is pinned to the sender and the recipient. This row is the one that matters: a sender who
  // adds a third party to their own message hands that party the whole chat.
  await check("sender adds a third party to their own message", false, () =>
    setDoc(doc(db(ALICE), "private_chats", chatId, "messages", "m_third"), {
      senderId: ALICE, recipientId: BOB, participantIds: [ALICE, BOB, CAROL], text: "hi", timestamp: new Date()
    }));

  // A ban has to reach a listener that is already open. The server writes accessRevokedAtMs on the
  // user document; the rules compare it with the token's own auth_time, so a token minted before the
  // revocation is refused on its next snapshot even inside an open query. The rules can refuse the
  // read; closing the listener is the client's half.
  const revokedAtMs = Date.now();
  await seed(async (s) => {
    await setDoc(doc(s, "users", ALICE), {
      uid: ALICE, displayName: "Alice", profileVisibility: "PUBLIC", accessRevokedAtMs: revokedAtMs
    }, { merge: true });
  });
  const staleAuthTime = Math.floor(revokedAtMs / 1000) - 60;
  const freshAuthTime = Math.floor(revokedAtMs / 1000) + 60;
  const threadQuery = (uid, claims) => query(
    collection(env.authenticatedContext(uid, claims).firestore(), "private_chats", chatId, "messages"),
    where("participantIds", "array-contains", uid),
    orderBy("timestamp"),
    limitToLast(200)
  );
  await check("a token minted before the ban reads the thread after it", false, () =>
    getDocs(threadQuery(ALICE, { auth_time: staleAuthTime })));
  await check("a token minted after the ban reads the thread", true, () =>
    getDocs(threadQuery(ALICE, { auth_time: freshAuthTime })));

  const surprises = results.filter((r) => r.verdict === "SURPRISE");
  for (const r of results) console.log(`${r.verdict.padEnd(11)} ${r.label}  [expected ${r.expect}, got ${r.got}${r.err ? " | " + r.err : ""}]`);
  console.log(`\n${results.length} checks, ${surprises.length} surprises`);
  await env.cleanup();
  process.exit(0);
})().catch((e) => { console.error("HARNESS FAILURE", e); process.exit(1); });
