const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');
const WebSocket = require('ws');

const { connectDB, disconnectDB } = require('../src/config/db');
const Match = require('../src/models/Match');
const Ball = require('../src/models/Ball');
const { recordDelivery } = require('../src/services/scoringService');
const { attachWebSocketServer } = require('../src/websocket/websocketServer');
const { MatchSubscriptions } = require('../src/websocket/matchSubscriptions');
const { RedisPubSub } = require('../src/websocket/redisPubSub');

const REDIS_URL = (process.env.TEST_REDIS_URL || process.env.REDIS_URL || 'redis://127.0.0.1:6379').trim();
const UNIQUE_DB_NAME = `krikbuzz_g1_redis_test_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const TEST_DB_URI = process.env.TEST_MONGODB_URI || `mongodb://127.0.0.1:27017/${UNIQUE_DB_NAME}`;
const CHANNEL_PREFIX = `krikbuzz_g1_${Date.now()}`;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function createWsClient(url) {
  const ws = new WebSocket(url);
  const messages = [];
  ws.on('message', (raw) => {
    try {
      messages.push(JSON.parse(raw.toString()));
    } catch {
      // ignore
    }
  });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  return { ws, messages };
}

async function waitForBalls(client, count, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (client.messages.filter((m) => m.type === 'ball').length >= count) {
      return client.messages.filter((m) => m.type === 'ball');
    }
    await wait(25);
  }
  return client.messages.filter((m) => m.type === 'ball');
}

function makeMatchDoc(id, name) {
  return {
    _id: id,
    name,
    format: 'T20',
    venue: 'G1 Arena',
    status: 'live',
    maxOvers: 20,
    teamA: { name: 'Team A', shortName: 'TMA', score: 0, wickets: 0, legalBalls: 0 },
    teamB: { name: 'Team B', shortName: 'TMB', score: 0, wickets: 0, legalBalls: 0 },
    currentInnings: 1,
    battingTeam: 'teamA',
    score: 0,
    wickets: 0,
    legalBalls: 0,
    lastSeq: 0,
    simulatorStatus: 'stopped',
    roster: {
      teamA: Array.from({ length: 11 }, (_, i) => `A${i + 1}`),
      teamB: Array.from({ length: 11 }, (_, i) => `B${i + 1}`),
      bowlersA: ['AB1', 'AB2'],
      bowlersB: ['BB1', 'BB2'],
    },
    currentPlayers: { striker: 'A1', nonStriker: 'A2', bowler: 'BB1', nextBatterIndex: 2 },
  };
}

test('G1 resilience: unreachable Redis never crashes backend and local broadcast continues', async () => {
  const subs = new MatchSubscriptions();
  const deadPubSub = new RedisPubSub({
    redisUrl: 'redis://127.0.0.1:6399', // intentionally unused port
    channelPrefix: `${CHANNEL_PREFIX}_dead`,
  });
  subs.attachPubSub(deadPubSub);

  const ok = await deadPubSub.connect();
  assert.equal(ok, false, 'Unreachable Redis must return false instead of throwing');
  assert.equal(deadPubSub.isReady(), false);

  const received = [];
  subs.subscribe('m-local', {
    ws: { readyState: 1, send: (m) => received.push(JSON.parse(m)) },
    matchId: 'm-local',
    isReplaying: false,
    buffer: [],
    lastSentSeq: 0,
  });

  const sent = subs.broadcast('m-local', { type: 'ball', seq: 1, matchId: 'm-local' });
  assert.equal(sent, 1);
  assert.equal(received.length, 1);
  assert.equal(received[0].seq, 1);

  subs.detachPubSub();
  await deadPubSub.disconnect();
});

test('G1 cross-instance WebSocket broadcasting via real Redis Pub/Sub', async (t) => {
  // Probe real Redis first — never substitute an in-memory mock for this test
  const probe = new RedisPubSub({
    redisUrl: REDIS_URL,
    channelPrefix: `${CHANNEL_PREFIX}_probe`,
  });
  const redisAvailable = await probe.connect();
  await probe.disconnect();

  if (!redisAvailable) {
    t.skip(`Real Redis server not reachable at ${REDIS_URL}`);
    return;
  }

  const dbName = new URL(TEST_DB_URI).pathname.replace(/^\//, '');
  assert.notEqual(dbName, 'krikbuzz_live', 'Refusing to touch production DB');
  await connectDB(TEST_DB_URI);
  assert.equal(mongoose.connection.name, dbName);
  await mongoose.connection.dropDatabase();

  // Create two completely independent backend WS instances (A and B)
  const subsA = new MatchSubscriptions();
  const pubSubA = new RedisPubSub({ redisUrl: REDIS_URL, channelPrefix: CHANNEL_PREFIX });
  subsA.attachPubSub(pubSubA);
  const serverA = http.createServer();
  const wssA = attachWebSocketServer(serverA, { subscriptions: subsA });

  const subsB = new MatchSubscriptions();
  const pubSubB = new RedisPubSub({ redisUrl: REDIS_URL, channelPrefix: CHANNEL_PREFIX });
  subsB.attachPubSub(pubSubB);
  const serverB = http.createServer();
  const wssB = attachWebSocketServer(serverB, { subscriptions: subsB });

  let clients = [];
  try {
    const [okA, okB] = await Promise.all([pubSubA.connect(), pubSubB.connect()]);
    assert.equal(okA, true, 'Instance A must connect to real Redis');
    assert.equal(okB, true, 'Instance B must connect to real Redis');
    assert.notEqual(pubSubA.originId, pubSubB.originId);

    await Promise.all([
      new Promise((r) => serverA.listen(0, '127.0.0.1', r)),
      new Promise((r) => serverB.listen(0, '127.0.0.1', r)),
    ]);
    const urlA = `ws://127.0.0.1:${serverA.address().port}`;
    const urlB = `ws://127.0.0.1:${serverB.address().port}`;

    await Match.create([
      makeMatchDoc('g1-match-a', 'Match A'),
      makeMatchDoc('g1-match-b', 'Match B'),
    ]);

    const cA = await createWsClient(`${urlA}/ws?matchId=g1-match-a&since=0`);
    const cB = await createWsClient(`${urlB}/ws?matchId=g1-match-a&since=0`);
    const cBOtherMatch = await createWsClient(`${urlB}/ws?matchId=g1-match-b&since=0`);
    clients.push(cA, cB, cBOtherMatch);
    await wait(120);

    // 1. Publish ball seq=1 from Instance A -> clients on BOTH A and B must receive exactly once
    const d1 = await recordDelivery('g1-match-a', { runsOffBat: 4, extras: {} });
    subsA.broadcast('g1-match-a', d1.ballEvent);

    // 2. Publish ball seq=2 from Instance B -> clients on BOTH B and A must receive exactly once
    const d2 = await recordDelivery('g1-match-a', { runsOffBat: 6, extras: {} });
    subsB.broadcast('g1-match-a', d2.ballEvent);

    const [aBalls, bBalls] = await Promise.all([waitForBalls(cA, 2), waitForBalls(cB, 2)]);
    await wait(150); // verify no duplicate echoed balls arrive

    assert.deepEqual(aBalls.map((b) => b.seq), [1, 2], 'Instance A client must get [1, 2] once each');
    assert.deepEqual(bBalls.map((b) => b.seq), [1, 2], 'Instance B client must get [1, 2] once each');
    assert.equal(cBOtherMatch.messages.filter((m) => m.type === 'ball').length, 0, 'Match A must not leak to Match B');

    // 3. Reconnect with `since=1` on Instance B after Instance A persists & publishes seq=3,4
    cB.ws.close();
    await wait(80);
    const d3 = await recordDelivery('g1-match-a', { runsOffBat: 1, extras: {} });
    subsA.broadcast('g1-match-a', d3.ballEvent);
    const d4 = await recordDelivery('g1-match-a', { runsOffBat: 2, extras: {} });
    subsA.broadcast('g1-match-a', d4.ballEvent);

    const cBReconn = await createWsClient(`${urlB}/ws?matchId=g1-match-a&since=1`);
    clients.push(cBReconn);
    await wait(80);

    // Publish seq=5 live from Instance A while/after B reconnects
    const d5 = await recordDelivery('g1-match-a', { runsOffBat: 0, extras: {} });
    subsA.broadcast('g1-match-a', d5.ballEvent);

    const reconnBalls = await waitForBalls(cBReconn, 4);
    assert.deepEqual(
      reconnBalls.map((b) => b.seq),
      [2, 3, 4, 5],
      'Reconnecting client on Instance B must replay [2, 3, 4] then receive live [5] with no dupes/gaps'
    );

    // 4. Verify chat event also fans out cross-instance (A -> B)
    subsA.broadcast('g1-match-a', {
      type: 'chat',
      matchId: 'g1-match-a',
      message: { id: 'c1', text: 'Cross-instance hello!' },
    });
    await wait(200);
    assert.ok(
      cBReconn.messages.some((m) => m.type === 'chat' && m.message?.text === 'Cross-instance hello!'),
      'Chat event published on Instance A must reach Instance B client'
    );
    assert.ok(
      !cBOtherMatch.messages.some((m) => m.type === 'chat'),
      'Chat event for Match A must never reach Match B client'
    );
    assert.equal(await Ball.countDocuments({ matchId: 'g1-match-a' }), 5);
  } finally {
    for (const c of clients) {
      try { c.ws.close(); } catch {}
    }
    subsA.detachPubSub();
    subsB.detachPubSub();
    await Promise.all([pubSubA.disconnect(), pubSubB.disconnect()]);
    wssA.close();
    wssB.close();
    serverA.close();
    serverB.close();
    await wait(100);
    if (mongoose.connection.readyState === 1 && mongoose.connection.name === dbName && dbName !== 'krikbuzz_live') {
      await mongoose.connection.dropDatabase();
    }
    await disconnectDB();
  }
});
