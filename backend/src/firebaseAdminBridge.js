import crypto from 'node:crypto';
import fs from 'node:fs';
import { createTimedFetch, withOutboundRetry } from './outboundHttp.js';

const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
// A token mint is a small POST that several request paths wait on, so it gets a tighter budget than
// the process default and one retry: it is a read of a credential, and a repeat cannot double it.
const OAUTH_TIMEOUT_MS = 8_000;
const IDENTITY_TOOLKIT_SCOPE = 'https://www.googleapis.com/auth/identitytoolkit';
const FIRESTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';

function parseServiceAccountJson(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    try {
      const decoded = Buffer.from(trimmed, 'base64').toString('utf8');
      return JSON.parse(decoded);
    } catch {
      return null;
    }
  }
}

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function fromFirestoreValue(value) {
  if (!value || typeof value !== 'object') return null;
  if ('nullValue' in value) return null;
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('timestampValue' in value) return value.timestampValue;
  if ('arrayValue' in value) return (value.arrayValue?.values || []).map(fromFirestoreValue);
  if ('mapValue' in value) return fromFirestoreFields(value.mapValue?.fields || {});
  return null;
}

function fromFirestoreFields(fields) {
  const out = {};
  for (const [key, value] of Object.entries(fields || {})) {
    out[key] = fromFirestoreValue(value);
  }
  return out;
}

function toFirestoreValue(value) {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') {
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(toFirestoreValue) } };
  if (typeof value === 'object') return { mapValue: { fields: toFirestoreFields(value) } };
  return { nullValue: null };
}

function toFirestoreFields(fields) {
  const out = {};
  for (const [key, value] of Object.entries(fields || {})) {
    out[key] = toFirestoreValue(value);
  }
  return out;
}

export class FirebaseAdminBridge {
  constructor({ env = process.env, fetchImpl = globalThis.fetch, customTransport = null, nowProvider = () => Date.now() } = {}) {
    this.env = env;
    this.fetchImpl = fetchImpl;
    this.customTransport = customTransport;
    this.now = nowProvider;
    this._cachedAccessToken = null;
    this._cachedTokenExpiresAtMs = 0;
    this._scopedTokens = new Map(); // scope -> { token, expiresAtMs }
    this._claimsWriteChains = new Map(); // uid -> the last queued claims write for that account
  }

  _resolveServiceAccount() {
    let raw = this.env.FIREBASE_SERVICE_ACCOUNT_JSON || this.env.GOOGLE_SERVICE_ACCOUNT_JSON || '';
    if (!raw) {
      // Mounted-file option (Docker/Cloud Run secret volume): keep the key out of the image and out of env dumps.
      const filePath = this.env.FIREBASE_SERVICE_ACCOUNT_FILE || this.env.GOOGLE_APPLICATION_CREDENTIALS || '';
      if (filePath) {
        try {
          raw = fs.readFileSync(filePath, 'utf8');
        } catch {
          raw = '';
        }
      }
    }
    const parsed = parseServiceAccountJson(raw);
    if (!parsed || !parsed.client_email || !parsed.private_key) {
      return null;
    }
    return parsed;
  }

  _resolveProjectId(serviceAccount) {
    return this.env.FIREBASE_PROJECT_ID || serviceAccount?.project_id || '';
  }

  isConfigured() {
    if (typeof this.customTransport === 'function') return true;
    const sa = this._resolveServiceAccount();
    return Boolean(sa && this._resolveProjectId(sa));
  }

  getProjectId() {
    return this._resolveProjectId(this._resolveServiceAccount());
  }

  /**
   * What a V4 signed URL needs: the key signs inside this process, so the bytes never pass
   * through the server. Null when the service account is not configured.
   */
  getStorageSigner() {
    const sa = this._resolveServiceAccount();
    if (!sa || !sa.private_key || !sa.client_email) return null;
    return { clientEmail: sa.client_email, privateKey: sa.private_key };
  }

  /** Chat media lives in the project's default bucket unless one is configured explicitly. */
  getStorageBucket() {
    const explicit = String(this.env.STORAGE_BUCKET || this.env.FIREBASE_STORAGE_BUCKET || '').trim();
    if (explicit) return explicit;
    const projectId = this.getProjectId();
    return projectId ? `${projectId}.appspot.com` : '';
  }

  /**
   * Access token for a Google API scope other than Identity Toolkit
   * (Firestore reads and FCM sends in pushService.js).
   */
  async getAccessTokenForScope(scope) {
    if (!scope) throw new Error('A Google API scope is required');
    const sa = this._resolveServiceAccount();
    if (!sa) throw new Error('Firebase Admin service account is not configured');
    return this._getAccessToken(sa, scope);
  }

  async _getAccessToken(serviceAccount, scope = IDENTITY_TOOLKIT_SCOPE) {
    const nowMs = this.now();
    const cachedScoped = this._scopedTokens.get(scope);
    if (cachedScoped && nowMs < cachedScoped.expiresAtMs - 60_000) {
      if (scope === IDENTITY_TOOLKIT_SCOPE) {
        this._cachedAccessToken = cachedScoped.token;
        this._cachedTokenExpiresAtMs = cachedScoped.expiresAtMs;
      }
      return cachedScoped.token;
    }
    if (scope === IDENTITY_TOOLKIT_SCOPE && this._cachedAccessToken && nowMs < this._cachedTokenExpiresAtMs - 60_000) {
      return this._cachedAccessToken;
    }
    const iatSec = Math.floor(nowMs / 1000);
    const expSec = iatSec + 3600;
    const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = base64UrlEncode(JSON.stringify({
      iss: serviceAccount.client_email,
      sub: serviceAccount.client_email,
      aud: OAUTH_TOKEN_URL,
      scope,
      iat: iatSec,
      exp: expSec
    }));
    const signingInput = `${header}.${claims}`;
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(signingInput);
    signer.end();
    const signature = base64UrlEncode(signer.sign(serviceAccount.private_key));
    const assertion = `${signingInput}.${signature}`;

    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion
    });
    const res = await withOutboundRetry(async () => {
      const attempt = await createTimedFetch({ fetchImpl: this.fetchImpl, timeoutMs: OAUTH_TIMEOUT_MS })(
        OAUTH_TOKEN_URL,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString()
        }
      );
      if (!attempt.ok) {
        const err = new Error(`Google OAuth token exchange failed: ${attempt.status}`);
        err.status = attempt.status;
        throw err;
      }
      return attempt;
    }, { retries: 1, baseDelayMs: 200 });
    const json = await res.json();
    if (!json?.access_token) {
      throw new Error('Missing access_token from Google OAuth response');
    }
    const expiresAtMs = nowMs + Number(json.expires_in || 3600) * 1000;
    this._scopedTokens.set(scope, { token: json.access_token, expiresAtMs });
    if (scope === IDENTITY_TOOLKIT_SCOPE) {
      this._cachedAccessToken = json.access_token;
      this._cachedTokenExpiresAtMs = expiresAtMs;
    }
    return json.access_token;
  }

  async _callAccountsUpdate(payload) {
    if (typeof this.customTransport === 'function') {
      return this.customTransport('accounts:update', payload);
    }
    const sa = this._resolveServiceAccount();
    const projectId = this._resolveProjectId(sa);
    if (!sa || !projectId) {
      return { configured: false, skipped: true };
    }
    const token = await this._getAccessToken(sa);
    const endpoint = `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts:update`;
    const res = await this.fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Firebase Identity Toolkit update failed (${res.status}): ${text.slice(0, 200)}`);
    }
    return { configured: true, ok: true, data: await res.json().catch(() => ({})) };
  }

  /** Reads one Firestore document (Admin bypasses rules). */
  async getDocument({ path } = {}) {
    const cleanPath = String(path || '').replace(/^\/+/, '');
    if (!cleanPath) throw new Error('A Firestore document path is required');
    if (typeof this.customTransport === 'function') {
      return this.customTransport('firestore:getDocument', { path: cleanPath });
    }
    const projectId = this.getProjectId();
    if (!projectId) return { configured: false, skipped: true, exists: false, fields: {} };
    const token = await this.getAccessTokenForScope(FIRESTORE_SCOPE);
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${cleanPath}`;
    const res = await this.fetchImpl(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` }
    });
    if (res.status === 404) return { configured: true, exists: false, fields: {} };
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Firestore read failed (${res.status}): ${text.slice(0, 200)}`);
    }
    const json = await res.json().catch(() => ({}));
    // updateTime is the version a conditional write names. It is returned so a caller that reads,
    // decides and writes can make the write fail if anything changed in between.
    return { configured: true, exists: true, fields: fromFirestoreFields(json.fields || {}), updateTime: json.updateTime || null };
  }

  /**
   * Lists documents of one collection reading only the named fields.
   *
   * A scrub pass over every profile must not download every profile: with a field mask the response
   * carries those fields and nothing else, so a million users is a few megabytes instead of a copy of
   * the database. Returns clean document paths like `users/abc`.
   */
  async listDocuments({ collectionId, fieldPaths = [], pageSize = 300, pageToken = null } = {}) {
    const collection = String(collectionId || '').replace(/^\/+|\/+$/g, '');
    if (!collection) throw new Error('A collection id is required');
    if (typeof this.customTransport === 'function') {
      return this.customTransport('firestore:listDocuments', { collectionId: collection, fieldPaths, pageSize, pageToken });
    }
    const projectId = this.getProjectId();
    if (!projectId) return { configured: false, skipped: true, documents: [], nextPageToken: null };
    const token = await this.getAccessTokenForScope(FIRESTORE_SCOPE);
    const params = new URLSearchParams({ pageSize: String(Math.min(1000, Math.max(1, pageSize))) });
    for (const field of Array.isArray(fieldPaths) ? fieldPaths : []) {
      params.append('mask.fieldPaths', String(field));
    }
    if (pageToken) params.set('pageToken', String(pageToken));
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${encodeURIComponent(collection)}?${params.toString()}`;
    const res = await this.fetchImpl(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Firestore list failed (${res.status}): ${text.slice(0, 200)}`);
    }
    const json = await res.json().catch(() => ({}));
    const marker = '/documents/';
    const documents = (Array.isArray(json.documents) ? json.documents : []).map((doc) => {
      const name = String(doc?.name || '');
      const path = name.includes(marker) ? name.slice(name.indexOf(marker) + marker.length) : name;
      return { path, fields: fromFirestoreFields(doc?.fields || {}) };
    });
    return { configured: true, documents, nextPageToken: json.nextPageToken || null };
  }

  /**
   * Removes fields from one document without touching anything else.
   *
   * Firestore deletes a field when it appears in the update mask and not in the body, so this is a
   * PATCH with the mask and an empty body. `currentDocument.exists=true` makes a missing document a
   * 404 instead of a newly created empty one, which matters when the point is to remove data.
   */
  async deleteDocumentFields({ path, fieldPaths = [] } = {}) {
    const cleanPath = String(path || '').replace(/^\/+/, '');
    const fields = (Array.isArray(fieldPaths) ? fieldPaths : []).map((f) => String(f || '').trim()).filter(Boolean);
    if (!cleanPath) throw new Error('A Firestore document path is required');
    if (fields.length === 0) return { configured: true, ok: true, cleared: [] };
    if (typeof this.customTransport === 'function') {
      return this.customTransport('firestore:deleteDocumentFields', { path: cleanPath, fieldPaths: fields });
    }
    const projectId = this.getProjectId();
    if (!projectId) return { configured: false, skipped: true, cleared: [] };
    const token = await this.getAccessTokenForScope(FIRESTORE_SCOPE);
    const mask = fields.map((f) => `updateMask.fieldPaths=${encodeURIComponent(f)}`).join('&');
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${cleanPath}?${mask}&currentDocument.exists=true`;
    const res = await this.fetchImpl(url, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({})
    });
    if (res.status === 404) return { configured: true, ok: true, existed: false, cleared: [] };
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Firestore field delete failed (${res.status}): ${text.slice(0, 200)}`);
    }
    return { configured: true, ok: true, existed: true, cleared: fields };
  }

  /** Deletes one Firestore document (Admin bypasses rules). */
  async deleteDocument({ path } = {}) {
    const cleanPath = String(path || '').replace(/^\/+/, '');
    if (!cleanPath) throw new Error('A Firestore document path is required');
    if (typeof this.customTransport === 'function') {
      return this.customTransport('firestore:deleteDocument', { path: cleanPath });
    }
    const projectId = this.getProjectId();
    if (!projectId) return { configured: false, skipped: true };
    const token = await this.getAccessTokenForScope(FIRESTORE_SCOPE);
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${cleanPath}`;
    const res = await this.fetchImpl(url, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` }
    });
    if (res.status === 404) return { configured: true, ok: true, existed: false };
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Firestore delete failed (${res.status}): ${text.slice(0, 200)}`);
    }
    return { configured: true, ok: true, existed: true };
  }

  /**
   * Lists document paths in a collection group where one string field equals a value
   * (Admin bypasses rules). Returns clean document paths like
   * `private_chats/c1/protected/m1`.
   */
  async queryCollectionGroupPaths({ collectionId, fieldPath, equalsValue, orderByFieldPath = '', orderDirection = 'ASCENDING' } = {}) {
    if (!collectionId || !fieldPath) throw new Error('collectionId and fieldPath are required');
    const order = orderByFieldPath
      ? { field: { fieldPath: orderByFieldPath }, direction: String(orderDirection).toUpperCase() === 'DESCENDING' ? 'DESCENDING' : 'ASCENDING' }
      : null;
    if (typeof this.customTransport === 'function') {
      return this.customTransport('firestore:queryCollectionGroupPaths', { collectionId, fieldPath, equalsValue, orderByFieldPath, orderDirection });
    }
    const projectId = this.getProjectId();
    if (!projectId) return { configured: false, skipped: true, paths: [] };
    const token = await this.getAccessTokenForScope(FIRESTORE_SCOPE);
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents:runQuery`;
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId, allDescendants: true }],
          where: {
            fieldFilter: {
              field: { fieldPath },
              op: 'EQUAL',
              value: { stringValue: String(equalsValue) }
            }
          },
          ...(order ? { orderBy: [order] } : {}),
          select: { fields: [{ fieldPath }] }
        }
      })
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Firestore query failed (${res.status}): ${text.slice(0, 200)}`);
    }
    const rows = await res.json().catch(() => []);
    const marker = '/documents/';
    const paths = (Array.isArray(rows) ? rows : [])
      .map((r) => String(r?.document?.name || ''))
      .filter((name) => name.includes(marker))
      .map((name) => name.slice(name.indexOf(marker) + marker.length));
    return { configured: true, paths };
  }

  /**
   * The newest messages one sender wrote in one chat, newest first.
   *
   * The chat-notify route used to require a message id, which the shipping client does not send. This
   * is how that route finds the document a legacy client means: the sender's own latest message in
   * that chat, so the notification still describes a stored message and never the request body.
   */
  /**
   * Runs a single-collection query under one parent document, e.g. users/{uid}/friends.
   *
   * A collection-group query needs a composite index and reads every matching row in the database;
   * this one needs neither and costs only the parent's own documents. The friend-request ceiling
   * counts one account's pending rows, which is exactly this shape.
   */
  async querySubcollectionPaths({ parentPath, collectionId, fieldPath, equalsValue } = {}) {
    if (!parentPath || !collectionId || !fieldPath) throw new Error('parentPath, collectionId and fieldPath are required');
    if (typeof this.customTransport === 'function') {
      return this.customTransport('firestore:querySubcollectionPaths', { parentPath, collectionId, fieldPath, equalsValue });
    }
    const projectId = this.getProjectId();
    if (!projectId) return { configured: false, skipped: true, paths: [] };
    const token = await this.getAccessTokenForScope(FIRESTORE_SCOPE);
    const cleanParent = String(parentPath).replace(/^\/+|\/+$/g, '');
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${cleanParent}:runQuery`;
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId }],
          where: {
            fieldFilter: {
              field: { fieldPath },
              op: 'EQUAL',
              value: { stringValue: String(equalsValue) }
            }
          },
          select: { fields: [{ fieldPath }] }
        }
      })
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Firestore query failed (${res.status}): ${text.slice(0, 200)}`);
    }
    const rows = await res.json().catch(() => []);
    const marker = '/documents/';
    const paths = (Array.isArray(rows) ? rows : [])
      .map((r) => String(r?.document?.name || ''))
      .filter((name) => name.includes(marker))
      .map((name) => name.slice(name.indexOf(marker) + marker.length));
    return { configured: true, paths };
  }

  async queryRecentChatMessages({ chatId, senderUid, limit = 1 } = {}) {
    const cleanChat = String(chatId || '').replace(/^\/+|\/+$/g, '');
    const uid = String(senderUid || '');
    if (!cleanChat || !uid) throw new Error('chatId and senderUid are required');
    const take = Math.min(20, Math.max(1, Number(limit) || 1));
    if (typeof this.customTransport === 'function') {
      return this.customTransport('firestore:queryRecentChatMessages', { chatId: cleanChat, senderUid: uid, limit: take });
    }
    const projectId = this.getProjectId();
    if (!projectId) return { configured: false, skipped: true, documents: [] };
    const token = await this.getAccessTokenForScope(FIRESTORE_SCOPE);
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${cleanChat}:runQuery`;
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'messages' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'senderId' },
              op: 'EQUAL',
              value: { stringValue: uid }
            }
          },
          orderBy: [{ field: { fieldPath: 'timestamp' }, direction: 'DESCENDING' }],
          limit: take
        }
      })
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Firestore query failed (${res.status}): ${text.slice(0, 200)}`);
    }
    const rows = await res.json().catch(() => []);
    const marker = '/documents/';
    const documents = (Array.isArray(rows) ? rows : [])
      .map((r) => r?.document)
      .filter(Boolean)
      .map((doc) => {
        const name = String(doc?.name || '');
        const path = name.includes(marker) ? name.slice(name.indexOf(marker) + marker.length) : name;
        return { path, fields: fromFirestoreFields(doc?.fields || {}) };
      });
    return { configured: true, documents };
  }

  /** Deletes one Firestore document (Admin bypasses rules). */
  async deleteDocument({ path } = {}) {
    const cleanPath = String(path || '').replace(/^\/+/, '');
    if (!cleanPath) throw new Error('A Firestore document path is required');
    if (typeof this.customTransport === 'function') {
      return this.customTransport('firestore:deleteDocument', { path: cleanPath });
    }
    const projectId = this.getProjectId();
    if (!projectId) return { configured: false, skipped: true };
    const token = await this.getAccessTokenForScope(FIRESTORE_SCOPE);
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${cleanPath}`;
    const res = await this.fetchImpl(url, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` }
    });
    if (res.status === 404) return { configured: true, ok: true, existed: false };
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Firestore delete failed (${res.status}): ${text.slice(0, 200)}`);
    }
    return { configured: true, ok: true, existed: true };
  }

  /**
   * Writes (or merges) one Firestore document with the Admin service account, which
   * bypasses security rules. Used where the client cannot be trusted to create the
   * document, e.g. the matches/{matchId} parent doc that the chat rules read.
   */
  async setDocument({ path, fields = {}, merge = true, precondition = null } = {}) {
    const cleanPath = String(path || '').replace(/^\/+/, '');
    if (!cleanPath) throw new Error('A Firestore document path is required');
    const expectedUpdateTime = precondition?.updateTime ? String(precondition.updateTime) : null;
    if (typeof this.customTransport === 'function') {
      return this.customTransport('firestore:setDocument', {
        path: cleanPath, fields, merge, ...(expectedUpdateTime ? { precondition: { updateTime: expectedUpdateTime } } : {})
      });
    }
    const projectId = this.getProjectId();
    if (!projectId) return { configured: false, skipped: true };
    const token = await this.getAccessTokenForScope(FIRESTORE_SCOPE);
    const fieldPaths = Object.keys(fields || {});
    const params = [];
    if (merge && fieldPaths.length > 0) {
      for (const key of fieldPaths) params.push(`updateMask.fieldPaths=${encodeURIComponent(key)}`);
    }
    // A write that names the version it read: Firestore refuses it when the document has changed
    // since, which is what makes read-compare-write a single decision instead of three steps.
    if (expectedUpdateTime) params.push(`currentDocument.updateTime=${encodeURIComponent(expectedUpdateTime)}`);
    const query = params.length > 0 ? `?${params.join('&')}` : '';
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${cleanPath}${query}`;
    const res = await this.fetchImpl(url, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ fields: toFirestoreFields(fields) })
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      // A failed precondition is a decision the caller has to see, not an outage: 409 (ABORTED) and
      // 400 (FAILED_PRECONDITION) are how Firestore reports it, and only when a precondition was sent.
      if (expectedUpdateTime && (res.status === 409 || (res.status === 400 && /FAILED_PRECONDITION/.test(text)))) {
        return { configured: true, ok: false, conflict: true };
      }
      throw new Error(`Firestore write failed (${res.status}): ${text.slice(0, 200)}`);
    }
    // The version this write produced, so a caller that has to undo it can make the undo conditional.
    const written = await res.json().catch(() => ({}));
    return { configured: true, ok: true, updateTime: written?.updateTime || null };
  }

  /** Reads one account's current custom claims, so a write can merge instead of replace. */
  async _callAccountsLookup({ localId } = {}) {
    if (typeof this.customTransport === 'function') {
      return this.customTransport('accounts:lookup', { localId: String(localId) });
    }
    const sa = this._resolveServiceAccount();
    const projectId = this._resolveProjectId(sa);
    if (!sa || !projectId) {
      return { configured: false, skipped: true };
    }
    const token = await this._getAccessToken(sa);
    const endpoint = `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts:lookup`;
    const res = await this.fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ localId: [String(localId)] })
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Firebase Identity Toolkit lookup failed (${res.status}): ${text.slice(0, 200)}`);
    }
    return { configured: true, ok: true, data: await res.json().catch(() => ({})) };
  }

  /** The account's current custom claims, or null when they cannot be read. */
  async currentUserClaims(uid) {
    try {
      const lookup = await this._callAccountsLookup({ localId: uid });
      if (!lookup || lookup.configured === false || lookup.skipped) return null;
      const users = lookup?.data?.users;
      // No record for this uid is not "this account has no claims": treating it as {} let the
      // write go ahead and replace whatever the account really had. It is unreadable, exactly
      // like a failed lookup.
      if (!Array.isArray(users) || users.length === 0) return null;
      const raw = users[0]?.customAttributes;
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return null;
    }
  }

  /**
   * Writes custom claims, merging with the ones the account already has.
   *
   * Identity Toolkit's `customAttributes` replaces the whole set, so a caller that passed only
   * `ageVerified` dropped `adminRole` and `banned`, and a caller that passed only a role dropped
   * `ageVerified`. Merging here means every caller can send only what it knows, and the claims
   * nobody asked to change survive.
   *
   * If the current claims cannot be read the write is skipped rather than issued blind: a blind
   * write would wipe exactly the claims this is meant to protect.
   */
  async syncUserClaims(params = {}) {
    const uid = String(params?.uid || '');
    if (!uid) return { skipped: true };
    // Read-merge-write: two writes for the same account that interleave lose one of the fields,
    // and the loser is usually a ban. Writes for one uid run one after the other in this process.
    const prior = this._claimsWriteChains.get(uid) || Promise.resolve();
    const run = prior.catch(() => {}).then(() => this._syncUserClaimsUnlocked(params));
    this._claimsWriteChains.set(uid, run);
    try {
      return await run;
    } finally {
      if (this._claimsWriteChains.get(uid) === run) this._claimsWriteChains.delete(uid);
    }
  }

  async _syncUserClaimsUnlocked({
    uid,
    ageVerified = null,
    status = null,
    banned = null,
    adminRole = null,
    adminRoleChangedAtMs = null,
    vipActive = null,
    broadcastLevel = null
  }) {
    const existing = await this.currentUserClaims(uid);
    if (existing === null) {
      return { skipped: true, reason: 'claims-unreadable' };
    }
    const claims = { ...existing };
    if (typeof ageVerified === 'boolean') claims.ageVerified = ageVerified;
    if (status) {
      claims.status = String(status).toUpperCase();
      claims.banned = claims.status === 'BANNED';
    } else if (typeof banned === 'boolean') {
      claims.banned = banned;
    }
    if (adminRole) {
      const normalized = String(adminRole).toUpperCase();
      claims.adminRole = normalized;
      claims.admin = normalized !== 'NONE';
      claims.role = normalized !== 'NONE' ? 'admin' : 'user';
    }
    // When the role last changed. The claim is a mirror of the ledger's answer at the moment this
    // token was minted, and firestore.rules compares it with the current stamp the role write leaves
    // in staff_authority/{uid}: a token whose copy is older than the stamp was minted before a
    // change, so it no longer speaks for the role it carries.
    if (Number.isInteger(adminRoleChangedAtMs) && adminRoleChangedAtMs > 0) {
      claims.adminRoleChangedAtMs = adminRoleChangedAtMs;
    }
    // The two claims the stream-chat rule reads. Explicit false and 0 are written on purpose: a
    // lapsed subscription has to take the badge away, not leave the last true behind.
    if (typeof vipActive === 'boolean') claims.vipActive = vipActive;
    if (Number.isInteger(broadcastLevel) && broadcastLevel >= 0) claims.broadcastLevel = broadcastLevel;
    return this._callAccountsUpdate({
      localId: String(uid),
      customAttributes: JSON.stringify(claims)
    });
  }

  async disableAndRevokeUser({ uid, disabled = true, revokeTokens = true }) {
    if (!uid) return { skipped: true };
    const payload = {
      localId: String(uid),
      disableUser: Boolean(disabled)
    };
    if (revokeTokens) {
      payload.validSince = String(Math.floor(this.now() / 1000));
    }
    return this._callAccountsUpdate(payload);
  }

  /**
   * Deletes the Auth record itself, which is what makes a deletion final: a disabled record still
   * owns the address and the phone number, so the person cannot sign up again with them, and a
   * token minted before the disable keeps working until it expires. Deleting the record invalidates
   * every token and frees the identifiers.
   */
  async deleteUser({ uid } = {}) {
    const localId = String(uid || '').trim();
    if (!localId) return { configured: false, skipped: true, deleted: false };
    return this._callAccountsDelete({ localId });
  }

  async _callAccountsDelete(payload) {
    if (typeof this.customTransport === 'function') {
      return this.customTransport('accounts:delete', payload);
    }
    const sa = this._resolveServiceAccount();
    const projectId = this._resolveProjectId(sa);
    if (!sa || !projectId) {
      return { configured: false, skipped: true, deleted: false };
    }
    const token = await this._getAccessToken(sa);
    const endpoint = `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts:delete`;
    const res = await this.fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      // The record being gone already is the state this call exists to produce: a retried
      // deletion has to read as done, not as a failure.
      if (res.status === 404 || /USER_NOT_FOUND|EMAIL_NOT_FOUND|LOCAL_ID_NOT_FOUND/.test(text)) {
        return { configured: true, ok: true, deleted: false, alreadyDeleted: true };
      }
      throw new Error(`Firebase Identity Toolkit delete failed (${res.status}): ${text.slice(0, 200)}`);
    }
    return { configured: true, ok: true, deleted: true };
  }
}
