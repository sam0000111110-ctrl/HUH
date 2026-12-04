# Payments adversarial audit

Scope: every route and ledger path that moves coins or money on `main` (purchase verification, subscriptions, gifts, paid-media unlock, spend, boost, bonuses, refunds and voids, RTDN webhook, payouts). Method: read the code as an attacker, write an attack test, fix what breaks. All tests are local; CI runs Postgres code against a mock, not a real database.

## Findings, by severity

| # | Severity | Hole | Status |
|---|---|---|---|
| 1 | High | Idempotency keys were shared across users and routes, so one user's key could replay or block another's operation (PR #137) | Fixed |
| 2 | High | A Play refund / revoke / expiry of a VIP subscription kept its 700 coins and active status; the RTDN webhook only handled one-time products (PR #140) | Fixed |
| 3 | Medium | First-purchase bonus coins were not clawed back when the purchase was refunded (PR #138) | Fixed |
| 4 | Medium | A subscription purchase token could be claimed by a user other than the one who bought it (PR #139) | Fixed |
| 5 | High (latent) | The app never sent `X-Firebase-AppCheck`, so the backend App Check check could never be enforced; and the verifier accepted a token from any Firebase project when `FIREBASE_PROJECT_NUMBER` was unset (PR #144) | Fixed, enforcement flag default OFF |

Hardening added after the audit: 48h settlement hold on new earnings (#141), stricter per-user rate limits (#142), admin suspicious-pattern alerts (#143), App Check on money routes (#144). Details in `docs/PAYMENTS_SECURITY.md` and `docs/PLAY_INTEGRITY.md`.

## What held up

Tested with attack tests in `backend/test/paymentsAdversarial.test.js` and the existing money tests:

- Client-supplied prices, coin amounts and package ids are ignored: the server catalog decides.
- Double submit of the same purchase token credits once.
- Spending or gifting more than the balance fails; balances never go negative; refund after spend becomes debt, not a negative balance.
- A user cannot unlock paid media for another user, nor unlock twice and pay twice.
- A paid-media seller is paid once; gifts use the live gift catalog price.
- A user with debt cannot withdraw. Payouts need a verified adult host or agent, one active request at a time, and a 24h review hold; admins cannot approve their own request.
- Webhook calls without the shared secret are refused.

## Not covered, said plainly

- Real Postgres concurrency (two simultaneous spends of the same balance). CI mocks Postgres. The row locks are in the SQL but were not exercised under real load.
- A takedown racing an in-flight unlock.
- Multi-account bonus and device abuse beyond the alerts in #143 (alerts are leads, not blocks).
- Real Play purchases, real RTDN delivery, real Play Integrity tokens, real device behavior.
- The Egyptian payout provider: no integration exists, so payout execution is manual.

## Parked: needs Sam's decision, not built

- Who absorbs a refund after the host was already paid.
- A platform cut on paid images (today the seller gets 100%).
- A minimum price for paid images.
