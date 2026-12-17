/**
 * Account deletion: DELETE /api/account.
 *
 * One route and the longest single handler in the chain. It deletes in an order that matters -
 * paid media, content, friends, documents, the auth user, the ledger row - and that order is the
 * reason it is worth a file of its own rather than a chapter of a 3,900-line function.
 */

import { deleteAuthUserForDeletedAccount } from '../accountAuthDeletion.js';
import { authDeletionNotice, deletionMoneyNotice } from '../accountDeletionCopy.js';
import { deleteAccountScopedDocuments } from '../accountDocuments.js';
import { cleanupContentForDeletedUser } from '../contentRetention.js';
import { deleteFriendsForDeletedUser } from '../friendCleanup.js';
import { cleanupPaidMediaForDeletedUser } from '../paidMediaRetention.js';
import { anonymizeProfileForDeletedUser } from '../profileAnonymize.js';

export function createAccountRoutes({ accountGate, adminBridge, fetchImpl, markAccessRevoked, sendJson, terminateAllUserRealtimeSessions }) {
  const dispatch = async ({ activeLedger, method, pathname, res, user }) => {
    if (method === 'DELETE' && pathname === '/api/account') {
      // What the account is holding, read while it still exists. The deletion is not blocked by
      // any of it: the person asked to leave, and refusing to let them because they have coins
      // would trap them. They are told, in their own numbers, what goes with the account.
      const moneyLeftBehind = await Promise.resolve(activeLedger.getAccountDeletionMoneySummary({ uid: user.uid })).catch(() => null);
      await terminateAllUserRealtimeSessions({ uid: user.uid, activeLedger, reason: 'ACCOUNT_DELETED' });
      const deletedRes = await activeLedger.deleteUserAccount({ uid: user.uid });
      // The gate caches a user object, so without this the deleted account kept passing
      // `assertAccountActive` on every route until its entry expired: /api/auth/sync answered 200
      // with a live-looking summary, and the app had nothing true to act on until the first money
      // call threw ACCOUNT_DELETED. `invalidate` is the same lever the ban and suspend paths pull
      // (server.js:3035, :3062) and it drops this one account: `clear()` would empty every other
      // user's entry too, so one person leaving would send the whole cache cold on their next
      // request - the stampede this cache exists to prevent at its 50,000-entry ceiling.
      accountGate.invalidate(user.uid);
      // The Auth record itself is deleted, not just disabled: a disabled record keeps the address
      // and the phone number, so signing up again collides with an account the person left, and a
      // token minted before the disable keeps working until it expires. A failure here falls back
      // to that disable-and-revoke and never fails the request, and every cleanup below runs
      // whether or not it worked.
      const authDeletion = await deleteAuthUserForDeletedAccount({ adminBridge, uid: user.uid }).catch(() => null);
      // Their paid-media inventory leaves Storage with the account; copies already
      // delivered to paying buyers stay (they are the buyers' purchases). Cleanup
      // must never fail the deletion itself.
      const mediaCleanup = await cleanupPaidMediaForDeletedUser({ adminBridge, fetchImpl, uid: user.uid }).catch(() => null);
      // A friendship is two documents, and one of them lives in someone else's account. The app
      // used to sweep its own copy, but the rules refuse client writes now, so the server deletes
      // both or the account is reported gone with its friend list intact.
      const friendCleanup = await deleteFriendsForDeletedUser({ adminBridge, uid: user.uid }).catch(() => null);
      // The rest of what the app's own sweep covered: identity settings, blocks, badges, activity,
      // and the age-verification document. Same reason as friends - that sweep now runs from an
      // account that was just disabled, so its writes are refused and the refusals are silent.
      const accountDocuments = await deleteAccountScopedDocuments({ adminBridge, uid: user.uid }).catch(() => null);
      // The profile document stays as the referent every report, moderation record and payout row
      // points at, and the person leaves it: what names or shows a human goes, what records the
      // account's status, its role and the decisions taken about it stays.
      const profileAnonymization = await anonymizeProfileForDeletedUser({ adminBridge, uid: user.uid }).catch(() => null);
      // A deleted account is revoked the same way a banned one is: the mark stays on the profile
      // document that survives, so a token it still holds is refused by the rules on its next
      // snapshot rather than only when it expires.
      await markAccessRevoked(user.uid, 'DELETED');
      // What the user wrote goes with them: chat messages, the media those messages point
      // at, and their stream, call, report and unlock documents. A stream chat still under
      // review stays until the report is closed, and the count is written to the audit log.
      const contentCleanup = await cleanupContentForDeletedUser({ adminBridge, fetchImpl, uid: user.uid }).catch(() => null);
      // Whether the person can still sign in is the one thing this response must not leave
      // implied. A deployment with no Firebase Admin service account cannot delete the Auth
      // record, so the data is gone and the login is not; the response says that in words, and
      // the same state goes into the audit row so an admin sees it long after this call.
      const authState = authDeletionNotice(authDeletion);
      // The row is written whether or not the content sweep succeeded: the one durable record of
      // whether this account can still sign in must not depend on the sweep that ran beside it.
      if (typeof activeLedger.recordAccountDeletionCleanup === 'function') {
        await Promise.resolve(
          activeLedger.recordAccountDeletionCleanup({
            uid: user.uid,
            details: {
              ...(contentCleanup || {}),
              friends: friendCleanup,
              documents: accountDocuments,
              profile: profileAnonymization,
              auth: {
                authRecordGone: authState.authRecordGone,
                signInStillPossible: authState.signInStillPossible,
                reason: (authDeletion && authDeletion.reason) || null,
                configured: authDeletion && authDeletion.configured !== false
              }
            }
          })
        ).catch(() => {});
      }
      return sendJson(res, 200, {
        ...deletedRes,
        authDeletion,
        mediaCleanup,
        contentCleanup,
        friendCleanup,
        accountDocuments,
        profileAnonymization,
        moneyLeftBehind,
        moneyLeftBehindNotice: deletionMoneyNotice(moneyLeftBehind),
        ...authState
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
