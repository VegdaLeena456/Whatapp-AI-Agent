import { logger } from '../utils/logger.js';

const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 5;

// Keeps a downloaded file only in memory for a short time so follow-up
// questions do not download the same document again.
const cache = new Map();

export class MediaDownloadError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'MediaDownloadError';
    this.code = code;
  }
}

function normalizeContentType(value) {
  if (!value) return null;
  return String(value).split(';')[0].trim().toLowerCase() || null;
}

function remember(url, result) {
  cache.set(url, { result, expiresAt: Date.now() + CACHE_TTL_MS });
  if (cache.size <= CACHE_MAX_ENTRIES) return;

  const now = Date.now();
  for (const [key, entry] of cache) {
    if (now >= entry.expiresAt) cache.delete(key);
  }
  while (cache.size > CACHE_MAX_ENTRIES) {
    cache.delete(cache.keys().next().value);
  }
}

async function readBodyWithLimit(response, maxBytes) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) {
      throw new MediaDownloadError('too_large', 'Media file is too large');
    }
    return buffer;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value?.byteLength ?? 0;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new MediaDownloadError('too_large', 'Media file is too large');
      }
      if (value) chunks.push(Buffer.from(value));
    }
  } finally {
    try {
      reader.releaseLock?.();
    } catch {
      // ignore release errors
    }
  }

  return Buffer.concat(chunks);
}

/**
 * Downloads media over HTTPS with a timeout and a hard byte limit.
 * Returns the raw bytes plus the detected content type. Never logs the URL.
 */
export async function downloadMedia({
  url,
  maxBytes = 15 * 1024 * 1024,
  timeoutMs = 15000,
  fetchImpl = fetch,
} = {}) {
  if (typeof url !== 'string' || !url.trim()) {
    throw new MediaDownloadError('missing_url', 'Media URL is missing');
  }

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new MediaDownloadError('invalid_url', 'Media URL is invalid');
  }
  if (parsed.protocol !== 'https:') {
    throw new MediaDownloadError('insecure_url', 'Media URL must use HTTPS');
  }

  const cached = cache.get(url);
  if (cached && cached.expiresAt > Date.now()) {
    if (cached.result.byteSize > maxBytes) {
      throw new MediaDownloadError('too_large', 'Media file is too large');
    }
    return { ...cached.result };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));

  try {
    const response = await fetchImpl(url, { signal: controller.signal, redirect: 'follow' });
    if (!response.ok) {
      throw new MediaDownloadError('http_error', `Media download failed with HTTP ${response.status}`);
    }

    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new MediaDownloadError('too_large', 'Media file is too large');
    }

    const buffer = await readBodyWithLimit(response, maxBytes);
    const result = {
      buffer,
      contentType: normalizeContentType(response.headers.get('content-type')),
      byteSize: buffer.length,
    };

    remember(url, result);
    logger.debug('Media downloaded', { byteSize: result.byteSize, contentType: result.contentType });
    return { ...result };
  } catch (error) {
    if (error instanceof MediaDownloadError) throw error;
    if (error?.name === 'AbortError') {
      throw new MediaDownloadError('timeout', 'Media download timed out');
    }
    throw new MediaDownloadError('network_error', 'Media download failed');
  } finally {
    clearTimeout(timer);
  }
}

export function clearMediaCache() {
  cache.clear();
}
