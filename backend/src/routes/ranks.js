/**
 * Badges and ranks: the public badge tiers, the caller's own badge level, the caller's own rank,
 * and the creator leaderboard.
 *
 * Four short reads, one module, because they answer from the same two ledger calls - the badge
 * tier table and the rank score - and a client that shows a profile calls all four. They are a
 * domain, not a size: the leaderboard is the same score /api/ranks/me reports, with a viewer
 * position attached for a caller who falls outside the page.
 */

export function createRanksRoutes({ sendJson }) {
  const dispatch = async ({ activeLedger, method, parsedUrl, pathname, res, user }) => {
    // Broadcast badges: public level config + own progress
    if (method === 'GET' && pathname === '/api/badges/config') {
      return sendJson(res, 200, { levels: await activeLedger.getBadgeLevels() });
    }

    if (method === 'GET' && pathname === '/api/badges/me') {
      return sendJson(res, 200, await activeLedger.getMyBadgeStatus(user.uid));
    }

    // The account's own rank, with the tier table so the app can show progress.
    if (method === 'GET' && pathname === '/api/ranks/me') {
      const rank = await activeLedger.getUserRank(user.uid);
      return sendJson(res, 200, { rank, tiers: await activeLedger.getRankTiers() });
    }

    // The creator leaderboard: real positions over the same rank score /api/ranks/me reports,
    // plus the caller's own position when it falls outside the page. The page size is clamped
    // by the ledger, so a caller cannot ask for the whole table.
    if (method === 'GET' && pathname === '/api/ranks/leaderboard') {
      const limit = Number(parsedUrl.searchParams.get('limit') || '20');
      return sendJson(res, 200, await activeLedger.getCreatorLeaderboard({ limit, viewerUid: user.uid }));
    }

    // Nothing in this module matched: the caller answers 404 as it did when these
    // routes were the tail of a block in server.js.
    return false;
  };

  // The router. `!== false` rather than a truthiness test, because a handler that falls
  // through without returning answers undefined and that request was still handled.
  return async (ctx) => (await dispatch(ctx)) !== false;
}
