# HUH incident runbook

For whoever is on call (today: Sam). Every section: how you know, what to run, what a healthy answer
looks like, what to do when it is not, and what the fix does not cover.

Two rules for every incident: change one thing at a time, and write down what you changed and when.
Rolling back a flag means setting it to false in `deploy/.env` and restarting the backend container;
no data migration is involved.

## How to read the commands here

Every command carries one of three marks, and the mark is the whole point: a command nobody has
checked is how a 2am step fails.

| Mark | Means |
| --- | --- |
| **[ran]** | I ran this exact command while writing this runbook. The answer it printed is quoted. |
| **[repo: path]** | The exact form is copied from that file in this repository, so it is the form the code and the scripts actually use. |
| **[new]** | Written for this runbook. It is not in the repository and I have not run it. Treat a failure here as a possible mistake in the command, not only in the system. |

Commands marked **[repo: ...]** were not executed against a live stack: this runbook was written
without a server, a database or a deployed Firestore. Where a step needs something Sam owns (a
provider console, a secret, the release keystore), the step says so and stops there.

## 0. Before anything: is it the process, the database, or the proxy?

The three layers fail differently, and the order below saves the most time.

```
curl -sS -o /dev/null -w '%{http_code}\n' https://<domain>/live      # the process is listening
curl -sS -o /dev/null -w '%{http_code}\n' https://<domain>/ready     # the process AND the database
curl -sS https://<domain>/health                                     # what the process thinks it is
```

**[new]** All three. The URLs are the ones `scripts/deploy.sh` itself waits on
(`https://$DOMAIN/ready`), and the three endpoints are the ones `backend/src/server.js` serves.

What the answers mean, from the code:

- `/live` answers `{"status":"alive"}` before anything else runs. A 200 here means the HTTP server is
  up and routing, and nothing more.
- `/ready` awaits both stores and then runs `SELECT 1` through the same pool, with a bounded wait
  (`READY_PROBE_TIMEOUT_MS`, default 3000, clamped 500–10000). A 200 means PostgreSQL answered within
  that window; a 503 means it did not, or a store failed to initialise. **[ran]** the probe's own
  tests: `backend/test/readyProbe.test.js` covers the refused connection, the silent socket and the
  database dying after boot.
- `/health` is a configuration summary, not a liveness check: `storageMode`, `callPersistenceMode`,
  `livekitConfigured`, `playBillingConfigured`, `appCheckMode`, the feature flags, and
  `contentPurgeNeedsHuman` while a purge row is parked. It answers 200 with a dead database, which is
  why it is third and not first.

## 1. The service is down, or `/ready` is failing

**How you know.** The uptime probe on `/ready` fails, alert `HuhNoTraffic`, or every request answers
502/503.

**First checks.**

```
cd /opt/huh && ./deploy/compose.sh ps
./deploy/compose.sh logs --tail=200 backend caddy
```
**[repo: docs/RUNBOOK.md, deploy/docker-compose.prod.yml]** — the service names (`backend`, `caddy`,
`db`, `migrate`) and the file path are the compose file's own.

Read the last lines of `backend`:

| In the log | What it means | Do |
| --- | --- | --- |
| `CONFIG ERROR: <VAR> is required in production` | the process refused to boot; `validateProductionEnv` exited 1 | fix that value in `deploy/.env`, then `./deploy/compose.sh up -d`. `./deploy/check-env.sh deploy/.env deploy` lists everything still missing **[repo: deploy/check-env.sh]** |
| `Initialization failed: ...` then `Listening on port 8080` | the database was unreachable at boot | restart the backend **after** the database is up. See the warning below: it does not recover on its own |
| `Ready (ledger=postgres, calls=postgres)` | the stores initialised | the fault is above the database: check `caddy` and the domain |
| nothing at all, container restarting | the image cannot start | `./deploy/compose.sh logs --tail=100 backend` and look for a module or a permission error |

**The one that catches people.** If the first store initialisation fails, the failed promise is
cached: every later request gets the same rejection while the process stays up and listening, so
`restart: unless-stopped` never fires and the container looks healthy. Restart it deliberately:

```
./deploy/compose.sh restart backend
```
**[repo: deploy/docker-compose.prod.yml]** for the service name and file.

**`BOOT_EXIT_ON_STORE_FAILURE` decides which of those two you get.** Off, which is the default,
is exactly the behaviour above: the process keeps serving and you restart it by hand. On, the
process logs one `store_init_failed` line naming the error and exits non-zero, so the restart
policy is the retry and `./deploy/compose.sh ps` shows `Restarting`. Either way, read `/ready`, not
`/live`: `/live` answers 200 in both cases.

**If Caddy cannot get a certificate** the log says so and `https://<domain>` fails before it reaches
the backend. Check the domain's `A` record points at this server and that 80 and 443 are open; the
Caddyfile gets the certificate on its own once they are. **[repo: deploy/Caddyfile]**

**What a restart does to work in progress.** A `SIGTERM` starts a drain
(`backend/src/gracefulShutdown.js`), and the two endpoints mean different things during it:

- `/live` keeps answering `200` for as long as the process exists. It says the process is alive, and
  a liveness check that fails here would get the container killed in the middle of the drain.
- `/ready` answers `503` from the moment the signal is handled. It says "send me traffic", and the
  answer is no before any of the drain has happened.
- Every other request is refused with `503` and `Retry-After: 5` while the drain runs. A request that
  had already been accepted finishes, and the process exits `0` when the last one answers.
- `SHUTDOWN_GRACE_MS` (default 15000, clamped 1000-120000) is how long that wait lasts. Past it the
  process logs `shutdown_grace_expired` with the method, path and age of every request still running,
  then exits `1`. `deploy/docker-compose.prod.yml` sets `stop_grace_period: 30s` so Docker's own kill
  does not arrive first. **[repo: deploy/docker-compose.prod.yml]**

**What the drain does not fix.** Live calls and live streams are not ended and not waited for: they
are LiveKit rooms, the room outlives this process and the host keeps publishing. The call and stream
records are written to the store as they change, so the next process hydrates them and the sweeper's
billing catch-up bills the minutes that passed while it was down. What is lost in a restart is the
in-memory match queue: anyone waiting for a match has to ask again, and the sweeper releases the hold.
A deploy is still not seamless for those users: a restart drops live rooms and empties the queue
whatever the drain does. What `scripts/deploy.sh` adds is that the old process is drained before it is
replaced, that Caddy stops routing to it by asking `/ready`, and that reads are retried across the
swap - so the gap costs a write a retryable `503` instead of costing everybody a connection error.
`docs/DEPLOY_ROLLOUT.md` is the sequence and what it does not promise.

## 2. The database is saturated, or a query is hitting the 5 s statement timeout

**How you know.** `HuhHighServerErrorRate` or `HuhSlowRequests`, `/ready` flapping between 200 and
503, or one route answering 500 to every caller while the rest are slow. The log line is
`canceling statement due to statement timeout`.

This is not hypothetical. On 17 December the load harness measured `/api/ranks/leaderboard`
answering 500 to **every** request after 5.0 s at 10 concurrent users, and at 50 concurrent the
failure spread to `wallet-summary`, `badges-me` and `gifts-feed`: one expensive route saturated the
database and took the cheap reads down with it (`docs/LOAD_TEST_HARNESS.md`).

**What the query costs, from the code.** `getCreatorLeaderboard`
(`backend/src/ledger/postgresLedgerStore.js`) builds a CTE over every row in `wallet_accounts` and
per account sums two subqueries, then joins `daily_activity_counters` and groups. Before migration
056 there was no index on `iap_transactions(uid)`, so that subquery was a sequential scan **per
account**: 20,000 accounts × 4 ms, which is about 81 s inside a single statement against a 5 s
timeout. Migration 056 took the whole query from not finishing inside 120 s to 664 ms
(`backend/migrations/056_iap_transactions_uid_index.sql`). The activity aggregate is still one full
pass over `daily_activity_counters` per request, which is 263 ms at 1.8M rows: the index fixed the
scan, not the shape.

**First checks.**

1. Is the index there? The migration runs on every deploy, so this is really "did the deploy get far
   enough":
   ```
   ./deploy/compose.sh exec -T db psql -U huh -d huh -c "\d iap_transactions"
   ```
   **[repo: deploy/backup.sh]** — the `exec -T db psql -U huh -d huh` form is that script's, which is
   also why it needs no PostgreSQL client on the host. Healthy: a line reading
   `"idx_iap_transactions_uid" btree (uid)`.
2. Which statements are actually slow, and how many connections are in flight:
   ```
   ./deploy/compose.sh exec -T db psql -U huh -d huh -c \
     "select state, count(*) from pg_stat_activity where datname = 'huh' group by state order by 2 desc"
   ```
   **[new]** Healthy: a handful of `active`, most `idle`. A large `active` count with the same
   `query_start` means one query is holding the pool; the pool is `PG_POOL_MAX` connections, 20 by
   default (`backend/src/pgResilience.js`).
3. Which route: `/metrics` counts `http_request_duration_ms` by route, and the log has one JSON line
   per request with `route`, `status` and `durationMs`. **[ran]** the metrics names are the ones the
   alert rules in `deploy/alerts/huh-alerts.yml` query, and the log fields are the ones
   `backend/src/observability.js` writes.

**Do.**

- If one route is the cause and it sits behind a flag, turn the flag off in `deploy/.env` and
  `./deploy/compose.sh up -d`. That is the cheapest stop.
- If it is the leaderboard specifically, the answer is the index (056) plus accepting the remaining
  full scan. Check that the deploy reached the `migrate` service: `./deploy/compose.sh ps` shows it as
  `exited (0)` when it succeeded.
- If the database is out of connections, restart the backend to release the pool, then look at what
  held them.

**Do not raise `PG_STATEMENT_TIMEOUT_MS` as the fix.** The timeout is what turned a query that never
finished into a fast 500 instead of a pool pinned for minutes; raising it moves the failure from one
route to the whole instance. It is 5000 by default and documented in `backend/src/pgResilience.js`
with the rest of the pool settings in `docs/POSTGRES_POOL.md`.

**What this does not fix.** A saturated database also slows the ledger, and a charge that timed out
mid-transaction is rolled back by PostgreSQL, not by the app: a 500 on `/api/wallet/gift` means the
gift did not land, and the client retry is safe only because the idempotency key is the same one.

## 3. A deploy went out bad

**How you know.** The smoke test failed after a deploy, a route started 500ing, or the app is
broken in a way that started at a known time.

**The version is a tag, and the previous one is still on the machine.** `scripts/deploy.sh` builds
`huh-backend:<commit>` and records what it replaced in `/opt/huh/deploy/.deploy-state`, so going back
is a tag switch: no checkout, no build, no migration.

**Roll back.**

```
./scripts/rollback.sh root@<server-ip>              # back to the version the last deploy replaced
./scripts/rollback.sh root@<server-ip> --list       # what is serving, and which tags are on the disk
./scripts/rollback.sh root@<server-ip> <tag>        # a specific tag, when one back is not far enough
```
**[repo: scripts/rollback.sh]** for the command and the arguments. It drains the running backend,
starts the older tag, waits for `https://<domain>/ready`, and only then rewrites the state file, so the
same command again goes forward. The schema is not touched: a migration is applied forward and there
is no down file. `docs/DEPLOY_ROLLOUT.md` section 4 and 5 are the full account, including what a
rollback does to work in flight.

**What rollback restores:** the backend code, the compose file, the Caddyfile, the backup script, and
anything else in `backend/` or `deploy/`.

**What rollback does not restore, and this is the part that bites:**

- **The schema.** Migrations only go forward; there is no down file and the migrator has no rollback
  (`backend/src/migrator.js`). Rolling back the code leaves the newer schema in place. A statement
  that references a column the old code does not know about is fine; a statement that references a
  column a migration *dropped* is not. Read the migration you are rolling past before you roll back.
- **Data written by the newer code.** Rows, balances and documents created while the bad version ran
  stay. A rollback is not an undo.
- **`deploy/.env`.** It lives on the server and is kept on every deploy, so a wrong value survives the
  rollback. If the bad deploy was a configuration change, fix the file.
- **Firestore.** Rules, indexes and documents are deployed separately and are untouched by this
  (section 4).

**If the deploy fails before it starts**, `./deploy/check-env.sh deploy/.env deploy` prints every
missing value in one pass **[repo: deploy/check-env.sh]**, and the stack is still running the old
containers: `up` never ran.

**Never run `npm run migrate` by hand during an incident** unless the incident is a failed migration.
The deploy already runs it, and a second concurrent runner is a race the migrator does not lock
against.

## 4. Firestore or Storage rules were deployed wrong

**How you know.** Users cannot read or write their own documents (permission-denied on a screen that
worked an hour ago), the app's chat or profile screens fail, or a security review says the rules are
too open.

Rules and indexes are **not** part of the backend deploy. They are Firebase deploys from the machine
that holds the Firebase login, and they take effect for every client within seconds.

**Before deploying rules, run the rules tests.** They run against the emulator and they are the only
thing standing between a rules edit and every user:

```
firebase emulators:exec --project demo-no-project './scripts/run-rules-tests.sh'
```
**[repo: scripts/run-rules-tests.sh]** — the script itself refuses to run outside that wrapper: it
checks for the loopback emulator ports 8085 and 9199 and the `demo-no-project` id, and exits 1
otherwise. **[ran]** `bash -n scripts/run-rules-tests.sh` parses; the suite itself needs the emulator,
which this environment does not have.

**Deploy, and roll back, with the same command against a checked-out tree:**

```
git checkout <sha> -- firestore.rules storage.rules
firebase deploy --only firestore:rules,storage
```
**[new]** for the deploy form: the repository documents `firebase deploy --only firestore:indexes`
and `firebase deploy --only storage` (`docs/PROVIDER_SETUP.md`, `docs/PRODUCTION_CHECKLIST.md`), and
the combined selector is the same CLI. The rollback is `git checkout <last-good-sha> -- <rules file>`
followed by the same deploy. Confirm the project with `firebase use` first: deploying the rules of
one project to another is a silent outage for the first and a hole in the second.

**What to check afterwards.** The rules files in this repo are `firestore.rules` and
`storage.rules`, and the backend's own tests exercise the same rules through the emulator
(`firestore.test.js`, `rules.*.test.js` at the repository root). A rules change that lands without
those tests passing is the case this section exists for.

**What this does not fix.** Rules cannot repair data written while they were open. If a permissive
rules window let a client write something it should not have, that is a data question, not a rules
question: the ledger is the authority for money and it is server-written, so the exposure is in
Firestore documents, not balances.

## 5. Disk is filling

**How you know.** `no space left on device` in the backend or database log, PostgreSQL refusing
writes, or a build on a laptop failing the way Sam's did during a build day.

**Find it.**

```
df -h /
docker system df
du -sh /var/lib/docker/volumes/* 2>/dev/null | sort -h | tail
```
**[new]** — the repository has no disk command of its own. `df -h /` for the filesystem, `docker
system df` for images/containers/volumes/build cache, and the `du` for which volume. On this stack the
two that grow are the database volume (`huh-pgdata`) and Docker's build cache after repeated
`--build` deploys.

**Reclaim, in increasing order of risk.**

```
docker images -f dangling=true -q | xargs -r docker rmi
```
**[repo: scripts/_docker-cleanup.sh]** — that is the exact form the repo's own cleanup uses, and its
comment is the warning that matters: it removes **only** dangling images, never tagged images, never
named volumes, never another project's layers. Safe to run on the server.

`docker builder prune` and `docker system prune` are **[new]** here and are *not* the same thing:
`docker system prune` with `--volumes` will delete `huh-pgdata`. Do not run it on this server.

**Then look at what is growing.** Since the log rotation in `deploy/docker-compose.prod.yml` (20 MB ×
5 files per service), container logs are capped at 100 MB each. If a volume is growing, it is data:
the ledger, or chat media if anything is writing to disk. Media lives in Firebase Storage, not on this
disk, so a growing database is rows, and that is a retention question (`docs/RETENTION.md`), not a
cleanup question.

**The backups.** `deploy/backup.sh` writes to `/var/backups/huh` and keeps 14 days
(`HUH_BACKUP_KEEP_DAYS`). If the disk is full, the dump will be truncated: the script deletes a dump
that fails its integrity check rather than keeping a bad one, so a full disk shows up as
`backup is not a readable gzip archive` and no dump, not as a bad dump.

## 6. The ledger looks wrong

**How you know.** A user says coins are missing or were charged twice, an admin sees a balance that
does not match the ledger, or the hourly reconcile logs drift.

**First, the reconcile. It is the only thing that answers "is the ledger consistent".**

```
cd /opt/huh && ./deploy/compose.sh exec -T backend node scripts/reconcile.mjs
```
**[repo: deploy/crontab.example]** — that is the exact cron line, run by hand here. Exit codes are the
script's own contract:

| Exit | Means | Do |
| --- | --- | --- |
| 0 | the pass finished, no drift | the ledger is consistent; the report is about the user's claim, not the ledger |
| 1 | the pass finished and found drift | the JSON names it. Stop the money routes first (below), then read it |
| 2 | **the pass did not finish** | not a clean ledger. A statement timeout, a lost connection or an unreadable table. Fix that and run it again |

Exit 2 is the one that gets misread as success by a scheduler. **[ran]** the exit-code contract is the
header of `backend/scripts/reconcile.mjs`; I did not run the script against a database.

**Stop the source before you investigate.** Money flags live in `deploy/.env`; set the relevant one to
false and `./deploy/compose.sh up -d`: `PAID_MEDIA_ENABLED`, `PAID_VIDEO_ENABLED`, `PAYOUTS_ENABLED`,
`SUBSCRIPTIONS_ENABLED`. **[repo: deploy/.env.production.example]**

**A charge that did not land.** The ledger is append-only and has an immutability trigger, so the
question is whether the row exists, not what it says. A 500 from `/api/wallet/gift` means the
transaction rolled back: nothing was written. The client retry is safe because it reuses the same
idempotency key.

**A duplicated charge.** `idempotency_key` is `TEXT UNIQUE NOT NULL` on `ledger_entries`
(`backend/sql/schema.sql`), so the same key cannot produce two rows: a duplicate charge is either a
client that generated a **new** key for a retry, or two different legitimate actions. Read the two
rows' keys and reference ids before treating it as a bug in the ledger. Reusing a key with a different
amount is refused with `409 IDEMPOTENCY_KEY_REUSED`, not written twice.

**A balance that drifted.** The wallet row is a cache of the ledger, and reconcile compares them. Do
not "fix" a balance by editing rows: the ledger has an immutability trigger, and a hand-edited balance
is drift the next reconcile will report again, with no record of who changed it. The repair is a
ledger entry with a reason, written by an admin route, so the correction is itself in the ledger.

**Purchases and refunds.** A purchase that did not credit: find the purchase token in Play Console
order management, then the ledger entry for that token; credits are idempotent per token, so a retry
from the app is safe. Refunds arrive by RTDN; if the RTDN webhook is not configured the log says
`503 RTDN_NOT_CONFIGURED` for each notification and the six-hour reconcile
(`PLAY_RECONCILE_ENABLED`, on by default) applies the same clawback later. **[repo: docs/RUNBOOK.md,
backend/scripts/reconcile.mjs]**

**What is not exported as a metric:** the reconcile result and the Play void reconcile. They must be
read by hand, which is why the cron writes them to `/var/log/huh-reconcile.log`.

## 7. Calls and alerts

**Know:** users report calls failing or dropping, or the admin call dashboard shows failures.
**First action:** if a reliability flag was turned on recently, turn it off; the list and the order are
in `docs/CALL_RELIABILITY.md`. If the server is overloaded and `admissionControl` is on, check
`MAX_CONCURRENT_CALLS`; new calls are rejected with `SERVER_OVERLOAD` and running calls are untouched.
**Check:** LiveKit health and TURN (a client on a UDP-blocking network must connect via relay), and the
backend log for the call id. **Not verified on devices:** every call flag; mid-call recovery is
LiveKit's, not the app's.

**A notification that never arrived.** `push_notification_failed_total{type,reason}` counts a send
that failed twice: the notification kind (`incoming_call`, `chat_message`, `agency_invite`,
`call_ended`) and the reason (`SEND_FAILED_UNAVAILABLE`, `SEND_FAILED_HTTP_503`,
`TOKEN_LOOKUP_FAILED_TIMEOUT`, `UNEXPECTED_ERROR`). `push_notification_skipped_total` with
`reason="NO_DEVICE_TOKEN"` is a person with no registered phone, so a call to them rings nowhere, and
`reason="TOKEN_UNREGISTERED"` is a phone that signed out. These counters exist only with
`PUSH_ASYNC_SEND_ENABLED` on (`docs/FLAG_REGISTER.md`); with it off there is no retry and the only
trace is the `push_send_failed` warn line. A 503 or `UNAVAILABLE` from FCM is Google's side: check the
Firebase status page before touching the deploy.

**Alert delivery:** `backend/scripts/alerts.mjs` posts new call alerts to `ALERT_WEBHOOK_URL` and keeps
what it sent in `ALERT_STATE_FILE`. Run it once with `--dry-run` first: that shows the alerts the
endpoints hold without sending anything. `NOT_CONFIGURED` means the URL is unset (delivery is off by
design, not broken); `HTTP_*` or `TIMEOUT` means the channel is down and the alerts are still queued
unsent. Deleting the state file re-sends everything the endpoints still hold, which is how to test a
new channel.

## 8. After every deploy: the smoke test

Run it before users reach the new instance, and fail the deploy if it does not pass.

```
SMOKE_BASE_URL=https://<host> SMOKE_AUTH="Bearer <a test user token>" node backend/scripts/smoke.mjs
```
**[repo: backend/scripts/smoke.mjs]** — the usage line is that script's own header. **[ran]** without
`SMOKE_BASE_URL` it exits 2 and prints the required form, which is the check that the command is
wired.

It exits non-zero if any of these fails: `/live` answers 200, `/api/config/flags` answers 200 (so the
ledger and config loaded, not just the HTTP server), an authenticated route refuses a tokenless request
with 401, `/api/gifts` answers 200, no response carries a stack trace or an internal path, and, with
`SMOKE_AUTH`, a signed-in read answers 200.

`SMOKE_AUTH` is a real user token: pass it in the shell environment, never in the repo or in chat.

## 9. Running the backend suite locally

A full-suite run gets a database created for that run, never a shared scratch one: a run killed
mid-file leaves rows behind, and the next run then fails on them (a payout bank reference already
used, a balance off by a reservation) in tests that were never at fault.

**[ran]** without a PostgreSQL the suite still runs: 1855 tests, 1731 pass, 0 fail, 124 skipped, all of
them `no Postgres configured`. The skipped half is the half that matters for money, so a green run
without a database is not a green run.

## 10. LiveKit cost is running hot

**Know:** `HuhLiveKitBudgetBurn` fired (estimated LiveKit spend above USD 12/hour for 15 minutes), or
`HuhLiveKitPlanCeiling` fired (more than 900 people connected at once, against a plan ceiling of
1,000). The first is about money, the second is about the wall the plan ends at.

**First, read what the alert is made of.** `livekit_estimated_cost_usd_total` is an **estimate**:
participant-seconds this server counted, times a bitrate assumption, at LiveKit's published rates.
It is not an invoice. Two things it cannot see: what the provider actually bills, and a room that
opened and closed inside one 60-second sample. So the first question is whether the traffic is real,
not whether the number is exact.

```
# where the estimate is coming from, by room kind
sum by (kind) (rate(livekit_participant_seconds_total[5m])) * 60      # participant-minutes/minute
sum by (kind) (livekit_connected_participants)                        # people in rooms now
sum by (kind) (rate(livekit_estimated_cost_usd_total[30m])) * 3600    # estimated USD/hour
```

**If participant-minutes are real and large:** that is traffic, and the levers in order are the
admission caps that already exist - `MAX_CONCURRENT_CALLS` and `MAX_CONCURRENT_STREAMS` in
`deploy/.env` (see `docs/CAPACITY_LIMITS.md`) - which refuse a new call or broadcast with a clear busy
message and charge nothing, rather than degrading the people already connected. Do not start turning
off the call features themselves; a call that ends for a cost reason is a bug report and a refund.

**If participant-minutes are small and the dollars are large:** the bitrate assumption is wrong for
what clients publish. Check `livekit_publish_cap_exceeded_total{kind}`. A large number there with
`LIVEKIT_COST_CAPS_ENABLED=true` means clients are publishing above the cap. The app applies the
bitrate ceiling itself (`PublishCapPolicy`), so a non-zero counter means either an app build older
than that change or a client that ignores the cap. It is evidence, not a fault to fix by editing the
assumption. Note that the cap is a **bitrate** cap, not a resolution one: LiveKit does not refuse a
publication above it, so the counter is the only proof it is being honoured.

**If the connections are not real:** one room per person, a rejoin loop, or a client that never leaves
looks the same as traffic from here. Check `livekit_rooms_open{kind}` against the number of calls and
broadcasts the admin dashboard shows; a gap is a client or a webhook problem, not a bill.

**For `HuhLiveKitPlanCeiling`:** 1,000 concurrent connections is the Ship plan's included ceiling and
the launch target at the same time. Above 900, decide before 1,000: either the plan changes (Sam's
decision, not the server's) or `MAX_CONCURRENT_CALLS` and `MAX_CONCURRENT_STREAMS` go down until the
peak fits. A connection refused by our own cap is a message to a user; a connection refused by the
provider at the ceiling is a call that cannot start with nothing to explain it.

**What this does not cover:** there is no automatic cost brake. Nothing in the backend stops a call or
a stream because money was spent; the only limits are the admission caps and the plan. Raising the
alert threshold is not a fix - if the estimate is above the threshold on ordinary traffic, the plan is
the thing to talk about, and that is Sam's call.
