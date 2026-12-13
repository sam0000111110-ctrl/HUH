// Storage has no per-account ceiling. `storage.rules` caps one object (5 MB, or 25 MB for a paid
// video rendition) and nothing else, so one signed-in account can fill the bucket at whatever rate
// its client uploads. A Storage budget alert is monitoring: it tells you after the bill, not
// before the bytes. This is the control - a pass that tallies objects and bytes per account from
// the bucket listing, deletes what sits over the quota oldest-first, and files one moderation
// report so a reviewer sees the account in the queue they already read.
//
// The account is the uid segment of the object path, which is the segment storage.rules pins to
// `request.auth.uid`, so the tally cannot be confused by a path another account wrote.
import { DEVSTORAGE_SCOPE } from './paidMediaDelivery.js';

const GCS_API = 'https://storage.googleapis.com/storage/v1';

/** Defaults, overridable from the environment; no migration involved either way. */
export const MEDIA_QUOTA_OBJECTS = 300;
export const MEDIA_QUOTA_BYTES = 300 * 1024 * 1024;
export const MEDIA_QUOTA_PREFIXES = ['private_chats/', 'paid_media/', 'delivered_paid/'];

/** The delivered copies a buyer's paid media is served from. No account owns them. */
export const DELIVERED_PAID_PREFIX = 'delivered_paid/';
export const MEDIA_QUOTA_DELIVERED_PAID_OBJECTS = 5000;
export const MEDIA_QUOTA_DELIVERED_PAID_BYTES = 5 * 1024 * 1024 * 1024;
/**
 * The scope a delivered_paid ceiling breach is filed under. These bytes belong to no account, so the
 * flag is filed against this name rather than a person, and it dedupes like any other open report.
 */
export const DELIVERED_PAID_SCOPE = 'delivered_paid';

/** True for an object a buyer paid coins for. The sweep counts these and never removes one. */
export function isPaidMediaObject(name) {
  return String(name || '').startsWith('paid_media/');
}

/** The account that owns an object, from the path segment the rules tie to the writer. */
export function accountForObject(name) {
  const parts = String(name || '').split('/');
  // private_chats/{chatId}/{uid}/{file} and paid_media/{chatId}/{uid}/{file}. delivered_paid/ is
  // server-written and belongs to no account, so it is not counted against anyone.
  if (parts.length < 4) return '';
  const [prefix, chatId, uid] = parts;
  if (prefix !== 'private_chats' && prefix !== 'paid_media') return '';
  return chatId && uid ? uid : '';
}

/**
 * The message a chat media object belongs to, or null.
 *
 * The file is named after the message (`private_chats/{chatId}/{uid}/{messageId}.{ext}`), which is
 * what `chatScopedMediaPath` relies on to stop one message being pointed at another's bytes, so the
 * path names the message without a query. `paid_media/` is deliberately not here: those bytes are
 * released by the paid flow and the protected document is its record, so a quota deletion of paid
 * media is a refund question and not this pass's to answer.
 */
export function chatMessageForObject(name) {
  const parts = String(name || '').split('/');
  if (parts.length !== 4) return null;
  const [prefix, chatId, uid, file] = parts;
  if (prefix !== 'private_chats' || !chatId || !uid) return null;
  const dot = String(file).indexOf('.');
  if (dot <= 0) return null;
  // A tier copy is named after the message plus its tier (`{messageId}_t1.jpg`), so the message is
  // still `{messageId}`: without stripping the suffix the sweep writes the flag on a document called
  // `{messageId}_t1` that nothing reads, while the real message keeps handing out URLs to bytes that
  // are gone. Same suffix rule as the revocation sweep's `messageBoundPath`.
  const messageId = String(file).slice(0, dot).replace(/_t[1-3]$/, '');
  if (!messageId) return null;
  return { chatId, messageId };
}

/**
 * Whether a message's media came out of the paid flow, and whether the message exists at all.
 *
 * The record of a paid offering is the protected document, and the flag the client renders from is
 * on the message itself; either one means these bytes are a purchase, not spare storage. The unlock
 * document (`unlocks/{messageId}_{buyer}`) names its buyer in the id, and a sweep working from an
 * object path has no buyer to name, so the two reads here are what the same message carries.
 */
async function paidBackedMessage(adminBridge, chatId, messageId) {
  const doc = await adminBridge.getDocument({ path: `private_chats/${chatId}/messages/${messageId}` });
  const fields = doc?.fields || {};
  const exists = doc?.exists === true;
  const paidFlags = ['hasPaidMedia', 'isUnlocked', 'unlockRevoked'];
  if (exists && (paidFlags.some((flag) => fields[flag] === true) || Number(fields.mediaPriceCoins) > 0)) {
    return { exists, paidBacked: true };
  }
  const offering = await adminBridge.getDocument({ path: `private_chats/${chatId}/protected/${messageId}` });
  return { exists, paidBacked: offering?.exists === true };
}

/** Objects and bytes of delivered paid copies, which belong to no account. */
export function tallyDeliveredPaid(items) {
  let objects = 0;
  let bytes = 0;
  for (const item of Array.isArray(items) ? items : []) {
    if (!String(item?.name || '').startsWith(DELIVERED_PAID_PREFIX)) continue;
    objects += 1;
    bytes += Math.max(0, Number(item.size) || 0);
  }
  return { objects, bytes };
}

/** Objects and bytes per account, with the objects kept so a deletion plan can be made. */
export function tallyByAccount(items) {
  const accounts = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const uid = accountForObject(item?.name);
    if (!uid) continue;
    const bytes = Math.max(0, Number(item.size) || 0);
    const createdAtMs = Date.parse(item.timeCreated || '') || 0;
    const entry = accounts.get(uid) || { uid, objects: 0, bytes: 0, items: [] };
    entry.objects += 1;
    entry.bytes += bytes;
    entry.items.push({ name: String(item.name), bytes, createdAtMs });
    accounts.set(uid, entry);
  }
  return accounts;
}

/**
 * What to delete for one account: the oldest objects first, until it is back inside both caps.
 * Oldest first because the newest upload is the one a conversation is most likely still using.
 */
export function planAccountDeletions(entry, { maxObjects = MEDIA_QUOTA_OBJECTS, maxBytes = MEDIA_QUOTA_BYTES } = {}) {
  const over = Number(entry?.objects || 0) > maxObjects || Number(entry?.bytes || 0) > maxBytes;
  const items = [...(entry?.items || [])].sort((a, b) => (a.createdAtMs - b.createdAtMs) || a.name.localeCompare(b.name));
  let objects = Number(entry?.objects || 0);
  let bytes = Number(entry?.bytes || 0);
  const remove = [];
  for (const item of items) {
    if (objects <= maxObjects && bytes <= maxBytes) break;
    remove.push(item);
    objects -= 1;
    bytes -= item.bytes;
  }
  return { over, remove, keptObjects: objects, keptBytes: Math.max(0, bytes) };
}

/** One page of a bucket listing. */
export async function listPrefix({ fetchImpl = globalThis.fetch, accessToken, bucket, prefix, pageToken = null, pageSize = 1000 }) {
  const query = [
    `prefix=${encodeURIComponent(prefix)}`,
    `maxResults=${pageSize}`,
    'fields=items(name,size,timeCreated),nextPageToken'
  ];
  if (pageToken) query.push(`pageToken=${encodeURIComponent(pageToken)}`);
  const res = await fetchImpl(
    `${GCS_API}/b/${encodeURIComponent(bucket)}/o?${query.join('&')}`,
    { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!res.ok) return { ok: false, status: res.status, items: [], nextPageToken: null };
  const body = await res.json();
  return {
    ok: true,
    items: Array.isArray(body.items) ? body.items : [],
    nextPageToken: body.nextPageToken || null
  };
}

/**
 * One sweep. Reads the whole media prefix, plans each over-quota account, deletes its oldest
 * objects and files the flag.
 *
 * Deletion is off unless the caller asks for it: flagging a person's account is reviewable, deleting
 * their photos is not, and a sweep that has never run against a real bucket starts by reporting.
 *
 * @returns a summary a log line can carry: what was over, what was deleted, what was flagged.
 */
export async function runMediaQuotaSweep({
  adminBridge,
  ledger,
  fetchImpl = globalThis.fetch,
  maxObjects = MEDIA_QUOTA_OBJECTS,
  maxBytes = MEDIA_QUOTA_BYTES,
  deliveredPaidMaxObjects = MEDIA_QUOTA_DELIVERED_PAID_OBJECTS,
  deliveredPaidMaxBytes = MEDIA_QUOTA_DELIVERED_PAID_BYTES,
  deleteEnabled = false,
  maxDeletesPerAccount = 200,
  now = () => Date.now()
} = {}) {
  const empty = { ok: false, accounts: 0, overQuota: 0, deleted: 0, deletedBytes: 0, marked: 0, skippedPaidMedia: 0, skippedPaidBacked: 0, skippedNotChatMedia: 0, skippedOrphanObject: 0, skippedUnreadable: 0, flagged: 0, flaggedUids: [], deliveredPaid: null, errors: [] };
  const bucket = typeof adminBridge?.getStorageBucket === 'function' ? adminBridge.getStorageBucket() : '';
  if (!bucket) return { ...empty, reason: 'NO_STORAGE_BUCKET' };
  let accessToken;
  try {
    accessToken = await adminBridge.getAccessTokenForScope(DEVSTORAGE_SCOPE);
  } catch (err) {
    return { ...empty, reason: 'NO_ACCESS_TOKEN', error: err?.message || 'UNKNOWN' };
  }

  const items = [];
  const errors = [];
  let listFailure = null;
  // The delivered-paid prefix is listed first so its ceiling is computed even when another prefix
  // fails: the ceiling is the one number this pass must report every run, and a listing that dies
  // on private_chats/ used to take it down with it.
  const listOrder = [DELIVERED_PAID_PREFIX, ...MEDIA_QUOTA_PREFIXES.filter((p) => p !== DELIVERED_PAID_PREFIX)];
  for (const prefix of listOrder) {
    let pageToken = null;
    do {
      const page = await listPrefix({ fetchImpl, accessToken, bucket, prefix, pageToken });
      if (!page.ok) {
        listFailure = { prefix, status: page.status };
        break;
      }
      items.push(...page.items);
      pageToken = page.nextPageToken;
    } while (pageToken);
    if (listFailure) break;
  }

  // Delivered paid copies have their own ceiling and are never deleted, whatever the flag says:
  // they are what a buyer was given for coins, so a pass that removes them is making a refund
  // decision. A breach is flagged under a scope name instead of a person, and the reviewer sees the
  // numbers in the queue they already read.
  //
  // Evaluated here, before anything else can end the run: a failed listing of another prefix used to
  // return before this block, so one bucket hiccup on private_chats/ hid a delivered-paid breach for
  // the whole pass - the number nobody looks at is the number that was never computed.
  const deliveredPaid = tallyDeliveredPaid(items);
  const deliveredPaidOver = deliveredPaid.objects > deliveredPaidMaxObjects || deliveredPaid.bytes > deliveredPaidMaxBytes;
  let deliveredPaidFlagged = false;
  if (deliveredPaidOver) {
    try {
      const result = await ledger.flagMediaQuota({
        uid: DELIVERED_PAID_SCOPE,
        objects: deliveredPaid.objects,
        bytes: deliveredPaid.bytes,
        limitObjects: deliveredPaidMaxObjects,
        limitBytes: deliveredPaidMaxBytes,
        deletedObjects: 0,
        deletedBytes: 0,
        atMs: now()
      });
      deliveredPaidFlagged = Boolean(result?.flagged);
    } catch (err) {
      errors.push({ uid: DELIVERED_PAID_SCOPE, error: err?.message || 'FLAG_FAILED' });
    }
  }
  const deliveredPaidSummary = {
    objects: deliveredPaid.objects,
    bytes: deliveredPaid.bytes,
    limitObjects: deliveredPaidMaxObjects,
    limitBytes: deliveredPaidMaxBytes,
    over: deliveredPaidOver,
    flagged: deliveredPaidFlagged,
    listFailed: listFailure ? listFailure.prefix : null
  };
  if (listFailure) {
    return { ...empty, reason: 'LIST_FAILED', status: listFailure.status, deliveredPaid: deliveredPaidSummary, errors };
  }

  const accounts = tallyByAccount(items);
  let overQuota = 0;
  let deleted = 0;
  let deletedBytes = 0;
  let flagged = 0;
  let marked = 0;
  let skippedPaidMedia = 0;
  let skippedPaidBacked = 0;
  let skippedNotChatMedia = 0;
  let skippedOrphanObject = 0;
  let skippedUnreadable = 0;
  const flaggedUids = [];

  for (const entry of accounts.values()) {
    const plan = planAccountDeletions(entry, { maxObjects, maxBytes });
    if (!plan.over) continue;
    overQuota += 1;
    // Paid bytes still occupy the bucket, so they count against the account, but they are never
    // deleted here: removing what a buyer paid coins for is a refund decision, not a storage one, and
    // a sweep is the wrong place to make it. The count is kept whether or not deletion is armed, so
    // the number is visible before the switch is ever turned on.
    skippedPaidMedia += plan.remove.filter((item) => isPaidMediaObject(item.name)).length;
    const targets = deleteEnabled
      ? plan.remove.filter((item) => !isPaidMediaObject(item.name)).slice(0, maxDeletesPerAccount)
      : [];
    let accountDeleted = 0;
    let accountBytes = 0;
    for (const item of targets) {
      const target = chatMessageForObject(item.name);
      // Read before writing, and before deleting: a paid message must not be marked (the flag is the
      // client's "moderation took this down", and it hides the refund link while the paid copy the
      // buyer paid for is still in delivered_paid/), and a flag written on a message that does not
      // exist creates a phantom document. A read that fails keeps the object: an unchecked delete is
      // the thing this pass exists to avoid.
      // A sweep must never delete what it cannot identify, and the three ways that happens get three
      // names, because the log has to say which one did. A bridge with no document reader is a
      // configuration fault and must not read as a data condition; a path that was never chat media
      // must not read as an orphan; an orphan is a real leftover, not a bug in this pass.
      if (!target) {
        skippedNotChatMedia += 1;
        continue;
      }
      if (typeof adminBridge?.getDocument !== 'function') {
        skippedUnreadable += 1;
        continue;
      }
      let state;
      try {
        state = await paidBackedMessage(adminBridge, target.chatId, target.messageId);
      } catch (err) {
        errors.push({ name: item.name, error: err?.message || 'MESSAGE_READ_FAILED' });
        continue;
      }
      if (state.paidBacked) {
        skippedPaidBacked += 1;
        continue;
      }
      if (!state.exists) {
        skippedOrphanObject += 1;
        continue;
      }
      try {
        const res = await fetchImpl(
          `${GCS_API}/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(item.name)}`,
          { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } }
        );
        // 404 is an object that is already gone: counted as removed, not as a failure.
        if (res.ok || res.status === 404) {
          accountDeleted += 1;
          accountBytes += item.bytes;
          // The bytes are gone, so the message that points at them must stop claiming they are there:
          // the media route refuses on this flag, and without it the message keeps handing out signed
          // URLs that 404. Deletion is off by default; this is the precondition for turning it on.
          if (target && typeof adminBridge.setDocument === 'function') {
            try {
              await adminBridge.setDocument({
                path: `private_chats/${target.chatId}/messages/${target.messageId}`,
                fields: { mediaRemovedByModeration: true }
              });
              marked += 1;
            } catch (err) {
              errors.push({ name: item.name, error: err?.message || 'MARK_FAILED' });
            }
          }
        } else {
          errors.push({ name: item.name, status: res.status });
        }
      } catch (err) {
        errors.push({ name: item.name, error: err?.message || 'DELETE_FAILED' });
      }
    }
    deleted += accountDeleted;
    deletedBytes += accountBytes;
    try {
      const result = await ledger.flagMediaQuota({
        uid: entry.uid,
        objects: entry.objects,
        bytes: entry.bytes,
        limitObjects: maxObjects,
        limitBytes: maxBytes,
        deletedObjects: accountDeleted,
        deletedBytes: accountBytes,
        atMs: now()
      });
      if (result?.flagged) {
        flagged += 1;
        flaggedUids.push(entry.uid);
      }
    } catch (err) {
      errors.push({ uid: entry.uid, error: err?.message || 'FLAG_FAILED' });
    }
  }

  return {
    ok: true,
    accounts: accounts.size,
    overQuota,
    deleted,
    deletedBytes,
    marked,
    skippedPaidMedia,
    skippedPaidBacked,
    skippedNotChatMedia,
    skippedOrphanObject,
    skippedUnreadable,
    deleteEnabled,
    flagged,
    flaggedUids,
    deliveredPaid: deliveredPaidSummary,
    errors: errors.slice(0, 10)
  };
}
