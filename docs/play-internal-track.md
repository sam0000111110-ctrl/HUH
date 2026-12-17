# Play internal testing track: the steps Sam does himself

This is the path from a signed AAB on your PC to a build a small group can install from the Play Store. You own the Play Console account, so every step here is yours; nothing in this repo does it for you.

## 1. Create the app in Play Console
1. Play Console → **Create app**.
2. App name: `HUH`. Default language: Arabic.
3. App or game: **App**. Free or paid: **Free**.
4. Accept the declarations, then **Create app**.

## 2. Fill the App content section first
Internal testing will not go live until these are done, and they are the ones that take time to review:
- **Privacy policy**: publish `docs/legal/privacy-policy.md` (fill the `[TO FILL]` placeholders first) and paste its URL.
- **Account deletion**: publish `docs/account-deletion.md` and paste its URL. Play also asks for the in-app path; it is Profile → Delete account.
- **Data safety**: answer using `docs/legal/data-safety-answer-sheet.md` row by row.
- **Content rating**: complete the questionnaire (user-generated content, live video, chat, in-app purchases).
- **Target audience**: 18+ only.
- **Ads**: no ads.
- **App access**: the reviewers need a working account. Give them a test login and the coins needed to reach the paid features, or they will reject the build for inaccessible functionality.
- **Government apps / financial features / health**: answer no unless they apply.

### Declarations the manifest forces (file these before the first upload)
- **Full-screen intent** (`USE_FULL_SCREEN_INTENT`): Play Console, App content, "Full-screen intent permission". Declare the core use as incoming calls. Without the declaration Android 14+ can withhold the permission and Play flags the app.
- **Foreground service types** (`FOREGROUND_SERVICE_CAMERA`, `FOREGROUND_SERVICE_MICROPHONE`): App content, "Foreground service permissions". Declare the active call service for both types and attach a short video showing the in-call notification while the camera or microphone is on.
- **Camera and microphone permissions**: describe them in the Data safety form as used for live calls, not stored.
- **Data safety form**: must list display name and gift/rank stats as visible to other signed-in users (public profile route needs a login since 6 Dec 2026).
- **Account deletion**: the form asks for the in-app path and a web URL; the in-app route is `DELETE /api/account`.

## 3. Set up internal testing
1. **Testing → Internal testing → Create new release**.
2. Upload the signed AAB (`app/build/outputs/bundle/release/app-release.aab` from `./scripts/build-release.sh`).
3. Release notes: one line per change.
4. **Testers**: create an email list with your own address and the people testing. Save.
5. Copy the **opt-in link** and send it to those testers. They open it, accept, and install from Play.

## 4. Things that bite
- **The signing key is permanent.** The AAB must be signed with the same keystore you will use for production. If Play App Signing is on (it is by default), Google holds the app signing key and your keystore is the upload key: keep it, and never regenerate it casually.
- **versionCode must increase on every upload.** `./scripts/build-release.sh` takes it from the build; if Play rejects a duplicate, bump it before rebuilding.
- **Package name must match the Firebase app**: `com.aistudio.ayer.live`. A different package name means Firebase Auth, Firestore and the Google sign-in SHA-1 do not match, and sign-in fails on the installed build.
- **The release build needs a real https backend URL.** A placeholder URL installs fine and then fails at the first network call.
- **Firebase SHA-1**: the release keystore's SHA-1 and SHA-256 must be registered in the Firebase project (or in Play App Signing's certificate, when Google re-signs), otherwise Google sign-in fails only in the release build.
- **First review is slower than later ones.** Upload a day or two before you need it.

## 5. When it works
Internal testing is unlimited in tester count but the build still goes through review. Once the testers confirm the flows in `docs/real-device-test.md`, promote the same release to **Closed** and then **Production**; do not rebuild unless something changed.

## If the applicationId moves off `com.aistudio.ayer.live` (decision-ready)

The applicationId is the app's permanent identity in Play and Firebase. Today it is
`com.aistudio.ayer.live`, in three places in this repo:

- `app/build.gradle.kts:146` (`applicationId`)
- `backend/src/playBillingVerifier.js:135,318` and `backend/src/playReconciliation.js:41` (the default when
  `ANDROID_PACKAGE_NAME` is unset; Play purchase verification sends it)
- `web/index.html` (the Play link). The policy text itself is `docs/legal/privacy-policy.md`; `web/privacy.html` is now a pointer to it

Nothing in LiveKit references it: the backend mints tokens by user id, and the webhook is a
server-side URL.

### What it would break, and what must be recreated

| Piece | What happens | What must be done |
|---|---|---|
| Play Console listing | The package name is **permanent once the first AAB is uploaded**. There is no rename: a new package is a new app listing with no installs, reviews or ranking | Decide **before** the first upload. After it, the only paths are keeping the old package forever, or publishing a second app and asking users to move |
| Firebase Android app | `google-services.json` is bound to the package name; Firebase rejects the new one until a matching Android app exists | Create the new Android app in the same Firebase project, download the new `google-services.json`, keep the old one only if the old package is still shipped |
| Firebase Auth (Google sign-in) | Google sign-in matches the package name and the signing certificate's SHA-1/SHA-256 | Add the new package plus both fingerprints to the OAuth client; with Play App Signing, the fingerprint is Google's, taken from the Play Console |
| App Check (Play Integrity) | Registered per package name | Register the new package for Play Integrity, and re-check the token on the backend |
| FCM | Tokens are issued per app instance and app id | Nothing to migrate; devices register again on first launch. `google-services.json` must be the new one |
| Crashlytics / Analytics | Keyed to the Firebase app | New Firebase app entry; old data stays under the old app |
| Play Billing | Products, base plans and purchase tokens are per package | Recreate every product (coin packs and `huh_sub_monthly`) under the new package; purchase tokens from the old package are not valid for the new one |
| Backend purchase verification | Uses `ANDROID_PACKAGE_NAME`, defaulting to the old value | Set `ANDROID_PACKAGE_NAME` to the new package and restart; leaving the default would reject every purchase |
| Web pages | The Play link and the policy header name the package | Update `web/index.html` and `docs/legal/privacy-policy.md` |
| Play App Signing key | A new package gets its own signing key | New upload key/certificate in CI; the old one signs nothing once the old package is retired |
| Installed users | An app with a different applicationId is a different app to Android | No in-place upgrade: users must install the new one; the old one can only be updated under its own package |

### The decision this doc is waiting on

- **Move now, before the first upload.** Cost: one Firebase Android app, one OAuth client update,
  one App Check registration, new product ids (not yet created), and the package string in three
  files here. Nothing is live, so nothing is lost.
- **Keep `com.aistudio.ayer.live`.** Cost: the package keeps the old brand in the Play URL and in
  every install path forever, because it cannot change later.

It must happen before the first upload and never after. That is the whole reason this is written
down now rather than when it is convenient.
