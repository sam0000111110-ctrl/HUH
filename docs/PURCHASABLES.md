# Everything a client can buy in HUH

Written from a read of the money code (`backend/src/routes/wallet.js`, `ledgerStore.js`,
`server.js`, `realtimeEngine.js`, `callEngine.js`, `playBillingVerifier.js`, `gifts.js`,
`spendPricing.js`, `pricingCatalog.js`, `firestore.rules`), not from product assumptions.
Each row names the server file that owns the price, because "the server prices it" is only
true if you can point at the line.

## The inventory

| What | Price comes from | Charge path | Who receives the coins | Edge cases handled |
| --- | --- | --- | --- | --- |
| **Coin packages** (5 SKUs: 100/550/1200/3000/7500 base + bonus) | `playBillingVerifier.js` `SERVER_COIN_CATALOG` (`totalCoins`), price from Google Play | `POST /api/billing/verify-play-purchase`: token verified against the Play Developer API, SKU must be in the catalog, `obfuscatedExternalAccountId` must equal `sha256(uid)` | The buyer's balance, 100% | Replay by the same user returns the original credit; replay by another user is `409`. Credit is written before the purchase is consumed, so a crash can under-deliver but never double-credit. A debt from an earlier refund is settled from the new coins first (`PURCHASE_DEBT_SETTLEMENT`). |
| **Random match**: VIDEO 3 / VOICE 2 / TEXT 1 coins, +2 per filter (gender, country) | `realtimeEngine.js` `calculateMatchCost` | `POST /api/match/join` holds `MATCH_HOLD` for the server's price, then `captureHold` when a match forms | Platform revenue, 100% | The hold is released when the queue entry expires, when the user leaves, and when the join fails; if the second participant's capture fails the first is refunded (`refundMatchCapture`) and the match is aborted. A user already in a match is returned their active match instead of being charged again. |
| **Gifts** (catalog of 6, admin-priced) | `gift_catalog` table via `gifts.resolveGiftPrice` (admin panel: `PUT /api/admin/gifts`) | `POST /api/wallet/gift` → `sendGiftAtomic` | Host share (default 50%, allowed 10–75%) + agent commission (5–50%, only if the recipient belongs to an agency) + platform remainder (never below 15%) | Unknown, inactive or re-priced gift is refused (`UNKNOWN_GIFT_ID` / `GIFT_UNAVAILABLE` / `GIFT_PRICE_MISMATCH`); the ledger description and gift name are the server's; idempotency key required; debtors blocked. |
| **Paid private media** (an image the seller prices) | The message's `mediaPriceCoins` in `private_chats/{chatId}/protected/{messageId}`, 1–5000 | `POST /api/paid-media/unlock` charges first, then copies the media onto the message | The seller, 100% (a direct sale, not a gift: platform takes nothing) | Only the sender can create that document (`firestore.rules`), so the buyer cannot set or change a price; the chat id is recomputed from the authenticated caller and the seller; self-purchase and non-participants are refused; the unlock is idempotent per message and buyer. |
| **Call minutes** (default 5 coins per started minute) | `CALL_MINUTE_COINS` env, read by `callEngine.coinsPerMinute` | The server sweeper `billActiveCallMinutes` charges the caller only, from the authoritative `acceptedAt` clock | Platform revenue, 100% | `CALL_MINUTE_CHARGE` is a server-only entry type, so a client posting it gets `400 INVALID_ENTRY_TYPE`; each minute has its own idempotency key, so a retry cannot double-charge; an unaffordable minute ends the call with `OUT_OF_COINS`. |
| **Withdrawals** (not a purchase, the exit path for earnings) | `MIN_PAYOUT_COINS` (500), `COINS_PER_USD` (250) | `POST /api/payouts/request` reserves the coins, an admin approves or rejects | The user's own account, agreed with the owner outside the app | Host or agent role required, one active request per user, earnings-only (purchased balance cannot be withdrawn), a hold period before review, no bank detail collected or stored by the app, rejection refunds the reserve. |

## Free coins (they enter the same balance, so they are part of the money surface)

| What | Where | Cap |
| --- | --- | --- |
| Daily bonus, 10 coins / 24h | `POST /api/wallet/daily-bonus` → `claimDailyBonus` | Once per account and once per device per day, and never more than `dailyFreeRewardCapCoins` (30) per account or device per day |
| Mission rewards | `POST /api/wallet/mission-reward` → `claimMissionReward` | Mission must exist in `SERVER_MISSION_CATALOG`, the server must have recorded the required activity today, once per mission per day, and the same daily free-coin cap applies |

## Not purchasable

- **Profile boost** (`BOOST_PROFILE`): there is no server price, so `POST /api/wallet/spend` refuses it
  with `400 ENTRY_TYPE_NOT_PRICED`. No screen in the app sells it. Giving it a price means adding it to
  `spendPricing.js` with a real amount, not accepting a client number.
- **Agency sub-agents, host applications, age verification**: no charge anywhere.

## The display price is now the charged price

Before this change the app computed the match price itself (`MatchChatType.cost` + a hardcoded `+2`
per filter) and showed a hardcoded `5` coins per call minute. A price shown to the user that the
server does not charge is a money bug even when no coins move, so:

- `backend/src/pricingCatalog.js` builds the public price list from `calculateMatchCost` and the call
  engine's own `coinsPerMinute`, and serves it at `GET /api/pricing` (public, like the gift catalog).
- The app reads it at startup (`fetchPricing`) and uses it for the match price and the per-minute call
  price; its own constants are the offline fallback only.
- Two dead paths that could have reintroduced a second price were deleted: the app's unused
  `spendPointsForMatch` (which would have charged a match on top of the server's hold) and the
  constant-table gift pricer `validateAndResolveGift` (superseded by the live catalog in #115).

## Known product decisions, not bugs

- **A call's callee earns nothing.** The caller pays per minute and the platform keeps 100%; unlike
  gifts there is no host or agent share. That is the current rule, and changing it is a product and
  economy decision, not a fix.
- **A refunded purchase does not claw back what the coins already bought.** `processVoidedPurchase`
  takes the balance to zero and turns the remainder into `debt_coins`; the recipient's gift earnings
  from those coins stay, and the ledger records the affected gifts for review. Clawing back from a
  third party is a policy call with real support cost.
- **The ledger charges the platform revenue account for every spend**, including matches and calls;
  host and agent shares are credited on top for gifts only.
