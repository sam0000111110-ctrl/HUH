# Play internal testing track: the steps Sam does himself

This is the path from a signed AAB on your PC to a build a small group can install from the Play Store. You own the Play Console account, so every step here is yours; nothing in this repo does it for you.

## 1. Create the app in Play Console
1. Play Console → **Create app**.
2. App name: `Ayer`. Default language: Arabic.
3. App or game: **App**. Free or paid: **Free**.
4. Accept the declarations, then **Create app**.

## 2. Fill the App content section first
Internal testing will not go live until these are done, and they are the ones that take time to review:
- **Privacy policy**: publish `docs/privacy-policy.md` (fill the `[TO FILL]` placeholders first) and paste its URL.
- **Account deletion**: publish `docs/account-deletion.md` and paste its URL. Play also asks for the in-app path; it is Profile → Delete account.
- **Data safety**: answer using `docs/data-safety.md` row by row.
- **Content rating**: complete the questionnaire (user-generated content, live video, chat, in-app purchases).
- **Target audience**: 18+ only.
- **Ads**: no ads.
- **App access**: the reviewers need a working account. Give them a test login and the coins needed to reach the paid features, or they will reject the build for inaccessible functionality.
- **Government apps / financial features / health**: answer no unless they apply.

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
