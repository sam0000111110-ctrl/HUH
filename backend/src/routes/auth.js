/**
 * Sign-in state: the logout that ends a session on the server, and the sync that mirrors the
 * token's claims onto the account.
 *
 * They are the first authenticated routes after the app-copy admin table, in the position they
 * held in server.js, and they run after the account gate like every other authenticated route.
 * Logout is the only route that revokes a token the caller already holds; sync is the only one
 * that writes the entitlement claims, and both keep the behaviour they had inline.
 */

import { parseConfiguredAdminRoleMap } from '../authMiddleware.js';
import { capDisplayName, readDisplayName } from '../displayName.js';

export function createAuthRoutes({ accountGate, env, featureFlags, logger, readJsonBody, realtimeEngine, sendJson, tokenRevocationEnabled }) {
  const dispatch = async ({ activeLedger, method, pathname, req, res, user }) => {
    // Signing out ends the session on the server, not only in the client's memory. Without this a
    // token captured before sign-out kept working until it expired, because nothing bound a token
    // to a device and nothing was revoked on logout.
    if (method === 'POST' && pathname === '/api/auth/logout') {
      // A minute back, because the comparison is against the token's auth_time and two clocks are
      // never the same: a server running ahead of the signer would otherwise refuse a sign-in that
      // happened after the mark. The cost is that a token minted in the minute before a sign-out is
      // refused too, which is the safe direction for a revocation.
      const revokedAfterMs = Date.now() - 60_000;
      if (!tokenRevocationEnabled) {
        return sendJson(res, 200, { ok: true, revocationEnabled: false, revokedAfterMs: null });
      }
      const marked = await activeLedger.markSessionsValidAfter({ uid: user.uid, atMs: revokedAfterMs });
      accountGate.clear();
      if (marked.matched === false) {
        // The UPDATE matched no row, so nothing was revoked. Answering with a mark that was never
        // written would report a revocation that did not happen.
        logger.error('signout_revocation_no_row', { uid: user.uid });
        return sendJson(res, 200, { ok: true, revocationEnabled: true, revoked: false, revokedAfterMs: null });
      }
      try {
        await activeLedger.recordAuthAudit({
          actorUid: user.uid,
          action: 'SESSION_REVOKED_ON_SIGNOUT',
          details: { revokedAfterMs: marked.sessionsValidAfterMs, clientIp: req.socket?.remoteAddress || null }
        });
      } catch (auditErr) {
        logger.error('signout_revocation_audit_failed', { error: auditErr?.message });
      }
      return sendJson(res, 200, { ok: true, revocationEnabled: true, revoked: true, revokedAfterMs: marked.sessionsValidAfterMs });
    }

    if (method === 'POST' && pathname === '/api/auth/sync') {
      const body = await readJsonBody(req);
      // The token's verified claims win over anything the body posted, and a body value is stored
      // with its flag false: the phone and the email used to be whatever the client said, and a
      // super admin's badge list showed a typed number as if it were proved.
      const verifiedPhone = user.phoneVerified === true && user.phoneNumber ? user.phoneNumber : '';
      const verifiedEmail = user.emailVerified === true && user.email ? user.email : '';
      // The name is the one field here the caller is entitled to choose, so the body is the source -
      // and the cap is applied to it: the app trims and cuts its own saves at 80 characters
      // (FirestoreChatService.updateUserProfileFields), the create rule refuses more, and this path
      // used to store whatever arrived. Over the cap is a 400 rather than a cut, because a name cut
      // here is one the person did not choose and cannot see was changed.
      const requestedDisplayName = body.displayName ? readDisplayName(body.displayName) : '';
      const { created: accountCreated } = await activeLedger.ensureUser({
        uid: user.uid,
        displayName: requestedDisplayName || capDisplayName(user.name || ''),
        email: verifiedEmail || body.email || user.email || '',
        emailVerified: Boolean(verifiedEmail),
        phoneNumber: verifiedPhone || body.phoneNumber || '',
        phoneVerified: Boolean(verifiedPhone)
      });
      const summary = await activeLedger.getWalletSummary(user.uid, 50);
      // Only the configured role can be adopted, once, for an account with no ledger role.
      // Decision (assistant, 13 December 2026, under Sam's product delegation; reversible by Sam):
      // adoption is a setup convenience, not a deliberate grant of Firestore staff access. Leave
      // both the Firebase claim and staff_authority stamp untouched. A stamp alone makes existing
      // staff claims stale. Reversing this requires an explicit grant decision and writing the
      // role claim and stamp with the same change time, as the deliberate admin role edit does.
      const configuredRole = parseConfiguredAdminRoleMap(env).get(user.uid);
      if (configuredRole && (!summary.user.isAdmin || String(summary.user.adminRole || 'NONE') === 'NONE')) {
        const adopted = await activeLedger.adoptConfiguredAdminRole({ uid: user.uid, adminRole: configuredRole });
        if (adopted?.user) summary.user = adopted.user;
      }
      // The app's own public profile link, built here from the configured origin. The client used
      // to assemble https://ayer.app/u/<id> itself, a domain this product does not run (H57).
      //
      // An invitee learns they were invited here, on the call every account makes when it signs in,
      // rather than by opening a screen they have no reason to know about yet. This is the same read
      // /api/agency/invites/mine answers; failing to make it is not a failed sign-in, because the
      // account has signed in either way and the screen that lists invites asks for itself.
      let pendingAgencyInvites = [];
      if (featureFlags.agenciesEnabled) {
        try {
          const mine = await activeLedger.listMySubAgentInvites({ uid: user.uid });
          pendingAgencyInvites = Array.isArray(mine?.invites) ? mine.invites : [];
        } catch (err) {
          logger.error('sync_pending_invites_failed', {
            uid: user.uid,
            reason: String(err?.message || err).slice(0, 200)
          });
        }
      }
      return sendJson(res, 200, {
        ...summary,
        // The ledger created this account on this call, so the app can report a sign-up instead of
        // guessing from a profile that looks new. False on every other answer.
        accountCreated: Boolean(accountCreated),
        featureFlags,
        profileShareUrl: realtimeEngine.profileShareUrl(user.uid),
        pendingAgencyInvites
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
