# Call billing: one timer per call, staggered

Decision, 6 December 2026 (Sam's item 3). Billing a live call is per minute, charged to the caller
only, from the server's `acceptedAt` clock (`backend/src/callEngine.js`, `_connectedMs`).

## What was wrong with one sweep for everyone

The 15 s sweeper used to call `tickBilling()` over every call and then charge every due minute in a
loop. Two problems at the 1,000-call launch target:

- Calls accepted in the same second come due in the same second, so one sweep charged up to 1,000
  ledger writes back to back. Each write is a Postgres transaction; that burst is what saturates the
  pool for everyone else, including people starting calls.
- A minute's charge landed anywhere inside a 15 s window, depending on where the sweep fell.

## What happens now

`backend/src/callBillingScheduler.js`. Each live call gets its own timer for its next unbilled minute:

- Fires at `acceptedAt + minuteIndex * 60 s`, plus a stable jitter of `hash(callId:minuteIndex) mod
  CALL_BILLING_SPREAD_MS` (default 20,000 ms). 1,000 calls therefore spread over 20 s instead of
  stacking, and the offset is stable per call and per minute, so it does not wander.
- At most `CALL_BILLING_MAX_IN_FLIGHT` charges run at once (default 16). The rest queue; the queue is
  drained as charges finish.
- After a charge the call re-arms for its next minute. An ended or finalized call is dropped and
  never charged.
- The 15 s sweeper still runs, but now it only charges minutes already overdue by 90 s: it is the
  backstop for a timer missed by a restart or a clock jump, not the normal path.
- `sync()` reconciles the timer set with the engine. It runs on call accept and on every sweep, so a
  call that arrives through any path gets a timer, and a call that dies loses one.

## Why this cannot double charge

The idempotency key is unchanged: `call_<callId>_m<minuteIndex>`, one ledger entry per call-minute,
and `confirmBilled` only moves `billedMinutes` forward. A timer that fires twice, a backstop sweep, or
a restart that re-arms the same minute all resolve to the same key.

## Tests

`backend/test/callBillingScheduler.test.js`:
- two calls accepted in the same instant get different fire times, both inside the first minute plus
  the spread window;
- 1,000 calls land in at least 15 distinct one-second buckets;
- a timer charges only its own call and re-arms for minute 2;
- 50 due calls never exceed 4 in flight with `maxInFlight: 4`, and all 50 are charged;
- an ended call is dropped and never charged.

`backend/test/restartState.test.js` covers the money half across a restart: minute 1 charged, restart,
same minute charged again, one ledger entry.

## Not verified

- The real Postgres path under 1,000 live calls was not load-tested end to end. The concurrency cap and
  the spread are unit-tested; the load figure to watch on the first real load test is peak pool
  connections and p95 `CALL_MINUTE_CHARGE` latency.
- `CALL_BILLING_SPREAD_MS` of 20 s means a charge can land up to 20 s after the minute it pays for.
  A call that ends inside that window is caught by `billEndedCallMinutes` (below), not by the end
  handler itself.

## The last minute of a call that ends early

A call can end inside its own jitter window, before its timer fires. `billEndedCallMinutes` in
`backend/src/server.js` closes that hole: the 15 s sweep looks at calls that ended in the last ten
minutes and still have fully elapsed unbilled minutes, and charges them through the same
`call_<id>_m<minute>` key. That covers every way a call can end (user hang-up, reject, LiveKit webhook,
system close for coins) without touching six separate end handlers. Partial minutes are not charged,
same as before.
