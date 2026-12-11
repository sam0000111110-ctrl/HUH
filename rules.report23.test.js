// The two report-23 behaviours main does not already pin, as tests. Run inside the emulator.
//
// The probe had four. Two are not here, and not because they were never written:
//
//   - "a client cannot create a match, and a participant can still read a server-written one" is
//     pinned by firestore.test.js, "Matches and streams enforce participant and host ownership
//     boundaries" - it seeds the match the way the server writes it, asserts the client create is
//     refused and a non-participant read is refused, and shows participant access by writing into it.
//   - "a message naming a third party is refused, and the third party cannot read it" is pinned by
//     dmRuleBypass.test.js:101 (the three-name message is refused) and :81 (the victim's read by path
//     is refused), with the collection-group shape at firestore.test.js:1185-1197.
//
// A second copy of a test drifts from the first and then gets believed over it, so they were removed
// rather than duplicated. What is left is the part nothing else covers: the admin half and the owner
// write of the activity feed, and the open listener that a revocation has to reach.
const assert = require("node:assert/strict");
const { initializeTestEnvironment, assertFails, assertSucceeds } = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const A = "alice_1", C = "carol_3", ADMIN = "admin_9";

before(async () => {
  const rules = fs.readFileSync("firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules, host: "127.0.0.1", port: 8085 } });
});
after(async () => { if (testEnv) await testEnv.cleanup(); });
beforeEach(async () => { if (testEnv) await testEnv.clearFirestore(); });

const seed = (docs) => testEnv.withSecurityRulesDisabled(async (ctx) => {
  const db = ctx.firestore();
  for (const [path, data] of Object.entries(docs)) await db.doc(path).set(data);
});

test("1. users/{uid}/activity is the owner and an admin, nobody else", async () => {
  await seed({ [`users/${A}`]: { uid: A, displayName: "A" }, [`users/${C}`]: { uid: C, displayName: "C" } });
  await seed({ [`users/${A}/activity/a1`]: { at: Date.now(), kind: "OPEN" } });
  const aDb = testEnv.authenticatedContext(A).firestore();
  const cDb = testEnv.authenticatedContext(C).firestore();
  // Staff is a token claim and nothing else: `isStaff()` stopped reading `isAdmin` off the caller's
  // own document, so seeding that field would assert nothing. The branch taken here is the `adminRole`
  // one, which accepts the three platform roles - SUPER_ADMIN, FINANCE_ADMIN, MODERATION_ADMIN - and
  // not AGENCY_MANAGER, which read any user's activity feed through the same predicate until the staff
  // split. The two legacy claim forms (`admin: true`, `role: "admin"`) are minted beside the role
  // rather than instead of it, at firebaseAdminBridge.js:667-671, and this test pins that the claim
  // form works at all.
  const adminDb = testEnv.authenticatedContext(ADMIN, { adminRole: "SUPER_ADMIN" }).firestore();
  await assertSucceeds(aDb.collection("users").doc(A).collection("activity").doc("a1").get());
  await assertSucceeds(aDb.collection("users").doc(A).collection("activity").doc("a2").set({ at: Date.now(), kind: "X" }));
  await assertFails(cDb.collection("users").doc(A).collection("activity").doc("a1").get());
  await assertFails(cDb.collection("users").doc(A).collection("activity").get());
  await assertSucceeds(adminDb.collection("users").doc(A).collection("activity").doc("a1").get());
});

// Opens a listener on the user document with an old token, then writes a revocation mark the way the
// server does, and reports what the listener saw and what a read says afterwards.
async function listenerAfterRevocation(reason) {
  const oldAuthTime = Math.floor(Date.now() / 1000) - 100;
  await seed({ [`users/${A}`]: { uid: A, displayName: "A" } });
  const aDb = testEnv.authenticatedContext(A, { auth_time: oldAuthTime }).firestore();
  const events = [];
  const unsub = aDb.collection("users").doc(A).onSnapshot(
    (snap) => events.push({ kind: "next", exists: snap.exists }),
    (err) => events.push({ kind: "error", code: String(err.code || err.message) })
  );
  await new Promise((r) => setTimeout(r, 600));
  await seed({ [`users/${A}`]: { uid: A, displayName: "A", accessRevokedAtMs: Date.now() - 50_000, accessRevokedReason: reason } });
  await new Promise((r) => setTimeout(r, 1200));
  try { unsub(); } catch {}
  const afterError = await aDb.collection("users").doc(A).get().then(() => null).catch((e) => String(e.code || e.message));
  return { events, afterError };
}

test("2. an open listener's next snapshot is permission-denied after a ban, a suspension and a deletion, and a fresh token still reads", async () => {
  for (const reason of ["BANNED", "SUSPENDED", "DELETED"]) {
    const seen = await listenerAfterRevocation(reason);
    assert.deepEqual(
      seen.events.map((e) => e.kind),
      ["next", "error"],
      `${reason}: the listener should see the seeded document once and then fail, got ${JSON.stringify(seen.events)}`
    );
    assert.equal(seen.events[0].exists, true, `${reason}: the first snapshot should be the document that exists`);
    assert.match(seen.events[1].code, /permission-denied/, `${reason}: the listener's error should be permission-denied, got ${seen.events[1].code}`);
    assert.match(String(seen.afterError), /permission-denied/, `${reason}: a read after the revocation should be refused, got ${seen.afterError}`);
  }

  // A token minted after the revocation reads: the mark is compared with the token's own auth_time, so
  // a fresh sign-in is not locked out by a ban that was later lifted. This is the half that would go
  // unnoticed if the guard only checked that the field exists.
  await seed({ [`users/${A}`]: { uid: A, displayName: "A", accessRevokedAtMs: Date.now() - 50_000, accessRevokedReason: "BANNED" } });
  const freshDb = testEnv.authenticatedContext(A, { auth_time: Math.floor(Date.now() / 1000) }).firestore();
  await assertSucceeds(freshDb.collection("users").doc(A).get());

  // Re-activation clears the field, and the old token reads again.
  await seed({ [`users/${A}`]: { uid: A, displayName: "A" } });
  const oldDb = testEnv.authenticatedContext(A, { auth_time: Math.floor(Date.now() / 1000) - 100 }).firestore();
  await assertSucceeds(oldDb.collection("users").doc(A).get());
});
