import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Verifies Kapso's `X-Webhook-Signature` header.
 * Signature = HMAC-SHA256(secret, rawRequestBody) encoded as lowercase hex.
 * Must run against the RAW body bytes, before JSON parsing.
 */
export function verifySignature({ rawBody, signature, secret }) {
  if (!secret) return { ok: false, reason: 'not_configured' };
  if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) {
    return { ok: false, reason: 'missing_body' };
  }
  if (typeof signature !== 'string' || !/^[a-f0-9]{64}$/i.test(signature)) {
    return { ok: false, reason: 'invalid_signature_format' };
  }

  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const provided = Buffer.from(signature, 'hex');

  if (provided.length !== expected.length) {
    return { ok: false, reason: 'signature_length_mismatch' };
  }

  return timingSafeEqual(expected, provided)
    ? { ok: true }
    : { ok: false, reason: 'signature_mismatch' };
}
