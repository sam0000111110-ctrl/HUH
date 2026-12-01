# HUH production checklist

Status of work that needs a provider account or a human decision. Code-only items are tracked in pull requests.

## Done in code
- Backend: security headers, per-IP rate limiting, `/live` and `/ready` probes, graceful shutdown, structured error log, fail-fast production env validation (`backend/src/hardening.js`), dev auth blocked when `NODE_ENV=production`.
- Docker: multi-stage, `npm ci`, non-root user, healthcheck, `.dockerignore`.
- CI: backend tests, npm audit, Docker build, Android unit tests/lint/R8 build, Firestore rules tests, secret scan, Dependabot.
- `.gitignore` covers keystores, service accounts, `google-services.json`, env files.

## Needs provider wiring (credentials/accounts)
- Firebase project, `app/google-services.json`, App Check (Play Integrity / reCAPTCHA), Auth providers, deploy `firestore.rules`.
- LiveKit URL/key/secret and webhook pointing at `/api/webhooks/livekit`.
- Google Play Console app, upload keystore (`KEYSTORE_PATH`, `STORE_PASSWORD`, `KEY_PASSWORD`), billing products, service account, RTDN Pub/Sub push to `/api/billing/webhook/play-rtdn`.
- PostgreSQL (managed, TLS) and `DATABASE_URL`; run `npm run migrate`.
- Moderation provider keys, hosting + TLS domain, `CALL_BACKEND_URL` for the app, Sentry/Crashlytics.

## Needs a human/legal decision
- Privacy policy and terms (see `docs/legal/privacy-policy.template.md`), Play Data safety form, content rating, 18+ policy.
- Age-verification: ID image storage, encryption, retention period, provider.
- Turning on `PAYOUTS_ENABLED`, `AGENCIES_ENABLED`, `PAID_MEDIA_ENABLED`, `MISSION_REWARDS_ENABLED` (KYC, tax, payment licensing).

## Still to build in code
- Account deletion: in-app flow plus backend endpoint (Play requires it; must also have a web URL).
- Gradle wrapper script/jar (`gradlew`) is not in the repo; generate with `gradle wrapper`.
- Instrumented and release-build smoke tests; Crashlytics dependency; Firestore indexes file.
- Review Firestore rules where any signed-in user can read a collection.
- Replace in-memory rate limiter with an edge/Redis limit before running multiple instances.
