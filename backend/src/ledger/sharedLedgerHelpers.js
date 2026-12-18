export const PLATFORM_TREASURY_UID = '__platform__';

/**
 * Whether a money transaction may only read the rows it touches, or may still create them.
 *
 * `MONEY_ACCOUNT_READONLY`, off by default. On, a charge never creates an account and every account it
 * touches has to exist already: minting a user row while holding money locks was the bug, not a
 * feature. The account gate (`accountGate.js`) creates a row once, on a user's first request, and it
 * runs before the money transaction begins.
 *
 * Read here rather than in each caller because two places now ask the question - the ledger store,
 * which decides how a charge reads its accounts, and the migration runner, which refuses to serve
 * when the platform treasury row the charge credits is missing. A second copy of the parse is a
 * second answer to one question.
 */
export function moneyAccountReadOnly(env) {
  const flag = String(env?.MONEY_ACCOUNT_READONLY ?? '').trim().toLowerCase();
  return flag === 'true' || flag === '1';
}

/**
 * The role and contract fields an admin edit can change, as they stood before the write.
 *
 * The audit row for ADMIN_UPDATE_USER_ROLES recorded only the state after the change, so a promotion
 * and a demotion produced the same shape of row and the previous role could not be recovered from the
 * trail at all. A snapshot is returned rather than the account itself, so a later write cannot rewrite
 * the history of an earlier one, and the field list lives in one place so both stores record the same
 * facts. It sits at the end of the module because both stores above use it and nothing else does.
 */
function roleAuditSnapshot(user) {
  return {
    isAgent: Boolean(user.isAgent),
    isHost: Boolean(user.isHost),
    isAdmin: Boolean(user.isAdmin),
    adminRole: user.adminRole || 'NONE',
    agentCommissionPercent: user.agentCommissionPercent ?? null,
    primaryCutPercent: user.primaryCutPercent ?? null,
    hostCommissionPercent: user.hostCommissionPercent ?? null,
    agencyName: user.agencyName || null
  };
}

/**
 * Whether two call-config values are the same, by content rather than by identity.
 *
 * `AuthoritativeCallEngine.getConfig()` copies `exemptUserIds` and `blockedUserIds` into new arrays
 * on every call, and `updateConfig()` returns another `getConfig()`, so the snapshot before a save
 * and the snapshot after it never share array identity. Comparing with `!==` therefore marked both
 * lists as changed on every save - including a save that changed nothing - and the trail filled
 * with rows saying `[]` moved to `[]`, which is worse than no row: it reads like an edit that never
 * happened. Arrays compare by content, in either order, because a reordered list is not an edit
 * an operator made. It sits at the end of the module because both stores above use it and nothing
 * else does.
 */
function sameConfigValue(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    const normalize = (list) => list.map((item) => JSON.stringify(item)).sort();
    const left = normalize(a);
    const right = normalize(b);
    return left.every((item, index) => item === right[index]);
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return a === b;
}

// The one actor a status change may name without an account: the automatic report threshold bans a
// target from a report count, not from a session. It is a closed set of one, so a caller cannot
// invent a second name and skip the reviewer lookup with it.
const SYSTEM_REVIEWERS = new Set(['system_report_threshold']);

function isSystemReviewer(uid) {
  return SYSTEM_REVIEWERS.has(String(uid || '').trim());
}

/**
 * How long a refusal has left to wait, as the person reads it.
 *
 * Built from the number rather than from a set of sentences that happen to cover the cases someone
 * tried: one minute, two, or a count, and the same three forms for hours and again for days. A day is
 * the ceiling these windows can produce, so "يوم واحد" is the longest phrase that can come out of it
 * today; the plural day forms are here so that a window which grows cannot put "48 ساعة" in front of
 * a person, and a 25th hour would mean the number going in was wrong, not that the copy was.
 *
 * The copy is Egyptian colloquial like the rest of the app's sentences, which is why the dual is
 * spelled out rather than written as a numeral.
 */
function formatAgeWaitPhrase(remainingMs) {
  const ms = Math.max(0, Number(remainingMs) || 0);
  // Under a minute there is no whole number to say, and "0 دقيقة" would be a refusal that reads as
  // no wait at all. Saying less than a minute is the honest form and it is still a wait.
  if (ms < 60_000) return 'أقل من دقيقة';
  const minutes = Math.ceil(ms / 60_000);
  if (minutes === 1) return 'دقيقة واحدة';
  if (minutes === 2) return 'دقيقتين';
  if (minutes <= 10) return `${minutes} دقائق`;
  if (minutes < 60) return `${minutes} دقيقة`;
  const hours = Math.ceil(minutes / 60);
  if (hours === 1) return 'ساعة واحدة';
  if (hours === 2) return 'ساعتين';
  if (hours <= 10) return `${hours} ساعات`;
  if (hours < 24) return `${hours} ساعة`;
  const days = Math.ceil(ms / 86_400_000);
  if (days === 1) return 'يوم واحد';
  if (days === 2) return 'يومين';
  if (days <= 10) return `${days} أيام`;
  return `${days} يوم`;
}

// One sentence per refusal, all three built from the same phrase so no two refusals can drift. A
// store that stops calling these says something else, and the parity case in
// ageVerificationWaitMessage.test.js is what notices.
function ageCooldownSentence(remainingMs) {
  return `يمكن إعادة تقديم طلب التحقق بعد ${formatAgeWaitPhrase(remainingMs)}.`;
}

function ageRateLimitedSentence(remainingMs) {
  return `تم تكرار محاولات التحقق من العمر. يمكنك المحاولة مرة أخرى بعد ${formatAgeWaitPhrase(remainingMs)}.`;
}

// The correction limit was the one age refusal left that named no time while carrying one: it said
// "after the waiting period ends", up to a day of it, and the client shows this sentence and nothing
// else. Same builder, so the wait it now states is the same nextAvailableAtMs it sends.
function ageCorrectionLimitedSentence(remainingMs) {
  return `تم تكرار محاولات تصحيح تاريخ الميلاد. يمكنك المحاولة مرة أخرى بعد ${formatAgeWaitPhrase(remainingMs)}.`;
}

// Keep the existing debit key on the row the old writer would name. A second debit gets its own
// disjoint namespace only when both buckets moved; the transfer and treasury keys never change.
function coinTransferDebits({ uid, key, fromHost, fromAgency, wallet, rate, usdCents }) {
  return [
    ['AGENCY_EARNINGS', fromAgency, wallet.subAgentsEarningsCoins, fromHost > 0 ? 'coin-transfer-agency-debit' : 'coin-transfer-debit'],
    ['HOST_EARNINGS', fromHost, wallet.hostEarningsCoins, 'coin-transfer-debit']
  ].filter(([, amount]) => amount > 0).map(([bucket, amount, balanceAfter, prefix]) => ({
    bucket,
    delta: -amount,
    balanceAfter,
    idempotencyKey: `${prefix}:${uid}:${key}`,
    metadata: { rateCoinsPerUsd: rate, usdCents, withdrawableCoins: amount,
      fromHostCoins: bucket === 'HOST_EARNINGS' ? amount : 0,
      fromAgencyCoins: bucket === 'AGENCY_EARNINGS' ? amount : 0 }
  }));
}

// Recovery provenance is part of the charge itself. There is no second write that can be lost
// after money moves. The published chat message records which stages actually reached the buyer.
function mediaRecoveryCharges(rows, { buyerUid, chatId, messageId }) {
  return rows.flatMap((row) => {
    if (row.uid !== buyerUid || row.entryType !== 'GIFT_SENT') return [];
    const { mediaRecovery } = row.metadata || {};
    if (mediaRecovery?.chatId !== chatId || mediaRecovery.messageId !== messageId) return [];
    return [{ stage: mediaRecovery.stage, coins: -Number(row.delta) }];
  });
}

/**
 * How many purchases one recovery read may answer with.
 *
 * A bound, not a policy, and the same size as the app's own record of these debts
 * (`PaidMediaChargedLedger.MAX_IDS`): a buyer owed more than fifty refunds at once is a support
 * case, and the read is answering a screen that can only show one chat's messages at a time. The
 * newest purchases are the ones kept, because a refund window runs from the purchase.
 */
const PAID_MEDIA_RECOVERY_LIST_LIMIT = 50;

/**
 * Charge rows to one purchase per message, keeping the order they arrived in and the stages that
 * paid for each. Both stores end here, so the memory and Postgres answers are the same shape.
 */
function groupPaidMediaCharges(rows, { limit = PAID_MEDIA_RECOVERY_LIST_LIMIT } = {}) {
  const purchases = new Map();
  for (const row of rows) {
    const key = `${row.chatId}|${row.messageId}`;
    const found = purchases.get(key);
    if (found) {
      found.charges.push({ stage: row.stage, coins: row.coins });
      found.refunded = found.refunded || row.refunded === true;
      continue;
    }
    purchases.set(key, {
      chatId: row.chatId,
      messageId: row.messageId,
      charges: [{ stage: row.stage, coins: row.coins }],
      refunded: row.refunded === true
    });
  }
  return Array.from(purchases.values()).slice(0, Math.max(1, Number(limit) || PAID_MEDIA_RECOVERY_LIST_LIMIT));
}

/**
 * Whether a profile is hidden from this caller.
 *
 * The same question firestore.rules answers for a direct read of users/{uid}: a PRIVATE_HIDDEN
 * profile is readable by its owner and by staff, and by nobody else. The public profile API is the
 * other door to the same document - display name, rank and the gifts an account received - and it
 * answered every signed-in account whatever the setting said, so a user who chose "completely
 * hidden" was hidden in the app's lists and still served by the API that the profile screen and the
 * gift feed call. Unknown uids keep the answer they had (nothing is hidden about a row that does not
 * exist), and the owner always sees their own.
 *
 * Declared at the end of the module so no line above moves: docs cite this file by line number.
 */
function isProfileHiddenFrom(user, { viewerUid = null, viewerIsStaff = false } = {}) {
  if (!user) return false;
  if (String(user.profileVisibility || 'PUBLIC').toUpperCase() !== 'PRIVATE_HIDDEN') return false;
  if (viewerIsStaff) return false;
  return !(viewerUid && String(viewerUid) === String(user.uid));
}

export { roleAuditSnapshot, sameConfigValue, isSystemReviewer, formatAgeWaitPhrase, ageCooldownSentence, ageRateLimitedSentence, ageCorrectionLimitedSentence, coinTransferDebits, mediaRecoveryCharges, groupPaidMediaCharges, isProfileHiddenFrom, PAID_MEDIA_RECOVERY_LIST_LIMIT };
