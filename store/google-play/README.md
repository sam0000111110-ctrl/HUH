# Google Play listing package for HUH (ASO)

Everything needed to fill the Play Console store listing, built from 2026 ASO practice and
the current listings of the category leaders (Azar, Chamet, Hay, Tango).

## Field limits and what is indexed (Google Play)

| Field | Limit | Search text? | File |
|---|---|---|---|
| App title | 30 chars | yes, strongest field | `title.txt` |
| Short description | 80 chars | treated as search text | `short-description.txt` |
| Full description | 4000 chars | treated as search text | `full-description.ar.txt`, `full-description.en.txt` |
| What's New | 500 chars / language | not documented | write per release |
| Developer name | from account | findability field | pick once, keep stable |
| Icon | 512x512 PNG <= 1024 KB | no (conversion) | needs design |
| Feature graphic | 1024x500 | no (conversion) | needs design |
| Screenshots | up to 8 per device type, min 2 | no (conversion) | needs capture |
| Preview video | 1 YouTube URL | no (conversion) | optional, later |

Google's own rules that shaped this package:
- Title must be unique and readable; no ALL CAPS (unless the brand), no emoji, no rank or
  price claims ("#1", "best", "free"). "HUH" is the brand, so caps are fine there.
- Description must read like normal language, not a keyword list. Repetitive or irrelevant
  keywords in title, short or full description can get the app suspended.
- Don't repeat the short description inside the full description.

## Category and tags

Category: **Social** (where Azar, Chamet and Hay sit; this is a keyword decision, not a
chart-size decision). Content rating will come out Mature 17+/18+ like every app in this
category because of live UGC video; that is expected and correct for this app.

## Keyword strategy

Play has no keyword field; it indexes the title, short description and full description.
So keywords live inside natural sentences.

Primary phrases (highest value, in the title/short description):
- ar: دردشة فيديو, بث مباشر, شات عشوائي
- en: video chat, live stream, random chat

Secondary phrases (woven into the full description, once each):
- ar: تعارف, مكالمات فيديو, لايف, هدايا, نقاط, ترجمة فورية, اصحاب جدد
- en: meet new people, video call, live gifts, real-time translation, private chat

Patterns seen in the current leaders: Azar uses "Brand: Video Chat, Meet Friends", Hay uses
"Hay - Live Video Chat & Call", Chamet uses "Chamet - Live Chat & Party". Brand-first with a
plain keyword phrase is the category norm. HUH's real differentiators to keep repeating
across all text: random matching, live streams with gifts/points, real-time AI translation,
Arabic-first.

Localization: keep separate ar-EG and en-US listings (done here). Google machine-translates
missing locales, which ranks and converts worse than hand-written text.

## Graphics checklist (conversion, not search)

1. Icon 512x512: simple shape readable at the smallest size; no text badges, no price/rank claims.
2. Feature graphic 1024x500: brand + one line of value, Arabic first.
3. Screenshots (capture after the first device test; use 1080x2400, provide at least 4,
   8 max, each with unique alt text):
   1. Random match video call screen, caption about meeting someone new in one tap.
   2. Live stream with gifts flying, caption about the gifts and points economy.
   3. Private chat with a translation bubble, caption about real-time AI translation.
   4. Wallet / daily rewards screen, caption about points and missions.
   5. Safety: report/block UI, caption about the 18+ safe community.
   Make an Arabic-localized set; Play recommends localized screenshots when they contain text.
4. Preview video (later): 15-30 s YouTube link: match -> call -> live gift, Arabic captions.

## Off-page ASO (the other half of ranking)

Search rank = text relevance (this package) + user signals. Plan for the signals:
- Ask happy testers for ratings after a good call, not at install.
- Reply to every review (the leaders do; users read the replies).
- Crash/ANR rates matter; keep Crashlytics clean before pushing for installs.
- Closed-testing phase: use the required tester period to collect the first real ratings.

## After publishing

- Track keyword positions weekly (any ASO tool, or manual searches incognito).
- Change one text field at a time, wait ~2 weeks, keep what moves installs.
- What's New: 500 chars, name the feature and the fix; never "bug fixes and improvements" alone.
