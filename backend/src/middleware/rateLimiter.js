/**
 * Server-side sliding window rate limiter:
 * Maximum 5 chat messages per user per 10 seconds.
 */
const DEFAULT_LIMIT = 5;
const DEFAULT_WINDOW_MS = 10_000;

class SlidingWindowRateLimiter {
  constructor(limit = DEFAULT_LIMIT, windowMs = DEFAULT_WINDOW_MS) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.buckets = new Map();
  }

  /**
   * Check and consume a slot for `key`.
   * Returns { allowed, remaining, retryAfterMs }.
   */
  consume(key, now = Date.now()) {
    const cutoff = now - this.windowMs;
    const timestamps = (this.buckets.get(key) || []).filter((ts) => ts > cutoff);

    if (timestamps.length >= this.limit) {
      const oldest = timestamps[0];
      const retryAfterMs = Math.max(250, oldest + this.windowMs - now);
      this.buckets.set(key, timestamps);
      return {
        allowed: false,
        remaining: 0,
        retryAfterMs,
      };
    }

    timestamps.push(now);
    this.buckets.set(key, timestamps);

    // Opportunistically prune expired inactive buckets to keep memory bounded
    if (this.buckets.size > 1000) {
      for (const [bKey, list] of this.buckets.entries()) {
        if (list.length === 0 || list[list.length - 1] <= cutoff) {
          this.buckets.delete(bKey);
        }
      }
    }

    return {
      allowed: true,
      remaining: Math.max(0, this.limit - timestamps.length),
      retryAfterMs: 0,
    };
  }

  reset(key) {
    if (key) this.buckets.delete(key);
    else this.buckets.clear();
  }
}

const chatRateLimiter = new SlidingWindowRateLimiter(DEFAULT_LIMIT, DEFAULT_WINDOW_MS);

function enforceChatRateLimit(req, res, next) {
  const userId = req.user ? String(req.user.id || req.user._id || '') : '';
  const key = userId ? `user:${userId}` : `ip:${req.ip}`;
  const result = chatRateLimiter.consume(key);
  if (!result.allowed) {
    const retryAfterSec = Math.ceil(result.retryAfterMs / 1000);
    res.set('Retry-After', String(retryAfterSec));
    return res.status(429).json({
      error: `Rate limit exceeded. Maximum 5 messages per 10 seconds. Try again in ${retryAfterSec}s.`,
      retryAfterMs: result.retryAfterMs,
      retryAfterSec,
    });
  }
  return next();
}

module.exports = {
  SlidingWindowRateLimiter,
  chatRateLimiter,
  enforceChatRateLimit,
};
