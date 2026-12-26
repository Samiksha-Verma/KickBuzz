const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const { connectDB, disconnectDB } = require('../src/config/db');
const Match = require('../src/models/Match');
const Ball = require('../src/models/Ball');
const Commentary = require('../src/models/Commentary');
const { recordDelivery, reconcileMatchSnapshot } = require('../src/services/scoringService');
const {
  resolveInningsTeams,
  buildCommentaryPrompt,
  buildFactualCommentary,
  generateCommentaryAsync,
  getCommentaries,
} = require('../src/services/commentaryService');
const gemini = require('../src/services/geminiService');
const { matchSubscriptions } = require('../src/websocket/matchSubscriptions');

const TEST_DB_URI =
  process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/krikbuzz_live_phase1_test';

function makeBaseMatch(overrides = {}) {
  return {
    _id: 'm2-test',
    name: 'India vs New Zealand',
    format: 'T20I',
    venue: 'Test Arena',
    status: 'live',
    maxOvers: 20,
    teamA: { name: 'India', shortName: 'IND', score: 0, wickets: 0, legalBalls: 0 },
    teamB: { name: 'New Zealand', shortName: 'NZ', score: 0, wickets: 0, legalBalls: 0 },
    currentInnings: 1,
    battingTeam: 'teamA',
    score: 0,
    wickets: 0,
    legalBalls: 0,
    target: null,
    lastSeq: 0,
    simulatorStatus: 'stopped',
    roster: {
      teamA: Array.from({ length: 11 }, (_, i) => `IND Batter ${i + 1}`),
      teamB: Array.from({ length: 11 }, (_, i) => `NZ Batter ${i + 1}`),
      bowlersA: ['IND Bowler 1', 'IND Bowler 2', 'IND Bowler 3', 'IND Bowler 4'],
      bowlersB: ['NZ Bowler 1', 'NZ Bowler 2', 'NZ Bowler 3', 'NZ Bowler 4'],
    },
    currentPlayers: {
      striker: 'IND Batter 1',
      nonStriker: 'IND Batter 2',
      bowler: 'NZ Bowler 1',
      nextBatterIndex: 2,
    },
    battingStats: [],
    bowlingStats: [],
    fallOfWickets: [],
    ...overrides,
  };
}

// ============================================================
// M6-A: Pure unit tests for team attribution & prompt building
// ============================================================

test('M6-A: resolveInningsTeams maps Innings 1 and Innings 2 correctly (including swapped order)', () => {
  const inn1Snapshot = {
    name: 'India vs New Zealand',
    currentInnings: 1,
    battingTeam: 'teamA',
    teamA: { name: 'India', shortName: 'IND' },
    teamB: { name: 'New Zealand', shortName: 'NZ' },
  };
  const r1 = resolveInningsTeams({ innings: 1 }, inn1Snapshot);
  assert.equal(r1.battingTeam.name, 'India');
  assert.equal(r1.bowlingTeam.name, 'New Zealand');

  const inn2Snapshot = {
    ...inn1Snapshot,
    currentInnings: 2,
    battingTeam: 'teamB',
  };
  const r2 = resolveInningsTeams({ innings: 2 }, inn2Snapshot);
  assert.equal(r2.battingTeam.name, 'New Zealand');
  assert.equal(r2.bowlingTeam.name, 'India');

  // Final ball of Innings 1 AFTER snapshot has ALREADY transitioned to Innings 2
  const r1AfterTransition = resolveInningsTeams({ innings: 1 }, inn2Snapshot);
  assert.equal(r1AfterTransition.battingTeam.name, 'India');
  assert.equal(r1AfterTransition.bowlingTeam.name, 'New Zealand');

  // Swapped toss order where teamB bats first
  const swappedInn1 = { ...inn1Snapshot, currentInnings: 1, battingTeam: 'teamB' };
  const rs1 = resolveInningsTeams({ innings: 1 }, swappedInn1);
  assert.equal(rs1.battingTeam.name, 'New Zealand');
  assert.equal(rs1.bowlingTeam.name, 'India');
});

test('M6-A: buildCommentaryPrompt sends explicit battingTeam/bowlingTeam and anti-swap rules', () => {
  const matchSnapshot = {
    name: 'India vs New Zealand',
    currentInnings: 2,
    battingTeam: 'teamB',
    teamA: { name: 'India', shortName: 'IND' },
    teamB: { name: 'New Zealand', shortName: 'NZ' },
  };
  const ballEvent = {
    matchId: 'ind-nz',
    seq: 231,
    innings: 2,
    overText: '16.2',
    batsman: 'NZ Batter 6',
    bowler: 'IND Bowler 1',
    runsOffBat: 3,
    extras: { wide: 0, noBall: 0, bye: 0, legBye: 0, penalty: 0, total: 0 },
    totalRuns: 3,
    isLegal: true,
    wicket: { isWicket: false, kind: null, playerOut: null },
    scoreAfter: 159,
    wicketsAfter: 4,
    legalBallsAfter: 98,
  };

  const { facts, prompt } = buildCommentaryPrompt(ballEvent, matchSnapshot);
  assert.equal(facts.battingTeam, 'New Zealand');
  assert.equal(facts.battingTeamShort, 'NZ');
  assert.equal(facts.bowlingTeam, 'India');
  assert.equal(facts.bowlingTeamShort, 'IND');
  assert.equal(facts.battingTeamScoreAfter, '159/4');
  assert.match(prompt, /BATTING team is "New Zealand" \(NZ\)/);
  assert.match(prompt, /BOWLING team is "India" \(IND\)/);
  assert.match(prompt, /NEVER attribute the score 159\/4 to India/);
});

test('M6-A: buildFactualCommentary uses active batting team shortName (not always teamA)', () => {
  const inn1Snap = {
    currentInnings: 1,
    battingTeam: 'teamA',
    teamA: { name: 'India', shortName: 'IND' },
    teamB: { name: 'New Zealand', shortName: 'NZ' },
  };
  const inn2Snap = {
    ...inn1Snap,
    currentInnings: 2,
    battingTeam: 'teamB',
  };
  const ballBase = {
    overText: '16.2',
    batsman: 'NZ Batter 6',
    bowler: 'IND Bowler 1',
    runsOffBat: 3,
    extras: { wide: 0, noBall: 0, bye: 0, legBye: 0, penalty: 0, total: 0 },
    totalRuns: 3,
    isLegal: true,
    wicket: { isWicket: false, kind: null, playerOut: null },
    scoreAfter: 159,
    wicketsAfter: 4,
    legalBallsAfter: 98,
  };

  const lineInn1 = buildFactualCommentary({ ...ballBase, innings: 1, batsman: 'IND Batter 1', bowler: 'NZ Bowler 1' }, inn1Snap);
  assert.match(lineInn1, /IND 159\/4/);
  assert.doesNotMatch(lineInn1, /NZ 159\/4/);

  const lineInn2 = buildFactualCommentary({ ...ballBase, innings: 2 }, inn2Snap);
  assert.match(lineInn2, /NZ 159\/4/);
  assert.doesNotMatch(lineInn2, /IND 159\/4/);
});

// ============================================================
// M2 + M6-A: Isolated DB integration tests
// ============================================================

test('M2 & M6-A isolated database integrity and commentary tests', async (t) => {
  try {
    await connectDB(TEST_DB_URI);
  } catch (err) {
    t.skip(`MongoDB not reachable at ${TEST_DB_URI}: ${err.message}`);
    return;
  }

  await mongoose.connection.dropDatabase();

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  try {
    // 1. 20-over Innings 1 accepts EXACTLY 120 legal balls and transitions cleanly to Innings 2
    await Match.create(makeBaseMatch({ _id: 'm2-20ov' }));
    for (let i = 0; i < 120; i += 1) {
      const r = await recordDelivery('m2-20ov', { runsOffBat: 1, extras: {} });
      assert.equal(r.skipped, undefined, `Ball ${i + 1} of innings 1 must be accepted`);
    }
    const afterInn1 = await Match.findById('m2-20ov').lean();
    assert.equal(afterInn1.teamA.legalBalls, 120);
    assert.equal(afterInn1.currentInnings, 2);
    assert.equal(afterInn1.battingTeam, 'teamB');
    assert.equal(afterInn1.legalBalls, 0);
    assert.equal(afterInn1.target, 121);

    // 2. Illegal deliveries (wide/no-ball) in Innings 2 do NOT increment legalBalls; byes/leg-byes DO
    const w = await recordDelivery('m2-20ov', { runsOffBat: 0, extras: { wide: 1 } });
    assert.equal(w.ballEvent.isLegal, false);
    assert.equal(w.matchSnapshot.legalBalls, 0);

    const nb = await recordDelivery('m2-20ov', { runsOffBat: 0, extras: { noBall: 1 } });
    assert.equal(nb.ballEvent.isLegal, false);
    assert.equal(nb.matchSnapshot.legalBalls, 0);

    const bye = await recordDelivery('m2-20ov', { runsOffBat: 0, extras: { bye: 1 } });
    assert.equal(bye.ballEvent.isLegal, true);
    assert.equal(bye.matchSnapshot.legalBalls, 1);

    const lb = await recordDelivery('m2-20ov', { runsOffBat: 0, extras: { legBye: 1 } });
    assert.equal(lb.ballEvent.isLegal, true);
    assert.equal(lb.matchSnapshot.legalBalls, 2);

    // Bowler runsConceded should include wide(1) + noBall(1) = 2, NOT bye(1) + legBye(1)
    const inn2Bowler = lb.matchSnapshot.bowlingStats.find((b) => b.innings === 2);
    assert.equal(inn2Bowler.runsConceded, 2);
    assert.equal(inn2Bowler.legalBalls, 2);

    // Finish remaining 118 legal balls of Innings 2 with dots (total = 120 legal balls)
    for (let i = 0; i < 118; i += 1) {
      const r = await recordDelivery('m2-20ov', { runsOffBat: 0, extras: {} });
      assert.equal(r.skipped, undefined, `Legal ball ${i + 3} of innings 2 must be accepted`);
    }
    const afterInn2 = await Match.findById('m2-20ov').lean();
    assert.equal(afterInn2.status, 'completed');
    assert.equal(afterInn2.teamB.legalBalls, 120);
    assert.equal(afterInn2.legalBalls, 120);

    // 3. 121st legal ball AND Wide/No-Ball after innings completion are REJECTED
    const ballCountBeforeReject = await Ball.countDocuments({ matchId: 'm2-20ov' });
    const rejected121 = await recordDelivery('m2-20ov', { runsOffBat: 1, extras: {} });
    assert.equal(rejected121.skipped, true);
    assert.equal(rejected121.rejected, true);
    const rejectedWide = await recordDelivery('m2-20ov', { runsOffBat: 0, extras: { wide: 1 } });
    assert.equal(rejectedWide.skipped, true);
    assert.equal(rejectedWide.rejected, true);
    const rejectedNoBall = await recordDelivery('m2-20ov', { runsOffBat: 0, extras: { noBall: 1 } });
    assert.equal(rejectedNoBall.skipped, true);
    assert.equal(rejectedNoBall.rejected, true);
    assert.equal(await Ball.countDocuments({ matchId: 'm2-20ov' }), ballCountBeforeReject);

    // 4. Stuck-live guard: if a match is somehow live at legalBalls = 120, next delivery is STILL rejected
    await Match.create(
      makeBaseMatch({
        _id: 'm2-stuck-120',
        status: 'live',
        currentInnings: 2,
        battingTeam: 'teamB',
        maxOvers: 20,
        target: 250,
        score: 180,
        legalBalls: 120,
        lastSeq: 120,
        teamA: { name: 'India', shortName: 'IND', score: 249, wickets: 5, legalBalls: 120 },
        teamB: { name: 'New Zealand', shortName: 'NZ', score: 180, wickets: 6, legalBalls: 120 },
      })
    );
    const stuckRes = await recordDelivery('m2-stuck-120', { runsOffBat: 1, extras: {} });
    assert.equal(stuckRes.skipped, true);
    assert.equal(stuckRes.rejected, true);
    assert.equal(await Ball.countDocuments({ matchId: 'm2-stuck-120' }), 0);
    const stuckAfter = await Match.findById('m2-stuck-120').lean();
    assert.equal(stuckAfter.status, 'completed');
    assert.equal(stuckAfter.legalBalls, 120);

    // 5. All-out (10 wickets) rejects subsequent legal AND illegal deliveries
    await Match.create(
      makeBaseMatch({
        _id: 'm2-allout',
        status: 'live',
        currentInnings: 2,
        battingTeam: 'teamB',
        target: 200,
        score: 90,
        wickets: 9,
        legalBalls: 50,
        lastSeq: 50,
        teamA: { name: 'India', shortName: 'IND', score: 199, wickets: 4, legalBalls: 120 },
        teamB: { name: 'New Zealand', shortName: 'NZ', score: 90, wickets: 9, legalBalls: 50 },
      })
    );
    const tenthWicket = await recordDelivery('m2-allout', {
      runsOffBat: 0,
      extras: {},
      wicket: { isWicket: true, kind: 'bowled' },
    });
    assert.equal(tenthWicket.matchSnapshot.wickets, 10);
    assert.equal(tenthWicket.matchSnapshot.status, 'completed');
    const afterAllOutLegal = await recordDelivery('m2-allout', { runsOffBat: 4, extras: {} });
    const afterAllOutWide = await recordDelivery('m2-allout', { runsOffBat: 0, extras: { wide: 1 } });
    assert.equal(afterAllOutLegal.skipped, true);
    assert.equal(afterAllOutWide.skipped, true);
    assert.equal(await Ball.countDocuments({ matchId: 'm2-allout' }), 1);

    // 6. Concurrent deliveries at legalBalls = 119 in Innings 2 accept EXACTLY 1 ball (never 121!)
    await Match.create(
      makeBaseMatch({
        _id: 'm2-concurrent',
        status: 'live',
        currentInnings: 2,
        battingTeam: 'teamB',
        maxOvers: 20,
        target: 300,
        score: 180,
        wickets: 4,
        legalBalls: 119,
        lastSeq: 239,
        teamA: { name: 'India', shortName: 'IND', score: 299, wickets: 4, legalBalls: 120 },
        teamB: { name: 'New Zealand', shortName: 'NZ', score: 180, wickets: 4, legalBalls: 119 },
      })
    );
    const attempts = await Promise.all(
      Array.from({ length: 10 }, () => recordDelivery('m2-concurrent', { runsOffBat: 1, extras: {} }))
    );
    const accepted = attempts.filter((a) => !a.skipped);
    const rejected = attempts.filter((a) => a.skipped);
    assert.equal(accepted.length, 1, 'Exactly one concurrent delivery may succeed');
    assert.equal(rejected.length, 9, 'Remaining concurrent deliveries must be rejected');
    assert.equal(await Ball.countDocuments({ matchId: 'm2-concurrent' }), 1);
    const concAfter = await Match.findById('m2-concurrent').lean();
    assert.equal(concAfter.legalBalls, 120);
    assert.equal(concAfter.status, 'completed');

    // 7. Sequence numbers strictly unique & ascending across m2-20ov
    const allBalls = await Ball.find({ matchId: 'm2-20ov' }).sort({ seq: 1 }).lean();
    assert.equal(allBalls.length, 242); // 120 inn1 + (2 illegal + 120 legal) inn2
    for (let i = 0; i < allBalls.length; i += 1) {
      assert.equal(allBalls[i].seq, i + 1);
    }

    // 8. Simulated DB failure on Match.findOneAndUpdate rolls back Ball (zero orphan balls)
    await Match.create(makeBaseMatch({ _id: 'm2-rollback' }));
    const origFindOneAndUpdate = Match.findOneAndUpdate.bind(Match);
    Match.findOneAndUpdate = async () => {
      throw new Error('SIMULATED_MATCH_UPDATE_FAILURE');
    };
    try {
      await assert.rejects(
        () => recordDelivery('m2-rollback', { runsOffBat: 4, extras: {} }),
        /SIMULATED_MATCH_UPDATE_FAILURE/
      );
    } finally {
      Match.findOneAndUpdate = origFindOneAndUpdate;
    }
    assert.equal(await Ball.countDocuments({ matchId: 'm2-rollback' }), 0, 'Ball must roll back on Match update failure');
    const rbAfter = await Match.findById('m2-rollback').lean();
    assert.equal(rbAfter.lastSeq, 0);
    assert.equal(rbAfter.score, 0);
    assert.equal(rbAfter.legalBalls, 0);

    // 9. Orphan Ball reconciliation (simulating hard crash between Ball.create and Match update)
    await Ball.create({
      matchId: 'm2-rollback',
      seq: 1,
      innings: 1,
      over: 0,
      ballInOver: 1,
      batsman: 'IND Batter 1',
      bowler: 'NZ Bowler 1',
      runsOffBat: 6,
      extras: { wide: 0, noBall: 0, bye: 0, legBye: 0, penalty: 0, total: 0 },
      totalRuns: 6,
      isLegal: true,
      wicket: { isWicket: false, kind: null, playerOut: null },
      displayLabel: '6',
      overText: '0.1',
      scoreAfter: 6,
      wicketsAfter: 0,
      legalBallsAfter: 1,
      description: 'Six',
    });
    await reconcileMatchSnapshot('m2-rollback');
    const reconciled = await Match.findById('m2-rollback').lean();
    assert.equal(reconciled.lastSeq, 1);
    assert.equal(reconciled.score, 6);
    assert.equal(reconciled.legalBalls, 1);
    assert.equal(reconciled.teamA.score, 6);

    // 10. M6-A async commentary (mocked Gemini boundary): non-blocking, failure fallback, match isolation, dedupe
    const origIsConfigured = gemini.isConfigured;
    const origGenerateText = gemini.generateText;
    const wsMatchA = [];
    const wsMatchB = [];
    const subA = {
      ws: { readyState: 1, send: (m) => wsMatchA.push(JSON.parse(m)) },
      matchId: 'match-a',
      isReplaying: false,
      buffer: [],
      lastSentSeq: 0,
    };
    const subB = {
      ws: { readyState: 1, send: (m) => wsMatchB.push(JSON.parse(m)) },
      matchId: 'match-b',
      isReplaying: false,
      buffer: [],
      lastSentSeq: 0,
    };
    matchSubscriptions.subscribe('match-a', subA);
    matchSubscriptions.subscribe('match-b', subB);

    let capturedPrompt = '';
    try {
      const { generateOverCommentaryBatch } = require('../src/services/commentaryService');
      gemini.isConfigured = () => true;
      gemini.generateText = async (prompt) => {
        capturedPrompt = prompt;
        return JSON.stringify({
          '10': '16.2: NZ Batter 6 takes 3 off IND Bowler 1, NZ 159/4.',
        });
      };

      const snapA = {
        name: 'India vs New Zealand',
        currentInnings: 2,
        battingTeam: 'teamB',
        teamA: { name: 'India', shortName: 'IND' },
        teamB: { name: 'New Zealand', shortName: 'NZ' },
      };
      const ballA = {
        matchId: 'match-a',
        cycle: 1,
        seq: 10,
        innings: 2,
        over: 16,
        overText: '16.2',
        batsman: 'NZ Batter 6',
        bowler: 'IND Bowler 1',
        runsOffBat: 3,
        extras: { wide: 0, noBall: 0, bye: 0, legBye: 0, penalty: 0, total: 0 },
        totalRuns: 3,
        isLegal: true,
        wicket: { isWicket: false, kind: null, playerOut: null },
        scoreAfter: 159,
        wicketsAfter: 4,
        legalBallsAfter: 98,
      };

      // Returns immediately (non-blocking) and persists immediate factual commentary
      const ret = generateCommentaryAsync(ballA, snapA);
      assert.equal(ret, undefined);
      await wait(120);

      const commsA = await getCommentaries('match-a');
      const commsB = await getCommentaries('match-b');
      assert.equal(commsA.length, 1);
      assert.equal(commsA[0].source, 'fallback');
      assert.match(commsA[0].text, /NZ 159\/4/);
      assert.doesNotMatch(commsA[0].text, /IND 159\/4/);
      assert.equal(commsB.length, 0);
      assert.equal(wsMatchA.length, 1);
      assert.equal(wsMatchB.length, 0);

      // Duplicate trigger does not create a second row
      generateCommentaryAsync(ballA, snapA);
      await wait(80);
      assert.equal(await Commentary.countDocuments({ matchId: 'match-a', seq: 10 }), 1);

      // Over-wise Gemini batch sends explicit battingTeam/bowlingTeam rules & upgrades commentary
      await Ball.create({
        ...ballA,
        ballInOver: 2,
        displayLabel: '3',
        description: '3 runs',
      });
      const prevKey = process.env.GEMINI_API_KEY;
      const env = require('../src/config/env');
      const prevEnvKey = env.GEMINI_API_KEY;
      env.GEMINI_API_KEY = 'mock_key_for_over_batch_test_12345';
      try {
        gemini.resetCircuitBreaker();
        const batchRes = await generateOverCommentaryBatch('match-a', 1, 2, 16, snapA);
        assert.equal(batchRes.upgraded, 1);
        assert.match(capturedPrompt, /BATTING team: "New Zealand" \(NZ\)/);
        assert.match(capturedPrompt, /BOWLING team: "India" \(IND\)/);
        const upgraded = await Commentary.findOne({ matchId: 'match-a', seq: 10 }).lean();
        assert.equal(upgraded.source, 'gemini');
      } finally {
        env.GEMINI_API_KEY = prevEnvKey;
        process.env.GEMINI_API_KEY = prevKey;
        gemini.resetCircuitBreaker();
      }

      // Gemini failure falls back cleanly using active batting team shortName (NZ)
      gemini.generateText = async () => {
        throw new Error('MOCK_GEMINI_OUTAGE');
      };
      generateCommentaryAsync({ ...ballA, seq: 11 }, snapA);
      await wait(120);
      const comm11 = await Commentary.findOne({ matchId: 'match-a', seq: 11 }).lean();
      assert.equal(comm11.source, 'fallback');
      assert.match(comm11.text, /NZ 159\/4/);
      assert.doesNotMatch(comm11.text, /IND 159\/4/);
    } finally {
      gemini.isConfigured = origIsConfigured;
      gemini.generateText = origGenerateText;
      matchSubscriptions.unsubscribe('match-a', subA);
      matchSubscriptions.unsubscribe('match-b', subB);
    }
  } finally {
    await mongoose.connection.dropDatabase();
    await disconnectDB();
  }
});
