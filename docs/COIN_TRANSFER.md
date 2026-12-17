# Coin transfer: the settled shape

This file is the record of a decision, not a feature note. The owner took the decisions below on
10 December 2026.

## The decision

An admin switch, off for every account until it is opened for that one; an account it is not open for
does not see the option at all; an agent with the switch sends coins to the platform, and the money is
settled with that agent outside the app.

## The three decisions

**1. Only what the agent earned converts.** Only the coins the agent earns convert, and they convert
the way the rest of this file describes; ordinary users spend theirs on calls or on gifts they send to
agents in chat and in streams; the agent account is given its perks for free, and those perks are set
from the admin panel for agent accounts only. The balance is therefore held as two buckets: earned
coins, which the transfer may take, and granted coins, which can be spent in the app and never
converted. The agent sees one balance; the transfer reads the earned bucket only.

**2. The screen says "send coins" and nothing about money.** The app does not describe a cash
conversion anywhere.

**3. The old payout route closes for agents, per account.** The route closes for agents, and
send-coins is the only way for an agent to move earnings. How it closes is below, and it is not a
global flag.

## The shape as built

- **The switch is the flag, and there is nothing else to flip back.** `users.coin_transfer_enabled`
  (`backend/sql/schema.sql:59-61`) is set only through the admin route
  `POST /api/admin/users/<uid>/coin-transfer` (`backend/src/routes/adminRoutes.js:158`), which needs
  `ADMIN_PERMISSIONS.COIN_TRANSFER_ADMIN` - a permission of its own, so an operator who may review a
  withdrawal is not thereby allowed to open a second way for an account to move earnings. Turning it
  on needs a reason (`COIN_TRANSFER_REASON_REQUIRED`, `backend/src/ledgerStore.js:1593`) and
  writes an audit row naming the actor (`_auditSync`, `backend/src/ledgerStore.js:1605-1610`).
  Turning it off is the safe direction and needs no reason. No global flag, no environment variable,
  no app-side setting.
- **The rate is its own setting.** `economy_config.coin_transfer_coins_per_usd`
  (`backend/sql/schema.sql:142`) is nullable and separate from the payout rate, so it can be set,
  changed or nulled without touching anything else (`updateEconomyConfig`,
  `backend/src/ledgerStore.js:999-1022`). Null means no rate and the transfer refuses; it never
  falls back to the payout rate.
- **The rate is set before the first account is opened, and the switch enforces that order.** With
  the switch on and no rate, the payout route is closed and the transfer is refused, which is an
  account with no way to move its earnings - the one thing this close exists to prevent. So
  `setCoinTransferSwitch` refuses to turn the switch on while the rate is null
  (`COIN_TRANSFER_RATE_REQUIRED`), in both stores. That ordering is the whole safety of "the route
  closes as the switch reaches the account": the switch can only reach an account that has somewhere
  to go.
- **The rate locks at send time.** The coins are priced at the rate in force when the agent sends
  them, so the number the agent saw is the number he is paid on, and a later rate change does not
  reach back.
- **The server reads the account, never the request.** The guard on the payout route is
  `isCoinTransferEnabled` (`backend/src/ledgerStore.js:1622-1623`) called with the authenticated
  uid (`backend/src/routes/transfers.js:34`), which answers `409 PAYOUT_MOVED_TO_COIN_TRANSFER`.
  Nothing in the body can claim the switch.
- **One transaction, and a resend cannot move the coins twice.** `POST /api/coin-transfer`
  (`backend/src/routes/transfers.js:62`) takes an `idempotency-key` header; the Postgres path holds the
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
