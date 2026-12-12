/**
 * Authoritative Ledger Conservation & Invariant Verifier (WP-1 Exit Gate)
 *
 * Verifies:
 * 1. Non-negative balances on every wallet bucket (points, debt, held, host, agent, reserved, platform).
 * 2. Active holds sum === wallet.heldCoins for every user.
 * 3. Active pending/approved payouts sum === wallet.reservedPayoutCoins for every user.
 * 4. Per-user POINTS ledger replay === wallet.pointsBalance.
 * 5. Global coin supply conservation:
 *    sum(points + held + hostEarnings + agentEarnings + reservedPayout + platformRevenue) + paidOutCoins
 *    === mintedPoints (PURCHASE + DAILY_FREE + MISSION_REWARD) - clawbackDeductedPoints
 */
/**
 * Every entry type that creates coins, and every one that destroys them.
 *
 * PURCHASE, DAILY_FREE, MISSION_REWARD and SUBSCRIPTION_GRANT credit a balance from outside.
 * FIRST_PURCHASE_BONUS is the bonus on the first pack an account buys, minted on top of the pack.
 * PLATFORM_ABSORBED_REFUND is the part of a paid-media refund the platform covers when the
 * seller's earnings cannot pay it: those coins are new, not moved from another wallet.
 */
export const MINT_ENTRY_TYPES = Object.freeze(new Set([
  'PURCHASE',
  'DAILY_FREE',
  'MISSION_REWARD',
  'SUBSCRIPTION_GRANT',
  'FIRST_PURCHASE_BONUS',
  'PLATFORM_ABSORBED_REFUND'
]));

/** REFUND_CLAWBACK takes back a purchase; SUBSCRIPTION_CLAWBACK takes back a membership grant. */
export const CLAWBACK_ENTRY_TYPES = Object.freeze(new Set(['REFUND_CLAWBACK', 'SUBSCRIPTION_CLAWBACK']));

export function reconcileLedgerSnapshot({
  wallets = [],
  ledgerEntries = [],
  holds = [],
  payoutRequests = []
}) {
  const discrepancies = [];

  const nonNegFields = [
    'pointsBalance',
    'debtCoins',
    'heldCoins',
    'hostEarningsCoins',
    'subAgentsEarningsCoins',
    'reservedPayoutCoins',
    'platformRevenueCoins',
    'totalAccumulatedPoints',
    'totalPointsSpent'
  ];

  const activeHoldByUid = new Map();
  for (const h of holds) {
    if (h.status === 'ACTIVE') {
      const rem = Number(h.amountCoins) - Number(h.capturedCoins || 0) - Number(h.releasedCoins || 0);
      if (rem < 0) {
        discrepancies.push(`Negative remaining hold ${h.holdId}: ${rem}`);
      }
      activeHoldByUid.set(h.uid, (activeHoldByUid.get(h.uid) || 0) + rem);
    }
  }

  const activeReservedPayoutByUid = new Map();
  let paidOutCoins = 0;
  for (const p of payoutRequests) {
    const amt = Number(p.amountCoins || 0);
    if (p.status === 'PENDING_REVIEW' || p.status === 'APPROVED') {
      activeReservedPayoutByUid.set(p.uid, (activeReservedPayoutByUid.get(p.uid) || 0) + amt);
    } else if (p.status === 'PAID') {
      paidOutCoins += amt;
    }
  }

  const pointsReplayByUid = new Map();
  // The two subsets are replayed on their own, from the provenance each row carries: the free part of
  // every move (1b) and the withdrawable part of every earning and payout (1c, 1d, 1e). A wallet whose
  // subsets drift from these replays is the shape a wrong split would leave behind.
  const freeReplayByUid = new Map();
  const withdrawableReplayByUid = new Map();
  const bump = (map, uid, amount) => {
    if (!amount) return;
    map.set(uid, (map.get(uid) || 0) + amount);
  };
  const metaOf = (entry) => {
    const m = entry.metadata;
    if (!m) return {};
    if (typeof m === 'string') {
      try { return JSON.parse(m); } catch { return {}; }
    }
    return m;
  };
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  let totalMintedCoins = 0;
  let totalClawbackDeducted = 0;

  for (const entry of ledgerEntries) {
    const delta = Number(entry.delta || 0);
    const meta = metaOf(entry);
    if (entry.bucket === 'POINTS') {
      pointsReplayByUid.set(entry.uid, (pointsReplayByUid.get(entry.uid) || 0) + delta);
    }
    // Coins that enter a wallet without being transferred out of another one, and the entries
    // that destroy them again. Every mint has to be listed here or the conservation check below
    // reports a mismatch on a ledger that is correct: a subscription grant and the first-purchase
    // bonus both credit a balance out of nothing, exactly like a purchase does.
    if (MINT_ENTRY_TYPES.has(entry.entryType)) {
      totalMintedCoins += delta;
      // A mint that says it is free put free coins in the wallet.
      bump(freeReplayByUid, entry.uid, num(meta.freeCoins));
    } else if (CLAWBACK_ENTRY_TYPES.has(entry.entryType)) {
      // delta is <= 0
      totalClawbackDeducted += Math.abs(delta);
      bump(freeReplayByUid, entry.uid, -num(meta.clawedFree));
    }

    // Free pool: what left it and what came back to it.
    if (entry.bucket === 'POINTS' && delta < 0) bump(freeReplayByUid, entry.uid, -num(meta.freeCoins));
    if (entry.entryType === 'GIFT_SENT') bump(freeReplayByUid, entry.uid, -num(meta.fundedFreeCoins));
    // HOLD_RESERVE is a POINTS debit above, so its free part is already counted once.
    if (entry.entryType === 'HOLD_RELEASE') bump(freeReplayByUid, entry.uid, num(meta.freeCoins));
    // A capture spends coins that left the free pool when the hold was taken, so it is not a free
    // pool event: counting it here would subtract the same coins twice.
    if (entry.entryType === 'MATCH_REFUND') bump(freeReplayByUid, entry.uid, num(meta.freeCoins));
    // A media refund comes back in the currency it went out in: the free part of the purchase
    // returns to the free pool, and the row says how much that was. Without this the replay sees a
    // free pool larger than its own sum and reports drift on a ledger that is correct.
    if (entry.entryType === 'MEDIA_REFUND' || entry.entryType === 'MEDIA_TAKEDOWN_REFUND') {
      bump(freeReplayByUid, entry.uid, num(meta.freePart));
    }

    // Withdrawable earnings: what was credited as cash, what a payout moved out, what came back and
    // what a clawback took off the payable side.
    if (delta > 0 && (entry.bucket === 'HOST_EARNINGS' || entry.bucket === 'AGENCY_EARNINGS')) {
      bump(withdrawableReplayByUid, entry.uid, num(meta.withdrawableCoins));
    }
    if (entry.entryType === 'COIN_TRANSFER_DEBIT') {
      // Old immutable rows put both draws in one bucket but recorded the split in metadata.
      // New rows carry the withdrawable amount per bucket. A malformed row is a discrepancy,
      // not evidence that can make a missing debit silently disappear from the replay.
      const amount = Number(meta.withdrawableCoins ?? (num(meta.fromHostCoins) + num(meta.fromAgencyCoins)));
      if (!Number.isSafeInteger(amount) || amount <= 0 || amount !== -delta) {
        discrepancies.push(`Invalid coin transfer debit provenance for wallet ${entry.uid} (${entry.referenceId || 'unknown transfer'})`);
      } else {
        bump(withdrawableReplayByUid, entry.uid, -amount);
      }
    }
    if (entry.entryType === 'WITHDRAWAL_RESERVE') bump(withdrawableReplayByUid, entry.uid, -num(meta.withdrawableCoins));
    // A WITHDRAWAL_REFUND row is a HOST_EARNINGS or AGENCY_EARNINGS credit, so the rule above
    // already counts it; adding it again here would double the refund.
    if (entry.entryType === 'MEDIA_TAKEDOWN_CLAWBACK') bump(withdrawableReplayByUid, entry.uid, -num(meta.recoveredFromWithdrawable));
  }

  let totalPointsBalance = 0;
  let totalFreeCoinsRemaining = 0;
  let totalWithdrawableEarnings = 0;
  let totalHeldCoins = 0;
  let totalHostEarnings = 0;
  let totalAgentEarnings = 0;
  let totalReservedPayouts = 0;
  let totalPlatformRevenue = 0;

  for (const w of wallets) {
    for (const f of nonNegFields) {
      const val = Number(w[f] || 0);
      if (val < 0 || !Number.isFinite(val)) {
        discrepancies.push(`Wallet ${w.uid} invalid/negative ${f}: ${w[f]}`);
      }
    }

    const expectedHeld = activeHoldByUid.get(w.uid) || 0;
    if (Number(w.heldCoins || 0) !== expectedHeld) {
      discrepancies.push(`Wallet ${w.uid} heldCoins=${w.heldCoins} != activeHoldsSum=${expectedHeld}`);
    }

    const expectedReserved = activeReservedPayoutByUid.get(w.uid) || 0;
    if (Number(w.reservedPayoutCoins || 0) !== expectedReserved) {
      discrepancies.push(`Wallet ${w.uid} reservedPayoutCoins=${w.reservedPayoutCoins} != pendingPayouts=${expectedReserved}`);
    }

    const replayedPoints = pointsReplayByUid.get(w.uid) || 0;
    if (Number(w.pointsBalance || 0) !== replayedPoints) {
      discrepancies.push(`Wallet ${w.uid} pointsBalance=${w.pointsBalance} != ledgerPointsReplay=${replayedPoints}`);
    }

    const replayedFree = freeReplayByUid.get(w.uid) || 0;
    if (Number(w.freeCoinsRemaining || 0) !== replayedFree) {
      discrepancies.push(`Wallet ${w.uid} freeCoinsRemaining=${w.freeCoinsRemaining} != ledgerFreeReplay=${replayedFree}`);
    }

    const replayedWithdrawable = withdrawableReplayByUid.get(w.uid) || 0;
    const walletWithdrawable = Number(w.hostEarningsWithdrawableCoins || 0) + Number(w.subAgentsEarningsWithdrawableCoins || 0);
    if (walletWithdrawable !== replayedWithdrawable) {
      discrepancies.push(`Wallet ${w.uid} withdrawableEarnings=${walletWithdrawable} != ledgerWithdrawableReplay=${replayedWithdrawable}`);
    }

    totalFreeCoinsRemaining += Number(w.freeCoinsRemaining || 0);
    totalWithdrawableEarnings += Number(w.hostEarningsWithdrawableCoins || 0) + Number(w.subAgentsEarningsWithdrawableCoins || 0);
    totalPointsBalance += Number(w.pointsBalance || 0);
    totalHeldCoins += Number(w.heldCoins || 0);
    totalHostEarnings += Number(w.hostEarningsCoins || 0);
    totalAgentEarnings += Number(w.subAgentsEarningsCoins || 0);
    totalReservedPayouts += Number(w.reservedPayoutCoins || 0);
    totalPlatformRevenue += Number(w.platformRevenueCoins || 0);
  }

  const totalAccountedSupply =
    totalPointsBalance +
    totalHeldCoins +
    totalHostEarnings +
    totalAgentEarnings +
    totalReservedPayouts +
    totalPlatformRevenue +
    paidOutCoins;

  const expectedNetMinted = totalMintedCoins - totalClawbackDeducted;
  if (totalAccountedSupply !== expectedNetMinted) {
    discrepancies.push(
      `Global conservation mismatch: accounted=${totalAccountedSupply} != netMinted=${expectedNetMinted}`
    );
  }

  return {
    ok: discrepancies.length === 0,
    discrepancyCount: discrepancies.length,
    discrepancies,
    totals: {
      walletsCount: wallets.length,
      ledgerEntriesCount: ledgerEntries.length,
      holdsCount: holds.length,
      payoutRequestsCount: payoutRequests.length,
      totalPointsBalance,
      totalFreeCoinsRemaining,
      totalWithdrawableEarnings,
      totalHeldCoins,
      totalHostEarnings,
      totalAgentEarnings,
      totalReservedPayouts,
      totalPlatformRevenue,
      paidOutCoins,
      totalAccountedSupply,
      totalMintedCoins,
      totalClawbackDeducted,
      expectedNetMinted
    }
  };
}
