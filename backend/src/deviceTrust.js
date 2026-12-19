/**
 * The device claim, and the routes where it is required.
 *
 * x-device-id is the client's word, and nothing in it can be verified by the server: a script sends
 * any value it likes, and a fresh random value per account makes one phone look like a farm of
 * separate phones - which is exactly what the per-device free-coin ceiling exists to stop. So the
 * value is not treated as proof of anything. It is still worth two things, and this module is those
 * two things:
 *
 *   1. Its absence is a refusal. Every check that reads it used to sit inside `if (deviceId)`, so
 *      leaving the header off skipped the check instead of failing it: the ban check in the request
 *      pipeline and the per-device ceiling in the ledger were both reachable only by a client that
 *      volunteered an id. On the routes below, a request with no id is now answered
 *      400 DEVICE_ID_REQUIRED.
 *   2. It is recorded, so a ban can mark the devices an account has been seen on.
 *
 * Which routes, and why only these:
 *   - POST /api/wallet/daily-bonus and POST /api/wallet/mission-reward are the only two places free
 *     coins are minted, and the per-device ceiling is the only thing that stops one phone collecting
 *     the daily allowance on account after account.
 *   - Nothing else. The shipped client sends X-Device-Id on these two routes and nowhere else that
 *     reads it (the age submission accepts it but is device-free by design - a birth-date error never
 *     locks a device), so requiring it on another route would answer 400 to the app that is on Play
 *     today. A route joins this set when the app starts sending the header on it, not before.
 *
 * What actually makes the claim worth something is Play Integrity, which is already in this codebase
 * and off by default: with APP_CHECK_MONEY_MODE=enforce (docs/PLAY_INTEGRITY.md) a request to a money
 * route - these two among them - has to carry a verified App Check token. A script cannot mint one,
 * and the stock app derives the device value itself from ANDROID_ID, so an honest id is the only one
 * it can send. That switch is Sam's to turn on; this module does not turn it on and nothing here
 * pretends the id is verified. docs/REPORT_AND_DEVICE_TRUST.md says what it costs.
 */

/** What the app sends: a sha256, 64 hex characters. The wider shape is for older clients. */
export const DEVICE_ID_PATTERN = /^[0-9a-f]{16,128}$/i;

/**
 * The routes where a device id is required, each with the reason it is there. The reason is part of
 * the entry so a later reader adding a route has to say why, in the one place it will be read.
 */
export const DEVICE_SENSITIVE_ROUTES = new Map([
  ['POST /api/wallet/daily-bonus', 'free coins are minted here; the per-device ceiling is the only stop on one phone collecting for many accounts'],
  ['POST /api/wallet/mission-reward', 'the second place free coins are minted, under the same per-device ceiling']
]);

export function isDeviceSensitiveRoute(method, pathname) {
  return DEVICE_SENSITIVE_ROUTES.has(`${String(method || '').toUpperCase()} ${pathname}`);
}

/**
 * The one validation both the request pipeline and the wallet routes use, so the two cannot drift.
 * The messages are the ones the app already shows for these codes.
 */
export function checkDeviceId(raw) {
  const value = String(raw || '').trim();
  if (!value) {
    return { ok: false, code: 'DEVICE_ID_REQUIRED', message: 'كل طلب نقاط مجانية لازم يبعت معرّف الجهاز (x-device-id).' };
  }
  if (!DEVICE_ID_PATTERN.test(value)) {
    return { ok: false, code: 'DEVICE_ID_INVALID', message: 'معرّف الجهاز غير صالح.' };
  }
  return { ok: true, deviceId: value };
}
