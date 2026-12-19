# Every cache, and why none of them decides money

Item 5 of the launch list. This is the proof, cache by cache: what it holds, how stale it can be,
whether it can make a money decision, and what proves it.

The rule this file exists to defend: **a cached value may refuse a request, but it may never permit a
spend, a credit, a payout or a price.** Every one of those reads the ledger inside a Postgres
transaction, with the wallet row locked, at the moment of the decision.

## The caches

| Cache | File:line | TTL | What it holds | Can it decide money? | Evidence |
| --- | --- | --- | --- | --- | --- |
| Account gate | `backend/src/accountGate.js:75-81`, created at `backend/src/server.js:668` | `GATE_CACHE_TTL_MS`, default 10 s | Profile status, role, and a wallet snapshot | **No.** Every money POST bypasses it and reads the ledger fresh (`server.js:670`, `freshGate`), and an admin write clears the whole cache (`accountGate.clear`, `server.js:670`), as does a ban (`accountGate.invalidate`, `server.js:670`) | `backend/test/cacheMoney.test.js` |
| Rate limiters (per user, per IP, per phone) | `backend/src/hardening.js:48`, `:107` | rolling 60 s window | Request counts | **No.** They can only refuse earlier than the ledger would. The balance, debt and status checks inside `spendCoins` still run | `backend/test/hardening.test.js`, and the "stale gate cannot make an unaffordable spend affordable" case |
| App Check key cache | `backend/src/appCheck.js:69` | key expiry from Google | Firebase App Check public keys | **No.** It can refuse a money POST; it never authorises one | `backend/test/appCheck*.test.js` |
| Call prewarm cache | `backend/src/callPrewarm.js:24` | per-entry expiry | Prewarmed call tokens | **No.** Tokens only; the charge is the per-minute ledger entry | `backend/test/callPrewarm.test.js` |
| FCM token cache and push dedupe | `backend/src/pushService.js:108-113` | token TTL, dedupe window | Device tokens, notification dedupe keys | **No.** Notifications only | `backend/test/pushService.test.js` |
| Firebase scoped tokens | `backend/src/firebaseAdminBridge.js:82` | Google token expiry | OAuth access tokens for FCM and Firebase admin | **No.** Not money | read at the line |
| Call telemetry, call state machine, stream/match state | `backend/src/callTelemetry.js:182`, `callStateMachine.js:74-75`, `realtimeEngine.js:128-131` | process lifetime | Live call/stream bookkeeping | **No.** `billedMinutes` lives on the call record and only moves forward after the ledger write succeeds | `backend/test/callBilling*.test.js`, `test/restartState.test.js` |
| App copy rows | `backend/src/appCopyStore.js:93` | process lifetime | Admin text overrides | **No.** Text only | read at the line |
| In-memory ledger | `MemoryLedgerStore` at `backend/src/ledgerStore.js:112` | process lifetime | The whole ledger, in Maps | **Only in tests and local dev.** Production requires `DATABASE_URL` (`hardening.js:128`), so the process uses `PostgresLedgerStore`; the memory store is the test double | `hardening.test.js`, every money test that pins `createLedgerStore` to Postgres |
| `stateStore.js` (Redis groundwork) | `backend/src/stateStore.js` | n/a | Nothing: no file imports it | **No.** Parked with #291; nothing is wired | `grep -rn stateStore src/` returns only its own file |

## Why the account gate is safe to cache at all

It is the one cache a money route could plausibly have used, so it is the one that matters:

- `server.js:1236`: `freshGate = (method === 'POST' && MONEY_ROUTES.has(pathname)) || isAdminRequest`.
  Money POSTs and every admin request skip the cache and call `getUserGateState` directly.
- `MONEY_ROUTES` (`backend/src/server.js:228`): wallet spend, gift, daily bonus, mission reward, Play purchase,
  Play subscription, payout request, paid-media unlock, paid-media refund, match join.
- Below that, `spendCoins` (`ledgerStore.js`) opens a transaction, locks the idempotency key, then reads
  the user and wallet rows `FOR UPDATE` and checks status, age, debt and balance from those rows. A
  cached value cannot reach that check.

## Tests that prove it

`backend/test/cacheMoney.test.js`, four cases:
1. A warm gate cache plus a ban in the ledger: the cached row still says ACTIVE, and `spendCoins` still
   refuses with `ACCOUNT_BANNED`. `invalidate` then drops the cached row immediately.
2. A suspended host with a warm cache cannot open a payout request, and no coins are reserved.
3. The cached gate state does carry a wallet snapshot; after the wallet is drained in the ledger the
   cache still says 500, `getWalletSummary` says 0, and a 500 spend is refused with
   `INSUFFICIENT_COINS`. The stale number buys nothing.
4. A stale gate cannot make an unaffordable spend affordable.

## What is not verified

- The 10 s gate TTL is the worst-case lag for a **non-money** route to see a ban. On money routes the
  lag is zero because they read fresh. This is a design property read from the code, not load-tested.
- App Check and rate limiters in front of money routes were tested with their own unit tests, not
  against real Google App Check or a real edge.
- The Redis path (`stateStore.js`) is untested against a real Redis: the adapter was tested with a fake
  client, and nothing imports it yet.
