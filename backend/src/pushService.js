import { FirebaseAdminBridge } from './firebaseAdminBridge.js';

const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const FIRESTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';

const MAX_PREVIEW_CHARS = 120;
const CHAT_RATE_WINDOW_MS = 60_000;
const DEDUPE_PRUNE_AT = 2_000;
// How many background sends may be in flight at once when PUSH_ASYNC_SEND_ENABLED is on. Small on
// purpose: a push is one HTTP call, and the queue exists to keep Firebase off the request path, not
// to send a thousand messages at the same instant from one process.
const DEFAULT_ASYNC_CONCURRENCY = 4;

/**
 * Data message types the Android client already understands
 * (see app/src/main/java/com/example/fcm/AyerFirebaseMessagingService.kt).
 */
export const PUSH_TYPES = Object.freeze({
  INCOMING_CALL: 'incoming_call',
  CALL_CANCELLED: 'call_cancelled',
  CALL_ENDED: 'call_ended',
  CHAT_MESSAGE: 'chat_message',
  AGENCY_INVITE: 'agency_invite'
});

function parseBoolFlag(value, defaultValue) {
  if (value === undefined || value === null || String(value).trim() === '') return defaultValue;
  return String(value).trim().toLowerCase() === 'true';
}

function parsePositiveInt(value, defaultValue) {
  const parsed = Number.parseInt(String(value ?? '').trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : defaultValue;
}

function parseNonNegativeInt(value, defaultValue) {
  const parsed = Number.parseInt(String(value ?? '').trim(), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : defaultValue;
}

export function resolvePushConfig(env = process.env) {
  return {
    enabled: parseBoolFlag(env.PUSH_ENABLED, true),
    projectId: String(env.FIREBASE_PROJECT_ID || '').trim(),
    timeoutMs: parsePositiveInt(env.PUSH_TIMEOUT_MS, 5_000),
    callTtlSeconds: parsePositiveInt(env.PUSH_CALL_TTL_SECONDS, 60),
    chatTtlSeconds: parsePositiveInt(env.PUSH_CHAT_TTL_SECONDS, 3_600),
    chatPerMinutePerSender: parsePositiveInt(env.PUSH_CHAT_PER_MINUTE, 30),
    // A chat partner never needs more than a handful of notifications a minute, so the recipient has
    // a cap of its own. Without it the only ceiling was 30 a minute per sender, and an attacker with
    // several accounts could still bury one person.
    chatPerMinutePerRecipient: parsePositiveInt(env.PUSH_CHAT_PER_MINUTE_PER_RECIPIENT, 6),
    // An offer stands for fourteen days (AGENCY_INVITE_TTL_DAYS in ledgerStore.js). The delivery
    // window is the same length, because a phone that was off for a day has not been told yet and
    // the offer it would be told about still stands.
    inviteTtlSeconds: parsePositiveInt(env.PUSH_INVITE_TTL_SECONDS, 14 * 24 * 60 * 60),
    // Send push off the request path. Off by default: with it on, the request that caused a
    // notification answers before Firebase has answered, a failed send is retried once in the
    // background, and every failure is counted and logged with its notification kind.
    asyncSend: parseBoolFlag(env.PUSH_ASYNC_SEND_ENABLED, false),
    asyncConcurrency: parsePositiveInt(env.PUSH_ASYNC_CONCURRENCY, DEFAULT_ASYNC_CONCURRENCY),
    // Bounded, because an unbounded queue in one process is a memory leak with a schedule. A push
    // that arrives with the queue full is counted and logged, never waited on.
    asyncQueueMax: parsePositiveInt(env.PUSH_ASYNC_QUEUE_MAX, 5_000),
    retryDelayMs: parseNonNegativeInt(env.PUSH_RETRY_DELAY_MS, 250)
  };
}

/** Collapse whitespace and cap the length so a push never carries a whole conversation. */
export function buildMessagePreview(text, maxChars = MAX_PREVIEW_CHARS) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > maxChars ? clean.slice(0, maxChars) : clean;
}

function normalizeData(data = {}) {
  const out = {};
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || value === null) continue;
    const text = String(value);
    if (!text) continue;
    out[String(key)] = text;
  }
  return out;
}

/**
 * Server-side FCM sender for HUH.
 *
 * Push is data-only: the Android client builds the notification itself from the
 * `type` field, so a message is delivered even when the app is closed.
 *
 * Device tokens are read from Firestore at
 * users/{uid}/private_settings/notifications.fcmToken, which is where the app
 * stores them (FirestoreChatService.saveFcmToken). A token Firebase reports as
 * unregistered is removed so the next send does not fail the same way.
 */
export class PushService {
  constructor({
    env = process.env,
    bridge = null,
    fetchImpl = globalThis.fetch,
    nowProvider = () => Date.now(),
    timeoutMs = null
  } = {}) {
    this.env = env;
    this.config = resolvePushConfig(env);
    this.bridge = bridge || new FirebaseAdminBridge({ env, fetchImpl });
    this.fetchImpl = fetchImpl;
    this.now = nowProvider;
    this.timeoutMs = timeoutMs || this.config.timeoutMs;
    this._dedupe = new Map();
    this._chatWindows = new Map();
    this._chatRecipientWindows = new Map();
    // One Firestore read per send is the expensive part of a push. A device token changes rarely,
    // so it is cached briefly; a dead token is cached too, for less time, so sends to a user with
    // no device stop costing a lookup. clearDeviceToken invalidates the entry immediately.
    this._tokenCache = new Map();
    this._tokenCacheTtlMs = Number(env.PUSH_TOKEN_CACHE_TTL_MS ?? 300_000);
    this._tokenCacheMissTtlMs = Number(env.PUSH_TOKEN_CACHE_MISS_TTL_MS ?? 60_000);
    this._tokenCacheMax = Number(env.PUSH_TOKEN_CACHE_MAX ?? 20_000);
    this.stats = { sent: 0, skipped: 0, failed: 0, deduped: 0, rateLimited: 0, tokensCleared: 0 };
    // Background delivery state (PUSH_ASYNC_SEND_ENABLED). Empty and unused with the flag off.
    this.metrics = null;
    this._queue = [];
    this._inflight = 0;
    this._idleWaiters = [];
  }

  get projectId() {
    if (this.config.projectId) return this.config.projectId;
    try {
      return String(this.bridge?.getProjectId?.() || '');
    } catch {
      return '';
    }
  }

  isEnabled() {
    return Boolean(this.config.enabled);
  }

  isConfigured() {
    if (!this.isEnabled()) return false;
    if (!this.projectId) return false;
    try {
      return Boolean(this.bridge?.isConfigured?.());
    } catch {
      return false;
    }
  }

  _log(event, fields = {}) {
    try {
      console.warn(JSON.stringify({ level: 'warn', component: 'push', event, ...fields }));
    } catch {
      // logging must never break a send
    }
  }

  _skip(reason) {
    this.stats.skipped += 1;
    return { sent: false, skipped: true, reason };
  }

  async _accessToken(scope) {
    if (typeof this.bridge?.getAccessTokenForScope === 'function') {
      return this.bridge.getAccessTokenForScope(scope);
    }
    throw new Error('Firebase Admin credentials are not available for push');
  }

  async _request(url, { method = 'GET', token, body = null } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal
      });
      const text = await res.text().catch(() => '');
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      return { ok: Boolean(res.ok), status: res.status, json, text };
    } finally {
      clearTimeout(timer);
    }
  }

  _notificationsDocUrl(uid) {
    const projectId = encodeURIComponent(this.projectId);
    const user = encodeURIComponent(String(uid));
    return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/users/${user}/private_settings/notifications`;
  }

  _cacheToken(uid, token) {
    const ttl = token ? this._tokenCacheTtlMs : this._tokenCacheMissTtlMs;
    if (!(ttl > 0)) return;
    const key = String(uid);
    if (this._tokenCache.size >= this._tokenCacheMax && !this._tokenCache.has(key)) {
      const oldest = this._tokenCache.keys().next().value;
      if (oldest !== undefined) this._tokenCache.delete(oldest);
    }
    this._tokenCache.set(key, { token, at: this.now() });
  }

  /** Reads the device token the app stored for this user, or null when none is registered. */
  async fetchDeviceToken(uid) {
    const key = String(uid);
    const cached = this._tokenCache.get(key);
    if (cached) {
      const ttl = cached.token ? this._tokenCacheTtlMs : this._tokenCacheMissTtlMs;
      if (ttl > 0 && this.now() - cached.at < ttl) {
        this.stats.tokenCacheHits = (this.stats.tokenCacheHits || 0) + 1;
        return cached.token;
      }
      this._tokenCache.delete(key);
    }
    const token = await this._accessToken(FIRESTORE_SCOPE);
    const res = await this._request(this._notificationsDocUrl(uid), { token });
    if (!res.ok) {
      if (res.status !== 404) {
        this._log('push_token_lookup_failed', { status: res.status });
      }
      if (res.status === 404) this._cacheToken(key, null);
      return null;
    }
    const value = res.json?.fields?.fcmToken?.stringValue;
    const found = typeof value === 'string' && value.trim() ? value.trim() : null;
    this._cacheToken(key, found);
    return found;
  }

  /** Removes a dead token so later sends skip this device instead of failing. */
  async clearDeviceToken(uid) {
    const token = await this._accessToken(FIRESTORE_SCOPE);
    const res = await this._request(`${this._notificationsDocUrl(uid)}?updateMask.fieldPaths=fcmToken`, {
      method: 'PATCH',
      token,
      body: { fields: {} }
    });
    if (res.ok) {
      this.stats.tokensCleared += 1;
      // Never serve the dead token again, and remember there is none for a while.
      this._cacheToken(String(uid), null);
      return true;
    }
    this._log('push_token_clear_failed', { status: res.status });
    return false;
  }

  _allowChatNotification(senderUid, recipientUid = null) {
    const nowMs = this.now();
    const senderLimit = this.config.chatPerMinutePerSender;
    const recent = (this._chatWindows.get(senderUid) || []).filter((ts) => nowMs - ts < CHAT_RATE_WINDOW_MS);
    if (recent.length >= senderLimit) {
      this._chatWindows.set(senderUid, recent);
      return 'RATE_LIMITED';
    }
    // The recipient's own window: the cap is small, because a conversation does not need more, and
    // it is counted before the sender's window is charged so a refused notification costs nothing.
    if (recipientUid) {
      const recipientLimit = this.config.chatPerMinutePerRecipient;
      const toRecipient = (this._chatRecipientWindows.get(recipientUid) || [])
        .filter((ts) => nowMs - ts < CHAT_RATE_WINDOW_MS);
      if (toRecipient.length >= recipientLimit) {
        this._chatRecipientWindows.set(recipientUid, toRecipient);
        return 'RECIPIENT_RATE_LIMITED';
      }
      toRecipient.push(nowMs);
      this._chatRecipientWindows.set(recipientUid, toRecipient);
    }
    recent.push(nowMs);
    this._chatWindows.set(senderUid, recent);
    return null;
  }

  _isDeduped(dedupeKey, windowMs) {
    if (!dedupeKey || !(windowMs > 0)) return false;
    const nowMs = this.now();
    const last = this._dedupe.get(dedupeKey);
    if (last !== undefined && nowMs - last < windowMs) return true;
    this._dedupe.set(dedupeKey, nowMs);
    if (this._dedupe.size > DEDUPE_PRUNE_AT) {
      for (const [key, ts] of this._dedupe) {
        if (nowMs - ts >= windowMs) this._dedupe.delete(key);
      }
    }
    return false;
  }

  async _sendFcm({ deviceToken, data, ttlSeconds = 0, collapseKey = null }) {
    const token = await this._accessToken(FCM_SCOPE);
    const message = { token: deviceToken, data: normalizeData(data) };

    const android = { priority: 'HIGH' };
    if (ttlSeconds > 0) android.ttl = `${ttlSeconds}s`;
    if (collapseKey) android.collapse_key = collapseKey;
    message.android = android;

    // iOS build is not shipped yet, but keeping the payload correct costs nothing
    // and avoids a second server change when it is.
    const apnsHeaders = { 'apns-priority': '10', 'apns-push-type': 'background' };
    if (ttlSeconds > 0) {
      apnsHeaders['apns-expiration'] = String(Math.floor(this.now() / 1000) + ttlSeconds);
    }
    message.apns = { headers: apnsHeaders, payload: { aps: { 'content-available': 1 } } };

    message.webpush = { headers: { Urgency: 'high', TTL: String(ttlSeconds || this.config.chatTtlSeconds) } };

    const projectId = encodeURIComponent(this.projectId);
    const res = await this._request(`https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`, {
      method: 'POST',
      token,
      body: { message }
    });
    if (res.ok) return res.json;

    const errorCode = res.json?.error?.details?.find?.((detail) => detail?.errorCode)?.errorCode
      || res.json?.error?.status
      || `HTTP_${res.status}`;
    const error = new Error(`FCM send failed (${res.status} ${errorCode})`);
    error.status = res.status;
    error.code = errorCode;
    throw error;
  }

  _isUnregisteredToken(error) {
    if (!error) return false;
    if (error.status === 404) return true;
    return error.code === 'UNREGISTERED' || error.code === 'NOT_FOUND';
  }

  /**
   * Sends one data-only push to a user. Never throws: callers are request paths
   * where a failed notification must not fail the call or the message.
   *
   * With PUSH_ASYNC_SEND_ENABLED on, the Firebase work is handed to a background queue and this
   * returns before Firebase answers, so the request that caused the notification does not wait on
   * it. Off, the send is awaited here exactly as it always was.
   */
  async sendToUser(uid, { type, data = {}, ttlSeconds = 0, collapseKey = null, dedupeKey = null, dedupeWindowMs = 0 } = {}) {
    if (!this.isEnabled()) return this._skip('DISABLED');
    if (!this.isConfigured()) return this._skip('NOT_CONFIGURED');
    const targetUid = String(uid || '').trim();
    if (!targetUid) return this._skip('NO_RECIPIENT');
    if (!type) return this._skip('NO_TYPE');
    if (this._isDeduped(dedupeKey, dedupeWindowMs)) {
      this.stats.deduped += 1;
      return { sent: false, skipped: true, reason: 'DUPLICATE' };
    }

    const payload = { type, data, ttlSeconds, collapseKey };
    if (this.config.asyncSend) {
      if (!this._enqueueDelivery(targetUid, payload)) {
        // A full queue is a notification that will not be sent. It is counted and logged rather
        // than dropped in silence, which is the defect this flag exists to remove.
        this._metric('push_notification_dropped_total', { type: String(type) });
        this._log('push_notification_dropped', {
          type: String(type),
          reason: 'QUEUE_FULL',
          queued: this._queue.length,
          queueMax: this.config.asyncQueueMax
        });
        return { sent: false, failed: true, reason: 'QUEUE_FULL' };
      }
      return { sent: false, queued: true, reason: 'QUEUED' };
    }
    return this._deliver(targetUid, payload);
  }

  /**
   * The send itself: device-token lookup, one FCM call, and the results this service has always
   * returned. `detail`, when given, is filled with why a failure happened - the FCM code, the HTTP
   * status, or TIMEOUT - so the background path can name the reason in a counter and a log line.
   */
  async _deliver(targetUid, { type, data = {}, ttlSeconds = 0, collapseKey = null } = {}, detail = null) {
    let deviceToken = null;
    try {
      deviceToken = await this.fetchDeviceToken(targetUid);
    } catch (err) {
      this.stats.failed += 1;
      this._log('push_token_lookup_error', { message: String(err?.message || err).slice(0, 200) });
      if (detail) this._fillFailure(detail, err, 'TOKEN_LOOKUP_FAILED');
      return { sent: false, failed: true, reason: 'TOKEN_LOOKUP_FAILED' };
    }
    if (!deviceToken) return this._skip('NO_DEVICE_TOKEN');

    try {
      // Every push this service sends is addressed to exactly one account, and the phone that
      // receives it has to be able to tell whose it is. A phone signed out of one account and into
      // another kept receiving the old account's calls and message previews, because the payload
      // never named the recipient and nothing on the client could refuse it. Additive key: a build
      // that does not know it ignores it, so this is safe on old clients.
      await this._sendFcm({ deviceToken, data: { ...data, recipient_uid: targetUid, type }, ttlSeconds, collapseKey });
      this.stats.sent += 1;
      return { sent: true };
    } catch (err) {
      if (this._isUnregisteredToken(err)) {
        await this.clearDeviceToken(targetUid).catch(() => false);
        return this._skip('TOKEN_UNREGISTERED');
      }
      this.stats.failed += 1;
      this._log('push_send_failed', { type, status: err?.status ?? null, code: err?.code ?? null });
      if (detail) this._fillFailure(detail, err, 'SEND_FAILED');
      return { sent: false, failed: true, reason: 'SEND_FAILED' };
    }
  }

  // ---------------------------------------------------------------------------
  // Background delivery (PUSH_ASYNC_SEND_ENABLED)
  // ---------------------------------------------------------------------------

  /** Wires the process metrics registry in. Without it the log line is the only trace. */
  attachObservability({ metrics = null } = {}) {
    if (metrics) this.metrics = metrics;
    return this;
  }

  _metric(name, labels = {}) {
    try {
      this.metrics?.inc?.(name, labels, 1);
    } catch {
      // a metrics registry must never break a send
    }
  }

  /**
   * Names a failure the way the alert rules and a person reading the log both need it: the kind of
   * notification and the reason, not just "it failed". A timeout and a 503 and an unregistered
   * token are three different problems, and the counter label keeps them apart.
   */
  _fillFailure(detail, err, fallback) {
    if (!detail) return;
    const suffix = err?.name === 'AbortError'
      ? 'TIMEOUT'
      : String(err?.code || err?.cause?.code || (err?.status ? `HTTP_${err.status}` : '')).trim();
    detail.reason = suffix ? `${fallback}_${suffix}` : fallback;
    detail.status = err?.status ?? null;
    detail.code = err?.code ?? null;
  }

  _enqueueDelivery(targetUid, payload) {
    if (this._queue.length >= this.config.asyncQueueMax) return false;
    this._queue.push({ type: String(payload.type || 'unknown'), run: () => this._deliverWithRetry(targetUid, payload) });
    this._pump();
    return true;
  }

  _pump() {
    while (this._inflight < this.config.asyncConcurrency && this._queue.length > 0) {
      const job = this._queue.shift();
      this._inflight += 1;
      Promise.resolve()
        .then(job.run)
        .catch((err) => {
          // A throw here is a bug in the delivery path, not an answer from Firebase. Still visible.
          this._metric('push_notification_failed_total', { type: job.type, reason: 'UNEXPECTED_ERROR' });
          this._log('push_notification_failed', {
            type: job.type,
            reason: 'UNEXPECTED_ERROR',
            message: String(err?.message || err).slice(0, 200)
          });
        })
        .finally(() => {
          this._inflight -= 1;
          this._pump();
          this._settleIdle();
        });
    }
  }

  /** Resolves when every queued send has finished. Used by tests and by a drain before exit. */
  drain() {
    if (this._inflight === 0 && this._queue.length === 0) return Promise.resolve();
    return new Promise((resolve) => {
      this._idleWaiters.push(resolve);
    });
  }

  _settleIdle() {
    if (this._inflight > 0 || this._queue.length > 0) return;
    const waiters = this._idleWaiters;
    this._idleWaiters = [];
    for (const resolve of waiters) resolve();
  }

  /**
   * One send, and on a failure one retry. A notification that fails both times is counted and
   * logged with its kind and its reason: a missed call alert that leaves no trace anywhere is the
   * defect this path exists to remove, so the retry path may not be the quiet one.
   */
  async _deliverWithRetry(targetUid, payload) {
    const detail = {};
    let result = await this._deliver(targetUid, payload, detail);
    if (!result?.failed) return this._observeDelivery(payload.type, result);

    const firstReason = detail.reason || result.reason;
    this._metric('push_notification_retried_total', { type: String(payload.type), reason: firstReason });
    this._log('push_notification_retry', { type: String(payload.type), reason: firstReason, attempt: 2 });
    if (this.config.retryDelayMs > 0) {
      await new Promise((resolve) => {
        setTimeout(resolve, this.config.retryDelayMs);
      });
    }
    delete detail.reason;
    delete detail.status;
    delete detail.code;
    result = await this._deliver(targetUid, payload, detail);
    if (result?.failed) {
      const reason = detail.reason || result.reason;
      this._metric('push_notification_failed_total', { type: String(payload.type), reason });
      this._log('push_notification_failed', {
        type: String(payload.type),
        reason,
        attempts: 2,
        status: detail.status ?? null,
        code: detail.code ?? null
      });
      return result;
    }
    return this._observeDelivery(payload.type, result);
  }

  /**
   * A skip is a person who was not told: no device registered, or a token Firebase says is dead.
   * Counted and logged, because for a call that is the difference between hearing about it and
   * never knowing it happened.
   */
  _observeDelivery(type, result) {
    if (result?.skipped && result?.reason && result.reason !== 'DUPLICATE') {
      this._metric('push_notification_skipped_total', { type: String(type), reason: String(result.reason) });
      this._log('push_notification_skipped', { type: String(type), reason: String(result.reason) });
    }
    return result;
  }

  /**
   * Incoming call: high priority with a short TTL so a stale ring never arrives late.
   *
   * `attempt` is the retry number from the ring scheduler (0 or absent for the first ring). It is
   * part of the dedupe key on purpose: the key still stops two ring paths racing for the same
   * attempt, and each deliberate retry is a different key, so the retry ladder is not swallowed
   * by the first send's 30-second dedupe window.
   */
  async notifyIncomingCall({ call, attempt = 0 } = {}) {
    if (!call?.callId || !call?.calleeId) return this._skip('NO_CALL');
    return this.sendToUser(call.calleeId, {
      type: PUSH_TYPES.INCOMING_CALL,
      data: {
        call_id: call.callId,
        room_name: call.roomName || `ayer_1on1_${call.callId}`,
        caller_id: call.callerId,
        caller_name: call.callerName || call.callerId,
        call_type: call.callType || 'AUDIO'
      },
      ttlSeconds: this.config.callTtlSeconds,
      collapseKey: `call_${call.callId}`,
      dedupeKey: `call:${call.callId}:${Number(attempt) || 0}`,
      dedupeWindowMs: 30_000
    });
  }

  /** Tells the other party the call is over so the ringing screen clears. */
  async notifyCallEnded({ call, actorId, reason = 'ENDED' } = {}) {
    if (!call?.callId) return this._skip('NO_CALL');
    const actor = String(actorId || '');
    const targetUid = actor === String(call.callerId) ? call.calleeId : call.callerId;
    if (!targetUid) return this._skip('NO_RECIPIENT');
    const cancelled = /DECLIN|REJECT|CANCEL/.test(String(reason || '').toUpperCase());
    return this.sendToUser(targetUid, {
      type: cancelled ? PUSH_TYPES.CALL_CANCELLED : PUSH_TYPES.CALL_ENDED,
      data: {
        call_id: call.callId,
        room_name: call.roomName || '',
        reason: String(reason || '')
      },
      collapseKey: `call_${call.callId}`,
      dedupeKey: `call_end:${call.callId}`,
      dedupeWindowMs: 30_000
    });
  }

  /**
   * An agency offer, addressed to the account that already holds the contact it was sent to.
   *
   * The contact the inviter typed is somebody else's personal data and it is not in this payload:
   * the phone that receives this belongs to the person it is about, so the payload carries who is
   * asking and on what terms, and nothing that would name the contact back to anyone who reads the
   * notification. `dedupeKey` is the invite id, so a retried create cannot ring the same offer twice.
   */
  async notifyAgencyInvite({ inviteId, recipientUid, inviterName = '', commissionPercent = null } = {}) {
    const id = String(inviteId || '').trim();
    const recipient = String(recipientUid || '').trim();
    if (!id || !recipient) return this._skip('NO_INVITE');
    const data = { invite_id: id };
    const name = String(inviterName || '').slice(0, 80);
    if (name) data.inviter_name = name;
    const rate = Number(commissionPercent);
    if (Number.isFinite(rate)) data.commission_percent = String(rate);
    return this.sendToUser(recipient, {
      type: PUSH_TYPES.AGENCY_INVITE,
      data,
      ttlSeconds: this.config.inviteTtlSeconds,
      collapseKey: `agency_invite_${id}`,
      dedupeKey: `agency_invite:${id}`,
      dedupeWindowMs: 60_000
    });
  }

  /** New private message: a short preview only, never the full text. */
  async notifyChatMessage({ senderUid, senderName = '', recipientUid, text = '', chatId = '' } = {}) {
    const sender = String(senderUid || '').trim();
    const recipient = String(recipientUid || '').trim();
    if (!sender || !recipient || sender === recipient) return this._skip('INVALID_PARTICIPANTS');
    const limited = this._allowChatNotification(sender, recipient);
    if (limited) {
      this.stats.rateLimited += 1;
      return { sent: false, skipped: true, reason: limited };
    }
    const data = {
      sender_id: sender,
      sender_name: String(senderName || '').slice(0, 80),
      partner_id: sender
    };
    const preview = buildMessagePreview(text);
    if (preview) data.message_text = preview;
    if (chatId) data.chat_id = String(chatId);
    return this.sendToUser(recipient, {
      type: PUSH_TYPES.CHAT_MESSAGE,
      data,
      ttlSeconds: this.config.chatTtlSeconds,
      collapseKey: chatId ? `chat_${chatId}` : null
    });
  }
}
