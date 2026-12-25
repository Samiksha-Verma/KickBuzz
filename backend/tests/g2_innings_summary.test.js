const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');
const WebSocket = require('ws');

const { connectDB, disconnectDB } = require('../src/config/db');
const { createApp } = require('../src/app');
const { attachWebSocketServer } = require('../src/websocket/websocketServer');
const Match = require('../src/models/Match');
const Ball = require('../src/models/Ball');
const InningsSummary = require('../src/models/InningsSummary');
const { recordDelivery } = require('../src/services/scoringService');
const { simulatorService } = require('../src/services/simulatorService');
const {
  getInningsSummary,
  getOrGenerateInningsSummary,
  passesNumericGrounding,
} = require('../src/services/summaryService');
const gemini = require('../src/services/geminiService');

const UNIQUE_DB_NAME = `krikbuzz_g2_test_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const TEST_DB_URI = process.env.TEST_MONGODB_URI || `mongodb://127.0.0.1:27017/${UNIQUE_DB_NAME}`;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(fn, timeoutMs = 6000, stepMs = 40) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return true;
    await wait(stepMs);
  }
  return false;
}

function makeMatchDoc(id, overrides = {}) {
  return {
    _id: id,
    name: `Team A vs Team B (${id})`,
    format: 'T20',
    venue: 'G2 Test Ground',
    status: 'live',
    maxOvers: 1,
    currentCycle: 1,
    completedCycles: [],
    teamA: { name: 'Alpha', shortName: 'ALP', score: 0, wickets: 0, legalBalls: 0 },
    teamB: { name: 'Beta', shortName: 'BET', score: 0, wickets: 0, legalBalls: 0 },
    currentInnings: 1,
    battingTeam: 'teamA',
    score: 0,
    wickets: 0,
    legalBalls: 0,
    target: null,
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
    battingStats: [],
    bowlingStats: [],
    fallOfWickets: [],
    ...overrides,
  };
}

test('G2 numeric grounding helper rejects hallucinated stats and allows grounded ones', () => {
  const data = {
    summaryText: 'Alpha scored 24/2 in 1.0 overs (run rate 24.00) during Innings 1.',
    highlights: [{ title: 'ALP Batter 1 · 18* (4)', text: '2 fours, 1 six in Innings 1.' }],
    stats: { totalRuns: 24, totalWickets: 2, overs: '1.0', runRate: '24.00' },
  };
  assert.equal(
    passesNumericGrounding('Alpha posted 24/2 in 1.0 overs at 24.00, led by ALP Batter 1 with 18 off 4.', data),
    true
  );
  assert.equal(
    passesNumericGrounding('Alpha stormed to 185/4 in 1.0 overs thanks to a 50-run stand.', data),
    false
  );
  assert.equal(
    passesNumericGrounding('Alpha scored 24/2 with an economy of 9.75.', data),
    false
  );
});

test('G2 full innings summary lifecycle, accuracy, grounding, isolation, idempotency, GET read-only, and WS delivery', async (t) => {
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

  const origIsConfigured = gemini.isConfigured;
  const origGenerateText = gemini.generateText;
  gemini.isConfigured = () => false;

  const app = createApp();
  const server = http.createServer(app);
  const wss = attachWebSocketServer(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsBase = `ws://127.0.0.1:${port}`;

  const wsClients = [];
  try {
    // 1. GET on upcoming match with 0 balls must NOT write to MongoDB or call Gemini
    let geminiCalls = 0;
    gemini.isConfigured = () => true;
    gemini.generateText = async () => {
      geminiCalls += 1;
      return 'Should never be called on GET';
    };
    await Match.create(makeMatchDoc('g2-upcoming', { status: 'upcoming' }));
    const getUp = await fetch(`${baseUrl}/api/matches/g2-upcoming/summary?innings=1`).then((r) => r.json());
    assert.equal(getUp.summary, null);
    assert.equal(await InningsSummary.countDocuments({ matchId: 'g2-upcoming' }), 0);
    assert.equal(geminiCalls, 0);

    // 2. Overs-completed innings + target-chased innings + WS summary_ready notification
    gemini.isConfigured = () => false;
    await Match.create(makeMatchDoc('g2-match', { maxOvers: 1 }));

    const wsEvents = [];
    const wsOtherEvents = [];
    const wsMain = new WebSocket(`${wsBase}/ws?matchId=g2-match&since=0`);
    const wsOther = new WebSocket(`${wsBase}/ws?matchId=g2-upcoming&since=0`);
    wsClients.push(wsMain, wsOther);
    wsMain.on('message', (raw) => wsEvents.push(JSON.parse(raw.toString())));
    wsOther.on('message', (raw) => wsOtherEvents.push(JSON.parse(raw.toString())));
    await wait(120);

    // Bowl 6 legal balls (4, 6, 1, 0, 2, 1 = 14 runs, 0 wickets -> Innings 1 completes via overs)
    const inn1Deliveries = [4, 6, 1, 0, 2, 1];
    for (const r of inn1Deliveries) {
      await recordDelivery('g2-match', { runsOffBat: r, extras: {} });
    }
    // Verify GET returns transient preview (persisted: false) without writing to DB
    const preview = await getInningsSummary('g2-match', 1);
    assert.equal(preview.persisted, false);
    assert.equal(preview.highlights.length, 3);
    assert.equal(await InningsSummary.countDocuments({ matchId: 'g2-match' }), 0);

    // Trigger automatic-style idempotent summary generation for Innings 1
    // (also corrupt match.battingStats to prove summary computes authoritatively from Ball records!)
    await Match.findByIdAndUpdate('g2-match', {
      $set: { battingStats: [{ name: 'FAKE BATTER', runs: 999, balls: 10, fours: 50, sixes: 50, innings: 1 }] },
    });

    // Concurrent repeated triggers must produce EXACTLY 1 summary document
    const conc = await Promise.all(
      Array.from({ length: 5 }, () =>
        getOrGenerateInningsSummary('g2-match', 1, { cycle: 1, ifNotExists: true })
      )
    );
    assert.equal(await InningsSummary.countDocuments({ matchId: 'g2-match', cycle: 1, innings: 1 }), 1);
    assert.equal(conc[0].highlights.length, 3);
    assert.match(conc[0].summary, /Alpha scored 14\/0 in 1\.0 overs \(run rate 14\.00\)/);
    assert.doesNotMatch(conc[0].highlights[0].title, /FAKE BATTER/);
    assert.equal(conc[0].highlights[2].title, 'Over 1 · 14 runs');

    // Verify WS delivered summary_ready without altering ball sequence tracking or leaking to other match
    await wait(120);
    const sumReadyEvents = wsEvents.filter((e) => e.type === 'summary_ready');
    assert.ok(sumReadyEvents.length >= 1, 'WS clients must receive summary_ready');
    assert.equal(sumReadyEvents[0].innings, 1);
    assert.equal(sumReadyEvents[0].cycle, 1);
    assert.equal(sumReadyEvents[0].seq, undefined, 'summary_ready must not carry ball seq');
    assert.equal(wsOtherEvents.filter((e) => e.type === 'summary_ready').length, 0);

    // Chase target in Innings 2 (target = 15: 6, 6, 4 = 16/0 in 0.3 ov)
    await recordDelivery('g2-match', { runsOffBat: 6, extras: {} });
    await recordDelivery('g2-match', { runsOffBat: 6, extras: {} });
    const chaseRes = await recordDelivery('g2-match', { runsOffBat: 4, extras: {} });
    assert.equal(chaseRes.inningsCompleted, 2);
    assert.equal(chaseRes.matchCompleted, true);
    const sumInn2 = await getOrGenerateInningsSummary('g2-match', 2, { cycle: 1, ifNotExists: true });
    assert.equal(sumInn2.highlights.length, 3);
    assert.match(sumInn2.summary, /Beta scored 16\/0 in 0\.3 overs \(run rate 32\.00\)/);

    // 3. All-out (10 wickets) innings completion + real simulatorService auto-trigger
    await Match.create(makeMatchDoc('g2-allout', { maxOvers: 20, wickets: 9, legalBalls: 10, score: 40, lastSeq: 10 }));
    await Ball.create({
      matchId: 'g2-allout', cycle: 1, seq: 10, innings: 1, over: 1, ballInOver: 4, overText: '1.4',
      batsman: 'ALP Batter 1', bowler: 'BET Bowler 1', runsOffBat: 4,
      extras: { wide: 0, noBall: 0, bye: 0, legBye: 0, penalty: 0, total: 0 },
      totalRuns: 4, isLegal: true, wicket: { isWicket: false, kind: null, playerOut: null },
      displayLabel: '4', scoreAfter: 40, wicketsAfter: 9, legalBallsAfter: 10, description: 'Four',
    });
    const outRes = await recordDelivery('g2-allout', {
      runsOffBat: 0,
      extras: {},
      wicket: { isWicket: true, kind: 'bowled' },
    });
    assert.equal(outRes.inningsCompleted, 1);
    const allOutSum = await getOrGenerateInningsSummary('g2-allout', 1, { cycle: 1, ifNotExists: true });
    assert.equal(allOutSum.highlights.length, 3);
    assert.match(allOutSum.summary, /Alpha scored 4\/1 in 0\.2 overs/);

    // 4. Automatic simulator trigger on innings completion (end-to-end)
    await Match.create(makeMatchDoc('g2-sim-auto', { maxOvers: 1, legalBalls: 5, score: 5, lastSeq: 5 }));
    await Ball.create({
      matchId: 'g2-sim-auto', cycle: 1, seq: 5, innings: 1, over: 0, ballInOver: 5, overText: '0.5',
      batsman: 'ALP Batter 1', bowler: 'BET Bowler 1', runsOffBat: 4,
      extras: { wide: 0, noBall: 0, bye: 0, legBye: 0, penalty: 0, total: 0 },
      totalRuns: 4, isLegal: true, wicket: { isWicket: false, kind: null, playerOut: null },
      displayLabel: '4', scoreAfter: 4, wicketsAfter: 0, legalBallsAfter: 5, description: 'Four',
    });
    await simulatorService.start('g2-sim-auto', { intervalMs: 500 });
    const autoCreated = await waitUntil(
      async () => (await InningsSummary.countDocuments({ matchId: 'g2-sim-auto', cycle: 1, innings: 1 })) === 1,
      6000
    );
    simulatorService.stopAll();
    assert.equal(autoCreated, true, 'Simulator must automatically persist innings summary when innings ends');

    // 5. Cycle-wise summary isolation (Cycle 2 must NEVER return stale Cycle 1 summary!)
    await simulatorService.reset('g2-match', { preserveHistory: true });
    const c2GetEmpty = await getInningsSummary('g2-match', 1);
    assert.equal(c2GetEmpty, null, 'Cycle 2 with 0 balls must NOT return Cycle 1 summary');
    await recordDelivery('g2-match', { runsOffBat: 2, extras: {} });
    const c2Preview = await getInningsSummary('g2-match', 1);
    assert.equal(c2Preview.cycle, 2);
    assert.equal(c2Preview.persisted, false);
    assert.match(c2Preview.summary, /Alpha scored 2\/0 in 0\.1 overs/);
    const c2Saved = await getOrGenerateInningsSummary('g2-match', 1, { cycle: 2, ifNotExists: true });
    assert.equal(c2Saved.cycle, 2);
    // Both Cycle 1 and Cycle 2 summaries coexist in MongoDB!
    assert.equal(await InningsSummary.countDocuments({ matchId: 'g2-match', innings: 1 }), 2);

    // 6. Legacy summary document (missing `cycle` field) resolves cleanly for Cycle 1
    await Match.create(makeMatchDoc('g2-legacy', { currentCycle: 1, status: 'completed' }));
    await InningsSummary.collection.insertOne({
      matchId: 'g2-legacy',
      innings: 1,
      summary: 'Legacy innings 1 summary.',
      highlights: [
        { label: 'BEST BATTING PERFORMANCE', title: 'A · 10 (5)', text: 'x', seq: 1 },
        { label: 'BEST BOWLING PERFORMANCE', title: 'B · 1/5 (1.0)', text: 'x', seq: 2 },
        { label: 'MOST PRODUCTIVE OVER', title: 'Over 1 · 10 runs', text: 'x', seq: 3 },
      ],
      source: 'computed',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const legacyRes = await getInningsSummary('g2-legacy', 1);
    assert.equal(legacyRes.summary, 'Legacy innings 1 summary.');
    assert.equal(legacyRes.cycle, 1);
    assert.equal(legacyRes.persisted, true);

    // 7. Gemini valid response (source: 'gemini')
    gemini.isConfigured = () => true;
    gemini.generateText = async () =>
      'Alpha scored 14/0 in 1.0 overs (run rate 14.00) during Innings 1, highlighted by Over 1 yielding 14 runs.';
    const gemOk = await getOrGenerateInningsSummary('g2-match', 1, { cycle: 1, force: true });
    assert.equal(gemOk.source, 'gemini');

    // 8. Gemini hallucinated numeric response rejected -> factual computed fallback
    gemini.generateText = async () =>
      'Alpha smashed 245/3 in 1.0 overs with a 98-run partnership!';
    const gemHallucinated = await getOrGenerateInningsSummary('g2-match', 1, { cycle: 1, force: true });
    assert.equal(gemHallucinated.source, 'computed');
    assert.match(gemHallucinated.summary, /Alpha scored 14\/0 in 1\.0 overs/);
    assert.doesNotMatch(gemHallucinated.summary, /245|98/);

    // 9. Gemini timeout/quota error -> factual computed fallback
    gemini.generateText = async () => {
      throw new Error('429 RESOURCE_EXHAUSTED');
    };
    const gemErr = await getOrGenerateInningsSummary('g2-match', 1, { cycle: 1, force: true });
    assert.equal(gemErr.source, 'computed');
    assert.equal(gemErr.highlights.length, 3);
  } finally {
    gemini.isConfigured = origIsConfigured;
    gemini.generateText = origGenerateText;
    simulatorService.stopAll();
    for (const c of wsClients) {
      try { c.close(); } catch {}
    }
    wss.close();
    server.close();
    await wait(100);
    if (mongoose.connection.readyState === 1 && mongoose.connection.name === dbName && dbName !== 'krikbuzz_live') {
      await mongoose.connection.dropDatabase();
    }
    await disconnectDB();
  }
});
