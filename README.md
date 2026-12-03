# HUH

Android app (Kotlin, Compose) plus a Node backend (`backend/`) for 1-on-1 calls, chat and billing.
Firebase project: `huh-2026`. Android applicationId: `com.aistudio.ayer.live`.

## Local setup
1. Put `google-services.json` from the Firebase console at `app/google-services.json` (gitignored).
2. Set `CALL_BACKEND_URL` (env var or a `.env` file in the repo root, gitignored). Must be `https://` for release builds.
3. Debug build: `gradle :app:assembleDebug`. Unit tests: `gradle :app:testDebugUnitTest`.

## Signed release build (local only)
Signing keys never go in the repo, CI or GitHub Secrets. CI only builds unsigned.
1. Create the keystore once (keep a backup somewhere safe):
   `keytool -genkeypair -v -keystore C:\keys\huh-release.keystore -alias huh -keyalg RSA -keysize 4096 -validity 10950`
2. Copy `keystore.properties.example` to `keystore.properties` (gitignored) and fill it in. Passwords may also come from env vars `STORE_PASSWORD` and `KEY_PASSWORD`; path from `KEYSTORE_PATH`, alias from `KEYSTORE_ALIAS` (default `huh`).
3. Add the SHA-1 and SHA-256 from `keytool -list -v -keystore C:\keys\huh-release.keystore -alias huh` to the Android app in Firebase (needed for Google Sign-In and App Check). Re-download `google-services.json` afterwards.
4. Play bundle: `gradle :app:bundleRelease` (output in `app/build/outputs/bundle/release`). Test APK: `gradle :app:assembleRelease`.
   The build stops if `CALL_BACKEND_URL` is not an https URL. Raise `versionCode` in `app/build.gradle.kts` for every upload.
5. Install the release APK and check sign-in, a call, push notifications and account deletion before uploading. R8 shrinking can break reflection-based code, and only a real release build shows that.

## Backend
See `backend/README.md` (env vars, Firebase Admin key as a mounted secret, migrations, Docker). Run tests with `cd backend && npm test`.

## Local backend + PostgreSQL in Docker (testing)
Runs the backend and its PostgreSQL ledger on your PC in Docker. Isolated from anything else on the machine: its own compose project (`huh-local`), its own ports and its own data volume. No cloud hosting and no Firebase changes. Placeholder values boot fine for a first run; calls need real LiveKit values.

PowerShell, from the repo root:
```powershell
# one-time: optional overrides (LiveKit keys, db password). Placeholders work without this step.
Copy-Item backend/env.docker.example .env
# build and start everything (runs the database migrations automatically first)
docker compose up -d --build
# check that it is up: the backend should show healthy
docker compose ps
curl.exe http://localhost:8480/health
# follow backend logs
docker compose logs -f backend
# re-run migrations after pulling new code
docker compose run --rm migrate
# stop (add -v to also wipe the local database data and start fresh next time)
docker compose down
```
Ports: backend on `8480`, PostgreSQL on `55434` (user `huh`, database `huh`, password from `HUH_DB_PASSWORD` in `.env`, the default is local-only). If either port ever clashes with another project, change it on the left side of the mapping in `docker-compose.yml` only. Point a debug app build at it with `CALL_BACKEND_URL=http://<your-PC-LAN-IP>:8480` (release builds require https). `ALLOW_DEV_AUTH=true` in the local defaults lets you exercise the API without Firebase sign-in; it stays local because `NODE_ENV=development` in this stack and the production env guard rejects it.

## More
- `docs/PRODUCTION_CHECKLIST.md`: what is done and what needs accounts or decisions.
- `docs/PLAY_DATA_SAFETY.md`: draft answers for the Play Data safety form.
- `web/`: privacy policy, account deletion page, landing page (Firebase Hosting). They contain placeholders and need legal review.
