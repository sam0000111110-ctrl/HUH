/**
 * The +18 age-verification submission.
 *
 * One route, and a separate file from billing.js next to it because the two share adjacency and
 * nothing else: this one writes the account's verification, the underage lock and the claim that
 * mirrors it, and billing never touches any of the three.
 */

import { capDisplayName, readDisplayName } from '../displayName.js';

export function createAgeVerificationRoutes({ applyClaimsWrite, mirrorUnderageLock, readJsonBody, sendJson }) {
  const dispatch = async ({ activeLedger, method, pathname, req, res, user }) => {
    if (method === 'POST' && pathname === '/api/age-verification/submit') {
      const body = await readJsonBody(req);
      const deviceId = req.headers['x-device-id'] || body.deviceId || null;
      // The same cap as the sign-in sync, on the same field: this route also creates or renames the
      // account, and a submission is not a reason for a longer name than a save is.
      const submittedDisplayName = body.displayName ? readDisplayName(body.displayName) : '';
      let sub;
      try {
        sub = await activeLedger.submitAgeVerification({
          uid: user.uid,
          displayName: submittedDisplayName || capDisplayName(user.name || ''),
          email: body.email || user.email || '',
          dob: body.dob,
          acceptedTermsAt: body.acceptedTermsAt,
          acceptedPrivacyAt: body.acceptedPrivacyAt,
          deviceId
        });
      } catch (err) {
        // The submission under 18 is what sets the lock, and the lock has to reach the document the
        // rules read before the answer goes back: the next thing this account does is try again,
        // and a rule that has not heard about the lock would let it through. A provider that throws
        // is the other way this path changes the lock: the clear in phase 1 has already landed, so
        // the ledger says unlocked while the document still says locked, and nothing else would ever
        // reconcile the two. So mirror the ledger's own answer, not a guess about the error code.
        // The mirror cannot change the answer: it is best-effort, and the rethrow is last.
        const gateAfterFailure = await activeLedger.getUserGateState(user.uid).catch(() => null);
        await mirrorUnderageLock(
          user.uid,
          gateAfterFailure?.user ? gateAfterFailure.user.underageLocked : err?.code === 'UNDERAGE_FORBIDDEN'
        ).catch(() => null);
        throw err;
      }
      // A document that predates the field is refused by the age rule, and nothing else would ever
      // give it one: the pending flag is only set by a failed mirror write, so the gate retry never
      // runs for an account that was never locked. This route has just read the ledger's answer, so
      // it writes that answer onto the document here, before the response. The app calls this route
      // first and Firestore second, so the mirror lands before the client's own write, and an
      // existing account is repaired by its first submission with no backfill.
      const gate = await activeLedger.getUserGateState(user.uid);
      await mirrorUnderageLock(user.uid, gate.user.underageLocked);
      if (sub.status === 'APPROVED') {
        await applyClaimsWrite(user.uid, { ageVerified: true });
      }
      return sendJson(res, 201, { submission: sub });
    }

    // Nothing in this module matched: the caller answers 404 as it did when these
    // routes were the tail of a block in server.js.
    return false;
  };

  // The router. `!== false` rather than a truthiness test, because a handler that falls
  // through without returning answers undefined and that request was still handled.
  return async (ctx) => (await dispatch(ctx)) !== false;
}
