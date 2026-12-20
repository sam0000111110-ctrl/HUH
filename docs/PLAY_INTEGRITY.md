# Play Integrity on money routes

What it does: the app proves to the backend that it is the real, Play-installed app on a genuine device before any route that moves coins is accepted. Without it, anyone with a valid login can script the API from a laptop.

How it works: the app already registers the Firebase App Check Play Integrity provider. `AppCheckInterceptor` now sends the App Check token as `X-Firebase-AppCheck` on every backend call (before this change the header was never sent, so the backend check could not be turned on). The backend verifies the token's signature, project number and issuer.

## Backend flags (default OFF, nothing changes until set)

| Env | Values | Effect |
|---|---|---|
| `FIREBASE_PROJECT_NUMBER` | numeric project number | Required for any mode. Without it the verifier rejects everything (it fails closed, so a token from a stranger's Firebase project can never pass). |
| `APP_CHECK_MONEY_MODE` | `off` (default), `shadow`, `enforce` | Applies only to the money routes (spend, gift, daily bonus, mission reward, purchase and subscription verify, payout request, paid-media unlock, match join). `shadow` logs and counts rejections (`money_app_check_rejected_total`), `enforce` answers 401 `APP_CHECK_REQUIRED`. |
| `APP_CHECK_MODE` | `off`, `shadow`, `enforce` | Same, for every `/api` route. Leave on `off` or `shadow`; use the money flag first. |
| `APP_CHECK_ALLOWED_APP_IDS` | comma list | Optional: pin the Firebase app id. |

## Steps Sam must do (Play Console and Firebase side, not done by code)

1. Play Console > the app > Test and release > App integrity > Play Integrity API: link the Google Cloud project that is the Firebase project.
2. Firebase Console > Project settings > General: copy the **project number** (digits). Set it as `FIREBASE_PROJECT_NUMBER` on the backend.
3. Firebase Console > Project settings > Your apps (Android): add the **SHA-256 of the Play app signing key** (Play Console > App integrity > App signing key certificate). The upload key SHA-256 too, if shown.
4. Firebase Console > App Check > Apps > the Android app > Play Integrity > Register. Keep enforcement for Firebase services as you like; that is separate from this backend flag.
5. Ship an app version containing this change to production (or the internal track you test on).
6. Set `APP_CHECK_MONEY_MODE=shadow`. Watch the logs / `money_app_check_rejected_total` for a few days. Rejections from real users mean their app is old (no header) or the setup above is incomplete.
7. When real users show near zero rejections, set `APP_CHECK_MONEY_MODE=enforce`. Old app versions will get `APP_CHECK_REQUIRED` on money routes, so make sure the update prompt or a minimum version is in place first.

## Limits, said plainly

- An App Check token is valid for a while (about an hour) and is not bound to a single request. It stops scripts and emulators, but it is not a per-request signature.
- If Google's key endpoint is unreachable, `enforce` rejects money requests (fail closed) until it recovers.
- Debug builds use the debug provider, which is not a real device check.
- Tested here: the backend gate with signed test tokens, the unpinned-project hole. Not tested: a real Play Integrity token on a real device, and the Android interceptor at runtime (CI only compiles it).

## What this switch is also for: the device claim

The per-device free-coin ceiling and the device half of a report ban both key on `x-device-id`, which
is the client's word. A client that invents an id per account is a new device to the server every
time, and no server-side check can tell it from a real phone. `APP_CHECK_MONEY_MODE=enforce` is what
changes that: the stock app derives the value itself, and a script cannot mint a token. The routes,
the limit and the recommendation are in docs/REPORT_AND_DEVICE_TRUST.md.
