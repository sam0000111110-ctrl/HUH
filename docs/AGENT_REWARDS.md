# The agent program: a badge, a reward, a transfer

This file is the record of a decision, not a feature note. Sam described the feature on 14 December
2026 between 09:14 and 09:33 on WhatsApp, in three messages, and the code below was built to what he
said. Every quote is copied from the message record in full, in the order he wrote it, with the time.

## What he asked for

> انا بفكر ان الوكلاء افتحلهم ميزة انهم يقدرو يبيعو الهدايا يعني يرسلوها الي حسابات تاني مجانيبقي او
> اخدو منهم فلوي المهم اني اعطيه شارة انه وكيل او موثوق وكدة مع ميزة اني بسحبلهم انا مانيول ومن لوحة
> الادمن بحدد طريقه السحب لكل وكيل فهمتني
>
> 14 December 2026, 09:14

> الهدايا والعملات هو بيربحها مني لانه نفذ المطلوب بثات او نشاطات او دعوات وكدة والعملات دي والهدايا
> بيقدر يرسلها للناس والمفروض ياخد فلوسها بس مش هانقول كدة هو ياخد او مايخدش مليش دعوة انا فهمتني
> ولما يكون وكيل كبير انا بخليه يسحب مباشر مني
>
> 14 December 2026, 09:18

> ايوة والمنتج من المنصة بيدخل للوكلاء او مشتريات من المستخدميين المستخدميين مش بيقدرو يستخدموهم غير
> داخل حساب المشتري انما الوكيل بيحصل اما بالشراء او ب (بث / نشاط / دعوة) او المهام الاخري ويمكنه
> تحويلهم الي حسابات اخري
>
> 14 December 2026, 09:33

Read together: an agent earns coins and gifts from the platform as pay for work - streams, activities,
invitations, other tasks - or buys them like any user; the agent may pass them to other accounts; a
normal user may not, because a user's coins are used inside their own account.

## The model now

The first message also asked for a withdrawal method per agent, set from the admin panel. That was
built, and he removed it the same day. The model is: there is no withdrawal in the app at all. An
agent transfers coins to the admin account like any other user, and he settles the money with the
agent himself, outside the app, because of Play.

What that leaves in the code is the transfer, agent to any account and agent to the admin account.
`agent_payout_methods` is empty and nothing reads or writes it (`055_retire_agent_payout_methods.sql`
clears the rows and leaves the table in place, for the reason 054 kept `payout_destinations`).

## The line not to cross

**Nothing in the app may offer to sell coins or gifts from an agent.** The agent distributes what it
holds; the platform does not run a shop for agents. That distinction is what keeps the app inside
Google Play's payments policy, and it is why no transfer carries a price and no row carries a seller.
The reward has a reason code, not an amount owed; the transfer has a recipient, not a buyer.

## The shape as built

- **One flag, off by default.** `AGENT_REWARDS_ENABLED` (`backend/src/server.js:189`) turns the
  program on. Off is today's behaviour: the routes answer `503 FEATURE_DISABLED` before reading a
  body, the store refuses the same way (so a future caller cannot route around the flag), and no
  payload carries a badge or an `agentRewards` block. Nothing here is visible to a user until Sam
  turns it on.
- **The badge is derived, not typed.** `resolveAccountBadge` (`backend/src/agentRewards.js`) answers
  `{ kind: 'AGENT' }` from the account row and the flag, and null for everyone else and for a deleted
  account. It rides on the public profile (`backend/src/ledgerStore.js:28` memory,
  `backend/src/ledgerStore.js:28` Postgres) and on the wallet summary, so a screen renders what the server says rather than
  matching on a display string. The field is absent, not false, when the program is off.
- **A reward is a mint with a reason.** `issueAgentReward` (`backend/src/ledgerStore.js:2593` memory,
  `backend/src/ledgerStore.js:9329` Postgres) writes one `PLATFORM_REWARD` ledger entry and one `agent_reward_issuances` row the
  entry points at. The reason code is one of `STREAM`, `ACTIVITY`, `INVITATION`, `OTHER`; the issuing
  operator and a note are on both rows; an audit row names the actor. The entry type is in
  `MINT_ENTRY_TYPES` (`backend/src/reconcileLedger.js:24`), which is the supply arithmetic: the
  reconcile expects exactly the issued coins and nothing else.
- **The reward lands in the spendable balance, never in an earnings bucket.** A reward is not
  withdrawable by construction: only the earnings buckets are, so a mint that lands in
  `pointsBalance` cannot become money without going through the payout the owner controls.
- **A gift reward is a held gift, not a coin.** `agent_gift_grants` holds one row per gift the
  platform gave an agent. It carries the catalog value at issue time, and it is not in the ledger:
  a gift is not a coin and must never move the supply.
- **The transfer is the agent's, and it is not a sale.** `transferAgentCoins`
  (`backend/src/agentRewards.js:27` names both entry types, `backend/src/ledgerStore.js:9447` is the Postgres insert) writes `AGENT_TRANSFER_OUT` and
  `AGENT_TRANSFER_IN` - two POINTS rows that net to zero, so the supply check sees no mint. The
  caller is read from the account row, never from the request: a normal account gets
  `403 AGENT_ONLY`, which is the whole of "a user's coins stay inside their own account".
  `transferAgentGift` (`backend/src/ledgerStore.js:2812` memory, `backend/src/ledgerStore.js:9482` Postgres) moves a held gift to another account and
  records it as `TRANSFERRED` with the account it went to.
- **Free coins travel as free coins.** The transfer draws free-first, like a spend, and credits the
  recipient's free pool with what it took. Without that, an agent could move daily-bonus coins into an
  account where they read as paid, and a gift from that account would pay its host a withdrawable
  share funded by coins the platform gave away. `reconcileLedger.js` replays the recipient's free part
  from the row's own metadata, so the two wallets and the replay agree.
- **The admin route takes its own permission.** `AGENT_REWARDS_ADMIN`
  (`backend/src/authMiddleware.js:71`) is a money permission and super-admin only through the matrix:
  minting coins for an account is a stronger power than reviewing a withdrawal, so a finance operator
  who approves payouts does not thereby create coins. The reward route
  (`backend/src/server.js:3709`) needs it and the flag. It is the only route that does: the
  per-agent payout route it also guarded is gone, and the permission stays because removing it would
  hand the mint to every finance operator.
- **The key is the retry.** Every issuance and every transfer takes an idempotency key; the same key
  answers with the first row, and the same key with a different amount is refused rather than
  silently answering with the first.

## What this head does not do

- **The app screens.** The badge is published; the profile chip and the chat badge are the client's
  next change, and a chat badge needs the server's answer on the participant rather than a field the
  message writer sets. The transfer screens are not built either: the routes exist and are tested, and
  no screen offers a price anywhere, because there is nothing to buy.
- **A gift the recipient can see in the app.** A transferred gift is held on the recipient's account
  and published in the wallet payload (`agentRewards.receivedGifts`). It is deliberately not written
  as a paid `gift_event`: that would show a price nobody paid, and it would count toward the
  recipient's rank, whose tiers buy a real gift discount. Whether a platform-funded gift should appear
  in the public feed is a product decision with a money consequence, and it is Sam's.
- **The Play Console half.** Nothing here describes a sale, but the data-safety answer and the store
  listing are separate work.
