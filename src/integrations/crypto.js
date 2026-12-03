import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { config } from '../config/index.js';

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export function toBase64Url(buffer) {
  return Buffer.from(buffer).toString('base64url');
}

export function fromBase64Url(value) {
  return Buffer.from(String(value), 'base64url');
}

export function randomToken(bytes = 32) {
  return toBase64Url(randomBytes(bytes));
}

export function sha256(value) {
  return createHash('sha256').update(String(value)).digest();
}

export function hashToken(token) {
  return toBase64Url(sha256(token));
}

export function decodeKey(rawKey) {
  const value = String(rawKey || '').trim();
  if (!value) throw new Error('TOKEN_ENCRYPTION_KEY is not configured');

  const candidates = [];
  if (/^[a-f0-9]{64}$/i.test(value)) candidates.push(Buffer.from(value, 'hex'));
  try {
    candidates.push(Buffer.from(value, 'base64'));
  } catch {
    // ignore invalid base64
  }
  candidates.push(Buffer.from(value, 'utf8'));

  const key = candidates.find((candidate) => candidate.length === KEY_BYTES);
  if (!key) {
    throw new Error(
      'TOKEN_ENCRYPTION_KEY must be 32 bytes encoded as base64, base64url, hex, or raw text'
    );
  }
  return key;
}

export function isValidTokenEncryptionKey(rawKey) {
  try {
    decodeKey(rawKey);
    return true;
  } catch {
    return false;
  }
}

/**
 * Creates an AES-256-GCM cipher bound to one key. Exposed for tests; application
 * code should use the default helpers below.
 */
export function createTokenCipher(rawKey) {
  const key = decodeKey(rawKey);

  function encryptText(plaintext) {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
    return {
      ciphertext: toBase64Url(ciphertext),
      iv: toBase64Url(iv),
      tag: toBase64Url(cipher.getAuthTag()),
    };
  }

  function decryptText({ ciphertext, iv, tag }) {
    const decipher = createDecipheriv('aes-256-gcm', key, fromBase64Url(iv));
    decipher.setAuthTag(fromBase64Url(tag));
    const plaintext = Buffer.concat([
      decipher.update(fromBase64Url(ciphertext)),
      decipher.final(),
    ]);
    return plaintext.toString('utf8');
  }

  function encryptJson(value) {
    return encryptText(JSON.stringify(value ?? null));
  }

  function decryptJson(envelope) {
    const text = decryptText(envelope);
    return JSON.parse(text);
  }

  return { encryptText, decryptText, encryptJson, decryptJson };
}

let defaultCipher;

function getCipher() {
  if (!defaultCipher) defaultCipher = createTokenCipher(config.integrations.tokenEncryptionKey);
  return defaultCipher;
}

export function encryptText(plaintext) {
  return getCipher().encryptText(plaintext);
}

export function decryptText(envelope) {
  return getCipher().decryptText(envelope);
}

export function encryptJson(value) {
  return getCipher().encryptJson(value);
}

export function decryptJson(envelope) {
  return getCipher().decryptJson(envelope);
}

export function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function getConnectSecret(secret) {
  const value = secret || config.integrations.connectTokenSecret;
  if (!value) throw new Error('CONNECT_TOKEN_SECRET is not configured');
  return value;
}

/** Signs a one-time connection token. The database stores only its hash. */
export function signConnectToken({
  userId,
  purpose = 'connect',
  expiresAt,
  secret,
  now = Date.now(),
}) {
  const expiry = expiresAt
    ? new Date(expiresAt).getTime()
    : now + config.integrations.connectLinkTtlSeconds * 1000;
  if (!Number.isFinite(expiry) || expiry <= now) {
    throw new Error('Connection token expiry must be in the future');
  }

  const payload = {
    v: 1,
    uid: Number(userId),
    purpose: String(purpose),
    exp: expiry,
    jti: randomToken(8),
  };
  const encoded = toBase64Url(Buffer.from(JSON.stringify(payload), 'utf8'));
  const signature = createHmac('sha256', getConnectSecret(secret)).update(encoded).digest();
  return {
    token: `${encoded}.${toBase64Url(signature)}`,
    tokenHash: hashToken(`${encoded}.${toBase64Url(signature)}`),
    expiresAt: new Date(expiry).toISOString(),
    payload,
  };
}

/** Verifies signature and expiry. Database single-use checks happen separately. */
export function verifyConnectToken(token, { secret, now = Date.now() } = {}) {
  const raw = String(token || '');
  const [encoded, signature] = raw.split('.');
  if (!encoded || !signature) return { ok: false, reason: 'malformed' };

  let expected;
  try {
    expected = createHmac('sha256', getConnectSecret(secret)).update(encoded).digest();
  } catch (error) {
    return { ok: false, reason: 'not_configured', error: error.message };
  }

  let provided;
  try {
    provided = fromBase64Url(signature);
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return { ok: false, reason: 'bad_signature' };
  }

  let payload;
  try {
    payload = JSON.parse(fromBase64Url(encoded).toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed' };
  }

  if (payload?.v !== 1 || !Number.isInteger(payload?.uid) || !payload?.exp) {
    return { ok: false, reason: 'malformed' };
  }
  if (payload.exp <= now) return { ok: false, reason: 'expired', payload };

  return { ok: true, payload, tokenHash: hashToken(raw) };
}

export function createConnectToken({ userId, purpose = 'connect', expiresAt, secret } = {}) {
  return signConnectToken({ userId, purpose, expiresAt, secret });
}
