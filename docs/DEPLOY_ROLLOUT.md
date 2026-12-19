# A deploy that survives itself: versioned images, a readiness-gated swap, one-command rollback

`docs/VETERAN_PRACTICES_AUDIT.md` item 7 closed the deploy section with one line about rollback: it
was "re-run the deploy script on the previous commit - a rebuild". Everything else in that item was
already done: `/health` and `/ready`, a drain that flips readiness on SIGTERM, migrations in their own
service ahead of the backend. What was missing was the part that decides whether a bad deploy costs a
minute or an evening.

This is that part. Two commands:

```
./scripts/deploy.sh root@<SERVER_IP> <DOMAIN>     # ship the commit that is checked out
./scripts/rollback.sh root@<SERVER_IP>            # go back to the one it replaced
```

Grades used below are the ones the rest of `docs/` uses: **متحقق** - run or read at the place named;
**مستنتج** - follows from what was read, not itself exercised; **غير متحقق** - needs a real host, and
says what to run there.

## The honest target

**What a deploy now guarantees over HTTP.** No request that the backend accepted is cut: the old
process finishes what it took before it exits. Reads keep working across the swap, because the proxy
retries them. A write that arrives in the two-to-four seconds when the old process has exited and the
new one has not passed `/ready` is refused with `503` and `Retry-After`, not silently repeated.

**What it does not guarantee, and no version of this script can.** Live streams, live calls and the
match queue live in the memory of the process that created them: the match queue and the live-stream
registry are plain maps on the engine object (`backend/src/realtimeEngine.js:128`,
`backend/src/realtimeEngine.js:131`), and a second process answers `404 STREAM_NOT_FOUND` for a room
the first one created (`backend/src/routes/streams.js:196`). That is why there is one process and not
two, and it is why **a deploy still drops live rooms and empties the match queue**. Anyone watching a
broadcast when a deploy lands sees it end. `docs/RESTART_STATE.md` is the per-item table of what
survives a restart; this document does not change a row of it.

So: zero downtime for HTTP, not zero downtime for a person in a live room. Calling it "zero downtime"
without that sentence would be the kind of claim that reads as evidence and is not.

## 1. Versioned images: the tag is the commit

`deploy/docker-compose.prod.yml` now names the image it runs, and refuses to run without a tag:

```
image: huh-backend:${HUH_IMAGE_TAG:?HUH_IMAGE_TAG must be set: the commit this image was built from}
```

- **Where the tag comes from.** `scripts/deploy.sh` reads it from git: the 12-character short sha of
  `HEAD`. Nothing else names an image, so `docker images huh-backend` on the server is a list of the
  commits that have run there, newest first.
- **The tree has to be the commit.** The deploy copies the working tree, so an uncommitted change
  would ship under a tag that names different code, and the next rollback would go to a version
  nobody can rebuild. The script refuses a dirty tree and prints the files; `HUH_ALLOW_DIRTY=1`
  overrides it for a deliberate one-off, and the tag then lies, which the operator asked for.
- **The previous version stays on disk.** A new tag is built and the old one is not removed: that is
  the rollback target. The deploy keeps the newest `HUH_KEEP_IMAGES` (5) tags and never removes the
  one recorded as `PREVIOUS_TAG`, so the disk cost is bounded at roughly five Node images and the
  rollback still has somewhere to go.
- **Nothing floats.** The migrate service runs the same tag, so the migrations that apply are the ones
  this commit carries rather than the ones the last deploy left behind. `postgres:16-alpine` and
  `caddy:2-alpine` stay on their upstream tags on purpose: they are not this project's code, and
  compose does not re-pull an image that is already on the machine, so a running stack is not
  upgraded by a deploy.
- **A by-hand command names the same version.** `deploy/compose.sh` reads the tag out of
  `deploy/.deploy-state` and passes it to every compose call, so `./deploy/compose.sh ps` and
  `./deploy/compose.sh logs` look at the version that is actually serving instead of guessing.
  `HUH_IMAGE_TAG` in the environment wins, which is exactly how a rollback switches versions.

**Proof.** `deploy/docker-compose.prod.yml` carries the `image:` line above for both services
**[repo: deploy/docker-compose.prod.yml]**, and `scripts/test/deploy-rollout.test.mjs` fails if either
service loses it. The state file is written after a successful swap and read by `rollback.sh`
**[repo: scripts/deploy.sh]**, **[repo: scripts/rollback.sh]**. Grade: **متحقق** for the file content
and the order of the calls; **غير متحقق** for the server-side behaviour, which needs a host (section 7).

## 2. The swap, step by step, with the proof for each step

The whole thing is `scripts/deploy.sh`. This is the same sequence with the check that makes each step
worth trusting.

| # | What happens | The proof it happened |
| --- | --- | --- |
| 1 | The tree is copied to `/opt/huh`; `deploy/.env` and `deploy/.deploy-state` are excluded from `rsync --delete` | `.env` still holds the secrets and `.deploy-state` still holds the rollback target after a deploy; the dry run asserts both |
| 2 | `deploy/check-env.sh` lists every missing value in one pass and stops the deploy before anything is built | exit 1 with the list; nothing built, nothing swapped |
| 3 | The Caddyfile is validated in a throwaway `caddy:2-alpine` container | `caddy validate` exit 0, or the deploy stops before the build. A Caddyfile that does not parse takes the whole domain down, and every other check in this script is behind Caddy |
| 4 | `huh-backend:<commit>` is built | `docker images huh-backend` shows the tag |
| 5 | The database is started, then the migrations run **from the new image**, while the old backend is still serving | `./compose.sh run --rm migrate` exits 0; a non-zero exit stops the deploy here and the old backend is untouched |
| 6 | Caddy is started and reloaded with the Caddyfile in this checkout | `caddy reload` exit 0; a failure stops the deploy before the swap, because the proxy is what gates traffic |
| 7 | The old backend is drained: `docker kill -s TERM`, then wait for the container to exit | the container's `State.Running` is `false` within `HUH_DRAIN_TIMEOUT` (45 s). The drain is what makes step 8 safe |
| 8 | `huh-backend:<commit>` is started | `docker inspect` names the new image on the running container |
| 9 | `https://<DOMAIN>/ready` is polled for up to `HUH_READY_TIMEOUT` (120 s) | a 200 through Caddy, which means TLS, the proxy, the process, the ledger, the call store and PostgreSQL all answered |
| 10 | `.deploy-state` records `CURRENT_TAG`, `PREVIOUS_TAG`, the full sha, the time and the schema version | the file on the server; the rollback reads exactly these lines |
| 11 | `/etc/cron.d/huh` is written: nightly dump, hourly reconcile, Monday restore drill | the file exists and cron is running; if cron is missing the script says so instead of pretending |

**Why step 7 comes before step 8.** "The old one stops taking traffic before it is stopped" is two
things, and only one of them is under the script's control. The backend itself does its half: on
SIGTERM `/ready` answers 503 immediately (`backend/src/gracefulShutdown.js:123`) and new work is
refused with `503` and `Retry-After` while the accepted requests finish
(`backend/src/gracefulShutdown.js:145`). The proxy does the other half by asking `/ready` every two
seconds and taking the upstream out of rotation when it fails. The script waits for the container to
exit, which is the observable point where the drain is over; it does not claim the proxy had already
stopped routing a millisecond earlier, and it does not need to, because a request that arrives in that
gap is refused with a retryable 503 by the process that is leaving rather than dropped.

**What step 9 does not do.** It does not prove the deploy is good; it proves the new version can serve.
A version that is ready and wrong is what a rollback is for.

## 3. The proxy: what Caddy can do here, and what it cannot

`deploy/Caddyfile` was a bare `reverse_proxy backend:8080`. It now has three parts, and the shape is a
decision rather than a default.

**Readiness.** Both proxy paths carry `health_uri /ready`, `health_interval 2s`, `health_timeout 2s`.
`/ready` is the right question: `/live` answers 200 before the ledger or the call store is touched
(`backend/src/server.js:1110` is the `/ready` handler that asks both stores and the database), so a
`/live` health check would keep a backend with a dead database in rotation.

**Reads retry across the gap.** `GET`, `HEAD` and `OPTIONS` go through a proxy with
`lb_try_duration 8s` and `lb_try_interval 250ms`. During the swap the upstream is briefly not
listening; a read that arrives then is retried against the same address until the new container binds,
which is a couple of seconds.

**Writes do not retry.** Everything else goes through a proxy with no retry. From the proxy, a refused
connection and a response lost after the backend committed look identical, and repeating a write that
may already have been applied is worse than a 503: a retried gift is a second gift. So a write in the
gap gets `503` and `Retry-After: 2` from the `handle_errors` block, in the same JSON shape the backend
uses when it refuses work during its own drain.

**Why one upstream and not two.** A blue/green pair would close the gap entirely, and it was
considered and refused: a second backend process splits the rate-limit counters, the match queue and
the live-room registry, and the two processes answer 404 for each other's rooms
(`backend/src/realtimeEngine.js:131`). The app says the same thing from the other side - a production
boot refuses `INSTANCE_COUNT` above 1 (`backend/src/hardening.js:162`) - and a rolling overlap would
double-run the background sweeps as well. Buying a two-second window for writes with a split brain in
the match queue is not a trade worth making at this size.

**What is unverified.** Whether `lb_try_duration` retries against a *single* upstream on the Caddy
version the server pulls, and whether `handle_errors` catches the 503 that `reverse_proxy` writes when
no upstream is healthy, are both behaviour of Caddy rather than of this repo. Neither could be run
here: there is no Docker in the environment this was written in. Grade: **غير متحقق**. Section 7 has
the two commands that settle it on the host, and the failure mode if either is wrong is mild: reads
get a 503 in the same window writes already get, and the deploy is no worse than it is today.

## 4. Rollback: one command, and what it does to work in flight

```
./scripts/rollback.sh root@<SERVER_IP>          # back to PREVIOUS_TAG
./scripts/rollback.sh root@<SERVER_IP> <tag>    # back to a specific tag on the machine
./scripts/rollback.sh root@<SERVER_IP> --list   # what is serving, what the state file says, what is on disk
```

It is a tag switch, not a rebuild: no checkout, no build, no migration.

1. It resolves the tag: the one you named, or `PREVIOUS_TAG` from `deploy/.deploy-state`.
2. It refuses if `huh-backend:<tag>` is not on the machine, and lists what is. A pruned image is not a
   rollback target, and starting a tag that is not there would leave the stack with no backend at all.
3. It drains the running backend exactly as a deploy does: SIGTERM, wait for the exit.
4. It starts `huh-backend:<tag>` with `up -d --no-deps backend`. The migrate service does not run.
5. It waits for `https://<DOMAIN>/ready`, and only then rewrites `.deploy-state` - so `CURRENT_TAG` is
   the tag that is actually serving, and running the same command again goes forward to where you came
   from rather than repeating a no-op.

**What it does to work in flight.** The same thing a restart does, because that is what it is: requests
already accepted finish (the drain); live streams and live calls drop, because the rooms live in the
process that is going away; anyone in the match queue has to tap again, and the hold on their coins is
released by the sweeper. Nothing is charged for a match that never happened.

**What it does not restore.** The schema (migrations only go forward, and the migrator has no down
file), the data the newer version wrote, `deploy/.env` (it lives on the server and survives the
switch), and Firestore (rules and documents are deployed separately). `docs/RUNBOOK.md` section 3 has
the same list in the incident voice, and `docs/BACKUP_AND_RESTORE.md` is the way back if the newer
version wrote something that has to be undone.

**What it is not.** It is not an undo. If the bad deploy corrupted data, rolling the code back stops
the bleeding and leaves the wound.

## 5. Migrations: the order, and what happens when the migration works and the deploy does not

Migrations run in their own service, before the new backend serves, and the backend cannot start until
that service exits 0. The new backend is only started in step 8, after the old one has drained.

**If the migration fails**, nothing is swapped: the old backend is still serving, the schema is where
the last committed migration left it (each file runs in its own transaction), and the script prints the
migration's own output. `scripts/deploy.sh` exits non-zero and does not touch `.deploy-state`.

**If the migration succeeds and the deploy then fails** - the new backend never passes `/ready`, or the
operator's connection drops - the state is this, and it is worth reading twice:

- The schema is **ahead of the running code**. That is usually harmless, because migrations in this
  repo add things; it is not harmless if the migration dropped or renamed a column the old code reads,
  which is why the two are never shipped in one deploy (below).
- The old image is still on disk, and `./scripts/rollback.sh root@<SERVER_IP> <previous-tag>` starts
  it against the newer schema. A checksum recorded for a migration the old image does not carry is not
  an error: the migrator walks its own files, so an older image simply has nothing pending
  (`backend/src/migrator.js:83` is the checksum comparison that refuses an *edited* migration, not an
  extra row).
- Data written by the newer version stays. A rollback is not an undo.

**The rule that keeps rollback available:** ship a destructive migration (drop, rename, narrow a
constraint) in its own deploy, one version *before* the code that stops using the old shape. Then the
version you might have to go back to still understands the schema it finds. A migration and the code
that depends on it in the same commit makes the previous version un-rollbackable by construction, and
no script can fix that.

**The nightly dump is the floor, not the plan.** `deploy/backup.sh` writes a logical dump at 03:15 UTC
and keeps 14 days; restoring it costs every write since the dump, so it is the answer to a corrupted
schema, not to a bad deploy.

## 6. When a step fails, what the script says

| Where it stops | What it prints | What to do |
| --- | --- | --- |
| The tree is dirty | the files, and that the tag would not be the code | commit them, or `HUH_ALLOW_DIRTY=1` if you mean it |
| A value is missing from `deploy/.env` | every missing value in one pass, from `check-env.sh` | fill them, run the deploy again. Nothing was built |
| The Caddyfile does not validate | the first 20 lines of Caddy's own error | fix `deploy/Caddyfile`. Nothing was built or swapped |
| A migration fails | the migration's output and its exit code | fix the migration; the old version is still serving |
| Caddy will not reload | Caddy's log | fix the Caddyfile; nothing was swapped |
| The old backend will not exit within the drain timeout | which request it is still finishing, and `docker kill` | look at it. Nothing was started |
| The new backend never passes `/ready` | `DEPLOY FAILED`, the container's state and restart count, `/live` through the proxy, the last 40 log lines, and the exact rollback command | `./scripts/rollback.sh root@<SERVER_IP> <previous-tag>`, or fix forward. `.deploy-state` was not rewritten, so the rollback target is intact |

The one line worth knowing by heart: **`CONFIG ERROR` in the backend log means a value in
`deploy/.env` is wrong, not the code.** `./deploy/check-env.sh deploy/.env deploy` names it.

## 7. What Sam does, and what is unverified without a host

Nothing in this document needs a decision from Sam. The steps are the two commands at the top, plus
what `docs/DEPLOY_RUNBOOK.md` already asks for (a domain, a VPS, the six values, a moderation
provider).

**غير متحقق - needs a real host.** Everything here was written and proved against stand-ins, because
the environment this was written in has no Docker:

1. `caddy validate` on the real image, which the deploy runs anyway before it swaps anything:
   `ssh root@<SERVER_IP> 'cd /opt/huh/deploy && docker run --rm -v "$PWD/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2-alpine caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile'`
2. That reads really are retried across a swap, and writes really get a 503. Watch it once, from a
   second window, while a deploy runs:
   `while :; do curl -s -o /dev/null -w '%{http_code} ' https://<DOMAIN>/ready; sleep 0.2; done`
   A run that shows `200` throughout is the reads path working; a couple of `503`s at the swap is the
   window; `000` means nothing was listening and the retry did not happen.
3. That the drain really waits: `docker events --filter container=huh-prod-backend` during a deploy
   shows `kill` (the SIGTERM) before `die`, and `die` with exit code 0 rather than 137.
4. That a rollback comes back: `./scripts/rollback.sh root@<SERVER_IP>` after a deploy, then
   `curl -fsS https://<DOMAIN>/health` and check the version.

**مستنتج - read, not run.** The drain's order (read in `backend/src/gracefulShutdown.js`), the
migrator's behaviour on an older image (`backend/src/migrator.js`), and compose's recreate order
(stop, then create, then start) are read out of the code and the compose file rather than observed on
a server.

## 8. The dry run: what was executed, and what it does not prove

`scripts/test/deploy-rollout.test.mjs` runs the real `scripts/deploy.sh` and `scripts/rollback.sh`
against a stand-in for the server: `ssh`, `rsync`, `docker` and `curl` are small node programs on
`PATH` that record what they were asked to do and answer the way the real ones do. Thirteen cases,
run by `node --test "scripts/test/*.test.mjs"` in CI:

- a full deploy builds, migrates **before** the swap, reloads Caddy, drains, starts and records both
  tags, in that order;
- a slow start is waited out rather than failing the deploy;
- a first deploy records no previous tag instead of inventing one;
- `.env` and `.deploy-state` survive the copy;
- a failed migration stops the deploy before anything is swapped and leaves the state file alone;
- an invalid Caddyfile stops the deploy before the build;
- a backend that never becomes ready fails the deploy, names what failed and prints the rollback
  command with the right tag, and does not rewrite the state file;
- a dirty tree is refused;
- a rollback switches tags without building or migrating, drains first, and flips `CURRENT`/`PREVIOUS`
  so it can be reversed;
- a rollback to a tag that is not on the machine stops before stopping anything;
- a rollback with no previous tag lists what is on disk instead of guessing;
- the compose names both images by commit, and every proxy path in the Caddyfile consults `/ready`.

**What this proves:** the order of the steps, what stops the run, what is written, and what is left
alone when a step fails. **What it does not prove:** that Docker, Caddy or the backend behave as the
stand-ins say. That is section 7, and it is the reason the grades are split the way they are.
