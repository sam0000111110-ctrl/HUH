# What a backend restart keeps and what it loses

One backend instance at launch (see `docs/RUNBOOK.md`). A restart happens on every deploy, on a crash,
and when the host restarts. This file says, per kind of live state, whether it comes back, what a user
sees if it does not, and what proves it.

Evidence labels: READ = the code path was read at the line given. TESTED = a test in this repo runs it.
NOT READ = not verified.

| State | Where it lives | Survives a restart | What a user sees | Evidence |
| --- | --- | --- | --- | --- |
| Live calls (id, caller, callee, status) | `backend/src/callStore.js`: memory store writes `DATA_FILE`, Postgres store writes `call_sessions` (plus `call_governance_config`, `call_completions`, `call_alerts`) | Yes. The engine is hydrated on the first read of the store (`getCallStoreAndHydrate`, `backend/src/server.js:683`) | Nothing: the call is still there and its reconnect token still works | TESTED `backend/test/restartState.test.js` |
| Per-minute call billing | Ledger in Postgres, one entry per `call_<id>_m<minute>` | Yes, and a repeated minute is a no-op | Nothing charged twice | TESTED `backend/test/restartState.test.js` (charges minute 1, restarts, charges the same minute again, asserts one entry) |
| Call-reliability config and call logs | `callStore.js` (same file/table as calls) | Yes | Nothing | READ `callStore.js` |
| Wallets, balances, coin spends, payouts | Postgres ledger, not the process | Yes | Nothing | READ `ledgerStore.js` |
| Match queue (people waiting to be paired) | `realtimeEngine.js:128` `matchQueue` (process memory) | **No** | A queued user is no longer in the queue; they have to tap again. Nobody is charged for waiting | READ `realtimeEngine.js:128`, no persistence call anywhere in that file |
| Active matches and their rooms | `realtimeEngine.js:129-130` (process memory) | **No** | The room closes and both sides drop out of the match. No coin is spent on a match that never had a stream | READ `realtimeEngine.js:129-130` |
| Live streams | `realtimeEngine.js:131` (process memory) | **No** | The stream ends. Viewer coins already spent for time watched stay spent (they were spent for time actually watched) | READ `realtimeEngine.js:131` |
| Rate-limit counters (per user, per IP, per phone) | `hardening.js` (process memory) | **No**, they start empty | At worst a burst window reopens for a few seconds; the per-minute money limit is still enforced by the ledger | READ `hardening.js` |
| FCM token cache, gate cache, rank tier cache | Process memory, rebuilt on demand | No, and that is fine: every one of them is a cache in front of Postgres, and none of them decides money (see `docs/AUDIT_2026-12-06.md`) | Nothing | READ the cache call sites; the "no cache decides money" rule is covered by the tests added in #290 |

## Why this is acceptable at launch

Calls, money and config come back; the queue, matches and streams do not. That split is deliberate: the
things that cost the user money or leave a record are in Postgres, and the things that are cheap to redo
(tap "find a match" again) are not. A restart in the middle of a stream ends that stream, which is what
a client sees when the room closes anyway.

## What is not verified

- The Android client's behaviour on a restart mid-match is NOT READ here: it depends on the socket
  reconnect path in `app/`, and no test covers it. A two-phone test is the only way to confirm the
  user sees a clean "the call ended" rather than a frozen screen.
- Losing the queue on restart was not load-tested; the claim above is that a user can simply re-queue.
