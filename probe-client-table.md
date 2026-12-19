# The client's own payload shapes against firestore.rules

Every row is a write the app really makes, copied field for field from the client code, with the
verdict the rule gives it. This is the gate for the failure a rules test cannot see: the rule is
correct and the client's payload is refused, so the write fails silently in the app while every
other test stays green.

Run it (needs the emulator, no credentials):

    npx -y firebase-tools@13 emulators:exec --only firestore --project demo-no-project "node probe-client.js"

The script exits non-zero when any row disagrees with its expectation, or when a row has no
expectation at all - a new payload cannot pass unmeasured. CI runs it in the `firestore-rules` job.

Seed: `users/bob_456` (displayName Bob, PUBLIC), `streams/s1` (hostUid alice_123), and
`users/alice_123/friends/bob_456` (the server creates that document when a request is accepted; the
client only ever updates the preview on one that exists).

| # | Client write (source) | Verdict |
|---|---|---|
| 1 | users create, signup payload (FirestoreChatService.kt:83-104) | ALLOW |
| 2 | users update, displayName+bio+country+updatedAt, bio only when the caller states it (updateUserProfileFields, FirestoreChatService.kt:673-687) | ALLOW |
| 3 | users update, profileVisibility+directMessagePermission+updatedAt (updatePrivacySettings, FirestoreChatService.kt:708-715) | ALLOW |
| 4 | users/{uid}/private_settings/preferences set (FirestoreChatService.kt:717-729) | ALLOW |
| 5 | users/{uid}/private_settings/identity set, email+dob (savePrivateIdentity, FirestoreChatService.kt:142-149) | ALLOW |
| 6 | users update, age+acceptedTermsAt+acceptedPrivacyAt+updatedAt (FirestoreChatService.kt:206-214) | ALLOW |
| 7 | age_verifications create, client payload (FirestoreChatService.kt:189-202) | ALLOW |
| 8 | private_chats/{chatId}/messages create, text payload (app/src/main/java/com/example/data/remote/FirestoreChatService.kt:1083-1088) | ALLOW |
| 9 | private_chats/{chatId}/messages create, paid payload hasPaidMedia+mediaKind (app/src/main/java/com/example/data/remote/FirestoreChatService.kt:1039-1046) | ALLOW |
| 10 | private_chats/{chatId}/protected create, paid media doc (app/src/main/java/com/example/data/remote/FirestoreChatService.kt:1046-1072) | ALLOW |
| 11 | calls create, callerName = the users document displayName (FirestoreCallSignalingService.kt:56-79) | ALLOW |
| 12 | calls create, callerName blank (local profile not synced) | **DENY**, on purpose |
| 13 | calls update, status+lastActorId+seq by the callee (FirestoreCallSignalingService.kt:91-104) | ALLOW |
| 14 | streams update, host sets blockedViewerUids (rule rejects direct writes: firestore.rules:737-739) | **DENY**, on purpose: the block is a server write (`POST /api/streams/:id/block`), because it also has to reach the room's token mint |
| 15 | streams/{id}/messages create, client payload (FirestoreChatService.kt:448-469) | ALLOW |
| 16 | reports create, LIVE_STREAM payload (FirestoreChatService.kt:538-553) | ALLOW |
| 17 | reports create, USER_PROFILE payload (FirestoreChatService.kt:576-590) | ALLOW |
| 18 | users/{uid}/friends/{friendUid} merge lastMessage+updatedAt (the preview write) | ALLOW |
| 19 | users update, vipActive on own profile | **DENY**, on purpose |
| 20 | users update, broadcastLevel on own profile | **DENY**, on purpose |

16 ALLOW, 4 DENY, and each DENY is a shape the client must not be able to send:

- **12** - the invitation has to carry the name on the caller's profile document, or it does not go
  out. A blank one would render an empty incoming-call screen on the callee's phone.
- **14** - the server owns the blocked-viewer list; a direct client write must be refused.
- **19, 20** - `vipActive` and `broadcastLevel` are claims the server computes from the subscription
  view and the badge level and writes onto the token. A profile document that accepts them from its
  owner is an entitlement anyone can grant himself the moment something reads it from there.

The client sends the real caller name since #615. The friends preview write in row 18 was refused
until #614 let the client update it.
