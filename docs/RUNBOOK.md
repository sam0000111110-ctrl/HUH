# HUH incident runbook

For whoever is on call (today: Sam). Each section: how you know, first checks, what to do, how to roll back. Alert rules are in `deploy/alerts/huh-alerts.yml`. Flags and rollback for calls are in `docs/CALL_RELIABILITY.md`; verification steps in `docs/PRODUCTION_VERIFICATION.md`.

Rule for every incident: change one thing at a time, write down what you changed and when. Rolling back a flag means setting it to false (or unsetting it) and restarting the backend. No data migration is needed.

## After every deploy: the smoke test

Run it before users reach the new instance, and fail the deploy if it does not pass:

```
SMOKE_BASE_URL=https://<host> SMOKE_AUTH="Bearer <a test user token>" node backend/scripts/smoke.mjs
```

It checks seven things and exits non-zero on any of them: `/live` answers 200, `/api/config/flags`
answers 200 (so the ledger and config loaded, not just the HTTP server), an authenticated route
refuses a tokenless request with 401, `/api/gifts` answers 200, no response carries a stack trace or
an internal path, and with `SMOKE_AUTH` a signed-in read answers 200.

`SMOKE_AUTH` is a real user token, so treat it like a secret: pass it in the shell environment, never
in the repo or in chat.

## API down
- Know: uptime check on `/ready` fails, or alert HuhNoTraffic.
- Check: `docker compose -f deploy/docker-compose.prod.yml ps` and `logs --tail=200 backend caddy`. `/live` 200 means the process is up. `/ready` not 200 usually means Postgres is unreachable.
- Do: restart the backend container. If the database is down, see Database below. If Caddy cannot get a certificate, check the domain A record and ports 80 and 443.
- Not verified on a real host: restart behavior under load.

## API errors or slow
- Know: HuhHighServerErrorRate, HuhSlowRequests, HuhUnhandledErrors.
- Check: backend logs (JSON, one line per request, request id). Group by `route` and `status`. Look at `/metrics` for the route with the highest duration.
- Do: if one route is the cause and it sits behind a flag, turn the flag off. If it started with a deploy, redeploy the previous image tag.

## Database
- Know: `/ready` fails, many timeouts, `statement_timeout` or `lock_timeout` errors in logs.
- Check: provider dashboard, connection count (pool max 20 per instance), disk space.
- Do: restart the backend after the database is back. Never run `npm run migrate` during an incident unless the incident is a failed migration.
- Restore: `docs/BACKUP_AND_RESTORE.md`. A restore has never been drilled on the real host (the doc has the drill steps).

## Running the backend suite locally
- A full-suite run gets a database created for that run, never a shared scratch one: a run that is killed mid-file leaves rows behind, and the next run then fails on them (a payout bank reference already used, a balance off by a reservation) in tests that were never at fault.

## Payments
- Know: HuhMoneyRoutesRateLimited, HuhAppCheckRejectingMoney, a user says coins are missing, or the admin ledger alerts list (abuse detection, `paymentsMonitor.js`) shows new rows.
- First action when money looks wrong: stop the source. Set the relevant flag to false (`PAID_MEDIA_ENABLED`, `PAID_VIDEO_ENABLED`, `PAYOUTS_ENABLED`, `SUBSCRIPTIONS_ENABLED`) and restart. Do not edit ledger rows by hand: the ledger is append-only and has an immutability trigger.
- Check: run the ledger reconcile (`backend/scripts/reconcile.mjs`) and read the result; check the Play refund reconcile log lines if `PLAY_RECONCILE_ENABLED` is on.
- A user claims a purchase did not credit: find the purchase token in Play Console order management, check the ledger entry for that token. Credits are idempotent per token, so a retry from the app is safe.
- Not exported as metrics yet: reconcile result, void reconcile result. They must be read by hand.

## Calls
- Know: users report calls failing or dropping; the admin call dashboard in the app shows failures and telemetry.
- First action: if a reliability flag was turned on recently, turn it off (list and order in `docs/CALL_RELIABILITY.md`). If the server is overloaded and `admissionControl` is on, check `CALL_MAX_CONCURRENT_CALLS`; new calls are rejected with SERVER_OVERLOAD and running calls are untouched.
- Check: LiveKit server health and TURN (a client on a UDP-blocking network must connect via relay). Backend logs for the call id.
- Not verified on devices: every call flag. Mid-call recovery is done by LiveKit, not by app code.
- Alert delivery: `backend/scripts/alerts.mjs` posts new call alerts to `ALERT_WEBHOOK_URL` and keeps what it
  sent in `ALERT_STATE_FILE`. If no alert has arrived, run it once with `--dry-run` first: that shows the alerts
  the endpoints hold without sending anything. `NOT_CONFIGURED` means the URL is unset (delivery is off by
  design, not broken); `HTTP_*` or `TIMEOUT` means the channel is down and the alerts are still queued unsent.
  Deleting the state file re-sends everything the endpoints still hold, which is how to test a new channel.

## Moderation and abuse reports
- Know: admin reports queue grows, a stream was ended by the sampler, or a user reports illegal content.
- Do: use the admin report screen to remove the content and ban the account. Remove paid media through the takedown path (it refunds buyers when `PAID_MEDIA_TAKEDOWN_REFUND_ENABLED` is on).
- Suspected child sexual abuse material: do not forward, download or screenshot it. A report whose type or reason is exactly `CHILD_SAFETY` becomes an urgent case: the backend marks it `URGENT`, logs `safety_case_opened` at error level (ids only) and counts `safety_cases_opened_total` (alert `HuhChildSafetyCaseOpened`).
  1. Open the case list: `GET /api/admin/safety-cases` (admin with the reports moderation permission).
  2. Remove the content from public access (report resolve with `REMOVE_MEDIA`, or end the stream, and ban the account), then record it: `POST /api/admin/safety-cases/<id>/step` with `{"step":"CONTENT_HIDDEN"}`.
  3. Record that you noted the ids and times needed for the report: `{"step":"EVIDENCE_NOTED"}`. The system stores no content, only ids and times.
  4. File the report yourself with the authority that applies (in the US the NCMEC CyberTipline, other countries their own hotline, see INHOPE), then record it: `{"step":"EXTERNAL_REPORT_FILED","reference":"<the report number you were given>"}`.
  The code never files a report and never copies content. Whether you have a legal duty to report, and what you must preserve and for how long, depends on the company's jurisdiction: get legal advice. The app does not yet send a `CHILD_SAFETY` reason, so until it does the only way to open a case is through the API.

## Push notifications not arriving
- Check: `PUSH_ENABLED`, the Admin key mounted (`FIREBASE_SERVICE_ACCOUNT_FILE`), backend log lines from `pushService`. Dead tokens are cleared automatically.

## Release builds: version and the R8 mapping
- The version lives in one place, `app/build.gradle.kts`: `appVersionMajor`, `appVersionMinor`,
  `appVersionPatch`. `versionName` is `major.minor.patch`; `versionCode` is
  `major*10000 + minor*100 + patch`, so 1.0.0 becomes 10000. The two cannot drift. Play refuses an
  upload whose `versionCode` is not higher than the last one, so raise one of the three numbers
  before every upload.
- Every release build writes an R8 mapping and copies it to
  `app/build/mapping/<versionName>-<versionCode>/mapping.txt`; CI also uploads it as the
  `r8-mapping` artifact.
- Keep the mapping of every version you ship, permanently. It is the only way to turn a crash
  report from the store into a readable stack trace. Play keeps its own copy when the upload carries
  one: Play Console -> App bundle explorer -> the release -> Deobfuscation file. Automating that
  upload needs the Play Developer API service account.
- If the mapping for a shipped version is lost, do not reuse that version: cut a new `versionCode`.
  A stack trace you cannot read is a bug you cannot fix.

## Scale: one backend instance
- **Hard requirement at launch: exactly one backend instance.** Not a preference. Redis and moving call state out of the process are a later scale step, taken only when one instance runs out of capacity.
- Three things live in process memory: the per-user rate limits (`RateLimiter` in
  `backend/src/hardening.js`), the match queue, and live call state. A second instance would split all
  three silently, so `validateProductionEnv` refuses to start in production with `INSTANCE_COUNT` or
  `REPLICA_COUNT` above 1.
- Run one instance. If it cannot keep up, give it more CPU and memory first: what it runs out of is
  capacity, not concurrency.
- Before running more than one instance, the per-user limits have to move to Redis or the edge and call
  state has to leave the process (the match queue too). Until that is done, a load balancer over two
  instances lets a user double-spend the per-minute limit and loses calls that landed on the other
  instance.

## Behind a proxy: TRUST_PROXY_HOPS
- With `TRUST_PROXY=true` the backend reads the caller address from `X-Forwarded-For`, counting `TRUST_PROXY_HOPS` entries from the RIGHT (default 1: one load balancer). Entries on the left are client-controlled and are ignored.
- Set the number of trusted proxies in front of the service (for example 2 for a CDN plus a load balancer). If it is too low, every user shares the proxy's address and the per-IP limit trips for everyone; if it is too high, a client can pick its own address.
- Check once after deploy: two phones on different networks must show different addresses in the request log.

## Secrets
- Admin key, LiveKit key, Play service account, database password, `METRICS_TOKEN`, `PLAY_RTDN_SECRET`: rotate by creating the new one in the provider console, updating the host secret, restarting, then deleting the old one. Never put any of them in chat, the repo, or an issue.
- Any secret that was pasted in a chat is considered leaked: rotate it.

## Backups
- `deploy/backup.sh` writes a daily dump; `HUH_BACKUP_OFFBOX_CMD` must copy it off the machine. Check that yesterday's dump exists and is not tiny. A backup that was never restored is not a backup: run the drill in `docs/BACKUP_AND_RESTORE.md`.

## Payouts need two reviewers

Approving a withdrawal and recording its bank transfer as sent are two different reviewers now: a
PAID decision by the admin who approved the request is refused 409 `PAYOUT_TWO_PERSON_REQUIRED`.
The row keeps the approver in `payout_requests.approved_by`, apart from `reviewer_uid`, which is the
last decision. A deployment with a single admin cannot mark a payout paid, which is the point of the
control - it needs a second account with `FINANCE_ADMIN` or `SUPER_ADMIN`. If only one reviewer
exists, that is a staffing gap, not a bug to work around: do not relax the check.

What an operator sees: the PAID call answers 409 with the code `PAYOUT_TWO_PERSON_REQUIRED` and the
request stays APPROVED and unpaid. The fix is a second person with the payout permission recording
the transfer. Retrying as the same admin is refused again by design, and there is no flag, override
or env setting that bypasses it.

An APPROVED request that records no approver at all - no `approved_by`, and no `reviewer_uid` to fall
back to - is refused with the same 409. Missing provenance is not permission: paying it would be the
single-person path the control exists to close. The operator approves the request again (that records
who approved it), and a different reviewer confirms the transfer.

## Payout bank details (who sees what)

The full IBAN or account number on a payout request is Finance Admin only. The super admin and the
agency manager do not get it, even though the super admin can do everything else. The permission is
`PAYOUTS_IBAN_REVEAL`, and it is deliberately excluded from the super-admin set in
`src/authMiddleware.js`.

- Every list and detail response carries the mask only (last four digits), for every role and for
  the owner of the request.
- The full number is one request at a time: `POST /api/admin/payouts/{id}/reveal-iban` with the
  operator's normal session token plus `x-reauth-token`, a token from a sign-in that happened in the
  last `ADMIN_REAUTH_MAX_AGE_SECONDS` (default 300). The app has to re-authenticate the operator
  first; a long-lived session alone is refused with `REAUTH_REQUIRED`.
- Each reveal writes an `audit_logs` row (`PAYOUT_IBAN_REVEALED`, actor, request id, target uid,
  last four digits, never the number) and logs a `security_event` line without the value. It also
  increments `payout_iban_revealed_total`.
- Decryption happens on the server only, with `BANK_ENCRYPTION_KEY` from the secret manager. The
  decrypted value is never written to a log, a metric, or the audit row. If that key is lost, the
  stored numbers cannot be recovered and finance has to ask the host for their details again.
- The reveal has no push alert yet: there is no admin alert push type in the Android app. Until one
  exists, the alert is the audit row plus the metric (alert on any `payout_iban_revealed_total`
  increase).
