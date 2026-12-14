// The agent program: a badge, platform-issued rewards, an agent-only transfer, and the payout
// method an operator records for one agent.
//
// Sam's model, given on 14 December 2026 (WhatsApp, quoted in full in docs/AGENT_REWARDS.md): an
// agent earns coins and gifts from the platform as pay for work - streams, activities, invitations,
// other tasks - or buys them like any user; the agent may pass them to other accounts; a normal
// user may not, because a user's coins stay inside their own account; he pays agents out himself,
// manually, and sets each agent's withdrawal method per agent.
//
// The line this file exists to keep: nothing here sells anything. There is no price, no purchase,
// and no seller field on a transfer. An agent distributes what it holds; the platform does not run
// a shop for agents.

/** Why the platform paid an agent. The set is closed: an unknown code is refused, not stored. */
export const AGENT_REWARD_REASONS = Object.freeze(['STREAM', 'ACTIVITY', 'INVITATION', 'OTHER']);

/**
 * The ledger type a platform issuance is written as.
 *
 * It is a mint, not a move: the coins come from outside every wallet, which is why
 * `reconcileLedger.js` lists it in MINT_ENTRY_TYPES. That list is the supply arithmetic, so an
 * issuance that is not on it makes the conservation check report drift on a ledger that is right.
 */
export const AGENT_REWARD_ENTRY_TYPE = 'PLATFORM_REWARD';

/** The two halves of an agent-to-account move. Neither is a mint: supply does not change. */
export const AGENT_TRANSFER_OUT_ENTRY_TYPE = 'AGENT_TRANSFER_OUT';
export const AGENT_TRANSFER_IN_ENTRY_TYPE = 'AGENT_TRANSFER_IN';

/**
 * One issuance and one transfer are capped so a mistyped amount is refused instead of paid.
 *
 * The number is a ceiling on a typo, not a policy: the economy config and the manual payout are
 * where real limits live. 1,000,000 coins is above any single reward the product describes and far
 * below the point where a digit slip silently hands out a month of the platform's revenue.
 */
export const MAX_REWARD_COINS = 1_000_000;
export const MAX_TRANSFER_COINS = 1_000_000;

/** One gift issuance is a handful of gifts, not a warehouse. */
export const MAX_REWARD_GIFTS = 100;

/**
 * How an operator pays one agent, recorded per agent.
 *
 * A closed set, because the field is a label the panel and the runbook both read: "bank transfer",
 * "cash to a wallet", "InstaPay", "something else, described in the note". The money leaves through
 * the manual payout that already exists; this row only says which route this agent was promised.
 */
export const AGENT_PAYOUT_METHODS = Object.freeze(['BANK_TRANSFER', 'WALLET_CASH', 'INSTAPAY', 'OTHER']);

/** The method code, or null when the value is not one of the four. */
export function normalizeAgentPayoutMethod(raw) {
  const value = String(raw ?? '').trim().toUpperCase();
  return AGENT_PAYOUT_METHODS.includes(value) ? value : null;
}

/** The badge other screens read. A kind, never a display string the client has to match on. */
export const ACCOUNT_BADGE = Object.freeze({ AGENT: 'AGENT' });

/** `AGENT_REWARDS_ENABLED` gates the whole program. Off by default, and off is today's behaviour. */
export function resolveAgentRewardsEnabled(env) {
  const raw = env && env.AGENT_REWARDS_ENABLED !== undefined
    ? env.AGENT_REWARDS_ENABLED
    : (typeof process !== 'undefined' ? process.env.AGENT_REWARDS_ENABLED : undefined);
  return /^(1|true|yes|on)$/i.test(String(raw ?? '').trim());
}

/** The reason code, or null when the value is not one of the four. */
export function normalizeRewardReason(raw) {
  const value = String(raw ?? '').trim().toUpperCase();
  return AGENT_REWARD_REASONS.includes(value) ? value : null;
}

/** A note travels with the issuance for the operator reading it later. It is never a price. */
export function normalizeRewardNote(raw) {
  return String(raw ?? '').trim().slice(0, 280);
}

/**
 * The badge an account carries, derived from the account row and the program flag.
 *
 * Null is the answer for every account while the flag is off, and for a deleted account always:
 * the badge is a claim about a person, and a deleted account is not one.
 */
export function resolveAccountBadge(user, { enabled = false } = {}) {
  if (!enabled) return null;
  if (!user || user.deletedAt) return null;
  if (user.isAgent === true) return { kind: ACCOUNT_BADGE.AGENT };
  return null;
}

/** An issuance as the admin panel reads it back. */
export function publicRewardIssuance(row) {
  if (!row) return null;
  return {
    id: row.id,
    uid: row.uid,
    coins: Number(row.coins || 0),
    giftId: row.giftId || null,
    giftName: row.giftName || '',
    giftQuantity: Number(row.giftQuantity || 0),
    reasonCode: row.reasonCode,
    note: row.note || '',
    actorUid: row.actorUid || '',
    createdAtMs: row.createdAtMs ?? null
  };
}

/** A held (or transferred) gift as the agent and the recipient read it. */
export function publicGiftGrant(row) {
  if (!row) return null;
  return {
    id: row.id,
    agentUid: row.agentUid,
    giftId: row.giftId,
    giftName: row.giftName || '',
    coinsValue: Number(row.coinsValue || 0),
    status: row.status,
    issuanceId: row.issuanceId || null,
    receivedFromUid: row.status === 'TRANSFERRED' ? row.agentUid : null,
    transferredToUid: row.transferredToUid || null,
    createdAtMs: row.createdAtMs ?? null,
    transferredAtMs: row.transferredAtMs ?? null
  };
}

/** A transfer as both sides read it. No price, no seller: the record of a hand-over, nothing more. */
export function publicAgentTransfer(row) {
  if (!row) return null;
  return {
    id: row.id,
    fromUid: row.fromUid,
    toUid: row.toUid,
    coins: Number(row.coins || 0),
    note: row.note || '',
    createdAtMs: row.createdAtMs ?? null
  };
}
