# The user's spend journey in HUH

Read from the code on 4 December 2026: `backend/src/ledgerStore.js`, `server.js`,
`realtimeEngine.js`, `callEngine.js`, `gifts.js`, `playBillingVerifier.js`, `ranks.js`,
`spendPricing.js`, and the app's `AyerViewModel.kt`, `WalletStoreScreen.kt`, `MainActivity.kt`.
**No economy number was changed to write this.** Every recommendation says whether it is a code
fix, a product decision for the owner, or a pricing/economy decision.

## 0. What a coin is worth: two different prices

| | Rate | Source |
| --- | --- | --- |
| Buying coins (smallest pack) | 110 coins / $0.99 = **$0.0090 per coin** | `playBillingVerifier.js` `pkg_100` |
| Buying coins (largest pack) | 9300 coins / $59.99 = **$0.00645 per coin** | `pkg_7500` |
| Withdrawing earned coins | 250 coins / $1.00 = **$0.0040 per coin** | `COINS_PER_USD` in `ledgerStore.js` |

So a coin a host earns is worth 44–62% of the cheapest coin they could buy. That is not a bug,
but it decides what every percentage in the app actually means: a "50% host share" of a gift is
**≈31% of the money the sender spent**, because the remaining coins are withdrawn at a lower rate
than they were bought. Worth knowing before tuning any split.

## 1. Stage 0 — Free coins (the habit loop)

What the code does today:

| Source | Amount | Limit |
| --- | --- | --- |
| Daily bonus | 10 coins | Once per 24h per account **and** per device (`claimDailyBonus`) |
| `mission_stream` (watch a stream) | 10 coins | Once per day, server must have recorded the activity |
| `mission_matches` (complete a match) | 10 coins | Once per day, requires a *paid* match to have completed |
| `mission_gifts` (send a gift) | 5 coins | Once per day, requires a *paid* gift |
| Daily cap | — | 25 coins per account and per device per day |

Reading of this:

- The three missions total exactly 25 coins, which is the daily cap. A user who does everything
  gets exactly the cap and cannot earn more that day: the ceiling binds on the most engaged
  users, which is the wrong way round.
- `mission_gifts` pays 5 for a gift that costs 5 (`gift_rose`). It is a social nudge, not a
  reward, and the UI does not say so.
- `mission_matches` is the useful one: it pays free coins for a paid action, so it is the only
  loop that can convert a free user into a spender.
- The daily bonus uses a rolling 24h cooldown, not a calendar day, so the claim time drifts
  later every day and eventually skips a day for a user who claims at bedtime.

**Recommendations**
- **[ECONOMY — IN FORCE at 30, see section 7] Let the cap sit above the mission total** (missions pay
  25) so a fully engaged user is never told "you are at the limit". Effect: removes a
  demotivating message from the most engaged users. Risk: none to revenue, it is free coins.
- **[CODE] Show the next claim time on the daily card** instead of failing with
  `DAILY_BONUS_COOLDOWN` after the tap. The data is already in the error
  (`nextAvailableAtMs`); the app throws it away.
- **[HIS DECISION] Calendar-day reset instead of rolling 24h** for the daily bonus. Friendlier,
  but it changes when coins are issued and makes the cap easier to game across timezones.

## 2. Stage 1 — The first paid moment

What the code does today:

- **The whole app is behind age verification** (`MainActivity.kt`: `canEnterMain` requires
  `ageVerified`). So a user cannot buy coins and then discover they cannot spend them. Good, and
  worth keeping: the alternative funnel (money in, spend blocked) is the worst case and it does
  not exist here.
- The **cheapest entry point is a TEXT match at 1 coin** (`MATCH_COSTS.TEXT`), but the app opens
  with **VIDEO selected** (`_selectedChatType = MatchChatType.VIDEO`, 3 coins). The cheapest way
  to try the product is not the default, and nothing in the match screen suggests trying TEXT
  first.
- When the balance is short, the app shows a notice and stops: "رصيدك غير كافٍ! تحتاج X نقطة…"
  (`AyerViewModel` line ~757). There is **no path from that message to the store**, even though
  the gift sheet has one (the coin badge opens the store).
- There is **no first-purchase incentive anywhere in the code**: no bonus, no promo, no
  discounted pack (`grep` for promo/coupon/first_purchase returns nothing). The only pull toward
  a first purchase is hitting zero balance mid-action.

**Recommendations**
- **[CODE] Make every "not enough coins" message open the store.** One line per site (match,
  gift, paid media), and the user already has intent at that moment. Highest expected effect of
  anything in this document, zero economy change.
- **[HIS DECISION] Default the match screen to the cheapest type for a user who has never paid**
  (or show "جرّب مجاناً: 10 مطابقات كتابية من مكافأتك اليومية"). The daily bonus of 10 coins
  already buys ten TEXT matches; the product just does not say so.
- **[ECONOMY — IN FORCE at +20% capped at 500 coins, see section 7] A first-purchase bonus** is the standard
  lever and the code has a clean place for it: `creditPlayPurchase` already knows whether the
  account has purchased before. Needs a decision on size and on whether it is once per account
  or per device.

## 3. Stage 2 — Repeat spend

| Spend | Price | What the code does | Drop-off risk |
| --- | --- | --- | --- |
| Match | VIDEO 3 / VOICE 2 / TEXT 1, +2 per filter | Hold → capture on match, release on failure/leave/expiry; partner refunded if the second capture fails | A user who queues and never matches gets the coins back (good), but waits with no visible "coins held" state |
| Gift | 5 / 15 / 50 / 100 / 300 / 600 (admin-priced) | Split to host/agent/platform, idempotent, public feed entry | The sheet closes on send; the sender sees the animation but never their new balance unless they open the wallet |
| Paid image | 1–5000, set by the seller | Charge, then deliver; idempotent per message | No preview before paying and no refund path if the image disappoints: a trust risk, and the single biggest price outlier in the app (5000 coins ≈ $32–45 for one image, 8× the most expensive gift) |
| Call minutes | 5 per started minute, caller only | Server clock, charged from the sweep, ends the call when unaffordable | **The end is silent**: `AyerViewModel` has no branch for `OUT_OF_COINS`, so the user sees the generic "the call ended" notice with no reason and no offer to top up |

**Recommendations**
- **[CODE] Tell the user why a call ended.** Add the `OUT_OF_COINS` branch, and warn at one
  minute of balance left. This is the clearest missing piece in the whole journey: the app takes
  the user's money, then ends the call without a word.
- **[CODE] Show the balance after a gift** (the wallet refresh already happens; surface the new
  figure in the same animation area).
- **[HIS DECISION] A refund or "report this paid image" path.** Without one, the paid-media
  feature asks the buyer to trust an unseen image from a stranger at up to $32–45.
- **[ECONOMY — IN FORCE as a server-enforced 600-coin ceiling, see section 7] Reconsider the paid-media ceiling.** It is 8× the top gift and 1000×
  the cheapest, with no preview. A lower ceiling (or a required preview thumbnail) would cut the
  trust cost of the first purchase.

## 4. Stage 3 — The high spender

What exists: packages up to 9300 coins for $59.99, gift tiers up to LEGENDARY 600, and a rank
score computed from purchases ×1, spend ×2, gifts sent ×5, gifts received ×3, calls ×4 with tiers
at 0 / 500 / 2 000 / 6 000 / 15 000 / 40 000.

What is missing, from the code:

- **Rank has no reward.** It renders as a chip on the profile and a number on the public profile;
  nothing in the code gives a tier any benefit: no discount, no visibility boost, no badge on
  the gift, no early access.
- **The only profile-visibility product has no price.** `BOOST_PROFILE` is refused by design
  (`ENTRY_TYPE_NOT_PRICED`) and no screen sells it, so there is no sink for a user who wants
  attention rather than gifts.
- **There is no recurring product.** No subscription, no VIP, nothing that charges monthly; the
  whale path is capped by how many gifts they feel like sending.
- **The gift ceiling is 600 coins** while a single paid image can cost 5000: the product
  monetises a stranger's DM more aggressively than the public celebration, which is the opposite
  of the social loop the app is built around.

**Recommendations**
- **[ECONOMY — IN FORCE as a 2%-per-tier gift discount, see section 7] Give rank something concrete**. Rank is already computed, stored and displayed;
  it is the cheapest retention lever available and needs no new data.
- **[HIS DECISION] Price the profile boost.** The entry type, the ledger bucket and the refusal
  path already exist; it needs one number and one screen. This is the natural next sink for a
  high spender.
- **[HIS DECISION] A monthly product** (for example a badge plus a coin allowance) is the only
  path to predictable revenue. It needs a Play subscription SKU, which is provider wiring, so it
  is his call and his console work.

## 5. Price coherence: what one coin buys

| Context | Coins | In dollars (cheapest / priciest pack) |
| --- | --- | --- |
| One TEXT match | 1 | $0.006 – $0.009 |
| One VOICE match | 2 | $0.013 – $0.018 |
| One VIDEO match | 3 | $0.019 – $0.027 |
| One VIDEO match with both filters | 7 | $0.045 – $0.064 |
| One call minute | 5 | $0.032 – $0.045 |
| Cheapest gift | 5 | $0.032 – $0.045 |
| Top gift (LEGENDARY) | 600 | $3.9 – $5.5 |
| Most expensive paid image | 5000 | $32 – $45 |

Two incoherences worth a decision:

1. **A call minute (5 coins) costs more than an entire VIDEO match (3 coins).** A ten-minute call
   is 50 coins, 16× a match. If calls are the premium product that is fine, but the app never
   says so, and the per-minute price is the one number a new user meets while already talking.
2. **Paid media is priced 8× above the top gift** while being the least trusted purchase in the
   app (unseen image, from a stranger, no refund). Either the ceiling comes down or the trust
   features come up.

## 6. Priority order

1. **[CODE]** "Not enough coins" opens the store, everywhere. No economy change, biggest effect.
2. **[CODE]** Say why a call ended, and warn before it does.
3. **[ECONOMY]** Let the daily free cap sit above the mission total (30 vs 25).
4. **[HIS DECISION]** A first-purchase bonus, and a cheaper default match type for a new user.
5. **[ECONOMY]** Give rank a real benefit; it is already built.
6. **[HIS DECISION]** Price the profile boost (a sink that already exists in code).
7. **[HIS DECISION]** A refund path for paid images, and a decision on the 5000-coin ceiling.
8. **[HIS DECISION]** A monthly product, which needs Play console work.

Nothing in 1–3 changes a price; 4–8 need the owner's decision and are listed with the code
already in place so the change is small once decided.

## 7. Economy decisions in force (one edit each)

These are decided and implemented, not proposals. Each one lives in exactly one place in the code,
with the reasoning and the alternative next to it. Nothing here changes what a user pays in real
money: every price in currency still comes from Play or the admin console, and the app never sets
one.

| Decision | Value in force | One edit | Why this value | The alternative, if reversed |
| --- | --- | --- | --- | --- |
| Daily free cap above what the missions pay | 30 coins per day (missions pay 10 + 10 + 5 = 25) | `DAILY_FREE_REWARD_CAP_COINS` in `backend/src/ledgerStore.js` (carried into `DEFAULT_ECONOMY_CONFIG.dailyFreeRewardCapCoins`) | The most engaged user should never be told "you are at the limit" right after doing everything | A cap equal to the mission total (25) makes the ceiling bind exactly on the most engaged users |
| First purchase bonus | +20% on the first pack, capped at 500 coins | `FIRST_PURCHASE_BONUS_PERCENT` and `FIRST_PURCHASE_BONUS_MAX_COINS` in `backend/src/ledgerStore.js`; `FIRST_PURCHASE_BONUS_PERCENT=0` disables it without a deploy | Gives a free user a reason for the first purchase, and the ledger already knows which token is the first | A larger percent (30-50%) costs more per first buyer; a smaller one is barely visible |
| Rank benefit | Gift price discount, 2% per tier above Bronze, capped at 10% (Silver 2%, Gold 4%, Platinum 6%, Diamond 8%, Legend 10%) | `giftDiscountPercentForIndex` and `GIFT_DISCOUNT_MAX_PERCENT` in `backend/src/ranks.js`; `RANK_GIFT_DISCOUNT_ENABLED=false` turns it off | The user pays less, never more, so it is reversible without anyone losing money. Rank was already computed and displayed and bought the account nothing | A visibility benefit (badge, colour, feed priority) instead of a discount |
| VIP monthly subscription value | $4.99 per 30 days for 700 coins plus one 100-coin 24-hour profile boost (so 800 coins' worth); the recurring price must beat the 615 coins a one-off $4.99 pack gives | `SUBSCRIPTION_PLANS` in `backend/src/subscriptions.js` (priceUsd, periodDays, coinsPerPeriod, includesMonthlyBoost); boost price and length in `backend/src/boost.js` | A recurring product has to be worth committing to or nobody subscribes and the lever is decorative | 615 coins (no better than the one-off pack), or a discount perk instead of the boost |
| Paid-video price floor | 50 coins | `PAID_VIDEO_MIN_PRICE_COINS_DEFAULT` in `backend/src/paidVideo.js`; `PAID_VIDEO_MIN_PRICE_COINS` moves it | Stops a 1-coin race to the bottom without making a first paid video a big decision, and sits well under the 600 ceiling | No floor (paid video stayed closed until a number was set by hand), or a floor of 1, which makes the tier meaningless |
| One outgoing call per account | 1 at a time; a second ring is refused with `CALL_ALREADY_IN_PROGRESS` (409) and nothing is charged | `maxOutgoingPerUser` in `backend/src/callReliability.js`, overridable with `CALL_MAX_OUTGOING_PER_USER` (1..5) | A double tap or a second ring would otherwise tie up two calls, bill two clocks and leave one ringing nobody. It also stops one account holding two calls | 2 or more concurrent outgoing calls (no product reason found), or no limit, which is what the code did before |
| Buyer refund window for paid media | 24 hours from the purchase | `PAID_MEDIA_REFUND_WINDOW_HOURS` in `backend/src/paidMediaRefund.js` | A day is long enough to notice a failed delivery and short enough that the content has not been consumed for a week first. A takedown refund ignores the window: the platform removed the content, not the buyer's choice | A week (7 days) invites refund-after-consumption; an hour misses a failure the buyer only sees later |
| Refunds per buyer | 1 per rolling 30 days, across every refund type | `PAID_MEDIA_REFUNDS_PER_MONTH` and `PAID_MEDIA_REFUND_MONTH_DAYS` in `backend/src/paidMediaRefund.js` | Without a cap, a buyer and a cooperating seller can farm the platform's absorbed shortfall once a day. One a month still covers an honest bad purchase | 2-3 a month costs more per farming account; zero removes the buyer's only remedy |
| Who pays a refund | The seller first out of host earnings, never below zero; the platform absorbs the shortfall and records it in `PLATFORM_ABSORBED_REFUNDS` | `_refundOneBuyerSync` / `_refundOneBuyerTx` in `backend/src/ledgerStore.js` | The seller keeps the upside of a sale, so the seller carries the downside first; the buyer is made whole even when the seller already spent the earnings | The platform pays everything (bad sellers cost nothing and stay), or the seller pays everything (host earnings go negative, which the ledger forbids) |
| Buying a boost while one is running | Refused with `BOOST_ALREADY_ACTIVE` (409) and the current expiry; nothing is charged | the guard in `POST /api/wallet/spend` in `backend/src/routes/wallet.js` | A boost is the newest boost charge plus 24 h, so a second purchase inside the window would take 100 coins and move the expiry to now + 24 h, destroying whatever time was left. Refusing keeps the buyer's coins and tells them when to come back | Extending instead (expiry = current expiry + 24 h) would be more generous, but it stacks invisibly and makes "active until" harder to explain; if that is wanted, it is a change to this guard and to `boostExpiryFrom` |
| Paid-media price ceiling | 600 coins, equal to the top gift | `PAID_VIDEO_MAX_PRICE_COINS_DEFAULT` in `backend/src/paidVideo.js`; `PAID_VIDEO_MAX_PRICE_COINS` moves it | The most expensive private item cannot cost more than the loudest public celebration, and a buyer pays for an unseen video from a stranger with no refund path. Enforced on the server, so a modified client cannot exceed it | 1000 coins (round, room for a longer video), or no ceiling, which is what the code did before |

Paid video is still offered only when `PAID_VIDEO_ENABLED=true`; the floor and ceiling apply once it
is on. Still with the owner: the Play Console SKU for a monthly product (the code side is behind a
flag and one constant).
