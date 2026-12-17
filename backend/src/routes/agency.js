/**
 * The agency surface: the dashboard, host applications, sub-agent rates, and the invite lifecycle
 * (create, list, mine, accept, decline, cancel).
 *
 * Ten routes over one domain, three of them path patterns. This module dispatches its own routes
 * in order rather than exposing a table keyed by "METHOD /path", because a pattern cannot be a
 * key and the order is what decides which pattern a request matches. The order is the one the
 * routes had in server.js.
 */

export function createAgencyRoutes({ assertFeatureEnabled, deliverAgencyInvite, featureFlags, inviteDeliveryOutcome, readJsonBody, sendJson }) {
  const dispatch = async ({ activeLedger, effectiveUser, method, pathname, req, res, user }) => {
    if (method === 'GET' && pathname === '/api/agency/dashboard') {
      assertFeatureEnabled(featureFlags.agenciesEnabled, 'AGENCIES_ENABLED', 'لوحة الوكالات');
      return sendJson(res, 200, await activeLedger.getAgencyDashboard(user.uid));
    }

    if (method === 'POST' && pathname === '/api/host/apply') {
      assertFeatureEnabled(featureFlags.agenciesEnabled, 'AGENCIES_ENABLED', 'التقديم كمضيف');
      const body = await readJsonBody(req);
      return sendJson(res, 200, await activeLedger.applyForHost({
        uid: user.uid,
        agencyName: body.agencyName || '',
        // The recruiting sub-agent's code, when the host has one. It decides who earns on this
        // host from now on, so an unknown code attributes nobody rather than guessing.
        agentCode: body.agentCode || body.referralCode || ''
      }));
    }

    const hostAttributionMatch = pathname.match(/^\/api\/agency\/hosts\/([^/]+)\/attribution$/);
    if (method === 'POST' && hostAttributionMatch) {
      assertFeatureEnabled(featureFlags.agenciesEnabled, 'AGENCIES_ENABLED', 'إدارة الوكالات');
      const body = await readJsonBody(req);
      const result = await activeLedger.assignHostToSubAgent({
        actorUid: user.uid,
        hostUid: decodeURIComponent(hostAttributionMatch[1]),
        subAgentUid: body.subAgentUid || null,
        // SUPER_ADMIN or the agency owner. A platform role that manages host applications is not
        // thereby entitled to move commission between two agents, which is what reassignment does.
        isAdmin: effectiveUser.adminRole === 'SUPER_ADMIN'
      });
      return sendJson(res, 200, result);
    }

    const subAgentRateMatch = pathname.match(/^\/api\/agency\/sub-agents\/([^/]+)\/rate$/);
    if (method === 'POST' && subAgentRateMatch) {
      assertFeatureEnabled(featureFlags.agenciesEnabled, 'AGENCIES_ENABLED', 'إدارة الوكلاء');
      const body = await readJsonBody(req);
      const result = await activeLedger.setSubAgentCommission({
        actorUid: user.uid,
        subAgentUid: decodeURIComponent(subAgentRateMatch[1]),
        commissionPercent: body.commissionPercent,
        // A commission rate is a money term of another agency's contract, and the role matrix gives
        // AGENCY_MANAGER no money capability. Only the platform admin passes the owner check.
        isAdmin: effectiveUser.adminRole === 'SUPER_ADMIN'
      });
      return sendJson(res, 200, result);
    }

    if (method === 'POST' && pathname === '/api/agency/sub-agents') {
      assertFeatureEnabled(featureFlags.agenciesEnabled, 'AGENCIES_ENABLED', 'إدارة الوكلاء');
      const body = await readJsonBody(req);
      // This route used to mint a uid nobody could sign in as. It now creates an invite, which the
      // invitee accepts from their own account. The URL is kept as an alias so an app build that
      // still calls it cannot go back to minting; the canonical route is POST /api/agency/invites.
      const created = await activeLedger.createSubAgentInvite({
        agentUid: user.uid,
        inviteePhone: body.inviteePhone || '',
        inviteeEmail: body.inviteeEmail || '',
        commissionPercent: body.commissionPercent ?? null
      });
      // The offer stands whether or not this reaches anyone: delivery never decides that. What it
      // did is carried back in the answer, because the app has to say which of the two happened.
      const delivery = await deliverAgencyInvite({
        ledger: activeLedger, invite: created?.invite, inviterName: user.name || ''
      }).catch(() => ({ sent: false, reason: 'DELIVERY_FAILED' }));
      return sendJson(res, 201, { ...created, delivery: inviteDeliveryOutcome(delivery) });
    }

    // ----------------------------------------------------------------------------------------
    // Sub-agent invites (migration 051). An invite is an offer to a real account; the membership
    // is written when that account accepts, and nothing here mints a uid.
    // ----------------------------------------------------------------------------------------
    if (method === 'GET' && pathname === '/api/agency/invites') {
      assertFeatureEnabled(featureFlags.agenciesEnabled, 'AGENCIES_ENABLED', 'إدارة الوكلاء');
      return sendJson(res, 200, await activeLedger.listSubAgentInvites({ agentUid: user.uid }));
    }

    if (method === 'GET' && pathname === '/api/agency/invites/mine') {
      assertFeatureEnabled(featureFlags.agenciesEnabled, 'AGENCIES_ENABLED', 'إدارة الوكلاء');
      return sendJson(res, 200, await activeLedger.listMySubAgentInvites({ uid: user.uid }));
    }

    if (method === 'POST' && pathname === '/api/agency/invites') {
      assertFeatureEnabled(featureFlags.agenciesEnabled, 'AGENCIES_ENABLED', 'إدارة الوكلاء');
      const body = await readJsonBody(req);
      const created = await activeLedger.createSubAgentInvite({
        agentUid: user.uid,
        inviteePhone: body.inviteePhone || '',
        inviteeEmail: body.inviteeEmail || '',
        commissionPercent: body.commissionPercent ?? null
      });
      const delivery = await deliverAgencyInvite({
        ledger: activeLedger, invite: created?.invite, inviterName: user.name || ''
      }).catch(() => ({ sent: false, reason: 'DELIVERY_FAILED' }));
      return sendJson(res, 201, { ...created, delivery: inviteDeliveryOutcome(delivery) });
    }

    const inviteAcceptMatch = pathname.match(/^\/api\/agency\/invites\/([^/]+)\/accept$/);
    if (method === 'POST' && inviteAcceptMatch) {
      assertFeatureEnabled(featureFlags.agenciesEnabled, 'AGENCIES_ENABLED', 'إدارة الوكلاء');
      return sendJson(res, 200, await activeLedger.acceptSubAgentInvite({
        inviteId: decodeURIComponent(inviteAcceptMatch[1]),
        uid: user.uid
      }));
    }

    const inviteDeclineMatch = pathname.match(/^\/api\/agency\/invites\/([^/]+)\/decline$/);
    if (method === 'POST' && inviteDeclineMatch) {
      assertFeatureEnabled(featureFlags.agenciesEnabled, 'AGENCIES_ENABLED', 'إدارة الوكلاء');
      return sendJson(res, 200, await activeLedger.declineSubAgentInvite({
        inviteId: decodeURIComponent(inviteDeclineMatch[1]),
        uid: user.uid
      }));
    }

    const inviteCancelMatch = pathname.match(/^\/api\/agency\/invites\/([^/]+)\/cancel$/);
    if (method === 'POST' && inviteCancelMatch) {
      assertFeatureEnabled(featureFlags.agenciesEnabled, 'AGENCIES_ENABLED', 'إدارة الوكلاء');
      return sendJson(res, 200, await activeLedger.cancelSubAgentInvite({
        inviteId: decodeURIComponent(inviteCancelMatch[1]),
        actorUid: user.uid,
        // A platform admin may withdraw an offer an agency left standing. Nothing else about the
        // agency's book moves with it.
        isAdmin: effectiveUser.adminRole === 'SUPER_ADMIN'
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
