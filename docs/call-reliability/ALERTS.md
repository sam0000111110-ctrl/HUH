# Call alerts: what fires today, what to do, and what is missing

Two places raise alerts. Neither one tells anybody: they compute, store and expose, and the rest is
a human looking at an endpoint. That is the honest state, and this file says what each rule means so
whoever looks knows what to do.

## The rules that exist

### From the call engine (`backend/src/callEngine.js`)

Every one of these is stored on the call store, appears in `GET /api/admin/calls/monitoring` under
`alerts`, and is deduplicated by `dedupKey` so one incident is one row.

| Code | Severity | Fires when | What it means | What to do |
|---|---|---|---|---|
| `BUDGET_THRESHOLD_1` | WARNING | Monthly call spend crosses `alertThreshold1Percent` (default in the call config) | The month is on track to be more expensive than planned | Check `topConsumingUsers` in the same snapshot; a single account dominating is abuse, a spread is growth |
| `BUDGET_THRESHOLD_2` | HIGH | Spend crosses `alertThreshold2Percent` | The budget will not last the month at this rate | Decide before it stops: raise the budget, cap video, or let `BUDGET_100_STOP` do its job |
| `BUDGET_100_STOP` | CRITICAL | Spend reaches the monthly budget | New calls are refused from here | This is the emergency. Raise the budget in the call config or accept that calls stop |
| `APPROACHING_VIDEO_LIMIT` | WARNING | Monthly video minutes approach the configured ceiling | Video is what costs money | Consider pushing audio for a while, or raise the ceiling deliberately |
| `HIGH_CONCURRENCY` | HIGH | Active calls exceed the configured concurrency expectation | Either a spike or a runaway client | Compare `activeCallsCount` with `admissionControl`: if the cap is doing its job, this is load; if not, it is a bug |
| `ABNORMAL_USAGE_SPIKE` | WARNING | Call-creation requests per user cross the per-window limit | One account is creating calls far faster than a person can | Look at the user in the logs; this is the shape of a farming or scraping attempt |

### From the telemetry summary (`backend/src/callTelemetry.js`)

Computed on request at `GET /api/admin/call-telemetry/summary?hours=N`, and only over calls that have
samples, which means only when `telemetry` is on.

| Code | Fires when | What it means | What to do |
|---|---|---|---|
| `CALL_QUALITY_POOR_RATE` | At least 20 samples and 25% of them in the poor MOS band | A quarter of the measured call time sounds bad to users | Read `byReason` and `setup` in the same response: if `answerToJoinMs` is also up, the problem is media setup, not the network |
| `CALL_ONE_WAY_AUDIO` | Three or more calls where audio arrived in one direction only | "I can't hear them" at scale, which is the complaint that reads as a broken app | Check `oneWay.kind` per call; `no-inbound` points at the peer's send path, `no-media` at the room |

## The thresholds, and why they are where they are

- **Poor rate 25% with a 20-sample floor.** Below 20 samples one bad call is 5% of the number, so the
  alert would fire on noise. A quarter of measured time is the point where a user would call the app
  bad rather than the connection.
- **Three one-way calls.** One is a device problem, two is a coincidence, three in a window is a
  pattern worth a look.
- **Budget thresholds** come from the call config (`alertThreshold1Percent`, `alertThreshold2Percent`)
  and are editable through `PUT /api/admin/calls/config`, so the numbers move without a deploy.

## What is missing, and the smallest honest step

1. **Delivery exists but is off until a channel is configured.** `backend/scripts/alerts.mjs` reads
   both endpoints (`/api/admin/calls/monitoring` and `/api/admin/call-telemetry/summary`), keeps the
   alerts nobody has seen, and posts them once to `ALERT_WEBHOOK_URL`; the seen-set is a small JSON
   file at `ALERT_STATE_FILE`, so a persistent alert pages once an hour rather than on every poll.
   With the URL unset the job says `NOT_CONFIGURED` and sends nothing. What is still missing is the
   channel itself: one webhook URL from Sam (a chat webhook, a paging service, anything that accepts a
   JSON POST), plus a scheduler entry to run the script. `--dry-run` prints what it would send.
2. **The engine's alert list is in memory.** It is persisted with the call store snapshot, but a
   restart before the next snapshot loses the newest rows. The telemetry ones are recomputed on
   demand, so they survive.
3. **The telemetry rules only exist when `telemetry` is on**, and it ships off. With it off, the two
   quality rules cannot fire at all, which is worth knowing before reading a quiet dashboard as
   "everything is fine".
4. **No alert for a call that never connects** at the platform level: the per-call reason is in
   `byReason`, but nothing aggregates "the answer-to-join median doubled since yesterday". That is the
   first rule I would add when someone can act on it.
