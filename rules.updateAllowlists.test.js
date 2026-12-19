// The three update denylists that became allowlists after the users document: calls, streams and
// matches.
//
// A denylist refuses only the fields someone remembered to name. Calls and streams named two to four
// fields on documents that other clients read as truth, so everything else on the row was writable by
// whoever the rule let through. Each list below is derived from what the app writes, and each test
// comes in the pair that matters: the fields that must now be refused, and the payloads a real caller
// sends, which must still land.
//
// Matches is the third and is refused in full rather than narrowed: nothing in the tree or the
// history writes a match document from a client and nothing reads a field off it, so there was no
// list to derive. Sam's decision, logged for a one-word reversal: the match row is server-owned in
// full.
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

const MATCH = "match_pi";

// The row exactly as the backend creates it (backend/src/routes/match.js): the pairing writes it so
// the chat rules under it can resolve participantIds.
const matchRow = (over = {}) => ({
  matchId: MATCH,
  participantIds: [ALICE, BOB],
  chatType: "VIDEO",
  createdAt: past(),
  createdBy: "server",
  ...over,
});

test("matches: a participant cannot add themselves or anyone else to participantIds", async () => {
  // The subject this row exists for: the chat rules under it resolve participation from
  // participantIds, so adding a uid there is a way into a chat somebody was never paired into.
  await seed(`matches/${MATCH}`, matchRow());
  await assertFails(updateDoc(doc(db(ALICE), "matches", MATCH), {
    participantIds: [ALICE, BOB, EVE],
  }));
});

test("matches: no client writes any field on the row, staff included", async () => {
  await seed(`matches/${MATCH}`, matchRow());
  // A field that is not the lock, a field the server owns, and a field that does not exist yet: all
  // refused, which is what "server-owned in full" means. The old denylist allowed the first two.
  for (const [field, value] of [
    ["note", "ok"],
    ["status", "ENDED"],
    ["chatType", "AUDIO"],
    ["participantIds", [ALICE, BOB, EVE]],
    ["viewerCount", 10],
  ]) {
    await assertFails(updateDoc(doc(db(ALICE), "matches", MATCH), { [field]: value }));
  }
  await assertFails(updateDoc(doc(db(EVE), "matches", MATCH), { note: "x" }));
  // Staff went through the backend before this and still does: the Admin SDK bypasses these rules,
  // and a staff client writing Firestore directly is not a path that exists.
  const staff = env.authenticatedContext("admin_001", { adminRole: "MODERATION_ADMIN" }).firestore();
  await assertFails(updateDoc(doc(staff, "matches", MATCH), { note: "staff" }));
});

test("matches: the row still does its job, which is being read and carrying the chat", async () => {
  // Without this half, a rule that refused everything for any reason would pass the two above.
  await seed(`matches/${MATCH}`, matchRow());
  await assertSucceeds(getDoc(doc(db(ALICE), "matches", MATCH)));
  await assertFails(getDoc(doc(db(EVE), "matches", MATCH)));
  await assertSucceeds(setDoc(doc(db(ALICE), "matches", MATCH, "messages", "mp1"), {
    senderId: ALICE,
    senderName: "Alice",
    text: "hi",
    timestamp: Date.now(),
  }));
});

// --- the profile's own name -------------------------------------------------
//
// The create rule has always capped displayName at 80 characters; the update path had no cap at all,
// so a save could put a name of any size on a document every signed-in user can read and every screen
// that shows the person renders. The number is the one the app applies to its own saves
// (FirestoreChatService.updateUserProfileFields takes .take(80)), so a name a client can write is a
// name every client can draw.

test("profile: a save may set a name up to the cap and no further", async () => {
  await seed(`users/${ALICE}`, { uid: ALICE, displayName: "Alice", profileVisibility: "PUBLIC", underageLocked: false });
  const save = (displayName) => updateDoc(doc(db(ALICE), "users", ALICE), { displayName, updatedAt: new Date() });
  await assertSucceeds(save("a".repeat(80)));
  await assertFails(save("a".repeat(81)));
  // The case the cap exists for: a name big enough to cost every client that draws it. 100 KB
  // rather than 1 MB because Firestore refuses a single field over 1 MB before any rule sees it,
  // and a rule that is never reached proves nothing.
  await assertFails(save("a".repeat(100 * 1024)));
  // And the cap applies only to the field it names: an ordinary save still lands.
  await assertSucceeds(updateDoc(doc(db(ALICE), "users", ALICE), { bio: "hi", updatedAt: new Date() }));
});

test("profile: staff renaming somebody else is held to the same cap", async () => {
  await seed(`users/${ALICE}`, { uid: ALICE, displayName: "Alice", profileVisibility: "PUBLIC", underageLocked: false });
  const staff = env.authenticatedContext("admin_001", { adminRole: "SUPER_ADMIN" }).firestore();
  await assertFails(updateDoc(doc(staff, "users", ALICE), { displayName: "a".repeat(81) }));
  await assertSucceeds(updateDoc(doc(staff, "users", ALICE), { displayName: "Alice A." }));
});
