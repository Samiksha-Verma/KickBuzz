const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');
const WebSocket = require('ws');

const { connectDB, disconnectDB } = require('../src/config/db');
const { createApp } = require('../src/app');
const { attachWebSocketServer } = require('../src/websocket/websocketServer');
const { seedDatabase } = require('../src/seed/seed');
const Match = require('../src/models/Match');
const Ball = require('../src/models/Ball');
const Commentary = require('../src/models/Commentary');
const Prediction = require('../src/models/Prediction');
const { recordDelivery } = require('../src/services/scoringService');
const { submitPrediction, settleOver } = require('../src/services/predictionService');
const { simulatorService, DEMO_MATCH_ID, DEMO_INTERVAL_MS } = require('../src/services/simulatorService');
const { schedulerService } = require('../src/services/schedulerService');

const UNIQUE_DB_NAME = `krikbuzz_demo_cycle_test_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const TEST_DB_URI = process.env.TEST_MONGODB_URI || `mongodb://127.0.0.1:27017/${UNIQUE_DB_NAME}`;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(fn, timeoutMs = 15000, stepMs = 50) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return true;
    await wait(stepMs);
  }
  return false;
}

test('Always-live demo match: auto-init, 3s cadence, multi-cycle monotonic seq, WS boundary replay, restart recovery, and admin protection', async (t) => {
  const dbName = new URL(TEST_DB_URI).pathname.replace(/^\//, '');
  assert.notEqual(dbName, 'krikbuzz_live', 'Refusing to run destructive test on production DB');

  try {
    await connectDB(TEST_DB_URI);
  } catch (err) {
    t.skip(`MongoDB not reachable at ${TEST_DB_URI}: ${err.message}`);
    return;
  }

  assert.equal(mongoose.connection.name, dbName);
  await mongoose.connection.dropDatabase();

  const origCycleDelay = simulatorService.cycleDelayMs;
  const app = createApp();
  const server = http.createServer(app);
  const wss = attachWebSocketServer(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsBase = `ws://127.0.0.1:${port}`;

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
    // ------------------------------------------------------------------
    // A. Initialization & idempotency (missing demo -> created once -> 1 loop)
    // ------------------------------------------------------------------
    const initResults = await Promise.all([
      simulatorService.ensureDemoRunning(),
      simulatorService.ensureDemoRunning(),
      simulatorService.ensureDemoRunning(),
    ]);
    assert.equal(await Match.countDocuments({ _id: DEMO_MATCH_ID }), 1);
    const freshStarts = initResults.filter((r) => r.alreadyRunning === false);
    const alreadyStarts = initResults.filter((r) => r.alreadyRunning === true);
    assert.equal(freshStarts.length, 1, 'Exactly one initialization call may start the loop');
    assert.equal(alreadyStarts.length, 2, 'Concurrent init calls must return alreadyRunning');
    assert.equal(simulatorService.isRunning(DEMO_MATCH_ID), true);
    assert.equal(simulatorService.getActiveMatchIds().filter((id) => id === DEMO_MATCH_ID).length, 1);

    // B. Verify default 3000ms cadence
    const demoAfterInit = await Match.findById(DEMO_MATCH_ID).lean();
    assert.equal(demoAfterInit.simulatorIntervalMs, DEMO_INTERVAL_MS);
    assert.equal(demoAfterInit.autoStart, true);
    assert.equal(demoAfterInit.autoResetOnComplete, true);
    assert.equal(demoAfterInit.currentCycle, 1);
    assert.equal(simulatorService.loops.get(DEMO_MATCH_ID).intervalMs, 3000);

    // Re-running seedDatabase must not duplicate demo
    await seedDatabase({ silent: true });
    assert.equal(await Match.countDocuments({ _id: DEMO_MATCH_ID }), 1);

    // Login as seeded admin & sign up a fan
    const adminLogin = await apiReq('POST', '/api/auth/login', {
      body: { email: process.env.ADMIN_EMAIL || 'admin@krikbuzz.live', password: process.env.ADMIN_PASSWORD || 'Admin@12345' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.json.token;

    const fanSignup = await apiReq('POST', '/api/auth/signup', {
      body: { email: 'demofan@example.com', password: 'password123', name: 'Demo Fan' },
    });
    assert.equal(fanSignup.status, 201);
    const fanUserId = fanSignup.json.user.id;

    // ------------------------------------------------------------------
    // E. Admin protection for mandatory `demo` match
    // ------------------------------------------------------------------
    const stopAttempt = await apiReq('POST', '/api/matches/demo/simulate', {
      token: adminToken,
      body: { action: 'stop' },
    });
    assert.equal(stopAttempt.status, 403);

    const pauseAttempt = await apiReq('POST', '/api/matches/demo/simulate', {
      token: adminToken,
      body: { action: 'pause' },
    });
    assert.equal(pauseAttempt.status, 403);

    const delAttempt = await apiReq('DELETE', '/api/admin/matches/demo', { token: adminToken });
    assert.equal(delAttempt.status, 403);

    const patchComplete = await apiReq('PATCH', '/api/admin/matches/demo', {
      token: adminToken,
      body: { status: 'completed' },
    });
    assert.equal(patchComplete.status, 403);

    const patchDisableLoop = await apiReq('PATCH', '/api/admin/matches/demo', {
      token: adminToken,
      body: { autoResetOnComplete: false },
    });
    assert.equal(patchDisableLoop.status, 403);

    assert.equal(simulatorService.isRunning(DEMO_MATCH_ID), true);

    // ------------------------------------------------------------------
    // Simulate backend restart from completed/stopped state
    // ------------------------------------------------------------------
    simulatorService.stopAll();
    assert.equal(simulatorService.isRunning(DEMO_MATCH_ID), false);

    // Set maxOvers=1 so 3 full consecutive cycles complete quickly in this test
    await Match.findByIdAndUpdate(DEMO_MATCH_ID, {
      $set: {
        status: 'completed',
        simulatorStatus: 'stopped',
        maxOvers: 1,
        currentInnings: 2,
        battingTeam: 'teamB',
        score: 12,
        wickets: 2,
        legalBalls: 6,
        teamA: { name: 'India', shortName: 'IND', score: 11, wickets: 1, legalBalls: 6 },
        teamB: { name: 'Australia', shortName: 'AUS', score: 12, wickets: 2, legalBalls: 6 },
        resultText: 'Australia won by 8 wickets',
      },
    });
    const lastSeqBeforeRestart = (await Match.findById(DEMO_MATCH_ID).lean()).lastSeq;

    // Also test recovery from 'stopped' and 'paused' & 'upcoming'
    await simulatorService.ensureDemoRunning({ intervalMs: 500 });
    const afterRestart = await Match.findById(DEMO_MATCH_ID).lean();
    assert.equal(simulatorService.isRunning(DEMO_MATCH_ID), true);
    assert.equal(afterRestart.status, 'live');
    assert.equal(afterRestart.currentCycle, 2, 'Completed demo must advance to next cycle on restart');
    assert.ok(afterRestart.lastSeq >= lastSeqBeforeRestart, 'lastSeq must never decrease on restart cycle');
    assert.equal(afterRestart.completedCycles.length, 1);

    // Wait for cycle 2 to settle past opening balls, then stopAll & verify paused recovery
    await waitUntil(async () => (await Match.findById(DEMO_MATCH_ID).lean()).legalBalls >= 1, 5000);
    simulatorService.stopAll();
    await Match.findByIdAndUpdate(DEMO_MATCH_ID, { $set: { simulatorStatus: 'paused' } });
    await simulatorService.ensureDemoRunning({ intervalMs: 500 });
    assert.equal(simulatorService.isRunning(DEMO_MATCH_ID), true);

    // ------------------------------------------------------------------
    // C & D. Consecutive auto-cycles + history preservation + monotonic seq + WS
    // ------------------------------------------------------------------
    simulatorService.cycleDelayMs = 150;

    // Open a connected WS client watching `demo` continuously across cycles
    const connectedEvents = [];
    const connectedBalls = [];
    const connectedCycleStates = [];
    const wsConnected = new WebSocket(`${wsBase}/ws?matchId=demo&since=0`);
    wsConnected.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      connectedEvents.push(msg);
      if (msg.type === 'ball') connectedBalls.push(msg);
      if (msg.type === 'match_state' && msg.match?.currentCycle) {
        connectedCycleStates.push({ cycle: msg.match.currentCycle, lastSeq: msg.match.lastSeq });
      }
    });

    // Also open an isolated WS client on another ordinary match
    const ordinaryCreate = await apiReq('POST', '/api/admin/matches', {
      token: adminToken,
      body: {
        id: 'other-match',
        teamAName: 'Team One',
        teamBName: 'Team Two',
        format: 'T20',
        maxOvers: 1,
        autoStart: false,
      },
    });
    assert.equal(ordinaryCreate.status, 201);

    const otherMatchEvents = [];
    const wsOther = new WebSocket(`${wsBase}/ws?matchId=other-match&since=0`);
    wsOther.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'ball') otherMatchEvents.push(msg);
    });

    // Wait for `demo` to naturally complete Cycle 2 AND Cycle 3 and enter Cycle 4
    const reachedCycle4 = await waitUntil(async () => {
      const m = await Match.findById(DEMO_MATCH_ID).lean();
      return (m?.currentCycle || 1) >= 4 && (m?.legalBalls || 0) >= 1;
    }, 30_000, 100);
    assert.equal(reachedCycle4, true, 'demo must automatically progress through multiple consecutive cycles');

    // Allow async commentary writes to settle
    await wait(600);

    // Stop demo loop cleanly via internal stopAll for consistent snapshot assertions
    simulatorService.stopAll();
    await wait(150);

    const demoFinal = await Match.findById(DEMO_MATCH_ID).lean();
    assert.ok(demoFinal.currentCycle >= 4);
    assert.ok(demoFinal.completedCycles.length >= 3);

    // Every single persisted ball across ALL cycles remains in MongoDB with strictly increasing unique seq
    const allBalls = await Ball.find({ matchId: DEMO_MATCH_ID }).sort({ seq: 1 }).lean();
    assert.ok(allBalls.length >= 20, `Expected balls preserved across cycles, got ${allBalls.length}`);
    for (let i = 0; i < allBalls.length; i += 1) {
      assert.equal(allBalls[i].seq, i + 1, `Sequence must be strictly contiguous at index ${i}`);
    }
    const distinctCycles = new Set(allBalls.map((b) => b.cycle || 1));
    assert.ok(distinctCycles.has(2) && distinctCycles.has(3), 'Balls must carry distinct cycle numbers across cycles');

    // Every persisted ball has exactly 1 commentary (none deleted across resets)
    const commCount = await Commentary.countDocuments({ matchId: DEMO_MATCH_ID });
    assert.equal(commCount, allBalls.length, 'Every historical ball must retain its commentary');

    // Connected WS client received every single ball with ZERO gaps or duplicates across cycle boundaries!
    const connSeqs = connectedBalls.map((b) => b.seq);
    assert.equal(new Set(connSeqs).size, connSeqs.length, 'Connected WS client must receive no duplicate seq');
    for (let i = 1; i < connSeqs.length; i += 1) {
      assert.equal(connSeqs[i], connSeqs[i - 1] + 1, 'Connected WS client must have no gaps across cycle reset');
    }
    assert.ok(
      connSeqs[connSeqs.length - 1] >= allBalls[allBalls.length - 1].seq - 1,
      'Connected WS client must keep receiving balls after cycle transitions'
    );
    assert.ok(
      connectedCycleStates.some((s) => s.cycle === 3) && connectedCycleStates.some((s) => s.cycle === 4),
      'Connected WS client must receive cycle transition match_state events'
    );

    // Match isolation: ordinary match WS client got ZERO demo balls
    assert.equal(otherMatchEvents.length, 0, 'demo balls must never leak to another match WS channel');

    // Disconnected client reconnecting across a cycle boundary (since = mid Cycle 2 seq)
    const cycle2Ball = allBalls.find((b) => b.cycle === 2);
    assert.ok(cycle2Ball, 'Cycle 2 must have balls');
    const replaySince = cycle2Ball.seq;
    const expectedMissed = allBalls.filter((b) => b.seq > replaySince).map((b) => b.seq);

    const replayedSeqs = [];
    const wsReconnect = new WebSocket(`${wsBase}/ws?matchId=demo&since=${replaySince}`);
    await new Promise((resolve) => {
      const done = setTimeout(resolve, 1200);
      wsReconnect.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'ball') {
          replayedSeqs.push(msg.seq);
          if (replayedSeqs.length >= expectedMissed.length) {
            clearTimeout(done);
            resolve();
          }
        }
      });
    });
    assert.deepEqual(replayedSeqs, expectedMissed, 'Reconnect across cycle boundary must replay every missed ball in strict ascending order');

    wsConnected.close();
    wsOther.close();
    wsReconnect.close();

    // ------------------------------------------------------------------
    // Predictions scoped per cycle (Cycle 1 prediction does not block Cycle 2)
    // ------------------------------------------------------------------
    await Match.findByIdAndUpdate('other-match', { $set: { status: 'live', currentCycle: 1, legalBalls: 0, currentInnings: 1 } });
    const p1 = await submitPrediction({ matchId: 'other-match', userId: fanUserId, innings: 1, over: 0, bucket: '0-5' });
    assert.equal(p1.cycle, 1);
    await assert.rejects(
      () => submitPrediction({ matchId: 'other-match', userId: fanUserId, innings: 1, over: 0, bucket: '6-10' }),
      /already submitted/i
    );
    for (let i = 0; i < 6; i += 1) {
      await recordDelivery('other-match', { runsOffBat: 1, extras: {} });
    }
    const settled1 = await settleOver('other-match', 1, 0, 1);
    assert.equal(settled1.settledCount, 1);
    await simulatorService.reset('other-match', { preserveHistory: true });
    const p2 = await submitPrediction({ matchId: 'other-match', userId: fanUserId, innings: 1, over: 0, bucket: '6-10' });
    assert.equal(p2.cycle, 2);
    assert.equal(await Prediction.countDocuments({ matchId: 'other-match' }), 2);

    // ------------------------------------------------------------------
    // Ordinary admin match Start / Pause / Stop / Manual Reset / Delete still work
    // ------------------------------------------------------------------
    const oStart = await apiReq('POST', '/api/matches/other-match/simulate', {
      token: adminToken,
      body: { action: 'start', intervalMs: 500 },
    });
    assert.equal(oStart.status, 200);
    const oPause = await apiReq('POST', '/api/matches/other-match/simulate', {
      token: adminToken,
      body: { action: 'pause' },
    });
    assert.equal(oPause.status, 200);
    assert.equal(oPause.json.simulatorStatus, 'paused');
    const oStop = await apiReq('POST', '/api/matches/other-match/simulate', {
      token: adminToken,
      body: { action: 'stop' },
    });
    assert.equal(oStop.status, 200);
    const oReset = await apiReq('POST', '/api/matches/other-match/simulate', {
      token: adminToken,
      body: { action: 'reset' },
    });
    assert.equal(oReset.status, 200);
    assert.equal(oReset.json.match.lastSeq, 0);

    // Reconnecting with stale since > highWaterSeq on a manually reset ordinary match sends cursorReset: true
    const staleWsMsg = await new Promise((resolve) => {
      const w = new WebSocket(`${wsBase}/ws?matchId=other-match&since=99`);
      w.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'connected') {
          w.close();
          resolve(msg);
        }
      });
    });
    assert.equal(staleWsMsg.cursorReset, true);
    assert.equal(staleWsMsg.highWaterSeq, 0);

    const oDel = await apiReq('DELETE', '/api/admin/matches/other-match', { token: adminToken });
    assert.equal(oDel.status, 200);
    assert.equal(oDel.json.deleted, true);

    // Scheduler self-heal recovers stopped demo without duplicating loops
    assert.equal(simulatorService.isRunning(DEMO_MATCH_ID), false);
    await schedulerService.checkScheduledMatches();
    assert.equal(simulatorService.isRunning(DEMO_MATCH_ID), true);
    assert.equal(simulatorService.getActiveMatchIds().filter((id) => id === DEMO_MATCH_ID).length, 1);
  } finally {
    simulatorService.cycleDelayMs = origCycleDelay;
    schedulerService.stop();
    simulatorService.stopAll();
    wss.close();
    server.close();
    await wait(150);
    if (mongoose.connection.name === dbName && dbName !== 'krikbuzz_live') {
      await mongoose.connection.dropDatabase();
    }
    await disconnectDB();
  }
});
