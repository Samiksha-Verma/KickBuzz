const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');
const WebSocket = require('ws');

const { connectDB, disconnectDB } = require('../src/config/db');
const { createApp } = require('../src/app');
const { attachWebSocketServer } = require('../src/websocket/websocketServer');
const { seedDatabase } = require('../src/seed/seed');
const { recordDelivery } = require('../src/services/scoringService');
const { settleOver } = require('../src/services/predictionService');
const { simulatorService } = require('../src/services/simulatorService');
const { schedulerService } = require('../src/services/schedulerService');
const { chatRateLimiter } = require('../src/middleware/rateLimiter');
const { getOrGenerateInningsSummary } = require('../src/services/summaryService');
const Match = require('../src/models/Match');
const env = require('../src/config/env');

const TEST_DB_URI = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/krikbuzz_live_test';

async function waitForWsMessages(ws, count, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const msgs = [];
    const timer = setTimeout(() => {
      resolve(msgs);
    }, timeoutMs);
    ws.on('message', (data) => {
      try {
        const parsed = JSON.parse(data.toString());
        msgs.push(parsed);
        if (msgs.filter((m) => m.type === 'ball').length >= count) {
          clearTimeout(timer);
          resolve(msgs);
        }
      } catch (err) {
        clearTimeout(timer);
        reject(err);
      }
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

test('Full Krikbuzz Live end-to-end API, DB, Scoring, WS, Prediction, Chat & AI suite', async (t) => {
  try {
    await connectDB(TEST_DB_URI);
  } catch (err) {
    t.skip(`MongoDB not reachable at ${TEST_DB_URI}: ${err.message}`);
    return;
  }

  await mongoose.connection.dropDatabase();
  await seedDatabase({ silent: true });
  chatRateLimiter.reset();

  const app = createApp();
  const server = http.createServer(app);
  const wss = attachWebSocketServer(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsBase = `ws://127.0.0.1:${port}`;

  const req = async (method, path, { body, token } = {}) => {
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
    // 1. Health endpoint
    const health = await req('GET', '/api/health');
    assert.equal(health.status, 200);
    assert.deepEqual(health.json, { status: 'ok' });

    // 2. Public signup forces 'fan' role even if client passes role: 'admin'
    const fanSignup = await req('POST', '/api/auth/signup', {
      body: {
        email: 'fan1@example.com',
        password: 'password123',
        name: 'Fan One',
        role: 'admin',
      },
    });
    assert.equal(fanSignup.status, 201);
    assert.ok(fanSignup.json.token);
    assert.equal(fanSignup.json.user.role, 'fan');
    assert.equal(fanSignup.json.user.passwordHash, undefined);
    const fanToken = fanSignup.json.token;

    // Second fan for leaderboard test
    const fan2Signup = await req('POST', '/api/auth/signup', {
      body: { email: 'fan2@example.com', password: 'password123', name: 'Fan Two' },
    });
    assert.equal(fan2Signup.status, 201);
    const fan2Token = fan2Signup.json.token;

    // Duplicate email rejected
    const dupSignup = await req('POST', '/api/auth/signup', {
      body: { email: 'fan1@example.com', password: 'password123', name: 'Dup' },
    });
    assert.equal(dupSignup.status, 409);

    // Login fan
    const fanLogin = await req('POST', '/api/auth/login', {
      body: { email: 'fan1@example.com', password: 'password123' },
    });
    assert.equal(fanLogin.status, 200);
    assert.ok(fanLogin.json.token);
    assert.equal(fanLogin.json.user.passwordHash, undefined);

    // Login seeded admin
    const adminLogin = await req('POST', '/api/auth/login', {
      body: { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD },
    });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.json.user.role, 'admin');
    const adminToken = adminLogin.json.token;

    // 3. RBAC on Admin-only simulator endpoint
    const noAuthSim = await req('POST', '/api/matches/demo/simulate', { body: { action: 'start' } });
    assert.equal(noAuthSim.status, 401);
    const fanSim = await req('POST', '/api/matches/demo/simulate', {
      token: fanToken,
      body: { action: 'start' },
    });
    assert.equal(fanSim.status, 403);

    // 4. Match list includes exact 'demo' match
    const matchesRes = await req('GET', '/api/matches');
    assert.equal(matchesRes.status, 200);
    assert.ok(matchesRes.json.matches.some((m) => m.id === 'demo'));

    // 5. Prediction submission BEFORE over 0 starts
    const pred1 = await req('POST', '/api/matches/demo/predictions', {
      token: fanToken,
      body: { innings: 1, over: 0, bucket: '6-10' },
    });
    assert.equal(pred1.status, 201);

    const pred2 = await req('POST', '/api/matches/demo/predictions', {
      token: fan2Token,
      body: { innings: 1, over: 0, bucket: '0-5' },
    });
    assert.equal(pred2.status, 201);

    // Duplicate prediction rejected (409)
    const dupPred = await req('POST', '/api/matches/demo/predictions', {
      token: fanToken,
      body: { innings: 1, over: 0, bucket: '11+' },
    });
    assert.equal(dupPred.status, 409);

    // Invalid bucket rejected (400)
    const badBucket = await req('POST', '/api/matches/demo/predictions', {
      token: fanToken,
      body: { innings: 1, over: 1, bucket: 'invalid' },
    });
    assert.equal(badBucket.status, 400);

    // 6. Scoring rules: over 0 with wide, no-ball, leg-bye, bye, 4, 2, 1, 0 = 6 legal balls, total runs = 10 ('6-10')
    await recordDelivery('demo', { runsOffBat: 0, extras: { wide: 1 } }); // illegal: 1 run, 0 legal
    await recordDelivery('demo', { runsOffBat: 1, extras: { noBall: 1 } }); // illegal: 2 runs, 0 legal
    await recordDelivery('demo', { runsOffBat: 0, extras: { legBye: 1 } }); // legal #1: 1 run
    await recordDelivery('demo', { runsOffBat: 0, extras: { bye: 1 } }); // legal #2: 1 run
    await recordDelivery('demo', { runsOffBat: 4, extras: {} }); // legal #3: 4 runs
    await recordDelivery('demo', { runsOffBat: 0, extras: {}, wicket: { isWicket: true, kind: 'bowled' } }); // legal #4: 0 runs, W
    await recordDelivery('demo', { runsOffBat: 1, extras: {} }); // legal #5: 1 run
    const finalOver0 = await recordDelivery('demo', { runsOffBat: 0, extras: {} }); // legal #6: 0 runs

    // Total runs: 1 + 2 + 1 + 1 + 4 + 0 + 1 + 0 = 10 ('6-10'), legalBalls = 6, wickets = 1, seq = 8
    assert.equal(finalOver0.matchSnapshot.score, 10);
    assert.equal(finalOver0.matchSnapshot.legalBalls, 6);
    assert.equal(finalOver0.matchSnapshot.wickets, 1);
    assert.equal(finalOver0.ballEvent.seq, 8);
    assert.equal(finalOver0.completedOver, 0);

    // Late prediction for already started/completed over 0 is rejected (409)
    const latePred = await req('POST', '/api/matches/demo/predictions', {
      token: fanToken,
      body: { innings: 1, over: 0, bucket: '6-10' },
    });
    assert.equal(latePred.status, 409);

    // 7. Settlement idempotency + leaderboard aggregation
    const settle1 = await settleOver('demo', 1, 0);
    assert.equal(settle1.actualRuns, 10);
    assert.equal(settle1.actualBucket, '6-10');
    assert.equal(settle1.settledCount, 2);

    // Re-running settlement must NOT double-award points
    const settle2 = await settleOver('demo', 1, 0);
    assert.equal(settle2.settledCount, 0);

    const board = await req('GET', '/api/matches/demo/leaderboard');
    assert.equal(board.status, 200);
    assert.equal(board.json.leaderboard.length, 2);
    assert.equal(board.json.leaderboard[0].name, 'Fan One');
    assert.equal(board.json.leaderboard[0].totalPoints, 10); // exact
    assert.equal(board.json.leaderboard[1].name, 'Fan Two');
    assert.equal(board.json.leaderboard[1].totalPoints, 3); // adjacent

    // 8. Ball history replay via ?since=
    const ballsRes = await req('GET', '/api/matches/demo/balls?since=5');
    assert.equal(ballsRes.status, 200);
    assert.deepEqual(
      ballsRes.json.balls.map((b) => b.seq),
      [6, 7, 8]
    );

    // 9. WebSocket replay & gap-free ordering
    const ws = new WebSocket(`${wsBase}/ws?matchId=demo&since=4`);
    const replayed = await waitForWsMessages(ws, 4, 3000);
    const ballSeqs = replayed.filter((m) => m.type === 'ball').map((m) => m.seq);
    assert.deepEqual(ballSeqs, [5, 6, 7, 8]);
    ws.close();

    // 10. Chat moderation HTTP 422 (NOT persisted) + 5/10s rate limit HTTP 429
    const abusive = await req('POST', '/api/matches/demo/chat', {
      token: fanToken,
      body: { text: 'You are a fucking idiot' },
    });
    assert.equal(abusive.status, 422);

    const historyAfterAbuse = await req('GET', '/api/matches/demo/chat');
    assert.equal(historyAfterAbuse.json.messages.length, 0);

    for (let i = 1; i <= 5; i += 1) {
      const ok = await req('POST', '/api/matches/demo/chat', {
        token: fanToken,
        body: { text: `Great shot number ${i}!` },
      });
      // Wait — note: the 422 request above consumed 1 slot in the sliding window!
      if (i <= 4) {
        assert.equal(ok.status, 201);
      } else {
        assert.equal(ok.status, 429);
      }
    }

    // 11. Strict data-grounded Ask the Match assistant
    const askScore = await req('POST', '/api/matches/demo/ask', {
      token: fanToken,
      body: { question: 'What is the current score?' },
    });
    assert.equal(askScore.status, 200);
    assert.match(askScore.json.answer, /10\/1/);
    assert.match(askScore.json.answer, /1\.0/);

    const askRate = await req('POST', '/api/matches/demo/ask', {
      token: fanToken,
      body: { question: 'What is the current run rate?' },
    });
    assert.equal(askRate.status, 200);
    assert.match(askRate.json.answer, /10\.00/);

    const askUnknown = await req('POST', '/api/matches/demo/ask', {
      token: fanToken,
      body: { question: 'What is Donald Bradman career batting average in 1948?' },
    });
    assert.equal(askUnknown.status, 200);
    assert.match(askUnknown.json.answer.toLowerCase(), /not currently available/);

    // 12. Innings summary always returns EXACTLY 3 evidence-based highlights
    const summary = await getOrGenerateInningsSummary('demo', 1, { force: true });
    assert.equal(summary.highlights.length, 3);

    // 13. Admin simulator start/stop works and generates live balls over WS
    const startSim = await req('POST', '/api/matches/demo/simulate', {
      token: adminToken,
      body: { action: 'start', intervalMs: 600 },
    });
    assert.equal(startSim.status, 200);
    assert.equal(startSim.json.simulatorStatus, 'running');

    const dupStart = await req('POST', '/api/matches/demo/simulate', {
      token: adminToken,
      body: { action: 'start' },
    });
    assert.equal(dupStart.json.alreadyRunning, true);

    await new Promise((r) => setTimeout(r, 900));
    // Mandatory always-live demo match must reject admin stop (403)
    const stopSim = await req('POST', '/api/matches/demo/simulate', {
      token: adminToken,
      body: { action: 'stop' },
    });
    assert.equal(stopSim.status, 403);
    simulatorService.stopAll();

    const afterBalls = await req('GET', '/api/matches/demo/balls?since=8');
    assert.ok(afterBalls.json.balls.length >= 1, 'Simulator should persist at least one new ball');

    // 14. Match Summary refresh & Innings 1 vs Innings 2
    const inn1Sum = await req('POST', '/api/matches/demo/summary', { token: fanToken, body: { innings: 1 } });
    assert.equal(inn1Sum.status, 200);
    assert.equal(inn1Sum.json.summary.innings, 1);
    assert.equal(inn1Sum.json.summary.highlights.length, 3);
    const inn2Sum = await req('POST', '/api/matches/demo/summary', { token: fanToken, body: { innings: 2 } });
    assert.equal(inn2Sum.status, 200);
    assert.equal(inn2Sum.json.summary.innings, 2);
    assert.equal(inn2Sum.json.summary.highlights.length, 3);

    // 15. Starting simulator on a COMPLETED ordinary match is rejected (400) so completed matches stay finished
    await Match.create({
      _id: 'completed-ordinary-test',
      name: 'Completed Ordinary',
      format: 'T20',
      venue: 'Test Ground',
      status: 'completed',
      maxOvers: 20,
      teamA: { name: 'Alpha', shortName: 'ALP', score: 150, wickets: 5, legalBalls: 120 },
      teamB: { name: 'Beta', shortName: 'BET', score: 140, wickets: 8, legalBalls: 120 },
      currentInnings: 2,
      battingTeam: 'teamB',
      score: 140,
      wickets: 8,
      legalBalls: 120,
      lastSeq: 240,
      simulatorStatus: 'stopped',
    });
    const restartCompleted = await req('POST', '/api/matches/completed-ordinary-test/simulate', {
      token: adminToken,
      body: { action: 'start' },
    });
    assert.equal(restartCompleted.status, 400);

    // 16. Scheduled upcoming match auto-starts via schedulerService when scheduledAt <= now
    const createSched = await req('POST', '/api/admin/matches', {
      token: adminToken,
      body: {
        id: 'sched-test',
        teamAName: 'CSK',
        teamBName: 'RCB',
        format: 'T20',
        venue: 'Chinnaswamy',
        status: 'upcoming',
        scheduledAt: new Date(Date.now() - 1000).toISOString(),
        autoStart: true,
      },
    });
    assert.equal(createSched.status, 201);
    assert.equal(createSched.json.match.status, 'upcoming');

    await schedulerService.checkScheduledMatches();
    assert.equal(simulatorService.isRunning('sched-test'), true);
    const schedAfter = await Match.findById('sched-test').lean();
    assert.equal(schedAfter.status, 'live');

    // 17. GET /api/matches strictly puts LIVE matches ('demo' and 'sched-test') BEFORE completed matches
    const listSorted = await req('GET', '/api/matches');
    assert.equal(listSorted.json.matches[0].id, 'demo');
    assert.equal(listSorted.json.matches[0].status, 'live');
    const schedIdx = listSorted.json.matches.findIndex((m) => m.id === 'sched-test');
    const completedIdx = listSorted.json.matches.findIndex((m) => m.id === 'completed-ordinary-test');
    assert.ok(schedIdx >= 0 && listSorted.json.matches[schedIdx].status === 'live');
    assert.ok(completedIdx > schedIdx, 'LIVE matches must be ordered before completed matches');

    // 18. Admin DELETE /api/admin/matches/:id stops simulator and removes match
    const fanDel = await req('DELETE', '/api/admin/matches/sched-test', { token: fanToken });
    assert.equal(fanDel.status, 403);
    const delRes = await req('DELETE', '/api/admin/matches/sched-test', { token: adminToken });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json.deleted, true);
    assert.equal(simulatorService.isRunning('sched-test'), false);
    const checkDeleted = await Match.findById('sched-test').lean();
    assert.equal(checkDeleted, null);
    // 19. Empty-roster match transitions cleanly from Innings 1 (20.0) -> Innings 2 (0.0) without crashing!
    const emptyRosterMatch = await Match.create({
      _id: 'empty-roster-test',
      name: 'Team X vs Team Y',
      format: 'T20',
      venue: 'Test Ground',
      status: 'live',
      maxOvers: 1, // 6 legal balls per innings
      teamA: { name: 'Team X', shortName: 'TMX', score: 0, wickets: 0, legalBalls: 0 },
      teamB: { name: 'Team Y', shortName: 'TMY', score: 0, wickets: 0, legalBalls: 0 },
      currentInnings: 1,
      battingTeam: 'teamA',
      score: 0,
      wickets: 0,
      legalBalls: 0,
      lastSeq: 0,
      roster: { teamA: [], teamB: [], bowlersA: [], bowlersB: [] },
      currentPlayers: { striker: '', nonStriker: '', bowler: '', nextBatterIndex: 2 },
    });
    for (let i = 0; i < 6; i += 1) {
      await recordDelivery(emptyRosterMatch._id, { runsOffBat: 1, extras: {} });
    }
    const afterInn1 = await Match.findById('empty-roster-test').lean();
    assert.equal(afterInn1.currentInnings, 2);
    assert.equal(afterInn1.battingTeam, 'teamB');
    assert.equal(afterInn1.target, 7);
    assert.ok(afterInn1.currentPlayers.striker, 'Innings 2 striker must be non-empty');
    assert.ok(afterInn1.currentPlayers.nonStriker, 'Innings 2 nonStriker must be non-empty');
    assert.ok(afterInn1.currentPlayers.bowler, 'Innings 2 bowler must be non-empty');

    // Finish innings 2 by chasing target
    await recordDelivery(emptyRosterMatch._id, { runsOffBat: 6, extras: {} });
    await recordDelivery(emptyRosterMatch._id, { runsOffBat: 1, extras: {} });
    const afterInn2 = await Match.findById('empty-roster-test').lean();
    assert.equal(afterInn2.status, 'completed');
    assert.ok(afterInn2.resultText, 'Completed match must have resultText');
  } finally {
    schedulerService.stop();
    simulatorService.stopAll();
    wss.close();
    server.close();
    await new Promise((r) => setTimeout(r, 150));
    await mongoose.connection.dropDatabase();
    await disconnectDB();
  }
});
