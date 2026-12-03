import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../config/index.js';
import { fromBase64Url, randomToken, safeEqual, toBase64Url } from './crypto.js';

export const SESSION_COOKIE = 'wa_agent_connect';

function connectSecret() {
  if (!config.integrations.connectTokenSecret) {
    throw new Error('CONNECT_TOKEN_SECRET is not configured');
  }
  return config.integrations.connectTokenSecret;
}

function sign(encoded) {
  return createHmac('sha256', connectSecret()).update(encoded).digest();
}

function requestIsSecure(req) {
  if (req?.secure) return true;
  return String(req?.get?.('x-forwarded-proto') || '').split(',')[0].trim() === 'https';
}

export function createSessionValue({ userId, now = Date.now() } = {}) {
  const expiry = now + config.integrations.connectSessionTtlSeconds * 1000;
  const payload = {
    v: 1,
    uid: Number(userId),
    exp: expiry,
    csrf: randomToken(18),
  };
  const encoded = toBase64Url(Buffer.from(JSON.stringify(payload), 'utf8'));
  return {
    value: `${encoded}.${toBase64Url(sign(encoded))}`,
    csrf: payload.csrf,
    expiresAt: new Date(expiry).toISOString(),
  };
}

export function verifySessionValue(value, { now = Date.now() } = {}) {
  const raw = String(value || '');
  const [encoded, signature] = raw.split('.');
  if (!encoded || !signature) return { ok: false, reason: 'malformed' };

  let expected;
  try {
    expected = sign(encoded);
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
  if (payload.exp <= now) return { ok: false, reason: 'expired' };

  return { ok: true, payload };
}

export function parseCookies(header) {
  const cookies = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      cookies[key] = part.slice(index + 1).trim();
    }
  }
  return cookies;
}

export function sessionFromRequest(req) {
  const cookies = parseCookies(req?.get?.('cookie'));
  const verification = verifySessionValue(cookies[SESSION_COOKIE]);
  if (!verification.ok) return null;
  return {
    userId: verification.payload.uid,
    csrf: verification.payload.csrf,
    expiresAt: new Date(verification.payload.exp).toISOString(),
  };
}

export function sessionCookieHeader({ value, expiresAt, req }) {
  const secure = config.appBaseUrl.startsWith('https://') || requestIsSecure(req);
  const maxAge = Math.max(
    0,
    Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000)
  );
  return [
    `${SESSION_COOKIE}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
    secure ? 'Secure' : null,
  ]
    .filter(Boolean)
    .join('; ');
}

export function clearSessionCookieHeader(req) {
  return sessionCookieHeader({
    value: '',
    expiresAt: new Date(0).toISOString(),
    req,
  });
}

export function requireSession(req, res, next) {
  const session = sessionFromRequest(req);
  if (!session) return res.status(401).json({ error: 'invalid_or_expired_session' });
  req.integrationSession = session;
  return next();
}

export function verifyCsrf(req, submittedToken) {
  const supplied = String(req?.get?.('x-csrf-token') || submittedToken || '');
  const expected = String(req?.integrationSession?.csrf || '');
  if (!expected || !supplied) return false;
  return safeEqual(supplied, expected);
}
