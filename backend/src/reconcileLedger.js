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
 * PLATFORM_REWARD is the platform paying an agent for work: new coins, with the reason and the
 * issuing operator on the row. Leaving it out of this set would report drift on a correct ledger
 * the first time an agent was paid.
 */
export const MINT_ENTRY_TYPES = Object.freeze(new Set([
  'PURCHASE',
  'DAILY_FREE',
  'MISSION_REWARD',
  'SUBSCRIPTION_GRANT',
  'FIRST_PURCHASE_BONUS',
  'PLATFORM_ABSORBED_REFUND',
  'PLATFORM_REWARD'
]));

/** REFUND_CLAWBACK takes back a purchase; SUBSCRIPTION_CLAWBACK takes back a membership grant. */
export const CLAWBACK_ENTRY_TYPES = Object.freeze(new Set(['REFUND_CLAWBACK', 'SUBSCRIPTION_CLAWBACK']));

/**
 * The same verifier, fed a piece at a time.
 *
 * The batch function below reads every wallet, every ledger row, every hold and every payout into
 * memory at once, under a 5 s statement timeout, on the only path that detects ledger drift: at the
 * size this platform is aimed at that is an out-of-memory risk on the one control that proves the
 * books balance. This accumulator takes rows in batches, so the caller can page or stream them and
 * keep only the running totals and the maps it needs - one entry per account, not per row.
 *
 * The arithmetic is the batch version's, unchanged: reconcileLedgerSnapshot is this accumulator fed
 * four arrays, and a test asserts the two produce the same report.
 *
 * Order: holds and payouts may come in any order, and so may ledger entries and each other; wallets
 * must come last, because the wallet check compares each balance against the replay of the ledger.
 * Feeding a wallet first throws instead of reporting drift that is not there.
 */
export function createLedgerReconciler({ platformRevenueFromLedger = false, materialisedPlatformRevenue = null } = {}) {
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

  const counts = { wallets: 0, ledgerEntries: 0, holds: 0, payoutRequests: 0 };
  // The wallet check replays the ledger, so the ledger has to arrive first. Tracked explicitly
  // because an empty ledger is legitimate and must not be mistaken for "not fed yet".
  let entriesFed = false;

  const activeHoldByUid = new Map();
  const activeReservedPayoutByUid = new Map();
  let paidOutCoins = 0;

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

  const addHolds = (rows = []) => {
    counts.holds += rows.length;
    for (const h of rows) {
      if (h.status === 'ACTIVE') {
        const rem = Number(h.amountCoins) - Number(h.capturedCoins || 0) - Number(h.releasedCoins || 0);
        if (rem < 0) {
          discrepancies.push(`Negative remaining hold ${h.holdId}: ${rem}`);
        }
        activeHoldByUid.set(h.uid, (activeHoldByUid.get(h.uid) || 0) + rem);
      }
    }

  };

  const addPayoutRequests = (rows = []) => {
    counts.payoutRequests += rows.length;
    for (const p of rows) {
      const amt = Number(p.amountCoins || 0);
      if (p.status === 'PENDING_REVIEW' || p.status === 'APPROVED') {
        activeReservedPayoutByUid.set(p.uid, (activeReservedPayoutByUid.get(p.uid) || 0) + amt);
      } else if (p.status === 'PAID') {
        paidOutCoins += amt;
      }
    }

  };

  const addLedgerEntries = (rows = []) => {
    counts.ledgerEntries += rows.length;
    entriesFed = true;
    for (const entry of rows) {
      const delta = Number(entry.delta || 0);
      const meta = metaOf(entry);
      if (entry.entryType === 'PLATFORM_REVENUE') ledgerPlatformRevenue += delta;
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
      // A transfer between accounts carries its free part with it: the sender's row takes it out
      // (a POINTS debit, counted above) and the recipient's row puts it back, so the free pool
      // follows the coins instead of turning into paid coins on arrival.
      if (entry.entryType === 'AGENT_TRANSFER_IN') bump(freeReplayByUid, entry.uid, num(meta.freeCoins));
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

  };

  let totalPointsBalance = 0;
  let totalFreeCoinsRemaining = 0;
  let totalWithdrawableEarnings = 0;
  let totalHeldCoins = 0;
  let totalHostEarnings = 0;
  let totalAgentEarnings = 0;
  let totalReservedPayouts = 0;
  let totalPlatformRevenue = 0;
  // Summed from the ledger itself, so the conservation check does not depend on a wallet column that
  // the charge stops maintaining when PLATFORM_REVENUE_SNAPSHOT_ENABLED is on.
  let ledgerPlatformRevenue = 0;

  const addWallets = (rows = []) => {
    // Order is part of the contract, and a wrong order must fail loudly rather than report drift
    // that is not there: the wallet check replays the ledger, so a wallet fed before the ledger rows
    // compares its balance against nothing. The store streams the ledger tables first for this
    // reason.
    if (rows.length > 0 && !entriesFed) {
      throw new Error('addLedgerEntries must be fed before addWallets: the wallet check replays the ledger');
    }
    counts.wallets += rows.length;
    for (const w of rows) {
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

  };

  /** The verdict, once every batch has been fed in. */
  const report = () => {
    // The ledger is the authority for what the treasury holds. With the flag on the wallet column is a
    // materialised mirror, so it is compared rather than trusted: a disagreement is reported as drift
    // and the conservation sum still uses the ledger, which is the number the money actually moved.
    const platformRevenueForSupply = platformRevenueFromLedger && entriesFed ? ledgerPlatformRevenue : totalPlatformRevenue;
    if (platformRevenueFromLedger && entriesFed && materialisedPlatformRevenue !== null
      && Number(materialisedPlatformRevenue) !== ledgerPlatformRevenue) {
      discrepancies.push(
        `Platform revenue materialised total=${Number(materialisedPlatformRevenue)} != ledger sum=${ledgerPlatformRevenue}`
      );
    }
    const totalAccountedSupply =
      totalPointsBalance +
      totalHeldCoins +
      totalHostEarnings +
      totalAgentEarnings +
      totalReservedPayouts +
      platformRevenueForSupply +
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
        walletsCount: counts.wallets,
        ledgerEntriesCount: counts.ledgerEntries,
        holdsCount: counts.holds,
        payoutRequestsCount: counts.payoutRequests,
        totalPointsBalance,
        totalFreeCoinsRemaining,
        totalWithdrawableEarnings,
        totalHeldCoins,
        totalHostEarnings,
        totalAgentEarnings,
        totalReservedPayouts,
        totalPlatformRevenue,
        ledgerPlatformRevenue,
        platformRevenueForSupply,
        paidOutCoins,
        totalAccountedSupply,
        totalMintedCoins,
        totalClawbackDeducted,
        expectedNetMinted
      }
    };
  };

  return { addWallets, addLedgerEntries, addHolds, addPayoutRequests, report };
}

/**
 * One snapshot, verified in one go. Kept because the tests, the memory store and the admin route
 * call it, and because it is the reference the streaming path is checked against.
 */
export function reconcileLedgerSnapshot({ wallets = [], ledgerEntries = [], holds = [], payoutRequests = [], platformRevenueFromLedger = false, materialisedPlatformRevenue = null }) {
  const reconciler = createLedgerReconciler({ platformRevenueFromLedger, materialisedPlatformRevenue });
  reconciler.addHolds(holds);
  reconciler.addPayoutRequests(payoutRequests);
  reconciler.addLedgerEntries(ledgerEntries);
  reconciler.addWallets(wallets);
  return reconciler.report();
}

/**
 * Reconcile a ledger store, streaming if it can and snapshotting if it cannot.
 *
 * The result always carries `complete`. That flag is the point: the previous shape returned only
 * ok/discrepancies, so a pass that died half way - a statement timeout at 5 s, a lost connection -
 * was caught by the caller and logged as a failure while the drift metric stayed flat, and a
 * dashboard reading "no drift" could not tell the two apart. `ok: false` with `complete: false` is
 * not drift; it is a check that did not run, and callers must say so rather than report a pass.
 */
export async function reconcileLedgerFrom(ledger, { batchSize = 500, platformRevenueFromLedger = false, materialisedPlatformRevenue = null } = {}) {
  const reconciler = createLedgerReconciler({ platformRevenueFromLedger, materialisedPlatformRevenue });
  const failed = (err) => ({
    ok: false,
    complete: false,
    streamed: false,
    discrepancyCount: 0,
    discrepancies: [],
    totals: {},
    error: String(err?.message || err || 'reconcile failed')
  });

  if (ledger && typeof ledger.streamReconciliationSnapshot === 'function') {
    try {
      const streamed = await ledger.streamReconciliationSnapshot({
        batchSize,
        onBatch: (kind, rows) => {
          if (kind === 'wallets') reconciler.addWallets(rows);
          else if (kind === 'ledgerEntries') reconciler.addLedgerEntries(rows);
          else if (kind === 'holds') reconciler.addHolds(rows);
          else if (kind === 'payoutRequests') reconciler.addPayoutRequests(rows);
        }
      });
      return { ...reconciler.report(), complete: true, streamed: true, rowsRead: Number(streamed?.rows || 0) };
    } catch (err) {
      return failed(err);
    }
  }

  try {
    const snapshot = await ledger.exportReconciliationSnapshot();
    reconciler.addHolds(snapshot?.holds || []);
    reconciler.addPayoutRequests(snapshot?.payoutRequests || []);
    reconciler.addLedgerEntries(snapshot?.ledgerEntries || []);
    reconciler.addWallets(snapshot?.wallets || []);
    return { ...reconciler.report(), complete: true, streamed: false };
  } catch (err) {
    return failed(err);
  }
}
