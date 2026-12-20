/**
 * Matchmaking: join, poll and leave.
 *
 * One queue's lifecycle in three routes, kept together and in the order they had in server.js.
 * Join is where a match is charged, so it is the one that reads the pricing view and the caller's
 * wallet before it enqueues.
 */

import crypto from 'node:crypto';
import { resolveAdminRoleSync } from '../ledgerStore.js';
import { capDisplayName } from '../displayName.js';
import { calculateMatchCost } from '../realtimeEngine.js';

export function createMatchRoutes({ adminBridge, logger, pendingMatchSettlements, readJsonBody, realtimeEngine, releaseExpiredQueueHolds, releaseHoldSafely, sendJson }) {
  const dispatch = async ({ activeLedger, effectiveUser, method, pathname, req, res, user }) => {
    if (method === 'POST' && pathname === '/api/match/join') {
      const body = await readJsonBody(req);
      await activeLedger.assertUserCanOperate(user.uid, { requireAgeVerified: true });
      const activeExisting = realtimeEngine.getActiveMatch(user.uid);
      if (activeExisting) {
        if (pendingMatchSettlements.has(activeExisting.matchId)) return sendJson(res, 200, { status: 'WAITING' });
        const summary = await activeLedger.getWalletSummary(user.uid, 5);
        return sendJson(res, 200, { ...activeExisting, wallet: summary.wallet });
      }

      const prevHoldId = realtimeEngine.takeWaitingHoldId(user.uid);
      if (prevHoldId) {
        await releaseHoldSafely(activeLedger, prevHoldId, 'MATCH_QUEUE_REJOIN');
      }

      const summary = await activeLedger.getWalletSummary(user.uid, 5);
      const requiredCost = calculateMatchCost({
        chatType: body.chatType || 'VIDEO',
        genderFilter: body.genderFilter || 'ANY',
        countryFilter: body.countryFilter || 'ANY'
      });

      const holdRes = await activeLedger.holdCoins({
        uid: user.uid,
        amount: requiredCost,
        purpose: 'MATCH_HOLD',
        idempotencyKey: body.idempotencyKey ? `c:${user.uid}:${String(body.idempotencyKey).trim()}` : `match_hold_${user.uid}_${crypto.randomUUID()}`
      });

      const blockedUids = await activeLedger.getBlockedUsers(user.uid);
      let matchResult;
      try {
        matchResult = realtimeEngine.joinMatchQueue({
          uid: user.uid,
          // The name the partner's screen shows, so it comes from the account and never from the
          // body: the caller is the one person in this match whose name it is not, and a typed name
          // here would let a queue entry introduce itself as somebody else to the person it is
          // paired with. The call route's callerName has the same rule, for the same reason.
          displayName: capDisplayName(summary.user.displayName || user.name || ''),
          country: body.country || '',
          countryCode: body.countryCode || 'SA',
          userGender: body.userGender || 'ANY',
          age: summary.user.ageYears,
          allowUnverifiedAdmin: resolveAdminRoleSync(summary.user.adminRole) !== 'NONE' || resolveAdminRoleSync(effectiveUser.adminRole) !== 'NONE',
          bio: body.bio || '',
          chatType: body.chatType || 'VIDEO',
          genderFilter: body.genderFilter || 'ANY',
          countryFilter: body.countryFilter || 'ANY',
          blockedUids,
          // Server-owned: the queue pairs boosted accounts first, and the client never sends this.
          boostedUntilMs: await activeLedger.getActiveBoostUntil(user.uid),
          holdId: holdRes.hold.holdId
        });
      } catch (err) {
        await releaseHoldSafely(activeLedger, holdRes.hold.holdId, 'MATCH_JOIN_FAILED');
        throw err;
      }

      if (matchResult.status === 'MATCHED' && matchResult.newlyMatched) {
        const { matchId, partnerUid, partnerHoldId, callerHoldId, chatType } = matchResult;
        pendingMatchSettlements.add(matchId);
        const capture = (uid, holdId, captureAmount) => ({
          holdId, captureAmount, entryType: 'MATCH_SPEND', description: `مطابقة عشوائية (${chatType})`,
          creditPlatformRevenue: true, idempotencyKey: `match_${matchId}_${uid}`
        });
        const captures = [
          ...(partnerHoldId ? [capture(partnerUid, partnerHoldId, matchResult.partnerCostCoins)] : []),
          capture(user.uid, callerHoldId, matchResult.costCoins)
        ];
        // The current engine cannot skip a requested gender filter. If it supplies a difference,
        // however, the refund must commit with the captures, never be owed after a partial write.
        const refunds = [[user.uid, matchResult.filterRefundCoins], [partnerUid, matchResult.partnerFilterRefundCoins]]
          .filter(([uid, amount]) => uid && Number.isInteger(amount) && amount > 0)
          .map(([uid, amount]) => ({ uid, amount, matchId, reason: 'GENDER_FILTER_UNAVAILABLE',
            description: `استرداد فرق فلتر الجنس لأن الطرف الآخر لم يعلن جنسه (+${amount} نقطة)` }));
        try {
          await releaseExpiredQueueHolds(activeLedger, matchResult.expiredEntries);
          const { callerCapture, filterRefunds } = await activeLedger.settleMatchHolds({ captures, refunds });
          matchResult.wallet = callerCapture.wallet;
          if (filterRefunds.length) {
            matchResult.filterRefunds = filterRefunds.map((result, i) => ({
              uid: refunds[i].uid, coins: refunds[i].amount, duplicate: Boolean(result.duplicate)
            }));
            const callerRefund = filterRefunds[refunds.findIndex(({ uid }) => uid === user.uid)];
            if (callerRefund?.wallet) matchResult.wallet = callerRefund.wallet;
          }
        } catch (err) {
          realtimeEngine.abortMatch(matchId);
          const releases = await Promise.allSettled([callerHoldId, partnerHoldId].map((holdId) =>
            releaseHoldSafely(activeLedger, holdId, 'MATCH_SETTLEMENT_FAILED')));
          for (const [index, result] of releases.entries()) {
            if (result.status === 'rejected') {
              logger.error('match_hold_release_failed', { matchId, holdId: [callerHoldId, partnerHoldId][index], code: result.reason?.code || 'UNKNOWN' });
            }
          }
          throw err;
        } finally {
          pendingMatchSettlements.delete(matchId);
        }

        // The app's in-match chat lives in Firestore matches/{matchId}/messages and
        // firestore.rules resolves participants from the parent doc. Only the server
        // creates it, so both sides get a working chat (a client-created doc could
        // claim any participant).
        try {
          await adminBridge.setDocument({
            path: `matches/${matchResult.matchId}`,
            fields: {
              matchId: matchResult.matchId,
              participantIds: [String(user.uid), String(matchResult.partnerUid || '')].filter(Boolean),
              chatType: matchResult.chatType || 'VIDEO',
              createdAt: new Date(),
              createdBy: 'server'
            }
          });
        } catch (matchDocErr) {
          console.error(JSON.stringify({
            level: 'warn',
            msg: 'match_doc_write_failed',
            matchId: matchResult.matchId,
            error: matchDocErr && matchDocErr.message ? matchDocErr.message : String(matchDocErr)
          }));
        }

        await activeLedger.recordServerActivity({ uid: user.uid, activityType: 'MATCH_COMPLETED', count: 1 });
        if (matchResult.partnerUid) {
          await activeLedger.recordServerActivity({ uid: matchResult.partnerUid, activityType: 'MATCH_COMPLETED', count: 1 });
        }
      } else {
        await releaseExpiredQueueHolds(activeLedger, matchResult.expiredEntries);
        if (matchResult.status === 'WAITING') matchResult.wallet = holdRes.wallet;
      }
      return sendJson(res, 200, matchResult);
    }

    if (method === 'GET' && pathname === '/api/match/poll') {
      const pollRes = realtimeEngine.pollMatchQueue(user.uid);
      await releaseExpiredQueueHolds(activeLedger, pollRes.expiredEntries);
      if (pollRes.status === 'MATCHED') {
        if (pendingMatchSettlements.has(pollRes.matchId)) return sendJson(res, 200, { status: 'WAITING' });
        const summary = await activeLedger.getWalletSummary(user.uid, 5);
        pollRes.wallet = summary.wallet;
      }
      return sendJson(res, 200, pollRes);
    }

    if (method === 'POST' && pathname === '/api/match/leave') {
      const body = await readJsonBody(req);
      const leaveRes = await realtimeEngine.leaveMatchQueueOrSession({
        uid: user.uid,
        matchId: body.matchId || null
      });
      if (leaveRes.releasedHoldId) {
        const rel = await releaseHoldSafely(activeLedger, leaveRes.releasedHoldId, 'MATCH_QUEUE_LEFT');
        if (rel?.wallet) {
          leaveRes.wallet = rel.wallet;
        }
      }
      return sendJson(res, 200, leaveRes);
    }

    // Nothing in this module matched: the caller answers 404 as it did when these
    // routes were the tail of a block in server.js.
    return false;
  };

  // The router. `!== false` rather than a truthiness test, because a handler that falls
  // through without returning answers undefined and that request was still handled.
  return async (ctx) => (await dispatch(ctx)) !== false;
}
