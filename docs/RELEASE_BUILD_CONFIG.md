# Release build configuration: what is verified and how

Read from `app/build.gradle.kts`, `app/proguard-rules.pro`, `app/src/main/AndroidManifest.xml` and the app sources on main. Nothing here was run on a device or against a real Play upload. CI only proves the R8 step finishes (`./gradlew :app:minifyReleaseWithR8`, `.github/workflows/ci.yml:389-390`); it does not run resource shrinking or the app.

## Version scheme
`versionName` is `major.minor.patch`. `versionCode = major * 1,000,000 + minor * 1,000 + patch` (`app/build.gradle.kts`, `appVersionCode`). 1.0.0 is 1,000,000, 1.0.1 is 1,000,001, and 1.1.0 is 1,001,000. The minor and patch fields must each stay below 1,000, or values can collide with the next field. The repository cannot know which code Play Console has already accepted: before every upload, check Play Console and ensure this versionCode is higher than the last accepted one. To release: change the three numbers in one place, nothing else.

## Verified for release (by reading)

| Item | Result | Where |
|---|---|---|
| Minify and resource shrinking on in release | On | `build.gradle.kts` `release { isMinifyEnabled = true; isShrinkResources = true }` |
| Debug-only paths unreachable in release | The App Check debug provider is behind `BuildConfig.DEBUG` and its library is `debugImplementation` only. Cleartext http is allowed only when `BuildConfig.DEBUG`. HTTP logging is `NONE` in release. Crashlytics collection is off in debug only | `AppCheckInitializer.kt:28-51`, `app/build.gradle.kts:362-363`, `CallBackendApi.kt:256-259`, `app/src/debug/AndroidManifest.xml` |
| Release refuses a non-https backend | Build fails without an `https://` `CALL_BACKEND_URL` | `app/build.gradle.kts:109-112` |
| Release refuses a missing Firebase config | A task stops the build when `app/google-services.json` is absent | `build.gradle.kts` after `googleServices {}` |
| No cleartext traffic | `cleartextTrafficPermitted="false"` | `res/xml/network_security_config.xml` |
| Verbose logs removed | `Log.v` and `Log.d` stripped | `proguard-rules.pro:40-46` |
| Models that R8 must not rename | Firestore documents `FirestoreUserDoc` and `AgeVerificationSubmissionDoc` carry `@Keep`; 94 of the 119 `@JsonClass` DTOs carry `@Keep`; `com.example.data.model.**` and the call DTO, request and response classes are kept by rule | `Models.kt:623-625,690`, `proguard-rules.pro:9-16` |
| Native and SDK keep rules | WebRTC, LiveKit and Play Billing are kept | `proguard-rules.pro:27-37` |
| Signing | Release signing reads local `keystore.properties`; with none, the build is unsigned. This repo never holds the keystore | `build.gradle.kts` `signingConfigs`, `scripts/build-release.sh` |

## Found and fixed in this pass
- **Gift animations and sounds could be stripped from a release build.** Their resource names are built at runtime from the server catalog (`GiftCatalogMapper.kt:57-61`, `GiftSoundPlayer.kt:21`, `LiveGiftAnimationOverlay.kt:348-350`) and looked up with `getIdentifier`. Resource shrinking cannot see such names and may remove `res/raw/gift_*`, which would only show up in a release build. `app/src/main/res/raw/keep.xml` now keeps all of `res/raw`. The size cost is the 12 files in that folder.

## Not verified, needs a real release build
1. After `./scripts/build-release.sh`, list the AAB's `res/raw` entries (for example `bundletool` or unzip the base module). All 12 files (`gift_anim_*.json`, `gift_*.ogg`) must be there.
2. Install the release build on a phone and play one gift animation with sound.
3. Sign in with Google on the release build (the release certificate SHA-1 and SHA-256 must be registered in Firebase, or Play App Signing's certificate if Google re-signs).
4. R8 may still strip something reflection needs that no rule names. Only an install that signs in, chats, calls and buys a pack tells you. `docs/RELEASE_DEVICE_CHECKS.md` is that list.
5. Keep `mapping.txt` of every release (`build.gradle.kts` copies it to `build/mapping/<versionName>-<versionCode>/`). Crash reports from the store are unreadable without it.
