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
| 1 | users create, signup payload (FirestoreChatService.kt:79-100) | ALLOW |
| 2 | users update, displayName+bio+country+updatedAt (updateUserProfileFields, :636-646) | ALLOW |
| 3 | users update, profileVisibility+directMessagePermission+updatedAt (updatePrivacySettings, :660-670) | ALLOW |
| 4 | users/{uid}/private_settings/preferences set (:670-682) | ALLOW |
| 5 | users/{uid}/private_settings/identity set, email+dob (savePrivateIdentity, :134-142) | ALLOW |
| 6 | users update, age+acceptedTermsAt+acceptedPrivacyAt+updatedAt (:197-206) | ALLOW |
| 7 | age_verifications create, client payload (:195) | ALLOW |
| 8 | private_chats/{chatId}/messages create, text payload (:942-970) | ALLOW |
| 9 | private_chats/{chatId}/messages create, paid payload hasPaidMedia+mediaKind (:942-975) | ALLOW |
| 10 | private_chats/{chatId}/protected create, paid media doc (:958-985) | ALLOW |
| 11 | calls create, callerName = the users document displayName (:50-63) | ALLOW |
| 12 | calls create, callerName blank (local profile not synced) | **DENY**, on purpose |
| 13 | calls update, status+lastActorId+seq by the callee (:68-82) | ALLOW |
| 14 | streams update, host sets blockedViewerUids (setStreamViewerBlocked, :472-489) | **DENY**, on purpose: the block is a server write (`POST /api/streams/:id/block`), because it also has to reach the room's token mint |
| 15 | streams/{id}/messages create, client payload (:437-447) | ALLOW |
| 16 | reports create, LIVE_STREAM payload (:535-552) | ALLOW |
| 17 | reports create, USER_PROFILE payload (:570-588) | ALLOW |
| 18 | users/{uid}/friends/{friendUid} merge lastMessage+updatedAt (the preview write) | ALLOW |
| 19 | users update, vipActive on own profile | **DENY**, on purpose |
| 20 | users update, broadcastLevel on own profile | **DENY**, on purpose |

18 ALLOW, 3 DENY, and each DENY is a shape the client must not be able to send:

- **12** - the invitation has to carry the name on the caller's profile document, or it does not go
  out. A blank one would render an empty incoming-call screen on the callee's phone.
- **19, 20** - `vipActive` and `broadcastLevel` are claims the server computes from the subscription
  view and the badge level and writes onto the token. A profile document that accepts them from its
  owner is an entitlement anyone can grant himself the moment something reads it from there.

Two rows used to be failures and are now ALLOW: row 12's payload is refused by design and the client
sends the real name since #615; row 18 was refused until #614 widened the friends rule for the
preview line.
