# Paid private images: a full analysis of the feature as the code implements it

Read together with `docs/PURCHASABLES.md` and `docs/BUSINESS_REVIEW.md`. This document is
analysis only; it changes nothing. Every claim is grounded in the code paths cited.

## 1. The feature, end to end

1. **Sending (seller).** `AyerViewModel.sendPrivateMediaMessage` picks an image, clamps the
   price to 1..1000 coins (`MAX_PAID_MEDIA_PRICE_COINS`, matching the server's
   `MAX_PAID_MEDIA_COINS = 1000`), and uploads the bytes to Firebase Storage at
   `private_chats/{chatId}/{sellerUid}/{messageId}.{ext}` via `StorageMediaHelper`
   (`storage.rules`: only the seller can write their own uid segment, max 5 MB, image or
   audio content types). If the bucket is unavailable it falls back to an inline `data:` URI.
2. **Storing the price.** `FirestoreChatService.sendPrivateMessage` writes two documents:
   the visible message in `private_chats/{chatId}/messages/{messageId}` (with
   `hasPaidMedia: true`, the price, and **no mediaUri**), and a protected document in
   `private_chats/{chatId}/protected/{messageId}` holding the actual `mediaUri` and price.
   Firestore rules make the protected document **readable and deletable by the seller only**
   (`firestore.rules` line 215-227). The buyer's device never receives the image.
3. **Buying (buyer).** The chat screen shows a blurred/locked card with the price and a
   swipe-to-open gesture (`PrivateChatScreen.kt`, gated on the `PAID_MEDIA_ENABLED` flag).
   The app calls `POST /api/paid-media/unlock` (`backend/src/routes/wallet.js`).
4. **Charging.** The server reads the protected doc through the admin SDK, verifies the
   caller is a participant of that exact chat (it recomputes the chat id from caller uid +
   seller uid and requires membership), then charges through `sendGiftAtomic` with
   `allowMediaUnlock: true`, idempotency key `unlock_{messageId}_{buyerUid}`.
   **The seller receives 100% of the price; the platform takes no cut**
   (`ledgerStore.js`: `allowMediaUnlock` skips the host/agent/platform split).
5. **Delivery.** Only after the charge succeeds, the server copies `mediaUri` into the
   visible message document and sets `isUnlocked: true`. Message rules forbid participants
   from editing either field, so the copy can only come from the server after payment.
6. **Viewing.** The buyer's chat listener picks up the unlocked message and renders the
   image. The chat screen applies `FLAG_SECURE` (screenshot/screen-record blocked at the OS
   level) for the whole private chat screen.

## 2. What is solid

- **Charge-before-deliver ordering.** The money moves first; the image field is copied
  second. A failed charge never delivers. A retry of the same unlock is idempotent per
  buyer (`duplicate: true`, no double charge) and re-delivers, which is correct.
- **Chat membership is proven, not claimed.** The server recomputes the chat id from the
  authenticated uid and the seller uid; a forged `chatId` fails with 403.
- **Client tampering cannot unlock.** Message rules block participant edits to `mediaUri`,
  `isUnlocked`, `hasPaidMedia` and the price; only translation is editable.
- **Price ceiling drift is closed on the money path.** The server refuses to unlock any
  image priced above 1000, whatever the client or an old document says.
- **Screenshot protection exists** on the chat screen (FLAG_SECURE).
- **Multiple-buyer and retry cases are safe** by the per-buyer idempotency key.

## 3. TOP PRIORITY: the buyer can fetch the image without paying

`storage.rules` line: `match /private_chats/{chatId}/{uid}/{fileName} { allow read: if signedIn(); }`

Any signed-in account can read **any** object under `private_chats/` if it knows the path.
The path is `private_chats/{chatId}/{sellerUid}/{messageId}.{ext}` — and the buyer knows
every segment: the chat id is the two uids sorted (they are one of them), the seller uid is
their chat partner, and the message id is visible in the ordinary message document they
already receive (it carries `hasPaidMedia: true` and the price). With the Firebase Storage
SDK, one `getReference(path).downloadUrl` from a modified client returns the image. **No
payment, no unlock, and the ledger never sees it.** Voice notes and ordinary (free) chat
images ride the same path and rule.

The comment in `storage.rules` says reads need "the object's own download token" — that is
not what the rule enforces: `allow read: if signedIn()` grants SDK access to any
authenticated user regardless of the token, and the token is only an unguessable-URL
mechanism for the public download link, which the seller's URL legitimately carries.

Message ids are also weak (`msg_{millis}_{0..999}`), so even a non-participant who learns a
victim's uid pair can brute-force paths around a known send time (1000 candidates per
millisecond, one extension to try).

**Why it matters most here:** this is the one product whose entire value is that the bytes
are gated. The money path is careful and correct; the storage path bypasses it completely.

**Fix options (recommendation, not implemented):**
1. Move paid media to a separate prefix (e.g. `paid_media/{chatId}/{messageId}`) with
   `allow read: if false` for clients, and after a successful unlock have the backend copy
   the object to a buyer-readable location (or mint a short-lived signed URL with the admin
   SDK and return it from the unlock endpoint). Cleanest; the server stays the gatekeeper.
2. Cross-service Storage rules (`firestore.get()` on the message doc, allow read when
   `isUnlocked == true` or the requester is the seller). Cheaper, but couples the two
   rule sets and still leaves the brute-force path for ordinary media.
3. At minimum, random unguessable object names (UUID) so the path is a secret even under
   today's rule. Mitigates, does not fix.

## 4. Rules drift after the 1000-coin cap

`firestore.rules` still allows a seller to create a protected doc priced up to **5000**
coins; the app clamps to 1000 and the server refuses to unlock above 1000. A seller on an
old or modified client can therefore still *advertise* an image at up to 5000 that no one
can ever buy (unlock fails 400). Cosmetic but confusing; the rules constant should move to
1000 alongside the server.

## 5. Takedown, reports and moderation

- **No automated check runs at launch, by decision.** The chat-image gate is on the upload path and ships off; the reasoning and the
  launch position are in `docs/PRODUCTION_READINESS.md` item 10, with the evidence row in `docs/legal/evidence-notes.md`. What does run
  is the byte pass at delivery (`backend/src/imageNormalise.js`).
- **Reporting does not see the content.** `createModerationReport` takes a report type, a
  target user, a stream id and free text. There is no message id, no media reference, and
  no snapshot of the image. A buyer reporting a scam or illegal image gives moderators a
  text box, not the evidence. (An admin can read the protected doc with the admin SDK, but
  nothing in the report flow points them at it.)
- **No takedown lever for paid media.** Resolving a report can warn/restrict the user, but
  nothing deletes or disables a specific paid image, and nothing refunds the buyer — the
  refund lever is still unbuilt and blocked on the owner decision of who absorbs it.
- **Seller-side deletion after sale.** The seller can delete the protected doc and the
  Storage object at any time. After a sale the buyer keeps the copied URL, but if the
  seller deletes the object the buyer is left with a dead link and no refund path. The
  ledger has no hook connecting deletion to the sale.

## 6. Money and abuse patterns

- **Zero platform cut.** The seller gets 100% (by design, `allowMediaUnlock`). Consequences,
  already covered in `BUSINESS_REVIEW.md`: the thinnest margin of any product (8-36%), and
  the natural laundering path — two colluding accounts move coins at 100% efficiency.
- **1-coin images are a free coin-transfer rail.** Minimum price is 1, so anyone can move
  coins between accounts for one coin total, bypassing the 50% gift split. This is not a
  platform-money leak (coins are already sold), but it undercuts the gift economy and
  enables off-platform deals settled in coins.
- **First-purchase bonus coins can buy images.** Bonus coins are free to the user but
  cashable by the seller at $0.004; the platform absorbs them. Bounded by the 500-coin
  bonus cap and the 1000-coin image cap, but it is the compound case of bonus farming +
  100% seller share.
- **Screenshot reality.** FLAG_SECURE stops OS screenshots and recent-list thumbnails on
  the chat screen. It cannot stop a second camera. Nothing should promise sellers more
  than "casual capture is blocked".

## 7. Privacy, data and Play policy

- **Data Safety:** paid images are user-generated content shared privately; the existing
  declarations should be checked against this feature (photos exchanged in DMs, plus the
  fact they are sold).
- **Play UGC policy:** selling images inside an 18+ dating-style app is exactly the
  category Google reviews hardest. The store listing leans on moderation, and section 5
  shows moderation currently cannot see the content being sold. Before any real launch
  volume, the report flow needs to capture the message reference so a moderator can review
  the actual image, or the feature is a policy-removal risk.
- **Retention:** Storage objects are not cleaned up by any lifecycle (no account-deletion
  sweep was found for chat media), so paid images outlive accounts unless the seller
  deletes them one by one. Inline `data:` fallback images live inside Firestore documents
  with the same retention question.

## 8. Recommendations, in order

1. **Close the storage read hole (section 3).** Highest-priority item in this document;
   option 1 (server-mediated delivery) fits the existing charge-before-deliver design.
2. **Align `firestore.rules` price cap with the server (1000).** One-line change.
3. **Make reports carry the message reference** so moderators can see what was sold.
4. **Decide the refund absorption question** (still the owner's open decision) and build
   the lever; until then every takedown is money with no mechanism.
5. **Decide whether the platform takes a cut on paid images** (business review decision 2).
   A 20-30% cut also blunts the laundering and 1-coin-transfer patterns.
6. **Add a storage lifecycle rule** for chat media on account deletion.
