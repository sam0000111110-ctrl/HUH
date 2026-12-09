# Call reliability: flags, thresholds and activation

Everything in the call-reliability work ships **off**. A build with no environment set behaves
exactly like the build before this work. Turning a behaviour on is one server environment
variable plus a restart, and turning it off is the same variable set back to `false`.

One caveat, and it is in `docs/call-reliability/FLAG_AUDIT.md` in full: one of the flags below
has no production reader yet (`dataSaver`). They resolve and are served, and flipping one changes nothing; the table marks them.
`audioPriority`, `signalingReliability`, `degradationLadder` and `causeAttribution` were on that list
and are not any more: the call path reads the first on every connection-quality change, the Firestore
signaling service uses the second for the status sequence, the stale-status check and the invite
dedupe, and the call engine's tick loop drives the last two. `turnConfig` used to be on that list and is gone: the app takes TURN
from LiveKit's join response, so there was nothing for it to switch on.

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
| `incomingCallUi` | Incoming-call notification gets answer and decline, a full-screen intent when the platform allows it, and a timeout; the push is re-sent until the device acknowledges the ring (`POST /api/calls/:id/ring-ack`), up to `pushRetryCount` times | set `false` |
| `telemetry` | Per-call correlation, timeline and quality samples | set `false` |
| `stateMachine` | Server-authoritative call state, zombie cleanup, the rejoin window, and the per-participant silence check that ends a call when one side stops beating for `CALL_PARTICIPANT_SILENCE_MS` (120 s by default), billing up to the silence mark rather than to the sweep that noticed. **This flag also gates the client heartbeat** (`CallHeartbeat.kt`): with it off the app sends no beats and the server has nothing to judge | set `false` |
| `signalingReliability` | Sequenced signaling with ack, resend and dedupe, plus negotiation generations: a sequence on every status write, an out-of-order status dropped, one ring per invite (`FirestoreCallSignalingService.kt:74,113,148`) | a real switch; still needs the device row below |
| `fastDeathDetection` | Heartbeat and inbound-packet stall detection instead of waiting for ICE | set `false` |
| `recoveryLadder` | The staged plan is acted on, not only logged: after the wait, ICE-restart and relay windows the app asks the server for a fresh token and rejoins the same room, bounded by `maxAttempts` and the circuit breaker, and when the stages run out the call ends with `RECOVERY_EXHAUSTED` instead of sitting in "reconnecting". The ICE-restart and relay stages are timing only: LiveKit owns ICE and TURN and exposes neither to the app | set `false` |
| `networkChangeTrigger` | A network change starts recovery immediately | set `false` |
| `honestConnected` | "Connected" only after media is confirmed flowing both ways | set `false` |
| `startupSpeed` | Pre-warmed token, mic and candidate pool; callee prepares on ring | set `false` |
| `osSurvival` | A live call holds a partial wake lock so the CPU stays awake with the screen off | set `false` (the battery-optimisation prompt is not wired to a screen yet; see FLAG_AUDIT.md) |
| `interruptions` | GSM call, alarm, Bluetooth and mic-loss handling without ending the call | set `false` |
| `degradationLadder` | Step down and step back up, with hysteresis and cooldown: the call engine feeds connection quality to the ladder every two seconds and the ladder owns the camera while it is on (`CallLiveKitEngine.kt:224-238`) | a real switch; still needs the device row below |
| `causeAttribution` | Decide whether the cause is my network, the peer's, or my device: the call banner names the side instead of saying "weak connection" (`CallLiveKitEngine` tick, `MinimalCallOverlay.kt`) | a real switch; still needs the device row below |
| `audioPriority` | Audio keeps priority over video in the sender: on a poor or lost connection the camera is switched off, and comes back when the link does (`CallLiveKitEngine.kt:229-236`) | a real switch; still needs the device row below |
| `dataSaver` | Lower caps on mobile data and on relayed calls | not yet a switch: no reader yet (see FLAG_AUDIT.md) |
| `admissionControl` | A NEW call is refused with `SERVER_OVERLOAD` (503, retry in 15 s) once `CALL_MAX_CONCURRENT_CALLS` calls are in progress. Calls already running are never touched. With the cap unset (0) nothing is refused | set `false` |
| `streamHostGrace` | A host who leaves a live room no longer ends the broadcast on the spot: the leave is recorded and the stream ends only if the host does not come back inside `streamHostGraceMs`. Off, the leave ends the stream as it arrives (`realtimeEngine.js` webhook branch) | set `false` |
| `streamTokenRefresh` | `POST /api/streams/:id/token` hands a fresh LiveKit token to someone the stream already knows (the host, or a viewer it counts), for a broadcast that outlives the one hour a participant token lasts. Off, the path answers 404 and mints nothing | set `false` |
| `streamClientRecovery` | The app rejoins a live room whose connection dropped, on a fresh token, twice at most, and says so; if it cannot, the user is told instead of being left on the connecting screen. Off, the app does what it did before: no rejoin, no notice | set `false` |
| `streamForeground` | The host's own broadcast runs in a foreground service, so the camera and the microphone are not stopped when the host leaves the app or the screen goes off. The notification's Stop action goes through the same path as the stop button in the app. Off, the app does what it did before: no service, no notification | set `false` |
| `streamHeartbeat` | The host's app says every few seconds that it is still publishing, and a broadcast whose host goes quiet past `grace.streamHostSilenceMs` (10-120 s, default 30) is ended with reason `HOST_HEARTBEAT_LOST`. The host is told on its next beat: the route answers 410 with the reason, which the app shows as a banner, instead of leaving a dead room looking live on the host's own screen. Off, nothing beats and nothing is swept | set `false` |

`streamHeartbeat` must not be switched on before a build that sends beats exists: with the flag on the silence window starts when the room starts, so a build that never beats has every stream ended 30 s in. The app half ships first, then the flag.

`streamClientRecovery` needs `streamTokenRefresh` on the same server, because that flag is what makes `POST /api/streams/:id/token` exist. If the route answers 404 the app treats the rejoin as unavailable and behaves exactly as it does with `streamClientRecovery` off: no notice, no error, no changed screen. That is why the two flags can be switched on in either order.

Attempts are capped at two and reset only on a successful rejoin or when the room is closed. A long broadcast that drops three times ends on the connect-failed notice instead of trying for ever; that is the intended trade, and it is the reason the cap is two rather than unlimited.

**Release order for `stateMachine`.** The flag turns on the client's heartbeat as well as the
server's reaction to it. Turning the server side on before a client build ships that sends
heartbeats would leave the server with no beats to judge, so every call would look silent and be
ended at the silence mark. Ship the app first, then turn the flag on.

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
| `participantSilenceMs` | 120000 | 60000..900000 |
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
| `maxConcurrentCalls` (`CALL_MAX_CONCURRENT_CALLS`) | 0 = no limit | 0..100000 |
| `maxOutgoingPerUser` (`CALL_MAX_OUTGOING_PER_USER`) | 1 | 1..5 |
| `streamHostGraceMs` (`CALL_STREAM_HOST_GRACE_MS`) | 10000 | 0..30000 |

## Live streams

The live-stream path shares the media engine with calls (`CallLiveKitEngine`) but not yet the rest of
the stack: it has no heartbeat, no telemetry and no client-side recovery, so everything below the
first row is still missing and listed in the stream section of the findings index.

One thing is wired: `streamHostGrace`. Without it, a LiveKit `participant_left` for the host ends
the broadcast immediately, so a host whose connection drops long enough for LiveKit to declare them
gone loses the stream and every viewer with it. With the flag on, the leave is recorded
(`hostPendingLeaveAtMs`), a `participant_joined` for the same host clears it, and the 15-second
sweeper pass ends the stream only if the window expired. The window is `streamHostGraceMs`,
resolved here next to `webhookLeaveGraceMs` and defaulting to the same 10 s, so the two cannot
drift apart. A `room_finished` event still ends the stream at once: a closed room is proof, not a
suspicion.

`streamTokenRefresh` is the other wired piece. A participant token is minted for one hour
(`realtimeEngine.js` `_mintToken`) and a broadcast has no maximum duration, so a connection that
drops after that hour can never come back with the token the client holds. With the flag on,
`POST /api/streams/:id/token` mints a new one for the same identity and room, and only for someone
the stream already knows: the host, or a viewer still counted in `viewerUids`. Anyone else gets
403 and no token. With the flag off the path answers 404 and the engine mints nothing.

`streamClientRecovery` is the app's half. When a live room this device was in goes away, the app
asks for a fresh token (`StreamReconnectSource` → `POST /api/streams/:id/token`) and rejoins, twice
at most, telling the user it is reconnecting and telling them again whether it worked. The host is
covered as well as the viewer: before this, a host whose own publish stopped was never told. Off,
none of it runs and the app behaves exactly as it did.

## Stable rollout and control group

`CALL_ROLLOUT_PERCENT` (0..100, default 100) is the share of users who get the flags that are on. Each user lands in a fixed bucket (FNV-1a of the uid, modulo 100), so a user never flips between treated and control. Users outside the percent stay on the old behaviour and are the control group to compare against. 100 keeps today's meaning: every flag that is on applies to everyone.

Scope, stated plainly: the app applies the bucket to every flag it reads. Server-side behaviour that is global by design (zombie sweeper, rejoin window, admission control) is NOT split by user: those flags apply to all calls when on. A user in the control group still gets those server behaviours. Compare treated and control on the app-side measures, and treat the server flags as a separate step.

Automatic stop is not built. The manual stop is the flag set back to `false`, or `CALL_ROLLOUT_PERCENT=0`, plus a restart.

## Activation checklist (per flag)

1. Set the flag variable in the server environment and restart the backend.
2. Confirm the served values: `curl -s https://<host>/api/config/call-reliability | jq .flags`.
3. Install a build that reads it (any build after this batch reads the config at startup).
4. Watch the call metrics for the control group and the treated group for the agreed window.
5. Roll back by setting the flag back to `false` and restarting. No data migration, no app
   release, and calls already in progress are not interrupted.

## LiveKit today: self-hosted, with Cloud later

Production runs a self-hosted LiveKit today, and Sam plans to move to a hosted provider later.
Nothing in the app changes between the two: the app never hardcodes an ICE, STUN or TURN server,
it uses whatever the LiveKit server advertises in the join response. That is why the work below is
server configuration, not app code.

### TURN (the live gap today)

A self-hosted LiveKit without TURN fails on networks that block UDP and non-secure TCP: corporate
Wi-Fi, some carriers, some VPNs. LiveKit can terminate TURN itself, and once it is enabled every
client (including the Android SDK) receives it automatically.

In `livekit.yaml`:

```yaml
turn:
  enabled: true
  # Must match the TURN certificate exactly.
  domain: turn.<your-domain>
  # 443 when nothing sits in front of it, so it survives firewalls that only allow 443.
  tls_port: 443
  cert_file: /etc/livekit/turn.crt
  key_file: /etc/livekit/turn.key
  # Optional, helps on networks that allow UDP only to 443.
  # udp_port: 443
```

What that requires from the person wiring it:

1. A separate TURN DNS name (`turn.<domain>`) pointing at the LiveKit host.
2. A certificate for that name from a trusted CA. Self-signed certificates do not work.
3. Port 443/TCP open (and 443/UDP if `udp_port` is set), in addition to LiveKit's own 7880/7881
   and the RTC UDP range.
4. A restart of LiveKit, then a check that a client on a UDP-blocking network connects with
   "relay" as its selected candidate type.

If a load balancer sits in front of LiveKit, `tls_port` stays 5349 and the balancer terminates TLS.

### Webhook (server-side call state)

Self-hosted LiveKit sends webhooks from its own config:

```yaml
webhook:
  api_key: <LIVEKIT_API_KEY>
  urls:
    - https://<HUH_API_HOST>/api/webhooks/livekit
```

The handler verifies the signed `Authorization` JWT with `LIVEKIT_API_SECRET`, so `api_key` here
must be the same key the backend already uses. Do not create a second key pair for the webhook.
Events used: `room_started`, `room_finished`, `participant_joined`, `participant_left`.

Without the webhook the app-side grace window still works; only the server-side leave tracking
stays idle.

### When he moves to a hosted provider

Nothing to change in the app. Remove the `turn` and `webhook` blocks from the self-hosted config,
and set the same two things in the provider's dashboard: TURN is included and managed, and the
webhook is created against `https://<HUH_API_HOST>/api/webhooks/livekit` with the four events and
the existing key pair. `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` on the backend are
the only values that move.

## Which flags still need a real device

Everything above is unit-tested, and none of it is enabled for anyone. These need two phones
before they are turned on, because CI cannot see a call:

| Flag | What to check on a device |
| --- | --- |
| `recoveryLadder` | Airplane mode mid-call for longer than the SDK's own reconnect window: the app fetches a fresh token, rejoins the same room and the call comes back. If it cannot, the call ends with `RECOVERY_EXHAUSTED` rather than staying in "reconnecting". With the flag off the call ends the way it always did |
| `honestConnected` | A call where the other side is muted must not show "connected" until audio actually arrives |
| `fastDeathDetection` | Silence from the peer is noticed within `packetStallMs`, not when ICE finally gives up |
| `interruptions` | An incoming GSM call mutes the microphone and the call survives; unplugging the headset does the same |
| `osSurvival` | A locked screen for ten minutes keeps the call alive; the foreground service and the battery-optimisation exemption prompt both behave |
| `causeAttribution` | Two phones, one on mobile data throttled to 2G: the banner names the side that is actually weak, and when the microphone is muted at the source it says so instead of blaming the network. With the flag off the banner is the old generic line |
| `degradationLadder` | Ride a lift or walk into a basement until the connection reads poor for a few samples: video stops once, not repeatedly, and comes back only after the link is stable, not the moment it flickers. With the flag off nothing changes |
| `signalingReliability` | Two phones: a call that ends on one must not reopen on the other when a late status write lands, and a repeat invite snapshot must not re-ring. With the flag off both behave exactly as they do today |
| `audioPriority` | Walking out of Wi-Fi until the connection reads poor stops your video within a few seconds and audio keeps going; walking back brings the video back. With the flag off the same walk changes nothing |
| `startupSpeed` | Accepting a call joins noticeably faster; `POST /api/calls/prewarm` returns a token for that call only |

`osSurvival` is Android configuration rather than new logic: the foreground service already runs
with the `phoneCall` type, and the remaining pieces are the battery-optimisation exemption prompt
and a wake lock held only while a call is live.
