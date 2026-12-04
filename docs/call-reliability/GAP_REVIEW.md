# Call reliability: gap review of main against the engineer spec

Grades: **verified** = a test ran and passed in CI; **inferred** = read from the code; **unverified** = cannot be checked without devices, a real network or load. Nothing below was run on a phone.

## Prompt evaluation (spec section 3)

Verdict: suitable with changes.

- Wrong assumption: the spec assumes 1:1 WebRTC peer to peer with our own signaling and TURN. The app uses LiveKit (an SFU, self-hosted today). LiveKit's SDK already does ICE, resume and full reconnect, and serves TURN when enabled in `livekit.yaml`. So "ICE restart / rebuild the PeerConnection" must not be done a second time in app code. Our job is to observe LiveKit's reconnect events, bound them with timeouts and a breaker, tell the user honestly, and rejoin through the server state machine.
- Right assumptions: server-authoritative call state, push for incoming calls, telemetry, flags with server-owned thresholds.
- Group calls: none found in the call code, so no SFU decision is needed for calls. (LiveKit is already an SFU for live streams.)
- Added: end-reason list was missing permission, mic in use, ICE, DTLS, signaling, OS kill, version and overload. Added in #152.

## Outage map (where a call is ended or hung)

| Where | Trigger | Can a transient event trigger it? |
| --- | --- | --- |
| `AyerViewModel` `onRemoteParticipantLeft` | peer left the room | yes when `graceHangup` is off; with it on, a grace timer waits for the peer to return |
| `AyerViewModel` `onDisconnected` (room) | LiveKit gave up reconnecting | same as above |
| `AyerViewModel` LIVEKIT_CONNECT_FAILED | first connect failed | no retry; fails once |
| `AyerViewModel` MAX_DURATION_REACHED | server call-length cap | no, by design |
| `AyerViewModel` PEER_ENDED / REJECTED_BY_CALLEE | other side's decision | no |
| Notification hang up | user | no |
| Server `endCall` from sweeper | zombie timeout, rejoin timeout, budget | zombie/rejoin only with `stateMachine` on; budget by design |
| Logout / app close | user | no |

Grade: inferred (code reading, grep of every `endCallSession` and `disconnect` site).

## Single points of failure and scaling limits

- Call state (`callEngine.calls`), per-user rate limits, the match queue and call telemetry live in process memory. `server.js` itself warns that Redis is not wired and only one instance is supported. One backend instance is the single point: a restart loses in-memory call state. (inferred)
- LiveKit single host: media and TURN. (inferred from `docs/CALL_RELIABILITY.md`)
- Postgres for the ledger. (inferred)
- Telemetry is in memory, pruned by retention. Not a call risk while off.
- Capacity: not measured. Load scripts are in `scripts/load` once that PR merges; any number from them is unverified until Sam runs them on staging.

## Gap table

| Item (spec phase) | State | Grade | Action |
| --- | --- | --- | --- |
| P0 report, outage map, SPOFs, capacity | this file | inferred | done here |
| P1 call id, timeline, fixed end reasons | exists, list completed in #152 | verified (unit) | none |
| P1 quality samples, MOS with hysteresis, one-way audio | exists and wired (`CallMediaHealth`, `CallTelemetry`) | verified (unit), unverified on device | device check |
| P1 dashboard and alerts | admin summary exists; alert rules not written | inferred | alert rules file |
| P1 after-call quality question | not built, changes user experience | n/a | Sam decides |
| P2 server state machine, zombie, rejoin | exists | verified (unit) | device check |
| P2 signaling ack/seq/dedupe | `CallSignalingRuntime` is used by the Firestore signaling service; sequence tracker, invite dedupe, generations and resender classes exist and are tested but are not called | inferred | wire only the ring signaling (LiveKit handles media signaling) |
| P2 fast death detection | `CallHeartbeat` and `CallMediaHealth` wired | verified (unit), unverified on device | device check |
| P2 recovery ladder | `CallRecoveryRuntime` is wired to LiveKit reconnect events but only observes and logs; it does not act. Correct design for an SFU | inferred | keep; use it for timeouts, breaker and honest messaging |
| P2 network change trigger | no `NetworkCallback` in the app | inferred | add behind `networkChangeTrigger` |
| P2 TURN | server config only (`livekit.yaml`), needs Sam to wire; no open relay from our code | inferred | device check TURN-only; second provider is a cost question |
| P2 honest "connected" | wired | verified (unit), unverified on device | device check |
| P2 preflight check before ringing | not found | inferred | add behind a flag |
| P2 prewarm, ring ack, push retry, expiry | wired | verified (unit) | device check |
| P3 foreground service type | manifest says `microphone\|camera`; docs say `phoneCall`; no battery-optimisation prompt | inferred | check current Android docs before changing |
| P3 interruptions (GSM, Bluetooth, mic lost) | `CallInterruptionPolicy` exists and is not called | inferred | wire behind `interruptions` |
| P3 weak device: drop video before audio | not built | inferred | with degradation work |
| P4 shared state, Redis, horizontal scale, draining | not built | inferred | cost and infra decision for Sam |
| P4 admission control | built in #152, flag off, no default cap | verified (unit) | Sam sets the cap after load tests |
| P4 rate limit on call start | exists (5 per minute) | inferred | check token and prewarm endpoints |
| P4 load scripts | in `scripts/load` | unverified until run | Sam runs on staging |
| P5 degradation ladder, cause attribution | classes exist and are tested; not called | inferred | wire behind flags, after reading LiveKit adaptive-stream docs |
| P5 audio priority, Opus FEC/DTX, bitrate caps | `audioPriority` wired; caps live in an unwired policy | inferred | wire with `dataSaver` |
| P5 automatic Wi-Fi to mobile data | not done | n/a | Sam must approve (uses the user's data plan) |
| P6 stable control group, staged rollout, auto stop | kill switch = flag back to `false`; no cohort or auto stop | inferred | rollout percent flag |
| P6 runbook | activation and rollback in `docs/CALL_RELIABILITY.md`; alert meanings missing | inferred | extend |
| P7 two-party simulation with faults | `callSimulation.test.js` and a call CI workflow | verified (CI) | none |
| P7 real devices, network shaping, long calls | not possible here | unverified | `docs/PRODUCTION_VERIFICATION.md` |

## Questions that need Sam

1. Redis or other shared state for more than one backend instance (cost, infrastructure).
2. A second TURN provider (cost).
3. The value of `CALL_MAX_CONCURRENT_CALLS` (after the load run).
4. Automatic Wi-Fi to mobile data (not built).
5. The after-call quality question (not built).
