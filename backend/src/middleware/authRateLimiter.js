const LOGIN_WINDOW_MS = 15 * 60_000; // 15 minutes
const MAX_FAILED_PER_EMAIL_IP = 5;
const MAX_FAILED_PER_IP = 25;
const SIGNUP_WINDOW_MS = 15 * 60_000;
const MAX_SIGNUPS_PER_IP = 10;
const MAX_BUCKETS = 5000;

class WindowCounter {
  constructor(limit, windowMs) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.buckets = new Map();
  }

  _prune(key, now) {
    const cutoff = now - this.windowMs;
    const list = (this.buckets.get(key) || []).filter((ts) => ts > cutoff);
    if (list.length === 0) {
      this.buckets.delete(key);
    } else {
      this.buckets.set(key, list);
    }
    return list;
  }

  _pruneAllIfLarge(now) {
    if (this.buckets.size < MAX_BUCKETS) return;
    const cutoff = now - this.windowMs;
    for (const [k, list] of this.buckets.entries()) {
      if (list.length === 0 || list[list.length - 1] <= cutoff) {
        this.buckets.delete(k);
      }
    }
  }

  check(key, now = Date.now()) {
    const list = this._prune(key, now);
    if (list.length >= this.limit) {
      const retryAfterMs = Math.max(1000, list[0] + this.windowMs - now);
      return { allowed: false, remaining: 0, retryAfterMs };
    }
    return { allowed: true, remaining: Math.max(0, this.limit - list.length), retryAfterMs: 0 };
  }

  hit(key, now = Date.now()) {
    const list = this._prune(key, now);
    list.push(now);
    this.buckets.set(key, list);
    this._pruneAllIfLarge(now);
    return list.length;
  }

  consume(key, now = Date.now()) {
    const status = this.check(key, now);
    if (!status.allowed) return status;
    this.hit(key, now);
    return {
      allowed: true,
      remaining: Math.max(0, status.remaining - 1),
      retryAfterMs: 0,
    };
  }

  reset(key) {
    if (key) this.buckets.delete(key);
    else this.buckets.clear();
  }
}

const loginEmailIpCounter = new WindowCounter(MAX_FAILED_PER_EMAIL_IP, LOGIN_WINDOW_MS);
const loginIpCounter = new WindowCounter(MAX_FAILED_PER_IP, LOGIN_WINDOW_MS);
const signupIpCounter = new WindowCounter(MAX_SIGNUPS_PER_IP, SIGNUP_WINDOW_MS);

function getClientIp(req) {
  // Rely strictly on Express's validated req.ip (respecting `trust proxy` = 1),
  // never blindly trusting arbitrary client-supplied x-forwarded-for chains.
  return String(req.ip || req.socket?.remoteAddress || 'unknown').trim();
}

function getNormalizedEmail(req) {
  return typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
}

function getLoginKeys(req) {
  const ip = getClientIp(req);
  const email = getNormalizedEmail(req);
  return {
    ipKey: `ip:${ip}`,
    emailIpKey: email ? `email-ip:${email}|${ip}` : `ip:${ip}`,
  };
}

function enforceLoginRateLimit(req, res, next) {
  const { ipKey, emailIpKey } = getLoginKeys(req);
  const emailStatus = loginEmailIpCounter.check(emailIpKey);
  const ipStatus = loginIpCounter.check(ipKey);

  if (!emailStatus.allowed || !ipStatus.allowed) {
    const retryAfterMs = Math.max(emailStatus.retryAfterMs, ipStatus.retryAfterMs);
    const retryAfterSec = Math.ceil(retryAfterMs / 1000);
    res.set('Retry-After', String(retryAfterSec));
    return res.status(429).json({
      error: `Too many failed login attempts. Please wait ${Math.ceil(retryAfterSec / 60)} minute(s) before trying again.`,
      retryAfterMs,
      retryAfterSec,
    });
  }
  return next();
}

function recordFailedLogin(req) {
  const { ipKey, emailIpKey } = getLoginKeys(req);
  loginEmailIpCounter.hit(emailIpKey);
  loginIpCounter.hit(ipKey);
}

function clearLoginFailures(req) {
  const { emailIpKey } = getLoginKeys(req);
  loginEmailIpCounter.reset(emailIpKey);
}

function enforceSignupRateLimit(req, res, next) {
  const ipKey = `signup:${getClientIp(req)}`;
  const status = signupIpCounter.consume(ipKey);
  if (!status.allowed) {
    const retryAfterSec = Math.ceil(status.retryAfterMs / 1000);
    res.set('Retry-After', String(retryAfterSec));
    return res.status(429).json({
      error: `Too many signup attempts from this network. Please try again in ${Math.ceil(retryAfterSec / 60)} minute(s).`,
      retryAfterMs: status.retryAfterMs,
      retryAfterSec,
    });
  }
  return next();
}

function resetAllAuthRateLimits() {
  loginEmailIpCounter.reset();
  loginIpCounter.reset();
  signupIpCounter.reset();
}

module.exports = {
  LOGIN_WINDOW_MS,
  MAX_FAILED_PER_EMAIL_IP,
  MAX_FAILED_PER_IP,
  SIGNUP_WINDOW_MS,
  MAX_SIGNUPS_PER_IP,
  WindowCounter,
  enforceLoginRateLimit,
  recordFailedLogin,
  clearLoginFailures,
  enforceSignupRateLimit,
  resetAllAuthRateLimits,
};
