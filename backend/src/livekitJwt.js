import crypto from 'node:crypto';
import { withPublishCap } from './livekitCost.js';

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(JSON.stringify(input), 'utf8');
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlDecode(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  return Buffer.from(padded, 'base64').toString('utf8');
}

/**
 * Generates an HS256 JWT compatible with LiveKit Server / LiveKit Cloud.
 * Grants are strictly scoped to a single roomName and single participant identity.
 */
export function signHs256Jwt(payload, apiSecret) {
  if (!apiSecret) {
    throw new Error('LIVEKIT_API_SECRET is required to sign JWT tokens');
  }
  const header = { alg: 'HS256', typ: 'JWT' };
  const encodedHeader = base64UrlEncode(header);
  const encodedPayload = base64UrlEncode(payload);
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = crypto
    .createHmac('sha256', apiSecret)
    .update(signingInput)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `${signingInput}.${signature}`;
}

/**
 * Verifies a LiveKit webhook Authorization token against the exact body that arrived.
 * LiveKit signs a `sha256` claim (base64 of the body hash), so a captured token cannot be
 * replayed with a different body. A token without that claim is refused.
 *
 * `expectedIssuer` is the API key this deployment mints and receives under: that is what
 * `createParticipantToken` and `createRoomAdminToken` write, and what LiveKit's webhook sender
 * signs with (`auth.NewAccessToken(apiKey, apiSecret)` sets `iss` from that key). The route passes
 * `env.LIVEKIT_API_KEY`; an unset key leaves it empty and the issuer comparison is skipped, which
 * is the dev shape only - production boot requires the key (`validateProductionEnv`).
 */
export function verifyLivekitWebhook(token, apiSecret, rawBody, nowSec = Math.floor(Date.now() / 1000), expectedIssuer = '') {
  const payload = verifyHs256Jwt(token, apiSecret, nowSec, expectedIssuer);
  if (typeof payload.sha256 !== 'string' || !payload.sha256) {
    throw new Error('Webhook token has no body hash');
  }
  const actual = crypto.createHash('sha256').update(String(rawBody ?? ''), 'utf8').digest();
  const claimed = Buffer.from(payload.sha256, 'base64');
  if (claimed.length !== actual.length || !crypto.timingSafeEqual(claimed, actual)) {
    throw new Error('Webhook body does not match the signed hash');
  }
  return payload;
}

export function verifyHs256Jwt(token, apiSecret, nowSec = Math.floor(Date.now() / 1000), expectedIssuer = '') {
  if (!token || typeof token !== 'string') {
    throw new Error('Missing JWT token');
  }
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed JWT token');
  }
  const [encodedHeader, encodedPayload, providedSig] = parts;
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const expectedSig = crypto
    .createHmac('sha256', apiSecret)
    .update(signingInput)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    throw new Error('Invalid JWT signature');
  }

  const payload = JSON.parse(base64UrlDecode(encodedPayload));
  if (!payload || typeof payload !== 'object') {
    throw new Error('Malformed JWT payload');
  }
  // `exp` is required, not optional. A token without one never expires, so one captured header is
  // replayable for as long as the secret lives - and this token is what decides whether a caller can
  // end a broadcast or evict a viewer. Both minting paths set it (`createParticipantToken`,
  // `createRoomAdminToken`), and LiveKit's own webhook sender builds its token through
  // `auth.NewAccessToken(...)`, whose `ToJWT` writes `exp` from a five-minute validity, so nothing
  // already in flight is refused by requiring it.
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
    throw new Error('Token has no numeric exp');
  }
  if (typeof payload.nbf === 'number' && nowSec < payload.nbf) {
    throw new Error('Token not yet active');
  }
  if (nowSec >= payload.exp) {
    throw new Error('Token expired');
  }
  // The issuer is the API key the token claims to be signed for, and the minting side sets it to
  // this deployment's key (`iss: apiKey`). Checking it means a token signed with our secret under
  // any other key name is not accepted as ours. Callers that have no key to compare against pass
  // nothing and keep the signature-and-expiry check alone.
  if (expectedIssuer && payload.iss !== expectedIssuer) {
    throw new Error('Token issuer does not match');
  }
  return payload;
}

/**
 * Mints a short-lived, strictly scoped LiveKit participant token for a 1-on-1 call.
 */
export function createParticipantToken({
  apiKey,
  apiSecret,
  identity,
  name,
  roomName,
  ttlSeconds = 300,
  canPublish = true,
  canSubscribe = true,
  canPublishData = true,
  canPublishSources = null,
  // The server's publish cap for this room kind (see `livekitCost.js`), or null for no cap. It
  // travels in the token's `metadata`, which is the only part of a join token LiveKit hands to the
  // client and echoes in its own participant records; the grant itself has no field for resolution.
  publishCap = null,
  metadata = {},
  nowSec = Math.floor(Date.now() / 1000)
}) {
  if (!apiKey || !apiSecret) {
    throw new Error('LiveKit credentials missing on server');
  }
  if (!identity || !roomName) {
    throw new Error('Participant identity and roomName are required');
  }

  const videoGrant = {
    roomJoin: true,
    room: roomName,
    roomCreate: false,
    roomList: false,
    roomAdmin: false,
    canPublish,
    canSubscribe,
    canPublishData
  };
  if (Array.isArray(canPublishSources) && canPublishSources.length > 0) {
    videoGrant.canPublishSources = canPublishSources;
  }

  const payload = {
    iss: apiKey,
    sub: String(identity),
    jti: `${identity}_${crypto.randomUUID()}`,
    nbf: nowSec - 5,
    exp: nowSec + ttlSeconds,
    name: String(name || identity),
    metadata: JSON.stringify(withPublishCap(metadata, publishCap)),
    video: videoGrant
  };

  return {
    token: signHs256Jwt(payload, apiSecret),
    expiresAtMs: (nowSec + ttlSeconds) * 1000
  };
}

export function createRoomAdminToken({
  apiKey,
  apiSecret,
  roomName,
  ttlSeconds = 60,
  nowSec = Math.floor(Date.now() / 1000)
}) {
  const payload = {
    iss: apiKey,
    nbf: nowSec - 5,
    exp: nowSec + ttlSeconds,
    video: {
      roomAdmin: true,
      roomCreate: true,
      room: roomName
    }
  };
  return signHs256Jwt(payload, apiSecret);
}

export function toLiveKitHttpUrl(livekitUrl) {
  if (!livekitUrl) return '';
  return livekitUrl
    .replace(/^wss:\/\//i, 'https://')
    .replace(/^ws:\/\//i, 'http://')
    .replace(/\/+$/, '');
}

/**
 * Calls LiveKit RoomService Twirp API to forcefully close an ended/orphaned room
 * so no empty room or unauthorized participant can linger.
 */
export class LiveKitRoomClient {
  constructor({ livekitUrl, apiKey, apiSecret, fetchImpl = globalThis.fetch } = {}) {
    this.livekitUrl = livekitUrl || '';
    this.httpUrl = toLiveKitHttpUrl(this.livekitUrl);
    this.apiKey = apiKey || '';
    this.apiSecret = apiSecret || '';
    this.fetchImpl = fetchImpl;
  }

  isConfigured() {
    return Boolean(this.httpUrl && this.apiKey && this.apiSecret && this.fetchImpl);
  }

  async deleteRoom(roomName) {
    if (!this.isConfigured() || !roomName) {
      return { ok: false, skipped: true, reason: 'LiveKit RoomClient not configured' };
    }
    const adminToken = createRoomAdminToken({
      apiKey: this.apiKey,
      apiSecret: this.apiSecret,
      roomName
    });
    const res = await this.fetchImpl(`${this.httpUrl}/twirp/livekit.RoomService/DeleteRoom`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`
      },
      body: JSON.stringify({ room: roomName })
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return { ok: false, status: res.status, error: text };
    }
    return { ok: true };
  }

  /**
   * Who is in the room right now, according to the server that owns the room.
   *
   * This is the one presence answer that does not depend on a client heartbeat or on a webhook
   * arriving, which is what makes it usable for the abandoned-call sweep: those are exactly the two
   * signals that are missing when both parties vanish.
   *
   * An empty room and a room that no longer exists both answer "nobody is here". A provider that
   * cannot be reached answers ok:false, which the caller must treat as "no evidence", never as an
   * empty room.
   */
  async listParticipants(roomName) {
    if (!this.isConfigured() || !roomName) {
      return { ok: false, skipped: true, reason: 'LiveKit RoomClient not configured' };
    }
    const adminToken = createRoomAdminToken({
      apiKey: this.apiKey,
      apiSecret: this.apiSecret,
      roomName
    });
    let res;
    try {
      res = await this.fetchImpl(`${this.httpUrl}/twirp/livekit.RoomService/ListParticipants`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`
        },
        body: JSON.stringify({ room: roomName })
      });
    } catch (err) {
      return { ok: false, error: String(err?.message || err || 'ListParticipants failed') };
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      // A room the provider does not know is an empty room, not a failure to answer: the caller
      // asked who is in it, and the answer is nobody.
      if (res.status === 404) return { ok: true, participants: [], roomMissing: true };
      return { ok: false, status: res.status, error: text };
    }
    const body = await res.json().catch(() => null);
    const participants = Array.isArray(body?.participants)
      ? body.participants.map((p) => ({ identity: p?.identity || '', state: p?.state ?? null }))
      : [];
    return { ok: true, participants };
  }

  async removeParticipant(roomName, identity) {
    if (!this.isConfigured() || !roomName || !identity) {
      return { ok: false, skipped: true };
    }
    const adminToken = createRoomAdminToken({
      apiKey: this.apiKey,
      apiSecret: this.apiSecret,
      roomName
    });
    const res = await this.fetchImpl(`${this.httpUrl}/twirp/livekit.RoomService/RemoveParticipant`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`
      },
      body: JSON.stringify({ room: roomName, identity })
    });
    return { ok: res.ok, status: res.status };
  }
}
