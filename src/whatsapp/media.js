// WhatsApp media limits from the Kapso/Meta API reference.
// Document = 100 MB; image = 5 MB; audio/video = 16 MB.
export const MEDIA_LIMITS = Object.freeze({
  image: 5 * 1024 * 1024,
  audio: 16 * 1024 * 1024,
  video: 16 * 1024 * 1024,
  document: 100 * 1024 * 1024,
});

export const MEDIA_TYPES = Object.freeze(Object.keys(MEDIA_LIMITS));

/**
 * Checks inbound media metadata against WhatsApp platform limits.
 * Returns a plain object so callers can decide whether to download/process it.
 * This does not download anything and does not touch the database.
 */
export function assessInboundMedia({ type, contentType = null, byteSize = null } = {}) {
  if (!MEDIA_TYPES.includes(type)) {
    return { isMedia: false, accepted: false, reason: 'not_media' };
  }

  const limitBytes = MEDIA_LIMITS[type];
  const size = byteSize == null ? null : Number(byteSize);

  if (size != null && (!Number.isFinite(size) || size < 0)) {
    return { isMedia: true, accepted: false, reason: 'invalid_size', limitBytes };
  }

  if (size != null && size > limitBytes) {
    return { isMedia: true, accepted: false, reason: 'too_large', limitBytes, byteSize: size };
  }

  return {
    isMedia: true,
    accepted: true,
    reason: null,
    limitBytes,
    byteSize: size,
    contentType: contentType || null,
  };
}
