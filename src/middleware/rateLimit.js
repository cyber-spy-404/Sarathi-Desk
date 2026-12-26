'use strict';

/**
 * In-memory sliding-window (fixed-window bucket with RFC headers) rate limiter.
 * Always emits X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset,
 * and Retry-After on HTTP 429.
 */
function createRateLimiter({
  windowMs = 60000,
  max = 60,
  keyFn = null,
  skipFn = null,
  maxBuckets = 20000,
  message = 'Too many requests. Please slow down.',
}) {
  const buckets = new Map();

  const sweepTimer = setInterval(() => {
    const now = Date.now();
    for (const [k, entry] of buckets.entries()) {
      if (entry.resetAt <= now) buckets.delete(k);
    }
  }, Math.max(Math.min(windowMs, 60000), 15000));
  if (typeof sweepTimer.unref === 'function') sweepTimer.unref();

  return function rateLimitMiddleware(req, res, next) {
    if (typeof skipFn === 'function' && skipFn(req)) return next();

    const now = Date.now();
    const key = keyFn ? String(keyFn(req)) : String(req.ip || req.socket?.remoteAddress || 'anon');
    let entry = buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      if (buckets.size >= maxBuckets) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey !== undefined) buckets.delete(oldestKey);
      }
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, max - entry.count);
    const resetSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));

    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(entry.resetAt / 1000)));

    if (entry.count > max) {
      res.setHeader('Retry-After', String(resetSec));
      return res.status(429).json({
        status: false,
        code: 429,
        retry_after_sec: resetSec,
        error: message,
      });
    }
    return next();
  };
}

module.exports = { createRateLimiter };
