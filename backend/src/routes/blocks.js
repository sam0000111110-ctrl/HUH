/**
 * The caller's own block list: read it, add to it, remove from it.
 *
 * Three routes, and its own file because it is a different list from the one friends.js writes.
 * This one is the ledger's: blockUser and unblockUser, read back as blockedUsers. /api/friends/block
 * is the friend graph's block, written to Firestore documents. Two lists, two stores, two files.
 */

export function createBlocksRoutes({ readJsonBody, sendJson }) {
  const dispatch = async ({ activeLedger, method, pathname, req, res, user }) => {
    if (method === 'GET' && pathname === '/api/blocks') {
      const blockedUsers = await activeLedger.getBlockedUsers(user.uid);
      return sendJson(res, 200, { blockedUsers });
    }

    if (method === 'POST' && pathname === '/api/blocks') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, await activeLedger.blockUser({
        blockerUid: user.uid,
        blockedUid: body.blockedUid
      }));
    }

    const unblockMatch = pathname.match(/^\/api\/blocks\/([^/]+)$/);
    if (method === 'DELETE' && unblockMatch) {
      return sendJson(res, 200, await activeLedger.unblockUser({
        blockerUid: user.uid,
        blockedUid: decodeURIComponent(unblockMatch[1])
      }));
    }

    // Nothing in this module matched: the caller answers 404 as it did when these
    // routes were the tail of a block in server.js.
    return false;
  };

  // The router. `!== false` rather than a truthiness test, because a handler that falls
  // through without returning answers undefined and that request was still handled.
  return async (ctx) => (await dispatch(ctx)) !== false;
}
