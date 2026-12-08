// The words a person reads when they delete their account, and the facts behind them.
//
// Two things the deletion used to leave unsaid. The money: coins, earnings and a payout under
// review all disappear with the account, and the confirmation said nothing about them. The Auth
// record: when the deployment has no Firebase Admin service account the record is not deleted, so
// the person can still sign in even though their data is gone, and the response read like success.
//
// The copy lives here rather than in the client so both come from the same numbers the server
// acted on. Neither function decides anything: the deletion is not blocked by money, and not
// blocked by a record that could not be deleted.

const number = (value) => Number(value || 0);

/**
 * What the person loses, in their own numbers, from the summary the server read before deleting.
 * Returns an empty string when there is nothing to lose, so the client can show nothing at all.
 */
export function deletionMoneyNotice(summary) {
  const s = summary || {};
  const points = number(s.pointsBalance);
  const earnings = number(s.withdrawableEarningsCoins);
  const reserved = number(s.reservedPayoutCoins);
  const openPayouts = number(s.openPayoutRequests);
  const pendingRefunds = number(s.pendingRefundRequests);
  const debt = number(s.debtCoins);

  const parts = [];
  if (points > 0) parts.push(`${points} نقطة في المحفظة`);
  if (earnings > 0) parts.push(`${earnings} نقطة أرباح قابلة للسحب`);
  if (reserved > 0 || openPayouts > 0) {
    parts.push(`طلب سحب قيد المراجعة بمبلغ ${reserved} نقطة سيُغلق مع الحساب`);
  }
  if (pendingRefunds > 0) parts.push(`${pendingRefunds} طلب استرداد معلّق لن يُستكمل`);
  if (debt > 0) parts.push(`مديونية مستردات بمبلغ ${debt} نقطة`);

  if (parts.length === 0) return '';
  return `سيُحذف حسابك نهائياً، وسيضيع معه: ${parts.join('، و')}. لا يمكن استرجاع هذه الأرصدة بعد الحذف.`;
}

/**
 * Whether the person can still sign in after the deletion, and what closes it.
 *
 * `authRecordGone` is the only field that answers the question; the notice says the rest plainly
 * instead of leaving a false-looking success.
 */
export function authDeletionNotice(authDeletion) {
  const authRecordGone = Boolean(authDeletion && authDeletion.authRecordGone === true);
  if (authRecordGone) {
    return {
      authRecordGone: true,
      signInStillPossible: false,
      authNotice: 'تم حذف بيانات حسابك وحذف سجل تسجيل الدخول، فلا يمكن الدخول بهذا الحساب مرة أخرى.'
    };
  }
  return {
    authRecordGone: false,
    signInStillPossible: true,
    authNotice: 'تم حذف بيانات حسابك، لكن سجل تسجيل الدخول لم يُحذف، فما زال الحساب يستطيع تسجيل الدخول. السبب أن هذه النسخة لا تملك حساب خدمة Firebase Admin. الإدارة ترى هذه الحالة في سجل حذف الحساب.'
  };
}
