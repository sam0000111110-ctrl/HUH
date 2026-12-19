# Security review 3 — the attacker's chair

Scope: `sam0000111110-ctrl/HUH` at `516fe22` (main, 19 Dec 2026). Read-only review: no code changed,
nothing deployed, no live project touched, no real user data. Findings are ranked by what they cost if
exploited: money, data exposure, account takeover, abuse at scale, then noise.

The first two reviews asked "does this code do what it intends". This one asks "what can I do to this
system that the author did not intend". Every finding below is written as a request or a sequence an
attacker sends, what it gets them, the line that allows it, and the smallest fix. Where the answer
depends on a deployment switch (App Check mode, trust-proxy), the switch is named.

This repository is public. Everything here is readable by anyone who looks, which is why F1 and F2
matter more than their request count suggests.

---

## الملخص العربي (اقرأ ده الأول)

المراجعة دي من زاوية المهاجم مش المطوّر: كل بند مكتوب كطلب أو خطوات بيعملها واحد عايز يضرّ.
الترتيب حسب الخسارة لو حصل استغلال.

| # | الثغرة | الخطورة | الخسارة |
|---|--------|---------|---------|
| F1 | أي حساب يتحظر نهائياً بـ 10 بلاغات من 10 حسابات جديدة، بدون أي شرط تفاعل بين المُبلِّغ والهدف | عالية | إيقاف حساب أي مستخدم (ومضيف مشهور = خسارة دخل) + حظر جهازه |
| F2 | حظر الجهاز وحد النقاط المجانية لكل جهاز معتمدين على ترويسة `x-device-id` اختيارية يكتبها العميل | عالية | التحايل على الحظر بجهاز واحد + مزارع حسابات لمباريات فيديو مجانية على فاتورة LiveKit |
| F3 | اسم المضيف في البث بيتاخد من جسم الطلب، واسم العرض نفسه قابل للتغيير | متوسطة‑عالية | انتحال هوية مضيف مشهور وتحويل هداياه للمهاجم |
| F4 | اسم العرض مفتوح الطول عند التعديل وفي رسائل البث | متوسطة | اسم ~1 ميجا يتعرض في شاشة كل مشاهد → تعطيل/تجميد التطبيق |
| F5 | `translatedText` أي طرف في المحادثة يقدر يكتبه | متوسطة | المستلم يعيد كتابة ترجمة رسالة المرسل (تشويه موثّق بسكرين شوت) |
| F6 | كتابات Firestore من العميل بلا حدود، و App Check مطفأ افتراضياً | متوسطة | تكلفة (كتابات/تخزين) وإغراق محادثة أي مستخدم |
| F7 | إنشاء مستند مكالمة غير محدود من العميل | متوسطة‑منخفضة | رنّ متواصل على أي مستخدم بدون أي تدخل من الخادم |
| F8 | `/api/chat/media-url` يرفض كل طلب لأن مستند المحادثة الأب لا يكتبه أحد | منخفضة | مسار ميت — أول عميل يستخدمه تفشل عنده كل صور المحادثة |
| F9 | `users/{uid}/badges` و`activity` قابلة للكتابة من صاحب الحساب | منخفضة | مش مستغلة اليوم؛ أول شاشة تقرأها من Firestore هتثق بشارة مزوّرة |
| F10 | حدود المعدل على IP، والـ IP نفسه جاي من ترويسة | منخفضة (تعتمد على النشر) | لو منفذ الخادم اتفتح مباشرة، حد المعدل يتلغي بترويسة XFF |

أهم تلاتة بالتفصيل:

**F1 — الحظر بالبلاغات:** أي حد يعمل 10 حسابات Google (التسجيل في التطبيق بـ Google Sign-In بس،
مفيش رقم موبايل) ويبعت من كل حساب `POST /api/reports` على نفس الهدف. البلاغ مش لازم يكون فيه محادثة
ولا رسالة ولا أي تعامل سابق مع الهدف. عند البلاغ العاشر الحساب يتحظر نهائياً وكل أجهزته تتحظر،
والرجوع بطلب مراجعة بس. يعني أي منافس يقدر يوقف مضيف شغّال بـ 10 حسابات.

**F2 — حظر الجهاز:** الفحص كله جوه `if (requestDeviceId)`. عميل معدّل يبعت الطلب من غير الترويسة
خلاص، فالحظر على الجهاز مش موجود بالنسبة له. ونفس الترويسة هي اللي بيتبني عليها حد النقاط المجانية
لكل جهاز: تغييرها كل مرة بيلغي الحد، فيقدر يشغّل حسابات كتير على موبايل واحد، وكل حساب ياخد
نقاطه المجانية ويصرفها على مباريات فيديو (3 نقاط للمباراة) — كل مباراة غرفة LiveKit بتتحسب على صاحب
المنصة.

**F3 — انتحال اسم المضيف:** `POST /api/streams` بياخد `hostName` من جسم الطلب. أي حد يفتح بث باسم
مضيف مشهور، والمشاهدين يبعتوا هدايا للغرفة، والحصة تروح للمهاجم لأن `hostUid` هو حسابه. نفس المشكلة
في اسم العرض الشخصي: بيتغير بحرية، وهو اللي بيظهر في شات البث وشاشة المكالمة وسطر الهدية.

**مشاكل محلها إعدادات عندك مش كود:** `APP_CHECK_MODE` و`APP_CHECK_MONEY_MODE` (افتراضياً off)،
و`TRUST_PROXY` (لازم البروكسي يكتب الهيدر مش يمرّره زي ما هو). التفاصيل في آخر الملف.

---

## Severity scale

| Level | Meaning |
| --- | --- |
| High | A working attack that stops a chosen account, moves money, or costs real provider money at scale, using only what any signed-in user has. |
| Medium | A working attack with a bounded gain: integrity of what users see, cost, or a control that can be switched off by the client. |
| Low | Reachable but needs a precondition (a setting, a future client), or the gain is noise. |

---

## F1 — Ten throwaway accounts can permanently ban anyone (High)

**Attack**

1. Create ten Google accounts. Google Sign-In is the app's only sign-in, so no phone number is needed.
2. From each, `POST /api/reports` with `{"reportType":"USER_PROFILE","targetUserId":"<victim>","reason":"..."}`.
   No `chatId`, no `messageId`, no prior interaction with the victim is required.
3. The tenth report applies the threshold ban: the account becomes `BANNED` and every device hash
   recorded for it is banned too. Nothing lifts it but an admin-granted appeal.

**What the attacker gains**

Permanent denial of service on a chosen account, aimed at whoever is worth removing: a top host (the
revenue engine), a moderator's favourite, a competitor's page. The victim loses the account and the
phone it runs on until a human reviews an appeal. Cost to the attacker: ten accounts and ten requests.

**Why the code allows it**

`targetUserId` is taken from the body and never checked for existence, self-reference, or any
relationship with the reporter (`targetUserId` at `backend/src/routes/moderation.js:123`), and the
report is written straight into the queue (`createModerationReport` at
`backend/src/routes/moderation.js:121`). The threshold counts distinct reporters only
(`distinctReporters` at `backend/src/ledger/ledgerRules.js:486`) and fires inside the report write
(`countDistinctReportersAgainst` at `backend/src/ledger/postgresLedgerStore.js:5450`, then
`AUTO_REPORT_THRESHOLD` at `backend/src/ledger/postgresLedgerStore.js:5457` and the device rows at
`backend/src/ledger/postgresLedgerStore.js:5467`). Every reporter counts the same whether it is a
three-year host or an account created ninety seconds ago.

The same `reports` collection is also client-writable, so a modified client can file report documents
directly (`reporterId` at `firestore.rules:750`). Those do not reach the Postgres threshold, but they
do fill the collection and any future reader.

**Smallest fix**

Count a report toward the threshold only when the reporter is more than a few days old **and** has a
real relationship with the target: an accepted friendship, a completed match, a call, or a message
from the reporter in the target's chat. One extra join in the count, and everything else about the
queue stays as it is. Reports that fail the test are still filed and still visible to moderators; they
just do not ban anyone by themselves. If Sam wants the automatic ban to stay absolute, the second
cheapest option is to make it a suspension with a review ticket instead of a ban with a device lock.

**Depends on:** nothing. This works on the shipped code.

---

## F2 — The device lock and the per-device coin ceiling are client claims (High)

**Attack A — the device ban does not exist for a client that omits one header**

After a device ban, sign in with a new account and send no `x-device-id` header at all. The whole
device block sits inside `if (requestDeviceId)` (`requestDeviceId` at `backend/src/server.js:1294`),
and the ban check only runs there (`isDeviceBanned` at `backend/src/server.js:1303`). The stock app
always sends the header, so the control stops the stock app and nothing else.

**Attack B — the per-device free-coin ceiling**

One phone, N accounts. For each account, `POST /api/wallet/daily-bonus` with a fresh
`x-device-id: <random 64 hex>`. The only check on the value is its shape, by a pattern that asks for
sixteen to a hundred and twenty-eight hex characters (`DEVICE_ID_PATTERN` at
`backend/src/routes/wallet.js:23`). The value is then hashed exactly as sent
(`recordDeviceForUser` at `backend/src/ledger/postgresLedgerStore.js:5421`). The per-device day row therefore never collides
(`daily_device_claims` at `backend/src/ledger/postgresLedgerStore.js:2896`), so the device ceiling
never fires (`DAILY_BONUS_DEVICE_COOLDOWN` at `backend/src/ledger/postgresLedgerStore.js:2903`). Each
account still gets its own daily bonus and its own mission rewards.

**What the attacker gains**

Free coins that buy things the platform pays real money for: a video match costs 3 coins and opens a
LiveKit room billed to Sam. A hundred accounts at roughly 25 free coins a day is about 800 video
matches a month of provider time, plus boosted listings and a gift feed, host earnings counters and
leaderboard positions that no longer mean what they say. The coins are not withdrawable, so this is
not cash out; it is provider cost and a broken economy signal.

**Smallest fix**

Two steps, in order. First, make the header required on the routes whose ceiling depends on it
(`/api/wallet/daily-bonus`, `/api/wallet/mission-reward`) instead of optional, so an honest client
cannot silently skip the check. That does not stop a modified client, so the real fix is the second
step: bind the device to something the client cannot mint. Play Integrity App Check on the money
routes (`APP_CHECK_MONEY_MODE=enforce`) at least proves the request came from our signed build on a
Play-certified device, and the device id can then be bound to that attestation rather than to a random
string. Until that is on, the device ceiling is advisory and should be described that way in
`docs/`.

**Depends on:** `APP_CHECK_MODE` and `APP_CHECK_MONEY_MODE`, both off by default
(`APP_CHECK_MODES.OFF` at `backend/src/appCheck.js:42`). When the mode is off the verification block
is skipped entirely (`appCheck` at `backend/src/server.js:1076`).

---

## F3 — A live stream's host name comes from the request body (Medium-High)

**Attack**

`POST /api/streams` with `{"hostName":"<the exact display name of a popular host>","title":"..."}`.
The live list shows the attacker's room under the victim's name. Viewers who came for that host send
gifts; the gift is attributed to `hostUid`, which is the attacker's authenticated uid, so the host
share lands in the attacker's wallet.

The same name is used everywhere the app asks a user to decide who to trust: stream chat messages must
carry the sender's profile name (`streamSenderNameIsOwn` at `firestore.rules:710`), gift lines are
written with it (`trustedDisplayNameFor` at `backend/src/routes/wallet.js:167`), and the incoming-call
screen renders the caller's name. The profile name itself is freely editable (`'displayName'` at
`firestore.rules:279`), so the stock app can impersonate too: rename yourself, then post or ring.

**What the attacker gains**

Revenue diverted from a specific host, and a phishing surface ("send me 500 coins") that arrives from
a name the victim's audience already trusts. The codebase already treats this as a rule elsewhere: a
call's `callerName` is read from the account, never from the body, with the reason written next to it
(`callerName` at `backend/src/routes/calls.js:79`).

**Smallest fix**

Drop `body.hostName` and use the account's own display name (`hostName` at
`backend/src/routes/streams.js:32`), exactly as the call route does. That closes the gift diversion.
For the profile-name impersonation, the cheap mitigation is to show a short uid-derived handle next to
the name in the live list, the call screen and the gift line, and to rate-limit display-name changes;
a name that can be anything and changes freely is not an identity.

**Depends on:** nothing.

---

## F4 — Display name is unbounded on update and in stream messages (Medium)

**Attack**

Update your own profile document with a `displayName` close to the 1 MB document limit, then post one
stream chat message. The create rule bounds the name to 1–80 characters
(`data.displayName.size() <= 80` at `firestore.rules:220`), but the update path only checks which
fields changed (`clientWritableProfileFields` at `firestore.rules:298`) and never their size. The
stream-message rule requires the message's name to equal the profile's but does not bound it
(`streamSenderNameIsOwn` at `firestore.rules:710`).

**What the attacker gains**

Every viewer of that room renders a ~1 MB string in the chat list, and the host's moderation view does
too. Repeatable from one account, free, and it survives until someone deletes the message. (Push is
safe: the payload truncates the name at 80, `sender_name` at `backend/src/pushService.js:632`.)

**Smallest fix**

Add the same 1–80 bound to the update allowlist, and `senderName.size() <= 80` to the stream message
rule. Two lines in `firestore.rules`.

**Depends on:** nothing.

---

## F5 — Either participant can rewrite the translation of the other's message (Medium)

**Attack**

As the recipient of a message, update the message document with `{"translatedText": "..."}`. The
update rule lets either participant change exactly that field and nothing else
(`translatedText` at `firestore.rules:510`), and the app renders it as the translation of the sender's
text (`translatedText` at `app/src/main/java/com/example/data/remote/FirestoreChatService.kt:278`).

**What the attacker gains**

A screenshot-ready misquote: the sender's bubble shows a translation they never sent. Useful to get
someone banned, to fabricate a scam offer "in their own words", or to poison a support dispute. It
does not touch the original text, so the fraud depends on the reader trusting the translation line,
which is exactly what the feature asks them to do.

**Smallest fix**

Require the writer to be the sender on that update. The server-side translation path uses the Admin
SDK and bypasses rules, so nothing legitimate breaks.

**Depends on:** nothing.

---

## F6 — Unlimited client writes to Firestore, with App Check off by default (Medium)

**Attack**

With any valid token, write straight to Firestore in a loop: 2,000-character messages into a chat
(`isAuthenticated` at `firestore.rules:439`), `protected` documents whose `mediaUri` may be 900,000
characters each (`mediaUri` at `firestore.rules:559`), stream chat lines, call documents. None of this
passes through the backend's per-user limiter or the money limiter, because those live in the API
process, not in the database.

**What the attacker gains**

Cost (writes, storage, egress) and noise: a single account can fill a victim's chat thread and make
every open listener on that thread churn. It is not a data breach; it is a bill and an annoyance, and
the bill scales with how long nobody notices.

**Smallest fix**

Enforce App Check for Firestore and Storage in the Firebase console (a console setting, not a rules
change), so only requests from the signed build with a Play Integrity token can write. Then cap what
a single document may carry: a 900 KB `mediaUri` only exists to hold a data URL, and a data URL is
never a deliverable paid image, so a much smaller bound costs nothing real.

**Depends on:** `APP_CHECK_MODE` and the console enforcement switch.

---

## F7 — Unlimited call invitations, no backend involvement (Medium-Low)

**Attack**

Create `calls/{id}` documents directly for any existing uid
(`calleeId` at `firestore.rules:639`). Nothing rate-limits document creation, and the callee's app
listens on that collection (`calls` at
`app/src/main/java/com/example/calls/FirestoreCallSignalingService.kt:122`), so the incoming-call
screen rings. Accepting then fails, because the call engine has no such call.

**What the attacker gains**

Ring spam against a chosen user: battery, interruption, and a stream of "missed call" notifications
that are all fake. One account, no cost, no server-side counter to hit.

**Smallest fix**

Move the invitation behind the engine that already owns call state, or require the document id to be
a server-minted one (`call_<uuid>`, `roomName` at `backend/src/callEngine.js:893` is derived from it),
or add a per-uid daily counter the rule can compare. The first option is the honest one: a call
invitation is a server fact, and today it is a client write.

**Depends on:** nothing.

---

## F8 — `/api/chat/media-url` refuses every request it will ever receive (Low, latent)

**Attack**

None: the route is already dead. It refuses unless a `private_chats/{chatId}` document exists with
exactly two participants (`private_chats` at `backend/src/chatMediaAccess.js:63`). A document with no
readable participant list is refused (`participants` at `backend/src/chatMediaAccess.js:70`). No rule
lets a client create that
document — the only `private_chats` match is the messages subcollection (`private_chats` at
`firestore.rules:436`) — and nothing in `backend/src` or `app/` writes it.

**What the attacker gains**

Nothing today. The app never calls the route, so images still load through the storage download URLs
the message documents carry. The cost is the next person: a client that adopts the route (or a
"fix" that starts using it) gets a feature that refuses 100% of requests, and the failure looks like a
permissions bug rather than a missing document.

**Smallest fix**

Either write the parent document when a chat is first used (one `set` in the send path), or derive
membership from the message document's own participants and drop the parent read. Then either wire the
route into the app or delete it; a route nothing calls is untested surface.

**Depends on:** nothing.

---

## F9 — Owner-writable subcollections that nothing reads yet (Low)

**Attack**

Write your own badge document under a user (`badges` at `firestore.rules:351`). The same is true of
the activity subcollection (`activity` at `firestore.rules:356`).

**What the attacker gains**

Nothing today: the app reads badges from `/api/badges/*`, and activity has no reader. This is a
loaded gun rather than a wound: the first screen that renders a badge or a presence dot from Firestore
inherits a value its owner chose.

**Smallest fix**

`allow write: if isStaff()` on both, matching how `friends` is already handled.

**Depends on:** nothing.

---

## F10 — Rate limits key on an address the client can supply (Low, deployment-dependent)

**Attack**

Connect directly to the backend port and send `X-Forwarded-For: <random>` on every request. With
`TRUST_PROXY=true` the address is read from the header (`getClientIp` at `backend/src/hardening.js:27`)
and becomes the rate-limit key (`authedIpLimiter` at `backend/src/server.js:1065`), so a fresh value
per request is a fresh budget.

**What the attacker gains**

Nothing on the shipped deployment: only Caddy publishes a port (`80:80` at
`deploy/docker-compose.prod.yml:138`), it appends the real client address, and one hop from the right
is that appended address. The finding is a property of the configuration, not the code: publish 8080
for a debugging session, or put the backend behind a proxy that forwards the client's header without
appending, and the per-IP limiter stops meaning anything. The per-user limiter and the money limiter
still hold, which is why this is Low.

**Smallest fix**

Keep the backend port unpublished and say so in `docs/DEPLOY_RUNBOOK.md`; treat `TRUST_PROXY=true` as
valid only behind a proxy that overwrites the header. The single-instance guard is already right
(`INSTANCE_COUNT` at `backend/src/hardening.js:162`).

**Depends on:** the deployment topology.

---

## What I tried and could not break

Each of these was attempted from the attacker's side and held. Listed so the next review does not
re-spend the effort, and so "not found" is a claim with a scope.

- **Reading a paid image before paying.** The paid object has no client read (`paid_media` at
  `storage.rules:66`), the payload document is sender-only (`senderId` at `firestore.rules:518`), a
  message may not carry `mediaUri` (`mediaUri` at `firestore.rules:493`), and the unlock route
  recomputes the chat id from the caller and the seller (`expectedChatId` at
  `backend/src/routes/wallet.js:497`). A Firebase download token would bypass rules, but the buyer
  never receives one.
- **Forging a gift price, a balance, or a role.** Prices come from the server catalog and a body price
  that disagrees is refused (`_resolveGiftForPriceTx` at
  `backend/src/ledger/postgresLedgerStore.js:522`); the seven money fields are refused on the profile
  (`profileHasNoMoneyFields` at `firestore.rules:196`); staff is a role claim, not a document field
  (`isStaff` at `firestore.rules:177`), and the API takes the role from the ledger row
  (`resolvedAdminRole` at `backend/src/server.js:1335`), not from the token.
- **Replaying a Google Play purchase.** The token is recorded once and bound to `sha256(uid)`
  (`expectedObfuscatedAccountId` at `backend/src/routes/billing.js:66`, compared against the receipt at
  `obfuscatedExternalAccountId` at `backend/src/playBillingVerifier.js:214`).
- **Forging or replaying a LiveKit webhook.** The signature is HS256 over the raw body with the API
  secret plus a body hash, and the token must carry a numeric expiry so a captured header is not
  replayable for the life of the secret - all of it inside `verifyLivekitWebhook`
  (`backend/src/livekitJwt.js:47-94`). Inside the five-minute window a replay only re-ends a room that
  is already ended.
- **Joining a call room you were not invited to.** Room names are server-generated UUIDs
  (`roomName` at `backend/src/callEngine.js:893`) and every token is minted for the caller's own
  identity after a participant check (`FORBIDDEN_PARTICIPANT` at `backend/src/routes/calls.js:40`).
  A client-written Firestore call document buys no token.
- **The admin key path.** Refused in production unless explicitly enabled, timing-safe compare, IP
  allowlist, named actor required (`ADMIN_KEY_DISABLED_IN_PRODUCTION` at
  `backend/src/authMiddleware.js:502`).
- **SQL injection.** Every statement is parameterised; the only interpolated identifiers are fixed
  strings from allowlists (`moderation_reports` at `backend/src/ledger/postgresLedgerStore.js:5713`).
- **Double-refunding a paid image.** The refund is capped at the unrefunded part with one key per
  purchase (`requestPaidMediaRefund` at `backend/src/ledger/postgresLedgerStore.js:6643`).
- **Secrets in git history.** No private keys or service-account JSON in 1,110 commits, and CI runs
  gitleaks on every push (`gitleaks` at `.github/workflows/ci.yml:430`). The repo is public, so this
  matters more than usual.
- **A fork PR stealing CI secrets.** No `pull_request_target` or `workflow_run` trigger, top-level
  `permissions: contents: read`, actions pinned by SHA. Nothing to exploit.

Out of reach by design, and not counted as findings: an attacker who already has database access or
the service-account key can do anything, and nothing in this review is about that.

---

## The switches that change these answers

| Setting | Where | What it decides |
| --- | --- | --- |
| `APP_CHECK_MODE` | `off` by default | Whether the server verifies the app's attestation at all. `shadow` records, `enforce` refuses. F2, F6. |
| `APP_CHECK_MONEY_MODE` | `off` by default | Same, for the money routes only. The cheapest ramp: `enforce` here first. F2. |
| `TRUST_PROXY` / `TRUST_PROXY_HOPS` | `true` / `1` in the prod compose | Whether the client address comes from `X-Forwarded-For`. Correct behind Caddy, wrong if the port is exposed. F10. |
| `AUTH_REVOKE_ON_LOGOUT` | off | Turning it on before the build that calls `/api/auth/logout` is in users' hands signs nobody out; turning it on is otherwise safe. |
| `PAYOUT_DESTINATION_TWO_PERSON` | off | Two-person rule for payout destinations. Needs a second admin to exist first. |
| `ALLOW_MISSING_OBFUSCATED_ACCOUNT_ID` | off, and refused in production by the env validator | Would let any valid receipt be credited to any account. Keep it off. |
| `MODERATION_PROVIDER` / provider keys | unset | Without a key, image samples come back CLEAN and the paid-media gate cannot say no. The env validator refuses production without a key or an explicit `heuristic_local`. |

---

## Method and what this review does not prove

Read in full: `firestore.rules`, `storage.rules`, `authMiddleware.js`, `appCheck.js`, `hardening.js`,
`chatMediaAccess.js`, the route modules (`calls`, `wallet`, `billing`, `transfers`, `moderation`,
`push`, `streams`, `match`, `auth`, `webhooks`, `adminRoutes`, `adminPermissions`), the payout, gift,
hold/capture, refund and daily/mission paths in the Postgres ledger, the LiveKit token and webhook
code, and the CI workflows. Targeted reads of the app's Firestore writers where a rule's shape depends
on what the client actually writes.

Not done: nothing was executed against a running system. No emulator run of the rules, no device, no
staging deploy, no fuzzing. The Firestore rules were read as an enumeration of match blocks, not
exercised; a rules unit test that tries each of F4, F5, F7 and F9 as a client would turn them from
read findings into proven ones. `ledgerStore.js` and `postgresLedgerStore.js` were read around the
money paths rather than line by line, so a defect inside an untouched branch would not appear here.

The pattern this review did not find is the one the ten-pass audit did: a feature that is wired to the
wrong collection. F8 is the only trace of it here, and it was found by asking which document the code
reads and then grepping for who writes it.
