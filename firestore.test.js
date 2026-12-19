const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");
const assert = require("node:assert/strict");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_123";
const BOB_UID = "bob_456";
const ADMIN_UID = "admin_001";

// The calls rule and the stream-chat name rule both read the writer's own profile document, so a
// test that exercises either has to seed one. displayName is what the call or the message must carry.
async function seedProfiles(byUid) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    for (const [uid, displayName] of Object.entries(byUid)) {
      // `underageLocked: false` is what the app's signup payload writes for a new account, and what
      // the ledger's mirror writes for one that is not locked. The age-verification rule fails closed
      // on a missing field, so a seeded profile that omits it is an applicant refused - which is the
      // behaviour its own test below pins. The DM fields are what the same signup payload writes: a
      // new account accepts messages from everyone and is publicly visible until the user changes it.
      await ctx.firestore().collection("users").doc(uid).set({
        uid,
        displayName,
        underageLocked: false,
        directMessagePermission: "EVERYONE",
        profileVisibility: "PUBLIC"
      });
    }
  });
}

const [emulatorHost, emulatorPortStr] = (
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085"
).split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

test("Unauthenticated user cannot read or write any protected collection", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(unauthDb.collection("users").doc(ALICE_UID).get());
  await assertFails(unauthDb.collection("reports").get());
  await assertFails(unauthDb.collection("calls").doc("c1").get());
  await assertFails(unauthDb.collection("age_verifications").doc(ALICE_UID).get());
});

test("User profile creation blocks privilege escalation and allows safe defaults", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const now = new Date(Date.now() - 1000);

  // Reject self-promotion on create
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).set({
      uid: ALICE_UID,
      displayName: "Alice",
      isAdmin: true,
      ageVerified: true,
      pointsBalance: 99999,
      profileVisibility: "PUBLIC",
      createdAt: now,
      updatedAt: now,
    })
  );

  // Allow safe create
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).set({
      uid: ALICE_UID,
      displayName: "Alice",
      isAdmin: false,
      isAgent: false,
      isHost: false,
      ageVerified: false,
      ageVerificationStatus: "UNVERIFIED",
      profileVisibility: "PUBLIC",
      directMessagePermission: "EVERYONE",
      createdAt: now,
      updatedAt: now,
    })
  );

  // Reject post-create privilege escalation on update
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      isAgent: true,
      pointsBalance: 5000,
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Allow safe profile field update
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).update({
      bio: "Hello HUH!",
      profileVisibility: "FRIENDS_ONLY",
      updatedAt: new Date(Date.now() - 500),
    })
  );
});

test("A profile document can never carry a coin balance", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const now = new Date(Date.now() - 1000);
  const baseProfile = {
    uid: ALICE_UID,
    displayName: "Alice",
    isAdmin: false,
    isAgent: false,
    isHost: false,
    ageVerified: false,
    ageVerificationStatus: "UNVERIFIED",
    profileVisibility: "PUBLIC",
    directMessagePermission: "EVERYONE",
    createdAt: now,
    updatedAt: now,
  };

  // Even a zero balance is refused: the field has no business on a public profile.
  for (const field of ["pointsBalance", "hostEarningsCoins", "subAgentsEarningsCoins", "heldCoins", "debtCoins"]) {
    await assertFails(
      aliceDb.collection("users").doc(ALICE_UID).set({ ...baseProfile, [field]: 0 })
    );
  }

  // A clean profile is accepted and readable by another signed-in user.
  await assertSucceeds(aliceDb.collection("users").doc(ALICE_UID).set(baseProfile));
  await assertSucceeds(bobDb.collection("users").doc(ALICE_UID).get());

  // And a later update cannot smuggle a balance in.
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      hostEarningsCoins: 5000,
      updatedAt: new Date(Date.now() - 500),
    })
  );
});

test("An age-verification submission is refused when the user document does not say the account is unlocked", async () => {
  // The rule fails closed on `underageLocked`: the lock is written by the ledger and mirrored onto the
  // user document, and an absent field is a mirror that has not landed. The client writes the
  // application straight to Firestore (FirestoreChatService.kt), so this rule is the only line on
  // that path - the write below is the one the app makes, with the payload the app sends.
  const now = new Date(Date.now() - 1000);
  const application = {
    userId: ALICE_UID,
    displayName: "Alice",
    dob: "1998-05-12",
    ageYears: 28,
    acceptedTermsAt: now,
    acceptedPrivacyAt: now,
    status: "PENDING_REVIEW",
    submittedAt: now,
  };
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("users").doc(ALICE_UID).set({ uid: ALICE_UID, displayName: "Alice" });
  });
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  await assertFails(aliceDb.collection("age_verifications").doc(ALICE_UID).set(application));

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("users").doc(ALICE_UID).set({ uid: ALICE_UID, displayName: "Alice", underageLocked: true });
  });
  await assertFails(aliceDb.collection("age_verifications").doc(ALICE_UID).set(application));

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("users").doc(ALICE_UID).set({ uid: ALICE_UID, displayName: "Alice", underageLocked: false });
  });
  await assertSucceeds(aliceDb.collection("age_verifications").doc(ALICE_UID).set(application));
});

test("Cross-user isolation on private_settings, blocks, and age_verifications", async () => {
  // Alice's own profile has to exist and say she is not locked: the age-verification rule fails
  // closed on that field, so an unseeded profile is an applicant refused.
  await seedProfiles({ [ALICE_UID]: "Alice" });
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const adminDb = testEnv.authenticatedContext(ADMIN_UID, { admin: true }).firestore();
  const now = new Date(Date.now() - 1000);

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("blocks").doc(BOB_UID).set({
      blockedUid: BOB_UID,
      createdAt: now,
    })
  );
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).collection("blocks").doc(BOB_UID).get()
  );

  // Age verification submission by owner (must be >= 18 and PENDING_REVIEW)
  await assertFails(
    aliceDb.collection("age_verifications").doc(ALICE_UID).set({
      userId: ALICE_UID,
      dob: "2012-01-01",
      ageYears: 14,
      acceptedTermsAt: now,
      acceptedPrivacyAt: now,
      status: "PENDING_REVIEW",
      submittedAt: now,
    })
  );
  await assertFails(
    aliceDb.collection("age_verifications").doc(ALICE_UID).set({
      userId: ALICE_UID,
      dob: "1998-05-12",
      ageYears: 28,
      acceptedTermsAt: now,
      acceptedPrivacyAt: now,
      status: "APPROVED",
      submittedAt: now,
    })
  );
  await assertSucceeds(
    aliceDb.collection("age_verifications").doc(ALICE_UID).set({
      userId: ALICE_UID,
      displayName: "Alice",
      dob: "1998-05-12",
      ageYears: 28,
      acceptedTermsAt: now,
      acceptedPrivacyAt: now,
      status: "PENDING_REVIEW",
      submittedAt: now,
    })
  );
  await assertFails(
    bobDb.collection("age_verifications").doc(ALICE_UID).get()
  );
  await assertSucceeds(
    adminDb.collection("age_verifications").doc(ALICE_UID).update({
      status: "APPROVED",
      reviewedBy: ADMIN_UID,
    })
  );
});

test("Call signaling and private chats restrict access strictly to participants", async () => {
  await seedProfiles({ [ALICE_UID]: "Alice", [BOB_UID]: "Bob" });
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const eveDb = testEnv.authenticatedContext("eve_789").firestore();

  await assertSucceeds(
    aliceDb.collection("calls").doc("call_1").set({
      callId: "call_1",
      roomName: "ayer_1on1_call_1",
      callerId: ALICE_UID,
      callerName: "Alice",
      calleeId: BOB_UID,
      callType: "VIDEO",
      status: "DIALING",
      updatedAt: Date.now(),
    })
  );
  await assertSucceeds(bobDb.collection("calls").doc("call_1").get());
  await assertFails(eveDb.collection("calls").doc("call_1").get());

  // Cannot impersonate another caller
  await assertFails(
    eveDb.collection("calls").doc("call_2").set({
      callId: "call_2",
      roomName: "ayer_1on1_call_2",
      callerId: ALICE_UID,
      callerName: "Alice",
      calleeId: BOB_UID,
      callType: "AUDIO",
      status: "DIALING",
      updatedAt: Date.now(),
    })
  );

  // Private chat messages strictly scoped to participantIds
  await assertSucceeds(
    aliceDb.collection("private_chats").doc("alice_123_bob_456").collection("messages").doc("m1").set({
      senderId: ALICE_UID,
      recipientId: BOB_UID,
      participantIds: [ALICE_UID, BOB_UID],
      text: "Hello Bob!",
      timestamp: Date.now(),
    })
  );
  await assertSucceeds(
    bobDb.collection("private_chats").doc("alice_123_bob_456").collection("messages").where("participantIds", "array-contains", BOB_UID).get()
  );
  await assertFails(
    eveDb.collection("private_chats").doc("alice_123_bob_456").collection("messages").get()
  );
});

test("A message cannot be filed into a chat the sender is not part of", async () => {
  // A recipient needs a profile to receive a message: the rule reads their DM settings from it.
  await seedProfiles({ [ALICE_UID]: "Alice", [BOB_UID]: "Bob", eve_789: "Eve" });
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const eveDb = testEnv.authenticatedContext("eve_789").firestore();

  // Eve names Alice and Bob's chat id and lists herself as a participant. This used to be allowed:
  // participantIds is written by the sender, so the rule was only checking the sender against
  // fields the sender chose.
  await assertFails(
    eveDb.collection("private_chats").doc("alice_123_bob_456").collection("messages").doc("injected").set({
      senderId: "eve_789",
      recipientId: ALICE_UID,
      participantIds: ["eve_789", ALICE_UID],
      text: "hello from outside",
      timestamp: Date.now(),
    })
  );

  // The same write under her own pair's id is allowed: the rule pairs the chat id with the two uids
  // in the message, it does not stop two people writing to each other.
  await assertSucceeds(
    eveDb.collection("private_chats").doc("alice_123_eve_789").collection("messages").doc("mine").set({
      senderId: "eve_789",
      recipientId: ALICE_UID,
      participantIds: ["eve_789", ALICE_UID],
      text: "hello Alice",
      timestamp: Date.now(),
    })
  );
  const seen = await assertSucceeds(
    aliceDb.collection("private_chats").doc("alice_123_eve_789").collection("messages").doc("mine").get()
  );
  if (seen.data().text !== "hello Alice") throw new Error("Alice cannot read the message Eve sent her");
});

test("A person who blocked the caller does not get rung", async () => {
  await seedProfiles({ [ALICE_UID]: "Alice", [BOB_UID]: "Bob", eve_789: "Eve" });
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const eveDb = testEnv.authenticatedContext("eve_789").firestore();

  // Bob blocked Eve. The block list belongs to Bob: Eve cannot read it, and the rule reads it with
  // the rules' own privileges rather than by widening who may see a block list.
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("users").doc(BOB_UID).collection("blocks").doc("eve_789").set({
      blockedUid: "eve_789",
      createdAt: Date.now(),
    });
  });

  await assertFails(
    eveDb.collection("calls").doc("call_blocked").set({
      callerId: "eve_789",
      callerName: "Eve",
      calleeId: BOB_UID,
      callType: "AUDIO",
      status: "DIALING",
      updatedAt: Date.now(),
    })
  );
  // Everyone else still rings him, and Eve still rings people who have not blocked her.
  await assertSucceeds(
    aliceDb.collection("calls").doc("call_ok").set({
      callerId: ALICE_UID,
      callerName: "Alice",
      calleeId: BOB_UID,
      callType: "AUDIO",
      status: "DIALING",
      updatedAt: Date.now(),
    })
  );
  await assertSucceeds(
    eveDb.collection("calls").doc("call_ok2").set({
      callerId: "eve_789",
      callerName: "Eve",
      calleeId: ALICE_UID,
      callType: "AUDIO",
      status: "DIALING",
      updatedAt: Date.now(),
    })
  );
});

test("a call needs a real callee, a real profile, an honest name, and no block either way", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const call = (id, over = {}) => aliceDb.collection("calls").doc(id).set({
    callerId: ALICE_UID,
    callerName: "Alice",
    calleeId: BOB_UID,
    callType: "AUDIO",
    status: "DIALING",
    updatedAt: Date.now(),
    ...over,
  });

  // Nobody has a profile document yet: the caller cannot prove a name, so the call is refused.
  await assertFails(call("c_no_profile"));

  await seedProfiles({ [ALICE_UID]: "Alice", [BOB_UID]: "Bob" });
  await assertSucceeds(call("c_ok"));
  // A caller who has a profile cannot ring a callee who does not.
  await assertFails(call("c_no_callee", { calleeId: "ghost_uid" }));
  // The name on the call has to be the name on the caller's own profile.
  await assertFails(call("c_wrong_name", { callerName: "Bob" }));

  // A block in either direction refuses the call.
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("users").doc(BOB_UID).collection("blocks").doc(ALICE_UID).set({ blockedUid: ALICE_UID });
  });
  await assertFails(call("c_blocked_by_callee"));

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("users").doc(BOB_UID).collection("blocks").doc(ALICE_UID).delete();
    await ctx.firestore().collection("users").doc(ALICE_UID).collection("blocks").doc(BOB_UID).set({ blockedUid: BOB_UID });
  });
  await assertFails(call("c_caller_blocked_callee"));
});

test("a users document cannot be deleted, by its owner or by an admin", async () => {
  await seedProfiles({ [ALICE_UID]: "Alice" });
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const adminDb = testEnv.authenticatedContext(ADMIN_UID, { admin: true }).firestore();

  await assertFails(aliceDb.collection("users").doc(ALICE_UID).delete());
  await assertFails(adminDb.collection("users").doc(ALICE_UID).delete());
});

test("a users document that says isAdmin grants nothing: the token claim is the only source", async () => {
  // The document below is seeded through the emulator's admin context, which bypasses the rules, and
  // that is deliberate: production cannot reach this state. isSafeUserSelfCreate pins `isAdmin == false`
  // on create, isSafeUserSelfUpdate refuses the field on the owner's own write, the app's signup payload
  // writes false, and the backend grants a role as a token claim without ever writing this document.
  // The field was never true; the rule read it anyway. This test is the only place the state exists.
  await seedProfiles({ [ALICE_UID]: "Alice" });
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("users").doc(ADMIN_UID).set({
      uid: ADMIN_UID,
      displayName: "Document Admin",
      isAdmin: true,
      adminRole: "SUPER_ADMIN",
      underageLocked: false,
      directMessagePermission: "EVERYONE",
      profileVisibility: "PUBLIC"
    });
    await ctx.firestore().collection("users").doc(ALICE_UID).collection("private_settings").doc("identity").set({
      email: "alice@example.com"
    });
    await ctx.firestore().collection("private_chats").doc("chat_1").collection("media_cleared").doc("msg_1").set({
      cleared: true
    });
  });

  // No token claims, only the document that says isAdmin. Every call below is isAdmin()-only in
  // firestore.rules, so a document that still granted admin would turn these three into successes.
  const documentOnly = testEnv.authenticatedContext(ADMIN_UID).firestore();
  await assertFails(documentOnly.collection("users").doc(ALICE_UID).update({ displayName: "Renamed" }));
  await assertFails(
    documentOnly.collection("users").doc(ALICE_UID).collection("private_settings").doc("identity").get()
  );
  await assertFails(
    documentOnly.collection("private_chats").doc("chat_1").collection("media_cleared").doc("msg_1").get()
  );

  // And the claim still decides, so this cannot pass by admin having stopped working altogether.
  const claimed = testEnv.authenticatedContext(ADMIN_UID, { adminRole: "SUPER_ADMIN" }).firestore();
  await assertSucceeds(claimed.collection("users").doc(ALICE_UID).update({ displayName: "Renamed" }));
  await assertSucceeds(
    claimed.collection("private_chats").doc("chat_1").collection("media_cleared").doc("msg_1").get()
  );
});

// Who may read another person's documents. One case per role, because the rule's own role list is the
// part that keeps being wrong: AGENCY_MANAGER was admitted by the same predicate as the platform roles
// for as long as the predicate existed, and it has no Firestore path at all. Its whole permission set
// is HOST_APPLICATIONS and AGENCY_ROLES_WRITE (backend/src/authMiddleware.js:76-79), it has no money
// capability (backend/src/server.js:1752-1754), every action its panel takes is a backend call, and
// the app never reads the `agencies` collection. So it reads nobody's document, and the three platform
// roles still read every one of them.
test("a person's private documents are readable by each platform role and by neither of the other two", async () => {
  await seedProfiles({ [ALICE_UID]: "Alice" });
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    // PRIVATE_HIDDEN, so the read is decided by the staff branch and not by the public-profile one:
    // a public document is readable by any signed-in account and would pass for every role below.
    await db.collection("users").doc(ALICE_UID).update({ profileVisibility: "PRIVATE_HIDDEN" });
    await db.collection("users").doc(ALICE_UID).collection("private_settings").doc("identity").set({
      email: "alice@example.com"
    });
    await db.collection("users").doc(ALICE_UID).collection("blocks").doc(BOB_UID).set({ blockedUid: BOB_UID });
    await db.collection("private_chats").doc("staff_chat").collection("messages").doc("staff_m1").set({
      senderId: ALICE_UID,
      recipientId: BOB_UID,
      participantIds: [ALICE_UID, BOB_UID],
      text: "hello",
      timestamp: new Date()
    });
  });

  const CASES = [
    { claim: { adminRole: "SUPER_ADMIN" }, staff: true, why: "the platform owner reads everything" },
    { claim: { adminRole: "FINANCE_ADMIN" }, staff: true, why: "a platform role, and its panel is the platform's" },
    { claim: { adminRole: "MODERATION_ADMIN" }, staff: true, why: "a platform role, and it reviews people's reports" },
    {
      claim: { adminRole: "AGENCY_MANAGER" },
      staff: false,
      why: "its permissions are backend routes and it has no Firestore path, so the old predicate over-granted it"
    },
    { claim: { adminRole: "NONE" }, staff: false, why: "the explicit no-role value grants nothing" },
    { claim: {}, staff: false, why: "a signed-in account with no claim at all is not staff" }
  ];

  for (const row of CASES) {
    const label = JSON.stringify(row.claim);
    const db = testEnv.authenticatedContext("staff_uid", row.claim).firestore();
    // Built one at a time and awaited before the next is created: a refused read that is left in flight
    // while the loop throws reports itself as asynchronous activity after the test, which hides the
    // verdict the test was written to give.
    const reads = [
      ["a PRIVATE_HIDDEN user document", () => db.collection("users").doc(ALICE_UID).get()],
      ["another person's private_settings", () => db.collection("users").doc(ALICE_UID).collection("private_settings").doc("identity").get()],
      ["another person's blocks", () => db.collection("users").doc(ALICE_UID).collection("blocks").doc(BOB_UID).get()],
      ["a private chat message they are not in", () => db.collection("private_chats").doc("staff_chat").collection("messages").doc("staff_m1").get()]
    ];
    for (const [what, read] of reads) {
      if (row.staff) {
        await assertSucceeds(read());
        continue;
      }
      let refused = false;
      try {
        await read();
      } catch (e) {
        refused = true;
      }
      assert.equal(refused, true, `${label} must not read ${what}: ${row.why}`);
    }
  }

  // The two older claim forms are minted beside the role, not instead of it - firebaseAdminBridge.js:667-671
  // writes `adminRole`, `admin` and `role` in one Identity Toolkit `accounts:update` call - and a build
  // that predates the role still reads them, so they keep the reach the role has.
  for (const claim of [{ admin: true }, { role: "admin" }]) {
    const db = testEnv.authenticatedContext("legacy_staff_uid", claim).firestore();
    await assertSucceeds(db.collection("users").doc(ALICE_UID).collection("private_settings").doc("identity").get());
    await assertSucceeds(
      db.collection("private_chats").doc("staff_chat").collection("messages").doc("staff_m1").get()
    );
  }
});

test("Moderation reports enforce reporter identity and admin-only resolution", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const adminDb = testEnv.authenticatedContext(ADMIN_UID, { admin: true }).firestore();

  await assertSucceeds(
    aliceDb.collection("reports").doc("rep_1").set({
      reporterId: ALICE_UID,
      reporterName: "Alice",
      reportType: "USER_PROFILE",
      targetUserId: BOB_UID,
      targetUserName: "Bob",
      reason: "Harassment",
      details: "Abusive chat",
      status: "PENDING_REVIEW",
      timestamp: Date.now(),
    })
  );

  await assertFails(bobDb.collection("reports").doc("rep_1").get());
  await assertFails(
    aliceDb.collection("reports").doc("rep_1").update({ status: "ACTION_TAKEN" })
  );
  await assertSucceeds(
    adminDb.collection("reports").doc("rep_1").update({ status: "ACTION_TAKEN" })
  );
});

test("Private chat media fields are immutable and only recipientId can unlock media", async () => {
  await seedProfiles({ [ALICE_UID]: "Alice", [BOB_UID]: "Bob" });
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const msgRef = (db) => db.collection("private_chats").doc("alice_123_bob_456").collection("messages").doc("paid_1");

  // A message carries no image of its own: the image lives in the sender-only protected document
  // until the delivery step copies it to delivered_paid/ after the charge, and that copy is made by
  // the backend. This used to be the legitimate write - a message priced at 50 carrying a data URI -
  // and it is exactly the write a modified client would use to hand the recipient an image that was
  // never priced, never scored and never charged.
  await assertFails(
    msgRef(aliceDb).set({
      senderId: ALICE_UID,
      recipientId: BOB_UID,
      participantIds: [ALICE_UID, BOB_UID],
      mediaUri: "data:image/jpeg;base64,abc",
      mediaPriceCoins: 50,
      isUnlocked: false,
      unlockProgress: 0.0,
      timestamp: Date.now(),
    })
  );

  // The same listing without the field is still creatable: the paid message is the price, the
  // flags and the delivery state, and the image arrives on it from the server later.
  await assertSucceeds(
    msgRef(aliceDb).set({
      senderId: ALICE_UID,
      recipientId: BOB_UID,
      participantIds: [ALICE_UID, BOB_UID],
      mediaPriceCoins: 50,
      isUnlocked: false,
      unlockProgress: 0.0,
      timestamp: Date.now(),
    })
  );

  // Tampering with mediaPriceCoins or mediaUri must fail
  await assertFails(msgRef(bobDb).update({ mediaPriceCoins: 0 }));
  await assertFails(msgRef(aliceDb).update({ mediaUri: "https://evil.invalid/x.jpg" }));

  // Sender cannot self-unlock on behalf of recipient
  await assertFails(msgRef(aliceDb).update({ isUnlocked: true, unlockProgress: 1.0 }));

  // Nobody unlocks client-side any more: the server unlocks only after the coins moved
  await assertFails(msgRef(bobDb).update({ isUnlocked: true, unlockProgress: 1.0 }));
  // What the message says belongs to its author: the recipient cannot rewrite it, and the author can.
  await assertFails(msgRef(bobDb).update({ translatedText: "مترجم" }));
  await assertSucceeds(msgRef(aliceDb).update({ translatedText: "مترجم" }));
  // A translation is a body the other side's client draws, so it carries a bound like the text does.
  await assertFails(msgRef(aliceDb).update({ translatedText: "x".repeat(4001) }));
  // What a reader sees is their own entry, under their own key, and nobody else's to write.
  await assertSucceeds(msgRef(bobDb).update({ "translatedTextFor.bob_456": "translated" }));
  await assertFails(msgRef(bobDb).update({ "translatedTextFor.alice_123": "rewritten" }));
});

test("Matches and streams enforce participant and host ownership boundaries", async () => {
  await seedProfiles({ [ALICE_UID]: "Alice", [BOB_UID]: "Bob", eve_789: "Eve" });
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const eveDb = testEnv.authenticatedContext("eve_789").firestore();
  const now = new Date(Date.now() - 1000);

  // A match is server-owned now: the queue writes it with the Admin SDK, so it is seeded the way the
  // server writes it, and a client create is refused. This test used to assert the client create
  // succeeded; that pinned behaviour is changed on purpose, because the app never creates a match -
  // it only opens one by an id the server gave it.
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context.firestore().collection("matches").doc("match_1").set({
      participantIds: [ALICE_UID, BOB_UID],
      chatType: "VIDEO",
      status: "ACTIVE",
      createdAt: now,
    });
  });
  await assertFails(
    aliceDb.collection("matches").doc("match_2").set({
      participantIds: [ALICE_UID, BOB_UID],
      chatType: "VIDEO",
      status: "ACTIVE",
      createdAt: now,
    })
  );
  await assertSucceeds(
    bobDb.collection("matches").doc("match_1").collection("messages").doc("mm1").set({
      senderId: BOB_UID,
      senderName: "Bob",
      text: "Hi Alice!",
      timestamp: Date.now(),
    })
  );
  await assertFails(eveDb.collection("matches").doc("match_1").get());
  await assertFails(
    eveDb.collection("matches").doc("match_1").collection("messages").doc("mm2").set({
      senderId: "eve_789",
      senderName: "Eve",
      text: "Intruder",
      timestamp: Date.now(),
    })
  );

  // Streams: the row is written by the backend, so a client create is refused even for the host who
  // will appear on it. A client that can write it can publish any hostUid and any counters.
  // `hostUid` is the field the engine's own record carries (realtimeEngine startBroadcast); the
  // rules used to read `hostId`, which nothing has ever written, so the host-only paths below were
  // refused for the host as well.
  const streamRow = {
    hostUid: ALICE_UID,
    hostName: "Alice",
    title: "Live Room",
    roomName: "lk_stream_1",
    status: "LIVE",
    blockedViewerUids: [],
  };
  await assertFails(aliceDb.collection("streams").doc("stream_1").set(streamRow));
  // The row the rest of this test works on is the one the server writes: same path, same fields
  // (backend/src/server.js publishStreamChatRow), and a parity test keeps the two in step.
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("streams").doc("stream_1").set(streamRow);
  });
  await assertSucceeds(
    bobDb.collection("streams").doc("stream_1").collection("messages").doc("sm1").set({
      senderId: BOB_UID,
      senderName: "Bob",
      originalText: "Great stream!",
    })
  );
  await assertFails(bobDb.collection("streams").doc("stream_1").update({ title: "Hijacked" }));
  // The block list is not the host's to write: a block that never reached the room's token mint
  // would look in place and stop nothing, so the server route is the only writer.
  await assertFails(
    aliceDb.collection("streams").doc("stream_1").update({ blockedViewerUids: [BOB_UID] })
  );
  await assertSucceeds(aliceDb.collection("streams").doc("stream_1").update({ title: "Live Room 2" }));
  await assertFails(bobDb.collection("streams").doc("stream_1").delete());
  await assertSucceeds(aliceDb.collection("streams").doc("stream_1").collection("messages").doc("sm1").delete());
  await assertSucceeds(aliceDb.collection("streams").doc("stream_1").delete());
});


test("A host block stops the blocked viewer from posting to the live chat", async () => {
  await seedProfiles({ blocked_viewer_1: "Troll", host_block_1: "Host", other_viewer_1: "Other" });
  const BLOCKED_UID = "blocked_viewer_1";
  const HOST_UID = "host_block_1";
  const viewerDb = testEnv.authenticatedContext(BLOCKED_UID, { email: `${BLOCKED_UID}@huh.app` }).firestore();
  const otherDb = testEnv.authenticatedContext("other_viewer_1", { email: "other_viewer_1@huh.app" }).firestore();

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("streams").doc("stream_block").set({
      hostUid: HOST_UID,
      hostName: "Host",
      title: "Moderated Room",
      status: "LIVE",
      blockedViewerUids: [],
    });
  });

  await assertSucceeds(
    viewerDb.collection("streams").doc("stream_block").collection("messages").doc("m1").set({
      senderId: BLOCKED_UID,
      senderName: "Troll",
      originalText: "hello",
      timestamp: Date.now(),
    })
  );

  // The block is a server write (POST /api/streams/:id/block): it has to reach the room's token
  // mint as well as this list, so the host's own client cannot be the writer. The old test wrote it
  // from the host and passed, which is why the block looked enforced while nothing enforced it.
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("streams").doc("stream_block").update({
      blockedViewerUids: [BLOCKED_UID],
    });
  });

  await assertFails(
    viewerDb.collection("streams").doc("stream_block").collection("messages").doc("m2").set({
      senderId: BLOCKED_UID,
      senderName: "Troll",
      originalText: "I am back",
      timestamp: Date.now(),
    })
  );
  // A block is one viewer, not the room: everyone else keeps posting.
  await assertSucceeds(
    otherDb.collection("streams").doc("stream_block").collection("messages").doc("m2b").set({
      senderId: "other_viewer_1",
      senderName: "Other",
      originalText: "still here",
      timestamp: Date.now(),
    })
  );
  // A blocked viewer cannot clear the block either, from the row or from a message of their own.
  await assertFails(
    viewerDb.collection("streams").doc("stream_block").update({ blockedViewerUids: [] })
  );
  await assertFails(
    viewerDb.collection("streams").doc("stream_block").collection("messages").doc("m1").delete()
  );

  // The server unblocks, and the viewer posts again.
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("streams").doc("stream_block").update({ blockedViewerUids: [] });
  });
  await assertSucceeds(
    viewerDb.collection("streams").doc("stream_block").collection("messages").doc("m3").set({
      senderId: BLOCKED_UID,
      senderName: "Troll",
      originalText: "back again",
      timestamp: Date.now(),
    })
  );
});

// P3-1. The row this rule used to read only ever existed in the test that seeded it with security
// rules disabled: the engine keeps the room in memory and Postgres, and nothing wrote it to
// Firestore. get() on a document that is not there is an error in rules, so every comment in
// production was refused, and this test is the one that says so.
test("a live comment posts before any Firestore stream row exists (P3-1)", async () => {
  await seedProfiles({ [BOB_UID]: "Bob" });
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();

  await assertSucceeds(
    bobDb.collection("streams").doc("stream_never_mirrored").collection("messages").doc("m1").set({
      senderId: BOB_UID,
      senderName: "Bob",
      originalText: "first!",
      timestamp: Date.now(),
    })
  );
  // A row that is not there names no host, so the host-only paths refuse instead of erroring: the
  // author of that comment cannot delete it, and no client can invent a host for the room.
  await assertFails(
    bobDb.collection("streams").doc("stream_never_mirrored").collection("messages").doc("m1").delete()
  );
  await assertFails(
    bobDb.collection("streams").doc("stream_never_mirrored").update({ hostUid: BOB_UID })
  );
});

// P3-2. A gift line makes every viewer play an animation, so it is a money-backed claim: the server
// writes it after the ledger charged the buyer, and a client may not stamp one.
test("a live comment cannot stamp a gift line (P3-2)", async () => {
  await seedProfiles({ [BOB_UID]: "Bob" });
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const post = (id, extra) =>
    bobDb.collection("streams").doc("stream_gift").collection("messages").doc(id).set({
      senderId: BOB_UID,
      senderName: "Bob",
      originalText: "sent a gift to the host",
      timestamp: Date.now(),
      ...extra,
    });

  await assertSucceeds(post("plain", {}));
  // An app that always sends the flag explicitly keeps posting ordinary comments.
  await assertSucceeds(post("old_app", { isGift: false }));
  // The forged animation: the whole hole, in one write.
  await assertFails(post("fake_gift", { isGift: true, giftEmoji: "\u{1F451}" }));
  await assertFails(post("fake_gift_no_emoji", { isGift: true }));
  await assertFails(post("fake_emoji", { giftEmoji: "\u{1F451}" }));
});

test("Match participants cannot add themselves or others to participantIds", async () => {
  const MALLORY_UID = "mallory_789";
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("matches").doc("match_pi").set({
      participantIds: [ALICE_UID, BOB_UID],
      createdAt: new Date(Date.now() - 1000),
    });
  });
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const malloryDb = testEnv.authenticatedContext(MALLORY_UID).firestore();

  // The subject this case exists for: the chat rules under this document resolve participation from
  // participantIds, so a participant who can add a uid to it can read and post in a chat they were
  // never paired into.
  await assertFails(
    aliceDb.collection("matches").doc("match_pi").update({ participantIds: [ALICE_UID, BOB_UID, MALLORY_UID] })
  );

  // The row is server-owned in full now, so the refusal is not only about participantIds. This used
  // to assert the opposite, with `note` standing in for "a field that is not participantIds" - the
  // placeholder was carrying a subject the rule never had, since no client writes any field on this
  // row and none reads one. The case now proves the refusal of a field that is not the lock, which
  // is the property the placeholder was there to show, and the outsider's refusal stays beside it.
  await assertFails(aliceDb.collection("matches").doc("match_pi").update({ note: "ok" }));
  await assertFails(aliceDb.collection("matches").doc("match_pi").update({ status: "ENDED" }));
  await assertFails(malloryDb.collection("matches").doc("match_pi").update({ note: "x" }));

  // And the row still does its job. Without this half, a rule that refused everything for any reason
  // would pass this case.
  await assertSucceeds(aliceDb.collection("matches").doc("match_pi").get());
  await assertSucceeds(
    aliceDb.collection("matches").doc("match_pi").collection("messages").doc("mp1").set({
      senderId: ALICE_UID,
      senderName: "Alice",
      text: "hi",
      timestamp: Date.now(),
    })
  );
});

test("Email and date of birth are private: not on the profile, owner-only in private_settings/identity", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const now = new Date(Date.now() - 1000);
  const base = {
    uid: ALICE_UID,
    displayName: "Alice",
    isAdmin: false,
    ageVerified: false,
    ageVerificationStatus: "UNVERIFIED",
    profileVisibility: "PUBLIC",
    createdAt: now,
    updatedAt: now,
  };

  // Creating a profile that carries email or dob is rejected
  await assertFails(aliceDb.collection("users").doc(ALICE_UID).set({ ...base, email: "a@example.com" }));
  await assertFails(aliceDb.collection("users").doc(ALICE_UID).set({ ...base, dob: "1998-05-12" }));
  await assertSucceeds(aliceDb.collection("users").doc(ALICE_UID).set(base));

  // Writing new email or dob onto the profile later is rejected
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({ email: "a@example.com", updatedAt: new Date(Date.now() - 500) })
  );
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({ dob: "1998-05-12", updatedAt: new Date(Date.now() - 500) })
  );

  // Owner can use the private identity document, other users cannot read it
  const identity = (db, uid) => db.collection("users").doc(uid).collection("private_settings").doc("identity");
  await assertSucceeds(identity(aliceDb, ALICE_UID).set({ email: "a@example.com", dob: "1998-05-12" }));
  await assertSucceeds(identity(aliceDb, ALICE_UID).get());
  await assertFails(identity(bobDb, ALICE_UID).get());
  await assertFails(identity(bobDb, ALICE_UID).set({ email: "x@example.com" }));
});

test("Existing profiles with legacy email and dob can remove them", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const now = new Date(Date.now() - 1000);
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("users").doc(ALICE_UID).set({
      uid: ALICE_UID,
      displayName: "Alice",
      email: "a@example.com",
      dob: "1998-05-12",
      profileVisibility: "PUBLIC",
      createdAt: now,
      updatedAt: now,
    });
  });
  const { FieldValue } = require("firebase/compat/app").default.firestore;
  // Untouched legacy values do not block unrelated updates
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).update({ bio: "hi", updatedAt: new Date(Date.now() - 500) })
  );
  // Removing them is allowed
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).update({
      email: FieldValue.delete(),
      dob: FieldValue.delete(),
      updatedAt: new Date(Date.now() - 400),
    })
  );
});

test("Paid media stays hidden from the buyer until the server unlocks it", async () => {
  await seedProfiles({ [ALICE_UID]: "Alice", [BOB_UID]: "Bob", eve_789: "Eve" });
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const eveDb = testEnv.authenticatedContext("eve_789").firestore();
  const chat = (db) => db.collection("private_chats").doc("alice_123_bob_456");

  // The message the buyer can see carries the price and a locked flag, never the image.
  await assertSucceeds(
    chat(aliceDb).collection("messages").doc("paid_1").set({
      senderId: ALICE_UID,
      recipientId: BOB_UID,
      participantIds: [ALICE_UID, BOB_UID],
      hasPaidMedia: true,
      isUnlocked: false,
      mediaPriceCoins: 50,
      timestamp: Date.now(),
    })
  );

  // The image itself goes into the sender-only document.
  await assertSucceeds(
    chat(aliceDb).collection("protected").doc("paid_1").set({
      senderId: ALICE_UID,
      recipientId: BOB_UID,
      participantIds: [ALICE_UID, BOB_UID],
      mediaUri: "data:image/jpeg;base64,AAAA",
      mediaPriceCoins: 50,
      createdAt: Date.now(),
    })
  );

  await assertSucceeds(chat(aliceDb).collection("protected").doc("paid_1").get());
  await assertFails(chat(bobDb).collection("protected").doc("paid_1").get());
  await assertFails(chat(eveDb).collection("protected").doc("paid_1").get());

  // The buyer cannot overwrite the protected document either.
  await assertFails(
    chat(bobDb).collection("protected").doc("paid_1").set({
      senderId: BOB_UID,
      recipientId: ALICE_UID,
      participantIds: [ALICE_UID, BOB_UID],
      mediaUri: "data:image/jpeg;base64,BBBB",
      mediaPriceCoins: 1,
      createdAt: Date.now(),
    })
  );

  // The buyer cannot mark it paid, and cannot paste the image onto the message.
  await assertFails(chat(bobDb).collection("messages").doc("paid_1").update({ isUnlocked: true }));
  await assertFails(
    chat(bobDb).collection("messages").doc("paid_1").update({ mediaUri: "data:image/jpeg;base64,AAAA" })
  );
  await assertFails(chat(bobDb).collection("messages").doc("paid_1").update({ hasPaidMedia: false }));

  // A translation is the one thing that may change after a message is written, and each side writes
  // only its own: the buyer cannot rewrite what the seller sent, and cannot write the seller's key.
  await assertFails(
    chat(bobDb).collection("messages").doc("paid_1").update({ translatedText: "hi" })
  );
  await assertSucceeds(
    chat(aliceDb).collection("messages").doc("paid_1").update({ translatedText: "hi" })
  );
  await assertSucceeds(
    chat(bobDb).collection("messages").doc("paid_1").update({ "translatedTextFor.bob_456": "hi" })
  );
  await assertFails(
    chat(bobDb).collection("messages").doc("paid_1").update({ "translatedTextFor.alice_123": "hi" })
  );

  // A seller may delete their own message, so the create rule has to refuse the state a
  // delete-then-recreate would produce: the same id, revived as unlocked and unrevoked.
  const paidCreate = (overrides = {}) => ({
    senderId: ALICE_UID,
    recipientId: BOB_UID,
    participantIds: [ALICE_UID, BOB_UID],
    text: "paid image",
    timestamp: Date.now(),
    hasPaidMedia: true,
    mediaPriceCoins: 50,
    isUnlocked: false,
    ...overrides
  });
  await assertFails(
    chat(aliceDb).collection("messages").doc("paid_3").set(paidCreate({ isUnlocked: true }))
  );
  await assertFails(
    chat(aliceDb).collection("messages").doc("paid_3").set(paidCreate({ unlockRevoked: false }))
  );
  await assertFails(
    chat(aliceDb).collection("messages").doc("paid_3").set(paidCreate({ deleted: true }))
  );
  await assertFails(
    chat(aliceDb).collection("messages").doc("paid_3").set(paidCreate({ deliveredStage: 3 }))
  );
  // The revoke sweep deletes whatever this list names, so a client may not plant it.
  await assertFails(
    chat(aliceDb).collection("messages").doc("paid_3").set(paidCreate({ unlockRevokePendingPaths: ["delivered_paid/other/m9.jpg"] }))
  );
  // A paid listing created with no price can never be charged for, so it is not creatable.
  const { mediaPriceCoins: _omitted, ...noPrice } = paidCreate();
  await assertFails(chat(aliceDb).collection("messages").doc("paid_3").set(noPrice));
  await assertSucceeds(chat(aliceDb).collection("messages").doc("paid_3").set(paidCreate()));

  // The protected document's mediaUri is only accepted in the form the server acts on: a Firebase
  // download URL has to name this seller's own object for this message. Another chat's object is
  // refused here rather than stored and deleted by the takedown later.
  const protectedDoc = (mediaUri) => ({
    senderId: ALICE_UID,
    recipientId: BOB_UID,
    participantIds: [ALICE_UID, BOB_UID],
    mediaUri,
    mediaPriceCoins: 50,
    createdAt: Date.now()
  });
  const otherChatObject = `https://firebasestorage.googleapis.com/v0/b/demo-no-project.appspot.com/o/${encodeURIComponent(
    `paid_media/other_chat/other_user/theirPaidImage.jpg`
  )}?alt=media`;
  await assertFails(
    chat(aliceDb).collection("protected").doc("paid_4").set(protectedDoc(otherChatObject))
  );
  const ownObject = `https://firebasestorage.googleapis.com/v0/b/demo-no-project.appspot.com/o/${encodeURIComponent(
    `paid_media/alice_123_bob_456/${ALICE_UID}/paid_4.jpg`
  )}?alt=media`;
  await assertSucceeds(
    chat(aliceDb).collection("protected").doc("paid_4").set(protectedDoc(ownObject))
  );
  // A value that names no Storage object is left alone: nothing can be deleted by it.
  await assertSucceeds(
    chat(aliceDb).collection("protected").doc("paid_5").set(protectedDoc("data:image/jpeg;base64,AAAA"))
  );

  // The sender cannot price an image above the server cap.
  await assertFails(
    chat(aliceDb).collection("protected").doc("paid_2").set({
      senderId: ALICE_UID,
      recipientId: BOB_UID,
      participantIds: [ALICE_UID, BOB_UID],
      mediaUri: "data:image/jpeg;base64,AAAA",
      mediaPriceCoins: 9999,
      createdAt: Date.now(),
    })
  );
});

test("a paid video cannot be listed at a price no unlock would accept (H31)", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  // The payload write now reads the recipient's DM settings, so both profiles exist here as they
  // do for any real pair: the message create has always required the recipient's document, and
  // the payload is written first, so a missing profile would be an orphan payload.
  await seedProfiles({ [ALICE_UID]: "Alice", [BOB_UID]: "Bob" });
  const chat = (db) => db.collection("private_chats").doc("alice_123_bob_456");

  // paidVideo.js enforces 50..600 when the buyer unlocks a video (routes/wallet.js reads the
  // price off this document). A listing outside that range can never be sold: the seller sets
  // the price, the buyer taps, and the charge is refused with VIDEO_PRICE_TOO_LOW or
  // VIDEO_PRICE_TOO_HIGH. It must not be creatable in the first place.
  const video = (docId, priceCoins) => ({
    senderId: ALICE_UID,
    recipientId: BOB_UID,
    participantIds: [ALICE_UID, BOB_UID],
    mediaUri: "https://storage.example/paid_media/clip.mp4",
    // The real shape the app writes: the seller's own folder, named after the message.
    mediaStoragePath: `paid_media/alice_123_bob_456/${ALICE_UID}/${docId}_v1.mp4`,
    mediaKind: "video",
    mediaDurationMs: 12000,
    mediaPriceCoins: priceCoins,
    createdAt: Date.now(),
  });

  await assertFails(chat(aliceDb).collection("protected").doc("vid_low").set(video("vid_low", 10)));
  await assertFails(chat(aliceDb).collection("protected").doc("vid_high").set(video("vid_high", 700)));

  // The bounds themselves are sellable, so they are allowed.
  await assertSucceeds(chat(aliceDb).collection("protected").doc("vid_min").set(video("vid_min", 50)));
  await assertSucceeds(chat(aliceDb).collection("protected").doc("vid_max").set(video("vid_max", 600)));

  // An image keeps the chat-media bounds: a 20-coin image is a valid listing and stays one.
  await assertSucceeds(
    chat(aliceDb).collection("protected").doc("img_20").set({
      senderId: ALICE_UID,
      recipientId: BOB_UID,
      participantIds: [ALICE_UID, BOB_UID],
      mediaUri: "data:image/jpeg;base64,AAAA",
      mediaPriceCoins: 20,
      createdAt: Date.now(),
    })
  );
});

test("stream chat: a message cannot be posted under another user's name", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("users").doc(ALICE_UID).set({ uid: ALICE_UID, displayName: "Alice" });
    await ctx.firestore().collection("streams").doc("stream_name_1").set({ hostUid: BOB_UID, title: "t", blockedViewerUids: [] });
  });
  const msg = (senderId, name) => ({ senderId, senderName: name, originalText: "hi", createdAt: Date.now() });
  const msgs = aliceDb.collection("streams").doc("stream_name_1").collection("messages");
  const bmsgs = bobDb.collection("streams").doc("stream_name_1").collection("messages");
  // The sender's own name is accepted.
  await assertSucceeds(msgs.doc("m1").set(msg(ALICE_UID, "Alice")));
  // Someone else's name is refused.
  await assertFails(msgs.doc("m2").set(msg(ALICE_UID, "Mallory")));
  // A user with no profile document has no name to post under: the escape that let a missing
  // document through is the hole, because deleting the profile then posting as anyone is one step.
  await assertFails(bmsgs.doc("m3").set(msg(BOB_UID, "Whatever")));
});

test("A live chat message cannot carry a VIP sticker label, but ordinary bracketed text posts", async () => {
  await seedProfiles({ [BOB_UID]: "Bob", [ALICE_UID]: "Alice" });
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  // The stream row is written by the backend, so the test seeds it where a client cannot.
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("streams").doc("stream_labels").set({
      hostUid: ALICE_UID,
      title: "Labels",
      roomName: "lk_stream_labels",
      status: "LIVE",
    });
  });
  const post = (id, text) =>
    bobDb.collection("streams").doc("stream_labels").collection("messages").doc(id).set({
      senderId: BOB_UID,
      senderName: "Bob",
      originalText: text,
    });

  // Ordinary text, including bracketed words people actually type.
  await assertSucceeds(post("m1", "Great stream!"));
  await assertSucceeds(post("m2", "[SALE] 50% off tomorrow"));
  await assertSucceeds(post("m3", "[مهم] شكرا على البث"));
  await assertSucceeds(post("m4", "my link [LINK] is in my bio"));
  await assertSucceeds(post("m5", "VIP"));
  await assertSucceeds(post("m6", "legendary supporter of this channel"));

  // The sticker labels, alone and embedded, are refused.
  await assertFails(post("m7", "👑 [VIP HOST KING] 👑"));
  await assertFails(post("m8", "💎 [LEGENDARY SUPPORTER] 💎"));
  await assertFails(post("m9", "🚀 [MEGA ROCKET HYPER] 🚀"));
  await assertFails(post("m10", "🦁 [LION ROAR 500X] 🦁"));
  await assertFails(post("m11", "⚡ [AYER UNSTOPPABLE] ⚡"));
  await assertFails(post("m12", "hello [VIP HOST KING] there"));

  // A newline used to be enough to slip the label past the pattern: `matches` anchors the whole
  // string and `.` does not cross a line break, so `.*` never reached the label on line two.
  await assertFails(post("m13", "hi\n[VIP HOST KING]"));
  await assertFails(post("m14", "[VIP HOST KING]\nthanks"));
  await assertFails(post("m15", "line one\r\nline two [AYER UNSTOPPABLE]"));
  await assertFails(post("m16", "a\u2028[LEGENDARY SUPPORTER]"));
});

test("A message may only carry the entitlement and level its sender's token claims allow", async () => {
  await seedProfiles({ [BOB_UID]: "Bob", [ALICE_UID]: "Alice" });
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const plainDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const vipDb = testEnv.authenticatedContext(BOB_UID, { vipActive: true, broadcastLevel: 3 }).firestore();
  const demotedDb = testEnv.authenticatedContext(BOB_UID, { vipActive: false, broadcastLevel: 3 }).firestore();
  // The stream row is written by the backend, so the test seeds it where a client cannot.
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("streams").doc("stream_claims").set({
      hostUid: ALICE_UID,
      title: "Claims",
      roomName: "lk_stream_claims",
      status: "LIVE",
    });
  });
  const post = (db, id, extra) =>
    db.collection("streams").doc("stream_claims").collection("messages").doc(id).set({
      senderId: BOB_UID,
      senderName: "Bob",
      originalText: "hello",
      ...extra,
    });

  // Absence is always allowed: this is what makes the rule deployable before the client ships.
  await assertSucceeds(post(plainDb, "c1", {}));
  // A claim the sender does not hold cannot be claimed on the message.
  await assertFails(post(plainDb, "c2", { senderVip: true }));
  await assertFails(post(demotedDb, "c3", { senderVip: true }));
  await assertSucceeds(post(vipDb, "c4", { senderVip: true }));
  // The level must equal the token's level exactly.
  await assertFails(post(plainDb, "c5", { senderLevel: 3 }));
  await assertFails(post(vipDb, "c6", { senderLevel: 4 }));
  await assertSucceeds(post(vipDb, "c7", { senderLevel: 3 }));
  await assertSucceeds(post(plainDb, "c8", { senderLevel: 0 }));
});

test("the paid-video band follows the published config and can only narrow (H152)", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  // The payload write now reads the recipient's DM settings, so both profiles exist here as they
  // do for any real pair: the message create has always required the recipient's document, and
  // the payload is written first, so a missing profile would be an orphan payload.
  await seedProfiles({ [ALICE_UID]: "Alice", [BOB_UID]: "Bob" });
  const chat = (db) => db.collection("private_chats").doc("alice_123_bob_456");
  const video = (docId, priceCoins) => ({
    senderId: ALICE_UID,
    recipientId: BOB_UID,
    participantIds: [ALICE_UID, BOB_UID],
    mediaUri: "https://storage.example/paid_media/clip.mp4",
    // The real shape the app writes: the seller's own folder, named after the message.
    mediaStoragePath: `paid_media/alice_123_bob_456/${ALICE_UID}/${docId}_v1.mp4`,
    mediaKind: "video",
    mediaDurationMs: 12000,
    mediaPriceCoins: priceCoins,
    createdAt: Date.now(),
  });
  const list = (docId, priceCoins) => chat(aliceDb).collection("protected").doc(docId).set(video(docId, priceCoins));
  const publishBand = async (fields) =>
    testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("config").doc("paidVideo").set(fields);
    });

  // 1. No published document: the rule's literals, exactly as before this change.
  await assertFails(list("h152_absent_10", 10));
  await assertSucceeds(list("h152_absent_50", 50));
  await assertFails(list("h152_absent_700", 700));

  // 2. A published band inside the absolute band is followed: it can narrow the window.
  await publishBand({ minPriceCoins: 100, maxPriceCoins: 200 });
  await assertSucceeds(list("h152_narrow_100", 100));
  await assertSucceeds(list("h152_narrow_200", 200));
  await assertFails(list("h152_narrow_50", 50));
  await assertFails(list("h152_narrow_250", 250));

  // 3. A published band that tries to widen is ignored: the literals still hold.
  await publishBand({ minPriceCoins: 10, maxPriceCoins: 900 });
  await assertFails(list("h152_wide_10", 10));
  await assertFails(list("h152_wide_700", 700));
  await assertSucceeds(list("h152_wide_50", 50));
  await assertSucceeds(list("h152_wide_600", 600));

  // 4. A malformed document falls back rather than opening the window.
  await publishBand({ minPriceCoins: "abc", maxPriceCoins: 900 });
  await assertSucceeds(list("h152_malformed_50", 50));
  await assertFails(list("h152_malformed_700", 700));

  // 5. A band that is inside out is not trusted either: each end falls back to its literal, so
  // the window is the absolute band rather than an empty one or an open one.
  await publishBand({ minPriceCoins: 400, maxPriceCoins: 100 });
  await assertSucceeds(list("h152_inverted_300", 300));
  await assertFails(list("h152_inverted_700", 700));
});

// The preview line is the one exception, and it is covered where a sentinel is cheap to write:
// rules.surprises.js has the owner updating lastMessage with the server's timestamp (allowed), a
// client-chosen timestamp (refused), a status flip (refused) and the other party's copy (refused).
test("A client cannot write a friends document in either direction, beyond the preview line on its own copy", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();

  // Alice writing her own copy, then Alice writing Bob's copy as ACCEPTED: the forged-friendship
  // path the rule used to allow.
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("friends").doc(BOB_UID).set({
      name: "typed",
      country: "typed",
      status: "PENDING_OUTGOING",
    })
  );
  await assertFails(
    aliceDb.collection("users").doc(BOB_UID).collection("friends").doc(ALICE_UID).set({
      name: "typed",
      country: "typed",
      status: "ACCEPTED",
    })
  );

  // A server-written copy is readable by its owner and still not writable by any client.
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("users").doc(ALICE_UID).collection("friends").doc(BOB_UID).set({
      name: "from the server",
      country: "from the server",
      status: "ACCEPTED",
    });
  });
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("friends").doc(BOB_UID).get()
  );
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("friends").doc(BOB_UID).update({ status: "PENDING_INCOMING" })
  );
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("friends").doc(BOB_UID).delete()
  );
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).collection("friends").doc(BOB_UID).delete()
  );
});

test("A user reads their own messages in one collection-group query, and nobody else's", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const now = Date.now();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    // Alice and Bob's chat: two messages she is a participant in.
    await db.collection("private_chats").doc("chat_ab").collection("messages").doc("m1").set({
      senderId: ALICE_UID, recipientId: BOB_UID, participantIds: [ALICE_UID, BOB_UID],
      text: "hi", timestamp: now - 3000,
    });
    await db.collection("private_chats").doc("chat_ab").collection("messages").doc("m2").set({
      senderId: BOB_UID, recipientId: ALICE_UID, participantIds: [ALICE_UID, BOB_UID],
      text: "hello", timestamp: now - 2000,
    });
    // A conversation Alice is not in.
    await db.collection("private_chats").doc("chat_bc").collection("messages").doc("m3").set({
      senderId: BOB_UID, recipientId: "carol_789", participantIds: [BOB_UID, "carol_789"],
      text: "not hers", timestamp: now - 1000,
    });
    // A stream chat message carries no participantIds at all.
    await db.collection("streams").doc("s1").collection("messages").doc("m4").set({
      senderId: BOB_UID, senderName: "Bob", originalText: "stream chat", timestamp: now,
    });
  });

  // The document rule: a message she is listed in, and one she is not.
  await assertSucceeds(
    aliceDb.collection("private_chats").doc("chat_ab").collection("messages").doc("m1").get()
  );
  await assertFails(
    aliceDb.collection("private_chats").doc("chat_bc").collection("messages").doc("m3").get()
  );

  // The one query the preview needs: hers only, newest first, and no stream chat in it.
  const snap = await assertSucceeds(
    aliceDb.collectionGroup("messages")
      .where("participantIds", "array-contains", ALICE_UID)
      .orderBy("timestamp", "desc")
      .get()
  );
  const ids = snap.docs.map((doc) => doc.id);
  if (JSON.stringify(ids) !== JSON.stringify(["m2", "m1"])) {
    throw new Error(`collection-group query returned ${JSON.stringify(ids)}, expected ["m2","m1"]`);
  }
});

test("the paid-media clearance document is written by the backend only", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const adminDb = testEnv.authenticatedContext(ADMIN_UID, { admin: true }).firestore();
  const chat = (db) => db.collection("private_chats").doc(`${ALICE_UID}_${BOB_UID}`);
  const clearance = (db) => chat(db).collection("media_cleared").doc("paid_1");
  const document = {
    cleared: true,
    verdict: "CLEAN",
    sellerUid: ALICE_UID,
    objectPath: `paid_media/${ALICE_UID}/paid_1.jpg`,
    clearedAtMs: Date.now(),
  };

  // The seller uploaded the image and owns the protected document; the buyer wants it unlocked.
  // Neither of them may clear it, because the clearance is the server's word that it was scored.
  await assertFails(clearance(aliceDb).set(document));
  await assertFails(clearance(bobDb).set(document));

  // The backend writes it with the admin SDK, which is outside these rules.
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore()
      .collection("private_chats").doc(`${ALICE_UID}_${BOB_UID}`)
      .collection("media_cleared").doc("paid_1").set(document);
  });

  // Once it exists, neither party may change or remove it, and neither may read it.
  await assertFails(clearance(aliceDb).update({ cleared: false }));
  await assertFails(clearance(bobDb).update({ cleared: true }));
  await assertFails(clearance(aliceDb).delete());
  await assertFails(clearance(aliceDb).get());
  await assertFails(clearance(bobDb).get());
  await assertSucceeds(clearance(adminDb).get());
});

test("a message's media path has to be the sender's own file in that chat", async () => {
  await seedProfiles({ [ALICE_UID]: "Alice", [BOB_UID]: "Bob" });
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const chatId = `${ALICE_UID}_${BOB_UID}`;
  const msg = (id, mediaStoragePath) => ({
    senderId: ALICE_UID,
    recipientId: BOB_UID,
    participantIds: [ALICE_UID, BOB_UID],
    text: "hello",
    timestamp: Date.now(),
    mediaStoragePath,
  });
  const ref = (id) => aliceDb.collection("private_chats").doc(chatId).collection("messages").doc(id);

  // The path the app writes for the object it just uploaded.
  await assertSucceeds(ref("m1").set(msg("m1", `paid_media/${chatId}/${ALICE_UID}/m1.jpg`)));
  await assertSucceeds(ref("m2").set(msg("m2", `private_chats/${chatId}/${ALICE_UID}/m2.jpg`)));

  // Another chat's object: this is the path the media-url route would sign.
  await assertFails(ref("m3").set(msg("m3", `private_chats/${ALICE_UID}_${BOB_UID}x/${ALICE_UID}/m3.jpg`)));
  await assertFails(ref("m4").set(msg("m4", "private_chats/someone_else_chat/x/m4.jpg")));
  // This chat, but filed under the other participant's folder.
  await assertFails(ref("m5").set(msg("m5", `paid_media/${chatId}/${BOB_UID}/m5.jpg`)));
  // This chat, but named after a different message.
  await assertFails(ref("m6").set(msg("m6", `private_chats/${chatId}/${ALICE_UID}/m7.jpg`)));

  // And it cannot be moved after the fact either.
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("private_chats").doc(chatId).collection("messages").doc("m8").set(msg("m8", `private_chats/${chatId}/${ALICE_UID}/m8.jpg`));
  });
  await assertFails(ref("m8").update({ mediaStoragePath: "private_chats/someone_else_chat/x/m8.jpg" }));
  await assertSucceeds(ref("m8").update({ translatedText: "bonjour" }));
});

test("mediaTierPaths may only name the sender's own objects for this message", async () => {
  await seedProfiles({ [ALICE_UID]: "Alice", eve_789: "Eve" });
  const eveDb = testEnv.authenticatedContext("eve_789").firestore();
  const chatId = "alice_123_eve_789";
  const base = {
    senderId: "eve_789",
    recipientId: ALICE_UID,
    participantIds: ["eve_789", ALICE_UID],
    text: "paid image",
    timestamp: Date.now(),
    hasPaidMedia: true,
    mediaPriceCoins: 50,
  };
  // Someone else's paid object in the list. The server deletes what this list names (takedown, and
  // the account-deletion sweep with no human in the loop), so a path outside the sender's own folder
  // for this message must never be written.
  await assertFails(
    eveDb.collection("private_chats").doc(chatId).collection("messages").doc("paid1").set({
      ...base,
      mediaTierPaths: ["paid_media/otherChat_otherUser/otherUser/theirPaidImage.jpg"],
    })
  );
  // Her own staged renditions of this very message are what the client writes, and they are allowed.
  await assertSucceeds(
    eveDb.collection("private_chats").doc(chatId).collection("messages").doc("paid2").set({
      ...base,
      mediaTierPaths: [
        `paid_media/${chatId}/eve_789/paid2_t1.jpg`,
        `paid_media/${chatId}/eve_789/paid2_t2.jpg`,
      ],
    })
  );
});

// The DM path is client to Firestore: sendPrivateMessage writes private_chats/{chatId}/messages
// directly, and no backend route carries it, so these rules are the only enforcement of the
// recipient's settings. The product default is open - a new account accepts messages from everyone
// and the user closes it - so a missing field is open on purpose and the rest are not.
test("A private message is allowed or refused by the recipient's own DM settings", async () => {
  const SENDER = "sender_dm_1";
  const RECIPIENT = "recipient_dm_1";
  const chatId = [SENDER, RECIPIENT].sort().join("_");
  const now = new Date(Date.now() - 1000);

  const message = (extra = {}) => ({
    senderId: SENDER,
    recipientId: RECIPIENT,
    participantIds: [SENDER, RECIPIENT],
    text: "hello",
    timestamp: now.getTime(),
    ...extra
  });

  const seed = async ({ settings, friendStatus = null, withRecipient = true }) => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await db.collection("users").doc(SENDER).set({ uid: SENDER, displayName: "Sender", underageLocked: false });
      if (withRecipient) await db.collection("users").doc(RECIPIENT).set({ uid: RECIPIENT, displayName: "Recipient", ...settings });
      if (friendStatus) {
        await db.collection("users").doc(RECIPIENT).collection("friends").doc(SENDER).set({
          uid: SENDER,
          status: friendStatus
        });
      }
    });
  };

  const send = (claims = undefined, id = "m1") => {
    const db = testEnv.authenticatedContext(SENDER, claims).firestore();
    return db.collection("private_chats").doc(chatId).collection("messages").doc(id).set(message());
  };

  // EVERYONE: allowed.
  await seed({ settings: { directMessagePermission: "EVERYONE", profileVisibility: "PUBLIC" } });
  await assertSucceeds(send());

  // NOBODY: refused.
  await testEnv.clearFirestore();
  await seed({ settings: { directMessagePermission: "NOBODY", profileVisibility: "PUBLIC" } });
  await assertFails(send());

  // FRIENDS_ONLY: refused without an accepted friendship, allowed with one.
  await testEnv.clearFirestore();
  await seed({ settings: { directMessagePermission: "FRIENDS_ONLY", profileVisibility: "PUBLIC" }, friendStatus: "PENDING" });
  await assertFails(send());
  await testEnv.clearFirestore();
  await seed({ settings: { directMessagePermission: "FRIENDS_ONLY", profileVisibility: "PUBLIC" }, friendStatus: "ACCEPTED" });
  await assertSucceeds(send());

  // VERIFIED_VIP_ONLY: the app's own signal, the `ageVerified` custom claim.
  await testEnv.clearFirestore();
  await seed({ settings: { directMessagePermission: "VERIFIED_VIP_ONLY", profileVisibility: "PUBLIC" } });
  await assertFails(send());
  await assertSucceeds(send({ ageVerified: true }));
  // A VIP claim is not age verification. The state's name promised VIP buyers and neither the rule
  // nor the app has ever read that claim; this line fails if either starts to. It gets its own
  // document id, because a second write to m1 is an update to the message above and the update rule
  // lets the sender's own payload stand - the case would pass without the create rule running.
  await assertFails(send({ vipActive: true }, "m2"));

  // A document that predates the field is open: that is the product default, not a hole.
  await testEnv.clearFirestore();
  await seed({ settings: { profileVisibility: "PUBLIC" } });
  await assertSucceeds(send());

  // A value outside the four refuses: garbage is corruption, not a default.
  await testEnv.clearFirestore();
  await seed({ settings: { directMessagePermission: "SOMETIMES", profileVisibility: "PUBLIC" } });
  await assertFails(send());

  // A hidden profile refuses a non-friend before the DM permission is read, and lets a friend in.
  await testEnv.clearFirestore();
  await seed({ settings: { directMessagePermission: "EVERYONE", profileVisibility: "PRIVATE_HIDDEN" } });
  await assertFails(send());
  await testEnv.clearFirestore();
  await seed({ settings: { directMessagePermission: "EVERYONE", profileVisibility: "PRIVATE_HIDDEN" }, friendStatus: "ACCEPTED" });
  await assertSucceeds(send());

  // A recipient with no profile document at all is refused.
  await testEnv.clearFirestore();
  await seed({ settings: {}, withRecipient: false });
  await assertFails(send());
});

test("A random-chat message carries no image of its own either", async () => {
  // The same rule as the private chat, in the other messages block. Nothing in the shipped app
  // writes `mediaUri` here - FirestoreChatService.sendMessage builds senderId, senderName, text,
  // timestamp, status and an optional translatedText, and the reader model has no such field - so
  // the refusal closes a shape no honest client uses. This is its own case rather than a line inside
  // the ownership test, so a failure names the behaviour that broke.
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const now = Date.now();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("matches").doc("match_media").set({
      participantIds: [ALICE_UID, BOB_UID],
      chatType: "VIDEO",
      status: "ACTIVE",
      createdAt: now,
    });
  });
  const message = (extra) => ({
    senderId: ALICE_UID,
    senderName: "Alice",
    text: "look",
    timestamp: now,
    ...extra
  });
  const ref = (db, id) => db.collection("matches").doc("match_media").collection("messages").doc(id);

  await assertFails(ref(aliceDb, "with_media").set(message({ mediaUri: "data:image/jpeg;base64,abc" })));
  await assertSucceeds(ref(aliceDb, "text_only").set(message({})));
});

// A role change has to reach the token the account already holds. The backend rewrites the role claim
// and revokes the refresh tokens at the moment of the change, but an ID token lives an hour and keeps
// the role it was minted with - so a demoted moderator stayed staff in this file for up to an hour,
// with the update on any user document among the call sites. The backend now stamps the moment of the
// change twice from one instant: on the claims (`adminRoleChangedAtMs`) and in staff_authority/{uid}
// (Admin SDK only; no client path reaches it). The token carries the answer as of its own mint, the
// document carries the current one, and an older copy is not staff.
test("a staff token minted before the account's role changed is not staff", async () => {
  await seedProfiles({ [ALICE_UID]: "Alice" });
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("users").doc(ALICE_UID).collection("private_settings").doc("identity").set({
      email: "alice@example.com"
    });
  });

  const changedAtMs = Date.now();
  const staffRead = (uid, claim) =>
    testEnv.authenticatedContext(uid, claim).firestore()
      .collection("users").doc(ALICE_UID).collection("private_settings").doc("identity").get();

  // No stamp: no change has been recorded, which is every account that was never demoted.
  await assertSucceeds(staffRead("staff_never_changed", { adminRole: "MODERATION_ADMIN" }));

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("staff_authority").doc("staff_changed").set({
      changedAtMs,
      adminRole: "NONE"
    });
  });

  // A token minted after the change carries the same instant: still staff. This is the control that
  // stops the rule from refusing every staff token once anything has been stamped.
  await assertSucceeds(
    staffRead("staff_changed", { adminRole: "MODERATION_ADMIN", adminRoleChangedAtMs: changedAtMs })
  );
  // A token minted before it carries an older instant: the demotion landed after this token, so the
  // role it carries is no longer the account's role.
  await assertFails(
    staffRead("staff_changed", { adminRole: "MODERATION_ADMIN", adminRoleChangedAtMs: changedAtMs - 60 * 1000 })
  );
  // And a token with no copy at all, which is what a token minted before this shipped carries.
  await assertFails(staffRead("staff_changed", { adminRole: "MODERATION_ADMIN" }));
  // The two older claim forms are companions of the role, and they are refused on the same terms: a
  // build that reads only those must not outlive a demotion either.
  await assertFails(staffRead("staff_changed", { admin: true }));
  await assertFails(staffRead("staff_changed", { role: "admin" }));
});

// Staff may write another account's profile, but not the fields the backend owns. The staff branch was
// an unrestricted update while the owner's branch refused 27 named fields, so a MODERATION_ADMIN token
// could clear `underageLocked` or set `ageVerified` on any account - and the age_verifications create
// rule reads `underageLocked` off this document, so clearing it reopened age submission with no audit
// row and no reviewer. Staff change these through the backend routes that audit them.
test("a staff update may not write the age gate, the status, the role or the money", async () => {
  await seedProfiles({ [ALICE_UID]: "Alice" });
  // The lock starts set, so clearing it is a real change and not a no-op write that a diff cannot see.
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("users").doc(ALICE_UID).update({ underageLocked: true });
  });
  const staffDb = testEnv.authenticatedContext(ADMIN_UID, { adminRole: "MODERATION_ADMIN" }).firestore();
  const target = () => staffDb.collection("users").doc(ALICE_UID);

  const REFUSED = [
    ["underageLocked", false, "the age lock"],
    ["underageLockedReason", "cleared by hand", "why the lock was set"],
    ["ageVerified", true, "the age attestation"],
    ["ageVerificationStatus", "VERIFIED", "the verification state"],
    ["status", "ACTIVE", "the account status"],
    ["statusReason", "cleared", "why the status changed"],
    ["adminRole", "SUPER_ADMIN", "the role itself"],
    ["isAdmin", true, "the admin flag"],
    ["pointsBalance", 100000, "a balance"],
    ["vipActive", true, "an entitlement the token is supposed to carry"]
  ];
  for (const [field, value, what] of REFUSED) {
    await assertFails(target().update({ [field]: value }));
  }

  // The branch is not dead: a field that is not privileged still goes through, which is what a
  // moderation note or a rename by staff writes.
  await assertSucceeds(target().update({ displayName: "Renamed by staff" }));

  // The consequence the finding named, end to end: the lock is set above, the staff write that would
  // clear it is refused, and the account's own submission stays refused because the lock is still
  // there.
  await assertFails(target().update({ underageLocked: false }));

  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  await assertFails(
    aliceDb.collection("age_verifications").doc(ALICE_UID).set({
      userId: ALICE_UID,
      status: "PENDING_REVIEW",
      dob: "1995-03-15",
      ageYears: 31,
      acceptedTermsAt: new Date(),
      acceptedPrivacyAt: new Date(),
      submittedAt: new Date()
    })
  );
});

// The token a real AGENCY_MANAGER carries, and what it may read.
//
// The case in "a person's private documents are readable by each platform role..." above uses the bare
// role claim, and that is not the shape the backend mints. firebaseAdminBridge.js `_syncUserClaimsUnlocked`
// writes `admin: normalized !== 'NONE'` and `role: normalized !== 'NONE' ? 'admin' : 'user'` beside every
// role, so an agency manager's token carries `admin: true` and `role: "admin"` as well. While isStaff()
// read those two forms as a grant in their own right, the companion undid the staff split: the role was
// refused by the `adminRole` branch and admitted by the line above it. The bare-claim case could not see
// that, because it never sends the claims the backend sends.
test("an agency manager's real token shape reads nobody's private documents, and keeps its own work", async () => {
  await seedProfiles({ [ALICE_UID]: "Alice", [BOB_UID]: "Bob", agency_mgr_1: "Agency" });
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await db.collection("users").doc(ALICE_UID).update({ profileVisibility: "PRIVATE_HIDDEN" });
    await db.collection("users").doc(ALICE_UID).collection("private_settings").doc("identity").set({
      email: "alice@example.com"
    });
    await db.collection("users").doc(ALICE_UID).collection("blocks").doc(BOB_UID).set({ blockedUid: BOB_UID });
    await db.collection("users").doc("agency_mgr_1").collection("private_settings").doc("identity").set({
      email: "agency@example.com"
    });
    await db.collection("private_chats").doc("mgr_chat").collection("messages").doc("mgr_m1").set({
      senderId: ALICE_UID,
      recipientId: BOB_UID,
      participantIds: [ALICE_UID, BOB_UID],
      text: "hello",
      timestamp: new Date()
    });
    await db.collection("private_chats").doc("mgr_chat").collection("media_cleared").doc("mgr_m1").set({
      clearedAtMs: Date.now()
    });
    await db.collection("agencies").doc("ag_1").set({
      id: "ag_1", ownerUid: "agency_mgr_1", name: "Agency", status: "ACTIVE"
    });
  });

  const minted = { adminRole: "AGENCY_MANAGER", admin: true, role: "admin" };
  const mgr = testEnv.authenticatedContext("agency_mgr_1", minted).firestore();

  const refused = [
    ["another person's PRIVATE_HIDDEN user document", () => mgr.collection("users").doc(ALICE_UID).get()],
    ["another person's private_settings", () => mgr.collection("users").doc(ALICE_UID).collection("private_settings").doc("identity").get()],
    ["another person's blocks", () => mgr.collection("users").doc(ALICE_UID).collection("blocks").doc(BOB_UID).get()],
    ["a private chat message they are not in", () => mgr.collection("private_chats").doc("mgr_chat").collection("messages").doc("mgr_m1").get()],
    ["the staff-only media_cleared marker", () => mgr.collection("private_chats").doc("mgr_chat").collection("media_cleared").doc("mgr_m1").get()],
    ["another person's activity feed", () => mgr.collection("users").doc(ALICE_UID).collection("activity").doc("a1").get()]
  ];
  for (const [what, read] of refused) {
    let allowed = false;
    try {
      await read();
      allowed = true;
    } catch (e) {
      allowed = false;
    }
    assert.equal(allowed, false, `a minted AGENCY_MANAGER token must not read ${what}`);
  }

  // The write half of the same grant: a rename on someone else's profile.
  let wrote = false;
  try {
    await mgr.collection("users").doc(ALICE_UID).update({ displayName: "Renamed by an agency manager" });
    wrote = true;
  } catch (e) {
    wrote = false;
  }
  assert.equal(wrote, false, "a minted AGENCY_MANAGER token must not write another person's profile");

  // The work the role exists for, as far as these rules can see it: its own account, a public profile
  // and the agencies directory. Its agency actions are backend calls (HOST_APPLICATIONS and
  // AGENCY_ROLES_WRITE), which the rules never see.
  await assertSucceeds(mgr.collection("users").doc("agency_mgr_1").collection("private_settings").doc("identity").get());
  await assertSucceeds(mgr.collection("users").doc("agency_mgr_1").update({ displayName: "Agency Ltd", updatedAt: new Date() }));
  await assertSucceeds(mgr.collection("users").doc(BOB_UID).get());
  await assertSucceeds(mgr.collection("agencies").doc("ag_1").get());

  // The platform roles keep the wide path in the same minted shape, so the fix cannot pass by staff
  // having stopped working altogether.
  const superAdmin = testEnv.authenticatedContext("staff_uid", { adminRole: "SUPER_ADMIN", admin: true, role: "admin" }).firestore();
  await assertSucceeds(superAdmin.collection("users").doc(ALICE_UID).get());
  await assertSucceeds(superAdmin.collection("users").doc(ALICE_UID).collection("private_settings").doc("identity").get());
  await assertSucceeds(superAdmin.collection("users").doc(ALICE_UID).collection("blocks").doc(BOB_UID).get());
  await assertSucceeds(superAdmin.collection("private_chats").doc("mgr_chat").collection("messages").doc("mgr_m1").get());
  await assertSucceeds(superAdmin.collection("users").doc(ALICE_UID).update({ displayName: "Renamed by staff" }));

  // The two legacy forms on a token with no role claim keep the reach they had: that is the build that
  // predates the role, and dropping them would leave it with nothing.
  for (const claim of [{ admin: true }, { role: "admin" }]) {
    const legacy = testEnv.authenticatedContext("legacy_staff_uid", claim).firestore();
    await assertSucceeds(legacy.collection("users").doc(ALICE_UID).collection("private_settings").doc("identity").get());
  }

  // A normal account is unchanged: no reach into anyone else's documents, its own still open.
  // A third account, not BOB_UID: Bob is a participant in mgr_chat and may read that message.
  const plain = testEnv.authenticatedContext("plain_user_1").firestore();
  await assertFails(plain.collection("users").doc(ALICE_UID).collection("private_settings").doc("identity").get());
  await assertFails(plain.collection("private_chats").doc("mgr_chat").collection("messages").doc("mgr_m1").get());
  await assertSucceeds(plain.collection("users").doc("plain_user_1").collection("private_settings").doc("identity").get());
});
// Cross the server/Firestore boundary without fabricating a streams document in the test.
// Backend requests use the real bridge and REST serialization. Only cloud authorization
// is substituted, with the emulator's local admin credential, never a live service account.
test('a real backend stream publishes the row the live chat rules use', { timeout: 20_000 }, async (t) => {
  assert.equal(PROJECT_ID, 'demo-no-project', 'only run against the demo project');
  assert.equal(emulatorHost, '127.0.0.1', 'only run against a loopback emulator');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'start the emulator with firebase emulators:exec');
  const { createCallServer } = await import('./backend/src/server.js');
  const { FirebaseAdminBridge } = await import('./backend/src/firebaseAdminBridge.js');
  const host = 'wire_host';
  const viewer = 'wire_viewer';
  const other = 'wire_other';
  const emulator = `http://${emulatorHost}:${emulatorPort}`;
  const firestoreFetch = (url, init) => {
    const target = new URL(url);
    assert.equal(target.origin, 'https://firestore.googleapis.com');
    assert.ok(target.pathname.startsWith(`/v1/projects/${PROJECT_ID}/databases/(default)/documents/`));
    return fetch(`${emulator}${target.pathname}${target.search}`, init);
  };
  const bridge = new FirebaseAdminBridge({ env: { FIREBASE_PROJECT_ID: PROJECT_ID }, fetchImpl: firestoreFetch });
  // The Firestore emulator accepts its local Admin authorization token on REST calls.
  bridge.getAccessTokenForScope = async () => 'owner';
  const env = {
    FIREBASE_PROJECT_ID: PROJECT_ID,
    LIVEKIT_URL: 'wss://livekit.test.invalid',
    LIVEKIT_API_KEY: 'demo-key',
    LIVEKIT_API_SECRET: 'demo-secret',
    LOG_LEVEL: 'warn'
  };
  const { server, getLedger } = createCallServer({
    env,
    firebaseAdminBridge: bridge,
    fetchImpl: firestoreFetch,
    tokenVerifier: async (uid) => [host, viewer, other].includes(uid)
      ? { uid, name: `Token ${uid}`, email: `${uid}@example.invalid` } : null
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const ledger = await getLedger();
  const client = (uid) => testEnv.authenticatedContext(uid).firestore();
  for (const uid of [host, viewer, other]) {
    await ledger.ensureUser({ uid, displayName: uid, email: `${uid}@example.invalid` });
    await ledger.submitAgeVerification({ uid, displayName: uid, dob: '1999-03-15', acceptedTermsAt: 1000, acceptedPrivacyAt: 1000 });
    await ledger.reviewAgeVerification({ reviewerUid: host, targetUid: uid, decision: 'APPROVED' });
    await assertSucceeds(client(uid).doc(`users/${uid}`).set({
      uid, displayName: `Profile ${uid}`, underageLocked: false, ageVerified: false,
      ageVerificationStatus: 'UNVERIFIED', profileVisibility: 'PUBLIC',
      directMessagePermission: 'EVERYONE', createdAt: new Date(), updatedAt: new Date()
    }));
  }
  const post = async (route, body) => {
    const reply = await fetch(`http://127.0.0.1:${server.address().port}${route}`, {
      method: 'POST', headers: { Authorization: `Bearer ${host}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    return { status: reply.status, body: await reply.json() };
  };
  const started = await post('/api/streams', { title: 'Wire test', category: 'Test' });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  const streamId = started.body.stream.id;
  const stream = (uid) => client(uid).doc(`streams/${streamId}`);
  const postComment = (uid, id) => stream(uid).collection('messages').doc(id).set({
    senderId: uid, senderName: `Profile ${uid}`, originalText: 'hello from the client', timestamp: Date.now()
  });
  const live = await stream(viewer).get();
  assert.equal(live.exists, true, 'the HTTP create must have persisted the parent before returning');
  assert.equal(live.data().hostUid, host);
  assert.equal(live.data().status, 'LIVE');
  await assertSucceeds(postComment(viewer, 'before_block'));

  const blocked = await post(`/api/streams/${streamId}/block`, { viewerUid: viewer, blocked: true });
  assert.equal(blocked.status, 200, JSON.stringify(blocked.body));
  assert.equal(blocked.body.chatRowWritten, true);
  await assert.rejects(postComment(viewer, 'while_blocked'), { code: 'permission-denied' });
  await assertSucceeds(postComment(other, 'other_viewer'));
  assert.equal((await stream(other).collection('messages').doc('other_viewer').get()).exists, true);

  const unblocked = await post(`/api/streams/${streamId}/block`, { viewerUid: viewer, blocked: false });
  assert.equal(unblocked.status, 200, JSON.stringify(unblocked.body));
  assert.equal(unblocked.body.chatRowWritten, true);
  await assertSucceeds(postComment(viewer, 'after_unblock'));
});
