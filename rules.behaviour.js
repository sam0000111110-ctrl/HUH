const { initializeTestEnvironment } = require("@firebase/rules-unit-testing");
const { doc, setDoc, getDoc, collection, query, orderBy, limitToLast, getDocs, where, serverTimestamp } = require("firebase/firestore");
const { ref, uploadBytes, getBytes } = require("firebase/storage");
const fs = require("node:fs");
let env;
const ALICE = "alice_123", BOB = "bob_456", CAROL = "carol_789", DAVE = "dave_000";
const db = (u) => env.authenticatedContext(u).firestore();
const st = (u) => env.authenticatedContext(u).storage();
const results = [];
async function check(label, fn) {
  try { await fn(); results.push([label, "ALLOW", ""]); }
  catch (e) { results.push([label, "DENY", String(e.code || e.message || e).slice(0, 90)]); }
}
(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-no-project",
    firestore: { rules: fs.readFileSync("./firestore.rules", "utf8"), host: "127.0.0.1", port: 8085 },
    storage: { rules: fs.readFileSync("./storage.rules", "utf8"), host: "127.0.0.1", port: 9199 },
  });
  await env.clearFirestore();
  const chatId = [ALICE, BOB].sort().join("_");

  const clientCreate = { uid: CAROL, displayName: "Carol", ageVerified: false, ageVerificationStatus: "UNVERIFIED",
    isAdmin: false, isAgent: false, isHost: false, hostStatus: "NONE", subAgentsCount: 0,
    profileVisibility: "PUBLIC", directMessagePermission: "EVERYONE",
    createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
  await check("1. fresh signup: client createPayload on users/{uid}", () => setDoc(doc(db(CAROL), "users", CAROL), clientCreate));

  const verPayload = { userId: CAROL, displayName: "Carol", email: "c@x.y", dob: "1990-01-01", ageYears: 36,
    status: "PENDING_REVIEW", acceptedTermsAt: serverTimestamp(), acceptedPrivacyAt: serverTimestamp(), submittedAt: serverTimestamp() };
  await check("2. same fresh account submits age verification (client payload)", () => setDoc(doc(db(CAROL), "age_verifications", CAROL), verPayload));
  await check("3. profile gains underageLocked:false, then same submit", async () => {
    await setDoc(doc(db(CAROL), "users", CAROL), { underageLocked: false, updatedAt: serverTimestamp() }, { merge: true });
    await setDoc(doc(db(CAROL), "age_verifications", CAROL), verPayload);
  });

  await env.withSecurityRulesDisabled(async (c) => {
    const s = c.firestore();
    await setDoc(doc(s, "users", ALICE), { uid: ALICE, displayName: "Alice", profileVisibility: "PUBLIC" });
    await setDoc(doc(s, "users", BOB), { uid: BOB, displayName: "Bob", profileVisibility: "PUBLIC" });
    await setDoc(doc(s, "private_chats", chatId, "messages", "m1"), { senderId: ALICE, recipientId: BOB, participantIds: [ALICE, BOB], text: "hi", timestamp: new Date() });
  });
  await check("4. thread listener AS SHIPPED (orderBy timestamp only)", () =>
    getDocs(query(collection(db(ALICE), "private_chats", chatId, "messages"), orderBy("timestamp"), limitToLast(200))));
  await check("5. thread listener WITH whereArrayContains(participantIds, uid) added", () =>
    getDocs(query(collection(db(ALICE), "private_chats", chatId, "messages"), where("participantIds", "array-contains", ALICE), orderBy("timestamp"), limitToLast(200))));

  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  const meta = { contentType: "image/jpeg" };
  await check("6. STRANGER uploads into another pair's chat folder: private_chats/A_B/carol/x.jpg", () =>
    uploadBytes(ref(st(CAROL), `private_chats/${chatId}/${CAROL}/x.jpg`), bytes, meta));
  await check("7. ALICE (a real participant) can then read that planted object", () => getBytes(ref(st(ALICE), `private_chats/${chatId}/${CAROL}/x.jpg`)));
  await check("8. unrelated DAVE cannot read it", () => getBytes(ref(st(DAVE), `private_chats/${chatId}/${CAROL}/x.jpg`)));
  await check("9. stranger writes delivered_paid/{chatId}/x.jpg (should be impossible)", () =>
    uploadBytes(ref(st(CAROL), `delivered_paid/${chatId}/x.jpg`), bytes, meta));
  await check("10. seller uploads paid_media into a chat they are not in", () =>
    uploadBytes(ref(st(CAROL), `paid_media/${chatId}/${CAROL}/v.mp4`), bytes, { contentType: "video/mp4" }));
  await check("11. owner uploads normal chat media to their own chat path", () =>
    uploadBytes(ref(st(ALICE), `private_chats/${chatId}/${ALICE}/ok.jpg`), bytes, meta));

  for (const [l, r, e] of results) console.log(`${r.padEnd(5)} ${l}${e ? "  | " + e : ""}`);
  await env.cleanup(); process.exit(0);
})().catch((e) => { console.error("HARNESS FAILURE", e); process.exit(1); });
