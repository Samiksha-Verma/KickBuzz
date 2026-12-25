const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');

const { connectDB, disconnectDB } = require('../src/config/db');
const env = require('../src/config/env');
const { createApp } = require('../src/app');
const Match = require('../src/models/Match');
const PushSubscription = require('../src/models/PushSubscription');
const WicketNotificationLog = require('../src/models/WicketNotificationLog');
const { recordDelivery } = require('../src/services/scoringService');
const { simulatorService } = require('../src/services/simulatorService');
const pushService = require('../src/services/pushNotificationService');

const UNIQUE_DB_NAME = `krikbuzz_push_test_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const TEST_DB_URI = process.env.TEST_MONGODB_URI || `mongodb://127.0.0.1:27017/${UNIQUE_DB_NAME}`;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function makeMatchDoc(id, overrides = {}) {
  return {
    _id: id,
    name: `Alpha vs Beta (${id})`,
    format: 'T20',
    venue: 'Push Arena',
    status: 'live',
    maxOvers: 20,
    currentCycle: 1,
    teamA: { name: 'Alpha', shortName: 'ALP', score: 0, wickets: 0, legalBalls: 0 },
    teamB: { name: 'Beta', shortName: 'BET', score: 0, wickets: 0, legalBalls: 0 },
    currentInnings: 1,
    battingTeam: 'teamA',
    score: 0,
    wickets: 0,
    legalBalls: 0,
    lastSeq: 0,
    simulatorStatus: 'stopped',
    roster: {
      teamA: Array.from({ length: 11 }, (_, i) => `ALP Batter ${i + 1}`),
      teamB: Array.from({ length: 11 }, (_, i) => `BET Batter ${i + 1}`),
      bowlersA: ['ALP Bowler 1', 'ALP Bowler 2'],
      bowlersB: ['BET Bowler 1', 'BET Bowler 2'],
    },
    currentPlayers: {
      striker: 'ALP Batter 1',
      nonStriker: 'ALP Batter 2',
      bowler: 'BET Bowler 1',
      nextBatterIndex: 2,
    },
    ...overrides,
  };
}

test('Bonus 1: Wicket Push Notifications full backend, security, deduplication, rollover, and resilience suite', async (t) => {
  const dbName = new URL(TEST_DB_URI).pathname.replace(/^\//, '');
  assert.notEqual(dbName, 'krikbuzz_live', 'Refusing to touch production DB');

  try {
    await connectDB(TEST_DB_URI);
  } catch (err) {
    t.skip(`MongoDB not reachable: ${err.message}`);
    return;
  }
  assert.equal(mongoose.connection.name, dbName);
  await mongoose.connection.dropDatabase();

  const origPub = env.VAPID_PUBLIC_KEY;
  const origPriv = env.VAPID_PRIVATE_KEY;
  const origSub = env.VAPID_SUBJECT;

  const app = createApp();
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const apiReq = async (method, path, { body, token } = {}) => {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  };

  try {
    // 15. Missing VAPID configuration gracefully disables push without crashing
    env.VAPID_PUBLIC_KEY = '';
    env.VAPID_PRIVATE_KEY = '';
    env.VAPID_SUBJECT = '';
    assert.equal(pushService.isConfigured(), false);
    const unconfKey = await apiReq('GET', '/api/push/vapid-public-key');
    assert.equal(unconfKey.status, 200);
    assert.deepEqual(unconfKey.json, { configured: false, publicKey: null });
    const skippedUnconf = await pushService.sendWicketNotification(
      { matchId: 'demo', seq: 1, wicket: { isWicket: true, kind: 'bowled', playerOut: 'X' } },
      { name: 'Demo' }
    );
    assert.equal(skippedUnconf.skipped, true);
    assert.equal(skippedUnconf.reason, 'not_configured');

    // Configure synthetic VAPID values to verify public-only API exposure
    env.VAPID_PUBLIC_KEY = 'PUBLIC_TEST_VAPID_KEY_VALUE';
    env.VAPID_PRIVATE_KEY = 'PRIVATE_SECRET_VAPID_KEY_NEVER_EXPOSE';
    env.VAPID_SUBJECT = 'mailto:test@krikbuzz.live';

    // Create two fan accounts
    const f1 = await apiReq('POST', '/api/auth/signup', {
      body: { email: 'pushfan1@example.com', password: 'password123', name: 'Push Fan 1' },
    });
    const f2 = await apiReq('POST', '/api/auth/signup', {
      body: { email: 'pushfan2@example.com', password: 'password123', name: 'Push Fan 2' },
    });
    assert.equal(f1.status, 201);
    assert.equal(f2.status, 201);
    const t1 = f1.json.token;
    const t2 = f2.json.token;

    // 16. Private VAPID key is NEVER returned by any push API
    const pubKeyRes = await apiReq('GET', '/api/push/vapid-public-key');
    assert.equal(pubKeyRes.status, 200);
    assert.equal(pubKeyRes.json.configured, true);
    assert.equal(pubKeyRes.json.publicKey, env.VAPID_PUBLIC_KEY);
    assert.equal(JSON.stringify(pubKeyRes.json).includes(env.VAPID_PRIVATE_KEY), false);

    // Unauthenticated access rejected on protected routes
    assert.equal((await apiReq('GET', '/api/push/status')).status, 401);
    assert.equal((await apiReq('POST', '/api/push/subscribe', { body: {} })).status, 401);
    assert.equal((await apiReq('DELETE', '/api/push/subscribe', { body: {} })).status, 401);

    // 1. Subscription creation & persistence
    const sub1 = {
      endpoint: 'https://push.example.com/sub/fan1-device1',
      keys: { p256dh: 'p256dh_fan1_a', auth: 'auth_fan1_a' },
    };
    const save1 = await apiReq('POST', '/api/push/subscribe', { token: t1, body: { subscription: sub1 } });
    assert.equal(save1.status, 201);
    assert.equal(save1.json.subscribed, true);
    assert.equal(JSON.stringify(save1.json).includes('p256dh_fan1_a'), false);
    assert.equal(JSON.stringify(save1.json).includes('auth_fan1_a'), false);

    const status1 = await apiReq('GET', '/api/push/status', { token: t1 });
    assert.equal(status1.status, 200);
    assert.deepEqual(status1.json, { configured: true, subscribed: true, subscriptionCount: 1 });
    assert.equal(JSON.stringify(status1.json).includes(env.VAPID_PRIVATE_KEY), false);

    // 2. Subscription update for same endpoint by same user
    const save1Upd = await apiReq('POST', '/api/push/subscribe', {
      token: t1,
      body: { subscription: { endpoint: sub1.endpoint, keys: { p256dh: 'p256dh_fan1_b', auth: 'auth_fan1_b' } } },
    });
    assert.equal(save1Upd.status, 200);
    assert.equal(save1Upd.json.subscription.updated, true);
    assert.equal(await PushSubscription.countDocuments(), 1);
    const updatedDoc = await PushSubscription.findOne({ endpoint: sub1.endpoint }).lean();
    assert.equal(updatedDoc.keys.p256dh, 'p256dh_fan1_b');

    // 3. User ownership protection (Fan 2 cannot overwrite or delete Fan 1's endpoint)
    const hijack = await apiReq('POST', '/api/push/subscribe', {
      token: t2,
      body: { subscription: { endpoint: sub1.endpoint, keys: { p256dh: 'evil', auth: 'evil' } } },
    });
    assert.equal(hijack.status, 403);
    const delOther = await apiReq('DELETE', '/api/push/subscribe', {
      token: t2,
      body: { endpoint: sub1.endpoint },
    });
    assert.equal(delOther.status, 403);
    assert.equal(await PushSubscription.countDocuments({ endpoint: sub1.endpoint }), 1);

    // Add valid subscriptions for Fan 2 (one active, one that will return 410, one that will fail 500)
    await apiReq('POST', '/api/push/subscribe', {
      token: t2,
      body: {
        subscription: {
          endpoint: 'https://push.example.com/sub/expired-410',
          keys: { p256dh: 'k_exp', auth: 'a_exp' },
        },
      },
    });
    await apiReq('POST', '/api/push/subscribe', {
      token: t2,
      body: {
        subscription: {
          endpoint: 'https://push.example.com/sub/fail-500',
          keys: { p256dh: 'k_500', auth: 'a_500' },
        },
      },
    });

    // Wire mocked push provider boundary
    const sentPayloads = [];
    pushService.setSendImplementation(async (sub, body) => {
      if (sub.endpoint.endsWith('/expired-410')) {
        const err = new Error('Gone');
        err.statusCode = 410;
        throw err;
      }
      if (sub.endpoint.endsWith('/fail-500')) {
        const err = new Error('Provider Error');
        err.statusCode = 500;
        throw err;
      }
      sentPayloads.push({ endpoint: sub.endpoint, payload: JSON.parse(body) });
    });

    await Match.create(makeMatchDoc('push-match', { maxOvers: 1 }));

    // 6, 7, 8. Ordinary deliveries (dot, 4, 6, wide, no-ball) MUST NOT trigger notifications
    const nonWickets = [
      { runsOffBat: 0, extras: {} },
      { runsOffBat: 4, extras: {} },
      { runsOffBat: 6, extras: {} },
      { runsOffBat: 0, extras: { wide: 1 } },
      { runsOffBat: 1, extras: { noBall: 1 } },
    ];
    for (const del of nonWickets) {
      const r = await recordDelivery('push-match', del);
      const res = await pushService.sendWicketNotification(r.ballEvent, r.matchSnapshot);
      assert.equal(res.skipped, true);
      assert.equal(res.reason, 'not_a_wicket');
      // 17. Existing ball event shape untouched
      assert.equal(r.ballEvent.type, 'ball');
      assert.equal(typeof r.ballEvent.seq, 'number');
    }
    assert.equal(sentPayloads.length, 0);

    // 5, 13, 14. Genuine wicket triggers notification, cleans up 410 expired sub, survives 500 error
    const w1 = await recordDelivery('push-match', {
      runsOffBat: 0,
      extras: {},
      wicket: { isWicket: true, kind: 'bowled' },
    });
    const wRes = await pushService.sendWicketNotification(w1.ballEvent, w1.matchSnapshot);
    assert.equal(wRes.skipped, false);
    assert.equal(wRes.sentCount, 1);
    assert.equal(wRes.expiredRemoved, 1);
    assert.equal(wRes.failedCount, 2);
    assert.equal(sentPayloads.length, 1);
    assert.equal(sentPayloads[0].payload.matchId, 'push-match');
    assert.equal(sentPayloads[0].payload.seq, w1.ballEvent.seq);
    assert.equal(sentPayloads[0].payload.url, '/matches/push-match');
    assert.match(sentPayloads[0].payload.title, /WICKET!/);
    assert.equal(await PushSubscription.countDocuments({ endpoint: 'https://push.example.com/sub/expired-410' }), 0);
    assert.equal(await PushSubscription.countDocuments({ endpoint: 'https://push.example.com/sub/fail-500' }), 1);

    // 9, 10, 11. Duplicate (matchId, seq) prevented — even concurrently (simulating two backend instances / restart!)
    const dupResults = await Promise.all([
      pushService.sendWicketNotification(w1.ballEvent, w1.matchSnapshot),
      pushService.sendWicketNotification(w1.ballEvent, w1.matchSnapshot),
      pushService.sendWicketNotification(w1.ballEvent, w1.matchSnapshot),
    ]);
    assert.ok(dupResults.every((r) => r.skipped === true && r.duplicate === true));
    assert.equal(sentPayloads.length, 1, 'Same wicket must never notify twice');
    assert.equal(await WicketNotificationLog.countDocuments({ matchId: 'push-match', seq: w1.ballEvent.seq }), 1);

    // 8b. No-ball WITH actual run-out wicket DOES trigger notification
    const nbWicket = await recordDelivery('push-match', {
      runsOffBat: 0,
      extras: { noBall: 1 },
      wicket: { isWicket: true, kind: 'run out' },
    });
    const nbRes = await pushService.sendWicketNotification(nbWicket.ballEvent, nbWicket.matchSnapshot);
    assert.equal(nbRes.skipped, false);
    assert.equal(nbRes.sentCount, 1);
    assert.equal(sentPayloads.length, 2);

    // 12. Demo cycle rollover keeps monotonic seq and notifies new-cycle wicket cleanly
    await Match.create(makeMatchDoc('demo', { maxOvers: 1, currentCycle: 1 }));
    const dW1 = await recordDelivery('demo', {
      runsOffBat: 0,
      extras: {},
      wicket: { isWicket: true, kind: 'caught' },
    });
    await pushService.sendWicketNotification(dW1.ballEvent, dW1.matchSnapshot);
    await simulatorService.reset('demo', { preserveHistory: true });
    const dW2 = await recordDelivery('demo', {
      runsOffBat: 0,
      extras: {},
      wicket: { isWicket: true, kind: 'lbw' },
    });
    assert.ok(dW2.ballEvent.seq > dW1.ballEvent.seq, 'Demo seq must remain monotonic across cycle rollover');
    assert.equal(dW2.ballEvent.cycle, 2);
    const dW2Res = await pushService.sendWicketNotification(dW2.ballEvent, dW2.matchSnapshot);
    assert.equal(dW2Res.skipped, false);
    assert.equal(dW2Res.sentCount, 1);
    assert.equal(sentPayloads.length, 4);

    // 4. Unsubscribe behavior (user removes only their own subscription)
    const unsub1 = await apiReq('DELETE', '/api/push/subscribe', {
      token: t1,
      body: { endpoint: sub1.endpoint },
    });
    assert.equal(unsub1.status, 200);
    assert.equal(unsub1.json.removedCount, 1);
    const status1After = await apiReq('GET', '/api/push/status', { token: t1 });
    assert.equal(status1After.json.subscribed, false);
    assert.equal(status1After.json.subscriptionCount, 0);
  } finally {
    pushService.setSendImplementation(null);
    env.VAPID_PUBLIC_KEY = origPub;
    env.VAPID_PRIVATE_KEY = origPriv;
    env.VAPID_SUBJECT = origSub;
    simulatorService.stopAll();
    server.close();
    await wait(100);
    if (mongoose.connection.readyState === 1 && mongoose.connection.name === dbName && dbName !== 'krikbuzz_live') {
      await mongoose.connection.dropDatabase();
    }
    await disconnectDB();
  }
});
