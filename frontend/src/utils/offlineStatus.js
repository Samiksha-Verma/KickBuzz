export const CACHED_AUTH_USER_KEY = 'krikbuzz_auth_user_v1';

/**
 * Returns true when an API error indicates the backend/network is unreachable
 * rather than an explicit HTTP rejection from the running server.
 * Handles:
 *  - browser offline / DNS / connection refused (no HTTP status)
 *  - request timeouts (ECONNABORTED / ETIMEDOUT)
 *  - gateway/unavailable responses (502, 503, 504)
 *  - Vite dev proxy ECONNREFUSED responses (HTTP 500 with empty/non-JSON body)
 */
export function isConnectivityError(err) {
  if (!err) return false;
  if (err.code === 'ERR_NETWORK' || err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT') {
    return true;
  }
  const status = err.status;
  if (typeof status !== 'number' || status === 0) {
    return true;
  }
  if (status === 502 || status === 503 || status === 504) {
    return true;
  }
  if (status === 500) {
    const data = err.data;
    const hasStructuredServerError =
      Boolean(data) && typeof data === 'object' && Boolean(data.error || data.message);
    return !hasStructuredServerError;
  }
  return false;
}

/**
 * Returns true only when the running server explicitly rejected credentials/token.
 */
export function isAuthRejectionError(err) {
  return Boolean(err && (err.status === 401 || err.status === 403));
}

function getDefaultStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Persist only minimal non-sensitive user display metadata so an offline
 * reload of a cached public match scorecard can render cleanly.
 * Never stores passwords, tokens, or private data.
 */
export function setCachedAuthUser(user, storage = getDefaultStorage()) {
  if (!storage) return;
  try {
    if (!user) {
      storage.removeItem(CACHED_AUTH_USER_KEY);
      return;
    }
    const safeUser = {
      id: user.id ? String(user.id) : '',
      name: user.name ? String(user.name) : 'Fan',
      role: user.role === 'admin' ? 'admin' : 'fan',
    };
    storage.setItem(CACHED_AUTH_USER_KEY, JSON.stringify(safeUser));
  } catch {
    // ignore storage quota errors
  }
}

export function getCachedAuthUser(storage = getDefaultStorage()) {
  if (!storage) return null;
  try {
    const raw = storage.getItem(CACHED_AUTH_USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      storage.removeItem(CACHED_AUTH_USER_KEY);
      return null;
    }
    return {
      id: parsed.id ? String(parsed.id) : '',
      name: parsed.name ? String(parsed.name) : 'Fan',
      role: parsed.role === 'admin' ? 'admin' : 'fan',
    };
  } catch {
    try {
      storage.removeItem(CACHED_AUTH_USER_KEY);
    } catch {
      // ignore
    }
    return null;
  }
}
