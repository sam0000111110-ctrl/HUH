// The two update denylists that became allowlists with the users document: calls and streams.
//
// A denylist refuses only the fields someone remembered to name. Both of these named two to four
// fields on a document that other clients read as truth, so everything else on the row was writable
// by whoever the rule let through. Each list below is derived from what the app writes, and each
// test comes in the pair that matters: the fields that must now be refused, and the payloads a real
// caller sends, which must still land.
//
// The matches document is the third one and is deliberately not here: see the note at the end of the
// file, and the pull request.
const { initializeTestEnvironment, assertFails, assertSucceeds } = require("@firebase/rules-unit-testing");
const { doc, setDoc, updateDoc, getDoc } = require("firebase/firestore");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");
const assert = require("node:assert/strict");

const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE = "alice_123";
const BOB = "bob_456";
const EVE = "eve_789";
const [host, portStr] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085").split(":");

let env;
before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: fs.readFileSync("./firestore.rules", "utf8"), host, port: parseInt(portStr, 10) },
  });
});
after(async () => {
  if (env) await env.cleanup();
});
beforeEach(async () => {
  if (env) await env.clearFirestore();
});

const db = (uid) => env.authenticatedContext(uid).firestore();
const past = () => new Date(Date.now() - 1000);

async function seed(path, data) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().doc(path).set(data);
  });
}

// --- calls ------------------------------------------------------------------

const CALL = "call_1";

// The invitation, field for field, from FirestoreCallSignalingService.kt:69-79. The caller needs a
// profile carrying the same name: the create rule pins callerName to it.
const invitation = (over = {}) => ({
  callId: CALL,
  roomName: "ayer_1on1_call_1",
  callerId: ALICE,
  callerName: "Alice",
  calleeId: BOB,
  callType: "VIDEO",
  status: "DIALING",
  updatedAt: Date.now(),
  ...over,
});

// The state update, from :96-103.
const stateUpdate = (actor, over = {}) => ({
  status: "RINGING",
  lastActorId: actor,
  updatedAt: Date.now(),
  seq: 2,
  ...over,
});

async function seedCall() {
  await seed(`users/${ALICE}`, { uid: ALICE, displayName: "Alice", profileVisibility: "PUBLIC", directMessagePermission: "EVERYONE", underageLocked: false });
  await seed(`users/${BOB}`, { uid: BOB, displayName: "Bob", profileVisibility: "PUBLIC", directMessagePermission: "EVERYONE", underageLocked: false });
  await seed(`calls/${CALL}`, invitation());
}

test("calls: the caller's invitation still lands, and so does a retry of it", async () => {
  await seed(`users/${ALICE}`, { uid: ALICE, displayName: "Alice", profileVisibility: "PUBLIC", directMessagePermission: "EVERYONE", underageLocked: false });
  await seed(`users/${BOB}`, { uid: BOB, displayName: "Bob", profileVisibility: "PUBLIC", directMessagePermission: "EVERYONE", underageLocked: false });
  await assertSucceeds(setDoc(doc(db(ALICE), "calls", CALL), invitation()));
  // The app sends the invitation with set(..., merge), so a retry is an update carrying the whole
  // create payload. Identical values make no diff, and the clock is what changes.
  await assertSucceeds(setDoc(doc(db(ALICE), "calls", CALL), invitation({ updatedAt: Date.now() }), { merge: true }));
});

test("calls: the callee's state update still lands", async () => {
  await seedCall();
  await assertSucceeds(updateDoc(doc(db(BOB), "calls", CALL), stateUpdate(BOB)));
});

test("calls: the caller's state update still lands", async () => {
  await seedCall();
  await assertSucceeds(updateDoc(doc(db(ALICE), "calls", CALL), stateUpdate(ALICE, { status: "CONNECTED" })));
});

test("calls: a retry that carries a renamed caller still lands, which the denylist also allowed", async () => {
  // callerName and callType are on the allowlist on purpose: the retry path can produce a diff on
  // them, and refusing it would refuse a caller the old rule accepted.
  await seedCall();
  await assertSucceeds(updateDoc(doc(db(ALICE), "calls", CALL), { callerName: "Alice A.", updatedAt: Date.now() }));
});

test("calls: the identity of the call cannot be rewritten by either party", async () => {
  await seedCall();
  for (const [field, value] of [
    ["callerId", EVE],
    ["calleeId", EVE],
    ["callId", "call_other"],
    ["roomName", "ayer_1on1_other"],
  ]) {
    await assertFails(updateDoc(doc(db(ALICE), "calls", CALL), { [field]: value, updatedAt: Date.now() }));
    await assertFails(updateDoc(doc(db(BOB), "calls", CALL), { [field]: value, updatedAt: Date.now() }));
  }
});

test("calls: a field nobody named is refused, which is what the denylist could not do", async () => {
  await seedCall();
  // Neither field is written by any client today; the denylist let both through, on a document the
  // callee's screen and the billing readers treat as the server's record of the call.
  for (const [field, value] of [
    ["durationSeconds", 9999],
    ["billingState", "CHARGED"],
    ["endedAtMs", 1],
    ["recordingUrl", "https://example.invalid/x.mp4"],
  ]) {
    await assertFails(updateDoc(doc(db(ALICE), "calls", CALL), { [field]: value, updatedAt: Date.now() }));
  }
});

test("calls: a stranger still cannot update the call", async () => {
  await seedCall();
  await assertFails(updateDoc(doc(db(EVE), "calls", CALL), stateUpdate(EVE)));
});

// --- streams ----------------------------------------------------------------

const STREAM = "stream_1";

// The row exactly as the backend writes it (backend/src/server.js publishStreamChatRow): all eight
// fields, so every diff below is a change to a field that really exists on the document.
const streamRow = (over = {}) => ({
  hostUid: ALICE,
  hostName: "Alice",
  title: "Live Room",
  roomName: "lk_stream_1",
  status: "LIVE",
  blockedViewerUids: [],
  startedAtMs: Date.now() - 60_000,
  updatedAtMs: Date.now() - 60_000,
  ...over,
});

const SERVER_OWNED_STREAM_FIELDS = [
  "hostUid",
  "hostName",
  "roomName",
  "status",
  "blockedViewerUids",
  "startedAtMs",
  "updatedAtMs",
];

test("streams: the host's title write still lands", async () => {
  // The one client write the repository pins (firestore.test.js), and the only field on the list.
  await seed(`streams/${STREAM}`, streamRow());
  await assertSucceeds(updateDoc(doc(db(ALICE), "streams", STREAM), { title: "Live Room 2" }));
});

test("streams: the host cannot rewrite any field the backend writes", async () => {
  await seed(`streams/${STREAM}`, streamRow());
  const attempt = {
    hostUid: BOB,
    hostName: "Not Alice",
    roomName: "lk_other",
    status: "ENDED",
    blockedViewerUids: [BOB],
    startedAtMs: 1,
    updatedAtMs: 1,
  };
  for (const field of SERVER_OWNED_STREAM_FIELDS) {
    await assertFails(updateDoc(doc(db(ALICE), "streams", STREAM), { [field]: attempt[field] }));
  }
  // And a field that does not exist on the row today is refused too, so the next one the server
  // starts writing is closed without anyone adding it here.
  await assertFails(updateDoc(doc(db(ALICE), "streams", STREAM), { viewerCount: 5000 }));
});

test("streams: a viewer cannot rewrite the row, and a non-host cannot touch the title", async () => {
  await seed(`streams/${STREAM}`, streamRow());
  await assertFails(updateDoc(doc(db(BOB), "streams", STREAM), { title: "Hijacked" }));
  await assertFails(updateDoc(doc(db(BOB), "streams", STREAM), { status: "ENDED" }));
});

test("streams: the live chat under the row still works for a viewer and for the host", async () => {
  // The legitimate caller that matters on this subtree: the app never writes the row, it writes
  // messages under it and reads blockedViewerUids off it. The message rule pins senderName to the
  // sender's own profile, so Bob needs one.
  await seed(`streams/${STREAM}`, streamRow());
  await seed(`users/${BOB}`, { uid: BOB, displayName: "Bob", profileVisibility: "PUBLIC", directMessagePermission: "EVERYONE", underageLocked: false });
  await assertSucceeds(setDoc(doc(db(BOB), "streams", STREAM, "messages", "m1"), {
    senderId: BOB,
    senderName: "Bob",
    originalText: "hello",
    timestamp: Date.now(),
  }));
  await assertSucceeds(getDoc(doc(db(BOB), "streams", STREAM)));
});

// --- matches ----------------------------------------------------------------
//
// Not converted here, and this is the note the file's header refers to: the app never writes a
// matches/{matchId} document (no Kotlin write in the tree or in the history), it reads no field off
// it, and the backend creates it only so the chat rules under it can resolve participantIds. The one
// client write the tests pin is a participant writing `note` (firestore.test.js), a placeholder whose
// point was that fields other than participantIds are writable, not that `note` is a field. There is
// therefore nothing to derive an allowlist from, and closing it means denying every client update
// rather than narrowing one. That is a decision, not a derivation, so it is not taken here.
