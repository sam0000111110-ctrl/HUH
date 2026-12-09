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
export const MEDIA_QUOTA_PREFIXES = ['private_chats/', 'paid_media/'];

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
  return { chatId, messageId: String(file).slice(0, dot) };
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
  deleteEnabled = false,
  maxDeletesPerAccount = 200,
  now = () => Date.now()
} = {}) {
  const empty = { ok: false, accounts: 0, overQuota: 0, deleted: 0, deletedBytes: 0, marked: 0, flagged: 0, flaggedUids: [], errors: [] };
  const bucket = typeof adminBridge?.getStorageBucket === 'function' ? adminBridge.getStorageBucket() : '';
  if (!bucket) return { ...empty, reason: 'NO_STORAGE_BUCKET' };
  let accessToken;
  try {
    accessToken = await adminBridge.getAccessTokenForScope(DEVSTORAGE_SCOPE);
  } catch (err) {
    return { ...empty, reason: 'NO_ACCESS_TOKEN', error: err?.message || 'UNKNOWN' };
  }

  const items = [];
  for (const prefix of MEDIA_QUOTA_PREFIXES) {
    let pageToken = null;
    do {
      const page = await listPrefix({ fetchImpl, accessToken, bucket, prefix, pageToken });
      if (!page.ok) return { ...empty, reason: 'LIST_FAILED', status: page.status };
      items.push(...page.items);
      pageToken = page.nextPageToken;
    } while (pageToken);
  }

  const accounts = tallyByAccount(items);
  let overQuota = 0;
  let deleted = 0;
  let deletedBytes = 0;
  let flagged = 0;
  let marked = 0;
  const flaggedUids = [];
  const errors = [];

  for (const entry of accounts.values()) {
    const plan = planAccountDeletions(entry, { maxObjects, maxBytes });
    if (!plan.over) continue;
    overQuota += 1;
    const targets = deleteEnabled ? plan.remove.slice(0, maxDeletesPerAccount) : [];
    let accountDeleted = 0;
    let accountBytes = 0;
    for (const item of targets) {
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
          const target = chatMessageForObject(item.name);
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
    deleteEnabled,
    flagged,
    flaggedUids,
    errors: errors.slice(0, 10)
  };
}
