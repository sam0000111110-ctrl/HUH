# Capacity limits: what happens when the backend is full

Decision, 6 December 2026. Sam delegates product calls here; this file is the record so he can
change any of it with one edit.

Launch target: up to 1,000 concurrent users on one backend instance. When that instance is at its
cap, the app has to tell people something true instead of timing out.

## Calls over the cap: a clear "busy", no queue

A caller over the cap gets `503 SERVER_OVERLOAD` with "الخدمة مزدحمة الآن. حاول مرة تانية بعد قليل،
مكالمتك لم تبدأ ولم يُخصم منك شيء." and `retryAfterSeconds: 15`. Nothing is charged, no call record is
created, no push is sent.

Why no queue for calls: two people waiting in a queue for each other, with no timer and no idea when
the call starts, is worse than a clear no. A call also charges by the minute, so a queued call would
either bill time nobody was talking or start billing at a moment the caller did not choose. A busy
answer they can act on is the better product.

Config: `MAX_CONCURRENT_CALLS` (0 or unset = no cap). The call-reliability config
(`CALL_ADMISSION_*`) can also set the same cap; the env var wins when it is set. Code:
Code: the env entry is read into `envMaxCalls` (`backend/src/server.js:769`) and handed to `setAdmission` (`backend/src/callEngine.js:335`), which refuses a new call once the in-progress count reaches `maxConcurrentCalls` (`:843`).

## Streams over the cap: a short queue, then a clear "busy"

A host over the cap waits up to `STREAM_QUEUE_TIMEOUT_MS` (default 15 s) for a slot. If one frees,
the broadcast starts normally. If not, the host gets `503 STREAM_CAPACITY_BUSY` with
`retryAfterSeconds: 30` and nothing is charged or created.

Why a queue for streams but not calls: starting a broadcast is a one-shot action with no per-minute
charge, so a host who waits a few seconds loses nothing, and a slot usually frees quickly. Code:
`realtimeEngine.admitBroadcastSlot`, called from the `POST /api/streams` route.

Config: `MAX_CONCURRENT_STREAMS` (0 or unset = no cap), `STREAM_QUEUE_TIMEOUT_MS` (default 15000).

## What these caps do not do

They do not raise the ceiling. They make the ceiling legible. The measured ceiling of one instance
on one Postgres is in `docs/AUDIT_2026-12-06.md` (pass 4), and the plan for going past it is in
`docs/DESIGN_SCALE_OUT.md` (parked until the launch number is reached).

## Follow-ups, not done now

- An Android admin alert type for a payout decision. The reveal this limit used to be about no
  longer exists (migration 054 removed the stored account number and the route that opened it);
  what is left to alert on is the approve/pay pair, and until a push type exists the alert is the
  audit row.
- A real load test at 1,000 concurrent with a mixed workload, to set the caps from measurement
  rather than from a guess. Until then the caps ship unset (no limit) and are an operator lever.
