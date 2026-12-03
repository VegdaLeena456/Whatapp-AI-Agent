import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';
import { MediaDownloadError, downloadMedia } from '../whatsapp/mediaDownloader.js';

const MAX_TEXT_CHARS = 100000;

const READABLE_TYPES = new Map([
  ['application/pdf', 'pdf'],
  ['text/plain', 'text'],
  ['image/jpeg', 'image'],
  ['image/png', 'image'],
]);

const MEDIA_CONTEXT_TYPES = Object.freeze(['document', 'image']);

function normalizeContentType(value) {
  if (!value) return null;
  return String(value).split(';')[0].trim().toLowerCase() || null;
}

/** SQLite `datetime('now')` is UTC but has no timezone marker. */
function parseSqliteUtc(value) {
  if (!value) return null;
  const raw = String(value);
  const normalized = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
  const time = Date.parse(normalized);
  return Number.isFinite(time) ? time : null;
}

export function findLatestInbound(rows = []) {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (rows[index].direction === 'inbound') return rows[index];
  }
  return null;
}

/**
 * Returns the most recent inbound document that is still inside the context
 * window. Scanning from newest to oldest lets us stop at the first old file.
 */
function findRecentInboundMedia(rows, { now = Date.now(), types = MEDIA_CONTEXT_TYPES } = {}) {
  const windowMs = Math.max(1, config.media.contextMinutes) * 60_000;
  const allowed = new Set(types);

  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row.direction !== 'inbound' || !allowed.has(row.type)) continue;

    const timestamp = parseSqliteUtc(row.created_at);
    if (timestamp == null) continue;
    if (now - timestamp > windowMs) return null;
    return row;
  }

  return null;
}

export function findRecentDocument(rows = [], options = {}) {
  return findRecentInboundMedia(rows, { ...options, types: ['document'] });
}

export function findRecentMedia(rows = [], options = {}) {
  return findRecentInboundMedia(rows, { ...options, types: MEDIA_CONTEXT_TYPES });
}

export function readabilityOf(row = {}) {
  if (!row.media_url) return { ok: false, code: 'missing_url' };

  const byteSize = row.media_byte_size == null ? null : Number(row.media_byte_size);
  if (byteSize != null && Number.isFinite(byteSize) && byteSize > config.media.maxInlineBytes) {
    return { ok: false, code: 'too_large' };
  }

  const contentType = normalizeContentType(row.media_content_type);
  if (contentType && !READABLE_TYPES.has(contentType)) {
    return { ok: false, code: 'unsupported_type' };
  }

  return { ok: true, kind: contentType ? READABLE_TYPES.get(contentType) : 'unknown' };
}

/**
 * Downloads a document and turns it into a Gemini content part.
 * `fetchImpl` is injectable so tests never touch the network.
 */
export async function buildMediaContext({ row, fetchImpl } = {}) {
  const readability = readabilityOf(row);
  if (!readability.ok) return { row, error: readability.code };

  let media;
  try {
    media = await downloadMedia({
      url: row.media_url,
      maxBytes: config.media.maxInlineBytes,
      timeoutMs: config.media.downloadTimeoutMs,
      fetchImpl,
    });
  } catch (error) {
    const code = error instanceof MediaDownloadError ? error.code : 'download_failed';
    logger.warn('Document download failed', { messageId: row.id, reason: code });
    return { row, error: code };
  }

  const detectedType = normalizeContentType(media.contentType);
  const declaredType = normalizeContentType(row.media_content_type);
  const contentType = READABLE_TYPES.has(detectedType) ? detectedType : declaredType;
  const kind = READABLE_TYPES.get(contentType);

  if (!kind) return { row, error: 'unsupported_type' };

  const filename = row.media_filename || (kind === 'image' ? 'image' : 'document');

  if (kind === 'text') {
    let text = media.buffer.toString('utf8');
    const truncated = text.length > MAX_TEXT_CHARS;
    if (truncated) text = text.slice(0, MAX_TEXT_CHARS);

    return {
      row,
      filename,
      contentType,
      byteSize: media.byteSize,
      truncated,
      part: {
        text: `Document "${filename}" contents${truncated ? ' (truncated)' : ''}:\n---\n${text}\n---`,
      },
    };
  }

  const mimeType = kind === 'pdf' ? 'application/pdf' : contentType;

  return {
    row,
    filename,
    contentType: mimeType,
    byteSize: media.byteSize,
    part: {
      inlineData: {
        mimeType,
        data: media.buffer.toString('base64'),
      },
    },
  };
}
