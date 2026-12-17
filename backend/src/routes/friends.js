/**
 * The friend graph: requests, and the accept / block / remove group.
 *
 * The three single-path routes share one block in server.js, because they share one body with a
 * branch on the path. That block moved whole, so the branch is still there and still in the same
 * order; splitting it into three handlers would have been a rewrite, not a move.
 *
 * The block here is the friend graph's: it writes Firestore documents. The caller's own block list
 * is /api/blocks, in blocks.js, and goes through the ledger.
 */

import { CallEngineError } from '../callEngine.js';
import { PENDING_FRIEND_REQUEST_LIMIT, countPendingOutgoing, isPlainUid } from '../friendRequests.js';

export function createFriendsRoutes({ adminBridge, logger, readJsonBody, sendJson }) {
  const dispatch = async ({ activeLedger, method, pathname, req, res, user }) => {
    // that carried a name the sender invented would be an impersonation path (H51). The only
    // field this route reads from the body is the target.
    // Both identities in a friendship come from the profile documents, which only their owners
    // may write. Shared by the request route and the accept/block/remove routes below.
    const friendProfileIdentity = async (uid) => {
      let fields = {};
      try {
        const doc = await adminBridge.getDocument({ path: `users/${uid}` });
        if (doc?.exists) fields = doc.fields || {};
      } catch {
        fields = {};
      }
      return {
        exists: Boolean(fields && Object.keys(fields).length > 0),
        name: String(fields.displayName || '').trim().slice(0, 80),
        country: String(fields.country || fields.countryCode || '').trim().slice(0, 80)
      };
    };

    if (method === 'POST' && pathname === '/api/friends/requests') {
      const body = await readJsonBody(req);
      await activeLedger.assertUserCanOperate(user.uid, { requireAgeVerified: true });
      const targetUid = String(body.targetUid || '').trim();
      if (!targetUid) {
        throw new CallEngineError('MISSING_TARGET', 'معرّف المستخدم مطلوب', 400);
      }
      // The Admin SDK does not escape a path segment, so the target must be a plain uid before
      // it decides where the second write lands.
      if (!isPlainUid(targetUid)) {
        throw new CallEngineError('INVALID_FRIEND_TARGET', 'معرّف المستخدم غير صالح', 400);
      }
      if (targetUid === user.uid) {
        throw new CallEngineError('INVALID_FRIEND_TARGET', 'لا يمكن إرسال طلب صداقة لنفسك', 400);
      }
      const [myBlocks, theirBlocks] = await Promise.all([
        activeLedger.getBlockedUsers(user.uid),
        activeLedger.getBlockedUsers(targetUid)
      ]);
      if (myBlocks.includes(targetUid) || theirBlocks.includes(user.uid)) {
        throw new CallEngineError('FRIEND_REQUEST_BLOCKED', 'لا يمكن إرسال طلب صداقة لهذا المستخدم', 403);
      }
      const existingOutgoing = await adminBridge.getDocument({ path: `users/${user.uid}/friends/${targetUid}` });
      const existingStatus = existingOutgoing?.exists ? String(existingOutgoing.fields?.status || '') : '';
      const [mine, theirs] = await Promise.all([friendProfileIdentity(user.uid), friendProfileIdentity(targetUid)]);
      // A repeat request must not walk an accepted friendship back to pending: the write below
      // merges status, so without this the second tap would undo the acceptance.
      if (existingStatus === 'ACCEPTED') {
        const myCountryAccepted = mine.country || 'العالم';
        return sendJson(res, 200, {
          ok: true,
          targetUid,
          duplicate: true,
          status: 'ACCEPTED',
          sender: { name: mine.name || String(user.name || '').trim().slice(0, 80) || 'مستخدم HUH', country: myCountryAccepted }
        });
      }
      // A modest ceiling on unanswered requests. Without it one account can put a request in
      // front of every user it can name, and the recipient has no way to tell that apart from a
      // person who is simply sociable. A repeat request to the same person is the same request,
      // so it is not counted again.
      if (existingStatus !== 'PENDING_OUTGOING') {
        // A count that cannot be made refuses the request. Folding the failure into null - which is
        // what the old .catch(() => null) did - meant a Firestore FAILED_PRECONDITION from a missing
        // collection-group index turned the ceiling off for every caller, silently, on every request.
        // Refusing a request when the count breaks is a small annoyance; allowing unlimited requests
        // is the hole.
        let pendingOutgoing;
        try {
          pendingOutgoing = await countPendingOutgoing({ adminBridge, uid: user.uid });
        } catch (err) {
          logger.error('friend_request_count_failed', {
            uid: user.uid,
            reason: String(err?.message || err).slice(0, 300)
          });
          throw new CallEngineError(
            'FRIEND_REQUEST_CHECK_UNAVAILABLE',
            'تعذر التحقق من طلبات الصداقة الآن، حاول مرة أخرى',
            503
          );
        }
        if (pendingOutgoing >= PENDING_FRIEND_REQUEST_LIMIT) {
          throw new CallEngineError(
            'FRIEND_REQUEST_LIMIT',
            'لديك عدد كبير من طلبات الصداقة المعلّقة. انتظر ردًا على أحدها أولًا.',
            429,
            { pendingLimit: PENDING_FRIEND_REQUEST_LIMIT, pendingOutgoing }
          );
        }
      }
      if (!theirs.exists) {
        throw new CallEngineError('FRIEND_TARGET_NOT_FOUND', 'هذا المستخدم غير موجود', 404);
      }
      // Same shape and defaults the app wrote before this endpoint existed, so switching the
      // client over changes only where the identity comes from.
      const myName = mine.name || String(user.name || '').trim().slice(0, 80) || 'مستخدم HUH';
      const myCountry = mine.country || 'العالم';
      const theirName = theirs.name || 'مستخدم HUH';
      const theirCountry = theirs.country || 'العالم';
      const now = new Date();
      await adminBridge.setDocument({
        path: `users/${user.uid}/friends/${targetUid}`,
        fields: {
          name: theirName,
          country: theirCountry,
          status: 'PENDING_OUTGOING',
          lastMessage: 'تم إرسال طلب الصداقة',
          isOnline: true,
          updatedAt: now
        }
      });
      await adminBridge.setDocument({
        path: `users/${targetUid}/friends/${user.uid}`,
        fields: {
          name: myName,
          country: myCountry,
          status: 'PENDING_INCOMING',
          lastMessage: 'يرغب في إضافتك كصديق',
          isOnline: true,
          updatedAt: now
        }
      });
      return sendJson(res, 200, {
        ok: true,
        targetUid,
        // What the request now says about the sender, so the app can show the truth rather
        // than the dialog's guess.
        sender: { name: myName, country: myCountry }
      });
    }

    // The rules no longer let a client write a friends document in either direction, so accept,
    // block and remove live here: the actor is the token, the target is the body, and both copies
    // are written from the profile documents. Declining a pending request and unfriending are the
    // same action on both copies, which is why they share one route.
    if (method === 'POST' && (
      pathname === '/api/friends/accept' ||
      pathname === '/api/friends/block' ||
      pathname === '/api/friends/remove'
    )) {
      const body = await readJsonBody(req);
      const targetUid = String(body.targetUid || '').trim();
      if (!isPlainUid(targetUid)) {
        throw new CallEngineError('INVALID_FRIEND_TARGET', 'معرّف المستخدم غير صالح', 400);
      }
      if (targetUid === user.uid) {
        throw new CallEngineError('INVALID_FRIEND_TARGET', 'لا يمكن تنفيذ هذا الإجراء على حسابك', 400);
      }
      await activeLedger.assertUserCanOperate(user.uid, { requireAgeVerified: true });
      const [myBlocks, theirBlocks] = await Promise.all([
        activeLedger.getBlockedUsers(user.uid),
        activeLedger.getBlockedUsers(targetUid)
      ]);
      const blocked = myBlocks.includes(targetUid) || theirBlocks.includes(user.uid);
      const now = new Date();
      const myDoc = await adminBridge.getDocument({ path: `users/${user.uid}/friends/${targetUid}` });
      const theirDoc = await adminBridge.getDocument({ path: `users/${targetUid}/friends/${user.uid}` });
      const myStatus = myDoc?.exists ? String(myDoc.fields?.status || '') : null;
      const theirStatus = theirDoc?.exists ? String(theirDoc.fields?.status || '') : null;

      if (pathname === '/api/friends/accept') {
        // Checked again here, not only when the request was sent: a block placed while the
        // request was pending has to stop the acceptance.
        if (blocked) {
          throw new CallEngineError('FRIEND_REQUEST_BLOCKED', 'لا يمكن قبول طلب صداقة لهذا المستخدم', 403);
        }
        // A repeat of an accept that already landed answers with the state instead of a refusal:
        // the acceptance happened, and a client whose connection dropped after the server
        // committed would otherwise read the repeat as "there is no request" - the false failure
        // the sibling request route avoids by answering 200 {duplicate: true} for the same state.
        if (myStatus === 'ACCEPTED' && theirStatus === 'ACCEPTED') {
          return sendJson(res, 200, { ok: true, targetUid, duplicate: true, status: 'ACCEPTED' });
        }
        if (myStatus !== 'PENDING_INCOMING' || theirStatus !== 'PENDING_OUTGOING') {
          throw new CallEngineError('FRIEND_REQUEST_NOT_FOUND', 'لا يوجد طلب صداقة معلّق من هذا المستخدم', 409);
        }
        const mine = await friendProfileIdentity(user.uid);
        await adminBridge.setDocument({
          path: `users/${user.uid}/friends/${targetUid}`,
          fields: { status: 'ACCEPTED', lastMessage: 'تم قبول الصداقة الآن', updatedAt: now }
        });
        await adminBridge.setDocument({
          path: `users/${targetUid}/friends/${user.uid}`,
          fields: {
            name: mine.name || String(user.name || '').trim().slice(0, 80) || 'مستخدم HUH',
            country: mine.country || 'العالم',
            status: 'ACCEPTED',
            lastMessage: 'تم قبول الصداقة الآن',
            updatedAt: now
          }
        });
        return sendJson(res, 200, { ok: true, targetUid, status: 'ACCEPTED' });
      }

      if (pathname === '/api/friends/block') {
        await adminBridge.setDocument({
          path: `users/${user.uid}/blocks/${targetUid}`,
          fields: { blockedAt: now }
        });
        const writes = [];
        if (myStatus) {
          writes.push(adminBridge.setDocument({
            path: `users/${user.uid}/friends/${targetUid}`,
            fields: { status: 'BLOCKED', lastMessage: 'تم حظر المستخدم', updatedAt: now }
          }));
        }
        if (theirStatus) {
          writes.push(adminBridge.setDocument({
            path: `users/${targetUid}/friends/${user.uid}`,
            fields: { status: 'BLOCKED', lastMessage: 'تم حظر المستخدم', updatedAt: now }
          }));
        }
        await Promise.all(writes);
        return sendJson(res, 200, { ok: true, targetUid, status: 'BLOCKED' });
      }

      await Promise.all([
        myStatus ? adminBridge.deleteDocument({ path: `users/${user.uid}/friends/${targetUid}` }) : Promise.resolve(),
        theirStatus ? adminBridge.deleteDocument({ path: `users/${targetUid}/friends/${user.uid}` }) : Promise.resolve()
      ]);
      return sendJson(res, 200, { ok: true, targetUid, removed: true });
    }

    // Nothing in this module matched: the caller answers 404 as it did when these
    // routes were the tail of a block in server.js.
    return false;
  };

  // The router. `!== false` rather than a truthiness test, because a handler that falls
  // through without returning answers undefined and that request was still handled.
  return async (ctx) => (await dispatch(ctx)) !== false;
}
