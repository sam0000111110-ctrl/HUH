# HUH: market launch plan

Written 20 December 2026 for Sam, from the repo (`docs/PURCHASABLES.md`, `docs/SPEND_JOURNEY.md`,
`docs/LOAD_TEST_2026-12-18.md`, `docs/PRODUCT_ANALYTICS.md`, `docs/AGENT_REWARDS.md`,
`docs/CAPACITY_LIMITS.md`) and from sources read on 20 December 2026, all listed in section 10.

How to read it: a claim with a source tag like [S2] is a fact from that source, read on the date
given. A line marked **[judgement]** is my opinion from the evidence, not a measured fact. Every
number that is an estimate shows the arithmetic that produced it. No market size in this document is
invented: where I could not find a number, it says so.

The product this plan is about, as it stands in the repo today: an Android app, Arabic-first, with
random 1:1 matching in three modes (video 3 coins, voice 2, text 1, +2 per filter), live streams with
gifts, paid private media, VIP, and hosts and agencies who earn and withdraw. Ten languages are in the
build. Coins are sold through Google Play.

---

## 1. The market, as it is today

Egypt, October 2026: 121 million people, 99.0 million using the internet (82.2%), 57.5 million social
media identities (47.7%), median age 24.7 [S1]. Mobile connections 128 million, 107% of the
population [S1]. For reach: TikTok 57.5 million adults, which is 75.7% of all adults in the country;
YouTube 53.1 million; Facebook 51.0 million; Instagram 22.0 million [S1].

That is the whole reason a no-budget launch is possible here at all: the audience is on short video,
in Arabic, on Android, and it is young.

The category as it actually ranks in Egypt. This is the Android top-grossing social chart on 13
December 2026 [S2]:

| # | App | # | App |
|---|---|---|---|
| 1 | TikTok | 15 | Grindr |
| 2 | Facebook | 17 | Kiko |
| 3 | Instagram | 18 | WeLive |
| 4 | Chamet | 21 | JoyChat |
| 5 | Muzz | 22 | LivU |
| 6 | Timo Club | 23 | SoLive |
| 7 | SUGO | 24 | Ayar |
| 8 | SuperLive | 26 | Bling |
| 9 | Who | 27 | فضفض |
| 11 | Toki | 29 | ZaffaLive |
| 12 | Vava.chat | 30 | Chato |
| 13 | Amar | 33 | Poppo Live |
| 14 | Yumie | 35 | Saada |

Read that list twice, because it says two things at once.

The first: of the 39 ranked social apps, roughly thirty are Arabic-labelled chat, voice-room and live
apps, most of them run by Chinese, Turkish and Hong Kong teams (Chamet, Timo, SUGO, SuperLive, Who, Toki, Vava, Amar,
Yumie, Tigo, Kiko, WeLive, JoyChat, LivU, SoLive, Layla, Bling, ZaffaLive, Chato, Dico, Veeki, Poppo,
MeYo, Amber, Nivoa and the rest) [S2]. "Arabic-first" is not a wedge. It is the entry ticket, and about
thirty companies already hold one.

The second: the revenue chart and the usage chart are different markets. On the usage chart for 16
December 2026 the top is Facebook, TikTok, Instagram, Facebook Lite, TikTok Lite, Threads, and the
first chat app is SuperLive at 13, then Bigo Live at 17, Poppo at 19, Hago at 22, SUGO at 32 [S3]. The
apps that top the grossing chart are not the apps people open most. They are monetisation machines
with a modest audience, and they make their money from a small number of paying users inside the app.

That is the market HUH is entering: crowded at the top of the revenue chart, thin on actual usage,
and therefore beatable on product rather than on spend. It is also a warning: revenue rank in Egypt
does not require a large user base, which is good news, and does not prove one, which is the trap.

---

## 2. Who you are actually up against

Scale figures are from Google Play as read on 20 December 2026 with the Egypt storefront [S4];
revenue figures are third-party model estimates, labelled as such.

| App | What it is | Egypt grossing rank [S2] | Play scale [S4] | What it does better than HUH | Where it is weak |
|---|---|---|---|---|---|
| **Azar** (Hyperconnect LLC) | Random 1:1 video chat, global pool | not in the top 40 | 100M+ installs, 4.2, 1.96M reviews | Instant match at any hour because the pool is global; gender and region filters sold as a subscription; real-time voice-to-subtitle translation; a "safe match" badge and automatic cancellation of bad matches | Not Arabic-native; no live streaming, no gifts, no hosts, no local community; MENA revenue is modest, about $295K in the last week of Q4 2025 [S18] |
| **Chamet** | Live video party rooms, 1:1 host calls, gifts | 4 | 50M+ installs, 4.2, 532K reviews | Deep host and agent supply, it recruits streamers and agents openly by email in its own Play listing; group video rooms; gift catalogue and PK battles; Arabic UI and translation | Matching is host-directed, not stranger-to-stranger; ad-heavy and cluttered; MENA revenue about $141K a week at the end of Q4 2025 with 77K active users [S10] |
| **SUGO** | Voice chat party rooms, gifts | 7 | not read | Voice-first rooms are cheap to supply and retain; MENA revenue about $271K a week with 156K active users at the end of Q4 2025, the strongest of the set [S10] | Voice only, no video matching |
| **SuperLive** | Live streaming plus chat | 8 (and 13 by usage) | not read | The highest real usage of any chat app in Egypt [S3]; live supply and gifting | Not a matching product |
| **Bigo Live** | Live streaming, gifts, PK | not in the top 40 | 500M+ installs, 4.6, 6.53M reviews | Brand, creator supply, payments, moderation at scale; an Arabic-localised listing | Heavy, live-first, no random 1:1 match; about $188K a week in MENA with 629K active users at the end of Q4 2025 [S10] |
| **Poppo Live** | Live streaming, gifts | 33 | 10M+ installs, 4.3, 260K reviews | Established gift and PK format; worldwide in-app revenue estimated at $1.1M to $6.6M a month [S7] | Live only; low usage rank in Egypt [S3] |
| **Hay** | Live video chat, gender and region filters, translation | not in the top 40 | 1M+ installs, 4.0, 7.6K reviews | Feature-for-feature the closest clone of the HUH idea, and it already ships translation and filters | 1M installs and a 4.0 rating is the proof that shipping the features is not enough [judgement] |
| **Litmatch** | Text-first friend matching, then voice, then party rooms | not in the top 40 | 100M+ installs, 4.3, 1.27M reviews | Text-first is the cheapest cold start there is: no camera, no bandwidth, no face | Revenue estimated at only about $290K a month worldwide [S8]: huge installs, weak monetisation |
| **Tango** | Live stream plus video chat | not in the top 40 | 5.0M reviews, 4.5, about $529K a month estimated [S9] | An old brand with a broad base | Not visibly a force in Egypt [judgement] |

### The honest wedge

**[judgement]** Three things, and only these three, are worth building the launch on:

1. **One app where the stranger and the show are the same place.** Azar does random matching with no
   live layer. Chamet, Poppo, Bigo and SuperLive do live with no stranger matching. HUH does both on
   one account and one coin balance. That is the only structural difference on the list that a user
   can feel in the first minute, and it is the answer to the empty queue (section 3).
2. **Egyptian, not just Arabic.** Every competitor is Arabic-labelled and none of them is Egyptian:
   the hosts, the humour, the dialect, the moderation, the support and the coin prices are all
   foreign-run. A host community that is local and gets paid is supply that a Chinese live app cannot
   buy back quickly. **[judgement]** This is the defensible part, and it is slow to copy.
3. **Hosts who are users.** The agency and agent programme already exists in the code
   (`docs/AGENT_REWARDS.md`): agents earn coins for invitations and activity, and hosts earn from
   gifts. That is a supply engine that costs coins, not cash, and it is the only realistic way to fill
   a queue with no marketing budget.

What is not a wedge: "Arabic-first" (thirty apps), "ten languages" (it dilutes the queue, see
section 3), "AI translation" (Azar and Chamet ship it), "cheaper coins" (a race to zero against
companies with cheaper capital), and "better design" (nobody installs for design in this category).

---

## 3. The cold start: the number, and the shape

This is the part that kills apps in this category, so it gets the arithmetic.

### 3.1 What the queue actually needs

A random matcher is not a content app: an empty queue is not a slow feed, it is a broken product. Two
people must be in the same place in the same seconds, compatible with each other, and both willing to
stay.

I simulated it rather than guessed. Method and every assumption are in Appendix A. Short version:
Poisson arrivals, 30% of the pool female, 65% of men filtering to women only, 45 seconds of patience
before a user closes the app, calls of 4 minutes (men) and 2 minutes (women), users retrying up to
three times. Results, single matching mode:

| People online at that moment | Got into a call | Median wait (men) | 90th percentile wait (men) |
|---|---|---|---|
| 4 online | 59% | 0s | 52s |
| 10 online | 70% | 3s | 33s |
| 15 online | 76% | 5s | 32s |
| 19 online | 84% | 3s | 27s |
| 27 | 88% | 3s | 30s |
| 38 | 90% | 3s | 24s |
| 54 | 92% | 2s | 17s |

Two things fall out of that table.

**The knee is around 20 to 40 people online at once.** Below 20, one user in four leaves without
meeting anybody, and that is the version of the app that never comes back. Above 40, nine in ten get a
call. The marginal gain after 60 is small, which is why the plan does not ask for thousands of users
before launch, it asks for the right hundred at the right hour.

**The median wait is not the problem; the tail is.** A median of three seconds with a 90th percentile
of half a minute means a third of users have a bad first impression even when the app is "working".
That is a product problem (what the user sees while waiting) more than a supply problem, and section
3.4 is about it.

Fragmentation is the hidden multiplier. Each extra mode, language, filter and geography divides the
pool. At 40 people online, three modes means roughly 13 per mode, which the table puts at about 76%
match rate instead of 90%. **[judgement]** At launch the matching pool must be one language (Arabic,
Egyptian), one mode by default (video), and one country. The other nine languages, the voice and text
modes, and the gender filter should exist but must not be promoted until the pool is deep enough to
survive being split. Text matching, at 1 coin, is the cheapest way to keep a thin pool alive and
should be offered as the fallback when a video match is not available.

### 3.2 What that means in daily users

Peak concurrency does not come from daily users directly, it comes from sessions inside the peak
window. Using a mean session of 8 minutes (the simulation produced 4.3 minutes with impatient users;
real sessions with re-matching run longer, so 8 is the planning number):

```
sessions in the window = concurrent x window minutes / session minutes
DAU = sessions in the window / share of DAU that shows up in the window
```

| Peak concurrent | Sessions in a 3-hour window (8 min each) | DAU if 60% of them show up in that window |
|---|---|---|
| 40 | 900 | 1,500 |
| 60 | 1,350 | 2,250 |
| 100 | 2,250 | 3,750 |
| 150 (the backend's measured ceiling) | 3,375 | 5,600 |

So the first milestone is not "10,000 installs". It is **1,500 daily users who all show up between
21:00 and midnight**, which produces about 40 people online at the peak, which is the line where nine
in ten users get a call.

If the same 1,500 users were spread across the whole day instead of three hours, peak concurrency
would be roughly 8 and the app would feel dead to everyone. **Concentration is the whole trick.**

### 3.3 The launch shape

**[judgement]** Concretely, for the first four weeks:

- **Where:** Egypt only, and inside Egypt the Cairo, Giza, Alexandria and Delta cities first. One
  timezone, one dialect, one moderation culture. Gulf users monetise far better but they split the
  pool; they arrive later through live streams, not through matching.
- **When:** every night 21:00 to 01:00 Cairo time, with Thursday, Friday and Saturday as the anchor
  nights. Do not open the app to marketing outside that window in month one; a user who installs at
  11am, matches nobody and uninstalls is a user lost twice, because Play's store ranking also learns
  from that bad first session. **[judgement]**
- **How many:** 40 to 60 concurrent at the 22:30 peak in week one, and a hard stop at 100 until the
  backend box is bigger. The measured ceiling is 150 concurrent on a 2 vCPU, 2 GB box, and the pass
  line breaks at 200 (`docs/LOAD_TEST_2026-12-18.md`).
- **Seeded supply:** 20 to 25 hosts online inside that window, every night, paid in coins. That is
  half of the peak pool. It is the difference between 20 real users meeting each other and 20 real
  users meeting nobody.

The seeding cost, from the app's own prices: 20 hosts x 4 hours x 30 coins an hour = 2,400 coins a
night. At the retail value of coins (110 coins per $0.99, so $0.0090 a coin; 9,300 per $59.99, so
$0.00645) that is **$15 to $22 a night of product currency**, or $465 to $650 over thirty nights. If
instead it is paid as withdrawable earnings, 2,400 coins a night is $9.60 in cash at 250 coins per
dollar. **[judgement]** Pay it as a `PLATFORM_REWARD` (spendable, not withdrawable, per
`docs/AGENT_REWARDS.md`), because that keeps the cost inside the product and it is what the reward
reason codes were built for.

Be honest about what weeks one to four are: a host-driven product. Half the pool is paid supply. The
user-to-user matching that the whole design is for only becomes real at a few hundred concurrent. That
is normal in this category (Chamet and Bigo are host-driven by design) and it is not a failure, but
nobody should expect the pure stranger-to-stranger experience to carry the launch.

### 3.4 The thing that makes the empty queue survivable

The queue is empty sometimes. There is one design answer, and HUH already has it: **a live stream is
always running, and a person who cannot find a match can watch one.** That is what makes HUH not
just a random chat app. Three rules follow:

1. Never show a spinner and nothing else. If no partner is available in 15 seconds, offer the live
   streams that are on air, the text match at 1 coin, and a "tell me when the queue is busy" button
   that fires a notification at 21:00.
2. Hosts go on air on a schedule inside the window, so the fallback is never empty either.
3. The first match is free, for the first seven days of an account. Cost: a heavy new user doing ten
   video matches a day for a week spends 210 coins, which is $1.35 to $1.89 of retail value. That is
   the cheapest retention experiment available and it removes the worst first impression, which is
   being asked for coins before you have met anyone.

---

## 4. The first hundred, then the first thousand

### 4.1 The first cohort is not a marketing problem, it is Play's requirement

If Sam opens a personal Google Play developer account, Google requires a closed test with at least 12
testers opted in continuously for 14 days before the app can go to production [S12]. That is a
constraint, and it is also the dress rehearsal: the first cohort is 20 to 40 people, run like a launch,
in the 21:00 to 01:00 window, with hosts seeded, measured against the day-7 gates in section 6.

**[judgement]** Recruit 40 testers, not 12. Half of them should be would-be hosts (they have a reason
to show up every night), half ordinary users from the target audience. Twelve testers is the floor
that gets production access; forty is the number that tells you whether the loop works.

### 4.2 Where the first thousand come from, with no budget

Egypt's audience is on short video: TikTok reaches 57.5 million adults, 75.7% of the adult population
[S1]. That is the only channel that matters at this budget, and it is also the channel this category
grows on natively, because the content is the product: a real match, a real reaction, a gift
animation.

The order of effort:

1. **TikTok, organic, one account, daily.** 15 to 30 second vertical clips of real matches, in
   Egyptian dialect, with Arabic captions, ending on the app name. Three to five posts a day for four
   weeks. The format that works in this category is the reaction, not the feature list. **[judgement]**
   Expected: most clips do nothing, one or two carry the month. This costs time, not money.
2. **Ten micro-creators, 5K to 100K followers,** in comedy, "فضفضة" and chat niches. Pay in coins,
   gifts, host status and a revenue share, not cash. **[judgement]** A cash fee of a few thousand
   pounds buys one video; a host status buys a person who is in the app every night, which is supply
   as well as reach.
3. **Facebook groups and pages**, where the 51 million Egyptian Facebook users already are [S1]:
   groups for chat, friendship, and the governorate-level "أهالي" groups. Posting in groups is free and
   still works in Egypt in a way it no longer does in Europe. **[judgement]**
4. **Telegram and WhatsApp status.** Egypt runs on WhatsApp forwarding. A shareable invite link with a
   reason to open it ("ادخل 9 بالليل، في ناس مستنية") is worth more than a banner.
5. **Instagram Reels and YouTube Shorts**, reposting the same clips. Same work, three surfaces.

What I would not do at this stage: paid install campaigns, a big influencer, a press push. Section 7.

### 4.3 The referral loop, inside the coin economy

The code already has the machinery: `AGENT_REWARDS` with an `INVITATION` reason code, coins that can
be granted as a reward, and a rule that rewards land in the spendable balance and are not withdrawable
(`docs/AGENT_REWARDS.md`). **[judgement]** Build the user referral on the same rails, with three
rules:

- **Pay on activity, not on install.** 50 coins to the inviter and 50 to the invited, released when
  the invited account completes three matches. Paying on install buys installs; paying on matches buys
  users, and it also pushes the inviter to onboard the person properly.
- **Never tie a reward to a rating or a review.** Google Play's policy on incentivised ratings,
  reviews and installs prohibits exactly that [S19], and a rating bought this way is both a policy
  risk and a lie to the next user.
- **Cap it.** 10 invitations a month per account, so the loop does not become a coin farm. At 50 coins
  a side, 100 invites a month costs 5,000 coins, about $32 to $45 of retail value. Cheap enough to
  run for months.

The agent programme is the same loop with a job attached: agents earn for invitations and activity,
and their coins can be transferred to other accounts. **[judgement]** The first ten agents are worth
more than the first thousand installs, because each one brings a room.

### 4.4 What the app must do on day one so the first user does not bounce

**[judgement]** In order of how much it costs to get wrong:

1. **A match inside 60 seconds, or a live stream.** Not a spinner.
2. **No coin wall before the first match.** Free first match, free first week (section 3.4).
3. **Signup in under 30 seconds.** Phone OTP is the friction point in this market; if the app can show
   a live stream before the account is complete, it should. If it cannot, the OTP screen must be the
   best-designed screen in the app.
4. **Crash-free.** Firebase Crashlytics is wired in. A crash in the first session in this category is
   an uninstall, and in Egypt, a one-star review in dialect.
5. **Arabic that is actually Egyptian,** in the store listing, the notifications and the empty states.
   Ten languages shipped is fine; ten languages shown to a Cairo user is not.
6. **A visible reason to come back at 21:00.** A notification, a streak, or a host schedule. The app
   is a night product; say so.

---

## 5. Store presence: what actually moves installs here

### 5.1 The keyword evidence

I searched the Egyptian Play store in Arabic for the five obvious queries on 20 December 2026 [S17].
This is what ranks, and HUH appears in none of them, because it is not published:

| Query | Who ranks now | What that tells you |
|---|---|---|
| شات | ChatGPT, an Arabic chat app, WhatsApp, imo, Meet, Teams, Telegram | Broad, low intent, dominated by giants. Useless as a target. |
| دردشة فيديو | imo HD, Chatspin, Azar, WeLive, Olamet, Bling, Camsea (HOLLA), Joi, Chato | The commercial query. People typing this want exactly what HUH does. This is the one to own. |
| تعارف | Litmatch, Tinder, Waplog, Amar, Bumble, Muzz, PopUp, SuperLive, HalaMe | Dating intent, marriage intent, and the deepest-pocketed competitors. Wrong intent and the worst fight. Avoid. |
| بث مباشر | SuperLive, Bigo, JACO, YouNow, Yah Live, DAZN, Poppo, KICK, Avento | Live-TV intent mixed with live-streaming apps. Partly useful, mostly noise. |
| شات عشوائي | VentMeet (3.2), Chatspin, an Arabic text chat, ChatAlya, gagasoft (2.9), Chatous, Camsurf | Low volume, high intent, and held by weak apps with bad ratings. The easiest rank to take. |

So the title and the short description should carry **دردشة فيديو** and **شات عشوائي**, and should not
chase **تعارف**. The live side can carry **بث مباشر** in the long description. **[judgement]** A
title in the shape "HUH - دردشة فيديو وشات عشوائي" plus a short description naming live streaming and
gifts is the text that matters most in the whole launch, because Play indexes the title hardest.

Honest limit: there is no public source for Arabic Play search volume. Anyone who shows you a keyword
volume number for "شات عشوائي" is selling something. The evidence above is what ranks, which is the
part that can be checked.

### 5.2 The listing

**[judgement]** What matters, in order:

1. **The first two screenshots.** They decide the install. Real UI, real faces, Arabic text at a size
   that is readable on a 6-inch screen, and one promise per screenshot: "لاقي حد في ثواني", "لايف
   وهدايا", "اتكلم من غير ما تدفع في الأول".
2. **A 30-second video** showing a match connecting and a gift landing. Play auto-plays it at the top
   of the listing.
3. **The rating, not the description.** The competitors sit at 4.0 to 4.6 [S4]. A new app under 4.0 is
   invisible in the comparison, and Egypt's users read the reviews in dialect.
4. **Category: Social, not Dating.** Dating brings the wrong intent and the wrong competitors, and it
   is the harder policy conversation.
5. **18+ rating and content declarations done properly.** The app is adult; say so, and have the
   moderation answers ready, because an 18+ rating also removes it from some Play surfaces.

### 5.3 Rating strategy

- Ask for the rating after the **third completed call**, never on open, and never after a failed
  match. The Play in-app review API does this without leaving the app.
- Answer every review in Egyptian Arabic for the first three months. In this category the reviews are
  the product support channel.
- **[judgement]** A realistic target is 4.2 or better by day 60. Below 4.0, fix the product before
  spending another pound on reach, because the store will not forgive an early rating.

---

## 6. What to measure, and when

The app can now report eleven client events and two server events, built and shipped dark behind
`PRODUCT_ANALYTICS_ENABLED` (`docs/PRODUCT_ANALYTICS.md`): app open, signup, match started, call
started, call ended, stream started and ended, gift sent, purchase started, purchase completed, paid
media purchased, plus a server-side verified purchase and payout decision. Retention comes from
Firebase. There is no screen tracking and no per-user journey, by design.

**[judgement]** Turn the flag on before the closed test, and the Data safety form in before the flag
(`docs/PRODUCT_ANALYTICS.md` section 0 says the same thing).

### 6.1 The one number for day 7

**First-session match rate: the share of new users who get into at least one call in their first
session.** Target 60%. It is the only number that decides whether the rest can work: retention,
purchases and word of mouth all sit downstream of it, and unlike retention it is readable on day one
instead of day eight.

Why 60% and not 90%: the simulation says 90% of people who reach the queue get a call at 40
concurrent. The gap between 90% and 60% is onboarding, permissions, crashes and coin friction, and
that gap is exactly what the first month is for.

### 6.2 The dashboard for the first 30 days

| Metric | Source | Day-7 gate | Day-30 gate |
|---|---|---|---|
| First-session match rate | match_started / app_open | 60% | 75% |
| D1 retention | Firebase | 20% | 25% |
| D7 retention | Firebase | 8% | 12% |
| Nightly peak concurrency, 21:00 to 01:00 | backend | 40 | 100 |
| Sessions per user per week | app_open | 2 | 3 |
| First purchase within 7 days | purchase_verified | 0.5% | 1% |
| Crash-free sessions | Crashlytics | 99.5% | 99.7% |
| Reports per 1,000 calls | backend | under 5 | under 3 |

For calibration, the industry benchmarks are brutal: cross-category day-1 retention averages 28.3%,
day 7 17.9%, day 30 7.9% (OneSignal), and AppsFlyer puts Android day-1 at 20.3% and day-30 at 2.1%
[S11]. Egypt is the hardest market in that data set: it has the lowest iOS day-1 retention of any
country in AppsFlyer's 2025 benchmark, at 11.95% [S11]. **[judgement]** So a 20% D1 in Egypt is not a
weak result, it is above the market, and 25% would be a strong one.

### 6.3 The vanity list

Ignore these for the first 90 days: total installs, registered accounts, TikTok views without an
install attribution, average session length (it rises when the app is broken and people leave it
open), follower counts, and the Play rating on its own. None of them tells you whether a person who
opened the app met anybody.

### 6.4 Kill criteria

**[judgement]** At day 14, if first-session match rate is under 40% and D1 is under 12%, stop all
acquisition work and fix the loop. At day 30, if peak concurrency has not grown for two consecutive
weeks with the same marketing effort, the problem is the product or the hour, not the reach.

---

## 7. What not to spend on yet

**[judgement]** Each of these is money that buys nothing at this stage, and some of it buys damage:

1. **Paid install campaigns.** At 1,500 DAU with 1% of users buying, revenue is around $75 a month
   (1,500 x 1% x $5). Any cost per install above a few piastres loses money, and bought installs that
   bounce teach Play's ranking that the listing is bad. The store punishes what the ads buy.
2. **A big influencer.** One post from a million-follower account costs more than the whole seeding
   budget for a month and delivers a spike the queue cannot hold, which produces exactly the empty
   first session this plan exists to avoid.
3. **Buying installs, reviews or ratings.** Against Play policy, and the reviews are the one thing
   users in this category actually read.
4. **An iOS build.** Egypt is Android-first; the same 1,500 users are worth more on one platform with
   one queue.
5. **More languages.** Ten are in the build. Promoting ten at launch divides the pool by ten
   (section 3.1). Arabic first, others after the pool is deep.
6. **Server capacity beyond the measured 150 concurrent.** The box already holds 150 and the launch
   needs 40 to 100. Spend on capacity when the queue is full, not before.
7. **ASO tool subscriptions, PR agencies, brand identity work, a launch event.** None of them moves
   the number that matters by day 7.
8. **Cash payouts to hosts before there is revenue.** Pay in coins, which is a cost inside the
   product; cash withdrawals turn a marketing cost into a liability while the app is still unproven.

---

## 8. Risks that can sink this, in order

1. **Egypt restricts app-based calls.** VoIP is licensed rather than banned in Egypt, and providing a
   telecom service needs an NTRA licence under Law 10 of 2003 [S14]. Separately, voice and video calls
   over WhatsApp, FaceTime and similar apps have been restricted on Egyptian mobile networks for
   years, intermittently, and the regulator's late-2024 plan to lift that had not taken effect by May
   2025 [S13][S15]. As of 9 November 2026 there was no official text lifting it [S13]. **This is the
   single biggest technical risk to the product in its home market, and it is not a code problem.**
   What to do before spending anything: test a real LiveKit call on Vodafone, Orange, Etisalat and WE
   mobile data, in Cairo and outside it, and configure TURN over TCP 443 so media has a path that looks
   like ordinary web traffic. If calls are blocked on mobile data, the launch is Wi-Fi-first, which
   changes the shape of the whole plan.
2. **Moderation and the 18+ surface.** A video chat app with strangers needs a moderation provider and
   a CSAM reporting path before it meets the public. The repo says production refuses to start without
   a moderation provider or an explicit local heuristic (`docs/PRODUCTION_READINESS.md`). The
   provider choice and budget are still open, and they are a launch blocker, not a nice-to-have.
3. **No legal entity, no domain, no Play account type decided.** The Data safety form needs a working
   account-deletion URL, which needs a domain, which needs an entity for the legal pages. Play's
   personal-account route also adds the 14-day closed test [S12].
4. **Backend capacity is 150 concurrent, measured, on one instance** (`docs/LOAD_TEST_2026-12-18.md`).
   That is enough for this plan and not enough for the plan after it. It is also a hard ceiling that
   must be watched nightly, because the failure mode above it is a p95 that breaks.
5. **The name.** An app called **Ayar - Chat & Play** sits at number 24 on Egypt's top-grossing social
   chart [S2], and HUH's Android package is `com.aistudio.ayer.live`. **[judgement]** Users searching
   for one will find the other, and Play's "similar apps" will happily connect them. That is free
   traffic of the wrong kind. It is worth deciding whether the package stays (it cannot change after
   the first upload) before the first upload.
6. **Hosts paid in coins are a product cost, hosts paid in cash are a liability.** Keep seeding in
   non-withdrawable rewards until revenue exists (section 3.3).
7. **Nothing has run on a real phone yet.** Every number in this plan assumes the app works on a real
   device on a real network. That test comes before any of it.

---

## 9. The first 30 days, in order

**[judgement]** Sequence, with the owner of each step:

| When | What | Owner |
|---|---|---|
| Days 1 to 3 | Real-phone test on Egyptian mobile networks, all four carriers, calls and streams. TURN over 443 configured. | Sam and Instinct |
| Days 1 to 5 | Moderation provider chosen and keyed; Data safety form and legal pages finished; domain bought; Play account type decided; package name decision. | Sam |
| Days 3 to 7 | Product analytics flag on; the 11 events verified in Firebase; the day-7 dashboard built. | Instinct |
| Days 5 to 10 | Closed test opens with 40 testers, half of them would-be hosts; seeding starts, 20 hosts a night, 21:00 to 01:00. | Sam and Instinct |
| Days 10 to 20 | Closed test runs continuously (Play needs 14 days); fix what the match-rate number says is broken; free first week and free first match shipped. | Instinct |
| Day 15 | First read of the day-7 gates on the closed cohort. If first-session match rate is under 60%, the launch waits. | Sam and Instinct |
| Days 20 to 24 | Production access applied for; store listing written with the keyword findings in 5.1; screenshots and video made. | Sam and Instinct |
| Days 24 to 30 | Production launch, Egypt only, 21:00 to 01:00, 20 hosts a night, TikTok posting starts the same week. | Sam and Instinct |
| Day 37 | Day-7 read on the public launch against section 6.2. Decide: push, fix, or hold. | Sam |

---

## 10. Sources

- **S1** DataReportal, *Digital 2027: Egypt*, published 5 November 2026 (data October 2026).
  https://datareportal.com/reports/digital-2027-egypt
- **S2** Similarweb, *Top Grossing Social Android Apps Ranking in Egypt*, last updated 13 December
  2026. https://www.similarweb.com/top-apps/google/egypt/social/top-grossing/
- **S3** Similarweb, *Top Social Android Apps Ranking in Egypt* (usage), last updated 16 December
  2026. https://www.similarweb.com/top-apps/google/egypt/social/top-free/
- **S4** Google Play listings, Egypt storefront, read 20 December 2026: Azar
  `com.azarlive.android`, Chamet `com.hkfuliao.chamet`, Poppo Live `com.baitu.qingshu`, Bigo Live
  `sg.bigo.live`, Litmatch `com.litatom.app`, Hay `com.hay.android`.
- **S5** AppGazers, *Chamet Android App Revenue 2026*, updated 19 December 2026.
  https://appgazers.com/reports/apps/android-com.hkfuliao.chamet
- **S6** OutEarn, *Azar: Video Chat, Meet Friends, Google Play*, reading as of 21 November 2026.
  https://outearn.app/app/google/com.azarlive.android
- **S7** AppGazers, *Poppo Live Android Revenue 2026*, updated 19 December 2026.
  https://appgazers.com/reports/apps/android-com.baitu.qingshu
- **S8** OutEarn, *Litmatch, Google Play*. https://outearn.app/app/google/com.litatom.app
- **S9** Peekly, *Tango: Live Stream, Video Chat*, December 2026.
  https://peekly.app/apps/0a3d8f34-6878-44ba-b84b-cb285c25dd24
- **S10** Sensor Tower, *Top 5 Social Apps in the Middle East: Q4 2025 Performance*, January 2026.
  https://sensortower.com/blog/2025-q4-unified-top-5-social-apps-revenue-mid-east-6009e912241bc16eb8566eef
- **S11** getstream.io, *App retention guide* (OneSignal and AppsFlyer benchmarks), read 20 December
  2026. https://getstream.io/blog/app-retention-guide/
- **S12** Google Play Console Help, *App testing requirements for new personal developer accounts*,
  read 20 December 2026. https://support.google.com/googleplay/android-developer/answer/14151465
- **S13** eSIM Check, *WhatsApp calls in Egypt 2026: do they work?*, 9 November 2026.
  https://www.esimcompatibilitychecker.com/blog/whatsapp-calls-in-egypt-2026-do-they-work.html
- **S14** ContactCenter.me, *Is VoIP legal in Egypt? NTRA licences and call centers*, 7 December 2026.
  https://contactcenter.me/answers/is-voip-legal-in-egypt/
- **S15** Freedom House, *Freedom on the Net 2025: Egypt* (period 1 June 2024 to 31 May 2025).
  https://freedomhouse.org/country/egypt/freedom-net/2025
- **S16** The HUH repo, read 20 December 2026: `docs/PURCHASABLES.md`, `docs/SPEND_JOURNEY.md`,
  `docs/LOAD_TEST_2026-12-18.md`, `docs/PRODUCT_ANALYTICS.md`, `docs/AGENT_REWARDS.md`,
  `docs/CAPACITY_LIMITS.md`, `docs/FLAG_REGISTER.md`, `docs/GEO_SEO_STRATEGY.md`.
- **S17** Google Play search results, Egypt storefront, Arabic queries (شات، دردشة فيديو، تعارف، بث
  مباشر، شات عشوائي), read 20 December 2026.
- **S18** Sensor Tower, *Top 5 Social Networking Apps in the Middle East: Q4 2025*, January 2026.
  https://sensortower.com/blog/2025-q4-unified-top-5-social-networking-revenue-mid-east-600b30a6241bc16eb80bb51d
- **S19** Google Play Console Help, *User Ratings, Reviews, and Installs*, read 20 December 2026.
  https://support.google.com/googleplay/android-developer/answer/9898684 ; and Google Play's policy
  on incentivised ratings, reviews and installs,
  https://android-developers.googleblog.com/2017/06/google-plays-policy-on-incentivized.html

---

## Appendix A: the cold-start simulation

Purpose: to put a number on "how many people must be online at once" instead of guessing. Code is
short enough to re-run; it is a queue simulation, not a market model.

Assumptions, all of them mine and all changeable:

- Arrivals are Poisson. Each user arrives once, may retry up to three times, and re-enters the queue
  after a call with probability 0.5.
- 30% of the pool is female.
- 65% of men filter to women only; women accept anyone; men who do not filter accept anyone.
- Patience: a user waits an exponentially distributed time with a mean of 45 seconds, then closes the
  app.
- Call length: exponential, 4 minutes for men, 2 minutes for women (women skip faster).
- Matching is first-in-first-out within the compatible set. There is no geographic or language
  filtering inside a run, so the results are the best case; section 3.1 explains what fragmentation
  costs.
- Each reported row is the mean of repeated runs of one hour of simulated time, discarding the first
  and last ten minutes.

What the model does not include: users who come back later the same night, hosts, paid gifts, live
streams, or any effect of call quality. It is a floor on what the queue needs, not a forecast of
retention.
