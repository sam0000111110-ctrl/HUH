const { initializeTestEnvironment } = require("@firebase/rules-unit-testing");
const { doc, setDoc, serverTimestamp, updateDoc } = require("firebase/firestore");
const fs = require("node:fs");
const ALICE = "alice_123", BOB = "bob_456";
const chatId = [ALICE, BOB].sort().join("_");
(async () => {
  const env = await initializeTestEnvironment({
    projectId: "demo-no-project",
    firestore: { rules: fs.readFileSync("./firestore.rules", "utf8"), host: "127.0.0.1", port: 8085 },
  });
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (c) => {
    const s = c.firestore();
    await s.doc(`users/${BOB}`).set({ uid: BOB, displayName: "Bob", profileVisibility: "PUBLIC" });
    await s.doc(`streams/s1`).set({ hostId: ALICE, title: "Live", status: "LIVE" });
    // The friends document is created by the server when a request is accepted; the client only ever
    // updates the preview on one that already exists, so the probe seeds it.
    await s.doc(`users/${ALICE}/friends/${BOB}`).set({
      friendUid: BOB, displayName: "Bob", status: "ACCEPTED", lastMessage: "تم قبول الصداقة الآن", updatedAt: new Date() });
  });
  const db = env.authenticatedContext(ALICE).firestore();
  const bob = env.authenticatedContext(BOB).firestore();
// What each row is supposed to be, from the client's own code: every one of these is a payload the
// app really sends, so a DENY here is a silent refusal in the app, not a rule doing its job. The
// three exceptions are shapes the client must NOT be able to send: a call invitation with no name
// (the client sends the profile name, and a blank one would render an empty incoming-call screen),
// and the two entitlement fields the profile must not accept.
const EXPECT = {
  "users create: signup payload": "ALLOW",
  "users update: displayName+bio+country+updatedAt": "ALLOW",
  "users update: profileVisibility+directMessagePermission+updatedAt": "ALLOW",
  "private_settings/preferences set": "ALLOW",
  "private_settings/identity set (email,dob)": "ALLOW",
  "users update: age-verification fields": "ALLOW",
  "age_verifications create: client payload": "ALLOW",
  "private message create: text payload": "ALLOW",
  "private message create: paid payload (hasPaidMedia)": "ALLOW",
  "protected create: paid media doc": "ALLOW",
  "calls create: client payload, callerName = profile name": "ALLOW",
  "calls create: same but callerName blank (profile not loaded)": "DENY",
  "calls update: status+lastActorId+seq by callee": "ALLOW",
  "streams update: host sets blockedViewerUids": "ALLOW",
  "stream message create: client payload": "ALLOW",
  "reports create: LIVE_STREAM payload": "ALLOW",
  "reports create: USER_PROFILE payload": "ALLOW",
  "friends preview write: lastMessage+updatedAt": "ALLOW",
  "users update: vipActive on own profile": "DENY",
  "users update: broadcastLevel on own profile": "DENY"
};

  const rows = [];
  async function t(label, fn) { try { await fn(); rows.push(["ALLOW", label]); } catch (e) { rows.push(["DENY ", label, String(e.code || e.message).slice(0,60)]); } }

  await t("users create: signup payload", () => setDoc(doc(db, "users", ALICE), {
    uid: ALICE, displayName: "Alice", ageVerified: false, ageVerificationStatus: "UNVERIFIED",
    isAdmin: false, isAgent: false, isHost: false, hostStatus: "NONE", subAgentsCount: 0,
    profileVisibility: "PUBLIC", directMessagePermission: "EVERYONE", underageLocked: false,
    createdAt: serverTimestamp(), updatedAt: serverTimestamp() }));
  await t("users update: displayName+bio+country+updatedAt", () => setDoc(doc(db, "users", ALICE), {
    displayName: "Alice", bio: "hi", country: "EG", updatedAt: serverTimestamp() }, { merge: true }));
  await t("users update: profileVisibility+directMessagePermission+updatedAt", () => setDoc(doc(db, "users", ALICE), {
    profileVisibility: "PUBLIC", directMessagePermission: "EVERYONE", updatedAt: serverTimestamp() }, { merge: true }));
  await t("private_settings/preferences set", () => setDoc(doc(db, "users", ALICE, "private_settings", "preferences"), {
    profileVisibility: "PUBLIC", directMessagePermission: "EVERYONE", showOnlineStatus: true, hideLocationInMatch: false, updatedAt: serverTimestamp() }, { merge: true }));
  await t("private_settings/identity set (email,dob)", () => setDoc(doc(db, "users", ALICE, "private_settings", "identity"), {
    email: "a@x.y", dob: "1990-01-01", updatedAt: serverTimestamp() }, { merge: true }));
  await t("users update: age-verification fields", () => setDoc(doc(db, "users", ALICE), {
    age: 36, acceptedTermsAt: serverTimestamp(), acceptedPrivacyAt: serverTimestamp(), updatedAt: serverTimestamp() }, { merge: true }));
  await t("age_verifications create: client payload", () => setDoc(doc(db, "age_verifications", ALICE), {
    userId: ALICE, displayName: "Alice", email: "a@x.y", dob: "1990-01-01", ageYears: 36, status: "PENDING_REVIEW",
    acceptedTermsAt: serverTimestamp(), acceptedPrivacyAt: serverTimestamp(), submittedAt: serverTimestamp() }));
  const msg = (extra) => ({ senderId: ALICE, recipientId: BOB, participantIds: [ALICE, BOB], textColorHex: "#FFFFFF",
    bgColorHex: "#1E1B2E", mediaPriceCoins: 0, isUnlocked: false, unlockProgress: 0, isVoiceMessage: false,
    voiceDurationSeconds: 5, callLogIsVideo: false, callLogDurationSeconds: 0, timestamp: Date.now(), text: "hi", ...extra });
  await t("private message create: text payload", () => setDoc(doc(db, "private_chats", chatId, "messages", "m1"), msg({})));
  await t("private message create: paid payload (hasPaidMedia)", () => setDoc(doc(db, "private_chats", chatId, "messages", "m2"),
    msg({ mediaPriceCoins: 50, hasPaidMedia: true, mediaKind: "video", id: "m2" })));
  await t("protected create: paid media doc", () => setDoc(doc(db, "private_chats", chatId, "protected", "m2"), {
    senderId: ALICE, recipientId: BOB, participantIds: [ALICE, BOB],
    mediaUri: `https://x/paid_media/${chatId}/${ALICE}/m2.jpg`,
    mediaPriceCoins: 50, createdAt: serverTimestamp(),
    // The real shape: the seller's own folder in this chat, named after the message.
    mediaStoragePath: `paid_media/${chatId}/${ALICE}/m2.jpg` }));
  const call = (name) => ({ callId: "c1", roomName: "room_x", callerId: ALICE, callerName: name, calleeId: BOB,
    callType: "AUDIO", status: "DIALING", updatedAt: Date.now() });
  await t("calls create: client payload, callerName = profile name", () => setDoc(doc(db, "calls", "c1"), call("Alice"), { merge: true }));
  await t("calls create: same but callerName blank (profile not loaded)", () => setDoc(doc(db, "calls", "c2"), call("")));
  await t("calls update: status+lastActorId+seq by callee", () => setDoc(doc(bob, "calls", "c1"), {
    status: "RINGING", lastActorId: BOB, updatedAt: Date.now(), seq: 2 }, { merge: true }));
  await t("streams update: host sets blockedViewerUids", () => setDoc(doc(db, "streams", "s1"), { blockedViewerUids: [BOB] }, { merge: true }));
  await t("stream message create: client payload", () => setDoc(doc(db, "streams", "s1", "messages", "sm1"), {
    senderId: ALICE, senderName: "Alice", originalText: "hi", timestamp: Date.now() }));
  await t("reports create: LIVE_STREAM payload", () => setDoc(doc(db, "reports", "r1"), {
    reportType: "LIVE_STREAM", streamId: "s1", streamTitle: "Live", hostName: "Alice", reporterId: ALICE,
    reporterName: "Alice", reason: "x", details: "", status: "PENDING_REVIEW", createdAt: serverTimestamp() }));
  await t("reports create: USER_PROFILE payload", () => setDoc(doc(db, "reports", "r2"), {
    reportType: "USER_PROFILE", targetUserId: BOB, targetUserName: "Bob", reporterId: ALICE,
    reporterName: "Alice", reason: "x", details: "", status: "PENDING_REVIEW", createdAt: serverTimestamp() }));
  await t("friends preview write: lastMessage+updatedAt", () => setDoc(doc(db, "users", ALICE, "friends", BOB), {
    lastMessage: "hi", updatedAt: serverTimestamp() }, { merge: true }));
  // The two fields the profile must not accept from its owner: they are claims the server computes.
  await t("users update: vipActive on own profile", () => updateDoc(doc(db, "users", ALICE), {
    vipActive: true, updatedAt: serverTimestamp() }));
  await t("users update: broadcastLevel on own profile", () => updateDoc(doc(db, "users", ALICE), {
    broadcastLevel: 9, updatedAt: serverTimestamp() }));
  for (const r of rows) console.log(r[0], r[1], r[2] ? "| " + r[2] : "");
  const unknown = rows.filter(([, label]) => !EXPECT[label]);
  const wrong = rows.filter(([got, label]) => EXPECT[label] && EXPECT[label] !== got.trim());
  if (unknown.length > 0) {
    console.log(`\n${unknown.length} row(s) with no expectation: add them to EXPECT so a new payload cannot pass unmeasured`);
    for (const [, label] of unknown) console.log(`  ${label}`);
  }
  if (wrong.length > 0) {
    console.log(`\n${wrong.length} row(s) disagreed with the expected verdict:`);
    for (const [got, label] of wrong) console.log(`  expected ${EXPECT[label]}, got ${got.trim()}: ${label}`);
  }
  if (unknown.length === 0 && wrong.length === 0) {
    console.log(`\n${rows.length} rows, all as expected`);
  }
  process.exitCode = unknown.length === 0 && wrong.length === 0 ? 0 : 1;
  await env.cleanup();
})();
