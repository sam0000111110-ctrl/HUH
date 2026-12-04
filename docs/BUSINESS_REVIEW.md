# HUH business review: the economy as it now stands

A money review of the whole monetization setup after the spend-journey changes
(#121-#127 and the VIP subscription branch). Analysis and recommendations only:
no price or behavior is changed here. Numbers come from the code (`ledgerStore.js`,
`playBillingVerifier.js`, `boost.js`, `subscriptions.js`, `callEngine.js`) and
`docs/PURCHASABLES.md` / `docs/SPEND_JOURNEY.md`. Where a number depends on a
provider Sam has not wired yet, it is marked **[ASSUMPTION]**.

## 1. The two exchange rates, and why the business exists between them

The app sells coins for dollars and buys coins back for dollars. Everything else
is packaging.

**Cash-in (what a user pays per 1,000 coins, after Google's 30% Play cut):**

| Pack | Price | Coins | Gross / 1k | Net / 1k |
| --- | --- | --- | --- | --- |
| pkg_100 | $0.99 | 110 | $9.00 | $6.30 |
| pkg_550 | $4.99 | 615 | $8.11 | $5.68 |
| pkg_1200 | $9.99 | 1,400 | $7.14 | $5.00 |
| pkg_3000 | $24.99 | 3,600 | $6.94 | $4.86 |
| pkg_7500 | $59.99 | 9,300 | $6.45 | $4.52 |

**Cash-out (what the platform pays a host/agent per 1,000 coins earned):**
250 coins = $1, so **$4.00 / 1k** (`COINS_PER_USD = 250`). The code comment is
the whole business model in one line: $0.0040/coin out is deliberately below the
$0.004515/coin the platform nets on the biggest pack. Every coin that enters the
economy is worth more coming in than going out, even at the worst exchange rate.

**Payment rails are decided (owner, 2026-12-04):** cash-in is Google Play Billing for all
in-app purchases; cash-out of host/agent earnings will go through an Egyptian PSP (company
not yet named), whose fees are not in these numbers because the provider is not chosen yet.

**[ASSUMPTION] Google's cut is 30%.** If Sam enrolls in the Play Small Business
Program (15% on the first $1M/year, and subscriptions are billed at 15%
regardless), every net number above improves by ~21%. That enrollment is his
console action and is effectively free margin.

## 2. What each product earns per 1,000 coins spent

Not all spends are equal, because the payout obligation differs per product.

| Product | Who is paid when 1,000 coins are spent | Payout obligation | Platform margin (worst / best pack) |
| --- | --- | --- | --- |
| Call minutes (5/min, caller pays) | Nobody | $0 | ~$4.5-6.3 minus LiveKit (below) |
| Profile boost (100/24h) | Nobody | $0 | ~$4.5-6.3, near 100% |
| Stream gift | Host 50%, agent 20%, platform 30% | $2.00 + $0.80 = $2.80 | $1.72 / $3.50 (38-56%) |
| Paid image (cap 1000) | Seller 100%, platform 0% | $4.00 | $0.52 / $2.30 (8-36%) |
| Free coins (daily 10 + missions 25, cap 30/day) | Same as above when spent | up to $4.00 | Negative: pure cost |

Call minutes are the strongest product and paid images are the weakest. That
ordering matters for every decision below.

**LiveKit cost per call minute [ASSUMPTION, LiveKit Cloud "Ship" pricing,
livekit.com/pricing]:** connection $0.0005/participant-minute and downstream
bandwidth $0.12/GB. A 1:1 voice minute costs roughly $0.0011 (two connections,
~0.9 MB); a video minute roughly $0.004 (two connections, ~22 MB at 1.5 Mbps
each way). Against 5 coins/min of revenue (net $0.023-0.032 at pack rates),
that is an 83-97% gross margin. Calls are safe at any realistic volume.

**Live streaming is the expensive direction.** A stream with 100 viewers at
1 Mbps costs about $3/hour in connection minutes plus ~$0.08/hour in bandwidth.
Viewer minutes are not billed to anyone, so streams are paid for entirely by
gifts. This is fine while streams monetize, and is the place to watch first if
infra costs ever surprise.

## 3. The money flows, end to end

1. **User buys coins** on Play. Google takes 30%; the ledger credits the pack.
   First purchase adds 20% (max 500 coins) of free coins.
2. **Free coins** enter separately: daily bonus 10 + missions 25, capped at
   30/day/account (and tracked per device).
3. **Coins leave** as matches (1-7), call minutes (5/min), gifts (5-600),
   paid images (<=1000), boosts (100), or sit as balance.
4. **Hosts and agents earn** their split of gifts and 100% of paid-image sales.
   Earnings convert at 250 coins = $1, minimum payout 500 coins ($2), 24h hold.
5. **Boosts, call minutes, matches and subscriptions** never become anyone's
   earnings. They are pure platform revenue.

## 4. Margin per paying user, honestly

A paying user who spends on gifts and calls is comfortably profitable:
worst case (biggest pack, all gifts) the platform nets ~38% of the coin value
after payout obligations, before LiveKit; best case (small pack, call-heavy)
above 90%.

The thin edge is the intersection of three levers, all live now:

- the **biggest pack** nets $4.52/1k,
- **paid images pay the seller 100%** ($4.00/1k obligation),
- the **first-purchase bonus** adds up to 500 coins that carry the same
  obligation and zero revenue.

A whale who buys the 7500 pack and spends it entirely on one seller's images
leaves the platform $0.52/1k (11%). That is still positive, deliberately, but
it is the thinnest margin in the app and it is also the fraud surface (below).

## 5. Free coins: the controlled leak

Max free issuance is 30 coins/day = ~900/month = **$3.60 of payout value per
account per month** if every coin reaches a cash-out. This is the app's only
structurally negative flow. It is acceptable as marketing while three things
stay true:

1. the cap holds at 30 (it does, server-side),
2. per-device claim tracking holds (it exists),
3. cashing out needs a host account, 500+ coins and a 24h hold, which is
   friction a farm has to clear per account.

The abuse pattern to watch is a **self-dealing ring**: free accounts grind the
daily 30, gift them to one host account, and cash out. 30/day x 30 days = 900
coins = $1.80/month per bot account at the 50% host share. The mitigation is
not a price change but a metric: flag hosts whose gift income comes mostly from
accounts that never bought anything. Recommended as a follow-up admin report;
it is not built.

## 6. Price coherence after the changes

The incoherences the audit flagged are mostly fixed:

- Match < call minute: a VIDEO match is 3 coins, a call minute is 5. Calls are
  positioned as the premium product, which the margin table supports.
- Paid images capped at 1000 (was 5000): the top gift is 600, so an image is
  no longer priced 8x above the public celebration.
- The gift ladder (5/15/50/100/300/600), boost (100) and image cap (1000) now
  sit in one sensible order of magnitude.

One remaining incoherence, and it is a decision, not a bug: **paid images pay
the seller 100% while gifts pay 50-80%.** A seller will always prefer selling
an image over receiving a gift, and a buyer laundering coins to a colluding
"seller" moves value at 100% with no platform cut. Every comparable platform
takes a cut on media sales. Taking even 20% would double the worst-case margin
on this product and close most of the laundering incentive.

## 7. The subscription, before it is switched on

$4.99/month for 700 coins + one free 24h boost.

- Net of 30%: $3.49. The 700 coins carry up to $2.80 of payout obligation if
  spent entirely on paid images, so worst-case margin is **$0.69/month (20%)**;
  on gifts ~$1.40 (40%); on calls/boosts nearly all of it.
- **[ASSUMPTION] Subscriptions are billed by Google at 15%, not 30%**, in which
  case net is $4.24 and the worst case rises to $1.44 (34%).
- The free boost costs nothing real (boost has no payout obligation) but is
  perceived value. Good design.
- The allowance is 14% more coins than the equivalent one-off $4.99 pack (615).
  That is a fair recurring incentive and not dangerous.

The subscription is worth switching on once the Play SKU exists. Its margin is
thin only in the paid-image worst case, which is the same argument as section 6.

## 8. Risks, ranked

1. **Paid-image collusion / laundering (100% seller share, no refund lever).**
   The lowest-margin product is also the only one with no platform cut and no
   refund path. A refund lever is designed but blocked on one unanswered
   decision: who absorbs it (seller / platform / split). Until that exists, a
   reported scam image costs the platform or the buyer with no mechanism.
2. **Free-coin self-dealing rings** (section 5). Bounded at ~$1.80/account/month
   but scales with bots; needs the monitoring report, not a code change.
3. **First-purchase bonus farming**: 500 free coins need a real ~$25 purchase,
   so the bonus is roughly break-even as CAC, but it is per account, not per
   device. Multi-account + the bonus + paid-image cash-out is the compound
   version of risks 1+2.
4. **Live-stream infra cost at scale** (section 2): unmonetized viewer hours
   are pure cost. Fine today; needs a cost dashboard before a big launch push.
5. **Play void/refund reconciliation exists** (`playReconciliation.js`), so
   bought-then-refunded coins are already clawed back. This is good and was
   verified in code.

## 9. What needs Sam's decision

1. **Paid-image refund absorption** (already asked twice): seller, platform,
   or split. Recommended: seller's earnings when covered, platform otherwise,
   seller flagged, one refund per buyer per month.
2. **Platform cut on paid images** (new, from section 6): keep 0% or take a
   cut. Recommended: 20-30%, matching gifts minus agency. This is a money
   behavior change and is his call, not something to ship silently.
3. **Google Small Business / 15% tier enrollment**: console action, free margin.
4. **Subscription go-live**: the code ships disabled (`SUBSCRIPTIONS_ENABLED=false`);
   the Play Console steps are in `docs/PLAY_CONSOLE_SUBSCRIPTION.md`.

Everything else in this review is monitoring and sequencing, not decisions.
