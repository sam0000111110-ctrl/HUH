# Call reliability flags: what each one actually changes

Every flag in `backend/src/callReliability.js` resolves from the environment, is served at
`GET /api/config/call-reliability`, and reaches the app in `CallReliabilityConfig.kt`. Resolving is
not the same as acting: this file records, for each flag, whether anything in the running app or
server reads it, and what is missing where nothing does.

`turnConfig` was on this list and has been deleted: the app takes TURN from LiveKit's join
response, so a server-issued ICE/TURN config does not exist for it to switch on. The `turn` block
of the served config stays, because `credentialTtlSeconds` is read by the prewarm path; its
`forceRelayAfterFailures` still has no reader.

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
| `osSurvival` | `CallSurvivalPolicy.kt`; `CallForegroundService.kt:99,133` | A live call holds a partial wake lock, released when the call ends. Off: nothing is acquired, exactly as before. The battery-optimisation exemption prompt is offered through `CallSurvivalPolicy.offerBatteryExemption` and still needs the screen that shows it |

## Flags that resolve and change nothing today

These five are switched by the environment and delivered to the app, and no production code path
reads them. Flipping one today has no effect; it is not a rollback, it is a no-op.

| Flag | Where the value stops | What is missing |
| --- | --- | --- |
| `signalingReliability` | `CallSignalingReliability.kt:18` (`isEnabled`), whose helpers are called only from tests | The sequencer, invite dedupe and resender are not called from the signaling service. LiveKit carries media signaling; the only signaling left to sequence is the ring/invite path |
| `degradationLadder` | `CallDegradationLadder` (`CallDegradation.kt:24`), constructed only in tests | Nothing steps video down and back up during a call |
| `causeAttribution` | `CauseAttributor` (`CallDegradation.kt:92`), called only in tests | Nothing decides "my network / peer's network / my device" before acting |
| `audioPriority` | `CallNetworkPolicy` (`CallNetworkPolicy.kt:40,42`), constructed only in tests | The policy is not called by the call path; no sender is told to drop video before audio |
| `dataSaver` | `CallNetworkPolicy` (`CallNetworkPolicy.kt:25`) | Same: the bitrate caps are computed in a policy nothing calls |

`CallNetworkPolicy` and `CallDegradationLadder` are fully unit-tested and correct; the gap is the
call site, not the logic.

## What this means for the rollout doc

`docs/CALL_RELIABILITY.md` lists all seventeen flags with "set `false`" as the rollback. For the five
above that rollback is meaningless today, because there is nothing on to turn off. The table in that
file marks them, and this file says what each one needs before it is a real switch.

Turning one on for real means, in this order:

1. Wire the call site behind the flag, so the flag-off path is exactly today's behaviour.
2. Add a test that the flag-off path issues no new call and the flag-on path does.
3. Add the device check to the "still need a real device" table in `docs/CALL_RELIABILITY.md`.
4. Then it is a switch: one environment variable plus a restart.
