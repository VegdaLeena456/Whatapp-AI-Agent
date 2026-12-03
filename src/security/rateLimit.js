import { config } from '../config/index.js';

const buckets = new Map();

/**
 * Fixed-window rate limiter kept in memory. Keys are usually user ids.
 * The first denial in a window returns notify=true so callers can avoid
 * spamming the user with repeated warnings.
 */
export function checkRateLimit(
  key,
  {
    windowSeconds = config.agent.rateLimit.windowSeconds,
    max = config.agent.rateLimit.maxMessages,
  } = {}
) {
  const now = Date.now();
  const windowMs = Math.max(1, windowSeconds) * 1000;
  const limit = Math.max(1, max);

  if (buckets.size > 10000) {
    for (const [bucketKey, bucket] of buckets) {
      if (now >= bucket.resetAt) buckets.delete(bucketKey);
    }
  }

  const bucket = buckets.get(key);

  if (!bucket || now >= bucket.resetAt) {
    buckets.set(key, { count: 1, resetAt: now + windowMs, notified: false });
    return { allowed: true, remaining: limit - 1, retryAfterSeconds: 0, notify: false };
  }

  if (bucket.count >= limit) {
    const notify = !bucket.notified;
    bucket.notified = true;
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.ceil((bucket.resetAt - now) / 1000),
      notify,
    };
  }

  bucket.count += 1;
  return { allowed: true, remaining: limit - bucket.count, retryAfterSeconds: 0, notify: false };
}

export function resetRateLimit(key) {
  buckets.delete(key);
}
