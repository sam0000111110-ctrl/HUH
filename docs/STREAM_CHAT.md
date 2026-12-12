# Stream chat: who writes what, and why

Stream chat is a Firestore channel (`streams/{streamId}/messages`) moderated by rules that need two
facts a Firestore rule cannot learn on its own: **who hosts the room** and **which viewers the host
has blocked**. This file records where those facts live, which process owns them, and why the fix
below was chosen over the other plausible one.

## The defect this replaces

The message rule read `get(/databases/$(database)/documents/streams/$(streamId))`. No client could
create that document (`allow create: if false`), and nothing in `backend/src` wrote it: the engine
keeps a live room in memory (`realtimeEngine.streams`) and Postgres keeps the broadcast session. So
in production the document never existed, `get()` on a missing document is an evaluation error, and
an error in a rule is a refusal. Every comment was refused. The same document was what the host-only
rules read, so the host could not clear the chat or block anyone either, and the test that covered
the rule seeded the document with `withSecurityRulesDisabled` and asserted against a document
production never had.

Three smaller defects came out of the same area: the rules read `hostId` while the engine's record
carries `hostUid`, the listener read the **oldest** 300 comments rather than the newest, and the
comment path posted the local profile name where the rule demands the Firestore `displayName`.

## The two routes, and the one taken

**Route A, taken: the backend writes the row the rules read.** `publishStreamChatRow` in
`backend/src/server.js` writes `streams/{streamId}` with `hostUid`, `hostName`, `title`, `roomName`,
`status`, `blockedViewerUids`, `startedAtMs` and `updatedAtMs`. It is called when a broadcast starts
(before the host is handed a token), on every block change, and when a stream ends.

**Route B, rejected: let the host's client create the row.** The rules could then verify the host by
reading the row the host itself wrote. That is the hole the rule's own comment forbids: a client that
can create `streams/{id}` can publish a stream under any `hostUid` with any title, and every client
reads those rows as truth. The block list has the same problem twice over - a client-written block
list is a client deciding who may speak in someone else's room, and it never reaches the room's token
mint.

Why Route A holds the security property: the block list now has exactly one writer (the server), it
is written by the only party that knows who hosts the room, and the same call reaches
`joinBroadcast`, which refuses a blocked viewer a new LiveKit token. Before this, nothing wrote
`stream.blockedViewerUids` at all, so the token-side refusal never fired even when the host believed
a viewer was blocked.

Why it is less likely to drift: the rules no longer require the row to exist in order to work. The
message rule asks "is this uid in the block list", through `streamViewerIsBlocked`, which checks
`exists()` first and treats a missing row as an empty list. Every recorded block implies a row that
carries it, so a blocked viewer is always refused; a missing row means no block was ever recorded,
which is exactly when nobody should be refused. A failed row write costs moderation, not the
feature. The same guard gives `streamHostUid` for the host-only paths: with no row, nobody is named
as host and those paths refuse instead of erroring.

The rules also keep the list out of a client's hands: the host may update their own room's
presentation, but `hostUid` and `blockedViewerUids` are not in the set of fields they may touch, so
there is no second writer to drift from the server's copy.

## The block is a server call

`POST /api/streams/:id/block` (host only, checked against the engine's record) updates the room's
in-memory block list and the Firestore row in one request, and answers with the list it applied plus
`chatRowWritten`. The app used to write the field straight into Firestore on a row that did not
exist, so the update failed and the rule refused every comment in the room on top of it.

## Gift lines are written by the server

A chat line marked `isGift` makes every viewer play an animation, so it is a money-backed claim. The
message rule now refuses a client that stamps `isGift: true` or `giftEmoji` (an explicit `isGift:
false` still posts, so an app that always sends the flag keeps working). The server writes the line
itself in `POST /api/wallet/gift`, in the request that charged the buyer, under the profile
`displayName` the rule would have demanded. The wording stays the app's, because it is localized
there, and arrives as `lineText`; `linePosted` on the answer tells the buyer when the line did not
appear. A replayed gift writes no second line.

## What this does not fix

- `streams/{streamId}` is readable by any signed-in user, so the block list is visible to them. The
  app reads it to close a blocked viewer's screen, so it has to stay readable; narrowing it would
  need a per-viewer document. Unchanged by this work.
- `status` on the row is informational. No rule reads it, and a room the engine ends without going
  through `endStreamForModeration` or `auditEngineStreamEnd` (which are the two places that close the
  row out) would leave a stale `LIVE`.
- The row is not deleted when a stream ends. One small document per broadcast accumulates until
  something prunes them; nothing does today.
- `clearStreamMessages` deletes an unordered first 300 documents. Not touched here.

## How it is checked

- `firestore.test.js` (Firestore emulator): a comment posts with no stream row at all, a recorded
  block stops that viewer and nobody else, a client cannot write the block list, and a client cannot
  stamp a gift line. The row is seeded the way `publishStreamChatRow` writes it, and
  `backend/test/streamChatRulesParity.test.js` pins that shape so the two cannot drift apart.
- `backend/test/streamChatRulesParity.test.js` (node, no emulator): the server writes the row on
  start with `hostUid`, only the host can block, the block reaches both the room and the row, and a
  gift writes its own line under the profile name.
