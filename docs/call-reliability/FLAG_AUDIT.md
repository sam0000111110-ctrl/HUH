# Call reliability flags: what each one actually changes

Every flag in `backend/src/callReliability.js` resolves from the environment, is served at
`GET /api/config/call-reliability`, and reaches the app in `CallReliabilityConfig.kt`. Resolving is
not the same as acting: this file records, for each flag, whether anything in the running app or
server reads it, and what is missing where nothing does.

`turnConfig` was on this list and has been deleted: the app takes TURN from LiveKit's join
response, so a server-issued ICE/TURN config does not exist for it to switch on. The `turn` block
of the served config stays, because `credentialTtlSeconds` is read by the prewarm path; its
`forceRelayAfterFailures` still has no reader.

`causeAttribution`, `degradationLadder`, `audioPriority` and `signalingReliability` were on the
"changes nothing" list in the first version
of this audit, and they are not: the call path reads `audioPriority` in `CallLiveKitEngine` on every
connection-quality change, and `FirestoreCallSignalingService` uses `CallSignalingRuntime` for the
status sequence, the stale-status check and the invite dedupe. `degradationLadder` and `causeAttribution` are wired into the
call engine's tick loop; they were listed as inert because both classes were constructed only in
tests. That was wrong here, not in the code,
and it is corrected below.

Checked against `main` on 6 December 2026 by searching `backend/src` and `app/src/main` for each
flag name and for the class that would consume it, excluding tests and the config DTOs. A flag with
only test call sites counts as having no reader.

## Flags that change behaviour today

| Flag | Read in production at | What it changes |
| --- | --- | --- |
| `graceHangup` | `backend/src/routes/webhooks.js:91,1092`; `AyerViewModel.kt:2804,2748` | A transient peer or room loss waits instead of ending the call |
| `incomingCallUi` | `backend/src/server.js:833`; `CallReliabilityRuntime.kt:39` | Answer/decline notification, ring ack and push retries |
| `telemetry` | `backend/src/callTelemetry.js:186`; `CallTelemetry.kt:38` | Per-call timeline and quality samples |
| `stateMachine` | `backend/src/callStateMachine.js:81-84` | Server-authoritative call state, zombie sweep, rejoin window |
| `fastDeathDetection` | `CallLiveKitEngine.kt:290`; `CallMediaHealth.kt:93` | Heartbeat and packet-stall detection |
| `recoveryLadder` | `CallLiveKitEngine.kt` (Reconnecting branch), `CallReconnectController.kt`, `CallReconnectSource.kt` | Acts on the staged plan instead of only logging it: at the rebuild and rejoin stages it asks the server for a fresh token (`POST /api/calls/:id/reconnect-token`) and rejoins the same room, bounded by `maxAttempts` and the breaker, and ends the call with `RECOVERY_EXHAUSTED` when the stages run out. Off: the runtime logs and no rejoin is attempted |
| `networkChangeTrigger` | `CallLiveKitEngine.kt:286-287` (`CallNetworkWatcher.start`); `CallNetworkWatcher.kt:43` | A network change starts recovery immediately |
| `honestConnected` | `AyerViewModel.kt:2892` | "Connected" only once media is confirmed both ways |
| `startupSpeed` | `backend/src/callPrewarm.js:28`; `CallPrewarm` in `AyerViewModel.kt:2773`, `AyerFirebaseMessagingService.kt:84` | Pre-warmed token; callee prepares on ring |
| `interruptions` | `AyerViewModel.kt:2985` | GSM call, headset unplug and mic loss mute or pause instead of ending the call |
| `admissionControl` | `backend/src/server.js:788` | Refuses a NEW call with 503 once the concurrent cap is reached |
| `streamHostGrace` | `backend/src/server.js` (`setStreamHostGrace`), `realtimeEngine.js` webhook branch and `sweepPendingHostLeave` | A host's leave from a live room is recorded instead of ending the broadcast; the 15 s sweeper ends it only after `streamHostGraceMs`. Off: the leave ends the stream immediately |
| `streamTokenRefresh` | `backend/src/server.js` (`setStreamTokenRefresh`, `POST /api/streams/:id/token`), `realtimeEngine.js` `refreshStreamToken` | A fresh LiveKit token for the host or a counted viewer of a live room, for broadcasts longer than the one hour a participant token lasts. Off: the route is absent and the engine mints nothing |
| `streamClientRecovery` | `AyerViewModel.kt` (`recoverStreamConnection`, both stream connect sites), `StreamReconnectSource.kt`, `CallReliabilityConfig.kt` (the flag field) | A live room whose connection dropped is rejoined on a fresh token, twice at most, with a notice before and after. Off: the app does what it did before - no rejoin and no notice | Requires `streamTokenRefresh` on the server: with that flag off the token route answers 404 and the app falls back silently to the flag-off behaviour. At most two attempts, reset on a successful rejoin or on close.
| `streamForeground` | `AyerViewModel.kt` (host start and `closeLiveStream`), `StreamForegroundService.kt`, `StreamForegroundPolicy.kt`, `CallReliabilityConfig.kt` (the flag field), `AndroidManifest.xml` | The host's broadcast holds a foreground service with a Stop action while the flag is on. Off: no service is started and the host path is unchanged |
| `streamHeartbeat` | `backend/src/server.js` (`setStreamHeartbeat`, `POST /api/streams/:id/heartbeat`), `realtimeEngine.js` (`noteStreamHeartbeat`, `sweepSilentHosts`, the sweeper tick) | A broadcast whose host stopped saying it is publishing is ended after the configured silence window with reason `HOST_HEARTBEAT_LOST`, and the host is told on its next beat with a 410 and that reason. Off: nothing beats, nothing is swept, and the route does not exist |
| `signalingReliability` | `FirestoreCallSignalingService.kt:74,113,148` | Stamps a sequence on every status write, drops a status that is older than the last one this device accepted, and surfaces one ring per invite instead of one per snapshot. Off: the sequence is 0 and every reader treats that as "no order" |
| `causeAttribution` | `CallLiveKitEngine.kt` quality tick; `AyerViewModel.kt` `onCauseAttributed`; `MinimalCallOverlay.kt` banner | Works out whether the trouble is this phone's network, the other side's, or this device's microphone, and names it in the call banner instead of the generic "weak connection" line. Off: the tick computes nothing and the banner is the generic line it always was |
| `degradationLadder` | `CallLiveKitEngine.kt:315-348` | A tick every two seconds feeds the connection quality to `CallDegradationLadder`, which steps video down after enough bad samples and back up only after a stable period, inside a cooldown. Off: the loop never starts. With it on it owns the camera, and `audioPriority` stops acting so the two cannot fight |
| `audioPriority` | `CallLiveKitEngine.kt:249-257` | On a poor or lost connection the camera is switched off and comes back when the link does. Audio is never dropped for quality reasons |
| `osSurvival` | `CallSurvivalPolicy.kt:19`; `CallForegroundService.kt:158`, released at `:170` | A live call holds a partial wake lock, released when the call ends. Off: nothing is acquired, exactly as before. The battery-optimisation exemption prompt is offered through `CallSurvivalPolicy.offerBatteryExemption` and still needs the screen that shows it |

## Flags that resolve and change nothing today

One flag was in this state until this change, and it is now wired (with one half left open, stated
below). For the record of what the state meant: a flag switched by the environment and delivered to
the app that no production code path reads is not a rollback, it is a no-op.

| Flag | Where the value stops | What is missing |
| --- | --- | --- |
| ~~`dataSaver`~~ | Wired: `CallLiveKitEngine.applyDataSaverCap` sets the room's `videoTrackPublishDefaults` (`VideoEncoding(maxBitrate, maxFps)`) before the camera is published, so `setCameraEnabled(Boolean)` publishes at the capped rate. Half-wired on purpose: the **mobile-data** cap is live (`CallNetworkWatcher.isOnMobileData`), the **relayed** cap is not, because LiveKit's public API does not expose the selected ICE candidate pair and capping on a guess would cost quality for nothing. Flag stays OFF by default and no device row has been run yet |

`CallNetworkPolicy` and `CallDegradationLadder` are fully unit-tested and correct; the gap was the
call site, not the logic. `dataSaver` needed no rebuilt publish path after all: the SDK applies
`LocalParticipant.videoTrackPublishDefaults` to every camera publish, so the cap is a property set
before `setCameraEnabled(true)`. What is still missing is the device row (does a capped call look
acceptable on a real phone on mobile data?) and the relayed half.

## What this means for the rollout doc

`docs/CALL_RELIABILITY.md` lists all nineteen flags with "set `false`" as the rollback. For the five
above that rollback is meaningless today, because there is nothing on to turn off. The table in that
file marks them, and this file says what each one needs before it is a real switch.

Turning one on for real means, in this order:

1. Wire the call site behind the flag, so the flag-off path is exactly today's behaviour.
2. Add a test that the flag-off path issues no new call and the flag-on path does.
3. Add the device check to the "still need a real device" table in `docs/CALL_RELIABILITY.md`.
4. Then it is a switch: one environment variable plus a restart.
