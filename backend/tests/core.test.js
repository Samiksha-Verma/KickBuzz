const test = require('node:test');
const assert = require('node:assert/strict');
const {
  formatOvers,
  getCurrentOverIndex,
  calculateRunRate,
  runsToBucket,
  calculatePredictionPoints,
  normalizeExtras,
  getBallDisplayLabel,
} = require('../src/utils/cricket');
const { SlidingWindowRateLimiter } = require('../src/middleware/rateLimiter');
const { localCheck } = require('../src/services/moderationService');
const { MatchSubscriptions } = require('../src/websocket/matchSubscriptions');

test('Cricket overs derived strictly from integer legalBalls', () => {
  assert.equal(formatOvers(0), '0.0');
  assert.equal(formatOvers(5), '0.5');
  assert.equal(formatOvers(6), '1.0');
  assert.equal(formatOvers(8), '1.2');
  assert.equal(formatOvers(104), '17.2');
  assert.equal(getCurrentOverIndex(0), 0);
  assert.equal(getCurrentOverIndex(5), 0);
  assert.equal(getCurrentOverIndex(6), 1);
  assert.equal(getCurrentOverIndex(12), 2);
});

test('Run rate calculation handles 0 legal balls safely', () => {
  assert.equal(calculateRunRate(10, 0), '0.00');
  assert.equal(calculateRunRate(9, 6), '9.00');
  assert.equal(calculateRunRate(156, 104), '9.00');
});

test('Prediction bucket mapping and 10/3/0 scoring rules', () => {
  assert.equal(runsToBucket(0), '0-5');
  assert.equal(runsToBucket(5), '0-5');
  assert.equal(runsToBucket(6), '6-10');
  assert.equal(runsToBucket(10), '6-10');
  assert.equal(runsToBucket(11), '11+');
  assert.equal(runsToBucket(24), '11+');

  // Exact = 10
  assert.equal(calculatePredictionPoints('0-5', '0-5'), 10);
  assert.equal(calculatePredictionPoints('6-10', '6-10'), 10);
  assert.equal(calculatePredictionPoints('11+', '11+'), 10);

  // Adjacent = 3
  assert.equal(calculatePredictionPoints('0-5', '6-10'), 3);
  assert.equal(calculatePredictionPoints('6-10', '0-5'), 3);
  assert.equal(calculatePredictionPoints('6-10', '11+'), 3);
  assert.equal(calculatePredictionPoints('11+', '6-10'), 3);

  // Non-adjacent = 0
  assert.equal(calculatePredictionPoints('0-5', '11+'), 0);
  assert.equal(calculatePredictionPoints('11+', '0-5'), 0);
});

test('Extras normalization and ball display labels', () => {
  const exWide = normalizeExtras({ wide: 1 });
  assert.equal(exWide.total, 1);
  assert.equal(getBallDisplayLabel({ runsOffBat: 0, extras: exWide }), 'WD');

  const exNoBall = normalizeExtras({ noBall: 1 });
  assert.equal(getBallDisplayLabel({ runsOffBat: 4, extras: exNoBall }), '5NB');

  const exLegBye = normalizeExtras({ legBye: 2 });
  assert.equal(getBallDisplayLabel({ runsOffBat: 0, extras: exLegBye }), '2LB');

  assert.equal(
    getBallDisplayLabel({ runsOffBat: 0, extras: normalizeExtras({}), wicket: { isWicket: true } }),
    'W'
  );
  assert.equal(getBallDisplayLabel({ runsOffBat: 6, extras: normalizeExtras({}) }), '6');
});

test('Chat rate limiter enforces exactly 5 messages per 10 seconds', () => {
  const limiter = new SlidingWindowRateLimiter(5, 10_000);
  const t0 = 1_000_000;

  for (let i = 0; i < 5; i += 1) {
    const r = limiter.consume('user:1', t0 + i * 100);
    assert.equal(r.allowed, true);
  }
  const blocked = limiter.consume('user:1', t0 + 1000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterMs > 0);

  // Different user is independent
  assert.equal(limiter.consume('user:2', t0 + 1000).allowed, true);

  // After 10s window slides past oldest message, allowed again
  assert.equal(limiter.consume('user:1', t0 + 10_001).allowed, true);
});

test('Local moderation filter blocks abusive messages and allows normal banter', () => {
  assert.equal(localCheck('What a great shot!').isAbusive, false);
  assert.equal(localCheck('Come on India, finish strong!').isAbusive, false);
  assert.equal(localCheck('You are a fucking idiot').isAbusive, true);
  assert.equal(localCheck('Go kill yourself').isAbusive, true);
});

test('MatchSubscriptions buffers live ball events during replay without duplicates', () => {
  const subs = new MatchSubscriptions();
  const sent = [];
  const client = {
    ws: {
      readyState: 1,
      send: (msg) => sent.push(JSON.parse(msg)),
    },
    matchId: 'demo',
    isReplaying: true,
    buffer: [],
    lastSentSeq: 2,
  };
  subs.subscribe('demo', client);

  subs.broadcast('demo', { type: 'ball', seq: 3 });
  subs.broadcast('demo', { type: 'ball', seq: 4 });

  // While replaying, events are buffered rather than sent out of order
  assert.equal(sent.length, 0);
  assert.equal(client.buffer.length, 2);

  // Switch off replay mode and verify deduplication
  client.isReplaying = false;
  client.lastSentSeq = 4;
  subs.broadcast('demo', { type: 'ball', seq: 4 }); // duplicate
  subs.broadcast('demo', { type: 'ball', seq: 5 }); // new
  assert.equal(sent.length, 1);
  assert.equal(sent[0].seq, 5);
});
