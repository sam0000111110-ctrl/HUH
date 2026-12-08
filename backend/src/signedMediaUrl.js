import crypto from 'node:crypto';

/**
 * Short-lived signed URLs for private-chat media.
 *
 * A message document used to carry a Firebase Storage download URL, and that URL is a
 * bearer token: whoever holds it reads the object, participant or not, forever. The path
 * is not a secret in the same way - `storage.rules` still decides who may read it - so the
 * document now keeps the path and the app asks the backend for a short-lived URL when it
 * needs the bytes. The backend checks membership first and the bytes never pass through it.
 *
 * This is the V4 signing algorithm from the Cloud Storage docs, implemented on `crypto` so
 * the service account key the admin bridge already loads is enough.
 */

export const SIGNED_URL_ALGORITHM = 'GOOG4-RSA-SHA256';
export const SIGNED_URL_DEFAULT_TTL_SECONDS = 600;
export const SIGNED_URL_MAX_TTL_SECONDS = 3600;

/** Percent-encoding as the V4 canonical request requires it (RFC 3986 unreserved set). */
function encodeRfc3986(value) {
  return encodeURIComponent(String(value)).replace(
    /[!'()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()
  );
}

function encodeObjectPath(objectPath) {
  return String(objectPath)
    .split('/')
    .map(encodeRfc3986)
    .join('/');
}

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

function formatTimestamp(nowMs) {
  const iso = new Date(nowMs).toISOString(); // 2026-12-07T10:00:00.000Z
  return iso.replace(/[-:]/g, '').replace(/\.\d{3}/, ''); // 20261207T100000Z
}

/**
 * The canonical request and the string that gets signed, exposed so a test can rebuild
 * both and verify the signature with the public key instead of trusting the code.
 */
export function buildSignedUrlParts({
  bucket,
  objectPath,
  clientEmail,
  ttlSeconds = SIGNED_URL_DEFAULT_TTL_SECONDS,
  nowMs = Date.now()
}) {
  if (!bucket) throw new Error('a storage bucket is required');
  const object = String(objectPath || '').replace(/^\/+/, '');
  if (!object) throw new Error('an object path is required');
  if (!clientEmail) throw new Error('a service account client_email is required');
  const ttl = Math.floor(Number(ttlSeconds));
  if (!Number.isFinite(ttl) || ttl <= 0 || ttl > SIGNED_URL_MAX_TTL_SECONDS) {
    throw new Error('ttlSeconds out of range');
  }
  const timestamp = formatTimestamp(nowMs);
  const dateStamp = timestamp.slice(0, 8);
  const host = `${bucket}.storage.googleapis.com`;
  const credentialScope = `${dateStamp}/auto/storage/goog4_request`;
  const credential = `${clientEmail}/${credentialScope}`;

  const canonicalUri = `/${bucket}/${encodeObjectPath(object)}`;
  const query = [
    ['X-Goog-Algorithm', SIGNED_URL_ALGORITHM],
    ['X-Goog-Credential', credential],
    ['X-Goog-Date', timestamp],
    ['X-Goog-Expires', String(ttl)],
    ['X-Goog-SignedHeaders', 'host']
  ];
  const canonicalQuery = query
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
    .join('&');

  const canonicalRequest = [
    'GET',
    canonicalUri,
    canonicalQuery,
    `host:${host}\n`,
    'host',
    'UNSIGNED-PAYLOAD'
  ].join('\n');

  const stringToSign = [
    SIGNED_URL_ALGORITHM,
    timestamp,
    credentialScope,
    sha256Hex(canonicalRequest)
  ].join('\n');

  return {
    host,
    object,
    ttlSeconds: ttl,
    timestamp,
    expiresAtMs: nowMs + ttl * 1000,
    canonicalRequest,
    stringToSign,
    canonicalQuery
  };
}

/**
 * Signs the canonical request with the service account private key.
 *
 * @returns {{url: string, expiresAtMs: number, objectPath: string, ttlSeconds: number}}
 */
export function signStorageUrl({
  bucket,
  objectPath,
  clientEmail,
  privateKey,
  ttlSeconds = SIGNED_URL_DEFAULT_TTL_SECONDS,
  nowMs = Date.now()
}) {
  if (!privateKey) throw new Error('a service account private_key is required');
  const parts = buildSignedUrlParts({ bucket, objectPath, clientEmail, ttlSeconds, nowMs });
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(parts.stringToSign, 'utf8');
  signer.end();
  const signature = signer.sign(privateKey).toString('hex');
  const url = `https://${parts.host}/${encodeObjectPath(parts.object)}?${parts.canonicalQuery}&X-Goog-Signature=${signature}`;
  return {
    url,
    expiresAtMs: parts.expiresAtMs,
    objectPath: parts.object,
    ttlSeconds: parts.ttlSeconds
  };
}

/** The prefixes a chat-media signed URL may cover. `paid_media/` is never one of them. */
const SIGNABLE_PREFIXES = ['private_chats/', 'delivered_paid/'];

/**
 * Whether one object path belongs to the chat and message it is being signed for.
 *
 * The path comes out of a document the sender writes, and a signed URL bypasses `storage.rules`,
 * so the route cannot take the document's word for it: a sender could name another chat's object
 * and be handed a URL for it. Everything signable has a fixed shape, so this checks the shape
 * instead of trusting the value:
 *
 *   private_chats/{chatId}/{uid}/{messageId}.{ext}   the chat's own media
 *   delivered_paid/{chatId}/{messageId}[suffix][.ext] the copies the backend made for this chat
 *
 * Anything else is a refusal, including a well-formed path for a different chat or a different
 * message in the same chat.
 */
export function chatScopedMediaPath({ chatId, messageId, objectPath } = {}) {
  const chat = String(chatId || '').trim();
  const message = String(messageId || '').trim();
  const raw = String(objectPath || '').trim().replace(/^\/+/, '');
  if (!chat || !message || !raw) return false;

  const chatPrefix = `private_chats/${chat}/`;
  if (raw.startsWith(chatPrefix)) {
    const rest = raw.slice(chatPrefix.length).split('/');
    if (rest.length !== 2 || !rest[0] || !rest[1]) return false;
    // The file is named after the message, so one message can never be pointed at another's bytes.
    const base = rest[1];
    return base.startsWith(`${message}.`) && base.length > message.length + 1;
  }

  const deliveredPrefix = `delivered_paid/${chat}/`;
  if (raw.startsWith(deliveredPrefix)) {
    const base = raw.slice(deliveredPrefix.length);
    if (!base || base.includes('/')) return false;
    if (!base.startsWith(message)) return false;
    const next = base.charAt(message.length);
    // Exactly the message id, or the id plus the tier suffix and extension the backend writes.
    return next === '' || next === '.' || next === '_' || next === '-';
  }

  return false;
}

/** A path under `paid_media/` holds media the buyer has not paid for yet. Never sign it. */
export function isSignableMediaPath(objectPath) {
  const raw = String(objectPath || '').trim().replace(/^\/+/, '');
  if (!raw) return false;
  if (raw.startsWith('paid_media/')) return false;
  return SIGNABLE_PREFIXES.some((prefix) => raw.startsWith(prefix));
}

/**
 * Membership exactly as `storage.rules` derives it: a private chat id is the two uids
 * sorted and joined with "_", so the caller is a participant when the id starts or ends
 * with their uid. Two parts only - a three-part id is not a chat id.
 */
export function chatIdIncludesUid(chatId, uid) {
  const id = String(chatId || '').trim();
  const caller = String(uid || '').trim();
  if (!id || !caller) return false;
  const parts = id.split('_');
  if (parts.length !== 2) return false;
  return parts[0] === caller || parts[1] === caller;
}

/**
 * Pulls the object path out of a Firebase Storage download URL, for messages written before
 * the document kept a path. Returns '' when the value is not one of ours.
 */
export function objectPathFromDownloadUrl(downloadUrl, bucket) {
  const raw = String(downloadUrl || '').trim();
  if (!raw.startsWith('https://')) return '';
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return '';
  }
  const expectedHost = bucket ? `${bucket}.storage.googleapis.com` : '';
  const firebaseHost = 'firebasestorage.googleapis.com';
  if (expectedHost && parsed.hostname === expectedHost) {
    // Virtual-hosted form: the bucket is the host, so the path is the object path.
    const path = parsed.pathname.replace(/^\/+/, '');
    return path ? decodeURIComponent(path) : '';
  }
  if (parsed.hostname === firebaseHost) {
    const match = parsed.pathname.match(/^\/v0\/b\/([^/]+)\/o\/(.+)$/);
    if (!match) return '';
    // The bucket in the URL has to be this bucket. Otherwise a stored URL naming another project
    // would hand back an object path that happens to exist here, and the route would sign it.
    if (bucket && decodeURIComponent(match[1]) !== bucket) return '';
    return decodeURIComponent(match[2]);
  }
  return '';
}
