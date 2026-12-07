# Release checklist: what must be true before a build goes to Play, in order

Everything here is for the owner. This repo never holds the keystore, passwords or any secret, and no step here creates a tag or a release. Do each step in order and stop at the first one that fails.

## A. The code is ready
1. `main` is green on the **CI gate** at the commit you will build. `git log -1` is that commit.
2. Version bumped in one place: `appVersionMajor/Minor/Patch` in `app/build.gradle.kts` (scheme in `docs/RELEASE_BUILD_CONFIG.md`). Higher than the last upload.
3. The backend that this build talks to is deployed from the same or a later commit, and `GET /ready` answers.
4. Backend flags in production are the ones you intend. All of these default **off**: `PAYOUTS_ENABLED`, `AGENCIES_ENABLED`, `PAID_MEDIA_ENABLED`, `PAID_VIDEO_ENABLED`, `MISSION_REWARDS_ENABLED`, and the call flags. The server refuses to start in production with a missing moderation provider (set a key, or `MODERATION_PROVIDER=heuristic_local`), with `ALLOW_MISSING_OBFUSCATED_ACCOUNT_ID=true`, or with dev auth on (`backend/src/hardening.js`).
5. Database migrations applied (`npm run migrate`), through 015.
6. Retention purge decided: `RETENTION_PURGE_ENABLED`, dry run read, then `RETENTION_PURGE_DRY_RUN=false` (`docs/RETENTION.md`).

## B. Accounts and provider setup (yours)
7. Firebase project: real `app/google-services.json` in place (never committed), Auth Google provider, `firestore.rules`, `storage.rules` and `firestore.indexes.json` deployed.
8. App Check with Play Integrity registered. Leave enforcement off until the metrics look right.
9. LiveKit URL, key and secret on the backend, webhook pointing at `/api/webhooks/livekit`.
10. Play Console: app created, the five coin products with **the same prices as `SERVER_COIN_CATALOG`** (`backend/src/playBillingVerifier.js`), service account with the View financial data permission, RTDN Pub/Sub push to `/api/billing/webhook/play-rtdn`. VIP subscription only if you want it live (`docs/PLAY_CONSOLE_SUBSCRIPTION.md`).
11. Moderation provider keys, if you use one (`docs/PROVIDER_SETUP.md`).

## C. The public pages exist
12. Operator name, address, contact email, domain, jurisdiction chosen. Fill every placeholder in `docs/legal/` (see `docs/legal/README.md`). Nothing carrying a placeholder is published.
13. Privacy policy, terms and the account deletion page hosted at stable `https` URLs. The privacy contact is a real inbox.
14. Open decisions in `docs/legal/README.md` answered.

## D. Play Console forms (facts in `docs/PLAY_CONSOLE_FACTS.md`)
15. Data safety answered from `docs/legal/data-safety-answer-sheet.md`.
16. Permissions declarations: full-screen intent (incoming calls) and foreground service types camera and microphone, with the video Play asks for.
17. Content rating, target audience 18+, ads none, app access (a test login with coins for reviewers), account deletion URL.

## E. Build
18. `keystore.properties` and the keystore are on your machine only. Run `./scripts/build-release.sh`, which asks for the passwords and never stores them. `CALL_BACKEND_URL` must be an `https://` address.
19. Check the AAB: the version code is right, `res/raw` holds all 12 gift files (`docs/RELEASE_BUILD_CONFIG.md`).
20. Keep that build's `mapping.txt` somewhere safe.

## F. Test on a phone before wider release
21. Install from the internal testing track (`docs/play-internal-track.md`), not from a file.
22. Run `docs/RELEASE_DEVICE_CHECKS.md` on two phones. Row 20a (hang-up after the app is killed) and a gift with sound are the new ones.
23. One real small coin purchase, then one Play refund, and confirm the coins come back off.
24. Only then promote to closed, then production. Do not rebuild between steps. Tagging and releasing on GitHub is a separate yes from the owner.
