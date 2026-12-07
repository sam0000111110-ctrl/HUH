# HUH Terms of Service (DRAFT for the owner's review)

> **Draft, not published, not legal advice.** Fill every `[[PLACEHOLDER]]` and have a lawyer in your jurisdiction check it. The `[evidence: ...]` notes name the code that makes each statement true and are to be stripped before publishing. Numbers (prices, caps, windows) are what the code does at the time of drafting. Prefer pointing to the in-app price over copying a number into the published terms.

Last updated: `[[DATE]]`
Operator: `[[LEGAL ENTITY NAME]]`, `[[REGISTERED ADDRESS]]`
Contact: `[[SUPPORT EMAIL]]`
Governing law and courts: `[[JURISDICTION]]`

## 1. Who may use HUH
You must be 18 or older. You confirm your date of birth when you sign up, and you accept these terms and the Privacy Policy at that moment. We may hold your account for review before you can match or spend. Under 18, we refuse the account. [evidence: `POST /api/age-verification/submit`, `docs/AGE_VERIFICATION.md`, `server.js:1980`, `users.accepted_terms_at`]

You sign in with a Google account. You are responsible for what happens under it. [evidence: `LoginScreen.kt`]

## 2. Coins
Coins are a balance inside HUH. You get them by buying them through Google Play, or as a free reward (the daily bonus and missions). You spend them on matches, calls, gifts, profile boosts, and paid images and videos. [evidence: `docs/SPEND_JOURNEY.md`, `backend/src/spendPricing.js`, `routes/wallet.js`]

- **Coins are not money.** They have no cash value, cannot be transferred to another user except by sending a gift, and cannot be exchanged for money. [evidence: no transfer route exists in `routes/wallet.js`; the only outgoing money routes are the withdrawal routes, which are off, see section 9]
- Prices in coins are set by the server. The price you see in the app is the price you pay. For paid images and videos, if the seller changes the price after you saw it, the purchase is refused and nothing is charged. [evidence: `resolveClientSpendPrice`, `PRICE_CHANGED` in `routes/wallet.js`, #312]
- The ledger of every coin movement is append-only and kept for accounting. [evidence: `backend/migrations/003_wp3_pg_parity_ledger_immutability_and_calls.sql`]
- Free coins can be changed or stopped. They are limited per account and per device. [evidence: `claimDailyBonus`, `daily_device_claims`]

## 3. Buying coins and subscriptions
Purchases go through Google Play and follow Google Play's payment terms and refund rules. We credit coins after Google confirms the purchase. If Google refunds or voids a purchase, we take the coins back, and your balance can go down. [evidence: `playBillingVerifier.js`, `playReconciliation.js`, `processVoidedPurchase`]

`[[OWNER: only keep this paragraph once the VIP subscription is created in Play Console and switched on.]]` A VIP subscription renews monthly until you cancel it in Google Play. [evidence: `docs/PLAY_CONSOLE_SUBSCRIPTION.md`, `subscriptionsEnabled` flag]

Coins you have already spent are not refunded, except in the cases in section 5.

## 4. Matches, calls and streams
- A match costs coins. The cost is held while you wait and given back if no match happens, you leave or it expires. [evidence: `docs/SPEND_JOURNEY.md` match row, `realtimeEngine.js`]
- A call costs coins for every started connected minute, paid by the caller only. The call ends if the caller cannot pay for the next minute. Ringing time is not charged. [evidence: `docs/CALL_BILLING.md`, `callBillingScheduler.js`, `callEngine.js`]
- Calls and streams run live through LiveKit. We do not record them. We may check a sample of a live stream's picture to apply the rules, section 8. [evidence: `StreamModerationSampler.kt`]
- If your connection drops, the other person can wait for a short time before the call ends. [evidence: `callEngine.js` grace window]
- Calls, matches and streams may be switched off or limited at any time for capacity or safety. An account can have one outgoing call at a time. `[[OWNER: confirm CALL_MAX_OUTGOING_PER_USER before publishing]]`

## 5. Gifts, boosts and paid media
- **Gifts** are bought with coins and given to another user or to a streamer. A sent gift is final, we cannot take it back for you. The receiver's share is credited as earnings inside HUH, not as money. [evidence: `POST /api/wallet/gift`, no gift-reversal route exists, `computeRevenueSplit` in `ledgerStore.js`]
- **Boosts** raise your profile for 24 hours for a fixed number of coins. You cannot buy a second boost while one is running. [evidence: `boost.js`, `routes/wallet.js` `BOOST_ALREADY_ACTIVE`]
- **Paid images and videos.** A seller sets a price in coins. A buyer unlocks it in steps and pays for each step. The seller receives the whole price as earnings inside HUH. Content that breaks the rules is removed and buyers are refunded automatically. A buyer can ask for a refund within 24 hours of buying. If the delivery failed it is refunded at once. If it arrived, a person reviews the request. Each buyer can have one refund in any 30 days. Sellers must own what they sell and must not sell anything banned in section 7. [evidence: `docs/PAID_MEDIA_REFUNDS.md`, `routes/wallet.js`, `docs/PAID_MEDIA_ANALYSIS.md`]
- Content you already bought stays with you even if the seller deletes their account. [evidence: `docs/account-deletion.md` section 4]

## 6. No cash-out of points
**HUH does not offer any way to turn coins, gifts, earnings, points or commissions into money.** This applies to every account, including hosts and agents. Nobody can withdraw, cash out, sell or transfer them. Earnings shown inside HUH are a balance for use inside HUH only. [evidence: `PAYOUTS_ENABLED=false` in `backend/.env.example:71`, `AGENCIES_ENABLED=false`, `server.js:1126,1140` refuse withdrawal routes while off, `AyerViewModel.kt:1533-1537` tells the user withdrawals are paused]

> **Owner note, not for publishing.** The code contains withdrawal and agency features that are switched off by default (`payoutsEnabled`, `agenciesEnabled`). Do not switch them on without first updating these terms, the Privacy Policy and the Data Safety answers, and without the identity, tax and payment-licence work listed in `docs/PRODUCTION_CHECKLIST.md`.

## 7. What you must not do
- Be under 18, or help someone under 18 use HUH.
- Post, send or sell sexual content involving minors, content that shows violence or abuse, or anything illegal. `[[OWNER: have your lawyer set the exact content rules, including what adult content the Play listing and your content rating allow]]`
- Harass, threaten or scam other people, or ask for money outside the app.
- Impersonate others, or use fake information about your age.
- Use bots, scripts, multiple accounts to claim free coins, chargebacks to get coins back, or any trick to get coins or content without paying.
- Record or share other people's calls, streams or paid content without their permission.
- Try to break, probe or overload HUH.

## 8. Moderation, reports and suspension
You can report a person, stream or message and block someone, in the app. We may check live stream pictures with an automated check, and our moderators and administrators look at reports. [evidence: `moderation_reports`, `user_blocks`, `moderationService.js`, `ADMIN_ROLES` in `authMiddleware.js`]

We may remove content, end a stream or call, suspend or ban an account when these terms are broken or the law requires it. A banned or suspended account cannot spend coins or use the paid features. [evidence: `server.js:800-805`, `server.js:2179`] `[[OWNER DECISION: what happens to the coin balance of a banned account (kept for appeal, refunded or lost). The code blocks spending but does not decide this.]]`

You can ask us to look again at a decision by writing to `[[SUPPORT EMAIL]]`.

## 9. Your content
You own what you post. You give us the right to store, show and deliver it inside HUH so the service works, and to keep what the law, a report or a payment record needs. Do not post what you do not have the right to share.

## 10. Deleting your account
You can delete your account in the app. What is deleted and what is kept is in the Privacy Policy section 8 and on the account deletion page. Coins left in your balance are lost when you delete. `[[OWNER DECISION: confirm you want this stated; the code clears the account and does not pay out a balance]]`

## 11. Availability and changes
HUH is provided as is. We may change, pause or end features, coins prices and free rewards. We will tell you in the app about changes that matter. `[[OWNER: have your lawyer add the liability limits and warranty wording your jurisdiction allows]]`

## 12. Law and disputes
These terms follow the law of `[[JURISDICTION]]`. `[[COURTS / ARBITRATION]]`. Contact: `[[SUPPORT EMAIL]]`.
