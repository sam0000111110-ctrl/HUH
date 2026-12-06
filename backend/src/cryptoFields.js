import crypto from 'node:crypto';

const PREFIX = 'enc:v1:';

export function resolveBankEncryptionKey(env = process.env, fallbackSecret = null) {
  const raw = String(env.BANK_ENCRYPTION_KEY || '').trim();
  if (!raw) {
    if (env.NODE_ENV === 'production') {
      throw new Error('BANK_ENCRYPTION_KEY is required in production to encrypt bank payout details.');
    }
    if (!fallbackSecret) {
      throw new Error('Ephemeral bank encryption key missing.');
    }
    return fallbackSecret;
  }
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

const GCM_TAG_BYTES = 16;
const GCM_IV_BYTES = 12;

export function isEncryptedEnvelope(value) {
  const text = String(value ?? '');
  if (!text.startsWith(PREFIX)) return false;
  const parts = text.slice(PREFIX.length).split(':');
  if (parts.length !== 3) return false;
  return Buffer.from(parts[0], 'base64').length === GCM_IV_BYTES &&
    Buffer.from(parts[1], 'base64').length === GCM_TAG_BYTES &&
    parts[2].length > 0;
}

export function encryptSensitiveField(plaintext, keyBuffer) {
  const text = String(plaintext ?? '').trim();
  if (!text) return '';
  // Only a well-formed envelope counts as "already encrypted". A user-typed account number that
  // merely starts with the prefix is encrypted like any other value.
  if (isEncryptedEnvelope(text)) return text;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuffer, iv, { authTagLength: GCM_TAG_BYTES });
  const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSensitiveField(storedValue, keyBuffer) {
  const val = String(storedValue ?? '');
  if (!val) return '';
  if (!val.startsWith(PREFIX)) return val;
  const parts = val.slice(PREFIX.length).split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted field payload');
  }
  const [ivB64, tagB64, cipherB64] = parts;
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(cipherB64, 'base64');
  // Pin the tag length: without it Node accepts a truncated tag, which weakens GCM authentication.
  if (iv.length !== GCM_IV_BYTES || tag.length !== GCM_TAG_BYTES) {
    throw new Error('Malformed encrypted field payload');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuffer, iv, { authTagLength: GCM_TAG_BYTES });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function maskAccountNumber(ibanOrAccount) {
  const clean = String(ibanOrAccount ?? '').replace(/\s+/g, '');
  if (!clean) return '****';
  if (clean.length <= 4) return '*'.repeat(clean.length);
  const tail = clean.slice(-4);
  const maskLen = Math.min(8, Math.max(4, clean.length - 4));
  return `${'*'.repeat(maskLen)}${tail}`;
}
