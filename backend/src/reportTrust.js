/**
 * Who may count toward the automatic report ban.
 *
 * Ten distinct reporters inside seven days bans an account and marks the devices it has been seen
 * on, and an appeal is the only way back. That number is an abuse signal only if the ten are people
 * the account actually met: ten throwaway accounts aimed at one top host cost a few minutes and take
 * a host's revenue off the platform.
 *
 * So a report is always filed - a genuine report from a stranger is still worth a moderator's
 * attention - and only a report from a reporter who is both old enough and has actually interacted
 * with the target counts toward the automatic ban. The rest are stored, queued and visible, and the
 * row says why it did not count (`trustEvidence`), so a moderator reading a flood can see its shape.
 *
 * Both relationship signals are facts the server holds, not the client's word:
 *   - a chat: the private_chats/{chatId} document, whose id is the two uids sorted and joined, and
 *     which only those two accounts can write. A throwaway account cannot manufacture one against a
 *     target who never opened a chat with it.
 *   - a call: a record the call engine wrote, counted only when the server saw BOTH participants in
 *     the room. A call that was dialled and never answered is not a meeting, and it is the cheapest
 *     thing an attacker could otherwise produce.
 *
 * The account age comes from the ledger row, never from the token: a token carries when the session
 * started, and a session can be started on an account created minutes ago.
 */

/** The defaults. Both are knobs, not flags: the safe behaviour is the behaviour, and these tune it. */
export const REPORT_TRUST = Object.freeze({
  // A day. Long enough that ten accounts made for the purpose cannot report the same afternoon, short
  // enough that a real person's first-day report still counts as soon as they have met someone.
  minReporterAccountAgeMs: 24 * 60 * 60 * 1000,
  // The ceiling on the knob, so a typo in the environment cannot make every report uncounted forever.
  maxReporterAccountAgeMs: 30 * 24 * 60 * 60 * 1000
});

/**
 * The policy in force. `REPORT_BAN_MIN_REPORTER_ACCOUNT_AGE_HOURS` sets the account age in hours; 0
 * disables the age rule and leaves the relationship rule alone, which is the part that matters.
 */
export function resolveReportTrustPolicy(env = process.env) {
  // An unset variable is the default, not zero: Number('') is 0, which would silently disable the
  // rule for every deployment that never set the knob.
  const text = String(env.REPORT_BAN_MIN_REPORTER_ACCOUNT_AGE_HOURS ?? '').trim();
  const raw = text === '' ? Number.NaN : Number(text);
  const hours = Number.isFinite(raw) && raw >= 0 ? raw : REPORT_TRUST.minReporterAccountAgeMs / 3_600_000;
  const ms = Math.min(hours * 3_600_000, REPORT_TRUST.maxReporterAccountAgeMs);
  return { minReporterAccountAgeMs: ms };
}

/** The chat id the app and the rules use: both uids, sorted, joined by an underscore. */
export function chatIdFor(a, b) {
  return [String(a || '').trim(), String(b || '').trim()].sort().join('_');
}

/** Both participants were seen in the room by the server, or the call has a measured connected time. */
function callWasReal(call) {
  const caller = String(call?.callerId || '');
  const callee = String(call?.calleeId || '');
  if (!caller || !callee) return false;
  if (Number(call?.connectedDurationSeconds || 0) > 0) return true;
  const observed = call?.firstObservedAtByUid || {};
  return Number(observed[caller] || 0) > 0 && Number(observed[callee] || 0) > 0;
}

/**
 * Build the probe the report route asks before a report is allowed to count.
 *
 * @param {object} deps
 * @param {object|null} deps.adminBridge Firestore reads; null means chat evidence cannot be checked.
 * @param {() => object|null} deps.getCallEngine The call engine, resolved lazily (it is built after
 *   the routes in server.js and a test server may not have one at all).
 */
export function createReportRelationshipProbe({ adminBridge = null, getCallEngine = null } = {}) {
  return async function relationshipBetween({ reporterUid, targetUid, chatId = null } = {}) {
    const reporter = String(reporterUid || '').trim();
    const target = String(targetUid || '').trim();
    if (!reporter || !target || reporter === target) return { related: false, evidence: null };

    // The chat first: it is the relationship a report about a message already proves, and it is the
    // one a person harassed in a call has too, because the app opens the chat with the call.
    if (adminBridge && typeof adminBridge.getDocument === 'function') {
      const id = chatId || chatIdFor(reporter, target);
      try {
        const doc = await adminBridge.getDocument({ path: `private_chats/${id}` });
        if (doc && doc.exists !== false) return { related: true, evidence: 'CHAT' };
      } catch {
        // A bridge that cannot answer is not evidence of a relationship; fall through to the calls.
      }
    }

    const engine = typeof getCallEngine === 'function' ? getCallEngine() : null;
    const calls = engine && engine.calls && typeof engine.calls.values === 'function'
      ? Array.from(engine.calls.values())
      : [];
    for (const call of calls) {
      const caller = String(call?.callerId || '');
      const callee = String(call?.calleeId || '');
      const pair = (caller === reporter && callee === target) || (caller === target && callee === reporter);
      if (!pair || !callWasReal(call)) continue;
      return { related: true, evidence: 'CALL' };
    }
    return { related: false, evidence: null };
  };
}

/**
 * The verdict for one filing: may this report count toward the automatic ban, and if not, why not.
 * The reason is stored on the row so the moderation queue can say what a flood is made of.
 */
export async function evaluateReportTrust({
  activeLedger,
  probe = null,
  policy = REPORT_TRUST,
  reporterUid,
  targetUid,
  chatId = null,
  messageVerified = false
} = {}) {
  const target = String(targetUid || '').trim();
  if (!target) return { countsTowardBan: false, evidence: 'NO_TARGET' };
  if (String(reporterUid || '').trim() === target) return { countsTowardBan: false, evidence: 'SELF_REPORT' };

  // A ledger that cannot answer is read as a new account: the report is filed either way, and the
  // count is the half that has to fail closed.
  const ageMs = await Promise.resolve()
    .then(() => activeLedger.getReporterAccountAgeMs({ uid: reporterUid }))
    .then((value) => Number(value) || 0)
    .catch(() => 0);
  if (ageMs < Number(policy?.minReporterAccountAgeMs || 0)) {
    return { countsTowardBan: false, evidence: 'NEW_ACCOUNT' };
  }

  // A report about a message already proves the chat: the route refuses a chatId that is not the two
  // uids sorted, and refuses a message that does not exist inside it.
  if (messageVerified) return { countsTowardBan: true, evidence: 'CHAT' };

  if (typeof probe !== 'function') return { countsTowardBan: false, evidence: 'NO_RELATIONSHIP' };
  const related = await probe({ reporterUid, targetUid: target, chatId }).catch(() => ({ related: false, evidence: null }));
  return related?.related === true
    ? { countsTowardBan: true, evidence: String(related.evidence || 'RELATIONSHIP') }
    : { countsTowardBan: false, evidence: 'NO_RELATIONSHIP' };
}
