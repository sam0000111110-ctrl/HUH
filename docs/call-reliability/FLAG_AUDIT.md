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
| `graceHangup` | `backend/src/server.js:621,640`; `AyerViewModel.kt:1998,2030` | A transient peer or room loss waits instead of ending the call |
| `incomingCallUi` | `backend/src/server.js:365`; `CallReliabilityRuntime.kt:39` | Answer/decline notification, ring ack and push retries |
| `telemetry` | `backend/src/callTelemetry.js:186`; `CallTelemetry.kt:38` | Per-call timeline and quality samples |
| `stateMachine` | `backend/src/callStateMachine.js:79` | Server-authoritative call state, zombie sweep, rejoin window |
| `fastDeathDetection` | `CallLiveKitEngine.kt:173`; `CallMediaHealth.kt:93` | Heartbeat and packet-stall detection |
| `recoveryLadder` | `CallRecoveryLadder.kt:74,79` | Stages recovery timing, stops at the breaker |
| `networkChangeTrigger` | `CallLiveKitEngine.kt:169`; `CallNetworkWatcher.kt:43` | A network change starts recovery immediately |
| `honestConnected` | `AyerViewModel.kt:2045` | "Connected" only once media is confirmed both ways |
| `startupSpeed` | `backend/src/callPrewarm.js:25`; `CallPrewarm` in `AyerViewModel.kt:1967`, `AyerFirebaseMessagingService.kt:69` | Pre-warmed token; callee prepares on ring |
| `interruptions` | `AyerViewModel.kt:2144` | GSM call, headset unplug and mic loss mute or pause instead of ending the call |
| `admissionControl` | `backend/src/server.js:357` | Refuses a NEW call with 503 once the concurrent cap is reached |
| `signalingReliability` | `FirestoreCallSignalingService.kt:74,113,148` | Stamps a sequence on every status write, drops a status that is older than the last one this device accepted, and surfaces one ring per invite instead of one per snapshot. Off: the sequence is 0 and every reader treats that as "no order" |
| `causeAttribution` | `CallLiveKitEngine.kt` quality tick; `AyerViewModel.kt` `onCauseAttributed`; `MinimalCallOverlay.kt` banner | Works out whether the trouble is this phone's network, the other side's, or this device's microphone, and names it in the call banner instead of the generic "weak connection" line. Off: the tick computes nothing and the banner is the generic line it always was |
| `degradationLadder` | `CallLiveKitEngine.kt:198-238` | A tick every two seconds feeds the connection quality to `CallDegradationLadder`, which steps video down after enough bad samples and back up only after a stable period, inside a cooldown. Off: the loop never starts. With it on it owns the camera, and `audioPriority` stops acting so the two cannot fight |
| `audioPriority` | `CallLiveKitEngine.kt:136` | On a poor or lost connection the camera is switched off and comes back when the link does. Audio is never dropped for quality reasons |
| `osSurvival` | `CallSurvivalPolicy.kt`; `CallForegroundService.kt:99,133` | A live call holds a partial wake lock, released when the call ends. Off: nothing is acquired, exactly as before. The battery-optimisation exemption prompt is offered through `CallSurvivalPolicy.offerBatteryExemption` and still needs the screen that shows it |

## Flags that resolve and change nothing today

One flag is left in this state: it is switched by the environment and delivered to the app, and no
production code path reads it. Flipping it today has no effect; it is not a rollback, it is a no-op.

| Flag | Where the value stops | What is missing |
| --- | --- | --- |
| `dataSaver` | `CallNetworkPolicy` (`CallNetworkPolicy.kt:25`) | Same: the bitrate caps are computed in a policy nothing calls. Wiring it is not a call site: LiveKit 2.30.0 publishes the camera through `LocalParticipant.setCameraEnabled(Boolean)`, which takes no options, and a bitrate cap is only reachable through `VideoTrackPublishOptions(videoEncoding = VideoEncoding(maxBitrate, maxFps))` at `publishVideoTrack`. So the camera publish path has to be rebuilt around an explicit track, which is a call-path change with device risk, not a flag flip |

`CallNetworkPolicy` and `CallDegradationLadder` are fully unit-tested and correct; the gap is the
call site, not the logic. For `dataSaver` the call site is the whole camera publish path, which is
why it is the most expensive of the three to make real.

## What this means for the rollout doc

`docs/CALL_RELIABILITY.md` lists all seventeen flags with "set `false`" as the rollback. For the five
above that rollback is meaningless today, because there is nothing on to turn off. The table in that
file marks them, and this file says what each one needs before it is a real switch.

Turning one on for real means, in this order:

1. Wire the call site behind the flag, so the flag-off path is exactly today's behaviour.
2. Add a test that the flag-off path issues no new call and the flag-on path does.
3. Add the device check to the "still need a real device" table in `docs/CALL_RELIABILITY.md`.
4. Then it is a switch: one environment variable plus a restart.
