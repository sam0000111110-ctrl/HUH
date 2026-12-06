# Refunds for paid media: who asks, who pays, and what the code enforces

A buyer spends coins to unlock a private image or video. Two things can go wrong: the platform
removes the content, or the buyer says they did not get what they paid for. Both end in the same
place, and this file is the whole of that place.

## The two routes

| Route | Who starts it | Window | Who decides | Entry type |
|---|---|---|---|---|
| Moderation takedown | The platform, when an admin removes the content | none: the purchase became worthless through an act of ours, not the buyer's | nobody, it is automatic | `MEDIA_TAKEDOWN_REFUND` |
| Buyer request, delivery failed | The buyer, `POST /api/paid-media/refund` | 24 hours from the purchase | nobody, granted on the spot | `MEDIA_REFUND` |
| Buyer request, content arrived | The buyer, same route | 24 hours from the purchase | an admin, `POST /api/admin/paid-media/refunds/decide` | `MEDIA_REFUND` once approved |

`deliveryFailed` is never a claim from the client. The server reads the chat message and the
protected payload itself (`paidMediaDeliveryFailed` in `src/paidMediaDelivery.js`): a message
tombstoned by moderation, a deleted message, or a message and payload that are both gone. If that
check itself errors, the answer is "not failed", so the request waits for a human instead of paying
on a guess.

## Who pays

The seller first, out of host earnings, and never below zero. Whatever the seller can no longer
cover is absorbed by the platform and recorded in the `PLATFORM_ABSORBED_REFUNDS` bucket on
`__platform__`, so the shortfall is visible as its own number rather than disappearing into a
balance. The buyer is made whole in full either way.

## The cap, and why there is one

One refund per buyer per rolling 30 days, counted across every refund type and every message. Without
it, a buyer could buy the same cheap image from a cooperating seller every day and be refunded every
day, and the platform would pay the shortfall each time. The cap is a refusal the buyer can read, not
a silent skip: `MONTHLY_LIMIT`.

The same purchase can never be refunded twice: the idempotency key is `media_refund_<message>_<buyer>`
and does not depend on who started the refund, so a takedown refund followed by a buyer request (or
the reverse) pays once and answers `ALREADY_REFUNDED` the second time.

## The numbers, and where to change them

| Number | Default | Where |
|---|---|---|
| Buyer request window | 24 hours | `PAID_MEDIA_REFUND_WINDOW_HOURS` (1..720) |
| Refunds per buyer | 1 per 30 days | `PAID_MEDIA_REFUNDS_PER_MONTH` (1..10) |
| Cap window | 30 days | `PAID_MEDIA_REFUND_MONTH_DAYS` (1..365) |

Defaults live in `src/paidMediaRefund.js` next to the reasoning; the economy table in
`docs/SPEND_JOURNEY.md` section 7 carries the same rows so one table answers "what does this cost
us". A nonsense or out-of-range value falls back to the default instead of opening the lever.

## What the buyer sees

Every refusal has one sentence, in `PAID_MEDIA_REFUND_MESSAGES`: window closed, monthly limit,
already refunded, nothing paid, under review, or refunded. `POST /api/paid-media/refund` answers 200
with `status: REFUNDED | PENDING` and 409 with the reason when it is refused.

## Admin side

- `GET /api/admin/paid-media/refunds?status=PENDING` returns the queue, newest first, with the
  frozen price and the paid-at time.
- `POST /api/admin/paid-media/refunds/decide` with `{ requestId, approve, note }` approves or
  rejects. Approving runs the same refund path as a takedown, so the seller/platform split and the
  cap behave identically. A decision is final: deciding twice returns `duplicate: true` and pays
  nothing more.
- Both need `REPORTS_MODERATION`, the permission the takedown lever already uses.

## Still open

- **No button in the app yet.** The route exists and is tested; the paid-media sheet has no
  "request a refund" action, so a buyer can only reach it through support until that UI lands. That
  is a device-tested UI change, not a backend one.
- **The Postgres path** is written to the same contract as the memory path and its table is created
  by migration 014, but the buyer-refund flow is exercised in tests on the memory store only. It
  needs one staging run against real Postgres before paid media is turned on.
