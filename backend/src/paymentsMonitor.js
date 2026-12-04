// Read-only abuse detection over ledger entries. Nothing here moves money or blocks a user:
// it produces alerts that an admin reads. Thresholds are env-tunable and clamped.

export const MONITORED_ENTRY_TYPES = Object.freeze([
  'PURCHASE', 'SUBSCRIPTION_GRANT', 'DAILY_FREE', 'MISSION_REWARD',
  'GIFT_SENT', 'GIFT_RECEIVE', 'WITHDRAWAL_RESERVE'
]);

function num(raw, def, min = 1) {
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n >= min ? n : def;
}

export function resolveMonitorConfig(env = process.env) {
  return {
    windowHours: num(env.ALERT_WINDOW_HOURS, 168),
    launderMinSenders: num(env.ALERT_LAUNDER_MIN_SENDERS, 3),
    launderMinCoins: num(env.ALERT_LAUNDER_MIN_COINS, 300),
    launderFreeShare: Math.min(100, num(env.ALERT_LAUNDER_FREE_SHARE_PERCENT, 60)),
    largeWithdrawalCoins: num(env.ALERT_LARGE_WITHDRAWAL_COINS, 20000),
    repeatWithdrawals: num(env.ALERT_REPEAT_WITHDRAWALS, 3, 2)
  };
}

/**
 * @param {Array<{uid:string,entryType:string,delta:number,createdAtMs:number,metadata?:object}>} entries
 * @returns {{alerts: object[], summary: object}}
 */
export function analyzeLedgerForAbuse(entries, config = resolveMonitorConfig()) {
  const paid = new Set();        // uids that bought coins or a subscription in the window
  const freeCoins = new Map();   // uid -> free coins collected in the window
  const giftsByHost = new Map(); // host -> Map(sender -> coins)
  const earnedByHost = new Map();
  const withdrawals = new Map(); // uid -> [coins]

  for (const e of entries) {
    const delta = Number(e.delta) || 0;
    switch (e.entryType) {
      case 'PURCHASE':
      case 'SUBSCRIPTION_GRANT':
        paid.add(e.uid);
        break;
      case 'DAILY_FREE':
      case 'MISSION_REWARD':
        freeCoins.set(e.uid, (freeCoins.get(e.uid) || 0) + Math.max(0, delta));
        break;
      case 'GIFT_SENT': {
        const host = e.metadata?.recipientUid;
        if (!host) break;
        if (!giftsByHost.has(host)) giftsByHost.set(host, new Map());
        const m = giftsByHost.get(host);
        m.set(e.uid, (m.get(e.uid) || 0) + Math.abs(delta));
        break;
      }
      case 'GIFT_RECEIVE':
        earnedByHost.set(e.uid, (earnedByHost.get(e.uid) || 0) + Math.max(0, delta));
        break;
      case 'WITHDRAWAL_RESERVE':
        if (!withdrawals.has(e.uid)) withdrawals.set(e.uid, []);
        withdrawals.get(e.uid).push(Math.abs(delta));
        break;
      default:
    }
  }

  const alerts = [];
  const launderingHosts = new Map();
  for (const [host, senders] of giftsByHost) {
    let total = 0;
    let freeOnlyTotal = 0;
    const freeOnly = [];
    for (const [sender, coins] of senders) {
      total += coins;
      if (!paid.has(sender) && (freeCoins.get(sender) || 0) > 0) {
        freeOnlyTotal += coins;
        freeOnly.push(sender);
      }
    }
    const share = total > 0 ? Math.round((freeOnlyTotal * 100) / total) : 0;
    if (freeOnly.length >= config.launderMinSenders && freeOnlyTotal >= config.launderMinCoins && share >= config.launderFreeShare) {
      launderingHosts.set(host, share);
      alerts.push({
        type: 'FREE_COIN_LAUNDERING',
        severity: 'high',
        uid: host,
        details: { freeOnlySenders: freeOnly.length, freeOnlyCoinsGifted: freeOnlyTotal, totalGifted: total, freeSharePercent: share, senderUids: freeOnly.slice(0, 20) }
      });
    }
  }

  for (const [uid, list] of withdrawals) {
    const total = list.reduce((a, b) => a + b, 0);
    if (Math.max(...list) >= config.largeWithdrawalCoins) {
      alerts.push({ type: 'LARGE_WITHDRAWAL', severity: 'medium', uid, details: { largestCoins: Math.max(...list), requests: list.length } });
    }
    if (list.length >= config.repeatWithdrawals) {
      alerts.push({ type: 'REPEAT_WITHDRAWALS', severity: 'medium', uid, details: { requests: list.length, totalCoins: total } });
    }
    if (launderingHosts.has(uid)) {
      alerts.push({ type: 'WITHDRAWAL_OF_SUSPECT_EARNINGS', severity: 'high', uid, details: { requests: list.length, totalCoins: total, freeSharePercent: launderingHosts.get(uid) } });
    }
  }

  const rank = { high: 0, medium: 1, low: 2 };
  alerts.sort((a, b) => rank[a.severity] - rank[b.severity]);
  return { alerts, summary: { entriesScanned: entries.length, alertCount: alerts.length, config } };
}
