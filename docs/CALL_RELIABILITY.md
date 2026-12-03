# Call reliability: flags, thresholds and activation

Everything in the call-reliability work ships **off**. A build with no environment set behaves
exactly like the build before this work. Turning a behaviour on is one server environment
variable plus a restart, and turning it off is the same variable set back to `false`.

## Where the values live

- Server: `backend/src/callReliability.js`. Resolved once at boot from the environment, clamped
  into `CALL_RELIABILITY_BOUNDS`, served at `GET /api/config/call-reliability` (public, like
  `/api/config/flags`).
- App: `app/src/main/java/com/example/calls/CallReliabilityConfig.kt`. Same DTOs, the same
  bounds applied client-side (`sanitized()`), a SharedPreferences cache, and bundled defaults so
  a device that never reaches the server still has every value.
- The FCM service and the notification actions read the same snapshot through
  `CallReliabilityRuntime`.

A value that is missing keeps its default. A value that is malformed keeps its default. A value
out of range is clamped. Nothing in this path can throw into a call.

## Flags

Each flag is `CALL_RELIABILITY_<FLAG_IN_UPPER_SNAKE>`.

| Flag | What it changes | Rollback |
| --- | --- | --- |
| `graceHangup` | A transient peer or room loss no longer ends the call: the server records the leave and waits, the app shows "reconnecting" and cancels if the peer returns | set `false` |
| `incomingCallUi` | Incoming-call notification gets answer and decline, a full-screen intent when the platform allows it, and a timeout | set `false` |
| `telemetry` | Per-call correlation, timeline and quality samples | set `false` |
| `stateMachine` | Server-authoritative call state, zombie cleanup and the rejoin window | set `false` |
| `signalingReliability` | Sequenced signaling with ack, resend and dedupe, plus negotiation generations | set `false` |
| `fastDeathDetection` | Heartbeat and inbound-packet stall detection instead of waiting for ICE | set `false` |
| `recoveryLadder` | Staged recovery: wait, ICE restart, relay, rebuild, rejoin, then end with a reason | set `false` |
| `networkChangeTrigger` | A network change starts recovery immediately | set `false` |
| `turnConfig` | Server-issued ICE/TURN config with multiple transports and long-lived credentials | set `false` |
| `honestConnected` | "Connected" only after media is confirmed flowing both ways | set `false` |
| `startupSpeed` | Pre-warmed token, mic and candidate pool; callee prepares on ring | set `false` |
| `osSurvival` | Background and lock-screen survival work | set `false` |
| `interruptions` | GSM call, alarm, Bluetooth and mic-loss handling without ending the call | set `false` |
| `degradationLadder` | Step down and step back up, with hysteresis and cooldown | set `false` |
| `causeAttribution` | Decide whether the cause is my network, the peer's, or my device before acting | set `false` |
| `audioPriority` | Audio keeps priority over video in the sender | set `false` |
| `dataSaver` | Lower caps on mobile data and on relayed calls | set `false` |

## Thresholds

Names are `CALL_<THRESHOLD_IN_UPPER_SNAKE>` (for example `CALL_PEER_LEAVE_GRACE_MS`). Defaults and
bounds:

| Key | Default | Bounds |
| --- | --- | --- |
| `peerLeaveGraceMs` | 5000 | 0..15000 |
| `roomDisconnectGraceMs` | 8000 | 0..20000 |
| `webhookLeaveGraceMs` | 10000 | 0..30000 |
| `localSampleMs` | 2000 | 1000..30000 |
| `serverSampleMs` | 5000 | 2000..60000 |
| `retentionDays` | 30 | 1..90 |
| `mosHysteresisMs` | 4000 | 0..30000 |
| `oneWayAudioWindowMs` | 6000 | 2000..30000 |
| `rejoinWindowMs` | 30000 | 0..120000 |
| `zombieTimeoutMs` | 60000 | 10000..300000 |
| `heartbeatMs` | 5000 (state machine) / 1000 (death detection) | 500..5000 |
| `firstWaitMs` | 2000 | 0..10000 |
| `iceRestartTimeoutMs` | 5000 | 2000..20000 |
| `relayTimeoutMs` | 8000 | 2000..30000 |
| `rebuildTimeoutMs` | 10000 | 2000..30000 |
| `maxAttempts` | 3 | 1..5 |
| `circuitBreakerFailures` | 2 | 1..5 |
| `packetStallMs` | 3000 | 1000..15000 |
| `credentialTtlSeconds` | 3600 | 600..86400 |
| `forceRelayAfterFailures` | 2 | 1..5 |
| `downswitchSamples` | 3 | 1..10 |
| `upswitchStableMs` | 15000 | 2000..60000 |
| `cooldownMs` | 10000 | 1000..60000 |
| `videoBitrateMobileKbps` | 600 | 100..4000 |
| `videoBitrateTurnKbps` | 400 | 100..4000 |
| `audioBitrateKbps` | 32 | 8..128 |
| `pushRetryCount` | 4 | 0..10 |
| `pushRetryIntervalMs` | 5000 | 1000..15000 |
| `notificationTimeoutMs` | 45000 | 5000..120000 |

## Activation checklist (per flag)

1. Set the flag variable in the server environment and restart the backend.
2. Confirm the served values: `curl -s https://<host>/api/config/call-reliability | jq .flags`.
3. Install a build that reads it (any build after this batch reads the config at startup).
4. Watch the call metrics for the control group and the treated group for the agreed window.
5. Roll back by setting the flag back to `false` and restarting. No data migration, no app
   release, and calls already in progress are not interrupted.

## LiveKit Cloud console steps (production is LiveKit Cloud)

TURN/TLS is managed by LiveKit Cloud, so no TURN server has to be run or configured.

Webhooks are what make the server-side side of `graceHangup` (and any server-side call state)
work. In the LiveKit Cloud dashboard:

1. Open the project, then **Settings -> Webhooks -> Create webhook**.
2. URL: `https://<HUH_API_HOST>/api/webhooks/livekit` (the same host the app calls).
3. Events: `room_started`, `room_finished`, `participant_joined`, `participant_left`.
4. The handler verifies the signed `Authorization` JWT with `LIVEKIT_API_SECRET`, so the webhook
   must be signed with the same key and secret the backend already uses. Do not create a second
   key pair for the webhook.
5. Send a test event from the dashboard and confirm `200` in the LiveKit delivery log.

Without the webhook the app-side grace window still works; only the server-side leave tracking
stays idle.
