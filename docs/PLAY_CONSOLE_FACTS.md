# Play Console facts settled from the code

Read from `app/src/main/AndroidManifest.xml`, `app/build.gradle.kts` and the app sources on main. Account-side answers (the form itself, Pub/Sub, products) are in `docs/RELEASE_CHECKLIST.md`.

## App identity and API levels
| Fact | Value | Where |
|---|---|---|
| Package | `com.aistudio.ayer.live` | `app/build.gradle.kts` `applicationId` |
| Target API | 36 | `build.gradle.kts:50` |
| Compile API | 36.1 | `build.gradle.kts:45` |
| Minimum API | 24 (Android 7.0) | `build.gradle.kts:49` |
| Version | `1.0.0` code `10000` | `build.gradle.kts` |

## Permissions and the reason for each
| Permission | Why | Declaration needed |
|---|---|---|
| `INTERNET`, `ACCESS_NETWORK_STATE` | Talk to the backend and Firebase | no |
| `CAMERA` | Video calls and live streams. Optional hardware (`uses-feature camera required=false`) | no, runtime request |
| `RECORD_AUDIO` | Voice and video calls, voice notes | no, runtime request |
| `MODIFY_AUDIO_SETTINGS`, `BLUETOOTH_CONNECT` | Route call audio, including to a headset | no |
| `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MICROPHONE`, `FOREGROUND_SERVICE_CAMERA` | Keep an active call alive in the background. One service, `CallForegroundService`, type `microphone|camera`, started only for a live call and stopped when it ends | **yes**: foreground service types, with a short video of the in-call notification |
| `WAKE_LOCK` | Hold the CPU during a call, only when the `osSurvival` flag is on | no |
| `POST_NOTIFICATIONS` | Incoming call and message alerts | runtime request |
| `USE_FULL_SCREEN_INTENT` | Show the incoming call on a locked screen. Play grants it to calling and alarm apps only | **yes**: full-screen intent declaration, core use "calling" |
| `VIBRATE` | Ring and alerts | no |

No location, contacts, SMS, call log, phone state, storage, calendar or health permission is declared.

## Foreground service
`CallForegroundService` in the manifest: `exported="false"`, `foregroundServiceType="microphone|camera"`. At runtime the camera type is added only for video calls (`CallForegroundService.kt`, `ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA`). It carries a hang-up action and a tap-to-return action.

## Exported components
Only `MainActivity` (launcher) is exported. The receiver for declining a call and both services are not (`AndroidManifest.xml`).

## Backup
`allowBackup="false"`, with `backup_rules.xml` and `data_extraction_rules.xml` present.

## Declared SDKs (from `app/build.gradle.kts:206-263`)
Firebase (Authentication, Firestore, Storage, Cloud Messaging, Crashlytics, App Check with Play Integrity, AI Logic), Google credentials and Google ID sign-in, Google Play Billing, Google Play In-App Review, LiveKit and WebRTC, Room, Retrofit and OkHttp with Moshi, Coil, Lottie, Media3, ZXing. No advertising SDK. No analytics SDK other than Crashlytics. The location SDK line is commented out (`build.gradle.kts:261`).

## Play Billing
Coins are consumable in-app products bought through Play Billing (`PlayBillingManager.kt`). The server checks every receipt with Google and credits from its own catalog. An optional monthly subscription exists and is off until created in the console. There are no withdrawals.

## Audience, ads and content
18+ only, no ads, user-generated content with report and block, live video, in-app purchases. See `docs/legal/data-safety-answer-sheet.md` section 5.
