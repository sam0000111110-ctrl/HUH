# Localization

The app ships in ten languages. Arabic is the default resource set, so a device in a
language that is not on the list falls back to Arabic, not to English.

| Resource set | Language |
|---|---|
| `values/` | Arabic (default and fallback) |
| `values-en/` | English |
| `values-es/` | Spanish |
| `values-fr/` | French |
| `values-pt/` | Portuguese |
| `values-de/` | German |
| `values-ru/` | Russian |
| `values-tr/` | Turkish |
| `values-hi/` | Hindi |
| `values-in/` | Indonesian |

`app/src/main/res/xml/locales_config.xml` lists the same ten for the Android 13 per-app
language picker, and the manifest points at it with `android:localeConfig`.

## Why the strings live in the app and not on the server

App text ships as resources because it has to be there before the first screen draws:
resources work offline, cost no request, and are how Android itself handles locale,
right-to-left layout and the per-app language picker. Runtime translation of what users
write is a different problem and already goes through the backend (Gemini via
`AiTranslationService`).

Copy that changes often (announcements, onboarding, legal links) is served from the
backend as an override table: `GET /api/config/copy?lang=` answers `{lang, version, copy}`
and returns 304 to a client that already has the table, and the app
(`app/src/main/java/com/example/util/AppCopyOverrides.kt`) keeps it on disk and falls back
to the bundled string for every key the table does not have. An empty table is normal and
renders exactly the bundled strings.

Screens read an overridable string through `appCopy(R.string.fallback, AppCopyKeys.SOME_KEY, args)`
(`app/src/main/java/com/example/ui/text/AppCopyText.kt`), which is the bundled string unless the
table has a non-blank entry for that key. The keys the app reads today:

| Key | Where |
|---|---|
| `agency.commission_note` | the commission explanation on the agency screen |
| `wallet.withdraw_minimum` | the withdrawable balance line in the agency wallet |
| `profile.completion_tips` | the suggestions block on the profile completion card |

A key is added only for copy that has to change between releases; ordinary screen labels stay
in the resource files. Keys must match `^[a-z0-9_]+(\.[a-z0-9_]+)*$` and be at most 64
characters, because the backend refuses anything else at write time.

## How a screen is translated

1. Every user-facing literal becomes an entry in `values/strings.xml`, written in Arabic.
   Names describe the role, not the words: `login_error_invalid_phone`, not `wrong_number`.
2. The code reads it through a resource, never as a literal. In a Composable that is
   `stringResource(R.string.x)`; outside composition it is `context.getString(R.string.x)`.
3. A ViewModel has no Context, so it returns `UiText`
   (`app/src/main/java/com/example/ui/text/UiText.kt`) and the screen resolves it with
   `UiText.asString()`. Anything the app wrote is `UiText.Resource`; anything that came
   from a user, the backend or a formatted number is `UiText.Dynamic`.
4. The other nine `values-*/strings.xml` files get the same key. A missing key falls back
   to Arabic, which a screenshot shows but a crash does not, so keys are added in the same
   commit as the Arabic string.
5. Plurals use `<plurals>`, never `if (count == 1)`: Arabic has six plural forms and
   English has two, so a hand-written conditional is wrong in at least one language.
   Numbers, dates and currency go through `NumberFormat`/`DateFormat` with the user's
   locale, never string concatenation.

## Right-to-left is part of the translation, not a later phase

The app is built RTL. English, Spanish, French, Portuguese, German, Russian, Turkish,
Hindi and Indonesian are LTR, so each screen also needs:

- `start`/`end` instead of `left`/`right` for padding, margin, alignment and drawables.
- No hardcoded `TextAlign.Right`; use `TextAlign.Start` or the locale's direction.
- No fixed mirrored icon assets; use `autoMirrored` where the icon implies direction
  (back arrows, send buttons).
- A screenshot check in both directions before the screen counts as done.

## Order of work

1. Foundation: default Arabic resource set, `values-en`, locale config, `UiText`.
2. The smallest user-facing screens end to end, which proves the pattern.
3. Batches of two to four screens per pull request, ordered by traffic: login and
   profile, match chat, private chat, calls, live stream, wallet, admin last.
4. Locale filtering (`resConfigs` or `localeFilters`, depending on the AGP version) once
   the ten resource sets exist, so the build stops shipping the twenty-odd locales the
   AndroidX libraries bring along.

## Status (2026-12-06)

- Every string the app itself writes that a user reads is in `strings.xml` in ten locales: screens,
  cards, dialogs, empty states, error notices, accessibility labels, push and call-notification copy,
  the profile share text, and the catalog copy that used to be Arabic in the model.
- What is still Arabic in code is listed below on purpose: data that gets stored or compared, admin
  copy, and language names.
- The typed-error migration is done for the repository layer, the call governance manager and the
  chat service: typed errors carry a `@StringRes` id that the UI resolves.
- Not verified: on-device rendering in any locale. RTL layout, notification previews and the long
  German and Russian strings have not been seen on a device, and CI cannot check any of it.
  [LOCALE_DEVICE_CHECKLIST.md](LOCALE_DEVICE_CHECKLIST.md) is the phone pass that closes this.


## Deliberately not localized

Two kinds of Arabic string stay in the code on purpose. Do not "fix" them by moving them into
`strings.xml` without a decision first.

- **Admin alert titles and messages.** `CallGovernanceManager` writes rows into the admin alerts
  table (`emitAlertLocked`, for example "تجاوز حد محاولات الاتصال السريعة"). They are read by the
  admin screens and the ops dashboards, not shown to end users, so they follow the admin's Arabic
  rather than the device locale. The user-facing block reasons in the same file *are* localized
  (`call_block_*`).
- **Persisted category values.** `LiveStreamBrowse` compares and sends the Arabic category values
  ("تعارف وسوالف", "موسيقى", "ألعاب", "تحديات"). Those strings are the value the backend stores and
  filters on, not display copy; the label the user sees comes from `R.string.category_*`. Changing
  the literal changes what gets written to the backend, so it needs a data migration, not a
  translation.
  The same applies to the `aliases` in `StreamCategoryFilterBar`: they are the Arabic and English
  category names a stored stream may carry, used only for matching (the chip label comes from
  `R.string.category_*`), so they stay as they are.

- **Values written into Firestore documents.** `FirestoreChatService` writes Arabic strings into
  documents other clients read: `lastMessage` ("تم إرسال طلب الصداقة", "تم قبول الصداقة الآن",
  "تم حظر المستخدم"), the default `name` ("مستخدم HUH") and `country` ("العالم") for a profile that
  has none, and the default report reasons ("مخالفة شروط الاستخدام", "سلوك غير لائق"). These are
  stored data, not app copy: translating the literal changes what gets written, so it needs a
  stored code plus a display-time lookup, not a string move. A non-Arabic user therefore still sees
  Arabic in the chat list preview and in a profile with no name — a known gap, tracked here rather
  than fixed by translation.
- **Admin-console failure text.** The fallback messages for the admin operations in
  `AyerRepository` (the +18 review queue, payouts, audit log, moderation samples, badge levels,
  reports, economy settings) stay Arabic in the code: they are read by the admin screens, like the
  alert rows above. The user-facing fallbacks in the same file are localized (`err_*`), and the
  server's own message still wins over both when it sends one.

- **Server-supplied catalog copy.** Gift names, effect lines, coin-package tags and daily-mission
  copy can arrive from the server (`/api/gifts`, `/api/missions`, `/api/coin-packages`). Those are
  shown exactly as the server sent them: `GiftItem.nameRes` / `effectRes`, `CoinPackage.tagRes` and
  the mission `titleRes` / `descriptionRes` / `unitRes` are null for a server item and set only for
  the bundled catalog in `AyerRepository`, so the app cannot translate server text. The same holds
  for `giftName` in `AyerRepository.sendGift` ("{name} {emoji}"), which is stored server-side as a
  chat line and rendered to every viewer. A non-Arabic user still sees Arabic for a server-published
  gift or mission until the backend sends a code the app maps, or sends localized copy per request.

- **Model defaults that are data.** `Models.kt` seeds a few fields with Arabic: `LiveStreamRoom.status`
  ("نشط"), `hostCountry` ("العالم 🌐"), `category` ("موسيقى وتواصل"), `previewClipTitle`,
  `previewBadge`, and `ChatParticipant.participantCountry`. Those values normally come from the
  server and some are compared or stored, so the defaults stay as they are: a stream or participant
  with no server value shows the Arabic default rather than a blank.
- **Admin role names.** `AdminRoleScopes.displayNameArabic` returns the role labels shown in the admin
  console ("مدير عام (Super Admin)" and the rest). Like the alert rows, they follow the admin's
  Arabic, not the device locale.

- **Server badge names.** `BadgeLevelDto` carries `nameAr` and `nameEn` from the server. Display rule
  (decided 2026-12-06): an Arabic UI shows `nameAr`, any other language shows `nameEn`, and when the
  chosen field is empty or whitespace-only after trimming, the other field is used, so a badge name
  never renders blank. Implemented as `badgeNameFor` in `ui/text/ModelCopyText.kt` and covered by
  `BadgeNameDisplayTest`. The stored values are untouched: nothing is written back or migrated.

- **Highlight tags.** `CreateNewHighlightDialog` offers a fixed list of tags ("#بث_مباشر",
  "#تواصل_عالمي", "#هايلايت", "#إنجاز_الوكالة", "#هدايا_VIP") and saves the chosen one into the
  highlight, so those are stored values, not display copy: translating them would change what gets
  written and would split the same tag across languages. The activity-feed tags are different: they
  are derived from a transaction type code for display only and are localized (`tx_tag_*`).

- **Placeholder and stored values in `AyerViewModel`.** `language = "العربية"` is a match candidate's
  language name, and language names stay in their own language by instruction. `bio = "صديق مقرب"`,
  `interests = listOf("تعارف", "دردشة")` and the `"سامر"` / `"مستخدم"` fallbacks build call-log and
  report entries rather than screen copy. The default parameters that get stored or sent
  (`startUserLiveStream(title = "بثي المباشر", category = "تعارف وسوالف")`,
  `applyForHost("الوكالة الماسية")`, the emergency-stop reason) are values, not labels.
- **Category matching aliases.** `StreamCategoryMatcher` maps stored category values to a category id
  through Arabic and English aliases. They are matching data, like the `StreamCategoryFilterBar`
  aliases above; the chip label comes from `R.string.category_*`.

## Not covered yet

- Chinese (Simplified or Traditional): the app's custom themes need a CJK font check on a
  real device first, because a missing glyph renders as a box.
- The store listing, privacy policy and the web pages.
