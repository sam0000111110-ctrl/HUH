# Who can ban whom, and what a device id is worth

Two trust questions behind the report threshold and the per-device free-coin ceiling. Both answers
are in the code (`backend/src/reportTrust.js`, `backend/src/deviceTrust.js`); this page is the
argument, the limits, and what is left for Sam to decide.

## 1. The automatic ban counts reports from people the account actually met

Ten distinct reporters inside seven days bans an account and marks the devices it has been seen on,
and only a granted appeal lifts it. That number is an abuse signal only if the ten are people the
account actually met: ten accounts made for the purpose cost a few minutes and take a top host's
revenue off the platform.

So a filing now counts toward the threshold only when its reporter is both

- **old enough**: the ledger row for the reporter is at least 24 hours old
  (`REPORT_BAN_MIN_REPORTER_ACCOUNT_AGE_HOURS`, 0 disables this half, clamped at 30 days), and
- **related**: there is a private chat between the two, or a call the server saw both of them in. A
  dialled and never answered call is not a meeting and does not count.

What does not change: **the report is always filed.** A genuine report from a stranger is worth a
moderator's attention, so the row is written, queued and counted against the daily allowance exactly
as before. The row carries `countsTowardBan` and a `trustEvidence` value (`CHAT`, `CALL`,
`NEW_ACCOUNT`, `NO_RELATIONSHIP`, `SYSTEM`, `NO_TARGET`, `SELF_REPORT`) so a moderator reading a
flood can see what it is made of.

Two judgment calls worth naming:

- **Emergency stream stops do not count toward the ban.** A viewer stopping a host's stream is a real
  report and still lands in the queue, but a viewer and a host are not people who have met, and ten
  viewers stopping one host's stream is the same shape of attack as ten accounts reporting the host.
  A moderator still sees every stop.
- **Automated moderation blocks do count.** `system_moderation` saw the content itself; it is the one
  reporter whose word needs no relationship.

Existing rows in `moderation_reports` are backfilled as not counting. They were filed under the old
rule and there is no relationship evidence to re-evaluate them against; a ban already applied stays
applied. Migration `062_report_trust.sql` is the change (061 is the background-job queue from #1116).

One limit, stated plainly: the chat and call records are the server's, but a target who plays along
with the attack (accepts the call, answers the chat) can still be reported by ten accounts it spoke
to. That is a real interaction, and a ban it produces is a moderator's to lift through the appeal.

## 2. A device id is a claim, and it is required where it matters

`x-device-id` cannot be verified by the server: a script sends any value it likes, and a fresh random
value per account makes one phone look like a farm of separate phones. The value is therefore not
treated as proof of anything. It is good for two things:

- **Its absence is a refusal.** Every check that read it used to sit inside `if (deviceId)`, so
  leaving the header off skipped the check instead of failing it. On the routes below a request with
  no id is answered 400 `DEVICE_ID_REQUIRED`, at the request pipeline and again in the handler, and
  the ledger refuses a missing id too (`claimMissionReward` now requires it, as `claimDailyBonus`
  already did).
- **It is recorded**, so a ban can mark the devices an account has been seen on.

Which routes, and why only these:

| Route | Why the id is required there |
|---|---|
| `POST /api/wallet/daily-bonus` | free coins are minted here; the per-device ceiling is the only stop on one phone collecting for many accounts |
| `POST /api/wallet/mission-reward` | the second place free coins are minted, under the same ceiling |

Nothing else is in the set. The shipped client sends the header on these two routes and nowhere else
that reads it (the age submission accepts it but is device-free by design: a birth-date error never
locks a device), so requiring it on another route would answer 400 to the app that is on Play today.
A route joins the set when the app starts sending the header on it.

**The limit, said plainly:** with the claim unverified, a client that invents an id per account still
collects the daily allowance on every account. The per-account ceiling holds; the per-device one does
not. Nothing in the server can fix that, because the server has nothing but the client's word.

### What actually holds: Play Integrity, already wired, off

`APP_CHECK_MONEY_MODE=enforce` (docs/PLAY_INTEGRITY.md) makes every money route - these two among
them - require a verified App Check token from Play Integrity. A script cannot mint one, and the stock
app derives the device value itself from `ANDROID_ID`, so an honest id is the only one it can send.
That is the switch that turns "the device id is a claim" into "the claim costs a Play-certified
device". It is off, and turning it on is Sam's decision.

What it costs:

- **Google Play and Firebase setup, not code**: link the Play Integrity API to the Cloud project,
  set `FIREBASE_PROJECT_NUMBER` on the backend, register the app with Play Integrity in App Check.
  The steps are in docs/PLAY_INTEGRITY.md.
- **Old app versions stop working on money routes.** A build without the `X-Firebase-AppCheck` header
  is refused 401 `APP_CHECK_REQUIRED`, so an update prompt or a minimum version has to be in place
  first. `shadow` mode exists to measure this before it can refuse anyone.
- **A Google outage becomes our outage on those routes**: with `enforce`, a JWKS fetch that cannot
  recover rejects the request (fail closed, keys in hand are served through the backoff).
- **Emulators and debug builds** do not produce a real Play Integrity verdict; the debug provider is
  not a device check.

Recommendation: `shadow` for a few days, watch `money_app_check_rejected_total`, then `enforce`.

## Tests

`backend/test/reportBanTrust.test.js` holds both halves of the report rule: ten unrelated accounts
created today ban nobody and all ten reports are still filed; ten old accounts that never met the
target do not ban either; ten call partners and ten chat partners do. `backend/test/deviceClaim.test.js`
holds the device half: a missing id is refused before the handler runs, the mission reward refuses it
in the store, and - as a test, so nobody reads the ceiling as stronger than it is - a client that
invents an id per account is still served until attestation is on.
