# Coin transfer: the settled shape

This file is the record of a decision, not a feature note. Sam asked for the feature on
10 December 2026 at 00:12 on WhatsApp, the three questions that stopped the code were settled by
00:34, and the code that follows was built to what he said. Every quote below is copied from the
message record for that day, in full, in the order he wrote it, with the time of the message. Where
a sentence is shortened the gap is marked with [...].

## What he asked for

> خلاص يبقي انا فكرتي صح خلينا من لوحة الادمن بنقدر نفتح او نظهر لحسابات بنحددها احنا هما يقدرو
> يشوفو خيار ارسال للعملات  ولو انا من لوحة الادمن لم انشط للحساب الميزة دي متظهرش اصلان لان
> المستخدم العادي مش هانخليه يعرف اصلا وبعد كدة بنشطها للوكيل يقدر يبعتلي  انا العملات وانا منها
> بقدر ابعتله فلوس وكدة مندخلش في مشاكل مع جوجل
>
> 10 December 2026, 00:12

An admin switch, off for every account until he opens it; an account it is not open for does not see
the option at all; an agent with the switch sends coins to the platform, and he settles the money
with that agent outside the app.

## The three decisions

**1. Only what the agent earned converts.** His answer to the bonus question, in full:

> اللي يتحول لفلوس فقط الكوينات التي يربحها الوكيل وبتتحول بالطريقه التي شرحتها لك انما المستخدميين
> لا خالص بيستخدموها في مكالمات او يشترو هادايا ويبعتوها للوكلاء في الدردشة والبث وكدة بس حساب
> الوكيل بمنحه مميزات ببلاش وبتحدكم في المميزات دي من لوحة الادمن لحسابات الوكيل فقط
>
> 10 December 2026, 00:20

So: only the coins the agent earns convert, and they convert the way he described; ordinary users
spend theirs on calls or on gifts they send to agents in chat and in streams; the agent account is
given its perks **for free** (ببلاش), and he controls those perks from the admin panel for agent
accounts only. The balance is therefore held as two buckets: earned coins, which the transfer may
take, and granted coins, which can be spent in the app and never converted. The agent sees one
balance; the transfer reads the earned bucket only.

**2. The screen says "send coins" and nothing about money.** Asked for the wording, he answered:

> نعم ارسال كوينز
>
> 10 December 2026, 00:33

The app does not describe a cash conversion anywhere.

**3. The old payout route closes for agents, per account.** Asked whether the old payout request
should close for agents and send-coins become the only route, he answered:

> حل اي مشكله انت شايفها
>
> 10 December 2026, 00:34

The decision taken on that answer was: the route closes for agents, and send-coins is the only way
for an agent to move earnings. How it closes is below, and it is not a global flag.

## The shape as built

- **The switch is the flag, and there is nothing else to flip back.** `users.coin_transfer_enabled`
  (`backend/sql/schema.sql:59-61`) is set only through the admin route
  `POST /api/admin/users/<uid>/coin-transfer` (`backend/src/server.js:3451-3453`), which needs
  `ADMIN_PERMISSIONS.COIN_TRANSFER_ADMIN` - a permission of its own, so an operator who may review a
  withdrawal is not thereby allowed to open a second way for an account to move earnings. Turning it
  on needs a reason (`COIN_TRANSFER_REASON_REQUIRED`, `backend/src/ledgerStore.js:2069-2070`) and
  writes an audit row naming the actor (`_auditSync`, `backend/src/ledgerStore.js:2086-2091`).
  Turning it off is the safe direction and needs no reason. No global flag, no environment variable,
  no app-side setting.
- **The rate is its own setting.** `economy_config.coin_transfer_coins_per_usd`
  (`backend/sql/schema.sql:142`) is nullable and separate from the payout rate, so it can be set,
  changed or nulled without touching anything else (`updateEconomyConfig`,
  `backend/src/ledgerStore.js:1480-1503`). Null means no rate and the transfer refuses; it never
  falls back to the payout rate.
- **The rate is set before the first account is opened, and the switch enforces that order.** With
  the switch on and no rate, the payout route is closed and the transfer is refused, which is an
  account with no way to move its earnings - the one thing this close exists to prevent. So
  `setCoinTransferSwitch` refuses to turn the switch on while the rate is null
  (`COIN_TRANSFER_RATE_REQUIRED`), in both stores. That ordering is the whole safety of "the route
  closes as the switch reaches the account": the switch can only reach an account that has somewhere
  to go.
- **The rate locks at send time.** He was told this decision was taken on his behalf (00:13) and did
  not object: the coins are priced at the rate in force when the agent sends them, so the number the
  agent saw is the number he is paid on, and a later rate change does not reach back.
- **The server reads the account, never the request.** The guard on the payout route is
  `isCoinTransferEnabled` (`backend/src/ledgerStore.js:2100-2101`) called with the authenticated
  uid (`backend/src/server.js:1769-1774`), which answers `409 PAYOUT_MOVED_TO_COIN_TRANSFER`.
  Nothing in the body can claim the switch.
- **One transaction, and a resend cannot move the coins twice.** `POST /api/coin-transfer`
  (`backend/src/server.js:1791-1795`) takes an `idempotency-key` header; the Postgres path holds the
  wallet row `FOR UPDATE` and a unique index on the client key settles a racing resend. The wallet
  payload carries a `coinTransfer` block only for an account whose switch is on - absent, not
  `false`, for every other account.

## The two things that are easy to lose later

1. **The switch is the whole flag.** There is no second setting that has to be turned off again for
   the feature to disappear. Closing an account is one admin call, and the option leaves the payload
   with it.
2. **`POST /api/payouts/request` stays for every account the switch has not reached.** "Send coins
   is the only route" is where this ends, not where it starts: the route closes per account as the
   switch reaches it, and it is the migration of every agent onto the switch that retires the route.
   Deleting the route while any account still depends on it would take the only way to move earnings
   away from that account, which is why the close is enforced against the account's own switch and
   not against a flag.

## What this head does not do

The app-side screen and the Play Console half are not here. The server refuses and describes; the
client that shows "send coins" and the data-safety answer for the store are separate work, and the
flag is off for every account until Sam opens it.
