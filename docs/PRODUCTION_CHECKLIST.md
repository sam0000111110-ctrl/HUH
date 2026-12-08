# HUH production checklist

Status of work that needs a provider account or a human decision. Code-only items are tracked in pull requests.

## Done in code
- Backend: security headers, per-IP rate limiting, `/live` and `/ready` probes, graceful shutdown, structured error log, fail-fast production env validation (`backend/src/hardening.js`), dev auth blocked when `NODE_ENV=production`.
- Docker: multi-stage, `npm ci`, non-root user, healthcheck, `.dockerignore`.
- CI: backend tests, npm audit, Docker build, Android unit tests/lint/R8 build, Firestore rules tests, secret scan, Dependabot.
- `.gitignore` covers keystores, service accounts, `google-services.json`, env files.

## Needs provider wiring (credentials/accounts)
- Firebase project, `app/google-services.json`, App Check (Play Integrity in release, debug provider in debug; link the Cloud project in Play Console once the app is listed and add the Play App Signing SHA-256), Auth providers, deploy `firestore.rules`.
- LiveKit URL/key/secret and webhook pointing at `/api/webhooks/livekit`.
- Google Play Console app, upload keystore (`KEYSTORE_PATH`, `STORE_PASSWORD`, `KEY_PASSWORD`), billing products, service account, RTDN Pub/Sub push to `/api/billing/webhook/play-rtdn`.
- PostgreSQL (managed, TLS) and `DATABASE_URL`; run `npm run migrate`.
- Moderation provider keys, hosting + TLS domain, `CALL_BACKEND_URL` for the app, Sentry/Crashlytics.

## Blocking the store listing

- The operator's legal name, a postal address, a contact email and a domain do not exist anywhere in this repo. Every place that needs one carries a `[[MARKER]]`: `docs/legal/privacy-policy.md`, `docs/legal/terms-of-service.md` and `docs/legal/account-deletion-page.md`. `docs/legal/owner-facts-needed.md` lists every marker and what fills it. Sam has no domain yet and will supply these later. **The privacy policy, the deletion page and the Play listing cannot go live until real values replace every one of them**, and nothing carrying a marker may be published. Do not invent them, and do not remove those markers; they are separate from the retention markers, which can go once the code matches.

## Retention enforcement (separate from the identity placeholders)

- Account deletion deletes the account's content and finishes what it has to leave behind through `content_purge_queue` (`docs/account-deletion.md` section 3a). That part is enforced by code.
- Money retention is enforced by `backend/src/retentionPurge.js` (`docs/RETENTION.md`, migration `012_retention_purge.sql`): money records past 5 years after the last transaction, and soft-deleted `users` rows past their grace once nothing is left inside the money window, with open holds, payouts and reports always keeping an account.
- One step is Sam's: the job ships **off, and dry-run when on**. Set `RETENTION_PURGE_ENABLED=true`, read a `RETENTION_PURGE_DRY_RUN` row in `audit_logs` to see what it would delete, then set `RETENTION_PURGE_DRY_RUN=false`. Until that flip, the money-retention sentence is what the code does when switched on, not what is running. Filling in the operator's name and email does not change this, and flipping the flag does not remove the identity placeholders.
- Call, stream and moderation records have no decided retention period, so nothing purges them.

## Needs a human/legal decision
- Privacy policy and terms (see `docs/legal/privacy-policy.template.md`), Play Data safety form, content rating, 18+ policy.
- Age-verification: ID image storage, encryption, retention period, provider.
- Turning on `PAYOUTS_ENABLED`, `AGENCIES_ENABLED`, `PAID_MEDIA_ENABLED`, `MISSION_REWARDS_ENABLED` (KYC, tax, payment licensing).

## Done since this list was written
- Account deletion exists: in-app flow (profile screen) calls the backend endpoint, removes Firestore data, then the Auth account. Web page in `docs/legal/account-deletion-page.md`. What it actually deletes, and the eight gaps left before it satisfies Play, are in `docs/account-deletion.md`.
- Crashlytics (release only), release signing from local `keystore.properties`, backend reads the Firebase Admin key from a mounted file, release builds refuse a non-https `CALL_BACKEND_URL`.
- Root `README.md` has build and release steps. `docs/legal/data-safety-answer-sheet.md` has the draft Data safety answers.

## Still to do in code
- `gradlew` and the wrapper jar are not in the repo (CI uses setup-gradle). Generate with `gradle wrapper` locally and commit if wanted.
- Instrumented and release-build smoke tests (need a device). The manual passes the recent fixes need are listed row by row in `docs/RELEASE_DEVICE_CHECKS.md`.
- Firestore indexes: `firestore.indexes.json` now exists with the eight collection-group indexes the retention, deletion and paid-media cleanup code needs (each one is listed by `backend/test/firestoreIndexes.test.js`, which fails when a query has no index). `firebase deploy --only firestore:indexes` is the owner step. Client queries in the app use a single field each, so they need no composite index.
- Email and date of birth are no longer on the readable `users/{uid}` profile: the app writes them to `users/{uid}/private_settings/identity`, which only the owner and an admin may read, and deletes the old fields on the next sign-in sync (`FirestoreChatService.savePrivateIdentity`). `age_verifications/{uid}` holds the same two fields and is owner-or-admin only in `firestore.rules`. Still open: accounts that have not signed in since that change still carry `email` and `dob` on their profile document, so one scrub pass is needed before release. The pass exists: `node backend/scripts/scrubIdentity.mjs` lists what it would clear and changes nothing, `--apply` removes only those two fields from only the documents that have them, and `--limit N` narrows it; it is not run against the real project yet; and `users/{uid}` is readable by any signed-in user unless `profileVisibility` is `PRIVATE_HIDDEN`, which has to stay true for every field added there later.
- Replace the in-memory rate limiter with an edge/Redis limit before running several instances.
- App Check enforcement stays off until real traffic is checked in the App Check metrics.
