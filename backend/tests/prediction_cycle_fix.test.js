const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const Match = require('../src/models/Match');
const Ball = require('../src/models/Ball');
const User = require('../src/models/User');
const Prediction = require('../src/models/Prediction');
const {
  submitPrediction,
  getUserPredictions,
  getPredictionWindow,
  settleOver,
} = require('../src/services/predictionService');
const { getLeaderboard } = require('../src/services/leaderboardService');

function makeMatchDoc(id = 'demo-pred-cycle', currentCycle = 1) {
  return {
    _id: id,
    name: 'India vs Australia',
    format: 'T20I',
    venue: 'MCG',
    maxOvers: 20,
    status: 'live',
    currentCycle,
    teamA: { name: 'India', shortName: 'IND', score: 0, wickets: 0, legalBalls: 0 },
    teamB: { name: 'Australia', shortName: 'AUS', score: 0, wickets: 0, legalBalls: 0 },
    currentInnings: 1,
    battingTeam: 'teamA',
    score: 0,
    wickets: 0,
    legalBalls: 0,
    lastSeq: 0,
    roster: {
      teamA: Array.from({ length: 11 }, (_, i) => `A${i + 1}`),
      teamB: Array.from({ length: 11 }, (_, i) => `B${i + 1}`),
      bowlersA: ['AB1', 'AB2'],
      bowlersB: ['BB1', 'BB2'],
    },
    currentPlayers: { striker: 'A1', nonStriker: 'A2', bowler: 'BB1', nextBatterIndex: 2 },
  };
}

async function seedCompletedOver(matchId, { cycle, innings, over, startSeq, runsPerBall = 1 }) {
  const docs = [];
  for (let i = 0; i < 6; i += 1) {
    docs.push({
      matchId,
      cycle,
      seq: startSeq + i,
      innings,
      over,
      ballInOver: i + 1,
      overText: `${over}.${i + 1}`,
      batsman: 'A1',
      bowler: 'BB1',
      runsOffBat: runsPerBall,
      extras: { type: 'none', wide: 0, noBall: 0, legBye: 0, bye: 0, total: 0 },
      totalRuns: runsPerBall,
      isLegal: true,
      wicket: { isWicket: false },
      scoreAfter: runsPerBall * (i + 1),
      wicketsAfter: 0,
      legalBallsAfter: over * 6 + i + 1,
      description: `${runsPerBall} run`,
    });
  }
  await Ball.insertMany(docs);
}

test('Prediction cycle correctness: unique per cycle, active-cycle history filtering, user isolation, and leaderboard preservation', async () => {
  const dbName = `krikbuzz_pred_cycle_${Date.now()}`;
  await mongoose.connect(`mongodb://127.0.0.1:27017/${dbName}`);
  assert.equal(mongoose.connection.name, dbName, 'Test MUST run in isolated temp database');

  try {
    await Promise.all([
      Match.init(),
      Ball.init(),
      User.init(),
      Prediction.init(),
    ]);

    // Confirm schema defines the 5-field cycle-aware unique index and NOT the legacy 4-field index
    const indexes = await Prediction.collection.indexes();
    const cycleIdx = indexes.find(
      (idx) =>
        idx.unique &&
        JSON.stringify(idx.key) ===
          JSON.stringify({ matchId: 1, userId: 1, cycle: 1, innings: 1, over: 1 })
    );
    const legacyIdx = indexes.find(
      (idx) =>
        idx.unique &&
        JSON.stringify(idx.key) ===
          JSON.stringify({ matchId: 1, userId: 1, innings: 1, over: 1 })
    );
    assert.ok(cycleIdx, '5-field cycle-aware unique index must exist');
    assert.equal(legacyIdx, undefined, 'New DB built from schema must not have legacy 4-field index');

    const [userA, userB] = await User.create([
      { name: 'Fan Alpha', email: 'alpha@test.local', passwordHash: 'hashed', role: 'fan' },
      { name: 'Fan Beta', email: 'beta@test.local', passwordHash: 'hashed', role: 'fan' },
    ]);

    const matchId = 'demo-pred-cycle';
    await Match.create(makeMatchDoc(matchId, 1));

    // Cycle 1: userA predicts Over 0 ('6-10'), userB predicts Over 0 ('0-5')
    const pA1 = await submitPrediction({
      matchId,
      userId: userA._id,
      innings: 1,
      over: 0,
      bucket: '6-10',
    });
    assert.equal(pA1.cycle, 1);

    const pB1 = await submitPrediction({
      matchId,
      userId: userB._id,
      innings: 1,
      over: 0,
      bucket: '0-5',
    });
    assert.equal(pB1.cycle, 1);

    // Duplicate prediction by same user in SAME cycle must be rejected (409)
    await assert.rejects(
      () =>
        submitPrediction({
          matchId,
          userId: userA._id,
          innings: 1,
          over: 0,
          bucket: '11+',
        }),
      (err) => err.status === 409
    );

    // User isolation: userA sees only userA's Cycle 1 prediction
    const aCycle1 = await getUserPredictions(matchId, userA._id);
    const bCycle1 = await getUserPredictions(matchId, userB._id);
    assert.equal(aCycle1.length, 1);
    assert.equal(aCycle1[0].bucket, '6-10');
    assert.equal(bCycle1.length, 1);
    assert.equal(bCycle1[0].bucket, '0-5');

    // Settle Cycle 1 Over 0 (6 runs -> '6-10' exact for userA = 10 pts, adjacent for userB = 3 pts)
    await seedCompletedOver(matchId, { cycle: 1, innings: 1, over: 0, startSeq: 1, runsPerBall: 1 });
    const settle1 = await settleOver(matchId, 1, 0, 1);
    assert.equal(settle1.settledCount, 2);
    assert.equal(settle1.actualBucket, '6-10');

    // Idempotent re-settle awards nothing twice
    const reSettle1 = await settleOver(matchId, 1, 0, 1);
    assert.equal(reSettle1.settledCount, 0);

    // Roll match forward to Cycle 2 (fresh innings, monotonic seq)
    await Match.updateOne(
      { _id: matchId },
      { $set: { currentCycle: 2, currentInnings: 1, score: 0, wickets: 0, legalBalls: 0, lastSeq: 6 } }
    );

    // Previous-cycle predictions MUST NOT appear in current-cycle history
    const aCycle2Before = await getUserPredictions(matchId, userA._id);
    assert.equal(aCycle2Before.length, 0);

    // Prediction window for Cycle 2 Over 0 is OPEN
    const win2 = await getPredictionWindow(matchId);
    assert.equal(win2.nextEligibleOver, 0);
    assert.equal(win2.currentOverStarted, false);

    // Same user CAN predict the EXACT same innings/over (Innings 1, Over 0) in Cycle 2
    const pA2 = await submitPrediction({
      matchId,
      userId: userA._id,
      innings: 1,
      over: 0,
      bucket: '11+',
    });
    assert.equal(pA2.cycle, 2);
    assert.equal(pA2.over, 0);

    // Duplicate in Cycle 2 is still rejected
    await assert.rejects(
      () =>
        submitPrediction({
          matchId,
          userId: userA._id,
          innings: 1,
          over: 0,
          bucket: '0-5',
        }),
      (err) => err.status === 409
    );

    // History returns ONLY Cycle 2 prediction for userA, and empty for userB
    const aCycle2After = await getUserPredictions(matchId, userA._id);
    const bCycle2After = await getUserPredictions(matchId, userB._id);
    assert.equal(aCycle2After.length, 1);
    assert.equal(aCycle2After[0].cycle, 2);
    assert.equal(aCycle2After[0].bucket, '11+');
    assert.equal(bCycle2After.length, 0);

    // Settle Cycle 2 Over 0 (12 runs -> '11+' exact for userA = +10 pts)
    await seedCompletedOver(matchId, { cycle: 2, innings: 1, over: 0, startSeq: 7, runsPerBall: 2 });
    const settle2 = await settleOver(matchId, 1, 0, 2);
    assert.equal(settle2.settledCount, 1);
    assert.equal(settle2.actualBucket, '11+');

    // Leaderboard preserves cumulative settled points across cycles (userA = 20 pts, userB = 3 pts)
    const board = await getLeaderboard(matchId);
    assert.equal(board.length, 2);
    assert.equal(board[0].userId, String(userA._id));
    assert.equal(board[0].totalPoints, 20);
    assert.equal(board[0].correctPredictions, 2);
    assert.equal(board[1].userId, String(userB._id));
    assert.equal(board[1].totalPoints, 3);
    assert.equal(board[1].adjacentPredictions, 1);

    // Explicit legacy cycle query still returns Cycle 1 prediction if requested internally
    const aLegacyCheck = await getUserPredictions(matchId, userA._id, 1);
    assert.equal(aLegacyCheck.length, 1);
    assert.equal(aLegacyCheck[0].cycle, 1);

    // Missing match returns empty list safely
    const missing = await getUserPredictions('nonexistent-match', userA._id);
    assert.deepEqual(missing, []);
  } finally {
    if (mongoose.connection.name === dbName) {
      await mongoose.connection.dropDatabase();
    }
    await mongoose.disconnect();
  }
});
