# Deploy runbook: one VPS, from nothing to a working API

This is the ordered version of what the repo already enforces in code. Everything below is read out of the tree at the commit it was written on: the environment validator, the migration runner, the server's own startup path, and the Gradle file that sets the app's API address. Where a value can only be known once the VPS exists, there is a marked blank instead of a guess.

Nothing in this file is a secret. Keys, passwords and tokens stay in the environment file on the server and are never committed.

Placeholders used below: `<DOMAIN>`, `<SERVER_IP>`, `<DB_PASSWORD>`, `<ADMIN_UID>`. Fill them as you go.

## 0. What has to exist before the first command

- A domain you control. The DNS record is the only step that happens at the registrar, not on the server.
- An Ubuntu 24.04 LTS VPS with Docker and the compose plugin, 2 vCPU and 4 GB. One backend process only: rate limits, the match queue and live call state live in process memory, and the server refuses a multi-instance configuration on purpose (`backend/src/hardening.js:158-163`).
- PostgreSQL. `deploy/docker-compose.prod.yml` runs PostgreSQL 16 in a container on the same host with a named volume; a managed database is the other option and `docs/PROVIDER_SETUP.md` §3 has the choice.
- A Firebase project, a LiveKit project, a Google Play service account with the `androidpublisher` scope, and either a moderation provider key or a deliberate decision to run keyword-only moderation.
- The Android release build reads its API address from a file in the repo, so plan to set it before the build you install (`callBackendUrl` at `app/build.gradle.kts:61`, see step 3f).
## 1. What the server reads from the environment

The split below is not documentation by memory: it is enforced at boot by `validateProductionEnv` (`backend/src/hardening.js:125-165`), called at startup with `process.env` (`backend/src/server.js:2077`) and aborting the process when anything in the first group is missing (`:2078-2081`). The full commented list with defaults is `backend/.env.example`; the groups here say what the code does with each one.

### 1a. Required in production (`backend/src/hardening.js:125`)

| Variable | What it is | Checked |
|---|---|---|
| `LIVEKIT_URL` | LiveKit websocket endpoint | Must start with `wss://` (`backend/src/hardening.js:134`) |
| `LIVEKIT_API_KEY` | LiveKit key | Placeholder values rejected (`backend/src/hardening.js:135-137`) |
| `LIVEKIT_API_SECRET` | LiveKit secret | Placeholder values rejected (`backend/src/hardening.js:135-137`) |
| `FIREBASE_PROJECT_ID` | Must match the Android app's Firebase project | Placeholder values rejected (`backend/src/hardening.js:135-137`) |
| `DATABASE_URL` | Postgres connection string | The example credentials `ayer_password@localhost` are refused (`backend/src/hardening.js:138`) |
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` | Service account JSON for Play verification | Must be non-empty |

One more is required in effect: a moderation provider. The server refuses production without `GOOGLE_VISION_API_KEY`, or both `SIGHTENGINE_API_USER` and `SIGHTENGINE_API_SECRET`, or `OPENAI_API_KEY`, unless you set `MODERATION_PROVIDER=heuristic_local` to accept keyword-only moderation out loud (`backend/src/hardening.js:143-151`). Without either, every image sample comes back CLEAN, which is a silent no-op in front of the content Play reviews. This key scores live-stream frames: it does not touch a private chat image or a paid one, which are scored only when `CHAT_MEDIA_MODERATION_ENABLED` is on, and that ships off (`docs/PRODUCTION_READINESS.md` item 10).

### 1b. Must stay off in production (`validateProductionEnv`, `backend/src/hardening.js:125-165`)

- `ALLOW_DEV_AUTH` must not be `true`. Dev auth needs the flag **and** a named non-production `NODE_ENV`: with `NODE_ENV` unset, `dev:` tokens are refused with `401 DEV_AUTH_DISABLED` even with the flag on, because an unset `NODE_ENV` used to count as "not production".
- `ALLOW_ADMIN_API_KEY_IN_PROD` must not be `true`.
- `ALLOW_MISSING_OBFUSCATED_ACCOUNT_ID` must not be `true`; it lets a purchase token be credited to any account.
- `INSTANCE_COUNT` and `REPLICA_COUNT` must stay 1. Two processes would silently split rate limits, the match queue and live call state.

### 1c. Optional, with a default (all from `backend/.env.example`)

- Server: `PORT` (8080), `DATA_FILE`, `TRUST_PROXY` (false; `deploy/docker-compose.prod.yml` sets it true because Caddy is the only thing in front of the backend, with `TRUST_PROXY_HOPS` 1), `RATE_LIMIT_PER_MINUTE` (120), `MONEY_RATE_LIMIT_PER_MINUTE` (30), `LOG_LEVEL` (info), `METRICS_TOKEN` and `METRICS_PUBLIC` (false).
- HTTP timeouts: `HTTP_HEADERS_TIMEOUT_MS` and `HTTP_KEEPALIVE_TIMEOUT_MS`, clamped to 5-60s and 1-60s so a bad value cannot widen them (`backend/src/hardening.js:252-261`).
- Postgres: `PG_SSL`, `PG_SSL_CA`, `PG_SSL_REJECT_UNAUTHORIZED` (true), `PG_SSL_ALLOW_INSECURE` (false; refused in production), `PG_POOL_MAX` (20), `PG_IDLE_TIMEOUT_MS`, `PG_CONNECT_TIMEOUT_MS`, `PG_STATEMENT_TIMEOUT_MS`, `PG_LOCK_TIMEOUT_MS`, `PG_IDLE_IN_TX_TIMEOUT_MS`, `PG_APP_NAME` (`backend/src/pgResilience.js`).
- Firebase admin, needed for custom claims and push: `FIREBASE_SERVICE_ACCOUNT_JSON`, or `FIREBASE_SERVICE_ACCOUNT_FILE` / `GOOGLE_APPLICATION_CREDENTIALS` with a mounted file.
- Admin: `ADMIN_UIDS`, `ADMIN_ROLE_MAP`, `ADMIN_API_KEY`, `ADMIN_KEY_ALLOWED_IPS`, `ADMIN_CONSOLE_ACTOR_UIDS`. The second admin account needs one line here before the first payout; see 1f.
- Push: `PUSH_ENABLED` (true), `PUSH_TIMEOUT_MS`, `PUSH_CALL_TTL_SECONDS`, `PUSH_CHAT_TTL_SECONDS`, `PUSH_CHAT_PER_MINUTE`.
- App Check: `APP_CHECK_MODE` (off; `shadow` logs, `enforce` rejects), `FIREBASE_PROJECT_NUMBER`, `APP_CHECK_ALLOWED_APP_IDS`.
- Play reconciliation: `PLAY_RECONCILE_ENABLED` (true), `PLAY_RECONCILE_INTERVAL_MS`, `PLAY_RECONCILE_WINDOW_DAYS`.
- Media quota sweep: `MEDIA_QUOTA_ENABLED` (true), `MEDIA_QUOTA_MAX_OBJECTS` (300), `MEDIA_QUOTA_MAX_BYTES` (300 MiB), `MEDIA_QUOTA_INTERVAL_MS`, `MEDIA_QUOTA_DELETE` (false). Deletion is the only switch here that removes a person's bytes; while it is off the pass only flags the account in the moderation queue. **Paid media is never removed by the sweep**: `paid_media/` objects are skipped before any delete and counted as `skippedPaidMedia` in the pass summary, because removing bytes a buyer paid coins for is a refund decision and not a sweep's. That count is where the refund conversation starts when deletion is ever armed. The delivered copies a buyer is served from, under `delivered_paid/`, have their own ceiling (`MEDIA_QUOTA_DELIVERED_PAID_OBJECTS` 5000, `MEDIA_QUOTA_DELIVERED_PAID_BYTES` 5 GiB) and are never deleted whatever the flag says; a breach files one open report under the scope name `delivered_paid`, because those bytes belong to no account and the reviewer sees the numbers in the queue they already read, and a run that could not list that prefix files nothing and says so in `deliveredPaid.listFailed`. A chat message whose media came out of the paid flow is skipped the same way and counted as `skippedPaidBacked`: the sweep reads the message and its protected document first, and never marks one `mediaRemovedByModeration`, because that flag hides the media and the refund link from a buyer who paid. An object the sweep cannot identify is left alone and counted under its own name, never deleted: `skippedNotChatMedia` when the path is not chat media, `skippedOrphanObject` when the message document is not there, and `skippedUnreadable` when the server has no document reader at all - three names because a configuration fault must not read as a data condition. An account whose storage is mostly paid media therefore stays over quota by design, flagged and never brought under it: letting a sweep decide a refund would be worse, and `skippedPaidMedia` plus `skippedPaidBacked` is the number that starts a refund-policy conversation with Sam.
- Chat-media moderation: `CHAT_MEDIA_MODERATION_ENABLED` (false). Turning it on needs a provider key or the process refuses to boot (`backend/src/hardening.js:155-156`), it scores a paid image only from that moment on, and it stops paid video: nothing scores a video, so the unlock refuses one before the charge (`PAID_VIDEO_NOT_MODERATED` at `backend/src/routes/wallet.js:544`) and the verify route refuses to score one (`CHAT_MEDIA_VIDEO_NOT_SCORED` at `backend/src/chatMediaClearance.js:263`). A video purchase already in progress is allowed to finish (`stagesAlreadyPaid` at `backend/src/routes/wallet.js:541`) - a buyer who paid stages 1..3 with the flag off and met the flip can never get stage 4 and cannot refund it, because the refund route pays only for stages recorded as undelivered - so flip between purchases, not between a buyer's stages, and expect the first sign of a listed video to be a buyer's refusal - sellers are not told at send time. Paid media already on sale needs `backend/scripts/backfillPaidMediaClearance.mjs` run first. `docs/PRODUCTION_READINESS.md` item 10 is the long form.

  **The backfill, before that flip.** `backend/scripts/backfillPaidMediaClearance.mjs` writes the clearance document the unlock gate demands, for uploads made before the gate existed, through the same `verifyChatMediaUpload` the upload route uses. It needs `--inventory inventory.json`, and the JSON is an array of `private_chats/{chatId}/protected/{messageId}` paths or of `{chatId, messageId}` objects, or an object with a `documents` or `paths` array. The inventory is your own query - the protected documents whose `mediaStoragePath` starts with `paid_media/`, exported from the Firestore console - because the script deliberately does not walk the collection, and a walk that returns nothing looks exactly like an empty inventory. Run `--dry-run` first: it spends no moderation budget and scores nothing, so it reports the work and counts every row it would score under `refused` with `DRY_RUN_WOULD_SCORE`. Entries that do not match the path shape are dropped without an error: with an array input the summary's `listed` counts the raw entries and `seen` the usable ones, so the gap between them is what was dropped, while with the object form the gap is invisible because `listed` counts only the usable ones. A row whose protected document is missing is counted `failed` with `PROTECTED_NOT_FOUND`, and the script exits 0 even when rows failed - the JSON summary on stdout, carrying up to 20 failures, is the record. Running it twice is safe: an already-cleared image is skipped and the same bytes score the same. List paid images only: a video document is not a case this covers, and the only clearance a paid video could ever get is one this pass writes by hand, which nothing tests. Skipped entirely, every paid image and every paid video already on sale stays unsellable while the flag is on, and that is the 409 the buyer sees.
- Paid-media refunds: `PAID_MEDIA_TAKEDOWN_REFUND_ENABLED` (false). **Off means no takedown refund runs automatically anywhere**: the takedown route, the buyer-refund sweep and the sample-confirm cascade all refuse, and the response carries `refundSkipped` - `PAID_MEDIA_REFUND_DISABLED` when the lever is off, `PAYOUTS_REVIEW_REQUIRED` when it is on but the caller may not move money - with the buyer count and coins in `refundPreview`. The content is still removed either way: the lever stops money, not moderation. A delivery-failure refund is not a takedown refund and still runs with the lever off: a buyer who paid and got nothing is made whole whatever the lever says. With it off, a buyer of removed paid media waits for a human. Turning it on is Sam's call, not a code decision.
- Pending media revocations: `UNLOCK_REVOKE_SWEEP_ENABLED` (true), `UNLOCK_REVOKE_SWEEP_INTERVAL_MS` (30 min, minimum 5), `UNLOCK_REVOKE_SWEEP_BATCH` (50). This pass finishes the delivered-copy revocations a refund could not delete; it moves no money and it leaves a copy on the list until it is gone, so a growing `stillPending` in the sweep log is a Storage problem to look at, not a queue to clear by hand.
- Alerts: `ALERT_WEBHOOK_URL` (empty; the job does nothing until it is set), `ALERT_WEBHOOK_TIMEOUT_MS`, `ALERT_MAX_AGE_HOURS`, `ALERT_TELEMETRY_HOURS`.
- Sharing: `PUBLIC_SHARE_BASE_URL` (empty; unset means the app offers no share action rather than a link to a domain this product does not run).
- App version floor: `MIN_SUPPORTED_VERSION_CODE` (0, which means no floor; anything that is not a positive number is published as 0). It is published as `minSupportedVersionCode` in `GET /api/pricing`, and the app compares its own version code against it on launch, showing a blocking screen below the floor in all ten languages with one button that opens the Play listing. The variable is read once at boot, so **changing it needs a restart**, not a redeploy. It is the only lever: the economy config does not carry it, and moving it there would need a column on that table plus a field in `PUT /api/admin/economy/config`.
  **This is a nudge, not a wall.** A modified client ignores it, and no server route refuses an old build's requests, so it is not a security control. **A number set too high locks every user out with no in-app escape**: the screen has no "continue anyway" and no way back, and the only repair is publishing a lower number (or shipping a build above it) while everyone is stuck. Raise it in small steps, and read the version code of the build you mean to support from `appVersionCode` in `app/build.gradle.kts` (1.0.0 is 1000000, not 1) before publishing it.

### 1d. Flags that stay off until you turn them on

`PAYOUTS_ENABLED`, `MISSION_REWARDS_ENABLED`, `PAID_MEDIA_ENABLED`, `AGENCIES_ENABLED` are all `false` in `.env.example` and every flag is off unless the environment turns it on. `APP_CHECK_MODE=off` belongs here too.

**Turning App Check on is a deploy step, not a default.** While `APP_CHECK_MODE` is `off` or `shadow`, the app still sends an App Check token and still refuses to send without one, but the server does not verify it, so three limits are advisory rather than enforced: the per-device cap, the free-coin ceilings, and push registration. A production boot says so: the journal carries one `app_check_not_enforcing` warning naming those three and the current mode, and the boot summary line reads `App Check: off (advisory: ...)` or `shadow`. To enforce it: register the app with Play Integrity in Play Console (`docs/PLAY_INTEGRITY.md`), ship a build that carries the token, then set `APP_CHECK_MODE=enforce` - or ramp money routes first with `APP_CHECK_MONEY_MODE=enforce`. Setting `enforce` before the Play registration exists refuses every money route at launch, which is why it is not the default. The admin live-hosts picker is off in the same way: while its flag is off the route answers 503 and the app hides the entry point.

### 1e. The admin console key, if you turn it on

`ADMIN_API_KEY` with `x-admin-key` and `x-admin-actor-uid` is a shared secret plus an allowlist, not a session, and the configured map is an allowlist rather than a rank: it says which uid the key may name, while the ledger says what that uid is. So before `ALLOW_ADMIN_API_KEY_IN_PROD=true`, the actor uid must already hold an admin role in the ledger, one of two ways: it signs in once through the app while `ADMIN_UIDS`/`ADMIN_ROLE_MAP` names it, which adopts that role a single time and leaves an audit row, or an existing super admin sets the role on the account. Until then every key request is refused with `403`, correct secret and allowed IP included, and a role taken away in the ledger takes the key's access away with it.

### 1f. The second admin account, before the first payout

The two-person rule on payouts refuses a request its own owner reviews (`403 SELF_APPROVAL_FORBIDDEN`, `backend/src/ledgerStore.js:3815` memory and `backend/src/ledger/postgresLedgerStore.js:4119` Postgres), so one admin account cannot approve and pay anything it requested itself. With a single admin, every payout waits for a second identity that does not exist. This is a deploy step, not a code change, and it needs no flag: nothing is granted until a real uid is filled in.

1. Create the account in the Firebase console. It is an ordinary user account with its own email; it needs no host or agent profile, and nothing on the admin side reads one.
2. Add one entry to the backend environment and restart:

   ```
   ADMIN_ROLE_MAP={"<that-uid>":"FINANCE_ADMIN"}
   ```

   Add the entry to the map that is already there; do not replace the value. Pasted as the whole value it drops every uid that has not adopted yet, and an account that already adopted keeps its role only because adoption is a one-time write, not because the map still names it.

   `FINANCE_ADMIN`, not `SUPER_ADMIN`, is the role to give it. `SUPER_ADMIN` holds every permission, and since migration 054 that is literally all of them: the one exclusion was `PAYOUTS_IBAN_REVEAL`, the permission that opened a stored account number, and it went with the column it read. `FINANCE_ADMIN` is six permissions: `PAYOUTS_REVIEW`, `ECONOMY_CONFIG_READ`, `BILLING_VOID`, `CALLS_READ`, `CALLS_WRITE`, `AUDIT_LOGS_READ`. Read that list before handing it out - `BILLING_VOID` is not a small grant, and it is the one entry there that touches money beyond payouts. What it does not hold is any of `ADMIN_ROLES_WRITE`, `USER_STATUS`, `REPORTS_MODERATION`, `AGE_REVIEWS` or `ECONOMY_CONFIG_WRITE`, so role changes, account status, moderation and the economy config stay with the super admin.
3. That account signs in through the app once. The sign-in adopts the configured role onto its ledger row (`users.admin_role`), writes an audit row `ADMIN_ROLE_ADOPTED_FROM_CONFIGURATION`, and does it only once per uid: a second sign-in changes nothing, and removing the environment entry afterwards does not demote the account, because the ledger row is the authority from then on. To demote it, a super admin sets the role back through `POST /api/admin/users/:uid/roles`.
4. Verify three things with that account's own token, in this order. The second and third both need a request that exists, and a fresh deployment has none until the first host files one: reveal and review on an unknown id both answer `404 PAYOUT_NOT_FOUND`, which at 2am reads as the role not having taken. The memory store throws it from `reviewPayoutRequest` (`backend/src/ledgerStore.js:3809`) and `cancelPayoutRequest` (`backend/src/ledgerStore.js:3986-3991`); the Postgres store throws it from `reviewPayoutRequest` (`backend/src/ledger/postgresLedgerStore.js:4103-4114`) and `cancelPayoutRequest` (`backend/src/ledger/postgresLedgerStore.js:4291-4297`). So do the queue check first, the reveal on the first request that appears, and treat the two-person check as that request's review a day later.
   - the payout queue opens: `GET /api/admin/payouts` answers `200`;
   - it can approve and it can record a payment, and it cannot do both on one request: the reviewer who records the money as sent must not be the one who approved it, which is a `409 PAYOUT_TWO_PERSON_REQUIRED` rather than a missing permission;
   - the two-person rule holds. This one needs a **third identity and a day of waiting**, and it will not work on a request you file for the test:
     - the request must be **owned by a host account, not by either admin**. The only writer is `POST /api/payouts/request`, which files it for the caller's own uid and requires host or agency role, a minimum payout, no outstanding debt, bank details, and earnings out of settlement hold; `GET /api/admin/payouts` is read only, so neither admin can conjure one.
     - it must be **more than 24 hours old**. Every request is stamped `earliestReviewAtMs = now + payoutHoldMs` (`backend/src/ledgerStore.js:549`, `PAYOUT_HOLD_HOURS` = 24 at `backend/src/ledger/ledgerRules.js:28`), and APPROVED or PAID before that answers a `PAYOUT_HOLD_ACTIVE` error (`backend/src/ledgerStore.js:3832`). The economy config's `payoutHoldHours` does not move that stamp: `createPayoutRequest` reads the constructor's `payoutHoldMs`, and the override only reaches the settlement hold on earnings (`_payoutHoldMs`, `backend/src/ledgerStore.js:3629`). Setting it to zero does not shorten the wait.
     - the FINANCE_ADMIN approves it (`POST /api/admin/payouts/<id>/review`, `{"decision":"APPROVED"}`, `200`), then tries to mark the same request `PAID` itself with `{"decision":"PAID","paymentReference":"<reference>"}` and gets `409 PAYOUT_TWO_PERSON_REQUIRED` (`ledgerStore.js:3835-3865`). The `paymentReference` is not optional: without it the call stops earlier at `400 PAYMENT_REFERENCE_REQUIRED` (`ledgerStore.js:3839-3840`) and never reaches the rule.
     - the other admin's token marks the same request `PAID` and gets `200`. One person cannot approve and pay the same request (`backend/src/ledgerStore.js:3855-3864`), and a row that names no approver at all gets the same `409` (`backend/src/ledgerStore.js:3843-3857`).

     `SELF_APPROVAL_FORBIDDEN` (`ledgerStore.js:3820`) is a different rule - it refuses a reviewer who owns the request - and it fires on a single-admin deploy too, so it proves nothing about what this section adds.

What this does not give you: a guard on the last admin. Nothing stops the two admins from demoting each other, and re-running this section does **not** bring a demoted admin back: adoption returns early once an `ADMIN_ROLE_ADOPTED_FROM_CONFIGURATION` audit row exists for that uid, and the Postgres `UPDATE` is additionally guarded by `COALESCE(admin_role, 'NONE') = 'NONE'` (`backend/src/ledger/postgresLedgerStore.js:4497`, the guard on the `UPDATE`'s `WHERE`), so the environment entry plus a sign-in changes nothing for an account that already adopted once. Real recovery is another super admin setting the role back through `POST /api/admin/users/:uid/roles`, or a direct `UPDATE users SET admin_role = ... , is_admin = TRUE WHERE uid = ...` - which writes no audit row, so it is the last resort, not the first. Two admin accounts also mean two accounts that can each be the payee of a request the other has to review, which is the rule working as intended rather than a problem.

### 1g. Every value that has to be in `deploy/.env`, where it comes from, and what refuses without it

The backend reads around 160 environment variables, and `backend/.env.example` lists them all with their
defaults; 1c above is the part with a default worth setting on purpose. This is the shorter list that
decides whether the first deploy starts at all, and where each value actually comes from. "Refuses"
means one of two things and the column says which: **compose** is `deploy/docker-compose.prod.yml`
stopping before it builds anything, **process** is the backend exiting at boot with a line naming the
variable.

| Key in `deploy/.env` | What it is for | Where it comes from | Refuses without it |
|---|---|---|---|
| `HUH_DOMAIN` | the hostname Caddy serves and gets an https certificate for | the domain you buy; its `A` record points at the VPS | compose |
| `HUH_DB_PASSWORD` | the PostgreSQL password inside the stack, and the password half of the database URL | generated by `scripts/deploy.sh` on the first run. Keep it: changing it after the volume exists means recreating the database | compose |
| `FIREBASE_PROJECT_ID` | which Firebase project the backend verifies tokens against | `huh-2026`, from the Firebase console's project settings; it is the project `app/google-services.json` belongs to | compose and process |
| `LIVEKIT_URL` | the LiveKit websocket endpoint for calls and streams | the LiveKit project's Keys page; it must start with `wss://` | compose and process |
| `LIVEKIT_API_KEY` | LiveKit key | the same Keys page | compose and process |
| `LIVEKIT_API_SECRET` | LiveKit secret | the same Keys page, shown once when the key is created | compose and process |
| `ADMIN_UIDS` | the Firebase uid or uids allowed to use the admin endpoints | Firebase console, Authentication, Users, the UID column. See the ordering note below: the account has to exist first | compose |
| `ADMIN_API_KEY` | the shared key the admin console sends as `x-admin-key` | generated by `scripts/deploy.sh` on the first run | compose |
| `MODERATION_PROVIDER` | which image-moderation provider the deployment says it runs | your choice: `vision_safesearch`, `sightengine`, `openai_moderation`, or `heuristic_local` to accept keyword-only moderation out loud | compose |
| its key: `GOOGLE_VISION_API_KEY`, or `SIGHTENGINE_API_USER` with `SIGHTENGINE_API_SECRET`, or `OPENAI_API_KEY` | the credential that scores a live-stream frame | the provider's own console, on the account you open with them | process, unless `MODERATION_PROVIDER=heuristic_local` |
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` | verifies Play purchases and reconciles refunds | Google Cloud console, IAM and Admin, Service accounts: create a key, download the JSON. Then Play Console, Users and permissions: invite that service account's address. Paste it as plain JSON on one line - this parser has no base64 fallback, unlike the Firebase one below | process |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | the Admin SDK key: push notifications, custom claims, instant ban revocation, and every Firestore document the server owns | Firebase console, Project settings, Service accounts, Generate new private key. Plain JSON or base64; both are accepted | nothing, and that is the trap: see below |
| `METRICS_TOKEN` | the token `/metrics` wants in `x-metrics-token` | generated by `scripts/deploy.sh` on the first run | nothing; empty means `/metrics` answers 403 to everyone, including the alert rules |
| `PLAY_RTDN_SECRET` | lets a Play developer notification be trusted immediately | the Pub/Sub push secret you configure | nothing; without it every notification answers 503 and a refund waits for the six-hour reconcile |
| `PUBLIC_SHARE_BASE_URL` | the link a share action produces | a URL this deployment serves, usually `https://<DOMAIN>` | nothing; unset means the app offers no share action |
| `HUH_BACKUP_OFFBOX_CMD` | a command that receives the nightly dump's path and copies it somewhere else | your choice: `rclone`, `aws s3 cp`, `scp` to a second host | nothing; empty means every dump stays on the disk that dies with the box |

`DATABASE_URL` is deliberately absent from that list: `deploy/docker-compose.prod.yml` builds it from
`HUH_DB_PASSWORD` and overrides anything written in `.env`, so there is nothing to type.

The required list the process enforces is `validateProductionEnv`, at `backend/src/hardening.js:125`.
It is six names plus the moderation decision, and it checks the shape of two of them: `LIVEKIT_URL` must
be `wss://`, and the example credentials `ayer_password@localhost` in `DATABASE_URL` are refused.

**The trap in `FIREBASE_SERVICE_ACCOUNT_JSON`.** Nothing refuses to start without it, so a deployment
looks healthy while four features are quietly dead: push notifications, custom claims, ban revocation,
and every Firestore document the backend writes. The last one is the one that surprises people, because
those writes are the server half of rules that refuse clients: the stream row, both copies of a
friendship, the paid-media delivery and the clearance document. Without the key those paths log a skip
and carry on. `deploy/check-env.sh` warns about it for exactly this reason.

**The ordering trap in `ADMIN_UIDS`.** Compose refuses an empty value, and the uid it wants only exists
after an account has signed in once, so the first deploy can need the app before the server. Sign in once
with any build (sign-in is Firebase's, not this backend's), then read the uid from the console's Users
table. An account created in the console with a password is no use here: the app signs in with Google, so
the uid has to be one you can actually use.

### A deletion is refused within one gate TTL, not instantly, across instances

The account gate caches the user row per process for 10 seconds (`backend/src/accountGate.js`). The delete route clears that cache in the process that served it, so the deleting instance refuses the very next request. A second instance can still answer `200` on `/api/auth/sync` for up to 10 seconds after a deletion, because its own cache is warm. This is accepted, not fixed: the window is bounded, it closes on its own, and the first money call is refused either way. Making it zero across instances is a different change - a revoked-at value the gate compares on read, the shape #770 uses - and would be its own decision.
### A ban's revocation mark is written a minute ahead of this server's clock

The mark (`accessRevokedAtMs` on the user document) is compared by the Firestore rules with the token's own `auth_time`, which Google mints. The two clocks are never identical, so the mark is written a minute in the future: a server running behind Google would otherwise leave a token minted just before a ban readable, which fails in the security direction. The cost is that a token minted in the minute after a ban is refused as well, which is right for a revoked account, and re-activation clears the field so nobody stays locked out.
### AUTH_REVOKE_ON_LOGOUT can go on at deploy, for the builds that carry the client half

Off by default. With it on, a token minted before a sign-out is refused with `401 TOKEN_REVOKED`. The app already reads that code: `SessionRevocationInterceptor` is installed on the client builder (`app/src/main/java/com/example/util/SessionRevocationInterceptor.kt:68`), notices it once on every authenticated call without consuming the error body, and `SessionRevocationGuard` drops the stored session and signs in again once - and if a fresh sign-in is refused the same way inside two minutes it stops and tells the person instead of looping (`SessionRevocationWiringTest` drives the friends, call-backend and stream clients against a socket answering the server's own `401 TOKEN_REVOKED`). So the flag can go on at deploy.

What it cannot do is reach back. A build already in users' hands that predates the release carrying the interceptor sees a `401` it does not know how to read: the call fails and the app still believes it is signed in until the next sign-in. Turn it on when the release carrying the interceptor is the one people are on, or accept that older builds show a raw failure on the next authenticated call.

Two things to know before turning it on. The mark is written a minute before the sign-out, so a token minted in that minute is not revoked and keeps working until it expires - the price of not refusing a fresh sign-in when the server clock runs ahead of the signer, and a minute of coverage given up. And signing out on one device refuses every token the account holds, not only the one that signed out, so a second device that is still signed in is signed out too. That is the intent, but it is not what "sign out of this phone" reads like.

One asymmetry worth knowing: `POST /api/auth/logout` sits after `assertAccountActive`, so a banned or suspended account cannot revoke its own token. That costs nothing today, because the status gate already refuses those tokens, and it means the route cannot be used to clear a mark either.

**With the flag off, nothing changes.** No mark is written on sign-out, no request is refused, and a token captured before a sign-out keeps working until it expires - up to an hour. That is the hole this section's mechanism closes, and leaving the flag off is choosing to ship it: the sign-out ends the session on the device that signed out and nowhere else.

**The app calls the route as of this release.** Before it, nothing under `app/` posted to `/api/auth/logout`: the sign-out sequence cleared the push registration, the credential state, the Firebase session and the local data, and never told the backend, so with the flag on the route wrote no mark for a real user. It now posts before the credential is discarded (`AyerViewModel.logoutUser`, `app/src/main/java/com/example/ui/AyerViewModel.kt:3616`, which calls `AyerRepository.notifyServerSignOut`, `app/src/main/java/com/example/data/repository/AyerRepositoryAuthSession.kt:600`), best effort by design: bounded at two seconds and run alongside the push-registration removal rather than after it, so a refusal, an offline device or a timeout is logged while the sign-out finishes anyway. With the flag off the route answers `{ok: true, revocationEnabled: false}` and writes nothing, so nothing changes for a signed-in user. Builds that predate this release still do not call it: with the flag on, a token minted by one of those and captured before a sign-out is not revoked, so read the flag as protection for the builds that carry this call, not for every install.

## 2. The database

`backend/migrations/` is the authoritative schema: a deploy applies those files in order, and nothing else. `backend/sql/schema.sql` is the parity reference - one file that describes the same database - and it is not what a deploy runs. The two must match, and four tests hold them together: `backend/test/schemaDrift.test.js` fails when a table, a column or an index exists in one and not the other; `backend/test/schemaColumns.test.js` does the same for the columns inside a table's own `CREATE TABLE` block; `backend/test/schemaDriftValues.test.js` compares a column's default and nullability; and `backend/test/schemaParity.test.js` compares what the two files declare - type, nullability and default, in both directions, a column only one of them has included - and, when `AUDIT_PG_URL` is set, builds both databases on a real server and compares every column plus every index, constraint and trigger. Drift shows up in review instead of on a fresh database.

Before the set runs, the runner repairs the one kind of leftover row that would stop it: duplicate open `MEDIA_QUOTA` reports for one target, which a read-then-insert left behind and which 029's unique index refuses. The newest open row per target is kept, the rest are dismissed with the reason in `details`, and the boot logs how many rows it repaired and for which targets (`[migrator] repaired N row(s) before migrating`). A database with nothing to reconcile pays one query, and a second boot repairs nothing.

**The daily report allowance is advisory under concurrency, and so is the dedupe for every report type except one.** `countReporterReportsToday` reads the count outside the transaction that writes the report (`backend/src/ledger/postgresLedgerStore.js:5595`, the Postgres store's plain `pool.query`), so filings that arrive together can overrun the twenty-a-day allowance (`MODERATION_REPORTS_PER_DAY`, `backend/src/ledger/ledgerRules.js:215`) by the number in flight. The per-minute flood limit sits in front of the count and does not close it either. What actually holds is a row-level guarantee, and there is exactly one: `moderation_reports_open_media_quota_idx` (`migrations/029_one_open_media_quota_report.sql`, mirrored at `backend/sql/schema.sql:751`) is unique on `target_user_id` and applies **only** to `report_type = 'MEDIA_QUOTA'` in `PENDING_REVIEW`. The table's own definition carries no unique clause (`backend/sql/schema.sql:512-525`), so for every other report type the read-then-insert race is still open - two identical reports filed at once can both land. That is the bug 029 fixed for one type and not for the others, and closing it is its own change, not a line in this note. Read the allowance as a soft cap on a person's own volume, and do not rely on the row to enforce anything outside `MEDIA_QUOTA`.

The first release of that repair reconciled every open report, not only the `MEDIA_QUOTA` ones, and it ran at every boot, so a database that booted on it may already hold rows it dismissed. This query lists them, by the marker the repair writes in `details`:

```sql
SELECT id, report_type, target_user_id, reporter_uid, created_at, reviewed_at, details
  FROM moderation_reports
 WHERE status = 'DISMISSED'
   AND details LIKE '%auto-repaired at boot: duplicate open report for this target%'
 ORDER BY created_at DESC;
```

It is a review list, not a restore. Anything in it that is not a `MEDIA_QUOTA` row was dismissed by mistake and should be reopened by hand, and the `MEDIA_QUOTA` rows in it are worth a look against the sweep's own numbers before either is trusted.

Migrations, applied in filename order, each `NNN_description.sql`. The list is `backend/migrations/` itself and it is now 56 files long, so it is not repeated here: a copy of it in a document goes stale the first time a migration lands, which is what happened to the 21-file list this paragraph used to carry.

How they are applied: on a deploy, the `migrate` service in `deploy/docker-compose.prod.yml` runs `node scripts/migrate.mjs` and the backend is gated on it exiting 0. By hand, from `backend/`, `npm run migrate` runs the same script, which drives `backend/src/migrator.js`. It needs `DATABASE_URL` and uses the same TLS rules as the server (`backend/src/postgresSsl.js`).

- `npm run migrate -- --plan` prints the ordered list with checksums and touches nothing. Useful before the first real run.
- `npm run migrate -- --status` prints what is applied and what is pending.
- `npm run migrate` applies the pending ones in order and exits non-zero on failure.

Fresh database: every file runs, in order, once. Existing database: only the versions not yet recorded run. A duplicate version number is a hard error (`migrator.js`), and a file edited after it was applied is caught by its checksum, so editing a migration that has shipped blocks the next deploy instead of silently diverging. Each file runs inside its own transaction, so a migration that fails half way rolls back and the ones before it stay applied.

The server itself does not run or check migrations at boot: on this deployment the `migrate` service does, and the backend cannot start until it succeeded. A backend started by hand against an unmigrated database starts, answers `/health`, and then fails on the first query that needs a table. There is no down migration and no rollback: a migration is applied forward and stays applied, which is what the rollback section of `docs/RUNBOOK.md` means by "rollback does not restore the schema".


### What the money path carries, and where it stops

Measured, not estimated, on a 2-core box with PostgreSQL 14 on the same machine, 2.2M seeded rows, gift
send ramped on its own (`backend/load/run.sh` with the mix reduced to gift send plus a stream heartbeat):

| concurrent senders | gifts per second | failures |
| --- | --- | --- |
| 5 | 267.6 | 0 |
| 10 | 264.3 | 0 |
| 20 | 236.7 | 0 |
| 40 | 230.2 | 4 of 3163 (0.13%) |
| 60 | 206.6 | 14 of 6757 (0.21%) |

The first lock timeouts appear at about 40 concurrent senders, around 230 gifts a second, and they climb
from there. They surface as `55P03` on the `INSERT INTO ledger_entries` that every charge writes, and the
user sees a 500 after the 2 s `PG_LOCK_TIMEOUT_MS` gives up. The bottleneck is not the query and not the
pool: it is the single platform treasury row every charge takes, so gift throughput is capped by one hot
row rather than by the work a gift does.

At the launch target of 1,000 concurrent users, heavy gifting is single digits to low tens of gifts a
second, so this is roughly ten times the headroom needed and the ceiling is not a launch problem. If it
ever becomes one, the fix is treasury accounting (an append-only revenue row or a batched credit summed
periodically), not a query change: the same statement can move a lock's lifetime and make things worse,
which is what happened when the treasury row was batched into the account locks during #1084 and gift p50
went from 401 ms to 953 ms.

`LEDGER_RETRY_LOCK_TIMEOUT=true` retries a whole charge transaction on `55P03`, reusing the caller's
idempotency key, which turns a transient lock timeout into a slower success. It does not raise the
ceiling: the contention that caused the timeout is still there, the retry adds work to a database that was
already too busy, and the user waits up to four seconds instead of two.

## 3. The command sequence

The deployment is three containers on one host: PostgreSQL, the backend, and Caddy for TLS.
`deploy/docker-compose.prod.yml` is the stack and `scripts/deploy.sh` is the whole deploy. There is no
host-installed Node, no nginx and no certbot on this path. An earlier version of this runbook
described those, and a box that followed it ran a second backend and a second database beside the
containers; this section replaces it.

### 3a. Before the first run

1. **DNS.** An `A` record for `<DOMAIN>` pointing at `<SERVER_IP>`. Caddy fetches the certificate
   itself once this resolves. Before it does, the deploy waits on `https://<DOMAIN>/ready` and fails
   after 150 seconds. Check from anywhere with `nslookup <DOMAIN>`.
2. **Ports.** 22, 80 and 443 open. 80 has to stay open: the certificate challenge uses it.
3. **Docker with the compose plugin on the server.** `scripts/deploy.sh` checks for it and stops with
   the install link if it is missing.
4. **The six values only you can supply** (section 1a) and a moderation provider. `./deploy/check-env.sh`
   prints every one still missing in a single pass, and the deploy stops before it builds anything.

### 3b. The deploy

```
./scripts/deploy.sh root@<SERVER_IP> <DOMAIN>
```

Run it from a checkout of the commit you mean to run: it copies the working tree, so the commit you
have checked out is the commit that runs, and it refuses a dirty tree because the image tag would then
name code that is not what ships. In order it rsyncs `backend/` and `deploy/` to `/opt/huh`, creates
`/opt/huh/deploy/.env` on the first run (generated database password, admin key and metrics token),
checks the environment, validates the compose file, validates the Caddyfile in a throwaway container,
builds `huh-backend:<commit>`, starts PostgreSQL, runs the migrations from that image, starts and
reloads Caddy, drains the old backend, starts the new one, waits for `https://<DOMAIN>/ready`, records
the tag it replaced in `deploy/.deploy-state`, and installs `/etc/cron.d/huh`.

Every step, the proof that it happened, and what the script prints when one fails is
`docs/DEPLOY_ROLLOUT.md`. The short version: the image is tagged with the commit, the previous tag
stays on disk, and going back is `./scripts/rollback.sh root@<SERVER_IP>` - no rebuild.

On a fresh box the first run **stops** at the environment check, by design: `.env` has blanks only you
can fill. Fill them (3c) and run the command it prints, or run the deploy again.

### 3c. Filling `deploy/.env`

```
ssh root@<SERVER_IP> 'cd /opt/huh && ./deploy/check-env.sh deploy/.env deploy'
ssh root@<SERVER_IP> 'nano /opt/huh/deploy/.env'
```

Every key in that file reaches the backend container: the compose loads it with `env_file`, and the
only values the compose overrides are `NODE_ENV`, `PORT`, `DATABASE_URL`, `PG_SSL`, `TRUST_PROXY`,
`TRUST_PROXY_HOPS` and `ALLOW_DEV_AUTH`. Two keys are not values you type:

- `METRICS_TOKEN` is generated on the first run. In production `/metrics` answers 403 to everyone
  without it, including the alert rules in `deploy/alerts`.
- `HUH_BACKUP_OFFBOX_CMD` is empty. Until it is set, every nightly dump stays on this machine's disk.
  The deploy says so at the end and `deploy/backup.sh --list` says so too.

### 3d. What runs, and where

```
cd /opt/huh && ./deploy/compose.sh ps
```

Four services: `db` (PostgreSQL 16 on the named volume `huh-pgdata`), `migrate` (runs
`scripts/migrate.mjs` once and exits 0), `backend` (the API on 8080, on the internal network only) and
`caddy` (80 and 443, the only published ports). The backend does not start unless `migrate` exited 0,
so a failed migration leaves the previous backend running rather than half a schema.

The backend and the migrate service run `huh-backend:<commit>`, and the compose refuses to start
without a tag. `deploy/compose.sh` reads the tag that is serving out of `deploy/.deploy-state` and
passes it, so use it for every by-hand command - `./deploy/compose.sh ps`, `./deploy/compose.sh logs`
- instead of calling `docker compose` directly, which would need `HUH_IMAGE_TAG` in the environment.
Which versions are on the machine is `./scripts/rollback.sh root@<SERVER_IP> --list`.

Logs, which the incident runbook assumes:

```
./deploy/compose.sh logs --tail=200 backend caddy
```

### 3e. The database, if you need it directly

`deploy/backup.sh` is the model for this: it runs `pg_dump` and `psql` inside the database container, so
the host needs no PostgreSQL client of its own.

```
cd /opt/huh && ./deploy/compose.sh exec -T db psql -U huh -d huh -c '\dt'
```

The database is `huh`, the role is `huh`, and `HUH_DB_PASSWORD` in `deploy/.env` is the password. The
database is not published on the host, which is why every command here goes through
`./deploy/compose.sh exec`.
### 3f. On the build machine: the address the app calls

The app does not take a server address at runtime. `app/build.gradle.kts:59-65` (`dotEnvFile`) reads the repo-root `.env` at configure time and `app/build.gradle.kts:152` writes it into `BuildConfig.CALL_BACKEND_URL`, so the address is fixed by the build:

```
CALL_BACKEND_URL=https://<DOMAIN>
```

Set that line in the repo-root `.env` before the release build you install, and rebuild the APK. An app built against the old address will call the old address no matter what is deployed.

### 3g. The whole first deploy in order, with the window each command runs in

Section 3a to 3f is the deploy and the reasoning behind it. This is the same sequence as a list you can
follow with one window open at a time. **The window is in every heading**, because the commands are not
interchangeable: WSL Ubuntu means the Linux shell on your PC with the repo at `~/HUH`, PowerShell means
Windows PowerShell 5.1, and VPS means an SSH session on the server. `<SERVER_IP>`, `<domain>` and `<ts>`
are the only blanks; `<domain>` is the value section 3b calls `<DOMAIN>`, the hostname whose A record
points at the server. Every secret is either generated on the server or comes from a console, and no
value below is invented.

**Step 1 - WSL Ubuntu, in `~/HUH`: the commit you mean to run.**

```
cd ~/HUH && git fetch origin && git checkout main && git pull --ff-only && git log -1 --oneline
```

*Check:* the last line prints one commit, and `git status -sb` says `## main...origin/main` with nothing
ahead or behind. The deploy copies the working tree, so the commit you have checked out is the commit
that runs.

**Step 2 - WSL Ubuntu: the tools the deploy uses from this machine.**

```
command -v ssh rsync curl docker && docker compose version
```

*Check:* four paths and a version line. If `rsync` is the one that is missing,
`sudo apt-get install -y rsync`.

**Step 3 - VPS: Docker, the compose plugin, and cron.**

```
curl -fsSL https://get.docker.com | sudo sh
sudo apt-get install -y cron
```

*Check:* `docker compose version` prints a version, and `systemctl is-active cron` prints `active`. The
deploy installs `/etc/cron.d/huh` for the nightly dump, the hourly reconcile and the Monday restore
drill, and it says so instead of installing them silently when cron is missing.

**Step 4 - VPS: the three ports.**

```
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw --force enable
```

*Check:* `sudo ufw status` lists all three, with 22 still allowed - allow it before enabling, or the SSH
session you are in is the last one. If the provider has its own firewall in front, open the same three
there.

**Step 5 - WSL Ubuntu: the first deploy, which is expected to stop.**

```
cd ~/HUH && ./scripts/deploy.sh root@<SERVER_IP> <domain>
```

*Check:* it stops with `==> stopping here: nothing was built or started` and prints every value still
missing in one pass. That is the designed first outcome: the file it created has blanks only you can fill.

**Step 6 - VPS: fill those blanks.**

```
ssh root@<SERVER_IP> 'nano /opt/huh/deploy/.env'
ssh root@<SERVER_IP> 'cd /opt/huh && ./deploy/check-env.sh deploy/.env deploy'
```

*Check:* `==> /opt/huh/deploy/.env: every value the first deploy needs is set`, exit 0. Every key and
where its value comes from is section 1g. Two of them are not a value to copy: the admin uid needs an
account that has signed in once, and the Firebase Admin key is one you generate in the console.

**Step 6b - WSL Ubuntu: prove the rollback before you need it.**

```
cd ~/HUH && ./scripts/rollback.sh root@<SERVER_IP> --list
```

*Check:* it prints what is serving, the state file, and the tags on the machine. On a first deploy
there is one tag and no `PREVIOUS_TAG`, which is correct: there is nothing to go back to yet. From the
second deploy on, this is the list you read at 2am instead of guessing.

**Step 7 - WSL Ubuntu: the deploy again.**

```
cd ~/HUH && ./scripts/deploy.sh root@<SERVER_IP> <domain>
```

*Check:* `==> backend is ready at https://<domain>` followed by `{"status":"ready"}`. That endpoint asks
the database, so a 200 means PostgreSQL answered too. It waits 150 seconds for the certificate; if the
DNS record is not resolving yet it fails there and says so.

**Step 8 - any window: the smoke checks.** Section 4 is the table; the two that matter first are
`curl -s https://<domain>/ready` and `curl -s https://<domain>/health`, and in the second one
`storageMode` must say `postgres` and `livekitConfigured` must be `true`.

**Step 9 - WSL Ubuntu: the Firestore rules and indexes.**

```
npm i -g firebase-tools
firebase login
cd ~/HUH && firebase use huh-2026 && firebase deploy --only firestore:rules,firestore:indexes
```

*Check:* `Deploy complete!`, and the Firebase console's Firestore Rules tab shows a new active ruleset id.
The project has been running on the ruleset deployed on 2 December; `docs/FIRESTORE_RULES_DIFF.md` is the
review of what changes, and it is worth reading before this command rather than after. Deploy this before
the build you install, not after.

**Step 10 - WSL Ubuntu: the address the app calls.**

```
cd ~/HUH && grep -n CALL_BACKEND_URL .env
```

If that prints nothing, add the line `CALL_BACKEND_URL=https://<domain>` to `~/HUH/.env` with `nano`.

*Check:* `grep -n CALL_BACKEND_URL .env` prints exactly one line, it is `https://`, and it is the domain
from step 5. A release build refuses a non-https value at configure time, which is the guard that stops a
build pointing at a local address.

**Step 11 - WSL Ubuntu: the two files the release build reads.**

```
ls -l /mnt/c/keys/huh-release.keystore
cat ~/HUH/keystore.properties
ls -l ~/HUH/app/google-services.json
```

*Check:* the keystore exists, `google-services.json` exists, and `storeFile=` in `keystore.properties` is
the **WSL** path `/mnt/c/keys/huh-release.keystore`. The example file ships the Windows form
(`C:\\keys\\...`), and `scripts/build-release.sh` checks that path on the WSL filesystem before it builds,
so the Windows form fails there with "keystore file not found".

**Step 12 - WSL Ubuntu: the signed build.**

```
cd ~/HUH && ./scripts/build-release.sh
```

It asks for the keystore password and the key password; they are passed into the build container for that
one run and not stored. *Check:* `==> Verifying signatures...` with no error, and
`ls -l ~/HUH/releases/<ts>/` shows both `app-release.aab` and `app-release.apk`.

**Step 13 - WSL Ubuntu: hand the APK to Windows.**

```
cp ~/HUH/releases/<ts>/app-release.apk /mnt/c/Users/<you>/Downloads/huh-release.apk
ls -l /mnt/c/Users/<you>/Downloads/huh-release.apk
```

*Check:* the file is there and its size is not zero. `<you>` is your Windows user folder name.

**Step 14 - PowerShell 5.1 on Windows: install it on the phone.**

```
adb devices
adb install -r "$env:USERPROFILE\Downloads\huh-release.apk"
```

*Check:* `adb devices` lists the phone as `device` (not `unauthorized`), and the install prints
`Success`. If `adb` lives in WSL instead of Windows, do this in WSL with
`adb install -r ~/HUH/releases/<ts>/app-release.apk` and skip this step.

**Step 15 - the phone: the one check that crosses everything.** Sign in, open Live, and post one message
in a stream chat. That path crosses auth, App Check, the stream rules and the ledger in one action, and it
is the same path section 4 ends on.

**After the first deploy.** Two things are left and neither blocks the first day: a second admin account
for the two-person payout rule (section 1f, and payouts are off at launch), and a backup destination
(`HUH_BACKUP_OFFBOX_CMD`, or every dump stays on the machine that dies with the database).

## 4. Smoke checks

Run these from anywhere; replace `<DOMAIN>`.

| Command | Healthy answer | What it means when it is not |
|---|---|---|
| `curl -s https://<DOMAIN>/ready` | `{"status":"ready"}` | 503 means either the stores did not hydrate or `SELECT 1` through the pool did not answer inside `READY_PROBE_TIMEOUT_MS`; the backend log has the driver error |
| `curl -s https://<DOMAIN>/health` | `status:"ok"`, `storageMode:"postgres"`, `livekitConfigured:true`, `playBillingConfigured:true`, `appCheckMode:"off"`, every flag `false` | `livekitConfigured:false` is a missing LiveKit variable; `playBillingConfigured:false` is a missing service account |
| `curl -s https://<DOMAIN>/api/config/flags` | the same flags object, `Cache-Control: private, max-age=0, must-revalidate` | 404 means the proxy is pointing at the wrong port or path |
| `curl -s -o /dev/null -w '%{http_code}\n' https://<DOMAIN>/api/pricing` | `200` | `502` is Caddy up and the backend container down; `429` is the rate limiter answering |
| `curl -s -o /dev/null -w '%{http_code}\n' https://<DOMAIN>/api/wallet/spend -X POST` | `401` | `500` means the request reached the handler and failed inside it |

The healthy startup log, from `./deploy/compose.sh logs --tail=50 backend`:

```
[ayer-calls-backend] Ready (ledger=postgres, calls=postgres)
[ayer-calls-backend] Listening on port 8080
```

`ledger=` and `calls=` must both say `postgres`. If either says a file mode, `DATABASE_URL` is not reaching the container: `./deploy/check-env.sh deploy/.env deploy` and `docker compose config` both show what the container would get.

Last check, on a phone: sign in, open Live, and post one message in a stream chat. That path crosses auth, App Check, the stream rules and the ledger in one action.

## 5. When it does not start

- **The process exits at once with "... is required in production"** - one of the six in 1a is empty. The message names it, and `./deploy/check-env.sh deploy/.env deploy` lists all of them at once.
- **"Placeholder values from .env.example are still set"** - a key still contains `your_`, `example` or `replace_with`.
- **"DATABASE_URL still uses the example credentials"** - the URL still has `ayer_password@localhost`.
- **`ECONNREFUSED` or "password authentication failed"** - Postgres is not listening on that address, the password is wrong, or `PG_SSL` does not match what the provider requires. With a provider CA, set `PG_SSL_CA`.
- **Caddy answers 502** - the backend container is not running, or it is not listening on the port `reverse_proxy` targets (`backend:8080`). `./deploy/compose.sh ps` shows whether `backend` is up, restarting, or exited.
- **`/health` is 200 but `/ready` is 503** - the process is up and the database is not answering: `/ready` runs `SELECT 1` through the pool and `/health` does not. The backend log has the driver error above the readiness failure.
- **Every image sample comes back CLEAN** - no moderation key and `MODERATION_PROVIDER` is not `heuristic_local` (`backend/src/hardening.js:149-150`).
- **The app gets `APP_CHECK_REQUIRED` while curl works** - `APP_CHECK_MODE=enforce` and the installed build carries no App Check token. Leave it `off` until the Play build carries one.
- **"INSTANCE_COUNT > 1 is not supported"** - one process only. Scale the VPS, not the process count.
- **A money route answers 500 on a fresh database** - the migrations were not applied, which on this deployment means the `migrate` service failed: `./deploy/compose.sh logs migrate` names the file, and `npm run migrate -- --status` from `backend/` says what is pending.

### A deleted account's content is still there: `contentPurgeNeedsHuman` on `/health`

A queued content purge that fails eight times is parked as `NEEDS_HUMAN` and nothing retries it. While any row is parked, `/health` carries one extra field and the journal carries one alert. With none parked, neither exists and `/health` is unchanged. `/health` stays `200` and `status:"ok"` either way: a parked row is a queue problem and must not take the service out of rotation.

```
"contentPurgeNeedsHuman": { "count": 2, "oldestAgeMs": 172800000, "ageReadRows": 2, "checkedAt": "2026-12-10T12:00:00.000Z" }
```

```
[ayer-calls-backend] ALERT content purge: 2 row(s) parked for a human, oldest 48h (age read from 2 row(s)). Content that should have been deleted is still there. Read them at GET /api/admin/content-purge/needs-human; put one back with POST .../needs-human/{id}/requeue.
```

The alert repeats when the count changes and otherwise once an hour. The figure is read once per purge pass (`CONTENT_PURGE_INTERVAL_MS`, ten minutes by default), so it can be one pass old. `ageReadRows` is how many rows the age was read from: with more than 50 parked, the count is all of them and the age is the oldest of the 50 read.

Find it with `curl -s https://<DOMAIN>/health | grep -o contentPurgeNeedsHuman` or `./deploy/compose.sh logs backend | grep 'ALERT content purge'`. Recovery is by hand: a super admin reads the rows at `GET /api/admin/content-purge/needs-human`, fixes what the row's `lastError` names (a storage object, a report that is still open), then puts the row back with `POST /api/admin/content-purge/needs-human/{id}/requeue`. A second requeue of the same row answers 409 `PURGE_ROW_CHANGED`. Nothing requeues a parked row on its own.

## 6. Before you push a branch

`scripts/pre-push-stale-base.sh` fetches `origin/main` and exits non-zero when the branch you are on does not contain it, naming the commits it is missing:

```
./scripts/pre-push-stale-base.sh
```

Run it before any push, and always before a force-push. A branch cut before another merge carries a tree without that work, and merging it reverts it; the only other warning is someone else's files appearing in `git diff --stat origin/main`, which is easy to skim past. The script only checks and refuses - it does not rebase, build or install a hook.

The ancestry check proves the base, not the merge: a rebase that resolves a conflict by taking your side of a shared file drops the other side while the script still passes. **In a conflict, never take your own side of a shared file - take main's side and re-apply your change on top of it.** That makes the "I resolved it and it looked fine" state impossible, and it costs nothing. After any rebase that touched a conflict, run the whole backend suite (`cd backend && npm test`) before pushing. On 9 December it was the suite that caught two near-reverts of other agents' merged work, not the script.

## What this runbook does not cover

- Provider wiring itself: `docs/PROVIDER_SETUP.md` covers Play Console, Firebase, Postgres, LiveKit and the legal pages in the order they are needed.
- Backups and restore: `docs/BACKUP_AND_RESTORE.md`.
- The release build itself: `docs/RELEASE_BUILD_CONFIG.md`.
- What to check on a device after the build: `docs/RELEASE_DEVICE_CHECKS.md`.
- The Firestore rules: `docs/FIRESTORE_RULES_DIFF.md` is the diff from the ruleset deployed on 2 December to the one in this tree, with what each change refuses and whether a client has to carry it first.

## Payout destinations: the platform holds none

Migration `054_retire_bank_details.sql` removed the destination from the product. There is no
destination row, no admin route to change one, and no field on a request that names one: the owner
decided the app must not collect or store an IBAN or an account holder's name, and it does not.

- `POST /api/admin/users/:uid/payout-destination` is gone (404), and so is the
  `PAYOUT_DESTINATION_CHANGED` / `PAYOUT_DESTINATION_CHANGE_REFUSED` pair of answers.
- The `payout_destinations` table and the four bank columns on `payout_requests` are still defined
  and empty. They were emptied and stopped being written rather than dropped, so a rollback to the
  previous build has somewhere to write. Dropping them is a separate, later decision.
- `PAYOUT_DESTINATION_TWO_PERSON` still exists and still means what its name says for the one rule
  that reads it now: a change to a money permission grant needs a second holder of
  `ADMIN_ROLES_WRITE` (see `backend/src/routes/adminPermissions.js`). It no longer has anything to do
  with destinations, and the name is kept because renaming an env var people already set is a deploy
  risk for no gain.
- Where the money is sent is agreed with the owner outside the app. The app-side control that
  remains is the request itself: the amount, the 24-hour hold, the two-person approve/pay rule and
  the payment reference.
