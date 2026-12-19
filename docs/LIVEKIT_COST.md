# LiveKit cost: what bounds it, what measures it, what is a guess

LiveKit is the largest cost in HUH, and until this change nothing bounded it and nothing measured
it. This page says what was added, what the numbers are made of, and - in the same breath - which of
them are arithmetic and which are measurements. Nothing here changes the LiveKit plan, buys
anything, or touches billing: the plan is Sam's decision.

## The number this exists for

`docs/VETERAN_PRACTICES_AUDIT.md` (row 32, and Appendix A for the prices) puts **one hour at full
peak load at about USD 100, of which about USD 70 is downstream bandwidth**, and notes that the Ship
plan's 1,000-concurrent-connection ceiling is exactly the launch target.

**Every realtime number on this page is calculated, not measured, and no saving is claimed as
measured.** The only thing the change actually guarantees today is a bitrate ceiling the app applies
and a counter for anyone who ignores it. The model is: 720p publish at
about 1.5 Mbps, 1.0 Mbps received per participant in a 1:1 call, 32 kbps audio, 1.5 Mbps per
full-screen stream viewer, 400 users in 200 calls plus 600 viewers across 6 streams for the peak
shape. The prices are LiveKit Cloud's published rates on 19 December 2026
(`livekit.com/pricing`): USD 0.0005 per participant minute after 150,000 included, USD 0.12 per GB
downstream after 250 GB included, USD 50/month for the plan.

So: a cap at 540p for calls takes the publish bitrate from about 1.5 Mbps to about 0.9 Mbps, and the
audit's arithmetic for that is **about USD 71 an hour instead of about USD 100**. That is an estimate
from a bitrate assumption. No bill from a LiveKit account has been read, because there is no running
deployment to bill.

## What was added

Three pieces, in `backend/src/livekitCost.js`, `backend/src/livekitCostMeter.js` and the wiring in
`backend/src/server.js`.

### 1. Publish caps, issued by the server

| Room kind | Cap | Where it lands |
| --- | --- | --- |
| `call` (1:1 call) | 960x540, 900 kbps, 30 fps | the participant token's `metadata.publishCap` |
| `match` (random chat) | 960x540, 900 kbps, 30 fps | the participant token's `metadata.publishCap` |
| `stream` (live broadcast) | 1280x720, 1,500 kbps, 30 fps | the host's token only; a viewer publishes nothing and gets no cap |

Audio is not capped. It is 32 kbps in the same model, about 2% of the bill, and a call whose voice is
throttled to save that is a worse product for no money.

**Flag:** `LIVEKIT_COST_CAPS_ENABLED`, default **off**. Off, every token is minted exactly as before -
no `publishCap` key anywhere - and a test asserts that (`backend/test/livekitCostControl.test.js`,
"flag off: the call token a caller gets is exactly what it was before").

**What the provider can and cannot enforce, stated plainly.** A publish resolution is chosen by the
publisher's SDK. LiveKit's join token has no field for it (the video grant is room permissions), and
the room configuration a token can carry has `max_participants`, timeouts and agent dispatch but no
video encoding. Server-side enforcement of publish quality is an open feature request upstream
(`livekit/livekit#4295`). So:

- the server now **issues** the number, which is what makes the cost model server-owned rather than a
  constant inside the app;
- the provider's own `track_published` webhook reports the width and height it actually accepted, and
  the server counts a publication above the cap as `livekit_publish_cap_exceeded_total{kind}` and logs
  it;
- a modified client can still publish above the cap. It cannot do it quietly.

**The app honours the bitrate, and only the bitrate.** `app/src/main/java/com/example/calls/PublishCapPolicy.kt`
reads `publishCap` out of the join token the server minted and caps the camera's published
**bitrate and frame rate** in `videoTrackPublishDefaults`, never above what the app had already
chosen; `CallLiveKitEngine` applies it on every publish path (call, random-chat match, broadcast
host), and a viewer is untouched because it publishes nothing. The **resolution** in the cap cannot be
applied through this API: `livekit-android` 2.30.0's `VideoEncoding` carries no width or height, and
the camera is published through `setCameraEnabled`, which takes no capture options. Enforcing a
capture resolution would mean publishing the camera track by hand instead of through
`setCameraEnabled`, which is a bigger change than this one. So read every number below as a
**bitrate cap**, and the saving as the bitrate arithmetic that follows from it - not as a resolution
guarantee.

**The cap is cooperative.** Nothing in LiveKit refuses a client that publishes above it, so a modified
app can ignore it; `livekit_publish_cap_exceeded_total` is how anyone finds out, and it is why the
counter exists next to the cap rather than instead of it.

### 2. A cost meter

`createLiveKitCostMeter` samples the room state this process already holds once a minute and writes:

| Metric | Type | Labels | What it is |
| --- | --- | --- | --- |
| `livekit_participant_seconds_total` | counter | `kind` = `call`, `match`, `stream` | participant-seconds accumulated from this server's own room state. The driver of the participant-minute half of the bill |
| `livekit_estimated_downstream_bytes_total` | counter | `kind` | **estimated** downstream bytes: participant-seconds times a bitrate assumption, not a reading from the provider |
| `livekit_estimated_cost_usd_total` | counter | `kind` | **estimated** USD at the published rates: participant minutes plus downstream gigabytes |
| `livekit_rooms_open` | gauge | `kind` | rooms open at the last sample |
| `livekit_connected_participants` | gauge | `kind` | people in rooms at the last sample |
| `livekit_publish_cap_exceeded_total` | counter | `kind` | publications the provider reported above the cap |

The counting rules, because they are assumptions and a reader should see them:

- an `ACTIVE` call is two participants; a `RECONNECTING` call is one (one side is the reason the
  status changed); a `DIALING` call is none, because nobody is in the room yet;
- a random-chat match counts only when it has media: a text-only match is never given a LiveKit token;
- a live stream counts everyone in `viewerUids`, host included, and its downstream participants are one
  fewer, because the host does not download its own stream;
- sampling is once a minute, so a room that opens and closes inside one sample is missed, and a
  process that was frozen for an hour is charged one sample interval rather than an invented hour.

The meter is always on. It reads two maps and writes counters; it cannot fail a request, and a cost
nobody measures is the thing this was added to fix.

Reading it, in PromQL:

```
# participant-minutes per minute, by kind
sum by (kind) (rate(livekit_participant_seconds_total[5m])) * 60

# estimated USD per hour, by kind
sum by (kind) (rate(livekit_estimated_cost_usd_total[30m])) * 3600

# who is in rooms right now
sum by (kind) (livekit_connected_participants)
```

### 3. A budget alert

Two rules in `deploy/alerts/huh-alerts.yml`, in the shape the file already uses:

- `HuhLiveKitBudgetBurn` - estimated cost above **USD 12 per hour** for 15 minutes. That is roughly a
  tenth of the audit's full-peak hour, so it fires long before the peak shape does, and it is a
  starting threshold, not a measured one. Runbook: `docs/RUNBOOK.md#10-livekit-cost-is-running-hot`.
- `HuhLiveKitPlanCeiling` - `livekit_connected_participants` above 900 for 5 minutes. The plan's
  ceiling is 1,000 concurrent connections; at 900 the next hundred people are the problem, not the
  bill.

What to do when one fires is in the runbook section, not here.

## What is not verified (غير متحقق)

- **No Prometheus has evaluated these rules.** The alert expressions are written against metric names
  this code exports, and the code that exports them is tested, but no running Prometheus, Grafana
  Cloud or VictoriaMetrics instance exists to load the file. `promtool check rules` has not been run.
- **No LiveKit project has been measured.** No bill, no participant-minute total, no bandwidth figure
  from a real account. Every dollar on this page is arithmetic at published prices.
- **The Android side has not been compiled or run here.** `PublishCapPolicy.kt` and the change in
  `CallLiveKitEngine` are written but unverified locally - there is no Android SDK in this
  environment. The `android` job on the pull request is the first real compile, and no device has run
  it. What is proven on the server is that the token carries the cap.
- **The webhook breach counter is tested against a synthetic webhook**, signed the way LiveKit signs
  one, not against a real publication above the cap.

## Turning it on

```
LIVEKIT_COST_CAPS_ENABLED=true
```

Recreate the container; there is no restart-free path. Then:

1. Check `/metrics` for `livekit_participant_seconds_total` and `livekit_estimated_cost_usd_total`
   after a few minutes of real traffic. Zero everywhere with people in rooms means the meter is not
   running; a number that is obviously wrong (a single call costing dollars) means the bitrate
   assumption does not match what clients publish.
2. Watch `livekit_publish_cap_exceeded_total` for a day. It counts publications above the cap, which
   today is every client that publishes 720p into a 540p call - expected until the app reads the cap.
3. Compare `livekit_estimated_cost_usd_total` against the first real LiveKit invoice before trusting
   either number.

Turning the flag off restores the exact tokens from before; the meter and its counters keep running,
because they are observation, not behaviour.
