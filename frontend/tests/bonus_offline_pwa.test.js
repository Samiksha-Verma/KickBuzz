import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
  SCORECARD_CACHE_KEY,
  MAX_CACHED_BALLS,
  MAX_CACHED_MATCHES,
  saveScorecardSnapshot,
  loadScorecardSnapshot,
  clearScorecardSnapshot,
  mergeBallsMonotonic,
  formatCacheTimestamp,
} from '../src/utils/scorecardCache.js';
import {
  CACHED_AUTH_USER_KEY,
  isConnectivityError,
  isAuthRejectionError,
  setCachedAuthUser,
  getCachedAuthUser,
} from '../src/utils/offlineStatus.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(FRONTEND_DIR, 'public');

function createMockStorage({ failOnSet = false } = {}) {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      if (failOnSet) throw new Error('QuotaExceededError');
      map.set(k, String(v));
    },
    removeItem: (k) => map.delete(k),
    _map: map,
  };
}

function readPngSize(filePath) {
  const buf = fs.readFileSync(filePath);
  const sig = buf.subarray(0, 8);
  assert.deepEqual(
    Array.from(sig),
    [137, 80, 78, 71, 13, 10, 26, 10],
    `${path.basename(filePath)} must be a valid PNG`
  );
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

test('PWA manifest, PNG icons, offline.html, index.html, and main.jsx registration', () => {
  const manifestRaw = fs.readFileSync(path.join(PUBLIC_DIR, 'manifest.webmanifest'), 'utf8');
  const manifest = JSON.parse(manifestRaw);

  assert.equal(manifest.name, 'Krikbuzz Live — Cricket Match Centre');
  assert.equal(manifest.short_name, 'Krikbuzz Live');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.background_color, '#080d18');
  assert.equal(manifest.theme_color, '#22c55e');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);
  assert.ok(manifest.icons.some((i) => i.src === '/icon-192.png' && i.sizes === '192x192' && i.type === 'image/png'));
  assert.ok(manifest.icons.some((i) => i.src === '/icon-512.png' && i.sizes === '512x512' && i.type === 'image/png'));

  assert.deepEqual(readPngSize(path.join(PUBLIC_DIR, 'icon-192.png')), { width: 192, height: 192 });
  assert.deepEqual(readPngSize(path.join(PUBLIC_DIR, 'icon-512.png')), { width: 512, height: 512 });

  const offlineHtml = fs.readFileSync(path.join(PUBLIC_DIR, 'offline.html'), 'utf8');
  assert.match(offlineHtml, /offline/i);
  assert.match(offlineHtml, /reload\(\)/);

  const indexHtml = fs.readFileSync(path.join(FRONTEND_DIR, 'index.html'), 'utf8');
  assert.match(indexHtml, /rel="manifest"\s+href="\/manifest\.webmanifest"/);
  assert.match(indexHtml, /name="theme-color"\s+content="#22c55e"/);
  assert.match(indexHtml, /href="\/icon-192\.png"/);

  const mainJsx = fs.readFileSync(path.join(FRONTEND_DIR, 'src/main.jsx'), 'utf8');
  assert.match(mainJsx, /serviceWorker\.register\('\/sw\.js'/);
});

test('Service Worker syntax, preserved push handlers, versioned cleanup, fallback, and strict cache exclusions', async () => {
  const swSource = fs.readFileSync(path.join(PUBLIC_DIR, 'sw.js'), 'utf8');
  const listeners = new Map();
  const cacheStore = new Map();
  const deletedCaches = [];
  const notificationsShown = [];

  const makeCache = (name) => {
    if (!cacheStore.has(name)) cacheStore.set(name, new Map());
    const map = cacheStore.get(name);
    return {
      add: async (req) => map.set(typeof req === 'string' ? req : req.url, { status: 200, url: typeof req === 'string' ? req : req.url }),
      put: async (req, res) => map.set(typeof req === 'string' ? req : req.url, res),
      keys: async () => Array.from(map.keys()),
      delete: async (k) => map.delete(k),
      match: async (req) => map.get(typeof req === 'string' ? req : req.url) || undefined,
    };
  };

  let fetchBehavior = async () => {
    throw new Error('OFFLINE');
  };

  const sandbox = {
    URL,
    Request: class MockRequest {
      constructor(url) {
        this.url = url;
      }
    },
    Response: class MockResponse {
      constructor(body, init = {}) {
        this.body = body;
        this.status = init.status || 200;
        this.ok = this.status >= 200 && this.status < 300;
        this.headers = init.headers || {};
      }
      clone() {
        return new MockResponse(this.body, { status: this.status, headers: this.headers });
      }
    },
    fetch: (req) => fetchBehavior(req),
    caches: {
      open: async (name) => makeCache(name),
      keys: async () => Array.from(cacheStore.keys()),
      delete: async (name) => {
        deletedCaches.push(name);
        return cacheStore.delete(name);
      },
      match: async (req) => {
        const key = typeof req === 'string' ? req : req.url;
        for (const map of cacheStore.values()) {
          if (map.has(key)) return map.get(key);
        }
        return undefined;
      },
    },
    self: {
      location: { origin: 'http://localhost:5000' },
      addEventListener: (type, fn) => listeners.set(type, fn),
      skipWaiting: () => Promise.resolve(),
      clients: {
        claim: () => Promise.resolve(),
        matchAll: async () => [],
        openWindow: async () => undefined,
      },
      registration: {
        showNotification: async (title, opts) => {
          notificationsShown.push({ title, opts });
        },
      },
    },
  };

  vm.createContext(sandbox);
  new vm.Script(swSource, { filename: 'sw.js' }).runInContext(sandbox);

  // All 5 handlers must exist (install, activate, fetch, push, notificationclick)
  for (const ev of ['install', 'activate', 'fetch', 'push', 'notificationclick']) {
    assert.equal(typeof listeners.get(ev), 'function', `sw.js must register '${ev}' handler`);
  }

  // Install precaches shell
  let installPromise;
  listeners.get('install')({ waitUntil: (p) => { installPromise = p; } });
  await installPromise;
  assert.ok(cacheStore.has('krikbuzz-shell-v1'));
  assert.ok(cacheStore.get('krikbuzz-shell-v1').has('/offline.html'));

  // Activate removes old krikbuzz-* cache ONLY, leaves unrelated cache untouched
  cacheStore.set('krikbuzz-shell-v0', new Map([['old', {}]]));
  cacheStore.set('unrelated-app-cache', new Map([['keep', {}]]));
  let activatePromise;
  listeners.get('activate')({ waitUntil: (p) => { activatePromise = p; } });
  await activatePromise;
  assert.deepEqual(deletedCaches, ['krikbuzz-shell-v0']);
  assert.ok(cacheStore.has('unrelated-app-cache'));

  // Push handler remains intact
  let pushPromise;
  listeners.get('push')({
    data: { json: () => ({ title: 'WICKET!', body: 'Out!', matchId: 'demo', seq: 7, url: '/matches/demo' }) },
    waitUntil: (p) => { pushPromise = p; },
  });
  await pushPromise;
  assert.equal(notificationsShown.length, 1);
  assert.equal(notificationsShown[0].title, 'WICKET!');
  assert.equal(notificationsShown[0].opts.data.url, '/matches/demo');

  // Helper to invoke SW fetch listener
  const runFetch = (url, { method = 'GET', mode = 'cors', auth = '' } = {}) => {
    let intercepted = null;
    listeners.get('fetch')({
      request: {
        url,
        method,
        mode,
        headers: { get: (k) => (k.toLowerCase() === 'authorization' ? auth : null) },
      },
      respondWith: (p) => { intercepted = p; },
    });
    return intercepted;
  };

  // Excluded routes & methods MUST NOT be intercepted
  const mustBypass = [
    ['http://localhost:5000/api/matches/demo', { method: 'POST' }],
    ['http://localhost:5000/api/matches/demo', { method: 'PUT' }],
    ['http://localhost:5000/api/matches/demo', { method: 'PATCH' }],
    ['http://localhost:5000/api/matches/demo', { method: 'DELETE' }],
    ['http://localhost:5000/ws?matchId=demo&since=0', {}],
    ['http://localhost:5000/api/auth/login', {}],
    ['http://localhost:5000/api/admin/overview', {}],
    ['http://localhost:5000/api/push/status', {}],
    ['http://localhost:5000/api/matches/demo/predictions', {}],
    ['http://localhost:5000/api/matches/demo/chat', {}],
    ['http://localhost:5000/api/matches/demo/ask', {}],
    ['http://localhost:5000/api/matches/demo', { auth: 'Bearer secret' }],
    ['https://other-origin.example.com/api/matches/demo', {}],
  ];
  for (const [u, opts] of mustBypass) {
    assert.equal(runFetch(u, opts), null, `SW must NOT cache/intercept ${opts.method || 'GET'} ${u}`);
  }

  // Navigation offline fallback: uses cached /index.html, or /offline.html if index missing
  cacheStore.get('krikbuzz-shell-v1').delete('/index.html');
  const navRes = await runFetch('http://localhost:5000/matches/demo', { mode: 'navigate' });
  assert.equal(navRes.url, '/offline.html');

  // Public GET /api/matches/demo: non-200 error response is NOT cached; 200 IS cached & served offline
  fetchBehavior = async () => new sandbox.Response('err', { status: 500 });
  const errRes = await runFetch('http://localhost:5000/api/matches/demo');
  assert.equal(errRes.status, 500);
  assert.equal(cacheStore.has('krikbuzz-api-v1'), false);

  fetchBehavior = async () => new sandbox.Response('{"match":{"id":"demo"}}', { status: 200 });
  const okRes = await runFetch('http://localhost:5000/api/matches/demo');
  assert.equal(okRes.status, 200);
  await new Promise((r) => setTimeout(r, 20));

  fetchBehavior = async () => { throw new Error('OFFLINE'); };
  const cachedApiRes = await runFetch('http://localhost:5000/api/matches/demo');
  assert.equal(cachedApiRes.status, 200);
  assert.equal(cachedApiRes.body, '{"match":{"id":"demo"}}');
});

test('scorecardCache enforces 250 ball cap, 5 match cap, handles corruption & quota errors, and merges monotonically', () => {
  const storage = createMockStorage();

  // Save 300 balls -> must keep only latest 250 ascending by seq (51..300)
  const balls300 = Array.from({ length: 300 }, (_, i) => ({ seq: i + 1, runsOffBat: 1 }));
  const comms300 = Object.fromEntries(balls300.map((b) => [b.seq, { text: `c${b.seq}`, source: 'fallback' }]));
  saveScorecardSnapshot(
    'demo',
    { match: { id: 'demo', currentCycle: 3, lastSeq: 300, score: 120, wickets: 2, legalBalls: 60 }, balls: balls300, commentaries: comms300 },
    storage
  );
  const loaded = loadScorecardSnapshot('demo', storage);
  assert.equal(loaded.balls.length, MAX_CACHED_BALLS);
  assert.equal(loaded.balls[0].seq, 51);
  assert.equal(loaded.balls[loaded.balls.length - 1].seq, 300);
  assert.equal(loaded.currentCycle, 3);
  assert.equal(loaded.lastSeq, 300);
  assert.ok(loaded.savedAt > 0);
  assert.equal(Object.keys(loaded.commentaries).length, MAX_CACHED_BALLS);
  assert.equal(loaded.commentaries['50'], undefined);
  assert.equal(loaded.commentaries['300'].text, 'c300');

  // Save 7 matches -> must keep ONLY 5 most recent
  for (let i = 1; i <= 7; i += 1) {
    saveScorecardSnapshot(
      `m-${i}`,
      { match: { id: `m-${i}`, lastSeq: i }, balls: [{ seq: i }], commentaries: {} },
      storage
    );
  }
  const rawAll = JSON.parse(storage.getItem(SCORECARD_CACHE_KEY));
  assert.equal(Object.keys(rawAll).length, MAX_CACHED_MATCHES);
  clearScorecardSnapshot('m-7', storage);
  assert.equal(loadScorecardSnapshot('m-7', storage), null);

  // Corrupted JSON handled cleanly
  storage.setItem(SCORECARD_CACHE_KEY, '{corrupted json');
  assert.equal(loadScorecardSnapshot('demo', storage), null);
  assert.equal(storage.getItem(SCORECARD_CACHE_KEY), null);

  // Quota error does not throw
  const failingStorage = createMockStorage({ failOnSet: true });
  const res = saveScorecardSnapshot('demo', { match: { id: 'demo' }, balls: [], commentaries: {} }, failingStorage);
  assert.equal(res.matchId, 'demo');

  // mergeBallsMonotonic prevents duplicate seqs & keeps newer live balls
  const merged = mergeBallsMonotonic(
    [{ seq: 1, v: 'old' }, { seq: 3, v: 'live' }],
    [{ seq: 1, v: 'fresh' }, { seq: 2, v: 'replay' }]
  );
  assert.deepEqual(merged.map((b) => b.seq), [1, 2, 3]);
  assert.equal(formatCacheTimestamp(Date.now()).length > 0, true);
});

test('LiveMatch.jsx wires offline banner, stale indicator, online refresh, and safe snapshot handling', () => {
  const src = fs.readFileSync(path.join(FRONTEND_DIR, 'src/pages/LiveMatch.jsx'), 'utf8');
  assert.match(src, /saveScorecardSnapshot/);
  assert.match(src, /loadScorecardSnapshot/);
  assert.match(src, /mergeBallsMonotonic/);
  assert.match(src, /addEventListener\('offline'/);
  assert.match(src, /addEventListener\('online'/);
  assert.match(src, /OFFLINE \/ SERVER UNAVAILABLE/);
  assert.match(src, /data may be stale/i);
  assert.match(src, /Wicket Alerts/);
  // Must detect backend failure independently of navigator.onLine
  assert.match(src, /matchServerUnavailable/);
  assert.match(src, /wsStatus === 'reconnecting' && hadLiveConnectionRef\.current/);
  assert.match(src, /isConnectivityError/);
  // Must NOT falsely display Live Feed Connected while offline/server unavailable
  assert.match(src, /showOfflineBanner\s*\?\s*'Server Unavailable'/);
  // Browser 'online' handler must NOT unconditionally call setIsOffline(false) before API succeeds
  const onlineHandler = src.match(/const handleOnline = \(\) => \{[\s\S]*?\};/);
  assert.ok(onlineHandler, 'handleOnline handler must exist');
  assert.doesNotMatch(onlineHandler[0], /setIsOffline\(false\)/);
  // Must reverify deferred offline auth once backend responds again
  assert.match(src, /reverifyAuth\(\)/);
});

test('offlineStatus classifies backend/Vite proxy failures vs explicit auth rejections and stores minimal display profile', () => {
  // Connectivity errors (backend stopped, Wi-Fi off, proxy ECONNREFUSED, gateway/timeout)
  assert.equal(isConnectivityError({ code: 'ERR_NETWORK' }), true);
  assert.equal(isConnectivityError({ code: 'ECONNABORTED' }), true);
  assert.equal(isConnectivityError({ code: 'ETIMEDOUT' }), true);
  assert.equal(isConnectivityError({ message: 'Network Error' }), true);
  assert.equal(isConnectivityError({ status: 0 }), true);
  assert.equal(isConnectivityError({ status: 502 }), true);
  assert.equal(isConnectivityError({ status: 503 }), true);
  assert.equal(isConnectivityError({ status: 504 }), true);
  // Vite dev proxy returns HTTP 500 with empty/plain text body on ECONNREFUSED
  assert.equal(isConnectivityError({ status: 500, data: '' }), true);
  assert.equal(isConnectivityError({ status: 500, data: '   ' }), true);
  assert.equal(isConnectivityError({ status: 500, data: undefined }), true);

  // Explicit running-server errors are NOT connectivity failures
  assert.equal(isConnectivityError({ status: 500, data: { error: 'Database query failed' } }), false);
  assert.equal(isConnectivityError({ status: 401, data: { error: 'Invalid token' } }), false);
  assert.equal(isConnectivityError({ status: 403, data: { error: 'Forbidden' } }), false);
  assert.equal(isConnectivityError({ status: 404, data: { error: 'Not found' } }), false);

  assert.equal(isAuthRejectionError({ status: 401 }), true);
  assert.equal(isAuthRejectionError({ status: 403 }), true);
  assert.equal(isAuthRejectionError({ status: 500, data: '' }), false);
  assert.equal(isAuthRejectionError({ code: 'ERR_NETWORK' }), false);

  // Minimal cached auth user strips sensitive fields and handles corruption
  const storage = createMockStorage();
  setCachedAuthUser(
    { id: 'u1', name: 'Virat', role: 'fan', password: 'secret', token: 'jwt-secret', email: 'v@example.com' },
    storage
  );
  const storedRaw = storage.getItem(CACHED_AUTH_USER_KEY);
  assert.doesNotMatch(storedRaw, /secret|jwt-secret|password|email/);
  assert.deepEqual(getCachedAuthUser(storage), { id: 'u1', name: 'Virat', role: 'fan' });

  // Corrupted entry removed safely
  storage.setItem(CACHED_AUTH_USER_KEY, '{bad-json');
  assert.equal(getCachedAuthUser(storage), null);
  assert.equal(storage.getItem(CACHED_AUTH_USER_KEY), null);

  // Clear removes cached user
  setCachedAuthUser({ id: 'u2', name: 'Admin', role: 'admin' }, storage);
  setCachedAuthUser(null, storage);
  assert.equal(getCachedAuthUser(storage), null);
});

test('AuthContext, ProtectedRoute, App, and MatchContext enforce safe offline JWT preservation and route gating', () => {
  const authSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/context/AuthContext.jsx'), 'utf8');
  // Clears stored token ONLY on explicit 401/403 or logout, NEVER on connectivity error
  assert.match(authSrc, /isAuthRejectionError\(err\)/);
  assert.match(authSrc, /isConnectivityError\(err\)/);
  assert.match(authSrc, /setAuthStatus\('offline'\)/);
  // Offline state must NEVER be treated as verified authentication or admin privilege
  assert.match(authSrc, /isAuthenticated:\s*Boolean\(authStatus === 'verified' && user && token\)/);
  assert.match(authSrc, /isAdmin:\s*Boolean\(authStatus === 'verified' && user && user\.role === 'admin'\)/);

  const guardSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/components/common/ProtectedRoute.jsx'), 'utf8');
  assert.match(guardSrc, /allowOfflineCachedMatch/);
  assert.match(guardSrc, /!requireAdmin/);
  assert.match(guardSrc, /authOffline/);
  assert.match(guardSrc, /hasOfflineSession/);
  assert.match(guardSrc, /loadScorecardSnapshot\(params\.id\)/);

  const appSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/App.jsx'), 'utf8');
  // Only /matches/:id opts into allowOfflineCachedMatch
  const matchesWithOfflineProp = appSrc.match(/allowOfflineCachedMatch/g) || [];
  assert.equal(matchesWithOfflineProp.length, 1);
  assert.match(appSrc, /path="\/matches\/:id"[\s\S]*?allowOfflineCachedMatch/);

  const matchCtxSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/context/MatchContext.jsx'), 'utf8');
  assert.match(matchCtxSrc, /serverUnavailable/);
  assert.match(matchCtxSrc, /isConnectivityError\(err\)/);
});

test('Offline reload restores exact Demo Match snapshot without fabricating balls and reconnect merges without duplicates', () => {
  const storage = createMockStorage();
  const demoSnapshot = {
    match: {
      id: 'demo',
      status: 'live',
      currentInnings: 2,
      currentCycle: 4,
      score: 148,
      wickets: 5,
      legalBalls: 98,
      lastSeq: 120,
      teamA: { name: 'India', shortName: 'IND' },
      teamB: { name: 'Australia', shortName: 'AUS' },
    },
    balls: [
      { seq: 118, innings: 2, cycle: 4, overText: '16.0', runsOffBat: 4, displayLabel: '4' },
      { seq: 119, innings: 2, cycle: 4, overText: '16.1', runsOffBat: 0, displayLabel: '0' },
      { seq: 120, innings: 2, cycle: 4, overText: '16.2', runsOffBat: 6, displayLabel: '6' },
    ],
    commentaries: {
      118: { text: 'FOUR through extra cover.', source: 'gemini' },
      119: { text: 'Dot ball, tight line.', source: 'fallback' },
      120: { text: 'SIX launched over long-on!', source: 'gemini' },
    },
  };

  // Online phase: persist snapshot
  const saved = saveScorecardSnapshot('demo', demoSnapshot, storage);
  assert.ok(saved.savedAt > 0);

  // Offline reload phase: restore exact saved snapshot — no fabricated balls or commentary
  const restored = loadScorecardSnapshot('demo', storage);
  assert.equal(restored.match.id, 'demo');
  assert.equal(restored.match.score, 148);
  assert.equal(restored.match.wickets, 5);
  assert.equal(restored.match.legalBalls, 98);
  assert.equal(restored.match.currentInnings, 2);
  assert.equal(restored.currentCycle, 4);
  assert.equal(restored.lastSeq, 120);
  assert.deepEqual(restored.balls.map((b) => b.seq), [118, 119, 120]);
  assert.equal(restored.commentaries['120'].text, 'SIX launched over long-on!');

  // Reconnect phase: backend replays overlapping ball 120 plus new balls 121 and 122
  const replayedFromBackend = [
    { seq: 119, innings: 2, cycle: 4, overText: '16.1', runsOffBat: 0, displayLabel: '0' },
    { seq: 120, innings: 2, cycle: 4, overText: '16.2', runsOffBat: 6, displayLabel: '6' },
    { seq: 121, innings: 2, cycle: 4, overText: '16.3', runsOffBat: 1, displayLabel: '1' },
    { seq: 122, innings: 2, cycle: 4, overText: '16.4', runsOffBat: 0, displayLabel: 'W' },
  ];
  const merged = mergeBallsMonotonic(restored.balls, replayedFromBackend);
  assert.deepEqual(merged.map((b) => b.seq), [118, 119, 120, 121, 122]);
  assert.equal(new Set(merged.map((b) => b.seq)).size, merged.length);
});
