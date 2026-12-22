# Scaling out: shared state and billing (design)

Status: **parked** (6 December 2026). Sam decided the launch target is up to 1,000 concurrent
users on **one** instance, and scaling out comes later. Nothing here is wired: `stateStore.js`
exists as unused groundwork, no flag is read, no behaviour changed. The design stays as the plan for
when the number arrives. The one thing kept from it now is the billing work (staggered per-call
timers, idempotent charges), which does not need Redis.

Original status: design, not implemented. Target load, from Sam: 1,000 concurrent calls, 300 live streams,
4,000 viewers, 30,000 active users, from first launch.

Today the backend can only run as one instance, and it says so itself at boot: with `REDIS_URL` set
it warns that this build has no Redis client and that rate limits, the match queue and call state
stay per process (`backend/src/server.js:2065`). This document says exactly what has to leave the process, what
happens when the shared store is unavailable, and how billing gets off the event loop. It does not
provision anything: Sam wires the Redis instance.

## 1. What is in the process today

| State | Where | Why it cannot stay local | Lifetime |
| --- | --- | --- | --- |
| Call records (`callId -> call`) | `callEngine.js:183` `this.calls` | A call's webhook can land on any instance | Minutes |
| Call billing clock, per call minute | `callEngine.js` tick state, driven by the sweeper | Two instances must not both bill the same minute | Per minute |
| Match queue, active matches, user's active match | `realtimeEngine.js:128-130` | A waiting user and the matching instance differ | Seconds to minutes |
| Live streams (`streamId -> stream`) | `realtimeEngine.js:131` | Viewer on instance B must see a stream started on A | Minutes |
| Rate limits (global IP, authed IP, per user, money, strict money) | `hardening.js:47-78`, `backend/src/server.js:874-897` | Each instance would give every caller a fresh budget | 60 s windows |
| Account gate cache | `accountGate.js` (added in #290) | A ban on instance A must apply on B within the TTL | 10 s |
| Push dedupe and chat windows | `pushService.js:106-107` | Two instances each send the same notification | 5 min |
| Call persistence | `callStore.js` (`MemoryCallStore`, `PostgresCallStore`) | Already shared when Postgres is configured | Durable |

`PostgresCallStore` already exists, so call records survive a restart when `DATABASE_URL` is set.
The gap is live coordination between instances, not durability.

## 2. What moves to Redis

One interface, `StateStore`, with two implementations: `RedisStateStore` and `MemoryStateStore`. The
memory one is the default and is what tests and local development use, so nothing changes for a
single instance and CI needs no Redis.

Operations the interface needs, kept deliberately small:

```
incrWindow(key, windowMs) -> { count, resetAtMs }   // fixed-window counters
getJson(key), setJson(key, value, ttlMs), del(key)
hIncrBy(key, field, by, ttlMs) -> number
sAdd(key, member, ttlMs), sMembers(key), sRem(key, member)
setIfAbsent(key, value, ttlMs) -> boolean            // leases and one-winner claims
compareAndSet(key, expected, next, ttlMs) -> boolean
publish(channel, message) / subscribe(channel, handler)  // cache invalidation only
```

Key design (all prefixed `huh:` and namespaced by environment):

| Purpose | Key | Type | TTL |
| --- | --- | --- | --- |
| Call record | `huh:call:<callId>` | JSON string | 6 h after end |
| Calls by user | `huh:user-call:<uid>` | JSON string | same as the call |
| Billed minute claim | `huh:bill:<callId>:<minute>` | `SET NX PX` | 5 min |
| Match queue | `huh:match:queue` | sorted set, score = enqueue time | 10 min per member |
| Active match | `huh:match:<matchId>` | JSON string | 1 h |
| User's active match | `huh:user-match:<uid>` | JSON string | 1 h |
| Live stream | `huh:stream:<streamId>` | JSON string | 12 h |
| Rate limit counter | `huh:rl:<scope>:<key>:<window>` | counter | window + 5 s |
| Account gate | `huh:gate:<uid>` | JSON string | 10 s |
| Push dedupe | `huh:push:<kind>:<id>` | `SET NX PX` | window |
| Gate invalidation | `huh:events:gate` (pub/sub) | channel | n/a |

Everything carries a TTL. A Redis restart loses live calls and the match queue, never money: the
ledger is Postgres and stays the source of truth for balances, and a lost call record is recovered
from `PostgresCallStore`.

## 3. Failure modes when Redis is unavailable

The rule: **money and calls fail closed, cosmetics fail open.** A caller must never get a free
minute because the limiter was down, and must never be told a call started when no instance can
see it.

| Feature | Redis down | Why |
| --- | --- | --- |
| Rate limits | Fail open, with the local limiter still enforced at its old budget | Losing a limit is worse for availability than for money; the local limiter keeps basic protection and the ledger's idempotency keys keep money safe |
| New call or match | `503 SERVICE_BUSY` with a retry hint | A call no other instance can see is a broken call |
| Existing call | Continues on its instance; state writes retry, then log and keep the call in the local map | Killing live calls on a cache blip is worse than a brief single-instance view |
| Live streams | Read falls back to the instance's own map; a viewer may miss a stream for the outage | Discovery, not money |
| Account gate | Falls back to a direct Postgres read (already exists, #290) | Correctness over speed |
| Push dedupe | Fail open: a duplicate notification is better than none | Cosmetic |
| Billing | Not affected: billing runs on per-call jobs against Postgres (section 5) | Money stays on Postgres |

Every fallback is counted (`metrics.inc('state_store_fallback_total', {feature})`) so the RUNBOOK can
say what a degraded instance looks like.

## 4. Turning multi-instance on safely

- `STATE_STORE` = `memory` (default) or `redis`. `REDIS_URL` alone does nothing; a build that cannot
  honour it must not pretend to.
- Boot guard: if `STATE_STORE=redis` and the client cannot connect, the process refuses to start in
  production (fail fast, like the existing `validateProductionEnv`), and in development it starts
  with the memory store and a loud warning.
- The "Run a single instance" warning at `server.js:2037` becomes: with `STATE_STORE=redis` the
  warning is replaced by a positive line naming the store; with `memory` it stays.
- `docs/RUNBOOK.md` gains: what multi-instance mode changes, how to verify the store is connected
  (`/ready` reports the state store), what a fallback looks like in metrics, and the order of
  operations (Redis up before instances; draining an instance is safe because leases expire).
- Sticky sessions are **not** required: no endpoint depends on which instance served the last
  request once the state is shared.

## 5. Billing out of the event loop

Today a 15 s timer (`backend/src/backgroundWork.js:130`, `runSweeperTick`) calls `billActiveCallMinutes`, which asks
`callEngine.tickBilling()` for every due minute across every active call and charges them in one
serial loop on the main thread (`backend/src/server.js:1664`). At 1,000 calls that is ~250 charges in one burst
every 15 s, competing with request handling.

Design: **one timer per call, not a sweep over all calls.**

- When a call becomes billable, the owning instance schedules `setTimeout` for the next minute
  boundary, capped so a long call re-arms after each minute.
- Each charge keeps the idempotency key it already has (`call_<callId>_m<minuteIndex>`,
  `backend/src/server.js:1663`), so a retry, a double timer or a second instance cannot bill the same minute
  twice. The ledger's advisory lock on the idempotency key (added in #284) makes the loser of a race
  return the original result instead of a 500.
- Before charging, the instance claims `huh:bill:<callId>:<minute>` with `SET NX PX`. The claim is
  an optimisation (skip duplicate work), not the correctness guarantee: the ledger key is.
- A per-call timer runs one charge, so a slow ledger call delays one call's billing, not the whole
  fleet's.
- A low-frequency safety sweep stays as a backstop (every 60 s, only for calls whose claim is
  missing), because a lost timer after a crash must not mean an unbilled call.
- Call end flushes any due but unclaimed minute before the call record is deleted.

Failure modes: if the timer fires and the ledger is down, the charge retries with backoff and the
same idempotency key; if the instance dies, the backstop sweep on another instance claims the minute
after the lease expires; if a caller runs out of coins mid-call, the existing
`INSUFFICIENT_COINS` / `ACCOUNT_HAS_DEBT` end-call path is unchanged.

## 6. How this gets verified

- Unit and contract tests for `StateStore`: the same test body runs against `MemoryStateStore` and
  against a fake Redis client, so the adapter's command usage is exercised in CI without a server.
- Rate-limit tests: two server instances in one process, each with its own `MemoryStateStore` view of
  a shared fake store, must share one budget (this is what proves the limiter is no longer per
  process).
- Billing tests: 1,000 simulated calls, per-call timers, assert exactly one charge per call minute
  when two instances race the same minute.
- Before/after with the same load script already used for pass 4 (`/tmp/load.mjs`,
  `/tmp/load_multi.mjs`): authenticated requests per second on one instance, then two instances
  behind the same store.
- **Not verifiable here:** a real Redis server. There is no `redis-server` on this machine, only
  `redis-cli`, so the Redis path ships with the fake-client contract test and a RUNBOOK smoke check
  to run once Sam's instance exists. That gap is stated in the PR, not hidden.

## 7. Order of work

1. `stateStore.js` interface plus memory implementation and tests. No behaviour change.
2. Redis implementation behind `STATE_STORE=redis`, with the fake-client contract test, boot guard,
   `/ready` reporting and the RUNBOOK section.
3. Rate limiters and the account gate on the store (highest value, lowest risk).
4. Match queue and stream registry on the store.
5. Call records and leases on the store; then remove the single-instance warning in multi-instance
   mode.
6. Billing: per-call timers plus the backstop sweep, with the race test.

Steps 1-3 are safe to ship before any Redis exists. Steps 4-6 only matter once Sam turns
`STATE_STORE=redis` on.
