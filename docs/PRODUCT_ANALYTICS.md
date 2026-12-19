# Product analytics

Status: **built, shipped dark, and not declared anywhere yet.** Written 19 December 2026 against
`main` at `7f6d3779`, in answer to item 5 of `docs/VETERAN_PRACTICES_AUDIT.md`. Nothing in this
document turns the feature on.

## The sentence that matters most

**With `PRODUCT_ANALYTICS_ENABLED` off, the app collects nothing and the privacy policy as it stands
is true.** The moment the flag is turned on without the two changes in section 7 of this document -
the privacy policy sentences and the Play Data safety rows - the app is collecting data it has told
Google and its users it does not collect, which is a misdeclaration, not a gap in documentation. The
code cannot stop that: it can only make the flag off by default and make it visible that this is a
disclosure decision rather than a deploy setting. Whoever turns the flag on owns those two changes in
the same release.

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

## 7. The compliance delta, as sentences and rows to paste

The legal pages are **not edited by this change**. `docs/legal/privacy-policy.md` and
`docs/legal/data-safety-answer-sheet.md` are the owner's words, and what follows is a proposal.

### 7.1 Privacy policy: the sentence that becomes false

Section 2 currently says, in the paragraph about what the app does not collect:

> We do **not** collect or use your precise or approximate location, and we do not work out where you
> are from your IP address. ... We do not use an advertising identifier, and the app has no
> advertising or analytics software other than crash reporting.

Three things in that paragraph stop being true when the flag is on: the app now has analytics
software; Google derives a coarse location from the masked IP address; and if ad-ID collection were
not disabled, the app would use an advertising identifier. **Replacement, to be pasted only when the
flag is turned on:**

> We do **not** collect or use your precise location, and the app never asks your device for a
> location. When usage analytics is turned on (see below), Google Analytics for Firebase derives a
> coarse location - a country or a city, never a precise position - from a masked IP address, and we
> see it only as an aggregate. We do not use an advertising identifier. We do not collect your
> contacts, SMS, calendar, health data, files, browsing history or installed apps. We never read your
> address book: an agency invitation is one phone number or email address a manager types by hand,
> and it is the only contact detail we hold about a person who is not a user. We do not collect an ID
> document or a selfie.

### 7.2 Privacy policy: the new section the policy needs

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

Add one row to that table:

> | Google Analytics for Firebase | App usage events, an app-installation identifier, a coarse location derived from a masked IP address | Tells us which features work |

### 7.4 Privacy policy: section 7, how long we keep it

Add one sentence, with the number the owner sets in the Firebase console:

> Usage analytics events are kept for `[[ANALYTICS RETENTION]]` and then deleted by Google. The
> setting is in the Firebase console for this project and the policy must state the same number.

### 7.5 Play Data safety: the rows to add or change

`docs/legal/data-safety-answer-sheet.md` currently says "Do not declare ... approximate location" and
has no `App interactions` row. Both change. Google publishes what its SDK collects automatically, and
these rows follow that page (`https://support.google.com/analytics/answer/11582702`, read 19 December
2026):

| Play category | Type | Collected | Shared | Ephemeral | Required or optional | Purposes |
|---|---|---|---|---|---|---|
| Location | Approximate location | **Yes** | No | No | **Optional** - the user can turn it off in settings and the app honours it | Analytics |
| App activity | App interactions | **Yes** | No | No | **Optional** | Analytics |
| Device or other IDs | Device or other IDs (the row already exists) | Yes, unchanged | No | No | Optional | **add Analytics** to the purposes it already lists |

Three notes that must go with those rows:

- **Advertising ID stays "No".** That is only true because this change disables ad-ID collection in
  the manifest and removes the merged `com.google.android.gms.permission.AD_ID` permission. If either
  is dropped, the answer becomes Yes and the row above changes with it.
- **Purchase history does not need a new row.** It is already declared Optional, and the SDK's
  automatic purchase events are the same data the ledger already holds.
- **`User IDs` does not gain an Analytics purpose**, because nothing calls `setUserId`. If someone
  ever does, that row changes and so does the promise in 7.2.

### 7.6 What the console needs, once

Set the property's data retention (the number that goes into 7.4), and keep Google Signals off: it is
what would turn signed-in account identifiers into analytics data, which would break 7.2's promise.

## 8. Turning it on, in order

1. Edit the privacy policy as in 7.1 to 7.4, and replace `[[ANALYTICS RETENTION]]` with a number.
2. Set that same retention number in the Firebase console for `huh-2026`, and confirm Google Signals
   is off.
3. Update the Play Data safety form with the three rows in 7.5, and re-submit it with the release.
4. Deploy the backend with `PRODUCT_ANALYTICS_ENABLED=true`, so the app learns it may collect.
5. Install the build on a device, confirm events appear in DebugView, then in the console within a
   day. This is the step nobody has done: everything above is code and paperwork.
6. Watch the first week for an event with a parameter that should not be there. If one appears, the
   fix is a vocabulary change, and the dropped-value rule means it did not carry text.

Turning the flag off again is step 4 in reverse and stops new collection everywhere within a launch;
it does not erase what was collected while it was on.
