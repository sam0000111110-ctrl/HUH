# Payments security

How money moves in HUH, what the server refuses to trust, and what was checked. Written
from a read of the money code (`backend/src/ledgerStore.js`, `backend/src/routes/wallet.js`,
`backend/src/playBillingVerifier.js`, `backend/src/cryptoFields.js`, `backend/src/server.js`),
not from assumptions.

## The rule the code follows

The client is untrusted. Every price, recipient, amount and rate comes from the server; a
number that arrives in a request body is a claim to be checked, never an instruction. Two
consequences run through the code: a client can only ever pay the server's price, and it can
never make coins appear.

## Verified in place

| Property | Where | Evidence |
| --- | --- | --- |
| Purchases are verified with Google, not believed | `server.js` `/api/billing/verify-play-purchase` → `playBillingVerifier.js` | The token is checked against the Play Developer API, the product must be in the server catalog, and the purchase's `obfuscatedExternalAccountId` must equal `sha256(uid)` so a token bought on one account cannot credit another. |
| A purchase token is single-use | same route + ledger `iap_transactions` | Replay by the same user returns the original credit (`alreadyCredited`), replay by another user is `409 DUPLICATE_PURCHASE_TOKEN_OTHER_USER`. Test: `ledgerAndBilling.test.js` first case fires 8 identical requests and expects one credit. |
| Credit before consume | same route | The ledger is written first, then the purchase is acknowledged/consumed on Play, so a crash between the two can only under-deliver, never double-credit. |
| Gift prices are the catalog's | `ledgerStore.validateAndResolveGift` | `UNKNOWN_GIFT_ID` and `GIFT_PRICE_MISMATCH` (with `expectedCoinsCost`). The gift name written to the ledger is the server's, not the client's. |
| Paid media is priced from the server document | `routes/wallet.js` `/api/paid-media/unlock` | Price is read from `private_chats/.../protected/...`, the chat id is recomputed from the authenticated caller and the seller, the caller must be a participant, and self-purchase is refused. |
| Match price is server-side and held before the match | `server.js` `/api/match/join` + `realtimeEngine.calculateMatchCost` | The cost is computed from the request's match type and filters on the server, held as `MATCH_HOLD`, captured on a match and released on failure or queue exit. |
| Call minutes are billed from the server clock | `callEngine.tickBilling` + `spendCoins({fromClient:false})` | `CALL_MINUTE_CHARGE` is in `SERVER_ONLY_SPEND_ENTRY_TYPES`, so a client posting it gets `400 INVALID_ENTRY_TYPE`. |
| Withdrawals are earnings-only and dual-controlled | `ledgerStore.createPayoutRequest`, admin payout routes | Minimum amount, host/agent role required, one active request per user, cannot exceed withdrawable earnings, `self-approval` blocked, RBAC role needed to approve, every decision written to `audit_logs`. |
| Bank details are encrypted and masked | `cryptoFields.js` | AES-256-GCM with a random IV; `BANK_ENCRYPTION_KEY` is required in production (the process refuses to start without it); only a masked form is ever returned. |
| The ledger cannot be rewritten | `migrations/003_*.sql` | `prevent_ledger_entries_mutation()` trigger rejects UPDATE/DELETE on `ledger_entries`. |
| Coins are conserved | `wp1MoneySafetyAndProperty.test.js` | 200 randomized financial operations keep total balance identical across memory and Postgres stores. |
| Refunds and chargebacks claw back without going negative | `server.js` voided-purchase + RTDN routes | Balance drops to zero and the remainder becomes `debt_coins`; spending and gifts are then blocked with `403 ACCOUNT_HAS_DEBT` until a new purchase settles the debt. |
| Money writes are rate limited per user | `hardening.js` `createMoneyRateLimiter` | 30 writes a minute per `uid:path` (`MONEY_RATE_LIMIT_PER_MINUTE`), on top of the per-IP limiter. |
| Webhooks are authenticated | `server.js` RTDN + LiveKit webhook | LiveKit's JWT is verified with the API secret; RTDN requires its shared secret compared with `timingSafeEqual` and returns `503` when unconfigured rather than accepting anything. |
| No secret in code or history | CI `secret-scan` (gitleaks, full history) | Green. Keys arrive only through environment variables. |

## Fixed in this change

`POST /api/wallet/spend` used to charge the integer the client sent. For `MATCH_SPEND` and
`BOOST_PROFILE` that meant a modified client could pay 1 coin for a 7-coin filtered match, or
name any amount for a boost that has no price at all. It now resolves the amount on the
server (`src/spendPricing.js`): the match price comes from `calculateMatchCost`, a client
amount is only compared against it (`400 SPEND_PRICE_MISMATCH` with the expected figure),
`BOOST_PROFILE` is refused as `400 ENTRY_TYPE_NOT_PRICED` until it has a real price, and the
account is authorised before pricing so a suspended, banned or unverified caller learns
nothing. The ledger description also comes from the server table, so a client cannot label
its own entries.

Tests: `backend/test/paymentsZeroTrust.test.js` (8 cases) covers the price mismatch, the
exact-once charge under replay, the server price when the client omits it, filter pricing,
the refused entry types, gift price tampering, the real gift split, and the missing-key case.

## Not code: what still needs the provider or hosting

- **TLS, WAF, edge rate limits, DDoS protection** are hosting-side. The app sends HSTS and
  trusts `X-Forwarded-For` only when `TRUST_PROXY=true`.
- **Key management**: `BANK_ENCRYPTION_KEY` and the Play service-account JSON live in the
  host's secret store. Rotation is a hosting task; the app reads whatever the environment
  provides.
- **Database encryption at rest and backups** are the Postgres provider's.
- **Card data never touches this backend.** Google Play handles payment instruments, so the
  app is out of PCI scope for card data; that only stays true while purchases go through Play.
- **Fraud monitoring and refund policy** are business decisions. The code records every
  movement and blocks debtors, but "is this account abusive" needs a rule and a human.
- **A shared rate-limit store** is needed before running more than one instance; today the
  limiter is per process.
