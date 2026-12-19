# Firestore rules: the diff from the deployed 2 December ruleset to main

What this answers: the live ruleset was last verified on 13 December as `015b67d1`, the rules deployed on 2 December, and the file has moved a
long way since. This is the diff, rule by rule, with what each change now refuses, which reads and writes
the app and the backend actually make against that collection, and whether deploying it is safe as it
stands. It is a review document, not a deploy: nothing here is applied to any project.

Verdicts are one of three, and they are about **deploying the new rules**, not about the code:

- **safe** - the client and the server at this commit already do what the rule requires, and the rule only
  narrows what a hostile client could do.
- **needs a client that carries the change** - the rule refuses something a build older than this one
  writes. Deploy it with a build at or after the named commit, not before.
- **risky without a staged test** - the failure it can cause is a legitimate user action refused, and the
  only way to know is to try that action on a real account before the rules go live.

## How the baseline was established, and what was not done

- **The live ruleset was last verified on 13 December as `015b67d1`, from main `945fdc6`.** That value is
  recorded in the repository, not remembered: `docs/PRODUCTION_READINESS.md` records it as the deployed
  ruleset, but does not establish that it remains current today.
- **The file at `945fdc6` is byte-identical to the file at `15732014`**, the last commit that touched
  `firestore.rules` before that evening's deploy: the two blobs have the same md5
  (`99558598d455fc62df7b8bd2573e7552`). So "the 2 December content" is one unambiguous file whichever of
  the two commits you ask for it at, and the diff below is against that file.
- **main at the time of writing is `3e37b89b`.**
- **Size of the change:** `firestore.rules` went from 302 lines to 855, 670 insertions and 117 deletions,
  across 44 commits between 2 December and 17 December.
- **There was no fresh live read.** This environment has no Firebase or Firestore action (the tool
  surface has none), and security rules live in the Firebase Rules API, which nothing here can
  authenticate to. The vault holds the project's Admin SDK key, but a vault item fills a sign-in page: it
  does not hand a key to a program, and the Admin SDK's own APIs do not read security rules anyway. So
  this is a **git-history diff**: it says what deploying main would change, and it does not claim that
  `015b67d1` is still active today; the ID was last verified on 13 December.
- **The repository's own rules suite was not run** (`scripts/run-rules-tests.sh` needs the Firebase
  emulator and its jars, which are not installed here). Everything below is read from the two rule files
  and from the call sites named in each section, not from a green test run.

## 1. Changes that apply to every rule

| What | 2 December | main | Commit |
|---|---|---|---|
| The staff predicate | `isAdmin()`: `admin` claim, `role` claim, `adminRole` in four values including `AGENCY_MANAGER`, or `isAdmin == true` on the caller's own user document | `isStaff()`: `adminRole` in three values, and the two older claim forms only on a token that carries no `adminRole` at all | `#861`, `#979`, `#1030` |
| A role change reaches a live token | not modelled: a demoted admin kept every staff site for up to an hour, the life of an ID token | `staffTokenIsCurrent()` compares the token's `adminRoleChangedAtMs` with `staff_authority/{uid}.changedAtMs`, which only the Admin SDK writes | `#1007` |
| A ban reaches an open listener | the token claim only, evaluated when a listener opens | `accountNotRevoked()` compares the token's `auth_time` with `accessRevokedAtMs` on the user document, on the user get, the collection-group message read, and private and match message reads | `#683` |
| A user's own messages in one query | no collection-group rule at all, so one listener per chat | a collection-group rule over `messages`, readable when the reader is in the document's own `participantIds` | `#562` |
| Money fields on a profile create | the create rule had no money check | `profileHasNoMoneyFields()` refuses seven balance fields at signup | `#70` |
| Profile update | a denylist of 25 field names | an allowlist of 13, `clientWritableProfileFields()` | `#1007`, `#1070` |
| Paid-video price band | literals 50..600 in the rule | `config/paidVideo` published by the backend at startup, trusted only inside the absolute band, falling back to the literals | `#505`, `#539` |

Where these live.

- The staff predicate is `isStaff` at `firestore.rules:177`.

- The token check is `staffTokenIsCurrent` at `firestore.rules:172`.

- The revocation check is `accountNotRevoked` at `firestore.rules:23`.

- The collection-group match over `messages` is at `firestore.rules:324`.

- The create check is `profileHasNoMoneyFields` at `firestore.rules:196`.

- The allowlist is `clientWritableProfileFields` at `firestore.rules:277`.

- The price band helper is `paidVideoBoundsDocument` at `firestore.rules:119`.

Three reasons behind the staff change, because they are the ones that get re-litigated. A document field
was a second source of authority for a role. `AGENCY_MANAGER` holds two backend permissions and no money
capability, so admitting it to these rules let it read every user's document and every private message
for nothing. And `AGENCY_MANAGER` tokens are minted with the legacy `admin` and `role` claims set as well,
so the legacy forms could not stay a grant in their own right once the role was excluded.

Two costs come with the narrowing, both billable reads rather than correctness: `accountNotRevoked` does
an `exists()` and a `get()` on the user document for each read it guards, and `staffTokenIsCurrent` does
one `get()` per staff check.

## 2. Collection by collection

### `users/{userId}`

| Rule | 2 December | main | Commit | Verdict |
|---|---|---|---|---|
| `get` | owner, admin, or any signed-in user when `profileVisibility != PRIVATE_HIDDEN` | the same, with the staff predicate and `accountNotRevoked(reader)` | `#683`, `#979` | safe |
| `list` | admin, or any signed-in user over `profileVisibility == 'PUBLIC'` | staff, or the same public read | `#979` | safe |
| `create` | owner, with the field checks, no money check | owner, with `profileHasNoMoneyFields()` | `#70` | safe |
| `update` | the admin predicate **or** owner with a 25-name denylist | staff against the same allowlist as the owner, or owner against the 13-field allowlist | `#1007`, `#1070` | safe, and the tightest change in the file: a field the app adds later without adding it here is refused, silently, for every user |
| `delete` | owner or admin | refused for everyone, `firestore.rules:343` | `#596` | safe |
| `private_settings/*`, `blocks/*` | owner or admin | owner or staff | `#979` | safe |
| `badges/*` | read any signed-in, write owner or admin | unchanged apart from staff | `#979` | safe |
| `activity/*` read | any signed-in user | owner or staff | `#682` | safe, and this closes a collection that would have become a public presence feed the day something wrote it |
| `friends/*` create, update, delete | either party could create, update and delete a friend document, with `status` in four values | create and delete are staff-only; the owner may update exactly `lastMessage` and `updatedAt`, with the server's own timestamp | `#556`, `#614` | needs a client that carries the change |

Where the app touches these: the sign-in write is `syncUserOnSignIn` at `FirestoreChatService.kt:69`, the
email and date-of-birth move is `savePrivateIdentity` at `FirestoreChatService.kt:142`, the profile save
is `updateUserProfileFields` at `FirestoreChatService.kt:661` with
`updateUserProfileFieldsPartial` at `FirestoreChatService.kt:633`, the privacy save is
`updatePrivacySettings` at `FirestoreChatService.kt:695`, and the age submission is
`submitAgeVerification` at `FirestoreChatService.kt:174`. All five write fields on the 13-name list and
nothing else.

For friends, the only client write left is the preview line, built by `friendsPreviewLine` at
`app/src/main/java/com/example/data/remote/FirestoreChatService.kt:1281` and written as an update. Accept, block and remove are backend endpoints,
and the backend writes both copies of the friendship with the Admin SDK, which these rules do not apply
to. **A build from before `#556` creates the document itself and is refused.** The build at this commit
does not.

### `matches/{matchId}`

| Rule | 2 December | main | Commit | Verdict |
|---|---|---|---|---|
| `create` | any signed-in user who names themselves in `participantIds` | refused for clients | `#682` | safe |
| `update` | admin, or a participant who does not touch `participantIds`/`createdAt` | refused for clients | `#1081` | safe |
| `read` | participant or admin | participant or staff, plus the revocation check | `#683`, `#979` | safe |
| `messages` create | sender, text 1..2000, participant | the same, and a message may not carry `mediaUri` | `#815` | safe |

Nothing in the app creates or updates a match: the two references are reads, and the pairing route writes
the row with the Admin SDK. The match message payload is `sendMessage` at `FirestoreChatService.kt:299`,
which builds no media field. The refusal of `mediaUri` on this path is at `firestore.rules:431`.

### `private_chats/{chatId}/messages/{messageId}`

| Rule | 2 December | main | Commit | Verdict |
|---|---|---|---|---|
| `create` | sender, `participantIds` a list containing the sender and the recipient | the same plus: exactly two participants and only the pair, sender not equal to recipient, the chat id is the two uids, the recipient exists and their own DM settings accept the sender, the media paths name the sender's own folder for this message, and the server-owned fields are refused | `#593`, `#627`, `#633`, `#648`, `#682`, `#793`, `#815` | safe |
| `update` | a participant, against a denylist of 17 field names, with the recipient allowed to set `isUnlocked` | exactly `translatedText` (the author's own, `senderId` only) or exactly `translatedTextFor` (each participant's own key only, bounded to the participant count), `firestore.rules:542-550` | `#629` | safe |
| `delete` | sender or admin | sender or staff | `#979` | safe |

The send is `sendPrivateMessage` at `app/src/main/java/com/example/data/remote/FirestoreChatService.kt:1024`, and the chat id is the two uids sorted
and joined. The only message update the app makes is `updatePrivateMessageTranslation` at
`FirestoreChatService.kt:1142-1151`, which writes the reader's own entry in `translatedTextFor`.

The only delete the app makes is `clearOwnPrivateChatMessages` at `app/src/main/java/com/example/data/remote/FirestoreChatService.kt:1156`.

The DM clause is a new refusal with a user-visible consequence: a send to someone whose settings exclude
you now fails instead of arriving. That is the feature, and the app already reports a refused write. The
`update` row is the one that needs a matching build: **any build from before the server-side paid-media
charge writes `isUnlocked` and `unlockProgress` from the client and is refused.** The build at this commit
writes neither.

### `private_chats/{chatId}/protected/{messageId}` - absent from ruleset `015b67d1` (last verified live on 13 December)

| Rule | 2 December | main | Commit | Verdict |
|---|---|---|---|---|
| the whole subcollection | no rule exists, so the default applies and every client read and write is refused | read: the sender only; create: the sender, with the pair shape, the recipient's DM clause, a price inside the band for the kind, and the media paths pinned to this seller's own object; delete: the sender; and no update rule at all, so after creation only the Admin SDK writes it | `#50`, `#626`, `#627`, `#633`, `#643`, `#648`, `#867`, `#909` | the known gap |

If the live project still uses ruleset `015b67d1`, this is the subcollection that fails against it. The rule block starts at the `protected` match, `firestore.rules:557`. The app's write is the first
thing `sendPrivateMessage` does, at `app/src/main/java/com/example/data/remote/FirestoreChatService.kt:1024`: the payload document is awaited
before the message is written, so a refusal there returns a failed send rather than a message without its
image. A seller sees "not sent", not
a broken chat.

It is also why deploying the rules is safe while the paid-media flag is off: nothing user-facing depends
on the subcollection until the flag turns the path on.

### `private_chats/{chatId}/media_cleared/{messageId}` and `unlocks/{unlockId}` - both absent on 2 December

| Rule | main | Commit | Who calls it | Verdict |
|---|---|---|---|---|
| `media_cleared` | read: staff only; write: refused for everyone | `#626` | written by the backend after it scores the upload (`backend/src/chatMediaClearance.js`); no client reads it | safe |
| `unlocks` | read: the buyer named on the document, nobody else | `#133` | the buyer's app reads its own stage progress in `paidMediaUnlockProgress` at `app/src/main/java/com/example/data/remote/FirestoreChatService.kt:1010`; the server writes it | safe |

The two blocks are at `firestore.rules:651` for `media_cleared` and `firestore.rules:658` for `unlocks`.

### `calls/{callId}`

| Rule | 2 December | main | Commit | Verdict |
|---|---|---|---|---|
| `create` | caller, callee not the caller, `callType` in two values | the same plus: the callee's profile exists, neither party has blocked the other, and `callerName` equals the caller's own profile `displayName` | `#596` | safe, with one edge: a caller who renames themselves between reading their own name and writing the invitation is refused |
| `update` | either party, against a denylist of four identity fields | six fields: `status`, `lastActorId`, `updatedAt`, `seq`, `callerName`, `callType` | `#1081` | safe |
| `delete` | admin | staff | `#979` | safe |

The two client writes are in the calls signalling service: the invitation at
`FirestoreCallSignalingService.kt:79` and the state update at `FirestoreCallSignalingService.kt:103`, and
the six-field allowlist is exactly those two payloads. The retried invitation is a
merge, which is an update on the second attempt, and `callerName` is on the list for that reason.

### `streams/{streamId}` and `streams/{streamId}/messages/{messageId}`

| Rule | 2 December | main | Commit | Verdict |
|---|---|---|---|---|
| stream `create` | any signed-in user who names themselves as `hostId` with a title | refused for clients | `#595` | safe |
| stream `update` | host or admin, against a denylist of two fields | host or staff, and only `title` | `#1081` | safe |
| stream `delete` | host or admin, on `hostId` | host or staff, on `hostUid`, read through a guarded `exists()` | `#1002` | safe |
| message `create` | sender, `senderId`, `originalText` 1..1000 | the same plus: not blocked by the host, `senderName` equals the sender's own profile name and the profile must exist, `isGift` only false, no `giftEmoji`, `senderVip` only with the token claim, `senderLevel` only equal to the token's, and no VIP sticker label in the text | `#49`, `#286`, `#381`, `#384`, `#387`, `#596` | safe, with one behaviour change |

The stream row is written by the backend on start, on every block change and on end; no client creates it,
and the app's only reference to it is a listener for the blocked-viewer list. The comment send is
`sendStreamMessage` at `FirestoreChatService.kt:434`, and the VIP flag it sends comes from the token's
claims through `senderVipField` at `app/src/main/java/com/example/data/remote/FirestoreChatService.kt:1234`.

The behaviour change: an account with no profile document can no longer post in a stream chat. `#596`
turned a missing document from "allowed" into "refused", which closed the hole where deleting your profile
let you post under anyone's name. Sign-in creates the document, so this only refuses an account that never
completed sign-in.

### `reports/{reportId}`, `age_verifications/{userId}`, `payout_requests/{requestId}`, `agencies/{agencyId}`

| Rule | 2 December | main | Commit | Verdict |
|---|---|---|---|---|
| `reports` | read own or admin, create own `PENDING_REVIEW` | the same with the staff predicate | `#979` | safe |
| `age_verifications` `create` | allowed unless the user document exists and says `underageLocked == true`, so a missing document or a missing field let the application through | the user document must exist and `underageLocked` must be present and false | `#792` | risky without a staged test |
| `payout_requests` `create` | any signed-in user could file a payout row with their own numbers | refused for clients | `#594` | safe |
| `agencies` write | admin | staff | `#979` | safe |

The reports the app files are `submitStreamModerationReport` at `FirestoreChatService.kt:530` and
`submitUserProfileReport` at `FirestoreChatService.kt:568`.

The age rule is the one to test before it goes live. Fail-closed is the right direction, and the reason is
in the rule: the field exists to stop an account acting, so an absent one is a mirror that has not landed
rather than a licence. But an account whose user document predates the field cannot submit age
verification at all until the backend's mirror writes it. For a launch of new accounts the signup payload
writes it, so this is one real account to check, not a blocker.

Two of these collections are guarded by rules and written by nothing. Payouts live in Postgres, and no
reference to a Firestore `payout_requests` collection survives in `app/` or `backend/src`. The agency path
is entirely backend calls. Those two rules are the refusal that closed a hole, kept against a collection
with no writer; they cost nothing and they stay.

## 3. What deploying it changes for a phone that is already running an older build

Four rows can refuse a legitimate action from a build older than the rule:

1. **Friends** (`#556`): an old build creates the friend document itself, and accept, block and remove are
   client writes there. Refused.
2. **Paid-media unlock** (`#629`): an old build writes `isUnlocked` and `unlockProgress` on the message.
   Refused - and it would be refused earlier anyway, by the missing `protected` rule.
3. **Profile update** (`#1070`): an old build writing any field outside the 13 is refused. The 13 are
   derived from what this app writes, so this is only a risk for a build older than the list.
4. **Stream chat with no profile document** (`#596`): refused.

Nothing else in the diff refuses a write the app at this commit makes. Everything else narrows what a
hostile client could do, and the app never did those things.

## 4. Deploy order

1. **Deploy the rules with, or before, the build you install.** They are in the same repository and the
   same release; the only case where the order matters is an older build on a phone, and section 3 lists
   what it would lose.
2. **Deploy the indexes in the same command:** `firebase deploy --only firestore:rules,firestore:indexes`
   from `~/HUH`. The indexes are what the backend's collection-group queries need, and
   `backend/test/firestoreIndexes.test.js` keeps the file in step with the code.
3. **Check the ruleset id afterwards.** The Firebase console shows the active ruleset id per database;
   after a deploy it is a new id, not `015b67d1`. That id is the only proof the deploy landed, and it is
   worth recording in `docs/PRODUCTION_READINESS.md` the way the 2 December one was.
4. **What to test first, in this order**, because each one crosses a rule this diff changed: sign in (user
   document create and heal), edit the profile and save (the allowlist), send a private text (the pair
   shape and the DM clause), post in a stream chat (the name and the profile), accept a friend request
   (server-written), and only then a paid image with the paid-media flag on (the `protected` path).

## 5. What this document does not know

- **The live project's current ruleset is unverified; `015b67d1` was last verified on 13 December.** The baseline
  comes from the repository's own record. If someone deployed rules from a branch after 2 December, the
  baseline is wrong and so is the diff; the console's ruleset id settles it in one look.
- **Whether the rules pass their own suite at this commit.** They are exercised in CI, and the suite was
  not run here.
- **What real documents look like.** The age and profile rows above reason from the app's payloads, not
  from a dump of the live database. `node backend/scripts/scrubIdentity.mjs` and the console's own queries
  are the way to see the real shapes before relying on a fail-closed rule.
