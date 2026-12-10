// Paid in-chat video. Same staged system as paid images: four cumulative renditions
// (first 25%, 50%, 75% and 100% of the playback time) are uploaded by the seller to the
// gated paid_media/ prefix, and the backend delivers one per paid stage after the charge.
//
// Everything here is limits and validation. Money, delivery, takedown, refunds and the
// settlement hold are the paid-image code paths, unchanged.
import { CallEngineError } from './callEngine.js';
import { PAID_MEDIA_PREFIX, parseStorageDownloadUrl, DEVSTORAGE_SCOPE } from './paidMediaDelivery.js';

export const VIDEO_STAGES = 4;
export const VIDEO_CONTENT_TYPE = 'video/mp4';

function posInt(raw, def) {
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n > 0 ? n : def;
}

/**
 * The most a seller may charge for one paid video, enforced on the server.
 *
 * 600 coins is the price of the top gift (LEGENDARY), so the most expensive private item in
 * the app cannot cost more than the loudest public celebration. The reasoning: a buyer pays for
 * an unseen video from a stranger with no preview and no refund path, so the ceiling is set by
 * the most expensive thing the product already trusts the user to buy, not by what the seller
 * would like. The conservative direction for the buyer is lower, and it is the direction that
 * can be reversed without anyone losing money.
 *
 * The alternative considered was 1000 (a round number with room for a longer video). Raising the
 * ceiling is one environment variable, `PAID_VIDEO_MAX_PRICE_COINS`, and nothing else.
 */
export const PAID_VIDEO_MAX_PRICE_COINS_DEFAULT = 600;

/**
 * The least a seller may charge for one paid video, enforced on the server.
 *
 * 50 coins: high enough that a 1-coin race to the bottom cannot start (a floor of 1 makes the
 * whole tier meaningless and invites sellers to undercut each other to nothing), low enough that
 * it stays well under the 600 ceiling and under the cheapest gift's neighbourhood, so a first
 * paid video is still an easy decision for a buyer. The alternative considered was no floor at
 * all, which is what the code did before: paid video stayed closed until someone set a number.
 *
 * `PAID_VIDEO_MIN_PRICE_COINS` moves it. `PAID_VIDEO_ENABLED` still decides whether paid video is
 * offered at all.
 */
export const PAID_VIDEO_MIN_PRICE_COINS_DEFAULT = 50;

export function resolveVideoConfig(env = process.env) {
  const floor = Math.floor(Number(env.PAID_VIDEO_MIN_PRICE_COINS));
  return {
    minPriceCoins: Number.isFinite(floor) && floor > 0 ? floor : PAID_VIDEO_MIN_PRICE_COINS_DEFAULT,
    maxPriceCoins: posInt(env.PAID_VIDEO_MAX_PRICE_COINS, PAID_VIDEO_MAX_PRICE_COINS_DEFAULT),
    maxBytes: posInt(env.PAID_VIDEO_MAX_BYTES, 25 * 1024 * 1024),
    maxSeconds: posInt(env.PAID_VIDEO_MAX_SECONDS, 30)
  };
}

/** Where the resolved price band is published for the listing rule to read (H152). */
export const PAID_VIDEO_BOUNDS_DOC_PATH = 'config/paidVideo';

/**
 * The band the backend is allowed to publish for the listing rule, or null when it must not.
 *
 * The rule narrows its literals with this document, never widens them: a value outside the
 * absolute band, or a band that is inside out, is not published at all and the rule keeps its
 * literals. A rule that trusted whatever the document said would have moved the hole, not
 * closed it.
 */
export function paidVideoBoundsForPublish(env = process.env) {
  const { minPriceCoins, maxPriceCoins } = resolveVideoConfig(env);
  const insideAbsoluteBand = (n) =>
    Number.isInteger(n) &&
    n >= PAID_VIDEO_MIN_PRICE_COINS_DEFAULT &&
    n <= PAID_VIDEO_MAX_PRICE_COINS_DEFAULT;
  if (!insideAbsoluteBand(minPriceCoins) || !insideAbsoluteBand(maxPriceCoins)) return null;
  if (minPriceCoins > maxPriceCoins) return null;
  return { minPriceCoins, maxPriceCoins };
}

export function isVideoDoc(fields) {
  return String(fields?.mediaKind || '').toLowerCase() === 'video';
}

/** The tier paths a video rendition is required to have: `_v1.._vN.mp4` for this chat, seller and message. */
export function expectedVideoTierPaths({ chatId, sellerUid, messageId } = {}) {
  return Array.from({ length: VIDEO_STAGES }, (_, i) => `${PAID_MEDIA_PREFIX}${chatId}/${sellerUid}/${messageId}_v${i + 1}.mp4`);
}

/**
 * Whether a document carries the tier list a video rendition is made of.
 *
 * This is the only thing that lets a document which declares no kind be treated as a video, so it
 * asks the shape and not the count: a staged image reveal has four tier paths as well
 * (`PAID_MEDIA_STAGES` in the wallet route), so "four tiers" separated nothing - a client that named
 * its last image tier `.mp4` and put a container in that slot was classified as a video and sold as
 * a rendition, past the video price band, the duration cap and this structure. The shape is the
 * four `_v1.._v4.mp4` paths of this chat, seller and message, which is also what
 * `validateVideoDocument` requires; both read it from `expectedVideoTierPaths`.
 */
export function hasVideoRenditionTiers({ tiers, chatId, sellerUid, messageId } = {}) {
  if (!Array.isArray(tiers)) return false;
  const expected = expectedVideoTierPaths({ chatId, sellerUid, messageId });
  return tiers.length === expected.length && expected.every((p, i) => String(tiers[i] || '').trim() === p);
}

/**
 * Shape checks on the seller-written protected document, before anything is charged.
 * The tier paths must be exactly the four objects this seller owns for this message, so a
 * seller cannot point a sale at someone else's gated object.
 */
export function validateVideoDocument({ fields, chatId, sellerUid, messageId, priceCoins, cfg }) {
  if (priceCoins < cfg.minPriceCoins) {
    throw new CallEngineError('VIDEO_PRICE_TOO_LOW', 'سعر الفيديو أقل من الحد الأدنى المسموح.', 400, { minPriceCoins: cfg.minPriceCoins });
  }
  // A seller cannot charge more than the ceiling, whatever the client sends.
  if (cfg.maxPriceCoins && priceCoins > cfg.maxPriceCoins) {
    throw new CallEngineError('VIDEO_PRICE_TOO_HIGH', 'سعر الفيديو أعلى من الحد الأقصى المسموح.', 400, { maxPriceCoins: cfg.maxPriceCoins });
  }
  const tiers = Array.isArray(fields.mediaTierPaths) ? fields.mediaTierPaths.map((p) => String(p || '').trim()) : [];
  const expected = expectedVideoTierPaths({ chatId, sellerUid, messageId });
  if (tiers.length !== VIDEO_STAGES || tiers.some((p, i) => p !== expected[i])) {
    throw new CallEngineError('INVALID_MEDIA', 'بيانات الفيديو المدفوع غير صالحة', 400);
  }
  if (String(fields.mediaStoragePath || '').trim() !== expected[VIDEO_STAGES - 1]) {
    throw new CallEngineError('INVALID_MEDIA', 'بيانات الفيديو المدفوع غير صالحة', 400);
  }
  const durationMs = Number(fields.mediaDurationMs);
  if (!Number.isFinite(durationMs) || durationMs <= 0 || durationMs > cfg.maxSeconds * 1000) {
    throw new CallEngineError('VIDEO_TOO_LONG', 'مدة الفيديو أطول من المسموح.', 400, { maxSeconds: cfg.maxSeconds });
  }
  return expected;
}

async function objectInfo({ adminBridge, fetchImpl, bucket, objectPath, accessToken }) {
  const res = await fetchImpl(
    `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(objectPath)}`,
    { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (res.status === 404) return null;
  if (!res.ok) throw new CallEngineError('MEDIA_CHECK_FAILED', 'تعذر التحقق من الفيديو الآن. حاول لاحقا، لم يُخصم منك شيء.', 502);
  const meta = await res.json();
  return { size: Number(meta.size), contentType: String(meta.contentType || '') };
}

/**
 * Looks at the four uploaded objects once, before the first charge: all exist, all are mp4,
 * none is over the size cap, and sizes strictly grow (each stage holds more than the one
 * before). Returns null when fine, or a { code, message } the route answers with.
 * Not checked, because the server has no video tooling: real duration and content.
 */
export async function inspectVideoTiers({ adminBridge, fetchImpl, mediaUri, tierPaths, cfg }) {
  let bucket = parseStorageDownloadUrl(mediaUri)?.bucket || '';
  if (!bucket) {
    const projectId = typeof adminBridge.getProjectId === 'function' ? adminBridge.getProjectId() : '';
    if (!projectId) throw new CallEngineError('MEDIA_CHECK_FAILED', 'تعذر التحقق من الفيديو الآن.', 502);
    bucket = `${projectId}.appspot.com`;
  }
  const accessToken = await adminBridge.getAccessTokenForScope(DEVSTORAGE_SCOPE);
  const infos = [];
  for (const objectPath of tierPaths) {
    infos.push(await objectInfo({ adminBridge, fetchImpl, bucket, objectPath, accessToken }));
  }
  if (infos.some((i) => i === null)) return { status: 410, code: 'MEDIA_GONE', message: 'البائع حذف هذا المحتوى، لم يُخصم منك شيء.' };
  if (infos.some((i) => i.contentType !== VIDEO_CONTENT_TYPE)) {
    return { status: 400, code: 'INVALID_MEDIA', message: 'نوع ملف الفيديو غير مدعوم.' };
  }
  if (infos.some((i) => !Number.isFinite(i.size) || i.size <= 0 || i.size > cfg.maxBytes)) {
    return { status: 400, code: 'VIDEO_TOO_LARGE', message: 'حجم الفيديو أكبر من المسموح.' };
  }
  for (let i = 1; i < infos.length; i++) {
    if (infos[i].size <= infos[i - 1].size) {
      return { status: 400, code: 'INVALID_MEDIA', message: 'مراحل الفيديو غير مرتبة بشكل صحيح.' };
    }
  }
  return null;
}
