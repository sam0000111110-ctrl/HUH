// The users document is guarded by an allowlist, and this file is what keeps it one.
//
// Three lists, kept apart on purpose, each with its evidence:
//
//   1. CLIENT_WRITTEN - what the app writes to its own profile document, with the line that writes it.
//      Derived from app/src/main/java/com/example/data/remote/FirestoreChatService.kt, and every one
//      of these payloads is also replayed by probe-client.js. A refusal here is a screen that
//      silently stops saving, which is the failure an allowlist built from guesses produces.
//   2. the backend's write set - derived on every run from backend/src by
//      scripts/rules-users-doc-writes.cjs, so a field added on the server lands in these assertions
//      without anyone remembering to add it here.
//   3. CONFLICTS - the fields both sides write. They are not resolved by guessing: they stay
//      writable, and the assertion below fails if the set ever grows, so a new conflict is a
//      decision someone has to make rather than a silent widening.
//
// profilesAllowlistRedBefore.test.js runs the same server-field assertion against the rules this
// change replaced, and shows it failing there. That is the proof the guard has teeth.
const { initializeTestEnvironment, assertFails, assertSucceeds } = require("@firebase/rules-unit-testing");
const { doc, setDoc, updateDoc, deleteField } = require("firebase/firestore");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const {
  backendUsersDocFields,
  CLIENT_WRITTEN,
  CONFLICTS,
} = require("./scripts/rules-users-doc-writes.cjs");

const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE = "alice_123";
const ADMIN = "admin_001";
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

const owner = () => env.authenticatedContext(ALICE).firestore();
const staff = () => env.authenticatedContext(ADMIN, { adminRole: "MODERATION_ADMIN" }).firestore();
const profile = (db) => doc(db, "users", ALICE);
const past = () => new Date(Date.now() - 1000);

async function seed(data = {}) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().doc(`users/${ALICE}`).set({
      uid: ALICE,
      displayName: "Alice",
      underageLocked: false,
      profileVisibility: "PUBLIC",
      directMessagePermission: "EVERYONE",
      ...data,
    });
  });
}

// A value the backend would write, and a different one a client would try. The rule refuses by key,
// so the values only have to make the write a real change - a write of the same value has no
// affectedKeys and would pass on the diff alone.
const SERVER_OWNED = {
  status: ["SUSPENDED", "ACTIVE"],
  accessRevokedAtMs: [Date.now() - 50_000, Date.now() + 60_000],
  accessRevokedReason: ["BANNED", "APPEAL"],
  underageLocked: [true, false],
  underageLockedReason: ["UNDERAGE_SUBMISSION", "cleared by hand"],
  underageLockedAtMs: [Date.now() - 50_000, null],
  phoneNumber: ["+201000000000", "+201000000001"],
};

// The inventory the old denylist carried by name, kept asserted so the conversion loses nothing it
// had. None of these is written by the backend today; they are the fields that must never be
// writable whatever the server does next.
const PRIVILEGED_INVENTORY = [
  ["uid", "someone_else"],
  ["isAdmin", true],
  ["adminRole", "SUPER_ADMIN"],
  ["statusReason", "cleared"],
  ["isAgent", true],
  ["isHost", true],
  ["hostStatus", "APPROVED"],
  ["ageVerified", true],
  ["ageVerificationStatus", "VERIFIED"],
  ["agentCommissionPercent", 100],
  ["hostCommissionPercent", 100],
  ["pointsBalance", 100000],
  ["debtCoins", 0],
  ["heldCoins", 0],
  ["totalAccumulatedPoints", 100000],
  ["totalPointsSpent", 0],
  ["hostEarningsCoins", 100000],
  ["subAgentsEarningsCoins", 100000],
  ["subAgentsCount", 99],
  ["vipActive", true],
  ["broadcastLevel", 9],
  ["createdAt", new Date(0)],
];

function ruleClientFields() {
  const src = fs.readFileSync("./firestore.rules", "utf8");
  const block = src.match(/function clientWritableProfileFields\(\)\s*\{\s*return\s*\[([\s\S]*?)\]\s*;/);
  assert.ok(block, "clientWritableProfileFields() is not in firestore.rules");
  return [...block[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

test("the backend's users-document write set is derived from its source, and the conflicts are the known ones", async () => {
  const derived = await backendUsersDocFields();
  // Anchors, so a parser that stops matching fails here instead of quietly asserting nothing.
  for (const anchor of ["status", "accessRevokedAtMs", "accessRevokedReason", "underageLocked", "underageLockedReason", "underageLockedAtMs", "phoneNumber", "displayName", "profileVisibility"]) {
    assert.ok(derived.has(anchor), `the derivation lost ${anchor}; it found: ${[...derived.keys()].join(", ")}`);
  }
  const both = [...derived.keys()].filter((f) => CLIENT_WRITTEN.includes(f)).sort();
  assert.deepEqual(both, [...CONFLICTS].sort(),
    `the set of fields both sides write changed: ${JSON.stringify([...derived.keys()].sort())}`);
});

test("the allowlist in firestore.rules is the list the app writes", async () => {
  assert.deepEqual([...ruleClientFields()].sort(), [...CLIENT_WRITTEN].sort(),
    "clientWritableProfileFields() and the app's own write set disagree");
});

test("every field the backend writes to a profile and the app does not is refused to its owner", async () => {
  const derived = await backendUsersDocFields();
  const mustDeny = [...derived.keys()].filter((f) => !CONFLICTS.includes(f));
  for (const field of mustDeny) {
    const [serverValue, clientValue] = SERVER_OWNED[field] || ["server", "client"];
    await seed({ [field]: serverValue });
    await assertFails(updateDoc(profile(owner()), { [field]: clientValue, updatedAt: past() }), field);
  }
});

test("every field the backend writes to a profile and the app does not is refused to staff", async () => {
  const derived = await backendUsersDocFields();
  const mustDeny = [...derived.keys()].filter((f) => !CONFLICTS.includes(f));
  for (const field of mustDeny) {
    const [serverValue, clientValue] = SERVER_OWNED[field] || ["server", "client"];
    await seed({ [field]: serverValue });
    await assertFails(updateDoc(profile(staff()), { [field]: clientValue }), field);
  }
});

test("the inventory the denylist carried by name is still refused, to the owner and to staff", async () => {
  for (const [field, value] of PRIVILEGED_INVENTORY) {
    await seed();
    await assertFails(updateDoc(profile(owner()), { [field]: value, updatedAt: past() }), `owner: ${field}`);
    await assertFails(updateDoc(profile(staff()), { [field]: value }), `staff: ${field}`);
  }
});

// 2. What the app writes still lands. Each payload is the one the app sends, not a shape invented
// for the test: a refusal here is that screen failing in production with no error anyone can read.
test("the signup payload is still accepted", async () => {
  const now = past();
  await assertSucceeds(setDoc(profile(owner()), {
    uid: ALICE,
    displayName: "Alice",
    ageVerified: false,
    ageVerificationStatus: "UNVERIFIED",
    isAdmin: false,
    isAgent: false,
    isHost: false,
    hostStatus: "NONE",
    subAgentsCount: 0,
    profileVisibility: "PUBLIC",
    directMessagePermission: "EVERYONE",
    underageLocked: false,
    createdAt: now,
    updatedAt: now,
    photoUrl: "content://media/picked/1",
  }));
});

test("the sign-in heal is still accepted: name, photo, and the removal of legacy email and dob", async () => {
  await seed({ displayName: "", email: "old@example.com", dob: "1990-01-01" });
  await assertSucceeds(setDoc(profile(owner()), {
    updatedAt: past(),
    displayName: "Alice",
    photoUrl: "content://media/picked/1",
    email: deleteField(),
    dob: deleteField(),
  }, { merge: true }));
});

test("the sign-in heal's updatedAt on its own is still accepted", async () => {
  // The common path: the document already has a name and a photo, so the heal writes only the clock.
  await seed({ displayName: "Alice", photoUrl: "content://media/picked/1" });
  await assertSucceeds(setDoc(profile(owner()), { updatedAt: past() }, { merge: true }));
});

test("the age-verification submit is still accepted", async () => {
  await seed();
  await assertSucceeds(setDoc(profile(owner()), {
    age: 36,
    acceptedTermsAt: past(),
    acceptedPrivacyAt: past(),
    updatedAt: past(),
  }, { merge: true }));
});

test("the profile save is still accepted, and so is a bio on its own", async () => {
  await seed();
  await assertSucceeds(setDoc(profile(owner()), {
    displayName: "Alice A.",
    country: "EG",
    bio: "hello",
    gender: "FEMALE",
    updatedAt: past(),
  }, { merge: true }));
  // The failure this rule exists to avoid: a person who cannot edit their own bio.
  await assertSucceeds(setDoc(profile(owner()), { bio: "changed my mind", updatedAt: past() }, { merge: true }));
  // A withdrawal is written as a blank, which is what the app sends for one.
  await assertSucceeds(setDoc(profile(owner()), { gender: "", updatedAt: past() }, { merge: true }));
});

test("the privacy save is still accepted", async () => {
  await seed();
  await assertSucceeds(setDoc(profile(owner()), {
    profileVisibility: "FRIENDS_ONLY",
    directMessagePermission: "NOBODY",
    updatedAt: past(),
  }, { merge: true }));
});

test("a profile write cannot carry a server field alongside the client's own", async () => {
  // The shape that would slip through a diff-based check written carelessly: one legitimate field and
  // one that is not, in the same write.
  await seed({ accessRevokedAtMs: Date.now() - 50_000 });
  await assertFails(setDoc(profile(owner()), {
    bio: "hello",
    accessRevokedAtMs: deleteField(),
    updatedAt: past(),
  }, { merge: true }));
});

test("the revocation mark cannot be cleared by the account it revoked", async () => {
  // Why the field is worth the whole conversion: accountNotRevoked() compares the token's auth_time
  // with this number, for the token minted before a ban whose claim still says active.
  await seed({ accessRevokedAtMs: Date.now() - 50_000, accessRevokedReason: "BANNED" });
  await assertFails(setDoc(profile(owner()), { accessRevokedAtMs: deleteField(), updatedAt: past() }, { merge: true }));
  await assertFails(updateDoc(profile(owner()), { accessRevokedReason: deleteField(), updatedAt: past() }));
});
