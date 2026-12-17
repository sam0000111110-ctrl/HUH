// The red-before proof for the users-document allowlist, kept as a test so it can be re-run.
//
// profilesAllowlist.test.js asserts that no field the backend writes to a profile is writable by a
// client. This file runs the same derivation against the rules that change replaced, frozen at
// scripts/fixtures/firestore.rules.at-f096240b, and shows the assertion failing there: four fields
// the backend owns were writable by their own owner, and one of them undoes a ban.
//
// Without this, nobody can tell whether the guard in the other file would have caught anything. It
// is a separate process because the emulator holds one ruleset at a time, and the suite runner in
// scripts/run-rules-tests.sh gives every file its own.
const { initializeTestEnvironment, assertFails, assertSucceeds } = require("@firebase/rules-unit-testing");
const { doc, updateDoc, getDoc, deleteField } = require("firebase/firestore");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const { backendUsersDocFields, CONFLICTS } = require("./scripts/rules-users-doc-writes.cjs");

const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE = "alice_123";
const [host, portStr] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085").split(":");

// The fields the denylist never named, so the owner could write them. This is what the conversion
// closed; the assertion below fails if the backend starts writing a fifth one, because that would be
// a fifth hole in the rules being replaced.
const WERE_OPEN = ["accessRevokedAtMs", "accessRevokedReason", "underageLockedAtMs", "phoneNumber"];

const SERVER_VALUE = {
  status: "SUSPENDED",
  accessRevokedAtMs: Date.now() - 50_000,
  accessRevokedReason: "BANNED",
  underageLocked: true,
  underageLockedReason: "UNDERAGE_SUBMISSION",
  underageLockedAtMs: Date.now() - 50_000,
  phoneNumber: "+201000000000",
};
const CLIENT_VALUE = {
  status: "ACTIVE",
  accessRevokedAtMs: Date.now() + 60_000,
  accessRevokedReason: "APPEAL",
  underageLocked: false,
  underageLockedReason: "cleared by hand",
  underageLockedAtMs: null,
  phoneNumber: "+201000000001",
};

let env;
before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: fs.readFileSync("./scripts/fixtures/firestore.rules.at-f096240b", "utf8"),
      host,
      port: parseInt(portStr, 10),
    },
  });
});
after(async () => {
  if (env) await env.cleanup();
});
beforeEach(async () => {
  if (env) await env.clearFirestore();
});

const owner = () => env.authenticatedContext(ALICE).firestore();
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

test("the guard's assertion fails on the rules it replaced: four backend fields were writable", async () => {
  const derived = await backendUsersDocFields();
  const mustDeny = [...derived.keys()].filter((f) => !CONFLICTS.includes(f));
  const open = [];
  for (const field of mustDeny) {
    await seed({ [field]: SERVER_VALUE[field] });
    const write = updateDoc(profile(owner()), { [field]: CLIENT_VALUE[field], updatedAt: past() });
    if (WERE_OPEN.includes(field)) {
      await assertSucceeds(write);
      open.push(field);
    } else {
      // Already refused by the denylist: the difference this change makes is exactly WERE_OPEN, and
      // this half is what says so rather than assuming it.
      await assertFails(write);
    }
  }
  assert.deepEqual(open.sort(), [...WERE_OPEN].sort(),
    `the fields the old rules left open changed: ${JSON.stringify(open.sort())}`);
});

test("and the consequence: a banned account clears its own revocation mark and reads again", async () => {
  // accountNotRevoked() compares the token's auth_time with accessRevokedAtMs, for the token minted
  // before the ban whose claim still says active. That is the case the mark exists for.
  await seed({ accessRevokedAtMs: Date.now() - 50_000, accessRevokedReason: "BANNED" });
  const oldToken = () => env.authenticatedContext(ALICE, { auth_time: Math.floor(Date.now() / 1000) - 100 }).firestore();

  // The mark holds: the old token is refused the document it is listed as able to read.
  await assertFails(getDoc(profile(oldToken())));

  // The hole: the account deletes the mark from its own document. The update rule never looked at
  // which fields the server owns, and the owner is allowed to write its own profile.
  await assertSucceeds(updateDoc(profile(owner()), { accessRevokedAtMs: deleteField(), updatedAt: past() }));

  // And the ban is gone for as long as that token lives.
  await assertSucceeds(getDoc(profile(oldToken())));
});
