/**
 * Pre-warmed call tokens.
 *
 * A call today starts with three round trips: the app asks for the call, the server creates it,
 * and only then does the app get a LiveKit token and start connecting. The plan's startup-speed
 * flag lets a client hold a short-lived token before it needs one, so accepting a call can join
 * straight away.
 *
 * A token is only useful for the person it was made for, it expires quickly, and it is capped in
 * number, so a client cannot use this as a way to mint credentials in bulk. Off unless
 * CALL_RELIABILITY_STARTUP_SPEED is on.
 */

import { createParticipantToken } from './livekitJwt.js';

export class CallPrewarmCache {
  constructor({ config, now = () => Date.now(), maxEntries = 500, publishCap = null } = {}) {
    this.config = config;
    this.now = now;
    this.maxEntries = maxEntries;
    this.entries = new Map();
    // A pre-warmed token is for a call, so it carries the call publish cap when one is configured
    // (`livekitCost.js`). Null is the flag-off path: the token this cache minted before.
    this.publishCap = publishCap || null;
  }

  get enabled() {
    return Boolean(this.config?.flags?.startupSpeed);
  }

  ttlSeconds() {
    const configured = Number(this.config?.turn?.credentialTtlSeconds) || 3600;
    // A pre-warmed token is only worth holding for a couple of minutes; a long-lived one sitting
    // in a cache is a credential leak waiting to happen.
    return Math.max(60, Math.min(300, configured));
  }

  /**
   * Create (or reuse) a token for this user in one specific room. Returns null when the flag is
   * off, and also when there is no room yet: a LiveKit token is scoped to a room, so a token for
   * an unknown room could never be used to join a real call.
   */
  issue({ uid, callId, roomName, apiKey, apiSecret, livekitUrl }) {
    if (!this.enabled || !uid || !roomName) return null;
    const key = `${uid}:${callId || roomName}`;
    const now = this.now();
    const existing = this.entries.get(key);
    if (existing && existing.expiresAtMs - now > 30_000) {
      return existing;
    }
    const ttlSeconds = this.ttlSeconds();
    const issued = createParticipantToken({
      apiKey,
      apiSecret,
      identity: String(uid),
      roomName,
      ttlSeconds,
      canPublish: true,
      canSubscribe: true,
      publishCap: this.publishCap
    });
    const entry = {
      uid: String(uid),
      callId: callId ? String(callId) : null,
      token: issued.token,
      livekitUrl: livekitUrl || null,
      roomName,
      expiresAtMs: now + ttlSeconds * 1000
    };
    this.entries.set(key, entry);
    this.evict();
    return entry;
  }

  /** Drop this user's tokens once one has been used, so a prewarm never serves two calls. */
  consume(uid) {
    if (!uid) return;
    const prefix = `${uid}:`;
    for (const key of [...this.entries.keys()]) {
      if (key === String(uid) || key.startsWith(prefix)) this.entries.delete(key);
    }
  }

  prune() {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (entry.expiresAtMs <= now) this.entries.delete(key);
    }
  }

  evict() {
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) return;
      this.entries.delete(oldest);
    }
  }
}
