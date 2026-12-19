/**
 * The chat push notification route: POST /api/push/chat-notify.
 *
 * One route, and the last route before the admin gate in the chain, which is where it sat in
 * server.js. It reads the recipient, decides whether a push is owed, and answers the same shape
 * whether or not one was sent.
 */

export function createPushRoutes({ adminBridge, chatNotifyDedupe, logger, push, readJsonBody, sendJson }) {
  const dispatch = async ({ activeLedger, method, pathname, req, res, user }) => {
    if (method === 'POST' && pathname === '/api/push/chat-notify') {
      const body = await readJsonBody(req);
      const recipientUid = String(body.recipientUid || '').trim();
      if (!recipientUid || recipientUid === user.uid) {
        return sendJson(res, 400, {
          error: 'INVALID_RECIPIENT',
          message: 'معرّف المستقبل غير صالح'
        });
      }
      // The chat id is the two uids sorted, exactly as the client derives it,
      // so one user cannot ask the server to notify an unrelated account.
      const expectedChatId = [String(user.uid), recipientUid].sort().join('_');
      const chatId = String(body.chatId || expectedChatId).trim();
      if (chatId !== expectedChatId) {
        return sendJson(res, 400, {
          error: 'CHAT_ID_MISMATCH',
          message: 'معرّف المحادثة لا يطابق طرفي المحادثة'
        });
      }
      // A push must not reach someone who blocked you. The call path already reads the block list
      // in both directions and refuses with CALL_BLOCKED, and matchmaking and streams honour blocks
      // the same way; this was the one path that skipped it, so a blocked person could still put
      // text on the blocker's phone. One answer for both directions, so neither side learns who
      // blocked whom.
      const [myBlocks, theirBlocks] = await Promise.all([
        activeLedger.getBlockedUsers(user.uid),
        activeLedger.getBlockedUsers(recipientUid)
      ]);
      if (myBlocks.includes(recipientUid) || theirBlocks.includes(user.uid)) {
        return sendJson(res, 403, {
          error: 'CHAT_BLOCKED',
          message: 'لا يمكن إرسال إشعار لهذا الحساب'
        });
      }
      // The notification is about a message that exists and that this sender wrote, and its text
      // comes from the stored document rather than from this request. Otherwise any signed-in
      // account can put words of its choosing on any other account's phone without ever writing to
      // a chat - "your account is suspended, tap here" is exactly that.
      //
      // The shipping client sends recipientUid, chatId and text and no message id, so requiring one
      // turned every chat notification in the field into a silent 400. A missing id is therefore
      // resolved to the sender's own newest message in this chat, which keeps the same guarantee:
      // the text still comes from a stored document the sender wrote. Two limits keep that from
      // becoming a replay: the sender must have a message in this chat at all, and that message
      // must be recent, so an old one cannot be re-pushed as a stream of notifications.
      // One recency window for both branches. It used to guard only the id-less fallback, so a
      // client that always sends a message id skipped it and could re-push an old message.
      const CHAT_NOTIFY_RECENCY_WINDOW_MS = 2 * 60 * 1000;
      // How far a sender's clock may run ahead before its timestamp stops being credible. The client
      // stamps the message with its own device clock, and a single minute of tolerance refused every
      // notification from a phone a minute or two fast, which reads in the field as notifications
      // being broken. Five minutes covers ordinary skew; past that the timestamp is a replay being
      // staged, and it stays refused.
      const CHAT_NOTIFY_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;
      const nowMs = Date.now();
      const isStale = (sentAtMs) => !(sentAtMs > 0) || nowMs - sentAtMs > CHAT_NOTIFY_RECENCY_WINDOW_MS || sentAtMs - nowMs > CHAT_NOTIFY_FUTURE_TOLERANCE_MS;
      const messageId = String(body.messageId || '').trim();
      let storedMessage;
      if (messageId) {
        storedMessage = await adminBridge.getDocument({
          path: `private_chats/${chatId}/messages/${messageId}`
        });
        if (!storedMessage || storedMessage.exists === false) {
          return sendJson(res, 404, {
            error: 'MESSAGE_NOT_FOUND',
            message: 'الرسالة غير موجودة'
          });
        }

      } else {
        // A failed lookup is not an empty chat. Firestore answers FAILED_PRECONDITION when the
        // composite index this query needs is missing, and folding that into "not found" made a
        // missing index look like "this sender has no message": every old build lost its
        // notifications silently and the log said nothing.
        let recent;
        try {
          recent = await adminBridge.queryRecentChatMessages({ chatId, senderUid: user.uid, limit: 1 });
        } catch (err) {
          logger.error('chat_notify_message_lookup_failed', {
            uid: user.uid,
            chatId,
            reason: String(err?.message || err).slice(0, 300)
          });
          return sendJson(res, 503, {
            error: 'CHAT_LOOKUP_UNAVAILABLE',
            message: 'تعذر التحقق من الرسالة الآن، حاول مرة أخرى'
          });
        }
        const candidate = recent && Array.isArray(recent.documents) ? recent.documents[0] : null;
        if (!candidate) {
          return sendJson(res, 404, {
            error: 'MESSAGE_NOT_FOUND',
            message: 'لا توجد رسالة حديثة لهذا المرسل في هذه المحادثة'
          });
        }
        if (isStale(Number(candidate.fields?.timestamp || 0))) {
          return sendJson(res, 409, {
            error: 'MESSAGE_TOO_OLD',
            message: 'آخر رسالة في هذه المحادثة ليست حديثة'
          });
        }
        storedMessage = candidate;
      }
      if (String(storedMessage.fields?.senderId || '') !== String(user.uid)) {
        return sendJson(res, 403, {
          error: 'NOT_MESSAGE_SENDER',
          message: 'لا يمكن إرسال إشعار عن رسالة ليست لك'
        });
      }
      // The same recency window the fallback branch enforces, now on both branches: an old stored
      // message cannot be re-pushed as a stream of notifications just because the client knows its
      // id. It runs after the sender check, so a message that is not yours is still a plain 403.
      if (isStale(Number(storedMessage.fields?.timestamp || 0))) {
        return sendJson(res, 409, {
          error: 'MESSAGE_TOO_OLD',
          message: 'الرسالة قديمة ولا يمكن إرسال إشعار عنها'
        });
      }
      // One notification per stored message, whatever the client sends at it. Idempotent on
      // purpose: a repeat is not an error, it just does not ring the phone again.
      const notifyKey = `chat_notify:${chatId}:${messageId || String(storedMessage.id || storedMessage.name || '') || String(storedMessage.fields?.timestamp || '')}`;
      if (!chatNotifyDedupe.check(notifyKey).allowed) {
        return sendJson(res, 200, { notified: false, reason: 'DUPLICATE_NOTIFICATION' });
      }
      const result = await push.notifyChatMessage({
        senderUid: user.uid,
        senderName: user.name || '',
        recipientUid,
        // The stored text, so the notification cannot say anything the chat does not say.
        text: storedMessage.fields?.text || '',
        chatId
      });
      return sendJson(res, 200, {
        // `queued` is the background send (PUSH_ASYNC_SEND_ENABLED): accepted and not yet sent. With
        // the flag off it is never set, so this answers exactly what it always did.
        notified: Boolean(result?.sent || result?.queued),
        reason: result?.reason || null
      });
    }

    // Nothing in this module matched: the caller answers 404 as it did when these
    // routes were the tail of a block in server.js.
    return false;
  };

  // The router. `!== false` rather than a truthiness test, because a handler that falls
  // through without returning answers undefined and that request was still handled.
  return async (ctx) => (await dispatch(ctx)) !== false;
}
