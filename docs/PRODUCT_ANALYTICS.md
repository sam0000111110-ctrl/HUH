# Product analytics

Status: **built, shipped dark, and declared in the legal pages on 19 December 2026.** Written 19
December 2026 against `main` at `7f6d3779`, in answer to item 5 of
`docs/VETERAN_PRACTICES_AUDIT.md`. Nothing in this document turns the feature on. Section 7 records
what was written into `docs/legal/privacy-policy.md` and `docs/legal/data-safety-answer-sheet.md`,
section 9 records who wrote it and on whose instruction, and section 10 is the Arabic instruction
sheet for the Play Console.

The privacy-policy wording and the Data safety rows were written by Instinct on Sam's instruction on
19 December 2026 - "why should I look at it, you write it correctly and matching the project and
protecting me legally". They are a good-faith technical disclosure grounded in the code, the
manifest and the providers' own published descriptions, and they are not legal advice.

## The sentence that matters most

**With `PRODUCT_ANALYTICS_ENABLED` off, the app collects nothing.** Turning the flag on used to be
the step that made the app collect data it had told Google and its users it did not collect. That
is no longer true, because the two disclosures are now written: the privacy policy says the app has
usage analytics and that it is off until it is switched on for the release, and the Play Data safety
sheet declares the three deltas (approximate location, app interactions, Analytics on the Device or
other IDs row) before the flag can be flipped. The order still matters: the flag is a server
setting that can be turned on without a new build, so the form must be submitted before it is turned
on. Whoever turns the flag on owns checking that those two are live.

## 1. What was built, in one paragraph

A small, closed event vocabulary on the client, mapped by a pure function into what Google Analytics
for Firebase receives, behind a flag that is off, with a switch the user controls. The backend writes
two product events of its own, as structured log lines, for the facts a client cannot report honestly.
There is no dashboard yet: the client events go to Firebase Analytics, and the server events are log
lines that become countable when logs are shipped (`docs/VETERAN_PRACTICES_AUDIT.md` section 7).

Where it lives:

| Piece | File | What it decides |
|---|---|---|
| The events | `app/src/main/java/com/example/analytics/AnalyticsEvent.kt` | what the app can say happened |
| The vocabulary | `app/src/main/java/com/example/analytics/AnalyticsVocabulary.kt` | which name and which parameters each event may carry, and nothing else |
| The mapping | `app/src/main/java/com/example/analytics/AnalyticsEventMapper.kt` | event to Firebase name and bundle, with the no-PII backstop |
| The buckets | `app/src/main/java/com/example/analytics/AnalyticsBuckets.kt` | durations and coin amounts folded before they leave |
| The sink | `app/src/main/java/com/example/analytics/AnalyticsSink.kt` | Firebase, and only Firebase |
| The gate | `app/src/main/java/com/example/analytics/AnalyticsGate.kt` | the two answers that turn it on |
| The switch | `app/src/main/java/com/example/analytics/ProductAnalytics.kt` | the single place a call site talks to |
| The server events | `backend/src/productAnalytics.js` | the two events the client cannot report |
| The user's control | `UserProfileSettingsCards.kt`, `PrivacySettingsCard` | the switch in privacy settings |

## 2. The events, and the question each one answers

Eleven client events. An event that does not answer one of these questions does not exist, and the
list of questions that stay unanswerable is in section 3 rather than hidden.

| Event | Where it is emitted | The question it answers | Parameters |
|---|---|---|---|
| `app_open` | `HuhApplication.onCreate` | how many people opened the app, and how many came back on day 1 and day 7 | none |
| `signup_completed` | the sign-in answer, when the ledger says it created the account | how many people who opened the app became accounts | none |
| `match_started` | when the server found a partner and charged for the match | how many people who opened the app got into a random match, and which kind | `chat_type` |
| `call_started` | when the server accepted a call, outgoing or answered | how many people who opened the app started a call | `video`, `direction` |
| `call_ended` | when the call record is finalised | how calls end, and how long they last | `video`, `outcome`, `end_reason`, `duration_bucket` |
| `stream_started` | when this device's broadcast is created | how many people broadcast, against how many watch | none |
| `stream_ended` | when the host closes the broadcast | how long broadcasts last | `duration_bucket` |
| `gift_sent` | when a gift was charged and sent | whether gifts are used at all, at what size, and how often a send is retried | `gift_id`, `value_bucket`, `duplicate` |
| `coin_pack_purchase_started` | when the Play sheet is opened for a pack | which pack people try to buy | `pack_id`, `price_micros`, `currency` |
| `coin_pack_purchase_completed` | when the server verified and credited | which pack actually converts, and at what size | `pack_id`, `coins_bucket`, `already_credited` |
| `paid_media_purchased` | when a paid stage was charged and delivered | whether paid media converts, and at which stage people stop | `stage`, `stages_charged`, `coins_bucket` |

Two server events, in `backend/src/productAnalytics.js`:

| Event | Where it is emitted | The question it answers | Parameters |
|---|---|---|---|
| `purchase_verified` | `POST /api/billing/verify-play-purchase`, after the ledger credits | how much money came in, counted without depending on the client's analytics being on | `product_id`, `coins_bucket` |
| `payout_reviewed` | `POST /api/admin/payouts/:id/review` | how many payouts are approved, paid and refused, at what size | `decision`, `amount_bucket` |

The pack-conversion question is answered twice on purpose and the two answers are not the same
number: the client event counts the funnel step (someone reached the end of a purchase), and the
server event counts the sale. When the client's analytics is off, only the second exists. Use the
server line for revenue and the client event for the funnel.

Retention comes from Firebase's own reports, keyed on the app-instance id, plus `app_open` as a
fallback denominator. The SDK's automatic events (`first_open`, `session_start`, `in_app_purchase`)
will also appear once collection is on; they are not in this vocabulary because the SDK emits them
and re-emitting them by hand would double-count.

## 3. What stays unanswerable, on purpose

- **Which screen a person was on.** There is no screen tracking. It would answer "where do people
  drop off", and it would also be the largest volume of events for the least decision: this product
  has one main loop and the funnel events above already say where it breaks.
- **Anything about one named person.** No user id is ever attached to an event, so there is no
  per-user journey. That is deliberate: an event stream tied to an account is a profile of a person,
  and this is not what the pricing questions need.
- **Revenue in money.** The client sends the price Play showed, and the server line sends a pack id;
  the amount actually collected is in the ledger and Google Play, which are the records for money.
  Do not add up `price_micros` and call it revenue.
- **Why someone left.** Nothing here is a survey or a cancellation reason.
- **Anything about the other person in a call or a match.** Both sides report their own device only.
  A call that is never answered produces one `call_started` and one `call_ended(missed)` on the
  caller's device and nothing on the callee's.
- **The VIP subscription.** It is not a coin pack and it was left out rather than guessed at. If the
  subscription needs the same funnel, it needs its own event and its own row here.

## 4. The no-PII rule, for whoever adds the next event

**No event may carry a name, a phone number, an email address, a message body, a stream title, a
media URL, a gift's display name, a free-text field of any kind, or an account identifier.** User
identity exists only as Firebase's own app-instance id, which the SDK assigns and which is not
linked to an account.

The rule is enforced in three places, and the third one is the one that holds when someone is in a
hurry:

1. The event class has no field that could carry free text - ids, counts, booleans and durations only.
2. `AnalyticsVocabulary` lists, per event, the exact parameters it may carry. A parameter not on that
   row is dropped.
3. `AnalyticsEventMapper.sanitize` drops any string value that is not `[A-Za-z0-9_]{1,40}`. A name
   with a space, an email with an at sign, a phone number with a plus, Arabic text and anything over
   40 characters all fail it. `AnalyticsEventMapperTest` proves each of those.

What would break it: calling `setUserId` on the Firebase analytics instance (never do it - the uid
belongs in Crashlytics, not here); passing a `GiftItem.name` or a `LiveStreamRoom.title` because the
id was not handy; adding a "search term" or "report reason" event; putting a `chat_id` or `friend_id`
on an event; or adding a parameter to the vocabulary without adding it to this table. The test
`the parameters the mapper can emit are exactly the documented ones` fails when the vocabulary and
the mapper disagree, which is the closest this repository can get to a gate on the rule itself.

## 5. The flag, and the switch

`PRODUCT_ANALYTICS_ENABLED` (backend, default false) is published to the app as
`productAnalyticsEnabled` on `/api/config/flags` and on every answer that carries the flag set. The
app remembers the last answer, because a launch happens before any network call.

Four things must all hold for an event to leave the device, and every one of them defaults to off:
the manifest disables collection for the SDK itself (`firebase_analytics_collection_enabled` is
false), the remembered server answer reads as off, `ProductAnalytics` starts disabled, and only a
server that says yes turns it on. With the flag off, `ProductAnalytics.track` returns before the
mapper runs and before the sink is touched; `AnalyticsGateTest.flagOffSendsNothing` counts that.

**The person's switch.** Privacy settings has "Share usage data to help improve the app". It is on
by default when the feature is available, and off means nothing is sent whatever the server says.
It is applied immediately - `setOptOut` recomputes and switches the SDK off in the same call - and it
is remembered on the device.

This is the owner's decision of 19 December 2026 (recorded by the main agent): default sharing, with
the in-app opt-out. **The one-word reversal is "make it opt-in instead"**, which is the default of
that one preference and nothing else.

**What the switch does not do, stated so nobody reads it as more than it is:**

- It stops events from that moment on. **It does not delete anything already sent.** There is no
  per-device delete in Firebase Analytics, and this code cannot offer one.
- It does not stop the backend's own operational metrics - request counts, latency, error rates,
  money reconciliation - which are not product analytics and are not about a person.
- It does not affect the server-side product events (`purchase_verified`, `payout_reviewed`), which
  carry no account identifier at all: they are counts, not records about the person who opted out.
- It does not stop Crashlytics, which is a separate switch and a separate disclosure.

## 6. What is verified, and what is not

| Claim | Grade | Basis |
|---|---|---|
| The mapping sends the documented name and parameters for every event | متحقق | `AnalyticsEventMapperTest`, run in CI (this repository cannot run it without an Android SDK) |
| A value that is not a token is dropped, and an unknown event name is refused | متحقق | `AnalyticsEventMapperTest`, the sanitize cases |
| The vocabulary and the mapper cannot drift apart | متحقق | `AnalyticsEventMapperTest`, `the parameters the mapper can emit are exactly the documented ones` |
| With the flag off, no event reaches the sink, and the SDK is switched off explicitly at launch | متحقق | `AnalyticsGateTest` |
| The person's opt-out takes effect in the same call and survives a relaunch | متحقق | `AnalyticsGateTest` |
| The server writes no line with the flag off, and drops fields that are not on the event row | متحقق | `backend/test/productAnalytics.test.js`, `node --test`, 10/10 pass |
| The backend publishes the flag, default false, on `/api/config/flags` | متحقق | `backend/test/ledgerAndBilling.test.js`, the flags default test |
| The ledger reports `created` on the first sign-in only | مستنتج | the code path in `_ensureUserSync`; the suite is green, but no test asserts the `created` value on a first and a second sync |
| No event actually arrives in a Firebase dashboard | غير متحقق | needs a real build against project `huh-2026` and the Analytics console; nothing here has been run on a device |
| The SDK sends nothing at the network level with collection disabled | غير متحقق | needs a device and a proxy; the manifest key is Google's documented switch, and the code sets the same flag explicitly, but neither was observed on a device |
| The merged manifest no longer carries `com.google.android.gms.permission.AD_ID` | غير متحقق | needs `:app:processReleaseManifest` and a look at the merged file; CI builds it, this environment cannot |
| The settings switch is reachable and reads correctly on a device | غير متحقق | a Compose change with no screenshot and no device run |

## 7. The compliance delta: what was written, and where

**Applied on 19 December 2026**, by Instinct on Sam's instruction (section 9). The sentences and rows
are in `docs/legal/privacy-policy.md` (the new `### Usage analytics` subsection and the usage-events
row in section 2, the processor row in section 5, the retention row in section 7, and the switch in
section 9) and in `docs/legal/data-safety-answer-sheet.md` (the Location and App interactions rows,
the Analytics purpose on Device or other IDs, the row in section 4 that explains why they are entered
before the flag is flipped, and the corrected do-not-declare list in section 6). This section keeps
the reasoning and marks where the applied wording differs from the first draft.

### 7.1 Privacy policy: the sentence that was false

Section 2 used to say, in the paragraph about what the app does not collect:

> We do **not** collect or use your precise or approximate location, and we do not work out where you
> are from your IP address. ... We do not use an advertising identifier, and the app has no
> advertising or analytics software other than crash reporting.

Three things in that paragraph stop being true when the flag is on: the app now has analytics
software; Google derives a coarse location from the masked IP address; and if ad-ID collection were
not disabled, the app would use an advertising identifier.

**Applied differently from the draft below.** The policy keeps the app's precise-location promise and
adds the two narrow truths: the app never asks the device for a location, our servers use the IP only
for rate limiting and access logs, and the only rough location is the one Google derives from a
masked IP while analytics is on. It also says the advertising identifier is not used and names both
of the things that make that true. The draft that follows is kept as the record of what was proposed;
the published wording is `privacy-policy.md` section 2.

> We do **not** collect or use your precise location, and the app never asks your device for a
> location. When usage analytics is turned on (see below), Google Analytics for Firebase derives a
> coarse location - a country or a city, never a precise position - from a masked IP address, and we
> see it only as an aggregate. We do not use an advertising identifier. We do not collect your
> contacts, SMS, calendar, health data, files, browsing history or installed apps. We never read your
> address book: an agency invitation is one phone number or email address a manager types by hand,
> and it is the only contact detail we hold about a person who is not a user. We do not collect an ID
> document or a selfie.

### 7.2 Privacy policy: the new section the policy needs

**Applied**, as the `### Usage analytics` subsection of section 2. The applied wording is plainer
than the draft and differs from it in three ways that matter:

- it opens by saying the analytics is off until it is switched on for the release, so the sentence is
  true while the flag is off as well as after it is turned on;
- it names the switch by its label in the app, `Share usage data to help improve the app`, and the
  place it lives, the profile's **Privacy and security settings**, instead of saying "Settings,
  under Privacy";
- it adds the two server-side lines (`purchase_verified`, `payout_reviewed`) and says they carry no
  account identifier, because a policy that mentioned only the app's events would be missing
  something the server writes.

The draft, kept as the record:

> **Usage analytics.** We collect a small number of events about how the app is used - that it was
> opened, that a match started, that a call started and ended and roughly how long it lasted, that a
> live stream started and ended, that a gift was sent and roughly what it was worth, that a coin pack
> or a piece of paid content was bought - so we can tell which parts of the app work and which do
> not. These events are sent to Google Analytics for Firebase. They carry no name, no phone number,
> no email address, no message, no photo, no video and no text you have written. They are tied to a
> random app-installation identifier, not to your account. You can turn this off at any time in
> Settings, under Privacy; turning it off stops it from that moment, and what was already sent stays
> in the aggregate reports. We do not use this data for advertising and we do not sell it.

### 7.3 Privacy policy: section 5, who processes it for us

**Applied**, with the row worded to match the policy's own column headings:

> | Google Analytics for Firebase | Usage events, a random app-installation identifier, and a country or city Google derives from a masked IP address | Tells us which parts of the app work |

### 7.4 Privacy policy: section 7, how long we keep it

**Applied**, as a row in the policy's retention table:

> | Usage events, while analytics is on | Up to 14 months, then Google deletes the event data. The totals in our reports do not identify a device and stay |

**A correction to this section's first draft.** It said 14 months was the default. It is not: for a
standard Google Analytics property, which is what Firebase creates, the data retention options are 2
months (the default for a new property) and 14 months (the longest allowed), and the setting is in the
Google Analytics admin, not in the Firebase console's own screens (`https://support.google.com/analytics/answer/7667196`, read 19 December 2026). The property's current setting could not be read from
here: the Analytics Admin API is not enabled in project `546216848270`, and the Firebase Admin SDK
service account is not a user of any Analytics property, so both reads were refused. The policy
says "up to 14 months", which is true whether the console is left at the 2-month default or set to
14, and the console step is in section 8. If it is set to 14, the sentence can be tightened to
"14 months".

### 7.5 Play Data safety: the rows to add or change

**Applied** in `docs/legal/data-safety-answer-sheet.md`: the two rows below are in its section 2, the
Analytics purpose is on its existing Device or other IDs row, and its section 6 no longer lists
approximate location as something not to declare. The sheet also gains a row in section 4 for
`PRODUCT_ANALYTICS_ENABLED`, because the flag can be turned on server-side without a new build. The
rows follow Google's own page on what its SDK collects (`https://support.google.com/analytics/answer/11582702`, read 19 December
2026):

| Play category | Type | Collected | Shared | Ephemeral | Required or optional | Purposes |
|---|---|---|---|---|---|---|
| Location | Approximate location | **Yes** | No | No | **Optional** - the user can turn it off in settings and the app honours it | Analytics |
| App activity | App interactions | **Yes** | No | No | **Optional** | Analytics |
| Device or other IDs | Device or other IDs (the row already exists) | Yes, unchanged | No | No | Required, unchanged | **add Analytics** to the purposes it already lists |

Three notes that must go with those rows:

- **Advertising ID stays "No".** That is only true because this change disables ad-ID collection in
  the manifest and removes the merged `com.google.android.gms.permission.AD_ID` permission. If either
  is dropped, the answer becomes Yes and the row above changes with it.
- **Purchase history does not need a new row.** It is already declared Optional, and the SDK's
  automatic purchase events are the same data the ledger already holds.
- **`User IDs` does not gain an Analytics purpose**, because nothing calls `setUserId`. If someone
  ever does, that row changes and so does the promise in 7.2.

### 7.6 What the console needs, once

Set the property's data retention (the period the policy's row is about), and keep Google Signals
off: it is what would turn signed-in account identifiers into analytics data, which would break the
policy's promise that no account id is attached to an event. Both live in the Google Analytics admin
for the property Firebase created (`Admin`, then `Data settings`), not in the Firebase console's own
screens.

## 8. Turning it on, in order

1. ~~Edit the privacy policy as in 7.1 to 7.4.~~ Done, 19 December 2026.
2. Set the data retention in the Google Analytics admin for the property (`Admin`, `Data settings`,
   `Data retention`): 2 months is the default, 14 months is the longest a standard property allows,
   and the policy's "up to 14 months" is true at either. Confirm Google Signals is off.
3. Update the Play Data safety form with the rows in 7.5, and re-submit it with the release. Section
   10 is the step-by-step sheet for that form, in Arabic.
4. Deploy the backend with `PRODUCT_ANALYTICS_ENABLED=true`, so the app learns it may collect.
5. Install the build on a device, confirm events appear in DebugView, then in the console within a
   day. This is the step nobody has done: everything above is code and paperwork.
6. Watch the first week for an event with a parameter that should not be there. If one appears, the
   fix is a vocabulary change, and the dropped-value rule means it did not carry text.

Turning the flag off again is step 4 in reverse and stops new collection everywhere within a launch;
it does not erase what was collected while it was on.

## 9. Who wrote the policy wording, and what it is

Sam instructed on 19 December 2026 that Instinct write the privacy-policy wording rather than him:
"why should I look at it, you write it correctly and matching the project and protecting me legally"
(recorded by the main agent on todo `todo-01MA7X2N7EMN1KGGG6ASD0XTNR`). The analytics sentences in
`docs/legal/privacy-policy.md`, the Data safety rows in `docs/legal/data-safety-answer-sheet.md` and
the deltas in section 7 of this document were written by Instinct on that instruction.

What that wording is: a good-faith technical disclosure. It was written by reading the shipped code
and the manifest, and checked against the provider's own published description of what its SDK
collects. It is not legal advice. The policy still carries the owner's placeholders for the legal
entity, the registered address, the contact email, the jurisdiction and the domain, and none of them
was invented here. A lawyer in the operator's jurisdiction should read the three public pages before
they are published, and the Play Data safety form is the owner's to submit.

## 10. ورقة تعليمات: نموذج Data safety في Play Console

هذه هي الخطوات التي تحتاجها أنت فقط، ولا تحتاج أي تعديل في الكود. كل سطر إنجليزي هنا هو اسم الحقل
كما يظهر في الصفحة، حتى لا تترجم شيئًا. كُتبت في 19 ديسمبر 2026.

**الترتيب مهم.** المفتاح `PRODUCT_ANALYTICS_ENABLED` موجود على السيرفر، أي يمكن تشغيله بدون إصدار
جديد من التطبيق. لذلك: عدّل النموذج أولًا، أرسله مع الإصدار، وبعدها فقط شغّل المفتاح. لو شغّلته
قبل ذلك، يكون التطبيق يجمع بيانات لم يصرّح بها النموذج، وهذا هو سبب الرفض في Play.

**من أين تبدأ:** من القائمة اليسرى في Play Console اختر `App content`، ثم `Data safety`، ثم
`Manage` أو `Edit`.

### أ. Location

1. من `Data types` اختر `Location`.
2. علّم المربّع `Approximate location`. (لو كانت الصياغة عندك سؤالًا بدل مربّعين، فالجواب:
   `Collected` نعم، و`Shared` لا.)
3. `Is this data processed ephemerally?` ← `No`.
4. `Is this data required or optional?` ← `Optional`. السبب: المستخدم يستطيع إيقاف التحليلات من
   داخل التطبيق، والتطبيق يحترم ذلك فورًا.
5. `Why is this user data collected?` (قائمة الأغراض) ← `Analytics` فقط. لا تختر غرضًا آخر.
6. `Precise location` يبقى **بدون** تعليم. التطبيق لا يطلب إذن الموقع أصلًا.

### ب. App activity

1. من `Data types` اختر `App activity`.
2. علّم `App interactions` (`Collected` نعم، `Shared` لا).
3. `Is this data processed ephemerally?` ← `No`.
4. `Is this data required or optional?` ← `Optional`.
5. `Why is this user data collected?` ← `Analytics` فقط.

### ج. Device or other IDs

السطر موجود عندك من قبل، ولا تحتاج نوعًا جديدًا، فقط غرضًا إضافيًا:

1. من `Data types` اختر `Device or other IDs`، ثم `Device or other IDs`.
2. اترك `Collected` و`Shared` و`Required or optional` كما هي (`Required`).
3. في `Why is this user data collected?` أضف `Analytics` إلى الأغراض الموجودة، فيصبح:
   `App functionality`, `Fraud prevention, security, and compliance`, `Analytics`.
4. السبب في هذا السطر: التطبيق يستخدم معرّفًا عشوائيًا للتثبيت يعطيه إحصاء جوجل. لا يُرسل معه أي
   شيء عن حسابك.

### د. أشياء لا تلمسها

- `Advertising ID` يبقى `No`. هذا صحيح فقط لأن المانيفست يوقف جمع المعرّف الإعلاني ويحذف الإذن
  المدمج. لا تغيّره.
- `Purchase history`: موجود بالفعل، ولا يحتاج سطرًا جديدًا. أحداث الشراء التي يرسلها SDK هي نفس
  البيانات الموجودة في السجل.
- `User IDs`: لا تضيف له غرض `Analytics`، لأن التطبيق لا يرسل معرّف الحساب مع أي حدث.
- `Crash logs`: موجود بالفعل بغرض `Analytics`، ولا يتغير.
- `Data usage and handling`: `Is all of the user data collected by your app encrypted in transit?`
  يبقى `Yes`.

### هـ. خطوتان في Google Analytics (مرة واحدة)

1. افتح `analytics.google.com` واختر الملكية التي أنشأها Firebase لمشروع `huh-2026`.
2. `Admin` ← `Data settings` ← `Data retention` ← `Event data retention` ← اختر `14 months` ←
   `Save`. الافتراضي هو `2 months`. سياسة الخصوصية تقول "up to 14 months"، وهي صحيحة في الحالتين،
   لكن إن اخترت 14 يكون لديك تاريخ أطول للتحليل.
3. في نفس الصفحة: `Data collection` ← `Google signals data collection` ← أوقفها (`Off`). تشغيلها
   يربط بيانات الحساب بالإحصاءات، وهذا يخالف ما تقوله السياسة.

### و. بعد الإرسال

1. أرسل النموذج (`Save` ثم `Submit`) مع الإصدار.
2. شغّل المفتاح على السيرفر: `PRODUCT_ANALYTICS_ENABLED=true`.
3. ثبّت الإصدار على جهاز حقيقي وافتح التطبيق، وتأكد أن الحدث يظهر في `DebugView` في Firebase، ثم
   في التقارير خلال يوم. هذه هي الخطوة الوحيدة التي لم ينفّذها أحد حتى الآن.
