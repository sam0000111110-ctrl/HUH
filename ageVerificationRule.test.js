// The age-verification rule fails closed on a missing `underageLocked`, which is right for a
// document that never said anything, and wrong for the document the app creates at signup if that
// payload leaves the field out. These cases run against the real firestore.rules so the two halves
// of that claim are pinned: a document with no field is refused, and the payload the app writes is
// admitted. Run from the repository root, next to firestore.test.js, in the same emulator run.
const { initializeTestEnvironment, assertFails, assertSucceeds } = require("@firebase/rules-unit-testing");
const { test, before, after } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const UID = "probe_adult_1";
const [host, portStr] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085").split(":");

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: fs.readFileSync("./firestore.rules", "utf8"), host, port: parseInt(portStr, 10) },
  });
});
after(async () => { await testEnv.cleanup(); });

const application = () => {
  const now = new Date(Date.now() - 1000);
  return {
    userId: UID, displayName: "Probe Adult", email: "probe@huh.app", dob: "1990-01-01", ageYears: 36,
    status: "PENDING_REVIEW", acceptedTermsAt: now, acceptedPrivacyAt: now, submittedAt: now,
  };
};

// Field-for-field the createPayload in FirestoreChatService.syncUserOnSignIn, including the
// `underageLocked: false` the signup path writes for a brand new account.
const signupPayload = () => ({
  uid: UID, displayName: "Probe Adult", ageVerified: false, ageVerificationStatus: "UNVERIFIED",
  isAdmin: false, isAgent: false, isHost: false, hostStatus: "NONE", subAgentsCount: 0,
  profileVisibility: "PUBLIC", directMessagePermission: "EVERYONE", underageLocked: false,
});

// The pre-signup-payload shape: a document written before the field existed, or by a client that
// has not updated. It is refused on purpose - a document that never said it is not locked must not
// be able to open the door by staying silent.
const legacyPayload = () => {
  const { underageLocked, ...rest } = signupPayload();
  return rest;
};

test("a user document that omits underageLocked is refused its age application", async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("users").doc(UID).set(legacyPayload());
  });
  const db = testEnv.authenticatedContext(UID).firestore();
  await assertFails(db.collection("age_verifications").doc(UID).set(application()));
});

test("the document the app creates at signup is admitted", async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("users").doc(UID).set(signupPayload());
  });
  const db = testEnv.authenticatedContext(UID).firestore();
  await assertSucceeds(db.collection("age_verifications").doc(UID).set(application()));
});

test("the same document is refused once the ledger mirror says the account is locked", async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("users").doc(UID).set({ ...signupPayload(), underageLocked: true });
  });
  const db = testEnv.authenticatedContext(UID).firestore();
  await assertFails(db.collection("age_verifications").doc(UID).set(application()));
});
